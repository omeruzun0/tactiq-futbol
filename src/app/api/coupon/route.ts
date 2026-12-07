import { NextRequest, NextResponse } from "next/server";
import { analyzeMatch } from "@/lib/football/analyze";
import { getDataset } from "@/lib/football/dataset";
import { rankTopPicks } from "@/lib/football/markets";
import { fetchFixtureOdds } from "@/lib/football/odds";
import { UPCOMING, loadStore } from "@/lib/football/store";
import { EvaluatedPick, MatchOdds } from "@/lib/football/types";

export const dynamic = "force-dynamic";

export interface ScannedMatchPick {
  fixtureId: number;
  leagueId: number;
  leagueName: string;
  date: string;
  home: { id: number; name: string; logo?: string };
  away: { id: number; name: string; logo?: string };
  odds: MatchOdds | null;
  bestPick: EvaluatedPick;
  alternatives: EvaluatedPick[];
  topReaction?: string;
}

/**
 * Günün En Güvenilir Kuponu & Otomatik Maç Tarayıcı
 * Bültendeki yaklaşan tüm maçları tarar, gerçek piyasa oranlarını/baremlerini çeker,
 * minOdds ve pazar filtresine göre en güvenilir oynanabilir tercihleri sıralar.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const days = Math.min(7, Math.max(1, Number(sp.get("days") || 2)));
  const minOdds = Math.min(3.0, Math.max(1.15, Number(sp.get("minOdds") || 1.35)));
  const legs = Math.min(8, Math.max(2, Number(sp.get("legs") || 4)));
  const mode = (sp.get("mode") || "all") as "all" | "real_odds" | "stats";
  const bookie = sp.get("bookie") === "international" ? "international" : "iddaa";

  const store = loadStore();
  const ds = getDataset();

  const now = Date.now();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const until = now + days * 86400000;

  const upcoming = Object.values(store.fixtures)
    .filter(
      (f) =>
        f.ts >= startOfToday.getTime() &&
        f.ts <= until &&
        UPCOMING.has(f.status) &&
        ds.teams.has(f.home.id) &&
        ds.teams.has(f.away.id)
    )
    .sort((a, b) => a.ts - b.ts)
    .slice(0, 28);

  // Paralel (6'lı) olarak gerçek bahis oranlarını çek
  const oddsMap = new Map<number, MatchOdds | null>();
  let idx = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, upcoming.length) }, async () => {
      while (idx < upcoming.length) {
        const fx = upcoming[idx++];
        const o = await fetchFixtureOdds(fx.leagueId, fx.id, fx.home.name, fx.away.name);
        oddsMap.set(fx.id, o);
      }
    })
  );

  const scanned: ScannedMatchPick[] = [];

  for (const fx of upcoming) {
    try {
      const odds = oddsMap.get(fx.id) ?? null;
      const analysis = analyzeMatch(fx.home.id, fx.away.id, {
        fixtureId: fx.id,
        leagueId: fx.leagueId,
        referee: fx.referee,
        odds,
      });

      const picks = rankTopPicks(analysis.families, analysis.outcomes, {
        limit: 4,
        minOdds,
        maxOdds: 2.6,
        odds,
        mode,
        bookie,
      });

      if (picks.length === 0) continue;

      scanned.push({
        fixtureId: fx.id,
        leagueId: fx.leagueId,
        leagueName: fx.leagueName,
        date: fx.date,
        home: fx.home,
        away: fx.away,
        odds,
        bestPick: picks[0],
        alternatives: picks.slice(1, 3),
        topReaction: analysis.reactions[0]?.title,
      });
    } catch {
      // tek maç hatası diğerlerini etkilemesin
    }
  }

  // En yüksek güven + pozitif değer sırasına göre sırala
  scanned.sort((a, b) => {
    const sa =
      a.bestPick.confidence +
      (a.bestPick.bookOdds ? 2 : 0) +
      (a.bestPick.valueEdge && a.bestPick.valueEdge > 0 ? Math.min(4, a.bestPick.valueEdge * 0.4) : 0);
    const sb =
      b.bestPick.confidence +
      (b.bestPick.bookOdds ? 2 : 0) +
      (b.bestPick.valueEdge && b.bestPick.valueEdge > 0 ? Math.min(4, b.bestPick.valueEdge * 0.4) : 0);
    return sb - sa;
  });

  const coupon = scanned.slice(0, legs);
  const totalOdds = coupon.reduce(
    (acc, item) => acc * (item.bestPick.bookOdds ?? item.bestPick.fairOdds),
    1
  );
  const avgConfidence = coupon.length
    ? Math.round(coupon.reduce((s, x) => s + x.bestPick.confidence, 0) / coupon.length)
    : 0;
  const combinedProb = coupon.reduce((acc, item) => acc * (item.bestPick.probability / 100), 1);

  return NextResponse.json({
    days,
    minOdds,
    mode,
    scannedCount: upcoming.length,
    matchedCount: scanned.length,
    coupon: {
      legs: coupon,
      totalOdds: Math.round(totalOdds * 100) / 100,
      avgConfidence,
      combinedProb: Math.round(combinedProb * 1000) / 10,
    },
    allScanned: scanned,
  });
}
