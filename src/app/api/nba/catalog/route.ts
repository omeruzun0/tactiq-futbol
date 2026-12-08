import { NextRequest, NextResponse } from "next/server";
import { getNbaDataset, isBackToBack } from "@/lib/nba/dataset";
import { loadNbaStore } from "@/lib/nba/store";
import { BasketLeague } from "@/lib/nba/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const league: BasketLeague =
    req.nextUrl.searchParams.get("league") === "euroleague" ? "euroleague" : "nba";
  const defaultDays = league === "euroleague" ? 7 : 3;
  const days = Math.min(14, Math.max(1, Number(req.nextUrl.searchParams.get("days") || defaultDays)));
  const store = loadNbaStore(league);
  const ds = getNbaDataset(league);

  const now = Date.now();
  const minTs = now - 12 * 3600000;
  const maxTs = now + days * 86400000;

  const games = Object.values(store.games)
    .filter((g) => g.ts >= minTs && g.ts <= maxTs)
    .sort((a, b) => a.ts - b.ts)
    .map((g) => {
      const h = ds.teams.get(g.home.id);
      const a = ds.teams.get(g.away.id);
      return {
        id: g.id,
        date: g.date,
        status: g.status,
        home: g.home,
        away: g.away,
        score: g.score,
        spread: g.spread ?? null,
        overUnder: g.overUnder ?? null,
        homeB2B: h ? isBackToBack(h, g.ts) : false,
        awayB2B: a ? isBackToBack(a, g.ts) : false,
      };
    });

  return NextResponse.json({ league, games });
}
