export interface LeagueDef {
  id: number;
  name: string;
  country: string;
  type: "league" | "europe";
  espnSlug: string;
  oddsApiKey: string;
}

/** Takip edilen büyük ligler ve Avrupa kupaları */
export const ALL_LEAGUES: LeagueDef[] = [
  { id: 39, name: "Premier League", country: "İngiltere", type: "league", espnSlug: "eng.1", oddsApiKey: "soccer_epl" },
  { id: 140, name: "LaLiga", country: "İspanya", type: "league", espnSlug: "esp.1", oddsApiKey: "soccer_spain_la_liga" },
  { id: 135, name: "Serie A", country: "İtalya", type: "league", espnSlug: "ita.1", oddsApiKey: "soccer_italy_serie_a" },
  { id: 78, name: "Bundesliga", country: "Almanya", type: "league", espnSlug: "ger.1", oddsApiKey: "soccer_germany_bundesliga" },
  { id: 61, name: "Ligue 1", country: "Fransa", type: "league", espnSlug: "fra.1", oddsApiKey: "soccer_france_ligue_one" },
  { id: 203, name: "Süper Lig", country: "Türkiye", type: "league", espnSlug: "tur.1", oddsApiKey: "soccer_turkey_super_league" },
  { id: 88, name: "Eredivisie", country: "Hollanda", type: "league", espnSlug: "ned.1", oddsApiKey: "soccer_netherlands_eredivisie" },
  { id: 94, name: "Primeira Liga", country: "Portekiz", type: "league", espnSlug: "por.1", oddsApiKey: "soccer_portugal_primeira_liga" },
  { id: 2, name: "Şampiyonlar Ligi", country: "Avrupa", type: "europe", espnSlug: "uefa.champions", oddsApiKey: "soccer_uefa_champs_league" },
  { id: 3, name: "Avrupa Ligi", country: "Avrupa", type: "europe", espnSlug: "uefa.europa", oddsApiKey: "soccer_uefa_europa_league" },
];

export const DEFAULT_LEAGUE_IDS = ALL_LEAGUES.map((l) => l.id);

export function leagueById(id: number): LeagueDef | undefined {
  return ALL_LEAGUES.find((l) => l.id === id);
}

export function isEuropeLeague(id: number): boolean {
  return leagueById(id)?.type === "europe";
}

/** 2026-27 sezonu için 2026 döner (Temmuz ve sonrası yeni sezon). */
export function currentSeason(now = new Date()): number {
  return now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
}
