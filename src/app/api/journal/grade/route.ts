import { NextRequest, NextResponse } from "next/server";
import { FINISHED, StoredFixture, loadStore } from "@/lib/football/store";
import { loadNbaStore } from "@/lib/nba/store";
import { getNbaSyncState, startNbaSync } from "@/lib/nba/sync";
import { BasketLeague, NbaPlayerBox, NbaStatKey } from "@/lib/nba/types";
import type { SavedPick } from "@/lib/pickJournal";

export const dynamic = "force-dynamic";

function normName(s: string): string {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function boxStat(p: NbaPlayerBox, stat: NbaStatKey): number {
  if (stat === "pts") return p.pts;
  if (stat === "reb") return p.reb;
  if (stat === "ast") return p.ast;
  if (stat === "tpm") return p.tpm ?? 0;
  if (stat === "pra") return p.pts + p.reb + p.ast;
  if (stat === "pr") return p.pts + p.reb;
  if (stat === "pa") return p.pts + p.ast;
  return p.reb + p.ast;
}

function evalFootballKey(fx: StoredFixture, key: string): { actual: string; won: boolean } | null {
  const gh = fx.goals.home;
  const ga = fx.goals.away;
  if (gh === null || ga === null) return null;

  if (key === "ms:1") return { actual: `${gh}-${ga}`, won: gh > ga };
  if (key === "ms:x") return { actual: `${gh}-${ga}`, won: gh === ga };
  if (key === "ms:2") return { actual: `${gh}-${ga}`, won: gh < ga };
  if (key === "cs:1x") return { actual: `${gh}-${ga}`, won: gh >= ga };
  if (key === "cs:x2") return { actual: `${gh}-${ga}`, won: gh <= ga };
  if (key === "cs:12") return { actual: `${gh}-${ga}`, won: gh !== ga };
  if (key === "kg:var") return { actual: `${gh}-${ga}`, won: gh > 0 && ga > 0 };
  if (key === "kg:yok") return { actual: `${gh}-${ga}`, won: gh === 0 || ga === 0 };

  const parts = key.split(":");
  if (parts.length !== 4) return null;
  const [metric, side, lineStr, dir] = parts;
  const line = Number(lineStr);
  if (!Number.isFinite(line)) return null;

  let hVal: number | undefined;
  let aVal: number | undefined;
  if (metric === "goals") {
    hVal = gh;
    aVal = ga;
  } else if (metric === "htGoals") {
    if (fx.ht.home === null || fx.ht.away === null) return null;
    hVal = fx.ht.home;
    aVal = fx.ht.away;
  } else if (fx.stats) {
    const k = metric as keyof typeof fx.stats.home;
    hVal = fx.stats.home[k];
    aVal = fx.stats.away[k];
  }
  if (hVal === undefined || aVal === undefined) return null;
  const val = side === "home" ? hVal : side === "away" ? aVal : hVal + aVal;
  return { actual: String(val), won: dir === "over" ? val > line : val < line };
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { picks?: SavedPick[] };
    const picks = Array.isArray(body?.picks) ? body.picks.slice(0, 600) : [];
    if (picks.length === 0) return NextResponse.json({ grades: {} });

    const grades: Record<string, { status: "pending" | "won" | "lost" | "void"; actual?: string }> = {};
    const needSyncLeagues = new Set<BasketLeague>();
    const now = Date.now();

    let nbaStore: ReturnType<typeof loadNbaStore> | null = null;
    let elStore: ReturnType<typeof loadNbaStore> | null = null;
    let fbStore: ReturnType<typeof loadStore> | null = null;

    for (const p of picks) {
      if (!p?.id || !p?.eventId) continue;

      if (p.sport === "nba" || p.sport === "euroleague") {
        const league: BasketLeague = p.sport;
        const store =
          league === "nba"
            ? (nbaStore ??= loadNbaStore("nba"))
            : (elStore ??= loadNbaStore("euroleague"));
        const gm = store.games[p.eventId];
        const kickoff = Date.parse(p.date || gm?.date || "");
        if (!gm || gm.status !== "FINAL" || !gm.players) {
          if (Number.isFinite(kickoff) && now - kickoff > 4 * 3600 * 1000) {
            needSyncLeagues.add(league);
          }
          grades[p.id] = { status: "pending" };
          continue;
        }
        const allBoxes = [...(gm.players.home ?? []), ...(gm.players.away ?? [])];
        let box = p.playerId ? allBoxes.find((b) => b.id === p.playerId) : undefined;
        if (!box && p.playerName) {
          const target = normName(p.playerName);
          box = allBoxes.find((b) => normName(b.name) === target);
        }
        if (!box || box.min < 5 || !p.stat) {
          grades[p.id] = { status: "void", actual: box ? `Az süre (${Math.round(box.min)} dk)` : "Oynamadı" };
          continue;
        }
        const val = boxStat(box, p.stat);
        let won = false;
        if (p.milestone !== undefined) {
          won = val >= p.milestone;
        } else if (p.line !== undefined) {
          won = p.side === "under" ? val < p.line : val > p.line;
        }
        grades[p.id] = {
          status: won ? "won" : "lost",
          actual: `${val} (${Math.round(box.min)} dk)`,
        };
      } else if (p.sport === "football" && p.footballKey) {
        const store = (fbStore ??= loadStore());
        const fx = store.fixtures[p.eventId];
        if (!fx || !FINISHED.has(fx.status) || fx.goals.home === null) {
          grades[p.id] = { status: "pending" };
          continue;
        }
        const res = evalFootballKey(fx, p.footballKey);
        if (!res) {
          grades[p.id] = { status: "void", actual: `${fx.goals.home}-${fx.goals.away}` };
          continue;
        }
        grades[p.id] = {
          status: res.won ? "won" : "lost",
          actual: res.actual,
        };
      }
    }

    // 4 saatten önce başlamış ama hâlâ FINAL olmayan basket maçı varsa arka planda senkronizasyonu tetikle
    for (const lg of needSyncLeagues) {
      const st = getNbaSyncState(lg);
      if (!st.running && (st.phase !== "error" || now - (st.lastErrorAt ?? 0) > 3 * 60 * 1000)) {
        startNbaSync(lg);
      }
    }

    return NextResponse.json({
      grades,
      syncing: [...needSyncLeagues].filter((lg) => getNbaSyncState(lg).running),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Notlandırma hatası" },
      { status: 500 }
    );
  }
}
