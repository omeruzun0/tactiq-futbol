/* eslint-disable @typescript-eslint/no-explicit-any */
import { loadConfig } from "./football/store";
import { MatchOdds } from "./football/types";
import { BasketLeague, NbaPropLine, NbaStatKey } from "./nba/types";

const BASE = "https://api.oddspapi.io/v4";
const MARKETS_TTL_MS = 24 * 60 * 60 * 1000; // 24 saat (1 istek/gün)
const FIXTURES_TTL_MS = 4 * 60 * 60 * 1000; // 4 saat
const ODDS_TTL_MS = 4 * 60 * 60 * 1000; // 4 saat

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

interface BasketMarketMeta {
  stat: NbaStatKey;
  line: number;
  overId: string;
  underId: string;
}

interface SoccerMarketMeta {
  kind: "1x2" | "btts" | "total";
  famKey?: string;
  line?: number;
  outcomes: Record<string, string>; // outcomeId -> outcomeName
}

interface MarketDict {
  expiresAt: number;
  basket: Map<string, BasketMarketMeta>;
  soccer: Map<string, SoccerMarketMeta>;
}

interface OpFixtureRef {
  fixtureId: string;
  home: string;
  away: string;
  startTime: string;
}

type G = typeof globalThis & {
  __opMarkets?: MarketDict;
  __opFixtures?: Map<number, { expiresAt: number; list: OpFixtureRef[] }>;
  __opBasketOdds?: Map<string, { expiresAt: number; data: OddsPapiBasketResult }>;
  __opSoccerOdds?: Map<string, { expiresAt: number; data: MatchOdds | null }>;
  __opLastReqAt?: number;
  __opQueue?: Promise<unknown>;
};
const g = globalThis as G;
if (!g.__opFixtures) g.__opFixtures = new Map();
if (!g.__opBasketOdds) g.__opBasketOdds = new Map();
if (!g.__opSoccerOdds) g.__opSoccerOdds = new Map();

export function clearOddsPapiCache() {
  g.__opFixtures?.clear();
  g.__opBasketOdds?.clear();
  g.__opSoccerOdds?.clear();
}

function getApiKey(): string | undefined {
  return loadConfig().oddsPapiKey || process.env.ODDSPAPI_API_KEY;
}

