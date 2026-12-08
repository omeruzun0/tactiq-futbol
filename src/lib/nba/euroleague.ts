/* eslint-disable @typescript-eslint/no-explicit-any */
import { NbaPlayerBox, NbaPosGroup, NbaStoredGame, NbaTeamGameStats } from "./types";

const BASE = "https://api-live.euroleague.net/v2/competitions/E/seasons";

/** Club/person string kodundan kararlı sayısal ID üretir */
function hashCodeId(str: string): number {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h) % 9000000 + 100000;
}

function mapEuroPos(raw: string): { rawPos: string; pos: NbaPosGroup } {
  const p = String(raw || "").toLowerCase();
  if (p.includes("center") || p === "c") return { rawPos: "C", pos: "C" };
  if (p.includes("guard") || p === "g" || p === "pg" || p === "sg") return { rawPos: "G", pos: "G" };
  return { rawPos: "F", pos: "F" };
}

function formatPersonName(raw: string): string {
  // "BACON, DWAYNE" -> "Dwayne Bacon"
  const parts = String(raw || "").split(",");
  const ordered = parts.length === 2 ? `${parts[1].trim()} ${parts[0].trim()}` : raw.trim();
  return ordered
    .toLowerCase()
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
    .join(" ");
}

export async function fetchEuroLeagueSchedule(season: number): Promise<NbaStoredGame[]> {
  const res = await fetch(`${BASE}/E${season}/games?limit=450`, { cache: "no-store" });
  if (!res.ok) throw new Error(`EuroLeague HTTP ${res.status}`);
  const j: any = await res.json();
  const list: any[] = j?.data || [];

  const out: NbaStoredGame[] = [];
  for (const g of list) {
    const code = Number(g.gameCode);
    const lClub = g.local?.club;
    const rClub = g.road?.club;
    if (!code || !lClub?.code || !rClub?.code) continue;

    const status: "FINAL" | "LIVE" | "SCHEDULED" = g.played ? "FINAL" : "SCHEDULED";
    out.push({
      id: code,
      season,
      date: g.date,
      ts: Date.parse(g.date),
      status,
      home: {
        id: hashCodeId(String(lClub.code)),
        name: String(lClub.name || lClub.abbreviatedName || lClub.code),
        abbr: String(lClub.tvCode || lClub.code),
        logo: lClub.images?.crest ?? undefined,
      },
      away: {
        id: hashCodeId(String(rClub.code)),
        name: String(rClub.name || rClub.abbreviatedName || rClub.code),
        abbr: String(rClub.tvCode || rClub.code),
        logo: rClub.images?.crest ?? undefined,
      },
      score: {
        home: status === "FINAL" ? Number(g.local?.score ?? 0) : null,
        away: status === "FINAL" ? Number(g.road?.score ?? 0) : null,
      },
    });
  }
  return out;
}

function parseElTeamStats(tot: any, oppPts: number): NbaTeamGameStats {
  const pts = Number(tot?.points ?? 0);
  const fgm = Number(tot?.fieldGoalsMadeTotal ?? 0);
  const fga = Number(tot?.fieldGoalsAttemptedTotal ?? 0);
  const tpm = Number(tot?.fieldGoalsMade3 ?? 0);
  const tpa = Number(tot?.fieldGoalsAttempted3 ?? 0);
  const ftm = Number(tot?.freeThrowsMade ?? 0);
  const fta = Number(tot?.freeThrowsAttempted ?? 0);
  const reb = Number(tot?.totalRebounds ?? 0);
  const oreb = Number(tot?.offensiveRebounds ?? 0);
  const dreb = Number(tot?.defensiveRebounds ?? 0);
  const ast = Number(tot?.assistances ?? 0);
  const tov = Number(tot?.turnovers ?? 0);
  const stl = Number(tot?.steals ?? 0);
  const blk = Number(tot?.blocksFavour ?? 0);
  const fg2m = Number(tot?.fieldGoalsMade2 ?? Math.max(0, fgm - tpm));

  // EuroLeague 40 dk hücum sayısı
  const poss = Math.max(55, fga + 0.44 * fta - oreb + tov);
  return {
    pts,
    fga,
    fgm,
    tpa,
    tpm,
    fta,
    ftm,
    reb,
    oreb,
    dreb,
    ast,
    tov,
    stl,
    blk,
    paintPts: fg2m * 2, // 2 sayılık isabetler boyalı/orta mesafe göstergesi
    fastBreakPts: stl * 1.4,
    pace: Math.round(poss * 10) / 10,
    ortg: Math.round(((pts / poss) * 100) * 10) / 10,
    drtg: Math.round(((oppPts / poss) * 100) * 10) / 10,
  };
}

function parseElPlayers(playersArr: any[]): NbaPlayerBox[] {
  const out: NbaPlayerBox[] = [];
  for (const item of playersArr || []) {
    const st = item.stats || {};
    const sec = Number(st.timePlayed ?? 0);
    if (sec <= 30) continue;
    const person = item.player?.person;
    const rawName = String(person?.name || "");
    const code = String(person?.code || rawName);
    if (!rawName) continue;
    const { rawPos, pos } = mapEuroPos(item.player?.positionName || "");
    out.push({
      id: hashCodeId(`el:${code}`),
      name: formatPersonName(rawName),
      rawPos,
      pos,
      starter: Boolean(st.startFive),
      min: Math.round((sec / 60) * 10) / 10,
      pts: Number(st.points ?? 0),
      reb: Number(st.totalRebounds ?? 0),
      ast: Number(st.assistances ?? 0),
      tpm: Number(st.fieldGoalsMade3 ?? 0),
      fga: Number(st.fieldGoalsAttemptedTotal ?? 0),
      tpa: Number(st.fieldGoalsAttempted3 ?? 0),
      fta: Number(st.freeThrowsAttempted ?? 0),
      tov: Number(st.turnovers ?? 0),
    });
  }
  return out;
}

export async function fetchEuroLeagueGameStats(
  season: number,
  gameCode: number
): Promise<{
  teamStats: { home: NbaTeamGameStats; away: NbaTeamGameStats };
  players: { home: NbaPlayerBox[]; away: NbaPlayerBox[] };
} | null> {
  let j: any = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${BASE}/E${season}/games/${gameCode}/stats`, {
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        j = await res.json();
        break;
      }
      if (res.status === 429) {
        const ra = Number(res.headers.get("retry-after") || 15);
        await new Promise((r) => setTimeout(r, Math.min(20000, Math.max(3000, ra * 1000))));
        continue;
      }
      if (res.status >= 500) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        continue;
      }
      return null;
    } catch {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  if (!j?.local?.total || !j?.road?.total) return null;

  const hPts = Number(j.local.total.points ?? 0);
  const aPts = Number(j.road.total.points ?? 0);
  return {
    teamStats: {
      home: parseElTeamStats(j.local.total, aPts),
      away: parseElTeamStats(j.road.total, hPts),
    },
    players: {
      home: parseElPlayers(j.local.players || []),
      away: parseElPlayers(j.road.players || []),
    },
  };
}
