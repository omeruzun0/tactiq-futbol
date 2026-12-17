"use client";

import React, { useCallback, useEffect, useState } from "react";
import { BookmakerProfile, EvaluatedPick, MatchOdds } from "@/lib/football/types";
import { evalFootballStakeTier } from "@/lib/stakeTier";
import { SavedPick, upsertJournalPicks } from "@/lib/pickJournal";
import {
  ArrowRight,
  Flame,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Ticket,
  TrendingUp,
} from "lucide-react";

interface ScannedMatchPick {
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

interface CouponResponse {
  days: number;
  minOdds: number;
  mode: string;
  fetchedAt?: number | null;
  scannedCount: number;
  matchedCount: number;
  coupon: {
    legs: ScannedMatchPick[];
    totalOdds: number;
    avgConfidence: number;
    combinedProb: number;
  };
  allScanned: ScannedMatchPick[];
}

const COUPON_CACHE_12H_MS = 12 * 60 * 60 * 1000;

function readCouponCache(key: string): { savedAt: number; data: CouponResponse } | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt: number; data: CouponResponse };
    if (!parsed?.savedAt || Date.now() - parsed.savedAt > COUPON_CACHE_12H_MS) {
      window.localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeCouponCache(key: string, data: CouponResponse, savedAt = Date.now()) {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(key, JSON.stringify({ savedAt, data }));
  } catch {
    // localStorage doluysa sessizce yoksay
  }
}

