/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { loadConfig } from "./football/store";
import { MatchOdds } from "./football/types";
import { BasketLeague, NbaAltPropLine, NbaPropLine, NbaStatKey } from "./nba/types";

const BASE = "https://api.oddspapi.io/v4";
export const ODDSPAPI_TTL_MS = 12 * 60 * 60 * 1000; // 12 saat (aylık 250 kotayı tüm ay rahatça korur)

export const ODDSPAPI_SOCCER_TOURS: Record<number, number> = {
  39: 17, // Premier League
  140: 8, // LaLiga
  135: 23, // Serie A
  78: 35, // Bundesliga
  61: 34, // Ligue 1
  203: 52, // Süper Lig
  88: 37, // Eredivisie
  94: 238, // Primeira Liga
  2: 7, // Şampiyonlar Ligi
  3: 679, // Avrupa Ligi
};

// OddsPapi /v4/odds-by-tournaments tek istekte en fazla 5 lig destekler:
// Grup A (5 Büyük Lig) = 1 istek, Grup B (Süper Lig + Avrupa + diğerleri) = 1 istek
const SOCCER_BATCH_GROUPS: Record<"top5" | "other5", number[]> = {
  top5: [17, 8, 23, 35, 34],
  other5: [52, 7, 679, 37, 238],
};

function soccerGroupForTour(tourId: number): "top5" | "other5" | null {
  if (SOCCER_BATCH_GROUPS.top5.includes(tourId)) return "top5";
  if (SOCCER_BATCH_GROUPS.other5.includes(tourId)) return "other5";
  return null;
}

const BASKET_MARKET_TYPE_MAP: Record<string, NbaStatKey> = {
  "playertotals-points": "pts",
  "playertotals-rebounds": "reb",
  "playertotals-assists": "ast",
  "playertotals-3pointers": "tpm",
  "playertotals-ptsassreb": "pra",
  "playertotals-ptsreb": "pr",
  "playertotals-ptsass": "pa",
  "playertotals-assreb": "ra",
};

const BASKET_MILESTONE_TYPE_MAP: Record<string, NbaStatKey> = {
  "players-points": "pts",
  "players-rebounds": "reb",
  "players-assists": "ast",
  "players-3pointers": "tpm",
  "players-ptsassreb": "pra",
  "players-ptsreb": "pr",
  "players-ptsass": "pa",
  "players-assreb": "ra",
};

interface BasketMarketMeta {
  stat: NbaStatKey;
  line: number;
  overId: string;
  underId: string;
}

interface BasketMilestoneMeta {
  stat: NbaStatKey;
  /** outcomeId -> tam sayı eşik ("3+" -> 3) */
  outcomes: Record<string, number>;
}

interface SoccerMarketMeta {
  kind: "1x2" | "btts" | "total";
  famKey?: string;
  line?: number;
  outcomes: Record<string, string>;
}

interface MarketDict {
  basket: Map<string, BasketMarketMeta>;
  milestones: Map<string, BasketMilestoneMeta>;
  soccer: Map<string, SoccerMarketMeta>;
}

export interface OddsPapiBasketResult {
  source: string | null;
  byPlayer: Map<string, Partial<Record<NbaStatKey, NbaPropLine>>>;
  remainingCredits?: number;
  fetchedAt?: number;
  error?: string;
}

interface BasketBatchItem {
  league: BasketLeague;
  home: string;
  away: string;
  result: OddsPapiBasketResult;
}

interface BasketBatchCache {
  fetchedAt: number;
  expiresAt: number;
  items: BasketBatchItem[];
  error?: string;
}

interface SoccerBatchItem {
  tourId: number;
  home: string;
  away: string;
  odds: MatchOdds;
}

interface SoccerBatchCache {
  fetchedAt: number;
  expiresAt: number;
  items: SoccerBatchItem[];
  error?: string;
}

