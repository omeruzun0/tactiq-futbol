import { loadNbaStore } from "./store";
import {
  BasketLeague,
  NBA_STYLE_LABELS,
  NbaPlayerBox,
  NbaPosGroup,
  NbaStatKey,
  NbaStoreData,
  NbaStoredGame,
  NbaStyleKey,
  NbaTeamGameStats,
  NbaTeamProfileView,
} from "./types";

export interface NbaTeamMatch {
  gameId: number;
  ts: number;
  date: string;
  isHome: boolean;
  teamId: number;
  oppId: number;
  oppName: string;
  oppAbbr: string;
  ptsFor: number;
  ptsAgainst: number;
  st?: NbaTeamGameStats;
  oppSt?: NbaTeamGameStats;
  players: NbaPlayerBox[];
  oppPlayers: NbaPlayerBox[];
}

export interface NbaTeamAgg {
  id: number;
  name: string;
  abbr: string;
  logo?: string;
  matches: NbaTeamMatch[];
  rawStyle: Partial<Record<NbaStyleKey, number>>;
  zStyle: Partial<Record<NbaStyleKey, number>>;
  pctStyle: Partial<Record<NbaStyleKey, number>>;
  pace: number;
  ortg: number;
  drtg: number;
  dvp: Record<NbaPosGroup, { pts: number; reb: number; ast: number; tpm: number }>;
}

export interface NbaDataset {
  league: BasketLeague;
  builtFrom: number;
  teams: Map<number, NbaTeamAgg>;
  games: Record<string, NbaStoredGame>;
  leaguePace: number;
}

type G = typeof globalThis & { __basketDatasets?: Partial<Record<BasketLeague, NbaDataset>> };
const g = globalThis as G;
if (!g.__basketDatasets) g.__basketDatasets = {};

export function getNbaDataset(league: BasketLeague = "nba"): NbaDataset {
  const store = loadNbaStore(league);
  const existing = g.__basketDatasets![league];
  if (existing && existing.builtFrom === store.updatedAt) return existing;
  const ds = buildNbaDataset(store, league);
  g.__basketDatasets![league] = ds;
  return ds;
}

function mean(a: number[]): number {
  return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
}

