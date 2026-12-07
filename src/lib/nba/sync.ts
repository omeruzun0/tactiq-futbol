import { fetchNbaDayEvents, fetchNbaGameSummary, getNbaMatchDays } from "./espn";
import { loadNbaStore, saveNbaStore } from "./store";

export interface NbaSyncState {
  running: boolean;
  phase: "idle" | "days" | "boxscores" | "done" | "error";
  message: string;
  done: number;
  total: number;
  error?: string;
}

type G = typeof globalThis & { __nbaSync?: NbaSyncState };
const g = globalThis as G;

export function getNbaSyncState(): NbaSyncState {
  if (!g.__nbaSync) {
    g.__nbaSync = { running: false, phase: "idle", message: "Hazır", done: 0, total: 0 };
  }
  return g.__nbaSync;
}

async function runPool<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    })
  );
}

export function startNbaSync(): NbaSyncState {
  const st = getNbaSyncState();
  if (st.running) return st;
  Object.assign(st, {
    running: true,
    phase: "days",
    message: "NBA 2026-27 takvimi alınıyor...",
    done: 0,
    total: 0,
    error: undefined,
  });
  void runNbaSync(st);
  return st;
}

async function runNbaSync(st: NbaSyncState) {
  const store = loadNbaStore();
  try {
    const days = await getNbaMatchDays(store.season);

    // Eski günleri (son 3 gün hariç) tekrar çekme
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

    await runPool(toFetch, 8, async (day) => {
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
    saveNbaStore(store);

    // Bitmiş ama oyuncu boxscore'u eksik maçları çek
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
    await runPool(pending, 8, async (gm) => {
      try {
        const det = await fetchNbaGameSummary(gm);
        if (det.teamStats) gm.teamStats = det.teamStats;
        if (det.players) gm.players = det.players;
        if (det.spread !== undefined) gm.spread = det.spread;
        if (det.overUnder !== undefined) gm.overUnder = det.overUnder;
        gm.detailFetched = true;
      } catch {
        // tekrar denenebilir
      }
      st.done++;
      st.message = `NBA boxscore: ${st.done}/${st.total} (${gm.away.abbr} @ ${gm.home.abbr})`;
      if (++sinceSave >= 25) {
        saveNbaStore(store);
        sinceSave = 0;
      }
    });

    store.lastSync = new Date().toISOString();
    saveNbaStore(store);
    Object.assign(st, {
      running: false,
      phase: "done",
      message: "NBA verileri güncel.",
    });
  } catch (err) {
    saveNbaStore(store);
    Object.assign(st, {
      running: false,
      phase: "error",
      error: err instanceof Error ? err.message : String(err),
      message: "NBA senkronizasyonu durdu.",
    });
  }
}
