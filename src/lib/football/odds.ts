/* eslint-disable @typescript-eslint/no-explicit-any */
import { leagueById } from "./leagues";
import { loadConfig } from "./store";
import { MatchOdds } from "./types";
import { fetchOddsPapiFootballOdds } from "../oddspapi";

const ESPN_BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer";
const ODDS_API_BASE = "https://api.the-odds-api.com/v4/sports";

const ESPN_TTL_MS = 10 * 60 * 1000; // 10 dk
const ODDS_API_TTL_MS = 180 * 60 * 1000; // 3 saat (aylık 500 istek kotasını korur)

interface OddsApiEvent {
  home_team: string;
  away_team: string;
  odds: MatchOdds;
}

type G = typeof globalThis & {
  __oddsCache?: Map<number, { expiresAt: number; odds: MatchOdds | null }>;
  __oddsApiLeagueCache?: Map<string, { expiresAt: number; events: OddsApiEvent[] }>;
};
const g = globalThis as G;
if (!g.__oddsCache) g.__oddsCache = new Map();
if (!g.__oddsApiLeagueCache) g.__oddsApiLeagueCache = new Map();

export function clearOddsCache() {
  g.__oddsCache?.clear();
  g.__oddsApiLeagueCache?.clear();
}

export function americanToDecimal(v: unknown): number | undefined {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return undefined;
  const dec = n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
  return Math.round(dec * 100) / 100;
}

function deriveDoubleChance(homeWin?: number, draw?: number, awayWin?: number) {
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
  return { doubleChance1X, doubleChanceX2 };
}