type G = typeof globalThis & {
  __opMarkets?: MarketDict;
  __opBasketBatch?: BasketBatchCache;
  __opBasketBatchInFlight?: Promise<BasketBatchCache>;
  __opSoccerBatch?: Map<string, SoccerBatchCache>;
  __opSoccerBatchInFlight?: Map<string, Promise<SoccerBatchCache>>;
  __opLastReqAt?: number;
  __opQueue?: Promise<unknown>;
};

const g = globalThis as G;
if (!g.__opSoccerBatch) g.__opSoccerBatch = new Map();
if (!g.__opSoccerBatchInFlight) g.__opSoccerBatchInFlight = new Map();

export function clearOddsPapiCache() {
  g.__opBasketBatch = undefined;
  g.__opSoccerBatch?.clear();
}

export function clearSoccerOddsPapiCache() {
  g.__opSoccerBatch?.clear();
}

export function getOddsPapiBatchMeta() {
  const soccerTimes = [...(g.__opSoccerBatch?.values() ?? [])]
    .map((x) => x.fetchedAt)
    .filter((n) => n > 0);
  return {
    ttlHours: 12,
    basketFetchedAt: g.__opBasketBatch?.fetchedAt ?? null,
    basketExpiresAt: g.__opBasketBatch?.expiresAt ?? null,
    soccerFetchedAt: soccerTimes.length ? Math.max(...soccerTimes) : null,
  };
}

function getApiKey(): string | undefined {
  return loadConfig().oddsPapiKey || process.env.ODDSPAPI_API_KEY;
}

/** OddsPapi rate-limit dostu sıralı istek (/odds-by-tournaments >= 1.2sn + 429 otomatik yeniden deneme) */
function queuedFetch(url: string, minGapMs = 1200): Promise<Response> {
  const run = async (): Promise<Response> => {
    const now = Date.now();
    const wait = Math.max(0, minGapMs - (now - (g.__opLastReqAt ?? 0)));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    g.__opLastReqAt = Date.now();
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(25000) });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 2500));
      g.__opLastReqAt = Date.now();
      return fetch(url, { cache: "no-store", signal: AbortSignal.timeout(25000) });
    }
    return res;
  };
  const next = (g.__opQueue ?? Promise.resolve()).then(run, run);
  g.__opQueue = next;
  return next;
}

