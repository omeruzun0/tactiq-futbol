/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { FINISHED, StoredFixture, loadStore } from "@/lib/football/store";
import { fetchEuroLeagueGameStats } from "@/lib/nba/euroleague";
import { loadNbaStore } from "@/lib/nba/store";
import { getNbaSyncState, startNbaSync } from "@/lib/nba/sync";
import { BasketLeague, NbaPlayerBox, NbaStatKey } from "@/lib/nba/types";
import type { SavedPick } from "@/lib/pickJournal";

export const dynamic = "force-dynamic";

const ESPN_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: "https://www.espn.com/",
};

interface DirectBasketBox {
  completed: boolean;
  players: NbaPlayerBox[];
  fetchedAt: number;
}

type GradeG = typeof globalThis & {
  __gradeBasketBoxCache?: Map<string, DirectBasketBox>;
};
const gg = globalThis as GradeG;
const directBoxCache = (gg.__gradeBasketBoxCache ??= new Map());

function normName(s: string): string {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function num(v: unknown): number {
  const n = Number(String(v ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function parseMade(s: unknown): number {
  const parts = String(s ?? "").split("-");
  return parts.length >= 1 ? num(parts[0]) : 0;
}

/**
 * Tek bir NBA maçının kesin boxscore'unu doğrudan ESPN summary'den çeker
 * (Render uykudan yeni uyansa ve 7 günlük sync henüz bitmese bile anında notlandırır!).
 */
async function fetchNbaBoxDirect(eventId: number): Promise<DirectBasketBox | null> {
  const key = `nba:${eventId}`;
  const hit = directBoxCache.get(key);
  if (hit && (hit.completed || Date.now() - hit.fetchedAt < 3 * 60 * 1000)) return hit;

  const hosts = [
    `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${eventId}`,
    `https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${eventId}`,
  ];
  let j: any = null;
  for (const u of hosts) {
    try {
      const r = await fetch(u, {
        cache: "no-store",
        headers: ESPN_HEADERS,
        signal: AbortSignal.timeout(10000),
      });
      if (r.ok) {
        j = await r.json();
        break;
      }
    } catch {
      // sıradaki aynayı dene
    }
  }
  if (!j) return null;

  const completed = Boolean(j?.header?.competitions?.[0]?.status?.type?.completed);
  const players: NbaPlayerBox[] = [];
  if (completed) {
    for (const teamBlock of j?.boxscore?.players || []) {
      const blk = teamBlock?.statistics?.[0];
      if (!blk) continue;
      const keys: string[] = blk.keys || [];
      const iMin = keys.indexOf("minutes");
      const iPts = keys.indexOf("points");
      const iReb = keys.indexOf("rebounds");
      const iAst = keys.indexOf("assists");
      const iTp = keys.indexOf("threePointFieldGoalsMade-threePointFieldGoalsAttempted");
      for (const a of blk.athletes || []) {
        if (a.didNotPlay || !Array.isArray(a.stats) || a.stats.length === 0) continue;
        const min = iMin >= 0 ? num(a.stats[iMin]) : 0;
        if (min <= 0) continue;
        const id = Number(a.athlete?.id);
        const name = String(a.athlete?.displayName || a.athlete?.shortName || "");
        if (!id || !name) continue;
        players.push({
          id,
          name,
          rawPos: "F",
          pos: "F",
          starter: Boolean(a.starter),
          min,
          pts: iPts >= 0 ? num(a.stats[iPts]) : 0,
          reb: iReb >= 0 ? num(a.stats[iReb]) : 0,
          ast: iAst >= 0 ? num(a.stats[iAst]) : 0,
          tpm: iTp >= 0 ? parseMade(a.stats[iTp]) : 0,
          fga: 0,
          tpa: 0,
          fta: 0,
          tov: 0,
        });
      }
    }
  }
  const entry: DirectBasketBox = { completed, players, fetchedAt: Date.now() };
  directBoxCache.set(key, entry);
  return entry;
}

/**
 * Tek bir EuroLeague maçının kesin boxscore'unu doğrudan resmi EuroLeague API'den çeker.
 */
async function fetchEuroLeagueBoxDirect(
  season: number,
  gameCode: number,
  kickoffMs: number
): Promise<DirectBasketBox | null> {
  const key = `el:${season}:${gameCode}`;
  const hit = directBoxCache.get(key);
  if (hit && (hit.completed || Date.now() - hit.fetchedAt < 3 * 60 * 1000)) return hit;

  // Maçın gerçekten bittiğini doğrula (played === true veya başlangıçtan 3.5+ saat geçmişse)
  let isPlayed = Number.isFinite(kickoffMs) && Date.now() - kickoffMs >= 3.5 * 3600 * 1000;
  try {
    const gr = await fetch(
      `https://api-live.euroleague.net/v2/competitions/E/seasons/E${season}/games/${gameCode}`,
      { cache: "no-store", signal: AbortSignal.timeout(8000) }
    );
    if (gr.ok) {
      const gj: any = await gr.json();
      if (typeof gj?.played === "boolean") isPlayed = gj.played;
    }
  } catch {
    // süre kontrolüne devam
  }

  if (!isPlayed) {
    const entry: DirectBasketBox = { completed: false, players: [], fetchedAt: Date.now() };
    directBoxCache.set(key, entry);
    return entry;
  }

  const det = await fetchEuroLeagueGameStats(season, gameCode);
  if (!det || (det.players.home.length === 0 && det.players.away.length === 0)) {
    return null;
  }
  const entry: DirectBasketBox = {
    completed: true,
    players: [...det.players.home, ...det.players.away],
    fetchedAt: Date.now(),
  };
  directBoxCache.set(key, entry);
  return entry;
}

async function runPool<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    })
  );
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
    const picks = Array.isArray(body?.picks) ? body.picks.slice(0, 2500) : [];
    if (picks.length === 0) return NextResponse.json({ grades: {} });

    const grades: Record<string, { status: "pending" | "won" | "lost" | "void"; actual?: string }> = {};
    const needSyncLeagues = new Set<BasketLeague>();
    const now = Date.now();

    const nbaStore = loadNbaStore("nba");
    const elStore = loadNbaStore("euroleague");
    let fbStore: ReturnType<typeof loadStore> | null = null;

    // 1) Store'da henüz FINAL+boxscore olmayan ve başlangıcından >= 2 saat geçmiş benzersiz maçları topla
    const missingNbaIds = new Set<number>();
    const missingElMap = new Map<number, number>(); // gameCode -> kickoffMs

    for (const p of picks) {
      if (!p?.id || !p?.eventId) continue;
      if (p.sport === "nba") {
        const gm = nbaStore.games[p.eventId];
        const kickoff = Date.parse(p.date || gm?.date || "");
        if ((!gm || gm.status !== "FINAL" || !gm.players) && Number.isFinite(kickoff) && now - kickoff >= 2 * 3600 * 1000) {
          missingNbaIds.add(p.eventId);
        }
      } else if (p.sport === "euroleague") {
        const gm = elStore.games[p.eventId];
        const kickoff = Date.parse(p.date || gm?.date || "");
        if ((!gm || gm.status !== "FINAL" || !gm.players) && Number.isFinite(kickoff) && now - kickoff >= 2 * 3600 * 1000) {
          missingElMap.set(p.eventId, kickoff);
        }
      }
    }

    // 2) Eksik maçların boxscore'larını doğrudan anlık indir (60 maçlık tam sync'i beklemeden!)
    const directNba = new Map<number, DirectBasketBox>();
    const directEl = new Map<number, DirectBasketBox>();

    await Promise.all([
      runPool([...missingNbaIds].slice(0, 24), 6, async (eid) => {
        const box = await fetchNbaBoxDirect(eid);
        if (box) directNba.set(eid, box);
      }),
      runPool([...missingElMap.entries()].slice(0, 16), 2, async ([code, ko]) => {
        const box = await fetchEuroLeagueBoxDirect(elStore.season, code, ko);
        if (box) directEl.set(code, box);
      }),
    ]);

    // 3) Tüm bekleyen tahminleri notlandır
    for (const p of picks) {
      if (!p?.id || !p?.eventId) continue;

      if (p.sport === "nba" || p.sport === "euroleague") {
        const league: BasketLeague = p.sport;
        const store = league === "nba" ? nbaStore : elStore;
        const gm = store.games[p.eventId];

        let allBoxes: NbaPlayerBox[] | null = null;
        if (gm && gm.status === "FINAL" && gm.players) {
          allBoxes = [...(gm.players.home ?? []), ...(gm.players.away ?? [])];
        } else {
          const direct = league === "nba" ? directNba.get(p.eventId) : directEl.get(p.eventId);
          if (direct?.completed && direct.players.length > 0) {
            allBoxes = direct.players;
          }
        }

        if (!allBoxes) {
          const kickoff = Date.parse(p.date || gm?.date || "");
          if (Number.isFinite(kickoff) && now - kickoff > 4 * 3600 * 1000) {
            needSyncLeagues.add(league);
          }
          grades[p.id] = { status: "pending" };
          continue;
        }

        let box = p.playerId ? allBoxes.find((b) => b.id === p.playerId) : undefined;
        if (!box && p.playerName) {
          const target = normName(p.playerName);
          box = allBoxes.find((b) => normName(b.name) === target);
        }
        if (!box || box.min < 5 || !p.stat) {
          grades[p.id] = {
            status: "void",
            actual: box ? `Az süre (${Math.round(box.min)} dk)` : "Oynamadı",
          };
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