function normTeam(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(fc|cf|sc|ac|as|sk|fk|afc|ssc|cd|ud|rcd|rb|sv|tsg|vfb|vfl|fsv|bsc|ts|spor|kulubu|club|de|la|el)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function teamsMatch(a: string, b: string): boolean {
  const na = normTeam(a);
  const nb = normTeam(b);
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  const wa = new Set(na.split(" ").filter((w) => w.length >= 3));
  const wb = nb.split(" ").filter((w) => w.length >= 3);
  return wb.some((w) => wa.has(w));
}

const PREFERRED_BOOKIES = ["onexbet", "marathonbet", "pinnacle", "unibet_eu", "betfair_ex_eu"];

async function fetchTheOddsApiLeague(oddsApiKey: string, apiKey: string): Promise<OddsApiEvent[]> {
  const cached = g.__oddsApiLeagueCache!.get(oddsApiKey);
  if (cached && cached.expiresAt > Date.now()) return cached.events;

  try {
    const qs = new URLSearchParams({
      apiKey,
      regions: "eu",
      markets: "h2h,totals",
      oddsFormat: "decimal",
    });
    const res = await fetch(`${ODDS_API_BASE}/${oddsApiKey}/odds/?${qs}`, { cache: "no-store" });
    if (!res.ok) {
      g.__oddsApiLeagueCache!.set(oddsApiKey, { expiresAt: Date.now() + 5 * 60 * 1000, events: [] });
      return [];
    }
    const list: any[] = await res.json();
    const events: OddsApiEvent[] = [];

    for (const ev of list) {
      const bookmakers: any[] = ev.bookmakers || [];
      if (!bookmakers.length) continue;

      // 1xBet (= Melbet BetB2B altyapısı) öncelikli seçim
      let chosen = bookmakers[0];
      for (const pref of PREFERRED_BOOKIES) {
        const found = bookmakers.find((b) => b.key === pref);
        if (found) {
          chosen = found;
          break;
        }
      }

      const h2h = (chosen.markets || []).find((m: any) => m.key === "h2h");
      const totals = (chosen.markets || []).find((m: any) => m.key === "totals");

      let homeWin: number | undefined;
      let awayWin: number | undefined;
      let draw: number | undefined;
      for (const o of h2h?.outcomes || []) {
        if (o.name === ev.home_team) homeWin = Number(o.price);
        else if (o.name === ev.away_team) awayWin = Number(o.price);
        else if (String(o.name).toLowerCase() === "draw") draw = Number(o.price);
      }

      let totalLine: number | undefined;
      let overOdds: number | undefined;
      let underOdds: number | undefined;
      for (const o of totals?.outcomes || []) {
        if (o.name === "Over") {
          totalLine = Number(o.point);
          overOdds = Number(o.price);
        } else if (o.name === "Under") {
          if (totalLine === undefined) totalLine = Number(o.point);
          underOdds = Number(o.price);
        }
      }

      const providerLabel =
        chosen.key === "onexbet" ? "1xBet / Melbet" : String(chosen.title || chosen.key);

      events.push({
        home_team: ev.home_team,
        away_team: ev.away_team,
        odds: {
          provider: providerLabel,
          homeWin,
          draw,
          awayWin,
          totalLine,
          overOdds,
          underOdds,
          ...deriveDoubleChance(homeWin, draw, awayWin),
        },
      });
    }

    g.__oddsApiLeagueCache!.set(oddsApiKey, {
      expiresAt: Date.now() + ODDS_API_TTL_MS,
      events,
    });
    return events;
  } catch {
    return [];
  }
}

/**
 * Yaklaşan maçın gerçek bahis oranlarını çeker:
 * 1) The Odds API anahtarı giriliyse önce 1xBet / Melbet (EU) gerçek oranlarını çeker.
 * 2) Yoksa ücretsiz ESPN/DraftKings oranlarına düşer.
 */
export async function fetchFixtureOdds(
  leagueId: number,
  fixtureId: number,
  homeName?: string,
  awayName?: string,
  allowOddsPapi = false,
  forceOddsPapi = false
): Promise<MatchOdds | null> {
  const lg = leagueById(leagueId);
  if (!lg) return null;

  // 0) OddsPapi (Doğrudan 1xBet / Melbet: MS, KG, Goller, Kornerler, Kartlar — 12 saatlik toplu lig havuzu)
  const cfg = loadConfig();
  const hasOddsPapi = Boolean(cfg.oddsPapiKey || process.env.ODDSPAPI_API_KEY);
  if (allowOddsPapi && hasOddsPapi && homeName && awayName) {
    const opOdds = await fetchOddsPapiFootballOdds(leagueId, homeName, awayName, forceOddsPapi);
    if (opOdds) return opOdds;
  }

  // 1) OddsPapi aktifse eski The Odds API anahtarına hiç gidilmez
  if (!hasOddsPapi && cfg.oddsApiKey && lg.oddsApiKey && homeName && awayName) {
    const events = await fetchTheOddsApiLeague(lg.oddsApiKey, cfg.oddsApiKey);
    const matched = events.find(
      (ev) => teamsMatch(ev.home_team, homeName) && teamsMatch(ev.away_team, awayName)
    );
    if (matched) return matched.odds;
  }

  // 2) Fallback: Ücretsiz ESPN / DraftKings
  const cached = g.__oddsCache!.get(fixtureId);
  if (cached && cached.expiresAt > Date.now()) return cached.odds;

  try {
    const res = await fetch(`${ESPN_BASE}/${lg.espnSlug}/summary?event=${fixtureId}`, {
      cache: "no-store",
    });
    if (!res.ok) {
      g.__oddsCache!.set(fixtureId, { expiresAt: Date.now() + ESPN_TTL_MS, odds: null });
      return null;
    }
    const j: any = await res.json();
    const pc = j?.pickcenter?.[0] || j?.odds?.[0];
    if (!pc) {
      g.__oddsCache!.set(fixtureId, { expiresAt: Date.now() + ESPN_TTL_MS, odds: null });
      return null;
    }

    const homeWin = americanToDecimal(pc.homeTeamOdds?.moneyLine);
    const awayWin = americanToDecimal(pc.awayTeamOdds?.moneyLine);
    const draw = americanToDecimal(pc.drawOdds?.moneyLine);
    const totalLine = Number.isFinite(Number(pc.overUnder)) ? Number(pc.overUnder) : undefined;
    const overOdds = americanToDecimal(pc.overOdds);
    const underOdds = americanToDecimal(pc.underOdds);

    const hasAny = homeWin || awayWin || draw || (totalLine && (overOdds || underOdds));
    const odds: MatchOdds | null = hasAny
      ? {
          provider: String(pc.provider?.name || "Piyasa"),
          homeWin,
          draw,
          awayWin,
          totalLine,
          overOdds,
          underOdds,
          ...deriveDoubleChance(homeWin, draw, awayWin),
        }
      : null;

    g.__oddsCache!.set(fixtureId, { expiresAt: Date.now() + ESPN_TTL_MS, odds });
    return odds;
  } catch {
    return null;
  }
}
