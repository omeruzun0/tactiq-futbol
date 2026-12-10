import { NextRequest, NextResponse } from "next/server";
import { analyzeNbaGame } from "@/lib/nba/analyze";
import { fetchNbaGameSummary } from "@/lib/nba/espn";
import { fetchNbaPlayerProps } from "@/lib/nba/odds";
import { loadNbaStore } from "@/lib/nba/store";
import { BasketLeague, NbaPosGroup, NbaPropEvaluation, NbaStatKey, NbaStoredGame } from "@/lib/nba/types";

export const dynamic = "force-dynamic";

type NbaSummaryData = Awaited<ReturnType<typeof fetchNbaGameSummary>>;
type CachedPickSummary = {
  expiresAt: number;
  data: Pick<NbaSummaryData, "injuries" | "spread" | "overUnder"> | null;
};

type G = typeof globalThis & { __picksNbaSummaryCache?: Map<number, CachedPickSummary> };
const g = globalThis as G;
const summaryCache = (g.__picksNbaSummaryCache ??= new Map());
const SUMMARY_TTL_MS = 10 * 60 * 1000; // 10 dk önbellek (ücretsiz ESPN)

async function getGameSummaryCached(gm: NbaStoredGame) {
  const hit = summaryCache.get(gm.id);
  if (hit && hit.expiresAt > Date.now()) return hit.data;
  try {
    const s = await fetchNbaGameSummary(gm);
    const data = { injuries: s.injuries, spread: s.spread, overUnder: s.overUnder };
    summaryCache.set(gm.id, { expiresAt: Date.now() + SUMMARY_TTL_MS, data });
    return data;
  } catch {
    return null;
  }
}

export interface NbaDailyPick {
  gameId: number;
  date: string;
  matchLabel: string;
  playerId: number;
  playerName: string;
  teamAbbr: string;
  pos: NbaPosGroup;
  blowoutRisk: "Düşük" | "Orta" | "Yüksek";
  isB2B: boolean;
  prop: NbaPropEvaluation;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const league: BasketLeague = sp.get("league") === "euroleague" ? "euroleague" : "nba";
  const defaultDays = league === "euroleague" ? 7 : 2;
  const days = Math.min(10, Math.max(1, Number(sp.get("days") || defaultDays)));
  const statFilter = (sp.get("stat") || "all") as "all" | NbaStatKey;
  const dirFilter = (sp.get("dir") || "all") as "all" | "over" | "under";
  const withOdds = league === "nba" && sp.get("withOdds") === "1";

  const store = loadNbaStore(league);
  const now = Date.now();
  const until = now + days * 86400000;

  const upcoming = Object.values(store.games)
    .filter((g) => g.status !== "FINAL" && g.ts >= now - 3 * 3600000 && g.ts <= until)
    .sort((a, b) => a.ts - b.ts)
    .slice(0, 12);

  // NBA maçlarında /api/nba/game ile birebir aynı canlı sakatlık + spread/O-U verisini paralel çek
  const summaries = new Map<number, CachedPickSummary["data"]>();
  if (league === "nba" && upcoming.length > 0) {
    await Promise.all(
      upcoming.map(async (gm) => {
        summaries.set(gm.id, await getGameSummaryCached(gm));
      })
    );
  }

  const picks: NbaDailyPick[] = [];
  let realOddsGames = 0;

  for (const gm of upcoming) {
    try {
      const propsData =
        league === "nba"
          ? await fetchNbaPlayerProps(gm.home.name, gm.away.name, withOdds)
          : { source: null, byPlayer: new Map() };
      if (propsData.byPlayer.size > 0) realOddsGames++;

      const summary = summaries.get(gm.id);
      const analysis = analyzeNbaGame(gm.id, {
        league,
        propsData,
        injuries: summary?.injuries,
        spread: summary?.spread ?? gm.spread,
        overUnder: summary?.overUnder ?? gm.overUnder,
      });

      // Sakat (Out/Doubtful) ve şüpheli (Day-To-Day/Questionable) oyuncular kupon ve günlük taramadan tamamen hariç
      const injuredOrQuestionable = new Set<number>(
        analysis.players
          .filter((pl) => pl.missing || Boolean(pl.injuryStatus))
          .map((pl) => pl.id)
      );

      for (const tp of analysis.topPicks) {
        if (injuredOrQuestionable.has(tp.playerId)) continue;
        if (statFilter !== "all" && tp.prop.stat !== statFilter) continue;
        if (dirFilter !== "all" && tp.prop.bestSide !== dirFilter) continue;
        if (withOdds && !tp.prop.isRealLine) continue;
        const isB2B =
          tp.teamAbbr === analysis.home.abbr
            ? analysis.home.isBackToBack
            : analysis.away.isBackToBack;
        picks.push({
          gameId: gm.id,
          date: gm.date,
          matchLabel: league === "euroleague" ? `${gm.home.abbr} - ${gm.away.abbr}` : `${gm.away.abbr} @ ${gm.home.abbr}`,
          playerId: tp.playerId,
          playerName: tp.playerName,
          teamAbbr: tp.teamAbbr,
          pos: tp.pos,
          blowoutRisk: analysis.game.blowoutRisk,
          isB2B,
          prop: tp.prop,
        });
      }
    } catch {
      // yoksay
    }
  }

  picks.sort((a, b) => b.prop.confidence - a.prop.confidence);

  // Önce her farklı maçın en yüksek güvenli #1 sağlıklı tercihini kupona al
  const seenGames = new Set<number>();
  const seenPlayers = new Set<number>();
  const couponLegs: NbaDailyPick[] = [];
  for (const p of picks) {
    if (seenGames.has(p.gameId) || seenPlayers.has(p.playerId)) continue;
    seenGames.add(p.gameId);
    seenPlayers.add(p.playerId);
    couponLegs.push(p);
    if (couponLegs.length >= 4) break;
  }
  // Eğer bültende 4'ten az maç varsa kalan boşlukları farklı oyuncularla tamamla
  if (couponLegs.length < 4) {
    for (const p of picks) {
      if (seenPlayers.has(p.playerId)) continue;
      seenPlayers.add(p.playerId);
      couponLegs.push(p);
      if (couponLegs.length >= 4) break;
    }
  }

  const totalOdds = couponLegs.reduce(
    (acc, x) => acc * (x.prop.bestOdds ?? x.prop.fairOdds),
    1
  );

  return NextResponse.json({
    league,
    scannedGames: upcoming.length,
    realOddsGames,
    withOdds,
    coupon: {
      legs: couponLegs,
      totalOdds: Math.round(totalOdds * 100) / 100,
    },
    allPicks: picks.slice(0, 28),
  });
}
