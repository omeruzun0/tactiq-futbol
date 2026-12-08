import fs from "fs";
import path from "path";
import zlib from "zlib";

const SEED_FILE = path.join(process.cwd(), "src", "data", "euroleague-seed.json.gz");
const BASE = "https://api-live.euroleague.net/v2/competitions/E/seasons";

function currentElSeason(now = new Date()) {
  return now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
}
function hashCodeId(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (Math.abs(h) % 9000000) + 100000;
}
function mapEuroPos(raw) {
  const p = String(raw || "").toLowerCase();
  if (p.includes("center") || p === "c") return { rawPos: "C", pos: "C" };
  if (p.includes("guard") || p === "g" || p === "pg" || p === "sg") return { rawPos: "G", pos: "G" };
  return { rawPos: "F", pos: "F" };
}
function fmtName(raw) {
  const parts = String(raw || "").split(",");
  const ord = parts.length === 2 ? `${parts[1].trim()} ${parts[0].trim()}` : raw.trim();
  return ord.toLowerCase().split(/\s+/).map((w) => (w ? w[0].toUpperCase() + w.slice(1) : "")).join(" ");
}
async function runPool(items, concurrency, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    })
  );
}

async function main() {
  const season = currentElSeason();
  let store = { version: 1, season, games: {}, updatedAt: 0 };
  if (fs.existsSync(SEED_FILE)) {
    try {
      const prev = JSON.parse(zlib.gunzipSync(fs.readFileSync(SEED_FILE)).toString("utf8"));
      if (prev && prev.season === season && prev.games) store = prev;
    } catch {}
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function fetchJsonSafe(url) {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
        if (r.ok) return await r.json();
        if (r.status === 429) {
          const ra = Number(r.headers.get("retry-after") || 60);
          const waitSec = Math.min(90, Math.max(5, Number.isFinite(ra) ? ra + 2 : 62));
          console.log(`  Rate limit (429), waiting ${waitSec}s...`);
          await sleep(waitSec * 1000);
          continue;
        }
        if (r.status >= 500) {
          await sleep(3000 * (attempt + 1));
          continue;
        }
        return null;
      } catch {
        await sleep(2000 * (attempt + 1));
      }
    }
    return null;
  }

  const j = await fetchJsonSafe(`${BASE}/E${season}/games?limit=450`);
  for (const g of j?.data || []) {
    const code = Number(g.gameCode);
    const lClub = g.local?.club;
    const rClub = g.road?.club;
    if (!code || !lClub?.code || !rClub?.code) continue;
    const status = g.played ? "FINAL" : "SCHEDULED";
    const prev = store.games[code];
    store.games[code] = {
      id: code,
      season,
      date: g.date,
      ts: Date.parse(g.date),
      status,
      home: { id: hashCodeId(String(lClub.code)), name: String(lClub.name || lClub.code), abbr: String(lClub.tvCode || lClub.code), logo: lClub.images?.crest },
      away: { id: hashCodeId(String(rClub.code)), name: String(rClub.name || rClub.code), abbr: String(rClub.tvCode || rClub.code), logo: rClub.images?.crest },
      score: { home: status === "FINAL" ? Number(g.local?.score ?? 0) : null, away: status === "FINAL" ? Number(g.road?.score ?? 0) : null },
      teamStats: prev?.detailFetched ? prev.teamStats : undefined,
      players: prev?.detailFetched ? prev.players : undefined,
      detailFetched: Boolean(prev?.detailFetched && prev?.players),
    };
  }

  const save = () => {
    store.lastSync = new Date().toISOString();
    store.updatedAt = Date.now();
    fs.mkdirSync(path.dirname(SEED_FILE), { recursive: true });
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(store)), { level: 9 });
    fs.writeFileSync(SEED_FILE, gz);
    return gz.length;
  };

  const pending = Object.values(store.games)
    .filter((g) => g.status === "FINAL" && !g.detailFetched)
    .sort((a, b) => b.ts - a.ts);
  const already = Object.values(store.games).filter((g) => g.status === "FINAL" && g.detailFetched).length;
  console.log(`EuroLeague E${season}: already=${already}, pending=${pending.length}`);

  let done = 0;
  let okCount = already;
  for (const gm of pending) {
    const st = await fetchJsonSafe(`${BASE}/E${season}/games/${gm.id}/stats`);
    if (st?.local?.total && st?.road?.total) {
      const parseTS = (tot, oppPts) => {
        const pts = Number(tot.points ?? 0), fgm = Number(tot.fieldGoalsMadeTotal ?? 0), fga = Number(tot.fieldGoalsAttemptedTotal ?? 0);
        const tpm = Number(tot.fieldGoalsMade3 ?? 0), tpa = Number(tot.fieldGoalsAttempted3 ?? 0);
        const ftm = Number(tot.freeThrowsMade ?? 0), fta = Number(tot.freeThrowsAttempted ?? 0);
        const reb = Number(tot.totalRebounds ?? 0), oreb = Number(tot.offensiveRebounds ?? 0), dreb = Number(tot.defensiveRebounds ?? 0);
        const ast = Number(tot.assistances ?? 0), tov = Number(tot.turnovers ?? 0), stl = Number(tot.steals ?? 0), blk = Number(tot.blocksFavour ?? 0);
        const fg2m = Number(tot.fieldGoalsMade2 ?? Math.max(0, fgm - tpm));
        const poss = Math.max(55, fga + 0.44 * fta - oreb + tov);
        return { pts, fga, fgm, tpa, tpm, fta, ftm, reb, oreb, dreb, ast, tov, stl, blk, paintPts: fg2m * 2, fastBreakPts: stl * 1.4, pace: Math.round(poss * 10) / 10, ortg: Math.round((pts / poss) * 1000) / 10, drtg: Math.round((oppPts / poss) * 1000) / 10 };
      };
      const parsePl = (arr) => {
        const out = [];
        for (const it of arr || []) {
          const s = it.stats || {};
          const sec = Number(s.timePlayed ?? 0);
          if (sec <= 30 || !it.player?.person?.name) continue;
          const { rawPos, pos } = mapEuroPos(it.player?.positionName || "");
          out.push({ id: hashCodeId(`el:${it.player.person.code || it.player.person.name}`), name: fmtName(it.player.person.name), rawPos, pos, starter: Boolean(s.startFive), min: Math.round((sec / 60) * 10) / 10, pts: Number(s.points ?? 0), reb: Number(s.totalRebounds ?? 0), ast: Number(s.assistances ?? 0), tpm: Number(s.fieldGoalsMade3 ?? 0), fga: Number(s.fieldGoalsAttemptedTotal ?? 0), tpa: Number(s.fieldGoalsAttempted3 ?? 0), fta: Number(s.freeThrowsAttempted ?? 0), tov: Number(s.turnovers ?? 0) });
        }
        return out;
      };
      const hPts = Number(st.local.total.points ?? 0), aPts = Number(st.road.total.points ?? 0);
      gm.teamStats = { home: parseTS(st.local.total, aPts), away: parseTS(st.road.total, hPts) };
      gm.players = { home: parsePl(st.local.players), away: parsePl(st.road.players) };
      gm.detailFetched = true;
      okCount++;
    }
    done++;
    if (done % 25 === 0) {
      save();
      console.log(`  EL boxscores: ${done}/${pending.length} (total ok=${okCount})`);
    }
    await sleep(300);
  }

  const bytes = save();
  const totalFin = Object.values(store.games).filter((g) => g.status === "FINAL").length;
  console.log(`EuroLeague Seed Done! ok=${okCount}/${totalFin}, total=${Object.keys(store.games).length}, size=${(bytes / 1024).toFixed(1)} KB`);
}

main().catch((e) => { console.error(e); process.exit(1); });