function normStr(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(
      /\b(fc|cf|sc|ac|as|sk|fk|afc|ssc|cd|ud|rcd|rb|sv|tsg|vfb|vfl|fsv|bsc|ts|bc|bk|kk|spor|kulubu|club|de|la|el|istanbul|tarfin|beko|jr|sr|ii|iii|iv)\b/g,
      ""
    )
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function flipPlayerName(raw: string): string {
  const parts = String(raw || "").split(",");
  const ordered = parts.length === 2 ? `${parts[1].trim()} ${parts[0].trim()}` : raw.trim();
  return normStr(ordered);
}

function teamMatches(a: string, b: string): boolean {
  const na = normStr(a);
  const nb = normStr(b);
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  const wa = na.split(" ").filter((w) => w.length >= 4);
  const wb = new Set(nb.split(" ").filter((w) => w.length >= 4));
  return wa.some((w) => wb.has(w));
}

/**
 * Sabit sıkıştırılmış market sözlüğünü diskten okur (0 API kredisi!).
 * Dosya yoksa acil durum yedeği olarak /v4/markets'tan bir kez çeker.
 */
async function getMarketDict(apiKey: string): Promise<{ dict: MarketDict | null; error?: string }> {
  if (g.__opMarkets) return { dict: g.__opMarkets };

  try {
    const filePath = path.join(process.cwd(), "src", "data", "oddspapi-markets.json.gz");
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
      const basket = new Map<string, BasketMarketMeta>();
      for (const [id, tuple] of Object.entries<any>(parsed.basket || {})) {
        basket.set(id, {
          stat: tuple[0] as NbaStatKey,
          line: Number(tuple[1]),
          overId: String(tuple[2]),
          underId: String(tuple[3]),
        });
      }
      const milestones = new Map<string, BasketMilestoneMeta>();
      for (const [id, tuple] of Object.entries<any>(parsed.milestones || {})) {
        const outs: Record<string, number> = {};
        for (const [oid, val] of Object.entries<any>(tuple[1] || {})) {
          const n = Number(val);
          if (Number.isFinite(n) && n >= 1) outs[oid] = n;
        }
        if (Object.keys(outs).length > 0) {
          milestones.set(id, { stat: tuple[0] as NbaStatKey, outcomes: outs });
        }
      }
      const soccer = new Map<string, SoccerMarketMeta>();
      for (const [id, tuple] of Object.entries<any>(parsed.soccer || {})) {
        soccer.set(id, {
          kind: tuple[0],
          famKey: tuple[1] ?? undefined,
          line: tuple[2] !== null && tuple[2] !== undefined ? Number(tuple[2]) : undefined,
          outcomes: tuple[3] || {},
        });
      }
      g.__opMarkets = { basket, milestones, soccer };
      return { dict: g.__opMarkets };
    }
  } catch {
    // fallback to network below
  }

  const res = await queuedFetch(`${BASE}/markets?apiKey=${encodeURIComponent(apiKey)}`);
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      return { dict: null, error: `OddsPapi anahtarı geçersiz veya kredi doldu (HTTP ${res.status}).` };
    }
    if (res.status === 429) {
      return { dict: null, error: "OddsPapi hız/kota sınırına ulaşıldı (HTTP 429)." };
    }
    return { dict: null, error: `OddsPapi pazar sözlüğü alınamadı (HTTP ${res.status}).` };
  }
  const raw = await res.json();
  const arr: any[] = Array.isArray(raw) ? raw : Object.values(raw || {});
  const basket = new Map<string, BasketMarketMeta>();
  const milestones = new Map<string, BasketMilestoneMeta>();
  const soccer = new Map<string, SoccerMarketMeta>();

  for (const m of arr) {
    const id = String(m.marketId);
    if (m.sportId === 11 && m.playerProp && m.period === "result") {
      const stat = BASKET_MARKET_TYPE_MAP[String(m.marketType || "")];
      const line = Number(m.handicap);
      if (stat && Number.isFinite(line) && Array.isArray(m.outcomes)) {
        const ov = m.outcomes.find((o: any) => /over/i.test(String(o.outcomeName)));
        const un = m.outcomes.find((o: any) => /under/i.test(String(o.outcomeName)));
        if (ov && un) {
          basket.set(id, { stat, line, overId: String(ov.outcomeId), underId: String(un.outcomeId) });
        }
      }
      const mStat = BASKET_MILESTONE_TYPE_MAP[String(m.marketType || "")];
      if (mStat && Array.isArray(m.outcomes)) {
        const outs: Record<string, number> = {};
        for (const o of m.outcomes) {
          const mm = String(o.outcomeName || "").trim().match(/^(\d+)\+$/);
          if (mm && Number(mm[1]) >= 1) outs[String(o.outcomeId)] = Number(mm[1]);
        }
        if (Object.keys(outs).length > 0) milestones.set(id, { stat: mStat, outcomes: outs });
      }
    } else if (m.sportId === 10 && !m.playerProp) {
      const name = String(m.marketName || "");
      const outcomes: Record<string, string> = {};
      for (const o of m.outcomes || []) outcomes[String(o.outcomeId)] = String(o.outcomeName || "");
      if (id === "101" || name === "Full Time Result") soccer.set(id, { kind: "1x2", outcomes });
      else if (id === "104" || name === "Both Teams To Score") soccer.set(id, { kind: "btts", outcomes });
      else {
        const line = Number(m.handicap);
        if (!Number.isFinite(line)) continue;
        let famKey: string | undefined;
        if (name === "Over Under Full Time") famKey = "goals:total";
        else if (name === "Over Under Team 1") famKey = "goals:home";
        else if (name === "Over Under Team 2") famKey = "goals:away";
        else if (name === "Over Under First Half") famKey = "htGoals:total";
        else if (name === "Corners - Over Under Full Time") famKey = "corners:total";
        else if (name === "Corners - Over Under Team 1") famKey = "corners:home";
        else if (name === "Corners - Over Under Team 2") famKey = "corners:away";
        else if (name === "Bookings - Over Under Full Time" || name === "Yellow Cards - Over Under Full Time")
          famKey = "yellow:total";
        else if (name === "Bookings - Over Under Team 1" || name === "Yellow Cards - Over Under Team 1")
          famKey = "yellow:home";
        else if (name === "Bookings - Over Under Team 2" || name === "Yellow Cards - Over Under Team 2")
          famKey = "yellow:away";
        else if (name === "Shots - Over Under Full Time") famKey = "shots:total";
        else if (name === "Shots On Target - Over Under Full Time") famKey = "sot:total";
        else if (name === "Fouls - Over Under Full Time") famKey = "fouls:total";
        else if (name === "Offsides - Over Under Full Time") famKey = "offsides:total";
        if (famKey) soccer.set(id, { kind: "total", famKey, line, outcomes });
      }
    }
  }

  g.__opMarkets = { basket, milestones, soccer };
  return { dict: g.__opMarkets };
}

