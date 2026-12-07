/* eslint-disable @typescript-eslint/no-explicit-any */
import { leagueById } from "./leagues";
import { MatchOdds } from "./types";

const BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer";
const TTL_MS = 10 * 60 * 1000; // 10 dakika önbellek

type CacheEntry = { expiresAt: number; odds: MatchOdds | null };
type G = typeof globalThis & { __oddsCache?: Map<number, CacheEntry> };
const g = globalThis as G;
if (!g.__oddsCache) g.__oddsCache = new Map();

export function americanToDecimal(v: unknown): number | undefined {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return undefined;
  const dec = n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
  return Math.round(dec * 100) / 100;
}

/**
 * ESPN summary/pickcenter üzerinden yaklaşan maçın gerçek bahis oranlarını
 * (MS 1/X/2, gerçek ana gol baremi ve Üst/Alt oranları) çeker.
 */
export async function fetchFixtureOdds(
  leagueId: number,
  fixtureId: number
): Promise<MatchOdds | null> {
  const cached = g.__oddsCache!.get(fixtureId);
  if (cached && cached.expiresAt > Date.now()) return cached.odds;

  const lg = leagueById(leagueId);
  if (!lg) return null;

  try {
    const res = await fetch(`${BASE}/${lg.espnSlug}/summary?event=${fixtureId}`, {
      cache: "no-store",
    });
    if (!res.ok) {
      g.__oddsCache!.set(fixtureId, { expiresAt: Date.now() + TTL_MS, odds: null });
      return null;
    }
    const j: any = await res.json();
    const pc = j?.pickcenter?.[0] || j?.odds?.[0];
    if (!pc) {
      g.__oddsCache!.set(fixtureId, { expiresAt: Date.now() + TTL_MS, odds: null });
      return null;
    }

    const homeWin = americanToDecimal(pc.homeTeamOdds?.moneyLine);
    const awayWin = americanToDecimal(pc.awayTeamOdds?.moneyLine);
    const draw = americanToDecimal(pc.drawOdds?.moneyLine);
    const totalLine = Number.isFinite(Number(pc.overUnder)) ? Number(pc.overUnder) : undefined;
    const overOdds = americanToDecimal(pc.overOdds);
    const underOdds = americanToDecimal(pc.underOdds);

    // Çifte şans yaklaşık piyasa oranı (1X ve X2)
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
          doubleChance1X,
          doubleChanceX2,
        }
      : null;

    g.__oddsCache!.set(fixtureId, { expiresAt: Date.now() + TTL_MS, odds });
    return odds;
  } catch {
    return null;
  }
}
