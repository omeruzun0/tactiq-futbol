import { NextRequest, NextResponse } from "next/server";
import { analyzeNbaGame } from "@/lib/nba/analyze";
import { fetchNbaGameSummary } from "@/lib/nba/espn";
import { fetchNbaPlayerProps } from "@/lib/nba/odds";
import { loadNbaStore } from "@/lib/nba/store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const gameId = Number(sp.get("gameId"));
  if (!gameId) {
    return NextResponse.json({ error: "Geçerli bir NBA maçı seçin." }, { status: 400 });
  }

  const store = loadNbaStore();
  const gm = store.games[gameId];
  if (!gm) {
    return NextResponse.json({ error: "NBA maçı bulunamadı." }, { status: 404 });
  }

  try {
    // fetchOdds=1 ise (veya önbellekte varsa) The Odds API'den gerçek oyuncu baremlerini çek
    const allowOddsFetch = sp.get("fetchOdds") === "1";

    const [summary, propsData] = await Promise.all([
      fetchNbaGameSummary(gm).catch(() => null),
      fetchNbaPlayerProps(gm.home.name, gm.away.name, allowOddsFetch),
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
      injuries: summary?.injuries,
      spread: summary?.spread ?? gm.spread,
      overUnder: summary?.overUnder ?? gm.overUnder,
      propsData,
      missingPlayerIds,
    });

    return NextResponse.json({
      ...result,
      remainingCredits: propsData.remainingCredits ?? null,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "NBA analiz hatası" },
      { status: 500 }
    );
  }
}
