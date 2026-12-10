import { NextRequest, NextResponse } from "next/server";
import { analyzeNbaGame } from "@/lib/nba/analyze";
import { fetchNbaGameSummary } from "@/lib/nba/espn";
import { fetchNbaPlayerProps } from "@/lib/nba/odds";
import { loadNbaStore } from "@/lib/nba/store";
import { BasketLeague } from "@/lib/nba/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const league: BasketLeague = sp.get("league") === "euroleague" ? "euroleague" : "nba";
  const gameId = Number(sp.get("gameId"));
  if (!gameId) {
    return NextResponse.json({ error: "Geçerli bir maç seçin." }, { status: 400 });
  }

  const store = loadNbaStore(league);
  const gm = store.games[gameId];
  if (!gm) {
    return NextResponse.json({ error: "Maç bulunamadı." }, { status: 404 });
  }

  try {
    const allowOddsFetch = league === "nba" && sp.get("fetchOdds") === "1";

    const [summary, propsData] = await Promise.all([
      league === "nba" ? fetchNbaGameSummary(gm).catch(() => null) : Promise.resolve(null),
      league === "nba"
        ? fetchNbaPlayerProps(gm.home.name, gm.away.name, allowOddsFetch)
        : Promise.resolve({ source: null, byPlayer: new Map(), remainingCredits: undefined, error: undefined }),
    ]);

    const missingParam = sp.get("missing");
    const missingPlayerIds =
      missingParam !== null
        ? missingParam
            .split(",")
            .map((x) => Number(x.trim()))
            .filter((n) => Number.isFinite(n) && n > 0)
        : undefined;

    const result = analyzeNbaGame(gameId, {
      league,
      injuries: summary?.injuries,
      spread: summary?.spread ?? gm.spread,
      overUnder: summary?.overUnder ?? gm.overUnder,
      propsData,
      missingPlayerIds,
    });

    return NextResponse.json({
      ...result,
      remainingCredits: propsData.remainingCredits ?? null,
      oddsError: propsData.error ?? null,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Analiz hatası" },
      { status: 500 }
    );
  }
}
