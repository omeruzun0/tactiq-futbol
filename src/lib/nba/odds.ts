/* eslint-disable @typescript-eslint/no-explicit-any */
import { loadConfig } from "../football/store";
import { fetchOddsPapiBasketProps } from "../oddspapi";
import { BasketLeague, NbaPropLine, NbaStatKey } from "./types";

const BASE = "https://api.the-odds-api.com/v4/sports/basketball_nba";
const EVENTS_TTL_MS = 60 * 60 * 1000; // 60 dk (0 kredi)
const PROPS_TTL_MS = 240 * 60 * 1000; // 4 saat (kota dostu önbellek)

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
  error?: string;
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

async function getNbaEvents(apiKey: string): Promise<{ events: OddsEventRef[]; error?: string }> {
  if (g.__nbaEventsCache && g.__nbaEventsCache.expiresAt > Date.now()) {
    return { events: g.__nbaEventsCache.events };
  }
  const res = await fetch(`${BASE}/events?apiKey=${encodeURIComponent(apiKey)}`, { cache: "no-store" });
  if (!res.ok) {
    if (res.status === 401 || res.status === 429) {
      return { events: [], error: "The Odds API aylık kredi kotası doldu veya anahtar geçersiz (HTTP " + res.status + ")." };
    }
    return { events: [], error: `The Odds API bağlantı hatası (HTTP ${res.status}).` };
  }
  const events = (await res.json()) as OddsEventRef[];
  g.__nbaEventsCache = { expiresAt: Date.now() + EVENTS_TTL_MS, events };
  return { events };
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

const PREFERRED_BOOKS = ["onexbet", "draftkings", "fanduel", "betmgm"];

/**
 * The Odds API üzerinden bir NBA maçı için gerçek oyuncu Sayı, Ribaund, Asist
 * barem ve oranlarını (DraftKings/FanDuel — Stake ile aynı US barem standardı) çeker.
 */
export async function fetchNbaPlayerProps(
  homeName: string,
  awayName: string,
  allowNetwork = true,
  league: BasketLeague = "nba"
): Promise<NbaGamePropsResult> {
  // 1. ÖNCELİK: OddsPapi (Doğrudan 1xBet / Melbet canlı NBA + EuroLeague oyuncu baremleri)
  const cfg = loadConfig();
  if (cfg.oddsPapiKey || process.env.ODDSPAPI_API_KEY) {
    const op = await fetchOddsPapiBasketProps(league, homeName, awayName, allowNetwork);
    if (op.byPlayer.size > 0 || league === "euroleague" || op.error) {
      return op;
    }
  }
  if (league === "euroleague") {
    return {
      source: null,
      byPlayer: new Map(),
      error: allowNetwork ? "EuroLeague canlı 1xBet baremleri için Ayarlar'dan OddsPapi anahtarı ekleyin." : undefined,
    };
  }

  const cacheKey = `${normNbaName(homeName)}@${normNbaName(awayName)}`;
  const cached = g.__nbaPropsCache!.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  const empty: NbaGamePropsResult = { source: null, byPlayer: new Map() };
  const apiKey = loadConfig().oddsApiKey;
  if (!apiKey) {
    return allowNetwork
      ? { ...empty, error: "The Odds API anahtarı tanımlı değil (Ayarlar'dan ekleyebilirsin)." }
      : empty;
  }
  if (!allowNetwork) return empty;

  try {
    const evRes = await getNbaEvents(apiKey);
    if (evRes.error) return { ...empty, error: evRes.error };
    const ev = evRes.events.find(
      (e) => teamMatches(e.home_team, homeName) && teamMatches(e.away_team, awayName)
    );
    if (!ev) return empty;

    const qs = new URLSearchParams({
      apiKey,
      bookmakers: PREFERRED_BOOKS.join(","),
      markets: Object.keys(MARKET_MAP).join(","),
      oddsFormat: "decimal",
    });
    const res = await fetch(`${BASE}/events/${ev.id}/odds?${qs}`, { cache: "no-store" });
    if (!res.ok) {
      const errMsg =
        res.status === 401 || res.status === 429
          ? "The Odds API aylık kredi kotası doldu (HTTP " + res.status + "). Ayarlar'dan yeni anahtar girebilir veya planı yükseltebilirsin."
          : `The Odds API hatası (HTTP ${res.status}).`;
      return { ...empty, error: errMsg };
    }

    const remainingCredits = Number(res.headers.get("x-requests-remaining")) || undefined;
    const j: any = await res.json();
    const bookmakers: any[] = j?.bookmakers || [];
    if (!bookmakers.length) return { ...empty, remainingCredits };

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
