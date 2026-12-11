import { NextRequest, NextResponse } from "next/server";
import { analyzeMatch } from "@/lib/football/analyze";
import { getDataset } from "@/lib/football/dataset";
import { fetchFixtureReferee } from "@/lib/football/espn";
import { rankTopPicks } from "@/lib/football/markets";
import { fetchFixtureOdds } from "@/lib/football/odds";
import { clearSoccerOddsPapiCache, getOddsPapiBatchMeta } from "@/lib/oddspapi";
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
  const minOdds = Math.min(3.0, Math.max(1.15, Number(sp.get("minOdds") || 1.45)));
  const legs = Math.min(8, Math.max(2, Number(sp.get("legs") || 4)));
  const mode = (sp.get("mode") || "all") as "all" | "real_odds" | "stats";
  const group = sp.get("group") || "all";
  const dir = (sp.get("dir") || "all") as "all" | "over" | "under";
  const onlyTactical = sp.get("tactical") === "1";
  const bookie = sp.get("bookie") === "iddaa" ? "iddaa" : "international";
  const force = sp.get("force") === "1";

  const store = loadStore();
  const ds = getDataset();

  const now = Date.now();
  // Türkiye saat dilimine (UTC+3) göre takvim günü sınırları:
  // days=1 ("Sadece Bugün") -> yalnızca bugünün 00:00 - 23:59 TR arası maçları (yarını göstermez)
  const TR_OFFSET_MS = 3 * 3600 * 1000;
  const nowTr = new Date(now + TR_OFFSET_MS);
  const startOfTodayTr =
    Date.UTC(nowTr.getUTCFullYear(), nowTr.getUTCMonth(), nowTr.getUTCDate(), 0, 0, 0, 0) -
    TR_OFFSET_MS;
  const until = startOfTodayTr + days * 86400000 - 1;

  const upcoming = Object.values(store.fixtures)
    .filter((f) => {
      if (f.ts < startOfTodayTr || f.ts > until || !UPCOMING.has(f.status)) return false;
      const h = ds.teams.get(f.home.id);
      const a = ds.teams.get(f.away.id);
      // En az 5 maçlık verisi olan takımlar (küçük örneklem gürültüsünü önler)
      return Boolean(h && a && h.matches.length >= 5 && a.matches.length >= 5);
    })
    .sort((a, b) => a.ts - b.ts)
    .slice(0, 32);

  // Paralel (6'lı) olarak gerçek 1xBet bahis oranlarını + (atanmışsa) maç hakemlerini çek
  if (force) clearSoccerOddsPapiCache();
  const oddsMap = new Map<number, MatchOdds | null>();
  const refMap = new Map<number, string | undefined>();
  let idx = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, upcoming.length) }, async () => {
      while (idx < upcoming.length) {
        const fx = upcoming[idx++];
        const [o, liveRef] = await Promise.all([
          fetchFixtureOdds(fx.leagueId, fx.id, fx.home.name, fx.away.name, true, false),
          fx.referee ? Promise.resolve(fx.referee) : fetchFixtureReferee(fx.leagueId, fx.id),
        ]);
        oddsMap.set(fx.id, o);
        if (liveRef) refMap.set(fx.id, liveRef);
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
        referee: refMap.get(fx.id) ?? fx.referee,
        odds,
        bookie,
      });

      const picks = rankTopPicks(analysis.families, analysis.outcomes, {
        limit: 8,
        minOdds,
        maxOdds: 2.55,
        odds,
        mode,
        bookie,
        group,
        dir,
        reactions: analysis.reactions,
        onlyTactical,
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
        alternatives: picks.slice(1, 5),
        topReaction: analysis.reactions[0]?.title,
      });
    } catch {
      // tek maç hatası diğerlerini etkilemesin
    }
  }

  const pickScore = (p: EvaluatedPick) =>
    p.confidence + (p.valueEdge && p.valueEdge > 0 ? Math.min(2.5, p.valueEdge * 0.25) : 0);

  // En yüksek güven + adil değer sırasına göre sırala (tüm pazarlar eşit)
  scanned.sort((a, b) => pickScore(b.bestPick) - pickScore(a.bestPick));

  // Kuponda sadece Çifte Şans birikmesini engelle: tüm pazarlar modunda en fazla 1 Çifte Şans
  const coupon: ScannedMatchPick[] = [];
  let dcCount = 0;
  const diversify = mode === "all" && group === "all";

  for (const item of scanned) {
    if (coupon.length >= legs) break;
    const isDc = item.bestPick.key.startsWith("cs:");
    if (diversify && isDc && dcCount >= 1) {
      // Aynı maçta Çifte Şans dışı güçlü bir pazar (Gol/KG/Faul/Korner/Şut/Kart/Ofsayt/MS) varsa onu al
      const nonDc = item.alternatives.find(
        (alt) => !alt.key.startsWith("cs:") && alt.confidence >= item.bestPick.confidence - 5
      );
      if (nonDc) {
        coupon.push({
          ...item,
          bestPick: nonDc,
          alternatives: [item.bestPick, ...item.alternatives.filter((x) => x.key !== nonDc.key)],
        });
      }
      continue;
    }
    if (isDc) dcCount++;
    coupon.push(item);
  }

  // Eğer çeşitlilik sonrası eksik bacak kaldıysa kalan maçlardan tamamla
  if (coupon.length < legs) {
    const usedIds = new Set(coupon.map((x) => x.fixtureId));
    for (const item of scanned) {
      if (usedIds.has(item.fixtureId)) continue;
      coupon.push(item);
      usedIds.add(item.fixtureId);
      if (coupon.length >= legs) break;
    }
  }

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
    group,
    bookie,
    fetchedAt: getOddsPapiBatchMeta().soccerFetchedAt,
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
