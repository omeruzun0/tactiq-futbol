import { fetchNbaDayEvents, fetchNbaGameSummary, getNbaMatchDays } from "./espn";
import { fetchEuroLeagueGameStats, fetchEuroLeagueSchedule } from "./euroleague";
import { loadNbaStore, saveNbaStore } from "./store";
import { BasketLeague } from "./types";

export interface NbaSyncState {
  running: boolean;
  phase: "idle" | "days" | "boxscores" | "done" | "error";
  message: string;
  done: number;
  total: number;
  error?: string;
  lastErrorAt?: number;
}

type G = typeof globalThis & { __basketSyncs?: Partial<Record<BasketLeague, NbaSyncState>> };
const g = globalThis as G;
if (!g.__basketSyncs) g.__basketSyncs = {};

export function getNbaSyncState(league: BasketLeague = "nba"): NbaSyncState {
  if (!g.__basketSyncs![league]) {
    g.__basketSyncs![league] = { running: false, phase: "idle", message: "Hazır", done: 0, total: 0 };
  }
  return g.__basketSyncs![league]!;
}

async function runPool<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    })
  );
}

export function startNbaSync(league: BasketLeague = "nba"): NbaSyncState {
  const st = getNbaSyncState(league);
  if (st.running) return st;
  Object.assign(st, {
    running: true,
    phase: "days",
    message: league === "euroleague" ? "EuroLeague 2026-27 fikstürü alınıyor..." : "NBA 2026-27 takvimi alınıyor...",
    done: 0,
    total: 0,
    error: undefined,
  });
  if (league === "euroleague") {
    void runEuroLeagueSync(st);
  } else {
    void runNbaSync(st);
  }
  return st;
}

async function runEuroLeagueSync(st: NbaSyncState) {
  const store = loadNbaStore("euroleague");
  try {
    const games = await fetchEuroLeagueSchedule(store.season);
    for (const gm of games) {
      const prev = store.games[gm.id];
      store.games[gm.id] = prev
        ? {
            ...gm,
            teamStats: prev.detailFetched ? prev.teamStats : gm.teamStats ?? prev.teamStats,
            players: prev.detailFetched ? prev.players : gm.players ?? prev.players,
            detailFetched: prev.detailFetched,
          }
        : gm;
    }
    saveNbaStore(store, "euroleague");

    const pending = Object.values(store.games)
      .filter((g) => g.status === "FINAL" && !g.detailFetched)
      .sort((a, b) => b.ts - a.ts);

    Object.assign(st, {
      phase: "boxscores",
      done: 0,
      total: pending.length,
      message: `${pending.length} EuroLeague maçının oyuncu boxscore'u indiriliyor...`,
    });

    let sinceSave = 0;
    await runPool(pending, 2, async (gm) => {
      try {
        await new Promise((r) => setTimeout(r, 300));
        const det = await fetchEuroLeagueGameStats(store.season, gm.id);
        if (det) {
          gm.teamStats = det.teamStats;
          gm.players = det.players;
          gm.detailFetched = true;
        }
      } catch {
        // yoksay
      }
      st.done++;
      st.message = `EuroLeague boxscore: ${st.done}/${st.total} (${gm.home.abbr} - ${gm.away.abbr})`;
      if (++sinceSave >= 20) {
        saveNbaStore(store, "euroleague");
        sinceSave = 0;
      }
    });

    store.lastSync = new Date().toISOString();
    saveNbaStore(store, "euroleague");
    Object.assign(st, { running: false, phase: "done", message: "EuroLeague verileri güncel." });
  } catch (err) {
    saveNbaStore(store, "euroleague");
    Object.assign(st, {
      running: false,
      phase: "error",
      error: err instanceof Error ? err.message : String(err),
      lastErrorAt: Date.now(),
      message: "EuroLeague senkronizasyonu durdu.",
    });
  }
}

async function runNbaSync(st: NbaSyncState) {
  const store = loadNbaStore("nba");
  try {
    const days = await getNbaMatchDays(store.season);

    const threeDaysAgo = Date.now() - 3 * 86400000;
    const knownDays = new Set<string>();
    for (const gm of Object.values(store.games)) {
      if (gm.ts < threeDaysAgo && gm.status === "FINAL") {
        knownDays.add(gm.date.slice(0, 10).replace(/-/g, ""));
      }
    }
    const toFetch = days.filter((d) => !knownDays.has(d));

    Object.assign(st, {
      phase: "days",
      done: 0,
      total: toFetch.length,
      message: `${toFetch.length} NBA maç günü taranıyor...`,
    });

    await runPool(toFetch, 4, async (day) => {
      try {
        const list = await fetchNbaDayEvents(day, store.season);
        for (const gm of list) {
          const prev = store.games[gm.id];
          store.games[gm.id] = prev
            ? {
                ...gm,
                spread: gm.spread ?? prev.spread,
                overUnder: gm.overUnder ?? prev.overUnder,
                teamStats: prev.detailFetched ? prev.teamStats : gm.teamStats ?? prev.teamStats,
                players: prev.detailFetched ? prev.players : gm.players ?? prev.players,
                detailFetched: prev.detailFetched,
              }
            : gm;
        }
      } catch {
        // yoksay
      }
      st.done++;
      st.message = `NBA fikstür: ${st.done}/${st.total} gün`;
    });
    saveNbaStore(store, "nba");

    const pending = Object.values(store.games)
      .filter((g) => g.status === "FINAL" && !g.detailFetched)
      .sort((a, b) => b.ts - a.ts);

    Object.assign(st, {
      phase: "boxscores",
      done: 0,
      total: pending.length,
      message: `${pending.length} NBA maçının oyuncu boxscore'u indiriliyor...`,
    });

    let sinceSave = 0;
    await runPool(pending, 4, async (gm) => {
      try {
        const det = await fetchNbaGameSummary(gm);
        if (det.teamStats) gm.teamStats = det.teamStats;
        if (det.players && (det.players.home.length > 0 || det.players.away.length > 0)) {
          gm.players = det.players;
          gm.detailFetched = true;
        }
        if (det.spread !== undefined) gm.spread = det.spread;
        if (det.overUnder !== undefined) gm.overUnder = det.overUnder;
      } catch {
        // yoksay
      }
      st.done++;
      st.message = `NBA boxscore: ${st.done}/${st.total} (${gm.away.abbr} @ ${gm.home.abbr})`;
      if (++sinceSave >= 25) {
        saveNbaStore(store, "nba");
        sinceSave = 0;
      }
    });

    store.lastSync = new Date().toISOString();
    saveNbaStore(store, "nba");
    Object.assign(st, { running: false, phase: "done", message: "NBA verileri güncel." });
  } catch (err) {
    saveNbaStore(store, "nba");
    Object.assign(st, {
      running: false,
      phase: "error",
      error: err instanceof Error ? err.message : String(err),
      lastErrorAt: Date.now(),
      message: "NBA senkronizasyonu durdu.",
    });
  }
}