export default function CouponScanner({
  bookie,
  onSelectMatch,
}: {
  bookie: BookmakerProfile;
  onSelectMatch: (homeId: number, awayId: number, fixtureId: number) => void;
}) {
  const [days, setDays] = useState<number>(2);
  const [minOdds, setMinOdds] = useState<number>(1.45);
  const [legs, setLegs] = useState<number>(4);
  const [mode, setMode] = useState<"all" | "real_odds" | "stats">("all");
  const [group, setGroup] = useState<string>("all");
  const [dir, setDir] = useState<"all" | "over" | "under">("all");
  const [onlyTactical, setOnlyTactical] = useState<boolean>(false);
  const [data, setData] = useState<CouponResponse | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [onlyHighStake, setOnlyHighStake] = useState(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

function recordFootballCouponToJournal(d: CouponResponse, savedAt: number) {
  if (!d?.allScanned?.length) return;
  const rows: SavedPick[] = [];
  for (const item of d.allScanned) {
    const picks = [item.bestPick, ...(item.alternatives || []).slice(0, 2)];
    for (const p of picks) {
      if (!p || p.confidence < 65) continue;
      rows.push({
        id: `f:${item.fixtureId}:${p.key}`,
        sport: "football",
        eventId: item.fixtureId,
        date: item.date,
        match: `${item.home.name} - ${item.away.name}`,
        market: p.group,
        selection: p.label,
        footballKey: p.key,
        odds: p.bookOdds ?? p.fairOdds,
        bookmaker: p.bookOdds ? (item.odds?.provider ?? "1xBet") : "Adil Oran",
        confidence: p.confidence,
        probability: p.probability,
        savedAt,
      });
    }
  }
  upsertJournalPicks(rows);
}

  const scan = useCallback(async (force = false) => {
    const cacheKey = `tactiq_football_coupon_v2:${days}:${minOdds}:${legs}:${mode}:${group}:${dir}:${onlyTactical ? 1 : 0}:${bookie}`;
    if (!force) {
      const cached = readCouponCache(cacheKey);
      if (cached && cached.data) {
        setData(cached.data);
        setSavedAt(cached.savedAt);
        recordFootballCouponToJournal(cached.data, cached.savedAt);
        setLoading(false);
        return;
      }
    }
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        days: String(days),
        minOdds: String(minOdds),
        legs: String(legs),
        mode,
        group,
        dir,
        tactical: onlyTactical ? "1" : "0",
        bookie,
      });
      if (force) qs.set("force", "1");
      const r = await fetch(`/api/coupon?${qs}`);
      const d = (await r.json()) as CouponResponse & { error?: string };
      if (!r.ok) throw new Error(d.error || "Tarama başarısız");
      setData(d);
      const ts = d.fetchedAt || Date.now();
      setSavedAt(ts);
      writeCouponCache(cacheKey, d, ts);
      recordFootballCouponToJournal(d, ts);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [days, minOdds, legs, mode, group, dir, onlyTactical, bookie]);

  useEffect(() => {
    scan(false);
  }, [scan]);

  return (
    <div className="space-y-5">
      {/* Filtre ve Tarayıcı Başlığı */}
      <div className="rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950/25 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-extrabold text-white">
              <Ticket className="h-5 w-5 text-emerald-400" />
              Günün En Güvenilir Kuponu & Otomatik Maç Tarayıcı
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Yaklaşan tüm maçları tarar, canlı 1xBet barem/oranlarını 12 saatlik toplu havuzla çeker ve en güvenilir tercihleri çıkarır.
              {savedAt && (
                <span className="ml-2 inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                  1xBet 12s Önbellek • {new Date(savedAt).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" })}
                </span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => scan(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            title="12 saat beklemeden 1xBet canlı oranlarını şimdi yeniler"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Şimdi Yenile
          </button>
        </div>

        {/* Filtre Kontrolleri */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div>
            <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Tarih Aralığı
            </label>
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs font-semibold text-white"
            >
              <option value={1}>Sadece Bugün</option>
              <option value={2}>Bugün + Yarın</option>
              <option value={3}>3 Günlük Bülten</option>
              <option value={7}>7 Günlük Bülten</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Minimum Oran
            </label>
            <select
              value={minOdds}
              onChange={(e) => setMinOdds(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs font-semibold text-emerald-400"
            >
              <option value={1.35}>1.35+ (Düşük Risk)</option>
              <option value={1.45}>1.45+ (1xBet/Melbet Önerilen)</option>
              <option value={1.55}>1.55+ (Orta Oran)</option>
              <option value={1.7}>1.70+ (Yüksek Oran)</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Pazar Türü
            </label>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as "all" | "real_odds" | "stats")}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs font-semibold text-white"
            >
              <option value="all">Tüm Oynanabilir Pazarlar</option>
              <option value="real_odds">Sadece Gerçek Oranlılar (MS / Gol)</option>
              <option value="stats">Faul • Korner • Şut • Kart • Ofsayt</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Kupon Maç Sayısı
            </label>
            <select
              value={legs}
              onChange={(e) => setLegs(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs font-semibold text-white"
            >
              <option value={3}>3 Maçlık Kupon</option>
              <option value={4}>4 Maçlık Kupon</option>
              <option value={5}>5 Maçlık Kupon</option>
            </select>
          </div>
        </div>

        {/* Hızlı Pazar Sekmeleri (Gol, KG, MS, Korner, Faul, Şut, Kart, Ofsayt) */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setOnlyTactical((v) => !v)}
            className={`rounded-full border px-3 py-1 text-xs font-extrabold transition ${
              onlyTactical
                ? "border-amber-400 bg-amber-500 text-slate-950"
                : "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
            }`}
          >
            ⚡ Sadece Stil Çarpışması
          </button>
          {(
            [
              { id: "all", label: "Tümü (Tüm Pazarlar)" },
              { id: "Goller", label: "Goller & KG" },
              { id: "Maç Sonucu", label: "MS / Çifte Şans" },
              { id: "Korner", label: "Korner" },
              { id: "Faul", label: "Faul" },
              { id: "shots", label: "Şut (Normal)" },
              { id: "sot", label: "İsabetli Şut" },
              { id: "Kart", label: "Kart" },
              { id: "Ofsayt", label: "Ofsayt" },
            ] as const
          ).map((g) => (
            <button
              key={g.id}
              type="button"
              onClick={() => {
                setGroup(g.id);
                if (g.id !== "all") setMode("all");
              }}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                group === g.id
                  ? "bg-emerald-500 text-slate-950"
                  : "border border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700"
              }`}
            >
              {g.label}
            </button>
          ))}
          <div className="ml-auto inline-flex rounded-full border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
            {(
              [
                { id: "all", label: "Üst+Alt" },
                { id: "over", label: "Sadece Üst" },
                { id: "under", label: "Sadece Alt" },
              ] as const
            ).map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setDir(d.id)}
                className={`rounded-full px-2.5 py-0.5 font-semibold transition ${
                  dir === d.id ? "bg-cyan-500 text-slate-950" : "text-slate-400 hover:text-white"
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="flex h-52 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/50 text-sm text-slate-400">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-emerald-400" />
          Bültendeki maçlar ve gerçek piyasa oranları taranıyor...
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200">
          {error}
        </div>
      ) : !data || data.coupon.legs.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-8 text-center text-sm text-slate-400">
          Seçili kriterlerde ({days} gün, min. oran {minOdds.toFixed(2)}) uygun maç bulunamadı.
          <p className="mt-1 text-xs text-slate-500">
            Tarih aralığını genişletebilir veya minimum oranı düşürebilirsin.
          </p>
        </div>
      ) : (
        <>
          {/* Günün En Güvenilir Kuponu */}
          <div className="rounded-2xl border border-emerald-500/40 bg-slate-900/80 p-5 shadow-lg shadow-emerald-500/5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-emerald-400" />
                <h3 className="text-sm font-extrabold text-white">
                  Önerilen {data.coupon.legs.length} Maçlık Kupon
                </h3>
                <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] text-slate-300">
                  {data.scannedCount} maç tarandı
                </span>
              </div>
              <div className="flex items-center gap-3 text-xs">
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-center">
                  <div className="text-[10px] text-emerald-300">Toplam Oran</div>
                  <div className="text-base font-black text-emerald-400">
                    {data.coupon.totalOdds.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-center">
                  <div className="text-[10px] text-slate-400">Ort. Güven</div>
                  <div className="text-base font-black text-white">
                    {data.coupon.avgConfidence}
                    <span className="text-[10px] font-normal text-slate-400">/100</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-4 space-y-2.5">
              {data.coupon.legs.map((item, i) => {
                const p = item.bestPick;
                const displayOdds = p.bookOdds ?? p.fairOdds;
                const stake = evalFootballStakeTier(p);
                return (
                  <div
                    key={item.fixtureId}
                    className={`flex flex-col gap-2 rounded-xl border bg-slate-950/75 p-3.5 sm:flex-row sm:items-center sm:justify-between ${stake.borderClass}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                        <span className="font-bold text-emerald-400">#{i + 1}</span>
                        <span>{item.leagueName}</span>
                        <span>•</span>
                        <span>
                          {new Date(item.date).toLocaleString("tr-TR", {
                            day: "2-digit",
                            month: "short",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                        <span className={`rounded-full border px-2 py-0.5 font-extrabold ${stake.badgeClass}`}>
                          {stake.label}
                        </span>
                        {item.topReaction && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
                            <Flame className="h-2.5 w-2.5" /> {item.topReaction}
                          </span>
                        )}
                      </div>

                      <div className="mt-1 text-sm font-bold text-white">
                        {item.home.name} <span className="text-slate-500">vs</span> {item.away.name}
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-300">
                          {p.group}
                        </span>
                        <span className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-xs font-extrabold text-emerald-300">
                          {p.label}
                        </span>
                        {p.reactionTag && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                            ⚡ {p.reactionTag}
                            {p.reactionDelta && p.reactionDelta > 0 ? ` (+${p.reactionDelta})` : ""}
                          </span>
                        )}
                        <span className="text-xs text-slate-300">
                          Olasılık: <strong className="text-white">%{p.probability.toFixed(1)}</strong>
                        </span>
                        {p.hitTotal > 0 && (
                          <span className="text-[11px] text-slate-400">
                            Benzer maç: <strong className="text-slate-200">{p.hitCount}/{p.hitTotal}</strong>
                          </span>
                        )}
                        {p.valueEdge !== undefined && p.valueEdge > 0 && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                            <TrendingUp className="h-3 w-3" /> +{p.valueEdge.toFixed(1)}% Değer
                          </span>
                        )}
                      </div>
                      {item.alternatives.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10px] text-slate-400">
                          <span className="text-slate-500">Diğer güçlüler:</span>
                          {item.alternatives.slice(0, 2).map((alt) => (
                            <span
                              key={alt.key}
                              className="rounded border border-slate-800 bg-slate-900/70 px-1.5 py-0.5 text-slate-300"
                            >
                              {alt.label} @{(alt.bookOdds ?? alt.fairOdds).toFixed(2)} ({alt.confidence})
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-3 sm:justify-end">
                      <div className="text-right">
                        <div className="text-[10px] text-slate-400">
                          {p.bookOdds ? `${p.bookProvider || "Piyasa"} Oranı` : "Tahmini Oran"}
                        </div>
                        <div className="text-lg font-black text-emerald-400">
                          {displayOdds.toFixed(2)}
                        </div>
                        <div className="text-[10px] text-slate-400">Güven: {p.confidence}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onSelectMatch(item.home.id, item.away.id, item.fixtureId)}
                        className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:border-emerald-500/60 hover:bg-slate-800"
                      >
                        İncele <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Tüm Taranan Maçlar Listesi */}
          {(() => {
            const highList = data.allScanned.filter(
              (item) => evalFootballStakeTier(item.bestPick).tier === "high"
            );
            const shownScanned = onlyHighStake ? highList : data.allScanned;
            return (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-bold text-white">
                <ShieldCheck className="h-4 w-4 text-cyan-400" />
                Tüm Taranan Maçlar — En Güvenilir Oynanabilir Tercihler ({shownScanned.length})
              </h3>
              <button
                type="button"
                onClick={() => setOnlyHighStake((v) => !v)}
                className={`rounded-full border px-3 py-1 text-xs font-extrabold transition ${
                  onlyHighStake
                    ? "border-emerald-400 bg-emerald-500 text-slate-950"
                    : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                }`}
              >
                ★ Sadece Yüksek Kasa (%3-5) ({highList.length})
              </button>
            </div>
            {shownScanned.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-400">
                Şu an 72+ güven ve tüm yüksek kasa kurallarını geçen maç yok. Standart tercihler için filtreyi kapatabilirsin.
              </p>
            ) : (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {shownScanned.map((item) => {
                const p = item.bestPick;
                const displayOdds = p.bookOdds ?? p.fairOdds;
                const stake = evalFootballStakeTier(p);
                return (
                  <button
                    key={item.fixtureId}
                    type="button"
                    onClick={() => onSelectMatch(item.home.id, item.away.id, item.fixtureId)}
                    className={`rounded-xl border bg-slate-950/60 p-3 text-left transition hover:border-emerald-500/50 hover:bg-slate-900 ${stake.borderClass}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-400">
                      <span className="text-emerald-400/90">{item.leagueName}</span>
                      <div className="flex items-center gap-1.5">
                        <span className={`rounded-full border px-2 py-0.5 text-[9px] font-extrabold ${stake.badgeClass}`}>
                          {stake.shortLabel}
                        </span>
                        <span>Güven: <strong className="text-white">{p.confidence}</strong></span>
                      </div>
                    </div>
                    <div className="mt-0.5 text-xs font-bold text-white">
                      {item.home.name} - {item.away.name}
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-emerald-300">{p.label}</span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-xs font-extrabold text-white">
                        {displayOdds.toFixed(2)}
                        {p.bookOdds ? " ★" : ""}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
                      <span>Olasılık: %{p.probability.toFixed(1)}</span>
                      {p.hitTotal > 0 && <span>Benzer maç: {p.hitCount}/{p.hitTotal}</span>}
                    </div>
                    {p.reactionTag && (
                      <div className="mt-1 truncate text-[10px] font-bold text-amber-300">
                        ⚡ {p.reactionTag}
                        {p.reactionDelta && p.reactionDelta > 0 ? ` (+${p.reactionDelta} güven)` : ""}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
            )}
            <p className="mt-2.5 text-[10px] text-slate-500">
              ★ işaretli oranlar doğrudan canlı piyasadan (ESPN/DraftKings) çekilen gerçek oran ve baremlerdir; diğerleri modelin adil oranıdır.
            </p>
          </div>
            );
          })()}
        </>
      )}
    </div>
  );
}