function parseBasketMarkets(
  markets: Record<string, any>,
  dict: MarketDict,
  fetchedAt: number
): OddsPapiBasketResult {
  // 1) Standart Alt/Üst + Alternatif Alt/Üst çizgileri (playertotals-*)
  const totalsByKey = new Map<
    string,
    Array<{ stat: NbaStatKey; line: number; over?: number; under?: number; mainLine: boolean }>
  >();

  // 2) "X veya daha fazla" Ek Toplam eşik bahisleri (players-*: 3+ Asist, 5+ Ribaund, 10+ Sayı...)
  const milestonesByKey = new Map<
    string,
    Array<{ stat: NbaStatKey; threshold: number; line: number; overOdds: number }>
  >();

  for (const [mId, mObj] of Object.entries(markets)) {
    if (!mObj?.outcomes) continue;

    const meta = dict.basket.get(mId);
    if (meta) {
      const ovPlayers: Record<string, any> = mObj.outcomes[meta.overId]?.players || {};
      const unPlayers: Record<string, any> = mObj.outcomes[meta.underId]?.players || {};

      const allPids = new Set([...Object.keys(ovPlayers), ...Object.keys(unPlayers)]);
      for (const pid of allPids) {
        const op = ovPlayers[pid];
        const up = unPlayers[pid];
        const rawName = op?.playerName || up?.playerName;
        if (!rawName) continue;
        const over = op?.active !== false && Number(op?.price) > 1.01 ? Number(op.price) : undefined;
        const under = up?.active !== false && Number(up?.price) > 1.01 ? Number(up.price) : undefined;
        if (!over && !under) continue;

        const normP = flipPlayerName(rawName);
        const key = `${normP}::${meta.stat}`;
        const listForKey = totalsByKey.get(key) ?? [];
        listForKey.push({
          stat: meta.stat,
          line: meta.line,
          over: over ? Math.round(over * 100) / 100 : undefined,
          under: under ? Math.round(under * 100) / 100 : undefined,
          mainLine: Boolean(op?.mainLine || up?.mainLine),
        });
        totalsByKey.set(key, listForKey);
      }
      continue;
    }

    const msMeta = dict.milestones.get(mId);
    if (msMeta) {
      for (const [oId, oObj] of Object.entries<any>(mObj.outcomes)) {
        const threshold = msMeta.outcomes[oId];
        if (!threshold || !oObj?.players) continue;
        for (const pObj of Object.values<any>(oObj.players)) {
          if (pObj?.active === false || !pObj?.playerName) continue;
          const price = Number(pObj.price);
          if (!Number.isFinite(price) || price <= 1.02) continue;
          const normP = flipPlayerName(pObj.playerName);
          const key = `${normP}::${msMeta.stat}`;
          const listForKey = milestonesByKey.get(key) ?? [];
          listForKey.push({
            stat: msMeta.stat,
            threshold,
            line: threshold - 0.5, // "3 veya daha fazla" = 2.5 Üst
            overOdds: Math.round(price * 100) / 100,
          });
          milestonesByKey.set(key, listForKey);
        }
      }
    }
  }

  const allKeys = new Set([...totalsByKey.keys(), ...milestonesByKey.keys()]);
  const byPlayer = new Map<string, Partial<Record<NbaStatKey, NbaPropLine>>>();

  for (const key of allKeys) {
    const [normP, stat] = key.split("::") as [string, NbaStatKey];
    const totals = totalsByKey.get(key) ?? [];
    const msList = milestonesByKey.get(key) ?? [];

    const extraLines: NbaAltPropLine[] = [];
    const seenExtra = new Set<string>();

    let primary: NbaPropLine | undefined;

    if (totals.length > 0) {
      totals.sort((a, b) => {
        if (a.mainLine !== b.mainLine) return a.mainLine ? -1 : 1;
        const aBoth = a.over && a.under ? 0 : 1;
        const bBoth = b.over && b.under ? 0 : 1;
        if (aBoth !== bBoth) return aBoth - bBoth;
        const diffA = a.over && a.under ? Math.abs(a.over - a.under) : Math.abs((a.over ?? a.under ?? 3) - 1.85);
        const diffB = b.over && b.under ? Math.abs(b.over - b.under) : Math.abs((b.over ?? b.under ?? 3) - 1.85);
        return diffA - diffB;
      });
      const best = totals[0];
      primary = {
        stat,
        line: best.line,
        overOdds: best.over,
        underOdds: best.under,
        bookmaker: "1xBet",
        isRealLine: true,
      };
      for (const alt of totals.slice(1)) {
        const dk = `alt:${alt.line}`;
        if (seenExtra.has(dk)) continue;
        seenExtra.add(dk);
        extraLines.push({
          stat,
          line: alt.line,
          overOdds: alt.over,
          underOdds: alt.under,
          bookmaker: "1xBet Ek",
          isExtra: true,
        });
      }
    }

    msList.sort((a, b) => a.threshold - b.threshold);
    for (const ms of msList) {
      const dk = `ms:${ms.threshold}`;
      if (seenExtra.has(dk)) continue;
      seenExtra.add(dk);
      extraLines.push({
        stat,
        line: ms.line,
        milestone: ms.threshold,
        overOdds: ms.overOdds,
        bookmaker: "1xBet Ek",
        isExtra: true,
      });
    }

    if (!primary && msList.length > 0) {
      const sortedByOdds = [...msList].sort(
        (a, b) => Math.abs(a.overOdds - 1.75) - Math.abs(b.overOdds - 1.75)
      );
      const pick = sortedByOdds[0];
      primary = {
        stat,
        line: pick.line,
        milestone: pick.threshold,
        overOdds: pick.overOdds,
        bookmaker: "1xBet Ek",
        isRealLine: true,
        isExtra: true,
      };
    }

    if (!primary) continue;
    if (extraLines.length > 0) {
      extraLines.sort((a, b) => a.line - b.line || (a.milestone ? -1 : 1));
      primary.extraLines = extraLines;
    }

    let entry = byPlayer.get(normP);
    if (!entry) byPlayer.set(normP, (entry = {}));
    entry[stat] = primary;
  }

  return {
    source: byPlayer.size > 0 ? "1xBet" : null,
    byPlayer,
    fetchedAt,
  };
}

