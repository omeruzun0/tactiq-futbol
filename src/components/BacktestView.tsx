"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Award,
  BookmarkCheck,
  CheckCircle2,
  Clock,
  Loader2,
  MinusCircle,
  RefreshCw,
  XCircle,
} from "lucide-react";
import {
  JournalSport,
  SavedPick,
  applyJournalGrades,
  importCachedPicksToJournal,
  loadJournal,
} from "@/lib/pickJournal";

interface BacktestRow {
  id: string;
  date: string;
  match: string;
  market: string;
  selection: string;
  confidence: number;
  probability: number;
  actual: string;
  won: boolean;
}

interface MarketSummary {
  market: string;
  won: number;
  total: number;
  rate: number;
}

interface BacktestData {
  sport: string;
  days: number;
  minConf: number;
  gamesChecked: number;
  won: number;
  total: number;
  rate: number;
  markets: MarketSummary[];
  rows: BacktestRow[];
}

function getRecentSportDayCutoffClient(timestamps: number[], nowMs = Date.now()): number {
  const now = new Date(nowMs);
  const todayNoonTr = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 9, 0, 0, 0);
  const lastNoonTr = nowMs >= todayNoonTr ? todayNoonTr : todayNoonTr - 86400000;
  if (timestamps.some((ts) => ts >= lastNoonTr)) return lastNoonTr;
  return lastNoonTr - 86400000;
}

