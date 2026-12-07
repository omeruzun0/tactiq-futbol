import { NextRequest, NextResponse } from "next/server";
import { analyzeMatch } from "@/lib/football/analyze";
import { ensurePlayersForTeams } from "@/lib/football/espn";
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

    // Oyuncu verisi ve (yaklaşan maçsa) gerçek piyasa oranlarını paralel çek
    const [, odds] = await Promise.all([
      ensurePlayersForTeams([home, away], 6),
      fx ? fetchFixtureOdds(fx.leagueId, fx.id, fx.home.name, fx.away.name) : Promise.resolve(null),
    ]);

    const missingRaw = sp.get("missing") || "";
    const missingPlayerIds = missingRaw
      .split(",")
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);

    const bookie = sp.get("bookie") === "international" ? "international" : "iddaa";

    const result = analyzeMatch(home, away, {
      fixtureId,
      leagueId: sp.get("league") ? Number(sp.get("league")) : undefined,
      referee: sp.get("referee") || undefined,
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