/**
 * TEK 1 İSTEK ile TÜM NBA (132) + EuroLeague (138) maçlarının canlı 1xBet oyuncu baremlerini çeker
 * ve 12 saat boyunca önbellekte tutar.
 */
async function ensureBasketBatch(apiKey: string, force = false): Promise<BasketBatchCache> {
  if (!force && g.__opBasketBatch && g.__opBasketBatch.expiresAt > Date.now()) {
    return g.__opBasketBatch;
  }
  if (!force && g.__opBasketBatchInFlight) {
    return g.__opBasketBatchInFlight;
  }

  const p = (async (): Promise<BasketBatchCache> => {
    try {
      const { dict, error: dictErr } = await getMarketDict(apiKey);
      if (!dict) {
        return { fetchedAt: 0, expiresAt: Date.now() + 60_000, items: [], error: dictErr };
      }

      const url = `${BASE}/odds-by-tournaments?tournamentIds=132,138&bookmaker=1xbet&verbosity=3&apiKey=${encodeURIComponent(apiKey)}`;
      const res = await queuedFetch(url, 1200);
      if (!res.ok) {
        const msg =
          res.status === 401 || res.status === 403
            ? `OddsPapi (1xBet) kredi kotası doldu veya anahtar geçersiz (HTTP ${res.status}).`
            : res.status === 429
            ? "OddsPapi hız sınırına ulaşıldı (HTTP 429), birkaç saniye sonra tekrar dene."
            : `OddsPapi (1xBet) toplu çekim hatası (HTTP ${res.status}).`;
        return { fetchedAt: 0, expiresAt: Date.now() + 60_000, items: [], error: msg };
      }

      const raw = await res.json();
      const arr: any[] = Array.isArray(raw) ? raw : raw?.fixtures || [];
      const fetchedAt = Date.now();
      const items: BasketBatchItem[] = [];

      for (const fx of arr) {
        const tourId = Number(fx?.tournamentId);
        if (tourId !== 132 && tourId !== 138) continue;
        const home = String(fx?.participant1Name || "");
        const away = String(fx?.participant2Name || "");
        if (!home || !away) continue;
        const markets: Record<string, any> = fx?.bookmakerOdds?.["1xbet"]?.markets || {};
        const parsed = parseBasketMarkets(markets, dict, fetchedAt);
        if (parsed.byPlayer.size > 0) {
          items.push({
            league: tourId === 138 ? "euroleague" : "nba",
            home,
            away,
            result: parsed,
          });
        }
      }

      const batch: BasketBatchCache = {
        fetchedAt,
        expiresAt: fetchedAt + ODDSPAPI_TTL_MS,
        items,
      };
      g.__opBasketBatch = batch;
      return batch;
    } catch {
      return {
        fetchedAt: 0,
        expiresAt: Date.now() + 60_000,
        items: [],
        error: "OddsPapi bağlantısı zaman aşımına uğradı.",
      };
    } finally {
      g.__opBasketBatchInFlight = undefined;
    }
  })();

  g.__opBasketBatchInFlight = p;
  return p;
}

