/* eslint-disable @typescript-eslint/no-explicit-any */
import { loadConfig } from "../football/store";
import { NbaPropLine, NbaStatKey } from "./types";

const BASE = "https://api.the-odds-api.com/v4/sports/basketball_nba";
const EVENTS_TTL_MS = 30 * 60 * 1000; // 30 dk (0 kredi)
const PROPS_TTL_MS = 60 * 60 * 1000; // 60 dk (3 kredi/maç kotasını korur)

interface OddsEventRef {
  id: string;
  home_team: string;
  away_team: string;
  commence_time: string;
}

export interface NbaGamePropsResult {
  source: string | null;
  /** key: normalized player name -> stat -> NbaPropLine */
  byPlayer: Map<string, Partial<Record<NbaStatKey, NbaPropLine>>>;
  remainingCredits?: number;
}

type G = typeof globalThis & {
  __nbaEventsCache?: { expiresAt: number; events: OddsEventRef[] };
  __nbaPropsCache?: Map<string, { expiresAt: number; data: NbaGamePropsResult }>;
};
const g = globalThis as G;
if (!g.__nbaPropsCache) g.__nbaPropsCache = new Map();

export function normNbaName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function teamMatches(a: string, b: string): boolean {
  const na = normNbaName(a);
  const nb = normNbaName(b);
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  const la = na.split(" ").pop() || "";
  const lb = nb.split(" ").pop() || "";
  return la.length >= 4 && la === lb;
}

async function getNbaEvents(apiKey: string): Promise<OddsEventRef[]> {
  if (g.__nbaEventsCache && g.__nbaEventsCache.expiresAt > Date.now()) {
    return g.__nbaEventsCache.events;
  }
  const res = await fetch(`${BASE}/events?apiKey=${encodeURIComponent(apiKey)}`, { cache: "no-store" });
  if (!res.ok) return [];
  const events = (await res.json()) as OddsEventRef[];
  g.__nbaEventsCache = { expiresAt: Date.now() + EVENTS_TTL_MS, events };
  return events;
}

const MARKET_MAP: Record<string, NbaStatKey> = {
  player_points: "pts",
  player_rebounds: "reb",
  player_assists: "ast",
  player_threes: "tpm",
  player_points_rebounds_assists: "pra",
  player_points_rebounds: "pr",
  player_points_assists: "pa",
  player_rebounds_assists: "ra",
};

const PREFERRED_BOOKS = ["draftkings", "fanduel", "betmgm", "caesars", "betrivers"];

/**
 * The Odds API üzerinden bir NBA maçı için gerçek oyuncu Sayı, Ribaund, Asist
 * barem ve oranlarını (DraftKings/FanDuel — Stake ile aynı US barem standardı) çeker.
 */
export async function fetchNbaPlayerProps(
  homeName: string,
  awayName: string,
  allowNetwork = true
): Promise<NbaGamePropsResult> {
  const cacheKey = `${normNbaName(homeName)}@${normNbaName(awayName)}`;
  const cached = g.__nbaPropsCache!.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  const empty: NbaGamePropsResult = { source: null, byPlayer: new Map() };
  const apiKey = loadConfig().oddsApiKey;
  if (!apiKey || !allowNetwork) return empty;

  try {
    const events = await getNbaEvents(apiKey);
    const ev = events.find(
      (e) => teamMatches(e.home_team, homeName) && teamMatches(e.away_team, awayName)
    );
    if (!ev) return empty;

    const qs = new URLSearchParams({
      apiKey,
      regions: "us",
      markets: Object.keys(MARKET_MAP).join(","),
      oddsFormat: "decimal",
    });
    const res = await fetch(`${BASE}/events/${ev.id}/odds?${qs}`, { cache: "no-store" });
    if (!res.ok) return empty;

    const remainingCredits = Number(res.headers.get("x-requests-remaining")) || undefined;
    const j: any = await res.json();
    const bookmakers: any[] = j?.bookmakers || [];
    if (!bookmakers.length) return empty;

    // En iyi bookmaker'ı seç (DraftKings / FanDuel öncelikli)
    bookmakers.sort((a, b) => {
      const ia = PREFERRED_BOOKS.indexOf(a.key);
      const ib = PREFERRED_BOOKS.indexOf(b.key);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    const primary = bookmakers[0];
    const byPlayer = new Map<string, Partial<Record<NbaStatKey, NbaPropLine>>>();

    // Primary'den doldur, eksik oyuncu varsa diğer bookmaker'lardan tamamla
    for (const bk of bookmakers) {
      for (const mkt of bk.markets || []) {
        const stat = MARKET_MAP[mkt.key];
        if (!stat) continue;
        // outcomes: [{ name: "Over"|"Under", description: "Nikola Jokic", price: 1.87, point: 26.5 }]
        const grouped = new Map<string, { line: number; over?: number; under?: number }>();
        for (const o of mkt.outcomes || []) {
          const pName = normNbaName(String(o.description || ""));
          const pt = Number(o.point);
          const pr = Number(o.price);
          if (!pName || !Number.isFinite(pt)) continue;
          const cur = grouped.get(pName) ?? { line: pt };
          if (o.name === "Over") cur.over = pr;
          else if (o.name === "Under") cur.under = pr;
          grouped.set(pName, cur);
        }

        for (const [pName, gVal] of grouped) {
          let entry = byPlayer.get(pName);
          if (!entry) byPlayer.set(pName, (entry = {}));
          if (!entry[stat]) {
            entry[stat] = {
              stat,
              line: gVal.line,
              overOdds: gVal.over,
              underOdds: gVal.under,
              bookmaker: String(bk.title || bk.key),
              isRealLine: true,
            };
          }
        }
      }
    }

    const result: NbaGamePropsResult = {
      source: String(primary.title || primary.key),
      byPlayer,
      remainingCredits,
    };
    g.__nbaPropsCache!.set(cacheKey, { expiresAt: Date.now() + PROPS_TTL_MS, data: result });
    return result;
  } catch {
    return empty;
  }
}
