/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  NbaInjuryEntry,
  NbaPlayerBox,
  NbaPosGroup,
  NbaStoredGame,
  NbaTeamGameStats,
} from "./types";

const BASE_PRIMARY = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";
const BASE_MIRROR = "https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba";
const BASE = BASE_PRIMARY;

const ESPN_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: "https://www.espn.com/",
  Origin: "https://www.espn.com",
};

function ymd(d: Date): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

async function fetchJson(url: string): Promise<any> {
  const candidates = url.startsWith(BASE_PRIMARY)
    ? [url, url.replace(BASE_PRIMARY, BASE_MIRROR)]
    : [url];
  let lastStatus = 0;
  for (const u of candidates) {
    try {
      const res = await fetch(u, {
        cache: "no-store",
        headers: ESPN_HEADERS,
        signal: AbortSignal.timeout(12000),
      });
      if (res.ok) return res.json();
      lastStatus = res.status;
    } catch {
      // sıradaki aynayı dene
    }
  }
  throw new Error(`ESPN NBA HTTP ${lastStatus || "ERR"}`);
}

function num(v: unknown): number {
  const n = Number(String(v ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function parseMadeAtt(s: unknown): [number, number] {
  const parts = String(s ?? "").split("-");
  if (parts.length !== 2) return [0, 0];
  return [num(parts[0]), num(parts[1])];
}

export function mapPosGroup(raw: string): NbaPosGroup {
  const p = String(raw || "").toUpperCase();
  if (p.includes("C")) return "C";
  if (p.includes("G")) return "G";
  return "F";
}

function mapStatus(ev: any): "FINAL" | "LIVE" | "SCHEDULED" {
  const type = ev?.status?.type;
  if (!type) return "SCHEDULED";
  if (type.completed) return "FINAL";
  if (type.state === "in") return "LIVE";
  return "SCHEDULED";
}

export async function getNbaMatchDays(season: number): Promise<string[]> {
  const now = new Date();
  // Normal sezon Ekim 18 civarı başlar (preseason'ı elemek için Ekim 20 sonrası!)
  const minDate = new Date(season - 1, 9, 20);
  const maxDate = new Date(now.getTime() + 4 * 86400000);
  const days = new Set<string>();

  try {
    const j = await fetchJson(`${BASE}/scoreboard`);
    const cal: string[] = j?.leagues?.[0]?.calendar || [];
    for (const iso of cal) {
      if (typeof iso !== "string") continue;
      const d = new Date(iso);
      if (d >= minDate && d <= maxDate) days.add(ymd(d));
    }
  } catch {
    // Takvim uç noktası 403/zaman aşımı verirse son 10 gün + 4 gün ileriyi doğrudan üret
    const fallbackStart = new Date(Math.max(minDate.getTime(), now.getTime() - 10 * 86400000));
    for (let t = fallbackStart.getTime(); t <= maxDate.getTime(); t += 86400000) {
      days.add(ymd(new Date(t)));
    }
  }

  // Bugün ve son 4 gün mutlaka listede olsun
  for (let offset = -4; offset <= 3; offset++) {
    const d = new Date(now.getTime() + offset * 86400000);
    if (d >= minDate && d <= maxDate) days.add(ymd(d));
  }

  return [...days].sort();
}

export async function fetchNbaDayEvents(dayYmd: string, season: number): Promise<NbaStoredGame[]> {
  const j = await fetchJson(`${BASE}/scoreboard?dates=${dayYmd}`);
  const events: any[] = j?.events || [];
  const out: NbaStoredGame[] = [];

  for (const ev of events) {
    // Sadece normal sezon (type 2) veya playoff (type 3); preseason (type 1) hariç
    const stype = Number(ev?.season?.type ?? 2);
    if (stype === 1) continue;

    const comp = ev?.competitions?.[0];
    const comps: any[] = comp?.competitors || [];
    const hc = comps.find((c) => c.homeAway === "home");
    const ac = comps.find((c) => c.homeAway === "away");
    if (!hc?.team?.id || !ac?.team?.id) continue;

    const status = mapStatus(ev);
    const odds = comp?.odds?.[0];
    const spread = Number.isFinite(Number(odds?.spread)) ? Number(odds.spread) : undefined;
    const overUnder = Number.isFinite(Number(odds?.overUnder)) ? Number(odds.overUnder) : undefined;

    out.push({
      id: Number(ev.id),
      season,
      date: ev.date,
      ts: Date.parse(ev.date),
      status,
      home: {
        id: Number(hc.team.id),
        name: String(hc.team.displayName || hc.team.name),
        abbr: String(hc.team.abbreviation || ""),
        logo: hc.team.logo ?? undefined,
      },
      away: {
        id: Number(ac.team.id),
        name: String(ac.team.displayName || ac.team.name),
        abbr: String(ac.team.abbreviation || ""),
        logo: ac.team.logo ?? undefined,
      },
      score: {
        home: status !== "SCHEDULED" ? num(hc.score) : null,
        away: status !== "SCHEDULED" ? num(ac.score) : null,
      },
      spread,
      overUnder,
    });
  }
  return out;
}

function parseTeamStats(rawStats: any[], pts: number, oppPts: number): NbaTeamGameStats {
  const map = new Map<string, string>();
  for (const s of rawStats || []) map.set(String(s.name), String(s.displayValue ?? ""));

  const [fgm, fga] = parseMadeAtt(map.get("fieldGoalsMade-fieldGoalsAttempted"));
  const [tpm, tpa] = parseMadeAtt(map.get("threePointFieldGoalsMade-threePointFieldGoalsAttempted"));
  const [ftm, fta] = parseMadeAtt(map.get("freeThrowsMade-freeThrowsAttempted"));
  const reb = num(map.get("totalRebounds"));
  const oreb = num(map.get("offensiveRebounds"));
  const dreb = num(map.get("defensiveRebounds"));
  const ast = num(map.get("assists"));
  const tov = num(map.get("totalTurnovers") || map.get("turnovers"));
  const stl = num(map.get("steals"));
  const blk = num(map.get("blocks"));
  const paintPts = num(map.get("pointsInPaint"));
  const fastBreakPts = num(map.get("fastBreakPoints"));

  // Standart NBA Possessions formülü: FGA + 0.44 * FTA - OREB + TOV
  const poss = Math.max(70, fga + 0.44 * fta - oreb + tov);
  const ortg = Math.round(((pts / poss) * 100) * 10) / 10;
  const drtg = Math.round(((oppPts / poss) * 100) * 10) / 10;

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
    paintPts,
    fastBreakPts,
    pace: Math.round(poss * 10) / 10,
    ortg,
    drtg,
  };
}

function parsePlayers(playerBlock: any): NbaPlayerBox[] {
  const block = playerBlock?.statistics?.[0];
  if (!block) return [];
  const keys: string[] = block.keys || [];
  const idx = (k: string) => keys.indexOf(k);
  const iMin = idx("minutes");
  const iPts = idx("points");
  const iReb = idx("rebounds");
  const iAst = idx("assists");
  const iFg = idx("fieldGoalsMade-fieldGoalsAttempted");
  const iTp = idx("threePointFieldGoalsMade-threePointFieldGoalsAttempted");
  const iFt = idx("freeThrowsMade-freeThrowsAttempted");
  const iTo = idx("turnovers");

  const out: NbaPlayerBox[] = [];
  for (const a of block.athletes || []) {
    if (a.didNotPlay || !Array.isArray(a.stats) || a.stats.length === 0) continue;
    const min = iMin >= 0 ? num(a.stats[iMin]) : 0;
    if (min <= 0) continue;
    const id = Number(a.athlete?.id);
    const name = String(a.athlete?.displayName || a.athlete?.shortName || "");
    if (!id || !name) continue;
    const rawPos = String(a.athlete?.position?.abbreviation || "F");
    const [, fga] = iFg >= 0 ? parseMadeAtt(a.stats[iFg]) : [0, 0];
    const [tpm, tpa] = iTp >= 0 ? parseMadeAtt(a.stats[iTp]) : [0, 0];
    const [, fta] = iFt >= 0 ? parseMadeAtt(a.stats[iFt]) : [0, 0];

    out.push({
      id,
      name,
      rawPos,
      pos: mapPosGroup(rawPos),
      starter: Boolean(a.starter),
      min,
      pts: iPts >= 0 ? num(a.stats[iPts]) : 0,
      reb: iReb >= 0 ? num(a.stats[iReb]) : 0,
      ast: iAst >= 0 ? num(a.stats[iAst]) : 0,
      tpm,
      fga,
      tpa,
      fta,
      tov: iTo >= 0 ? num(a.stats[iTo]) : 0,
    });
  }
  return out;
}

export async function fetchNbaGameSummary(game: NbaStoredGame): Promise<{
  teamStats?: { home: NbaTeamGameStats; away: NbaTeamGameStats };
  players?: { home: NbaPlayerBox[]; away: NbaPlayerBox[] };
  spread?: number;
  overUnder?: number;
  injuries: { home: NbaInjuryEntry[]; away: NbaInjuryEntry[] };
}> {
  const j = await fetchJson(`${BASE}/summary?event=${game.id}`);

  // Takım istatistikleri
  const bTeams: any[] = j?.boxscore?.teams || [];
  const hTeamBox = bTeams.find((t) => t.homeAway === "home" || Number(t.team?.id) === game.home.id);
  const aTeamBox = bTeams.find((t) => t.homeAway === "away" || Number(t.team?.id) === game.away.id);

  let teamStats: { home: NbaTeamGameStats; away: NbaTeamGameStats } | undefined;
  if (hTeamBox?.statistics?.length && aTeamBox?.statistics?.length && game.score.home !== null && game.score.away !== null) {
    teamStats = {
      home: parseTeamStats(hTeamBox.statistics, game.score.home, game.score.away),
      away: parseTeamStats(aTeamBox.statistics, game.score.away, game.score.home),
    };
  }

  // Oyuncu boxscore
  const bPlayers: any[] = j?.boxscore?.players || [];
  const hPBox = bPlayers.find((p) => Number(p.team?.id) === game.home.id);
  const aPBox = bPlayers.find((p) => Number(p.team?.id) === game.away.id);
  const homePlayers = parsePlayers(hPBox);
  const awayPlayers = parsePlayers(aPBox);

  // Canlı sakatlık raporu
  const injuries: { home: NbaInjuryEntry[]; away: NbaInjuryEntry[] } = { home: [], away: [] };
  for (const grp of j?.injuries || []) {
    const tid = Number(grp.team?.id);
    const bucket = tid === game.home.id ? injuries.home : tid === game.away.id ? injuries.away : null;
    if (!bucket) continue;
    for (const inj of grp.injuries || []) {
      bucket.push({
        playerId: inj.athlete?.id ? Number(inj.athlete.id) : undefined,
        name: String(inj.athlete?.displayName || ""),
        status: String(inj.status || ""),
        detail: inj.details?.detail || inj.shortComment || undefined,
      });
    }
  }

  // Canlı spread / overUnder
  const pc = j?.pickcenter?.[0] || j?.odds?.[0];
  const spread = Number.isFinite(Number(pc?.spread)) ? Number(pc.spread) : game.spread;
  const overUnder = Number.isFinite(Number(pc?.overUnder)) ? Number(pc.overUnder) : game.overUnder;

  return {
    teamStats,
    players: homePlayers.length || awayPlayers.length ? { home: homePlayers, away: awayPlayers } : undefined,
    spread,
    overUnder,
    injuries,
  };
}