/**
 * OddsPapi 12 saatlik toplu havuzundan NBA / EuroLeague 1xBet oyuncu baremlerini döndürür.
 * allowNetwork=false olsa bile 12 saatlik RAM havuzu doluysa ücretsiz olarak onu kullanır.
 */
export async function fetchOddsPapiBasketProps(
  league: BasketLeague,
  homeName: string,
  awayName: string,
  allowNetwork = true,
  force = false
): Promise<OddsPapiBasketResult> {
  const empty: OddsPapiBasketResult = { source: null, byPlayer: new Map() };

  // Önce 12 saatlik toplu RAM havuzuna bak (0 kredi!)
  if (!force && g.__opBasketBatch && g.__opBasketBatch.expiresAt > Date.now()) {
    const hit = g.__opBasketBatch.items.find(
      (x) =>
        x.league === league &&
        ((teamMatches(x.home, homeName) && teamMatches(x.away, awayName)) ||
          (teamMatches(x.home, awayName) && teamMatches(x.away, homeName)))
    );
    return hit ? hit.result : { ...empty, fetchedAt: g.__opBasketBatch.fetchedAt };
  }

  const apiKey = getApiKey();
  if (!apiKey || !allowNetwork) return empty;

  const batch = await ensureBasketBatch(apiKey, force);
  if (batch.error) return { ...empty, error: batch.error };

  const hit = batch.items.find(
    (x) =>
      x.league === league &&
      ((teamMatches(x.home, homeName) && teamMatches(x.away, awayName)) ||
        (teamMatches(x.home, awayName) && teamMatches(x.away, homeName)))
  );
  return hit ? hit.result : { ...empty, fetchedAt: batch.fetchedAt };
}

