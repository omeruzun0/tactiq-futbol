import fs from "fs";
import path from "path";
import zlib from "zlib";

const SEED_FILE = path.join(process.cwd(), "src", "data", "nba-seed.json.gz");
const BASE = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";

function currentNbaSeason(now = new Date()) {
  return now.getMonth() >= 9 ? now.getFullYear() + 1 : now.getFullYear();
}
function ymd(d) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}
function num(v) {
  const n = Number(String(v ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}
function parseMadeAtt(s) {
  const p = String(s ?? "").split("-");
  return p.length === 2 ? [num(p[0]), num(p[1])] : [0, 0];
}
function mapPos(raw) {
  const p = String(raw || "").toUpperCase();
  if (p.includes("C")) return "C";
  if (p.includes("G")) return "G";
  return "F";
}
async function fetchJson(u) {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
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
  const season = currentNbaSeason();
  let store = { version: 1, season, games: {}, updatedAt: 0 };
  if (fs.existsSync(SEED_FILE)) {
    try {
      const prev = JSON.parse(zlib.gunzipSync(fs.readFileSync(SEED_FILE)).toString("utf8"));
      if (prev.season === season) store = prev;
    } catch {}
  }

  const sb = await fetchJson(`${BASE}/scoreboard`);
  const cal = sb?.leagues?.[0]?.calendar || [];
  const minDate = new Date(season - 1, 9, 20); // 20 Ekim (normal sezon)
  const maxDate = new Date(Date.now() + 4 * 86400000);
  const allDays = [...new Set(cal.filter((c) => typeof c === "string").map((c) => new Date(c)).filter((d) => d >= minDate && d <= maxDate).map(ymd))].sort();
  const fourDaysAgo = Date.now() - 4 * 86400000;
  const knownDays = new Set();
  for (const gm of Object.values(store.games)) {
    if (gm.ts < fourDaysAgo && gm.status === "FINAL" && gm.detailFetched) {
      knownDays.add(gm.date.slice(0, 10).replace(/-/g, ""));
    }
  }
  const days = allDays.filter((d) => !knownDays.has(d));

  console.log(`Scanning ${days.length} NBA match days for season ${season}...`);
  await runPool(days, 8, async (day) => {
    try {
      const j = await fetchJson(`${BASE}/scoreboard?dates=${day}`);
      for (const ev of j.events || []) {
        if (Number(ev?.season?.type ?? 2) === 1) continue;
        const comp = ev?.competitions?.[0];
        const comps = comp?.competitors || [];
        const hc = comps.find((c) => c.homeAway === "home");
        const ac = comps.find((c) => c.homeAway === "away");
        if (!hc?.team?.id || !ac?.team?.id) continue;
        const t = ev?.status?.type;
        const status = t?.completed ? "FINAL" : t?.state === "in" ? "LIVE" : "SCHEDULED";
        const odds = comp?.odds?.[0];
        const prev = store.games[ev.id];
        store.games[ev.id] = {
          id: Number(ev.id),
          season,
          date: ev.date,
          ts: Date.parse(ev.date),
          status,
          home: { id: Number(hc.team.id), name: String(hc.team.displayName || hc.team.name), abbr: String(hc.team.abbreviation || ""), logo: hc.team.logo },
          away: { id: Number(ac.team.id), name: String(ac.team.displayName || ac.team.name), abbr: String(ac.team.abbreviation || ""), logo: ac.team.logo },
          score: { home: status !== "SCHEDULED" ? num(hc.score) : null, away: status !== "SCHEDULED" ? num(ac.score) : null },
          spread: Number.isFinite(Number(odds?.spread)) ? Number(odds.spread) : prev?.spread,
          overUnder: Number.isFinite(Number(odds?.overUnder)) ? Number(odds.overUnder) : prev?.overUnder,
          teamStats: prev?.detailFetched ? prev.teamStats : undefined,
          players: prev?.detailFetched ? prev.players : undefined,
          detailFetched: Boolean(prev?.detailFetched),
        };
      }
    } catch {}
  });

  const finished = Object.values(store.games).filter((g) => g.status === "FINAL" && !g.detailFetched);
  console.log(`Fetching boxscores for ${finished.length} newly finished NBA games...`);
  let done = 0;
  await runPool(finished, 10, async (gm) => {
    try {
      const j = await fetchJson(`${BASE}/summary?event=${gm.id}`);
      const bTeams = j?.boxscore?.teams || [];
      const hTB = bTeams.find((t) => t.homeAway === "home" || Number(t.team?.id) === gm.home.id);
      const aTB = bTeams.find((t) => t.homeAway === "away" || Number(t.team?.id) === gm.away.id);
      const parseTS = (arr, pts, oppPts) => {
        const m = new Map();
        for (const s of arr || []) m.set(String(s.name), String(s.displayValue ?? ""));
        const [fgm, fga] = parseMadeAtt(m.get("fieldGoalsMade-fieldGoalsAttempted"));
        const [tpm, tpa] = parseMadeAtt(m.get("threePointFieldGoalsMade-threePointFieldGoalsAttempted"));
        const [ftm, fta] = parseMadeAtt(m.get("freeThrowsMade-freeThrowsAttempted"));
        const reb = num(m.get("totalRebounds")), oreb = num(m.get("offensiveRebounds")), dreb = num(m.get("defensiveRebounds"));
        const ast = num(m.get("assists")), tov = num(m.get("totalTurnovers") || m.get("turnovers"));
        const stl = num(m.get("steals")), blk = num(m.get("blocks"));
        const paintPts = num(m.get("pointsInPaint")), fastBreakPts = num(m.get("fastBreakPoints"));
        const poss = Math.max(70, fga + 0.44 * fta - oreb + tov);
        return { pts, fga, fgm, tpa, tpm, fta, ftm, reb, oreb, dreb, ast, tov, stl, blk, paintPts, fastBreakPts, pace: Math.round(poss * 10) / 10, ortg: Math.round((pts / poss) * 1000) / 10, drtg: Math.round((oppPts / poss) * 1000) / 10 };
      };
      if (hTB?.statistics?.length && aTB?.statistics?.length) {
        gm.teamStats = { home: parseTS(hTB.statistics, gm.score.home, gm.score.away), away: parseTS(aTB.statistics, gm.score.away, gm.score.home) };
      }
      const parsePl = (pb) => {
        const blk = pb?.statistics?.[0];
        if (!blk) return [];
        const keys = blk.keys || [];
        const iMin = keys.indexOf("minutes"), iPts = keys.indexOf("points"), iReb = keys.indexOf("rebounds"), iAst = keys.indexOf("assists"), iFg = keys.indexOf("fieldGoalsMade-fieldGoalsAttempted"), iTp = keys.indexOf("threePointFieldGoalsMade-threePointFieldGoalsAttempted"), iFt = keys.indexOf("freeThrowsMade-freeThrowsAttempted"), iTo = keys.indexOf("turnovers");
        const out = [];
        for (const a of blk.athletes || []) {
          if (a.didNotPlay || !Array.isArray(a.stats) || !a.stats.length) continue;
          const min = iMin >= 0 ? num(a.stats[iMin]) : 0;
          if (min <= 0 || !a.athlete?.id) continue;
          const rawPos = String(a.athlete?.position?.abbreviation || "F");
          const [tpm, tpa] = iTp >= 0 ? parseMadeAtt(a.stats[iTp]) : [0, 0];
          out.push({ id: Number(a.athlete.id), name: String(a.athlete.displayName || a.athlete.shortName), rawPos, pos: mapPos(rawPos), starter: Boolean(a.starter), min, pts: iPts >= 0 ? num(a.stats[iPts]) : 0, reb: iReb >= 0 ? num(a.stats[iReb]) : 0, ast: iAst >= 0 ? num(a.stats[iAst]) : 0, tpm, fga: iFg >= 0 ? parseMadeAtt(a.stats[iFg])[1] : 0, tpa, fta: iFt >= 0 ? parseMadeAtt(a.stats[iFt])[1] : 0, tov: iTo >= 0 ? num(a.stats[iTo]) : 0 });
        }
        return out;
      };
      const bP = j?.boxscore?.players || [];
      const hPB = bP.find((p) => Number(p.team?.id) === gm.home.id);
      const aPB = bP.find((p) => Number(p.team?.id) === gm.away.id);
      gm.players = { home: parsePl(hPB), away: parsePl(aPB) };
      gm.detailFetched = true;
    } catch {}
    done++;
    if (done % 100 === 0) console.log(`  boxscores: ${done}/${finished.length}`);
  });

  store.lastSync = new Date().toISOString();
  store.updatedAt = Date.now();
  fs.mkdirSync(path.dirname(SEED_FILE), { recursive: true });
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(store)), { level: 9 });
  fs.writeFileSync(SEED_FILE, gz);
  console.log(`NBA Seed Done! finished=${finished.length}, total=${Object.keys(store.games).length}, size=${(gz.length / 1024).toFixed(1)} KB`);
}

main().catch((e) => { console.error(e); process.exit(1); });
