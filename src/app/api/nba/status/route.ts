import { NextRequest, NextResponse } from "next/server";
import { loadNbaStore } from "@/lib/nba/store";
import { getNbaSyncState, startNbaSync } from "@/lib/nba/sync";
import { BasketLeague } from "@/lib/nba/types";

export const dynamic = "force-dynamic";

function lastNineAmTrMs(now = new Date()): number {
  const target = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 6, 0, 0, 0)
  );
  if (now.getTime() < target.getTime()) target.setUTCDate(target.getUTCDate() - 1);
  return target.getTime();
}

function parseLeague(req: NextRequest): BasketLeague {
  return req.nextUrl.searchParams.get("league") === "euroleague" ? "euroleague" : "nba";
}

export async function GET(req: NextRequest) {
  const league = parseLeague(req);
  const store = loadNbaStore(league);
  const sync = getNbaSyncState(league);

  if (!sync.running) {
    const canRetryError =
      sync.phase !== "error" || Date.now() - (sync.lastErrorAt ?? 0) > 3 * 60 * 1000;
    const last = store.lastSync ? Date.parse(store.lastSync) : 0;
    if (canRetryError && last < lastNineAmTrMs()) startNbaSync(league);
  }

  const all = Object.values(store.games);
  const finished = all.filter((g) => g.status === "FINAL");
  const withBox = finished.filter((g) => g.players);

  return NextResponse.json({
    league,
    season: store.season,
    totals: {
      games: all.length,
      finished: finished.length,
      withBoxscore: withBox.length,
    },
    lastSync: store.lastSync ?? null,
    sync: getNbaSyncState(league),
  });
}

export async function POST(req: NextRequest) {
  const league = parseLeague(req);
  const sync = startNbaSync(league);
  return NextResponse.json({ ok: true, league, sync });
}