/** OddsPapi rate-limit dostu sıralı istek (/fixtures için 2.2sn, /odds için 0.75sn + 429 otomatik yeniden deneme) */
function queuedFetch(url: string, minGapMs = 750): Promise<Response> {
  const run = async (): Promise<Response> => {
    const gap = url.includes("/fixtures") ? Math.max(minGapMs, 2200) : minGapMs;
    const now = Date.now();
    const wait = Math.max(0, gap - (now - (g.__opLastReqAt ?? 0)));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    g.__opLastReqAt = Date.now();
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 2400));
      g.__opLastReqAt = Date.now();
      return fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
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
    .replace(/\b(fc|cf|sc|ac|as|sk|fk|afc|ssc|cd|ud|rcd|rb|sv|tsg|vfb|vfl|fsv|bsc|ts|bc|bk|kk|spor|kulubu|club|de|la|el|istanbul|tarfin|beko|jr|sr|ii|iii|iv)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function flipPlayerName(raw: string): string {
  // "James, LeBron" -> "LeBron James"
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

async function getMarketDict(apiKey: string): Promise<{ dict: MarketDict | null; error?: string }> {
  if (g.__opMarkets && g.__opMarkets.expiresAt > Date.now()) {
    return { dict: g.__opMarkets };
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
    } else if (m.sportId === 10 && !m.playerProp) {
      const name = String(m.marketName || "");
      const outcomes: Record<string, string> = {};
      for (const o of m.outcomes || []) outcomes[String(o.outcomeId)] = String(o.outcomeName || "");

      if (id === "101" || name === "Full Time Result") {
        soccer.set(id, { kind: "1x2", outcomes });
      } else if (id === "104" || name === "Both Teams To Score") {
        soccer.set(id, { kind: "btts", outcomes });
      } else {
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
        else if (name === "Bookings - Over Under Full Time" || name === "Yellow Cards - Over Under Full Time") famKey = "yellow:total";
        else if (name === "Bookings - Over Under Team 1" || name === "Yellow Cards - Over Under Team 1") famKey = "yellow:home";
        else if (name === "Bookings - Over Under Team 2" || name === "Yellow Cards - Over Under Team 2") famKey = "yellow:away";
        else if (name === "Shots - Over Under Full Time") famKey = "shots:total";
        else if (name === "Shots On Target - Over Under Full Time") famKey = "sot:total";
        else if (name === "Fouls - Over Under Full Time") famKey = "fouls:total";
        else if (name === "Offsides - Over Under Full Time") famKey = "offsides:total";

        if (famKey) {
          soccer.set(id, { kind: "total", famKey, line, outcomes });
        }
      }
    }
  }

  const dict: MarketDict = { expiresAt: Date.now() + MARKETS_TTL_MS, basket, soccer };
  g.__opMarkets = dict;
  return { dict };
}

async function getTournamentFixtures(
  tournamentId: number,
  apiKey: string
): Promise<{ list: OpFixtureRef[]; error?: string }> {
  const cached = g.__opFixtures!.get(tournamentId);
  if (cached && cached.expiresAt > Date.now()) return { list: cached.list };

  const from = new Date(Date.now() - 6 * 3600000).toISOString().slice(0, 19) + "Z";
  const to = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 19) + "Z";
  const res = await queuedFetch(
    `${BASE}/fixtures?tournamentId=${tournamentId}&hasOdds=true&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&apiKey=${encodeURIComponent(apiKey)}`
  );
  if (!res.ok) {
    if (res.status === 401 || res.status === 403 || res.status === 429) {
      return { list: [], error: `OddsPapi fikstür kotası/yetkisi (HTTP ${res.status}).` };
    }
    return { list: [] };
  }
  const j = await res.json();
  const arr: any[] = Array.isArray(j) ? j : j?.fixtures || [];
  const list: OpFixtureRef[] = arr
    .filter((f) => f?.fixtureId && f?.participant1Name && f?.participant2Name)
    .map((f) => ({
      fixtureId: String(f.fixtureId),
      home: String(f.participant1Name),
      away: String(f.participant2Name),
      startTime: String(f.startTime || ""),
    }));
  g.__opFixtures!.set(tournamentId, { expiresAt: Date.now() + FIXTURES_TTL_MS, list });
  return { list };
}

export interface OddsPapiBasketResult {
  source: string | null;
  byPlayer: Map<string, Partial<Record<NbaStatKey, NbaPropLine>>>;
  remainingCredits?: number;
  error?: string;
}

/**
 * OddsPapi üzerinden doğrudan 1xBet (Melbet) NBA ve EuroLeague oyuncu baremlerini çeker.
 */