export default function BacktestView() {
  const [viewMode, setViewMode] = useState<"journal" | "model">("journal");

  // --- Model Geriye Dönük Test ---
  const [sport, setSport] = useState<"nba" | "euroleague" | "football">("nba");
  const [days, setDays] = useState<number>(7);
  const [minConf, setMinConf] = useState<number>(72);
  const [data, setData] = useState<BacktestData | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  // --- Canlı Kayıtlarım (Birebir 1xBet Günlüğü) ---
  const [journal, setJournal] = useState<SavedPick[]>([]);
  const [grading, setGrading] = useState<boolean>(false);
  const [jSport, setJSport] = useState<"all" | JournalSport>("all");
  const [jDays, setJDays] = useState<number>(7);
  const [jMinConf, setJMinConf] = useState<number>(0);
  const [jStatus, setJStatus] = useState<"all" | "settled" | "pending">("all");
  const [jOnlyExtra, setJOnlyExtra] = useState<boolean>(false);

  const loadModelBacktest = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/backtest?sport=${sport}&days=${days}&minConf=${minConf}`);
      const d = (await r.json()) as BacktestData;
      setData(d);
    } finally {
      setLoading(false);
    }
  }, [sport, days, minConf]);

  const refreshJournal = useCallback(async () => {
    importCachedPicksToJournal();
    const items = loadJournal();
    setJournal(items);

    const pending = items.filter((x) => !x.status || x.status === "pending");
    if (pending.length === 0) return;

    setGrading(true);
    try {
      const r = await fetch("/api/journal/grade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ picks: pending }),
      });
      if (r.ok) {
        const res = (await r.json()) as {
          grades?: Record<string, { status: "pending" | "won" | "lost" | "void"; actual?: string }>;
          syncing?: string[];
        };
        if (res.grades && Object.keys(res.grades).length > 0) {
          setJournal(applyJournalGrades(res.grades));
        }
        if (res.syncing && res.syncing.length > 0) {
          window.setTimeout(() => {
            void refreshJournal();
          }, 8000);
        }
      }
    } finally {
      setGrading(false);
    }
  }, []);

  useEffect(() => {
    refreshJournal();
  }, [refreshJournal]);

  useEffect(() => {
    if (viewMode === "model") loadModelBacktest();
  }, [viewMode, loadModelBacktest]);

  const filteredJournal = useMemo(() => {
    let list = journal;
    if (jSport !== "all") list = list.filter((x) => x.sport === jSport);
    if (jOnlyExtra) list = list.filter((x) => Boolean(x.isExtra));
    if (jMinConf > 0) list = list.filter((x) => x.confidence >= jMinConf);
    if (jStatus === "settled") list = list.filter((x) => x.status === "won" || x.status === "lost");
    if (jStatus === "pending") list = list.filter((x) => !x.status || x.status === "pending");

    if (jDays > 0) {
      const cutoff =
        jDays === 1
          ? getRecentSportDayCutoffClient(list.map((x) => Date.parse(x.date) || x.savedAt))
          : Date.now() - jDays * 86400000;
      list = list.filter((x) => (Date.parse(x.date) || x.savedAt) >= cutoff);
    }

    return [...list].sort(
      (a, b) =>
        b.confidence - a.confidence ||
        b.probability - a.probability ||
        (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0)
    );
  }, [journal, jSport, jDays, jMinConf, jStatus, jOnlyExtra]);

  const jStats = useMemo(() => {
    const won = filteredJournal.filter((x) => x.status === "won").length;
    const lost = filteredJournal.filter((x) => x.status === "lost").length;
    const pending = filteredJournal.filter((x) => !x.status || x.status === "pending").length;
    const settled = won + lost;
    const rate = settled > 0 ? Math.round((won / settled) * 1000) / 10 : 0;
    const exWon = filteredJournal.filter((x) => x.isExtra && x.status === "won").length;
    const exLost = filteredJournal.filter((x) => x.isExtra && x.status === "lost").length;
    return { won, lost, pending, settled, rate, exWon, exTotal: exWon + exLost };
  }, [filteredJournal]);

  const sportLabel = (s: JournalSport) =>
    s === "nba" ? "NBA" : s === "euroleague" ? "EuroLig" : "Futbol";

  return (
    <div className="space-y-5">
      {/* Üst Başlık & Mod Seçici */}
      <div className="rounded-2xl border border-cyan-500/30 bg-gradient-to-br from-slate-900 via-slate-900 to-cyan-950/20 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-extrabold text-white">
              <Award className="h-5 w-5 text-cyan-400" />
              Gerçek Başarı Karnesi
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {viewMode === "journal"
                ? "Ekranda gördüğün tüm canlı 1xBet tahminleri (90+ ve Ek Toplamlar dahil) otomatik kaydedilir; maç bitince gerçek sonuca göre Tuttu / Yattı işlenir."
                : "Modelin geçmiş bitmiş maçlarda tahmini baremlerle (1xBet canlı oranı olmadan) geriye dönük doğrulaması."}
            </p>
          </div>
          <button
            type="button"
            onClick={viewMode === "journal" ? refreshJournal : loadModelBacktest}
            disabled={viewMode === "journal" ? grading : loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${(viewMode === "journal" ? grading : loading) ? "animate-spin" : ""}`}
            />
            {viewMode === "journal" ? "Sonuçları Kontrol Et" : "Yenile"}
          </button>
        </div>

        {/* 2 Sekme: Canlı Kayıtlarım vs Model Testi */}
        <div className="mt-4 grid grid-cols-1 gap-2 sm:inline-flex rounded-xl border border-slate-700 bg-slate-950 p-1 text-xs">
          <button
            type="button"
            onClick={() => setViewMode("journal")}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 font-extrabold transition ${
              viewMode === "journal"
                ? "bg-emerald-500 text-slate-950"
                : "text-slate-300 hover:text-white"
            }`}
          >
            <BookmarkCheck className="h-4 w-4" />
            Canlı Kayıtlarım (Birebir 1xBet)
            {journal.length > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-black ${
                  viewMode === "journal" ? "bg-slate-950/20 text-slate-950" : "bg-slate-800 text-emerald-300"
                }`}
              >
                {journal.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setViewMode("model")}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 font-extrabold transition ${
              viewMode === "model"
                ? "bg-cyan-500 text-slate-950"
                : "text-slate-300 hover:text-white"
            }`}
          >
            <Award className="h-4 w-4" />
            Model Geriye Dönük Test (Tahmini Barem)
          </button>
        </div>

        {viewMode === "journal" ? (
          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <div className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-1 text-xs">
              {(
                [
                  { id: "all", label: "Tümü" },
                  { id: "nba", label: "NBA" },
                  { id: "euroleague", label: "EuroLig" },
                  { id: "football", label: "Futbol" },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setJSport(s.id)}
                  className={`rounded-lg px-3 py-1.5 font-bold transition ${
                    jSport === s.id ? "bg-emerald-500 text-slate-950" : "text-slate-300 hover:text-white"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <select
              value={jDays}
              onChange={(e) => setJDays(Number(e.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-white"
            >
              <option value={1}>Son 1 Gün (Dün / Bu Gece)</option>
              <option value={7}>Son 7 Gün</option>
              <option value={14}>Son 14 Gün</option>
              <option value={30}>Son 30 Gün</option>
              <option value={0}>Tüm Kayıtlar</option>
            </select>

            <select
              value={jMinConf}
              onChange={(e) => setJMinConf(Number(e.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-emerald-400"
            >
              <option value={0}>Tüm Güvenler</option>
              <option value={72}>Güven: 72+</option>
              <option value={80}>Güven: 80+</option>
              <option value={90}>Güven: 90+ (En Güçlüler)</option>
            </select>

            <select
              value={jStatus}
              onChange={(e) => setJStatus(e.target.value as "all" | "settled" | "pending")}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200"
            >
              <option value="all">Tümü (Sonuç + Bekleyen)</option>
              <option value="settled">Sadece Sonuçlanan</option>
              <option value="pending">Sadece Bekleyen</option>
            </select>

            <button
              type="button"
              onClick={() => setJOnlyExtra((v) => !v)}
              className={`rounded-xl border px-3 py-2 text-xs font-bold transition ${
                jOnlyExtra
                  ? "border-fuchsia-400 bg-fuchsia-500 text-slate-950"
                  : "border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-300 hover:bg-fuchsia-500/20"
              }`}
            >
              Sadece Ek Toplam (…+)
            </button>
          </div>
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-1 text-xs">
              {(
                [
                  { id: "nba", label: "NBA Oyuncu" },
                  { id: "euroleague", label: "EuroLeague" },
                  { id: "football", label: "Futbol" },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSport(s.id)}
                  className={`rounded-lg px-3 py-1.5 font-bold transition ${
                    sport === s.id ? "bg-cyan-500 text-slate-950" : "text-slate-300 hover:text-white"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-white"
            >
              <option value={1}>Son 1 Gün (Dün / Bu Gece)</option>
              <option value={7}>Son 7 Gün</option>
              <option value={14}>Son 14 Gün</option>
              <option value={30}>Son 30 Gün</option>
            </select>

            <select
              value={minConf}
              onChange={(e) => setMinConf(Number(e.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-emerald-400"
            >
              <option value={68}>Min. Güven: 68+</option>
              <option value={72}>Min. Güven: 72+ (Önerilen)</option>
              <option value={76}>Min. Güven: 76+ (Yüksek)</option>
              <option value={80}>Min. Güven: 80+ (Elit)</option>
            </select>
          </div>
        )}
      </div>

      {/* --- CANLI KAYITLARIM GÖRÜNÜMÜ --- */}
      {viewMode === "journal" ? (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-center">
              <div className="text-xs font-semibold text-emerald-300">Canlı İsabet Oranı</div>
              <div className="mt-1 text-2xl font-black text-emerald-400 sm:text-3xl">
                {jStats.settled > 0 ? `%${jStats.rate.toFixed(1)}` : "-"}
              </div>
              <div className="text-[11px] text-slate-300">
                {jStats.won} Tuttu / {jStats.lost} Yattı
              </div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 text-center">
              <div className="text-xs font-semibold text-slate-400">Kayıtlı Tahmin</div>
              <div className="mt-1 text-2xl font-black text-white sm:text-3xl">{filteredJournal.length}</div>
              <div className="text-[11px] text-slate-400">Bu cihazda 35 gün saklanır</div>
            </div>
            <div className="rounded-2xl border border-fuchsia-500/30 bg-fuchsia-500/10 p-4 text-center">
              <div className="text-xs font-semibold text-fuchsia-300">Ek Toplam (…+)</div>
              <div className="mt-1 text-2xl font-black text-fuchsia-300 sm:text-3xl">
                {jStats.exTotal > 0 ? `%${((jStats.exWon / jStats.exTotal) * 100).toFixed(0)}` : "-"}
              </div>
              <div className="text-[11px] text-slate-300">
                {jStats.exWon} / {jStats.exTotal} tuttu
              </div>
            </div>
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-center">
              <div className="text-xs font-semibold text-amber-300">Bekleyen Maç</div>
              <div className="mt-1 text-2xl font-black text-amber-300 sm:text-3xl">{jStats.pending}</div>
              <div className="text-[11px] text-slate-300">Maç bitince otomatik işlenir</div>
            </div>
          </div>

          {filteredJournal.length === 0 ? (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-10 text-center text-sm text-slate-400">
              {journal.length === 0
                ? "Henüz kaydedilmiş canlı tahmin yok. NBA, EuroLeague veya Futbol sekmesini açtığında gördüğün tüm canlı 1xBet (Ana + Ek Toplam) tahminleri otomatik olarak buraya kaydedilecek ve maç bitince Tuttu / Yattı diye işaretlenecek."
                : "Seçili filtreye uyan kayıtlı tahmin yok. Gün aralığını veya güven eşiğini genişletip tekrar dene."}
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white">
                  Birebir Kaydedilen Canlı Tahminler (Güven ↓)
                </h3>
                {grading && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-emerald-300">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Maç sonuçları kontrol ediliyor...
                  </span>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 text-left">Tarih / Maç</th>
                      <th className="py-2 text-left">Pazar</th>
                      <th className="py-2 text-left">Tahmin</th>
                      <th className="py-2 text-right">Oran</th>
                      <th className="py-2 text-right">Güven ↓</th>
                      <th className="py-2 text-right">Gerçekleşen</th>
                      <th className="py-2 text-center">Sonuç</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredJournal.slice(0, 200).map((r) => (
                      <tr key={r.id} className="border-t border-slate-800/70">
                        <td className="py-2 text-slate-200">
                          <div className="flex items-center gap-1.5 font-semibold">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[9px] font-extrabold ${
                                r.sport === "nba"
                                  ? "bg-orange-500/20 text-orange-300"
                                  : r.sport === "euroleague"
                                  ? "bg-amber-500/20 text-amber-300"
                                  : "bg-emerald-500/20 text-emerald-300"
                              }`}
                            >
                              {sportLabel(r.sport)}
                            </span>
                            {r.match}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {new Date(r.date).toLocaleString("tr-TR", {
                              day: "2-digit",
                              month: "short",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </div>
                        </td>
                        <td className="py-2 text-slate-400">
                          <div>{r.market}</div>
                          {r.isExtra && (
                            <span className="mt-0.5 inline-block rounded-full border border-fuchsia-500/40 bg-fuchsia-500/15 px-1.5 py-0.5 text-[9px] font-extrabold text-fuchsia-300">
                              Ek Toplam
                            </span>
                          )}
                        </td>
                        <td className="py-2 font-bold text-white">{r.selection}</td>
                        <td className="py-2 text-right text-slate-300">
                          <div className="font-bold text-orange-300">{r.odds ? r.odds.toFixed(2) : "-"}</div>
                          <div className="text-[9px] text-slate-500">{r.bookmaker ?? ""}</div>
                        </td>
                        <td className="py-2 text-right font-extrabold text-cyan-300">{r.confidence}</td>
                        <td className="py-2 text-right font-bold text-slate-200">{r.actual ?? "-"}</td>
                        <td className="py-2 text-center">
                          {r.status === "won" ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-400">
                              <CheckCircle2 className="h-3 w-3" /> Tuttu
                            </span>
                          ) : r.status === "lost" ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold text-rose-400">
                              <XCircle className="h-3 w-3" /> Yattı
                            </span>
                          ) : r.status === "void" ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-700/50 px-2 py-0.5 text-[10px] font-bold text-slate-300">
                              <MinusCircle className="h-3 w-3" /> İptal
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                              <Clock className="h-3 w-3" /> Bekliyor
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ) : loading ? (
        <div className="flex h-52 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/50 text-sm text-slate-400">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-cyan-400" />
          Geçmiş maçlar geriye dönük test ediliyor...
        </div>
      ) : !data || data.total === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-10 text-center text-sm text-slate-400">
          Bu aralıkta ve güven eşiğinde test edilecek bitmiş maç tahmini bulunamadı. Gün aralığını genişletip veya güven eşiğini düşürüp tekrar dene.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-center">
              <div className="text-xs font-semibold text-emerald-300">Genel İsabet Oranı</div>
              <div className="mt-1 text-3xl font-black text-emerald-400">%{data.rate.toFixed(1)}</div>
              <div className="text-xs text-slate-300">
                {data.won} Tuttu / {data.total - data.won} Yattı
              </div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 text-center">
              <div className="text-xs font-semibold text-slate-400">Test Edilen Tahmin</div>
              <div className="mt-1 text-3xl font-black text-white">{data.total}</div>
              <div className="text-xs text-slate-400">Güven ≥ {data.minConf} olanlar</div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 text-center">
              <div className="text-xs font-semibold text-slate-400">İncelenen Bitmiş Maç</div>
              <div className="mt-1 text-3xl font-black text-cyan-400">{data.gamesChecked}</div>
              <div className="text-xs text-slate-400">
                {data.days === 1 ? "Son 1 gün (Dün / Bu gece)" : `Son ${data.days} gün`}
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <h3 className="mb-3 text-sm font-bold text-white">Pazar Bazlı İsabet Oranları</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {data.markets.map((m) => (
                <div key={m.market} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-white">{m.market}</span>
                    <span
                      className={`font-extrabold ${
                        m.rate >= 70 ? "text-emerald-400" : m.rate >= 55 ? "text-amber-400" : "text-rose-400"
                      }`}
                    >
                      %{m.rate.toFixed(1)}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      style={{ width: `${m.rate}%` }}
                      className={`h-full rounded-full ${
                        m.rate >= 70 ? "bg-emerald-500" : m.rate >= 55 ? "bg-amber-500" : "bg-rose-500"
                      }`}
                    />
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">
                    {m.won} / {m.total} tuttu
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <h3 className="mb-3 text-sm font-bold text-white">Son Bitmiş Maçlarda Tahmin Sonuçları</h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2 text-left">Tarih / Maç</th>
                    <th className="py-2 text-left">Pazar</th>
                    <th className="py-2 text-left">Tahmin</th>
                    <th className="py-2 text-right">Güven ↓</th>
                    <th className="py-2 text-right">Gerçekleşen</th>
                    <th className="py-2 text-center">Sonuç</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.id} className="border-t border-slate-800/70">
                      <td className="py-2 text-slate-200">
                        <div className="font-semibold">{r.match}</div>
                        <div className="text-[10px] text-slate-500">
                          {new Date(r.date).toLocaleDateString("tr-TR", { day: "2-digit", month: "short" })}
                        </div>
                      </td>
                      <td className="py-2 text-slate-400">{r.market}</td>
                      <td className="py-2 font-bold text-white">{r.selection}</td>
                      <td className="py-2 text-right font-semibold text-cyan-300">{r.confidence}</td>
                      <td className="py-2 text-right font-bold text-slate-200">{r.actual}</td>
                      <td className="py-2 text-center">
                        {r.won ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" /> Tuttu
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold text-rose-400">
                            <XCircle className="h-3 w-3" /> Yattı
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