function parseSoccerMarkets(markets: Record<string, any>, dict: MarketDict): MatchOdds | null {
  if (Object.keys(markets).length === 0) return null;

  let homeWin: number | undefined;
  let draw: number | undefined;
  let awayWin: number | undefined;
  let bttsYes: number | undefined;
  let bttsNo: number | undefined;
  const lines: Record<string, { over?: number; under?: number }> = {};

  const extractPrice = (oObj: any): number | undefined => {
    if (!oObj) return undefined;
    if (oObj.players) {
      const first: any = Object.values(oObj.players)[0];
      const p = Number(first?.price);
      return first?.active !== false && Number.isFinite(p) && p > 1.01
        ? Math.round(p * 100) / 100
        : undefined;
    }
    const p = Number(oObj.price);
    return Number.isFinite(p) && p > 1.01 ? Math.round(p * 100) / 100 : undefined;
  };

  for (const [mId, mObj] of Object.entries(markets)) {
    const meta = dict.soccer.get(mId);
    if (!meta || !mObj?.outcomes) continue;

    if (meta.kind === "1x2") {
      for (const [oId, oObj] of Object.entries(mObj.outcomes)) {
        const on = (meta.outcomes[oId] || "").toLowerCase();
        const pr = extractPrice(oObj);
        if (!pr) continue;
        if (on === "1" || on.includes("home") || on.includes("team 1")) homeWin = pr;
        else if (on === "x" || on.includes("draw")) draw = pr;
        else if (on === "2" || on.includes("away") || on.includes("team 2")) awayWin = pr;
      }
    } else if (meta.kind === "btts") {
      for (const [oId, oObj] of Object.entries(mObj.outcomes)) {
        const on = (meta.outcomes[oId] || "").toLowerCase();
        const pr = extractPrice(oObj);
        if (!pr) continue;
        if (on === "yes") bttsYes = pr;
        else if (on === "no") bttsNo = pr;
      }
    } else if (meta.kind === "total" && meta.famKey && meta.line !== undefined) {
      let over: number | undefined;
      let under: number | undefined;
      for (const [oId, oObj] of Object.entries(mObj.outcomes)) {
        const on = (meta.outcomes[oId] || "").toLowerCase();
        const pr = extractPrice(oObj);
        if (!pr) continue;
        if (on.includes("over")) over = pr;
        else if (on.includes("under")) under = pr;
      }
      if (over || under) {
        lines[`${meta.famKey}:${meta.line}`] = { over, under };
      }
    }
  }

  const g25 = lines["goals:total:2.5"];
  let totalLine: number | undefined = g25 ? 2.5 : undefined;
  let overOdds: number | undefined = g25?.over;
  let underOdds: number | undefined = g25?.under;
  if (!g25) {
    for (const l of [1.5, 3.5]) {
      const alt = lines[`goals:total:${l}`];
      if (alt) {
        totalLine = l;
        overOdds = alt.over;
        underOdds = alt.under;
        break;
      }
    }
  }

  let doubleChance1X: number | undefined;
  let doubleChanceX2: number | undefined;
  if (homeWin && draw) {
    const p1x = 1 / homeWin + 1 / draw;
    if (p1x > 0 && p1x < 1.05) doubleChance1X = Math.round((0.97 / p1x) * 100) / 100;
  }
  if (awayWin && draw) {
    const px2 = 1 / awayWin + 1 / draw;
    if (px2 > 0 && px2 < 1.05) doubleChanceX2 = Math.round((0.97 / px2) * 100) / 100;
  }

  if (!homeWin && !draw && !awayWin && !bttsYes && Object.keys(lines).length === 0) return null;

  return {
    provider: "1xBet",
    homeWin,
    draw,
    awayWin,
    totalLine,
    overOdds,
    underOdds,
    doubleChance1X,
    doubleChanceX2,
    bttsYes,
    bttsNo,
    lines,
  };
}

