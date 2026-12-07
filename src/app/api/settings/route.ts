import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_LEAGUE_IDS } from "@/lib/football/leagues";
import { clearOddsCache } from "@/lib/football/odds";
import { DataSource, loadConfig, saveConfig } from "@/lib/football/store";
import { getSyncState, startSync } from "@/lib/football/sync";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    source?: DataSource;
    apiKey?: string;
    oddsApiKey?: string;
    leagues?: number[];
    action?: "sync" | "save";
  };
  const cfg = loadConfig();

  if (body.action !== "sync") {
    const next = {
      source: body.source ?? cfg.source ?? "espn",
      apiKey: body.apiKey !== undefined ? body.apiKey.trim() || undefined : cfg.apiKey,
      oddsApiKey:
        body.oddsApiKey !== undefined ? body.oddsApiKey.trim() || undefined : cfg.oddsApiKey,
      leagues: body.leagues?.length ? body.leagues : cfg.leagues ?? DEFAULT_LEAGUE_IDS,
    };
    saveConfig(next);
    clearOddsCache();
    const st = getSyncState();
    if (st.phase === "error") Object.assign(st, { phase: "idle", error: undefined });
  }

  const state = body.action === "sync" ? startSync("full") : getSyncState();
  return NextResponse.json({ ok: true, sync: state });
}
