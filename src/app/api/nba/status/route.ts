import { NextResponse } from "next/server";
import { loadNbaStore } from "@/lib/nba/store";
import { getNbaSyncState, startNbaSync } from "@/lib/nba/sync";

export const dynamic = "force-dynamic";

function lastNineAmTrMs(now = new Date()): number {
  const target = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 6, 0, 0, 0)
  );
  if (now.getTime() < target.getTime()) target.setUTCDate(target.getUTCDate() - 1);
  return target.getTime();
}

export async function GET() {
  const store = loadNbaStore();
  const sync = getNbaSyncState();

  if (!sync.running && sync.phase !== "error") {
    const last = store.lastSync ? Date.parse(store.lastSync) : 0;
    if (last < lastNineAmTrMs()) startNbaSync();
  }

  const all = Object.values(store.games);
  const finished = all.filter((g) => g.status === "FINAL");
  const withBox = finished.filter((g) => g.players);

  return NextResponse.json({
    season: store.season,
    totals: {
      games: all.length,
      finished: finished.length,
      withBoxscore: withBox.length,
    },
    lastSync: store.lastSync ?? null,
    sync: getNbaSyncState(),
  });
}

export async function POST() {
  const sync = startNbaSync();
  return NextResponse.json({ ok: true, sync });
}
