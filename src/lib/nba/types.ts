export type BasketLeague = "nba" | "euroleague";
export type NbaStatKey = "pts" | "reb" | "ast" | "tpm" | "pra" | "pr" | "pa" | "ra";
export type NbaPosGroup = "G" | "F" | "C";

export interface NbaTeamRef {
  id: number;
  name: string;
  abbr: string;
  logo?: string;
}

export interface NbaTeamGameStats {
  pts: number;
  fga: number;
  fgm: number;
  tpa: number;
  tpm: number;
  fta: number;
  ftm: number;
  reb: number;
  oreb: number;
  dreb: number;
  ast: number;
  tov: number;
  stl: number;
  blk: number;
  paintPts: number;
  fastBreakPts: number;
  pace: number;
  ortg: number;
  drtg: number;
}

export interface NbaPlayerBox {
  id: number;
  name: string;
  rawPos: string;
  pos: NbaPosGroup;
  starter: boolean;
  min: number;
  pts: number;
  reb: number;
  ast: number;
  tpm?: number;
  fga: number;
  tpa: number;
  fta: number;
  tov: number;
}

export interface NbaStoredGame {
  id: number;
  season: number;
  date: string;
  ts: number;
  status: "FINAL" | "LIVE" | "SCHEDULED";
  home: NbaTeamRef;
  away: NbaTeamRef;
  score: { home: number | null; away: number | null };
  spread?: number;
  overUnder?: number;
  teamStats?: { home: NbaTeamGameStats; away: NbaTeamGameStats };
  players?: { home: NbaPlayerBox[]; away: NbaPlayerBox[] };
  detailFetched?: boolean;
}

export interface NbaStoreData {
  version: number;
  season: number;
  games: Record<string, NbaStoredGame>;
  lastSync?: string;
  updatedAt: number;
}

export interface NbaInjuryEntry {
  playerId?: number;
  name: string;
  status: string;
  detail?: string;
}

export interface NbaAltPropLine {
  stat: NbaStatKey;
  /** Matematiksel barem (ör. "3 veya daha fazla" -> 2.5, alternatif alt/üst -> 19.5) */
  line: number;
  /** "3 veya daha fazla" tarzı tam sayı eşik bahsi ise 3, 5, 10... */
  milestone?: number;
  overOdds?: number;
  underOdds?: number;
  bookmaker?: string;
  isExtra?: boolean;
}

export interface NbaPropLine {
  stat: NbaStatKey;
  line: number;
  overOdds?: number;
  underOdds?: number;
  bookmaker?: string;
  isRealLine: boolean;
  /** Ana toplam yokken doğrudan Ek Toplam (ör. "3 veya daha fazla") üzerinden açıldıysa */
  milestone?: number;
  isExtra?: boolean;
  /** 1xBet Ek Toplamlar: açık "… veya daha fazla" + alternatif alt/üst baremleri */
  extraLines?: NbaAltPropLine[];
}

export type NbaStyleKey =
  | "pace"
  | "ortg"
  | "drtg"
  | "threeRate"
  | "paintShare"
  | "fastBreakShare"
  | "rebRate"
  | "astRate"
  | "tovForced";

export const NBA_STYLE_LABELS: Record<NbaStyleKey, string> = {
  pace: "Tempo (Pace)",
  ortg: "Hücum Verimliliği (ORtg)",
  drtg: "Savunma Verimliliği (DRtg)",
  threeRate: "Üçlük Ağırlığı",
  paintShare: "Boyalı Alan Oyunu",
  fastBreakShare: "Hızlı Hücum",
  rebRate: "Ribaund Gücü",
  astRate: "Pas & Asist Paylaşımı",
  tovForced: "Savunma Baskısı (Top Kaybı)",
};

export interface NbaTeamProfileView {
  id: number;
  name: string;
  abbr: string;
  logo?: string;
  played: number;
  wins: number;
  losses: number;
  pace: number;
  ortg: number;
  drtg: number;
  isBackToBack: boolean;
  styleLabel: string;
  percentiles: Partial<Record<NbaStyleKey, number>>;
  dvp: Record<NbaPosGroup, { pts: number; reb: number; ast: number; tpm: number }>;
}

export interface NbaPlayerGameLog {
  gameId: number;
  date: string;
  opponent: string;
  oppAbbr: string;
  isHome: boolean;
  min: number;
  pts: number;
  reb: number;
  ast: number;
  tpm: number;
  pra: number;
  pr: number;
  pa: number;
  ra: number;
  similarity: number;
}

export interface NbaPropEvaluation {
  stat: NbaStatKey;
  statLabel: string;
  projected: number;
  seasonAvg: number;
  l5Avg: number;
  l10Avg: number;
  similarAvg: number | null;
  homeAvg: number | null;
  awayAvg: number | null;
  h2hValues: number[];
  h2hAvg: number | null;
  stdDev: number;
  line: number;
  isRealLine: boolean;
  /** Ek Toplam ("3 veya daha fazla" veya alternatif barem) ise true */
  isExtra?: boolean;
  /** "3 veya daha fazla" eşik bahsi ise tam sayı eşiği (3, 5, 10...) */
  milestone?: number;
  /** Oyuncunun bu istatistikteki diğer açık 1xBet Ek Toplam seçenekleri */
  extraLines?: NbaAltPropLine[];
  bookmaker?: string;
  overOdds?: number;
  underOdds?: number;
  overProb: number;
  underProb: number;
  bestSide: "over" | "under";
  bestProb: number;
  bestOdds?: number;
  fairOdds: number;
  valueEdge?: number;
  confidence: number;
  hits: {
    l5: { hit: number; total: number };
    l10: { hit: number; total: number };
    season: { hit: number; total: number };
    similar: { hit: number; total: number };
  };
  l5Values: Array<{ val: number; opp: string; min: number; hit: boolean }>;
  factors: string[];
}

export interface NbaPlayerAnalysis {
  id: number;
  name: string;
  teamId: number;
  teamAbbr: string;
  side: "home" | "away";
  rawPos: string;
  pos: NbaPosGroup;
  gamesPlayed: number;
  avgMin: number;
  projMin: number;
  injuryStatus?: string;
  missing: boolean;
  props: Record<NbaStatKey, NbaPropEvaluation>;
  bestProp: NbaPropEvaluation;
  recentLogs: NbaPlayerGameLog[];
  similarLogs: NbaPlayerGameLog[];
}

export interface NbaGameAnalysis {
  league: BasketLeague;
  game: {
    id: number;
    date: string;
    status: string;
    spread?: number;
    overUnder?: number;
    blowoutRisk: "Düşük" | "Orta" | "Yüksek";
  };
  home: NbaTeamProfileView;
  away: NbaTeamProfileView;
  injuries: { home: NbaInjuryEntry[]; away: NbaInjuryEntry[] };
  oddsSource: string | null;
  hasRealProps: boolean;
  players: NbaPlayerAnalysis[];
  topPicks: Array<{
    playerId: number;
    playerName: string;
    teamAbbr: string;
    pos: NbaPosGroup;
    prop: NbaPropEvaluation;
  }>;
  missingPlayerIds: number[];
  generatedAt: string;
}