function buildNbaDataset(store: NbaStoreData, league: BasketLeague): NbaDataset {
  const teams = new Map<number, NbaTeamAgg>();
  const defaultPace = league === "euroleague" ? 72 : 99;
  const ensure = (ref: { id: number; name: string; abbr: string; logo?: string }) => {
    let t = teams.get(ref.id);
    if (!t) {
      t = {
        id: ref.id,
        name: ref.name,
        abbr: ref.abbr,
        logo: ref.logo,
        matches: [],
        rawStyle: {},
        zStyle: {},
        pctStyle: {},
        pace: defaultPace,
        ortg: 112,
        drtg: 112,
        dvp: {
          G: { pts: 1, reb: 1, ast: 1, tpm: 1 },
          F: { pts: 1, reb: 1, ast: 1, tpm: 1 },
          C: { pts: 1, reb: 1, ast: 1, tpm: 1 },
        },
      };
      teams.set(ref.id, t);
    }
    return t;
  };

  for (const gm of Object.values(store.games)) {
    ensure(gm.home);
    ensure(gm.away);
  }

  const finished = Object.values(store.games)
    .filter((gm) => gm.status === "FINAL" && gm.score.home !== null && gm.score.away !== null)
    .sort((a, b) => a.ts - b.ts);

  for (const gm of finished) {
    ensure(gm.home).matches.push({
      gameId: gm.id,
      ts: gm.ts,
      date: gm.date,
      isHome: true,
      teamId: gm.home.id,
      oppId: gm.away.id,
      oppName: gm.away.name,
      oppAbbr: gm.away.abbr,
      ptsFor: gm.score.home!,
      ptsAgainst: gm.score.away!,
      st: gm.teamStats?.home,
      oppSt: gm.teamStats?.away,
      players: gm.players?.home ?? [],
      oppPlayers: gm.players?.away ?? [],
    });
    ensure(gm.away).matches.push({
      gameId: gm.id,
      ts: gm.ts,
      date: gm.date,
      isHome: false,
      teamId: gm.away.id,
      oppId: gm.home.id,
      oppName: gm.home.name,
      oppAbbr: gm.home.abbr,
      ptsFor: gm.score.away!,
      ptsAgainst: gm.score.home!,
      st: gm.teamStats?.away,
      oppSt: gm.teamStats?.home,
      players: gm.players?.away ?? [],
      oppPlayers: gm.players?.home ?? [],
    });
  }

  const allPaces: number[] = [];
  for (const t of teams.values()) {
    const withSt = t.matches.filter((m) => m.st && m.oppSt);
    if (!withSt.length) continue;
    const pace = mean(withSt.map((m) => (m.st!.pace + m.oppSt!.pace) / 2));
    const ortg = mean(withSt.map((m) => m.st!.ortg));
    const drtg = mean(withSt.map((m) => m.st!.drtg));
    const threeRate = mean(withSt.map((m) => m.st!.tpa / Math.max(1, m.st!.fga)));
    const paintShare = mean(withSt.map((m) => m.st!.paintPts / Math.max(1, m.st!.pts)));
    const fastBreakShare = mean(withSt.map((m) => m.st!.fastBreakPts / Math.max(1, m.st!.pts)));
    const rebRate = mean(withSt.map((m) => m.st!.reb / Math.max(1, m.st!.reb + m.oppSt!.reb)));
    const astRate = mean(withSt.map((m) => m.st!.ast / Math.max(1, m.st!.fgm)));
    const tovForced = mean(withSt.map((m) => m.oppSt!.tov));

    t.pace = Math.round(pace * 10) / 10;
    t.ortg = Math.round(ortg * 10) / 10;
    t.drtg = Math.round(drtg * 10) / 10;
    allPaces.push(pace);

    t.rawStyle = {
      pace,
      ortg,
      drtg,
      threeRate,
      paintShare,
      fastBreakShare,
      rebRate,
      astRate,
      tovForced,
    };
  }

  const leaguePace = allPaces.length ? mean(allPaces) : defaultPace;

  const styleKeys = Object.keys(NBA_STYLE_LABELS) as NbaStyleKey[];
  for (const k of styleKeys) {
    const vals = [...teams.values()]
      .map((t) => t.rawStyle[k])
      .filter((v): v is number => v !== undefined && Number.isFinite(v));
    if (vals.length < 4) continue;
    const mu = mean(vals);
    const sd = Math.sqrt(vals.reduce((s, x) => s + (x - mu) ** 2, 0) / vals.length) || 1;
    const sorted = [...vals].sort((a, b) => a - b);
    for (const t of teams.values()) {
      const v = t.rawStyle[k];
      if (v === undefined) continue;
      t.zStyle[k] = (v - mu) / sd;
      const below = sorted.filter((x) => x < v).length;
      const eq = sorted.filter((x) => x === v).length;
      t.pctStyle[k] = Math.round(((below + eq / 2) / sorted.length) * 100);
    }
  }

  // Mevki Bazlı Savunma (DvP): PTS, REB, AST, 3PT (tpm)
  const lgDvp: Record<NbaPosGroup, { min: number; pts: number; reb: number; ast: number; tpm: number }> = {
    G: { min: 0, pts: 0, reb: 0, ast: 0, tpm: 0 },
    F: { min: 0, pts: 0, reb: 0, ast: 0, tpm: 0 },
    C: { min: 0, pts: 0, reb: 0, ast: 0, tpm: 0 },
  };
  const teamDvpRaw = new Map<
    number,
    Record<NbaPosGroup, { min: number; pts: number; reb: number; ast: number; tpm: number; games: number }>
  >();

  for (const t of teams.values()) {
    const acc = {
      G: { min: 0, pts: 0, reb: 0, ast: 0, tpm: 0, games: 0 },
      F: { min: 0, pts: 0, reb: 0, ast: 0, tpm: 0, games: 0 },
      C: { min: 0, pts: 0, reb: 0, ast: 0, tpm: 0, games: 0 },
    };
    for (const m of t.matches) {
      if (!m.oppPlayers.length) continue;
      acc.G.games++;
      acc.F.games++;
      acc.C.games++;
      for (const p of m.oppPlayers) {
        if (p.min < 5) continue;
        const tpm = p.tpm ?? 0;
        acc[p.pos].min += p.min;
        acc[p.pos].pts += p.pts;
        acc[p.pos].reb += p.reb;
        acc[p.pos].ast += p.ast;
        acc[p.pos].tpm += tpm;
        lgDvp[p.pos].min += p.min;
        lgDvp[p.pos].pts += p.pts;
        lgDvp[p.pos].reb += p.reb;
        lgDvp[p.pos].ast += p.ast;
        lgDvp[p.pos].tpm += tpm;
      }
    }
    teamDvpRaw.set(t.id, acc);
  }

  const POSITIONS: NbaPosGroup[] = ["G", "F", "C"];
  for (const t of teams.values()) {
    const raw = teamDvpRaw.get(t.id);
    if (!raw) continue;
    for (const pos of POSITIONS) {
      const lg = lgDvp[pos];
      const tr = raw[pos];
      if (lg.min < 80 || tr.min < 40) continue;
      const n = tr.games;
      const shrink = (ratio: number) => Math.round(((n * ratio + 8 * 1) / (n + 8)) * 1000) / 1000;
      const lgTpm = lg.tpm / lg.min;
      t.dvp[pos] = {
        pts: shrink(tr.pts / tr.min / (lg.pts / lg.min)),
        reb: shrink(tr.reb / tr.min / (lg.reb / lg.min)),
        ast: shrink(tr.ast / tr.min / (lg.ast / lg.min)),
        tpm: lgTpm > 0 ? shrink(tr.tpm / tr.min / lgTpm) : 1,
      };
    }
  }

  return { league, builtFrom: store.updatedAt, teams, games: store.games, leaguePace };
}