export async function fetchOddsPapiBasketProps(
  league: BasketLeague,
  homeName: string,
  awayName: string,
  allowNetwork = true
): Promise<OddsPapiBasketResult> {
  const cacheKey = `${league}:${normStr(homeName)}@${normStr(awayName)}`;
  const cached = g.__opBasketOdds!.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  const empty: OddsPapiBasketResult = { source: null, byPlayer: new Map() };
  const apiKey = getApiKey();
  if (!apiKey || !allowNetwork) return empty;

  try {
    const { dict, error: dictErr } = await getMarketDict(apiKey);
    if (!dict) return { ...empty, error: dictErr };

    const tourId = league === "euroleague" ? 138 : 132;
    const { list, error: fxErr } = await getTournamentFixtures(tourId, apiKey);
    if (fxErr) return { ...empty, error: fxErr };

    const fx = list.find((f) => teamMatches(f.home, homeName) && teamMatches(f.away, awayName));
    if (!fx) return empty;

    const res = await queuedFetch(
      `${BASE}/odds?fixtureId=${encodeURIComponent(fx.fixtureId)}&bookmakers=1xbet&apiKey=${encodeURIComponent(apiKey)}`
    );
    if (!res.ok) {
      const msg =
        res.status === 401 || res.status === 429
          ? `OddsPapi (1xBet) kredi/hız sınırı (HTTP ${res.status}).`
          : `OddsPapi (1xBet) hatası (HTTP ${res.status}).`;
      return { ...empty, error: msg };
    }
    const j: any = await res.json();
    const markets: Record<string, any> = j?.bookmakerOdds?.["1xbet"]?.markets || {};

    // Her (oyuncu, stat) çifti için tüm açık 1xBet çizgilerini topla, en dengeli ana baremi seç
    const candidates = new Map<
      string,
      Array<{ stat: NbaStatKey; line: number; over?: number; under?: number; mainLine: boolean }>
    >();

    for (const [mId, mObj] of Object.entries(markets)) {
      const meta = dict.basket.get(mId);
      if (!meta || !mObj?.outcomes) continue;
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
        const listForKey = candidates.get(key) ?? [];
        listForKey.push({
          stat: meta.stat,
          line: meta.line,
          over: over ? Math.round(over * 100) / 100 : undefined,
          under: under ? Math.round(under * 100) / 100 : undefined,
          mainLine: Boolean(op?.mainLine || up?.mainLine),
        });
        candidates.set(key, listForKey);
      }
    }

    const byPlayer = new Map<string, Partial<Record<NbaStatKey, NbaPropLine>>>();
    for (const [key, listForKey] of candidates) {
      const [normP, stat] = key.split("::") as [string, NbaStatKey];
      // Ana barem seçimi: mainLine varsa öncelikli, yoksa Over ve Under'ı en dengeli (1.85/1.85'e en yakın) çizgi
      listForKey.sort((a, b) => {
        if (a.mainLine !== b.mainLine) return a.mainLine ? -1 : 1;
        const aBoth = a.over && a.under ? 0 : 1;
        const bBoth = b.over && b.under ? 0 : 1;
        if (aBoth !== bBoth) return aBoth - bBoth;
        const diffA = a.over && a.under ? Math.abs(a.over - a.under) : Math.abs((a.over ?? a.under ?? 3) - 1.85);
        const diffB = b.over && b.under ? Math.abs(b.over - b.under) : Math.abs((b.over ?? b.under ?? 3) - 1.85);
        return diffA - diffB;
      });
      const best = listForKey[0];
      let entry = byPlayer.get(normP);
      if (!entry) byPlayer.set(normP, (entry = {}));
      entry[stat] = {
        stat,
        line: best.line,
        overOdds: best.over,
        underOdds: best.under,
        bookmaker: "1xBet",
        isRealLine: true,
      };
    }

    const result: OddsPapiBasketResult = {
      source: byPlayer.size > 0 ? "1xBet" : null,
      byPlayer,
    };
    g.__opBasketOdds!.set(cacheKey, { expiresAt: Date.now() + ODDS_TTL_MS, data: result });
    return result;
  } catch {
    return empty;
  }
}

/**
 * OddsPapi üzerinden doğrudan 1xBet (Melbet) Futbol oran & baremlerini çeker
 * (MS 1/X/2, Çifte Şans, KG Var/Yok, Tüm Goller, Kornerler, Kartlar).
 */
export async function fetchOddsPapiFootballOdds(
  leagueId: number,
  homeName: string,
  awayName: string
): Promise<MatchOdds | null> {
  const apiKey = getApiKey();
  const tourId = ODDSPAPI_SOCCER_TOURS[leagueId];
  if (!apiKey || !tourId) return null;

  const cacheKey = `${leagueId}:${normStr(homeName)}@${normStr(awayName)}`;
  const cached = g.__opSoccerOdds!.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  try {
    const { dict } = await getMarketDict(apiKey);
    if (!dict) return null;

    const { list } = await getTournamentFixtures(tourId, apiKey);
    const fx = list.find((f) => teamMatches(f.home, homeName) && teamMatches(f.away, awayName));
    if (!fx) {
      g.__opSoccerOdds!.set(cacheKey, { expiresAt: Date.now() + 30 * 60 * 1000, data: null });
      return null;
    }

    const res = await queuedFetch(
      `${BASE}/odds?fixtureId=${encodeURIComponent(fx.fixtureId)}&bookmakers=1xbet&apiKey=${encodeURIComponent(apiKey)}`
    );
    if (!res.ok) return null;
    const j: any = await res.json();
    const markets: Record<string, any> = j?.bookmakerOdds?.["1xbet"]?.markets || {};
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
        return first?.active !== false && Number.isFinite(p) && p > 1.01 ? Math.round(p * 100) / 100 : undefined;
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

    // Ana gol çizgisi (2.5 öncelikli)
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

    const result: MatchOdds = {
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
    g.__opSoccerOdds!.set(cacheKey, { expiresAt: Date.now() + ODDS_TTL_MS, data: result });
    return result;
  } catch {
    return null;
  }
}
