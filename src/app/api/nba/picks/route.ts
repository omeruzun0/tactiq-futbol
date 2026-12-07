import { NextRequest, NextResponse } from "next/server";
import { analyzeNbaGame } from "@/lib/nba/analyze";
import { fetchNbaPlayerProps } from "@/lib/nba/odds";
import { loadNbaStore } from "@/lib/nba/store";
import { NbaPosGroup, NbaPropEvaluation, NbaStatKey } from "@/lib/nba/types";

export const dynamic = "force-dynamic";

export interface NbaDailyPick {
  gameId: number;
  date: string;
  matchLabel: string;
  playerId: number;
  playerName: string;
  teamAbbr: string;
  pos: NbaPosGroup;
  prop: NbaPropEvaluation;
}

/**
 * Günün En Güçlü NBA Oyuncu Bahisleri Tarayıcısı (Sayı, Ribaund, Asist)
 * withOdds=1 verilirse The Odds API'den gerçek baremleri de çeker (maç başı 3 kredi, 60 dk önbellekli).
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const days = Math.min(3, Math.max(1, Number(sp.get("days") || 2)));
  const statFilter = (sp.get("stat") || "all") as "all" | NbaStatKey;
  const withOdds = sp.get("withOdds") === "1";

  const store = loadNbaStore();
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
      const propsData = await fetchNbaPlayerProps(gm.home.name, gm.away.name, withOdds);
      if (propsData.byPlayer.size > 0) realOddsGames++;

      const analysis = analyzeNbaGame(gm.id, { propsData });
      for (const tp of analysis.topPicks) {
        if (statFilter !== "all" && tp.prop.stat !== statFilter) continue;
        if (withOdds && !tp.prop.isRealLine) continue;
        picks.push({
          gameId: gm.id,
          date: gm.date,
          matchLabel: `${gm.away.abbr} @ ${gm.home.abbr}`,
          playerId: tp.playerId,
          playerName: tp.playerName,
          teamAbbr: tp.teamAbbr,
          pos: tp.pos,
          prop: tp.prop,
        });
      }
    } catch {
      // yoksay
    }
  }

  picks.sort((a, b) => b.prop.confidence - a.prop.confidence);

  // Aynı oyuncudan en fazla 1 tercih alıp en iyi 4 maçlık NBA kuponunu çıkar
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
    scannedGames: upcoming.length,
    realOddsGames,
    withOdds,
    coupon: {
      legs: couponLegs,
      totalOdds: Math.round(totalOdds * 100) / 100,
    },
    allPicks: picks.slice(0, 24),
  });
}