const STAT_STYLE_WEIGHTS: Record<NbaStatKey, Partial<Record<NbaStyleKey, number>>> = {
  pts: { pace: 2.2, drtg: 2.2, threeRate: 1.1, paintShare: 1.1, tovForced: 1.0, fastBreakShare: 0.8 },
  reb: { pace: 1.8, rebRate: 2.5, threeRate: 1.5, paintShare: 1.3, drtg: 1.0 },
  ast: { pace: 2.0, drtg: 1.8, tovForced: 1.8, threeRate: 1.1, paintShare: 1.1 },
  tpm: { pace: 1.9, drtg: 1.8, threeRate: 2.4, paintShare: 1.2, tovForced: 1.0 },
  pra: { pace: 2.2, drtg: 2.0, rebRate: 1.6, tovForced: 1.2, threeRate: 1.1, paintShare: 1.1 },
  pr: { pace: 2.1, drtg: 2.0, rebRate: 2.0, paintShare: 1.3, threeRate: 1.2 },
  pa: { pace: 2.2, drtg: 2.1, tovForced: 1.5, threeRate: 1.1, fastBreakShare: 0.9 },
  ra: { pace: 1.9, rebRate: 2.2, tovForced: 1.5, drtg: 1.3, threeRate: 1.2 },
};

export function nbaStyleSimilarity(
  ds: NbaDataset,
  oppAId: number,
  targetOppId: number,
  stat: NbaStatKey
): number {
  if (oppAId === targetOppId) return 1;
  const a = ds.teams.get(oppAId);
  const b = ds.teams.get(targetOppId);
  if (!a || !b) return 0.35;
  const w = STAT_STYLE_WEIGHTS[stat];
  let num = 0;
  let den = 0;
  for (const k of Object.keys(w) as NbaStyleKey[]) {
    const za = a.zStyle[k];
    const zb = b.zStyle[k];
    const wk = w[k] ?? 0;
    if (za === undefined || zb === undefined || wk <= 0) continue;
    num += wk * (za - zb) ** 2;
    den += wk;
  }
  if (den === 0) return 0.35;
  return Math.exp(-(num / den) / (2 * 0.85 * 0.85));
}

export function isBackToBack(team: NbaTeamAgg, gameTs: number): boolean {
  const prev = team.matches.filter((m) => m.ts < gameTs - 2 * 3600000).pop();
  if (!prev) return false;
  return (gameTs - prev.ts) / 3600000 <= 30;
}

export function nbaStyleLabel(t: NbaTeamAgg): string {
  const z = t.zStyle;
  const tags: string[] = [];
  if ((z.pace ?? 0) > 0.7) tags.push("Yüksek tempolu");
  else if ((z.pace ?? 0) < -0.7) tags.push("Yavaş tempolu");
  if ((z.drtg ?? 0) < -0.7) tags.push("elit savunma");
  else if ((z.drtg ?? 0) > 0.7) tags.push("zayıf savunma");
  if ((z.threeRate ?? 0) > 0.75) tags.push("üçlük ağırlıklı");
  if ((z.paintShare ?? 0) > 0.75) tags.push("boyalı alan odaklı");
  if ((z.rebRate ?? 0) > 0.75) tags.push("güçlü ribaund");
  if ((z.tovForced ?? 0) > 0.75) tags.push("baskılı savunma");
  return tags.length ? tags.join(", ") : "Dengeli profil";
}

export function teamProfileView(t: NbaTeamAgg, gameTs: number): NbaTeamProfileView {
  const wins = t.matches.filter((m) => m.ptsFor > m.ptsAgainst).length;
  return {
    id: t.id,
    name: t.name,
    abbr: t.abbr,
    logo: t.logo,
    played: t.matches.length,
    wins,
    losses: t.matches.length - wins,
    pace: t.pace,
    ortg: t.ortg,
    drtg: t.drtg,
    isBackToBack: isBackToBack(t, gameTs),
    styleLabel: nbaStyleLabel(t),
    percentiles: t.pctStyle,
    dvp: t.dvp,
  };
}
