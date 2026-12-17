export type JournalSport = "nba" | "euroleague" | "football";

export interface SavedPick {
  id: string;
  sport: JournalSport;
  eventId: number;
  date: string; // ISO kickoff
  match: string;
  market: string;
  selection: string;
  /** Basket için */
  playerId?: number;
  playerName?: string;
  stat?: "pts" | "reb" | "ast" | "tpm" | "pra" | "pr" | "pa" | "ra";
  line?: number;
  side?: "over" | "under";
  milestone?: number;
  isExtra?: boolean;
  /** Futbol için */
  footballKey?: string;
  odds?: number;
  bookmaker?: string;
  confidence: number;
  probability: number;
  savedAt: number;
  /** Sonuçlandıktan sonra yerel olarak da mühürlenir */
  status?: "pending" | "won" | "lost" | "void";
  actual?: string;
}

const STORAGE_KEY = "tactiq_pick_journal_v1";
const MAX_ITEMS = 1800;
const MAX_AGE_MS = 35 * 86400 * 1000; // 35 gün sakla

export function loadJournal(): SavedPick[] {
  try {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const cutoff = Date.now() - MAX_AGE_MS;
    return arr.filter((x: SavedPick) => x && x.id && (Date.parse(x.date) || x.savedAt) >= cutoff);
  } catch {
    return [];
  }
}

export function saveJournal(items: SavedPick[]) {
  try {
    if (typeof window === "undefined") return;
    const cutoff = Date.now() - MAX_AGE_MS;
    const pruned = items
      .filter((x) => (Date.parse(x.date) || x.savedAt) >= cutoff)
      .sort((a, b) => (Date.parse(b.date) || b.savedAt) - (Date.parse(a.date) || a.savedAt))
      .slice(0, MAX_ITEMS);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(pruned));
  } catch {
    // localStorage doluysa sessizce yoksay
  }
}

/**
 * Yeni canlı tahminleri günlüğe ekler.
 * Maç başladıktan sonra veya zaten sonuçlanmışsa (won/lost/void) asla üzerine yazmaz.
 */
export function upsertJournalPicks(incoming: SavedPick[]) {
  if (typeof window === "undefined" || incoming.length === 0) return;
  const existing = loadJournal();
  const map = new Map<string, SavedPick>();
  for (const item of existing) map.set(item.id, item);

  const now = Date.now();
  let changed = false;

  for (const inc of incoming) {
    const prev = map.get(inc.id);
    if (!prev) {
      map.set(inc.id, { ...inc, status: inc.status ?? "pending" });
      changed = true;
      continue;
    }
    // Sonuçlandıysa veya maç başladıysa asla değiştirme
    if (prev.status && prev.status !== "pending") continue;
    const kickoff = Date.parse(prev.date);
    if (Number.isFinite(kickoff) && now >= kickoff) continue;

    // Maç öncesi taze oran/güven güncellemesi (en yüksek güveni koru ya da güncel oranı yaz)
    if (
      prev.odds !== inc.odds ||
      prev.confidence !== inc.confidence ||
      prev.probability !== inc.probability
    ) {
      map.set(inc.id, {
        ...prev,
        odds: inc.odds ?? prev.odds,
        confidence: inc.confidence,
        probability: inc.probability,
        savedAt: Math.max(prev.savedAt, inc.savedAt),
      });
      changed = true;
    }
  }

  if (changed) {
    saveJournal([...map.values()]);
  }
}

export function applyJournalGrades(
  grades: Record<string, { status: "pending" | "won" | "lost" | "void"; actual?: string }>
): SavedPick[] {
  const existing = loadJournal();
  let changed = false;
  const updated = existing.map((item) => {
    const g = grades[item.id];
    if (!g) return item;
    if (item.status !== g.status || item.actual !== g.actual) {
      changed = true;
      return { ...item, status: g.status, actual: g.actual };
    }
    return item;
  });
  if (changed) saveJournal(updated);
  return updated;
}

export function fmtJournalSelection(params: {
  playerName: string;
  statLabel: string;
  line: number;
  side: "over" | "under";
  milestone?: number;
}): string {
  const { playerName, statLabel, line, side, milestone } = params;
  if (milestone !== undefined) {
    return `${playerName} • ${statLabel} ${milestone}+ (en az ${milestone})`;
  }
  return `${playerName} • ${statLabel} ${line.toFixed(1).replace(".", ",")} ${side === "over" ? "Üst" : "Alt"}`;
}

/**
 * Kullanıcının tarayıcısında zaten duran son 12 saatlik NBA/EuroLeague/Futbol
 * canlı önbelleklerini otomatik olarak günlüğe aktarır (dün geceki tahminler kaybolmasın).
 */
export function importCachedPicksToJournal() {
  if (typeof window === "undefined") return;
  const imported: SavedPick[] = [];
  try {
    for (const league of ["nba", "euroleague"] as const) {
      const raw = window.localStorage.getItem(`tactiq_basket_live_v4:${league}`);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const d = parsed?.data;
      const savedAt = Number(parsed?.savedAt) || Date.now();
      if (!d?.withOdds || d.usedFallback || !Array.isArray(d.allPicks)) continue;
      for (const item of d.allPicks) {
        const pr = item?.prop;
        if (!pr?.isRealLine || pr.confidence < 65) continue;
        imported.push({
          id: `b:${league}:${item.gameId}:${item.playerId}:${pr.stat}:${pr.line}:${pr.bestSide}`,
          sport: league,
          eventId: item.gameId,
          date: item.date,
          match: item.matchLabel,
          market: pr.statLabel,
          selection: fmtJournalSelection({
            playerName: item.playerName,
            statLabel: pr.statLabel,
            line: pr.line,
            side: pr.bestSide,
            milestone: pr.milestone,
          }),
          playerId: item.playerId,
          playerName: item.playerName,
          stat: pr.stat,
          line: pr.line,
          side: pr.bestSide,
          milestone: pr.milestone,
          isExtra: pr.isExtra,
          odds: pr.bestOdds,
          bookmaker: pr.bookmaker ?? (pr.isExtra ? "1xBet Ek" : "1xBet"),
          confidence: pr.confidence,
          probability: pr.bestProb,
          savedAt,
        });
      }
    }
    if (imported.length > 0) upsertJournalPicks(imported);
  } catch {
    // sessizce yoksay
  }
}