/**
 * TEK 1 İSTEK ile 5 Futbol liginin TÜM maçlarını (1xBet MS, ÇŞ, KG, Goller, Kornerler, Kartlar) çeker
 * ve 12 saat boyunca önbellekte tutar.
 */
async function ensureSoccerBatchGroup(
  groupKey: "top5" | "other5",
  apiKey: string,
  force = false
): Promise<SoccerBatchCache> {
  const cached = g.__opSoccerBatch!.get(groupKey);
  if (!force && cached && cached.expiresAt > Date.now()) {
    return cached;
  }
  if (!force && g.__opSoccerBatchInFlight!.has(groupKey)) {
    return g.__opSoccerBatchInFlight!.get(groupKey)!;
  }

  const p = (async (): Promise<SoccerBatchCache> => {
    try {
      const { dict, error: dictErr } = await getMarketDict(apiKey);
      if (!dict) {
        return { fetchedAt: 0, expiresAt: Date.now() + 60_000, items: [], error: dictErr };
      }

      const tourIds = SOCCER_BATCH_GROUPS[groupKey].join(",");
      const url = `${BASE}/odds-by-tournaments?tournamentIds=${tourIds}&bookmaker=1xbet&verbosity=3&apiKey=${encodeURIComponent(apiKey)}`;
      const res = await queuedFetch(url, 1200);
      if (!res.ok) {
        return {
          fetchedAt: 0,
          expiresAt: Date.now() + 60_000,
          items: [],
          error: `OddsPapi Futbol toplu çekim hatası (HTTP ${res.status}).`,
        };
      }

      const raw = await res.json();
      const arr: any[] = Array.isArray(raw) ? raw : raw?.fixtures || [];
      const fetchedAt = Date.now();
      const items: SoccerBatchItem[] = [];

      for (const fx of arr) {
        const tourId = Number(fx?.tournamentId);
        const home = String(fx?.participant1Name || "");
        const away = String(fx?.participant2Name || "");
        if (!home || !away || !tourId) continue;
        const markets: Record<string, any> = fx?.bookmakerOdds?.["1xbet"]?.markets || {};
        const parsed = parseSoccerMarkets(markets, dict);
        if (parsed) {
          items.push({ tourId, home, away, odds: parsed });
        }
      }

      const batch: SoccerBatchCache = {
        fetchedAt,
        expiresAt: fetchedAt + ODDSPAPI_TTL_MS,
        items,
      };
      g.__opSoccerBatch!.set(groupKey, batch);
      return batch;
    } catch {
      return { fetchedAt: 0, expiresAt: Date.now() + 60_000, items: [] };
    } finally {
      g.__opSoccerBatchInFlight!.delete(groupKey);
    }
  })();

  g.__opSoccerBatchInFlight!.set(groupKey, p);
  return p;
}

/**
 * OddsPapi 12 saatlik toplu havuzundan Futbol 1xBet oran & baremlerini döndürür.
 */
export async function fetchOddsPapiFootballOdds(
  leagueId: number,
  homeName: string,
  awayName: string,
  force = false
): Promise<MatchOdds | null> {
  const apiKey = getApiKey();
  const tourId = ODDSPAPI_SOCCER_TOURS[leagueId];
  if (!apiKey || !tourId) return null;

  const groupKey = soccerGroupForTour(tourId);
  if (!groupKey) return null;

  const batch = await ensureSoccerBatchGroup(groupKey, apiKey, force);
  const hit = batch.items.find(
    (x) => x.tourId === tourId && teamMatches(x.home, homeName) && teamMatches(x.away, awayName)
  );
  return hit ? hit.odds : null;
}
