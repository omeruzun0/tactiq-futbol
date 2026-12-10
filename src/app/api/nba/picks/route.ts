import { NextRequest, NextResponse } from "next/server";
import { analyzeNbaGame } from "@/lib/nba/analyze";
import { fetchNbaPlayerProps } from "@/lib/nba/odds";
import { loadNbaStore } from "@/lib/nba/store";
import { BasketLeague, NbaPosGroup, NbaPropEvaluation, NbaStatKey } from "@/lib/nba/types";

export const dynamic = "force-dynamic";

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
  const withOdds = league === "nba" && sp.get("withOdds") === "1";

  const store = loadNbaStore(league);
  const now = Date.now();
  const until = now + days * 86400000;

  const upcoming = Object.values(store.games)
    .filter((g) => g.status !== "FINAL" && g.ts >= now - 3 * 3600000 && g.ts <= until)
    .sort((a, b) => a.ts - b.ts)
    .slice(0, 12);

  const picks: NbaDailyPick[] = [];
  let realOddsGames = 0;

  for (const gm of upcoming) {
    try {
      const propsData =
        league === "nba"
          ? await fetchNbaPlayerProps(gm.home.name, gm.away.name, withOdds)
          : { source: null, byPlayer: new Map() };
      if (propsData.byPlayer.size > 0) realOddsGames++;

      const analysis = analyzeNbaGame(gm.id, { league, propsData });
      for (const tp of analysis.topPicks) {
        if (statFilter !== "all" && tp.prop.stat !== statFilter) continue;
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

  const seenPlayers = new Set<number>();
  const couponLegs: NbaDailyPick[] = [];
  for (const p of picks) {
    if (seenPlayers.has(p.playerId)) continue;
    seenPlayers.add(p.playerId);
    couponLegs.push(p);
    if (couponLegs.length >= 4) break;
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
