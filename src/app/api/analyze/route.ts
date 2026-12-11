import { NextRequest, NextResponse } from "next/server";
import { analyzeMatch } from "@/lib/football/analyze";
import { ensurePlayersForTeams, fetchFixtureReferee } from "@/lib/football/espn";
import { fetchFixtureOdds } from "@/lib/football/odds";
import { loadStore } from "@/lib/football/store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const home = Number(sp.get("home"));
  const away = Number(sp.get("away"));
  if (!home || !away || home === away) {
    return NextResponse.json({ error: "İki farklı takım seçin." }, { status: 400 });
  }
  try {
    const fixtureId = sp.get("fixture") ? Number(sp.get("fixture")) : undefined;
    const store = loadStore();
    const fx = fixtureId ? store.fixtures[fixtureId] : undefined;

    const explicitRef = sp.get("referee") || undefined;

    // Oyuncu verisi, gerçek piyasa oranları ve (atanmışsa) maç hakemini paralel çek
    const [, odds, liveRef] = await Promise.all([
      ensurePlayersForTeams([home, away], 6),
      fx ? fetchFixtureOdds(fx.leagueId, fx.id, fx.home.name, fx.away.name, true) : Promise.resolve(null),
      !explicitRef && fx && !fx.referee ? fetchFixtureReferee(fx.leagueId, fx.id) : Promise.resolve(undefined),
    ]);

    const missingRaw = sp.get("missing") || "";
    const missingPlayerIds = missingRaw
      .split(",")
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);

    const bookie = sp.get("bookie") === "iddaa" ? "iddaa" : "international";

    const result = analyzeMatch(home, away, {
      fixtureId,
      leagueId: sp.get("league") ? Number(sp.get("league")) : undefined,
      referee: explicitRef ?? liveRef,
      missingPlayerIds,
      odds,
      bookie,
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Analiz hatası" },
      { status: 500 }
    );
  }
}
