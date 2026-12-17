"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  BasketLeague,
  NBA_STYLE_LABELS,
  NbaGameAnalysis,
  NbaPlayerAnalysis,
  NbaPropEvaluation,
  NbaStatKey,
  NbaStyleKey,
} from "@/lib/nba/types";
import { evalBasketStakeTier } from "@/lib/stakeTier";
import { SavedPick, fmtJournalSelection, upsertJournalPicks } from "@/lib/pickJournal";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CalendarDays,
  DollarSign,
  Flame,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Ticket,
  TrendingUp,
  UserMinus,
  Users,
} from "lucide-react";

interface NbaStatus {
  season: number;
  totals: { games: number; finished: number; withBoxscore: number };
  sync: { running: boolean; phase: string; message: string; done: number; total: number; error?: string };
}

interface NbaCatalogGame {
  id: number;
  date: string;
  status: string;
  home: { id: number; name: string; abbr: string; logo?: string };
  away: { id: number; name: string; abbr: string; logo?: string };
  score: { home: number | null; away: number | null };
  spread: number | null;
  overUnder: number | null;
  homeB2B: boolean;
  awayB2B: boolean;
}

interface NbaDailyPick {
  gameId: number;
  date: string;
  matchLabel: string;
  playerId: number;
  playerName: string;
  teamAbbr: string;
  pos: string;
  blowoutRisk?: "Düşük" | "Orta" | "Yüksek";
  isB2B?: boolean;
  prop: NbaPropEvaluation;
}

interface NbaPicksResponse {
  scannedGames: number;
  realOddsGames: number;
  withOdds: boolean;
  usedFallback?: boolean;
  oddsError?: string | null;
  remainingCredits?: number | null;
  fetchedAt?: number | null;
  coupon: { legs: NbaDailyPick[]; totalOdds: number };
  allPicks: NbaDailyPick[];
}

const CACHE_12H_MS = 12 * 60 * 60 * 1000;

function readBrowserCache<T>(key: string): { savedAt: number; data: T } | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt: number; data: T };
    if (!parsed?.savedAt || Date.now() - parsed.savedAt > CACHE_12H_MS) {
      window.localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeBrowserCache<T>(key: string, data: T, savedAt = Date.now()) {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(key, JSON.stringify({ savedAt, data }));
  } catch {
    // localStorage doluysa sessizce yoksay
  }
}

function fmtUpdatedTime(ts: number | null | undefined): string {
  if (!ts) return "";
  return new Date(ts).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
}

function fmtLine(n: number) {
  return n.toFixed(1).replace(".", ",");
}

function fmtPropLabel(pr: Pick<NbaPropEvaluation, "statLabel" | "line" | "bestSide" | "milestone">) {
  if (pr.milestone !== undefined) {
    return `${pr.statLabel} ${pr.milestone}+ (${pr.milestone} veya daha fazla)`;
  }
  return `${pr.statLabel} ${fmtLine(pr.line)} ${pr.bestSide === "over" ? "Üst" : "Alt"}`;
}

function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const p =
    d *
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}

function MiniL5Bars({
  values,
  line,
}: {
  values: Array<{ val: number; opp: string; min: number; hit: boolean }>;
  line: number;
}) {
  const maxVal = Math.max(line * 1.25, ...values.map((v) => v.val), 1);
  return (
    <div className="flex items-end gap-1.5 h-14 pt-2">
      {values.map((v, i) => {
        const hPct = Math.max(14, Math.min(100, Math.round((v.val / maxVal) * 100)));
        const isOver = v.val > line;
        return (
          <div key={i} className="flex flex-1 flex-col items-center gap-0.5">
            <span className="text-[10px] font-bold text-white">{v.val}</span>
            <div className="w-full flex items-end justify-center h-7 bg-slate-800/60 rounded-sm overflow-hidden">
              <div
                style={{ height: `${hPct}%` }}
                className={`w-full rounded-t-sm transition-all ${
                  isOver ? "bg-emerald-500" : "bg-rose-500/80"
                }`}
              />
            </div>
            <span className="text-[9px] text-slate-500">{v.opp}</span>
          </div>
        );
      })}
    </div>
  );
}

function PlayerDetailCard({ player }: { player: NbaPlayerAnalysis }) {
  const [stat, setStat] = useState<NbaStatKey>(player.bestProp.stat);
  const prop = player.props[stat];
  const [customLine, setCustomLine] = useState<number>(prop.line);
  const [customDir, setCustomDir] = useState<"over" | "under">(prop.bestSide);
  const [siteOddsText, setSiteOddsText] = useState<string>(
    prop.bestOdds ? String(prop.bestOdds) : ""
  );

  useEffect(() => {
    const p = player.props[stat];
    setCustomLine(p.line);
    setCustomDir(p.bestSide);
    setSiteOddsText(p.bestOdds ? String(p.bestOdds) : "");
  }, [player.id, stat, player.props]);

  // Kullanıcının girdiği bareme göre anlık olasılık & Son 5 / Benzer isabet
  const safeStd = Math.max(stat === "tpm" ? 0.7 : 1.25, prop.stdDev);
  const pOver = Math.min(0.95, Math.max(0.05, 1 - normalCdf((customLine - prop.projected) / safeStd)));
  const probPct = Math.round((customDir === "over" ? pOver : 1 - pOver) * 1000) / 10;
  const check = (v: number) => (customDir === "over" ? v > customLine : v < customLine);

  const l5Logs = player.recentLogs.slice(0, 5).reverse();
  const l5Hit = l5Logs.filter((l) => check(l[stat])).length;
  const simHit = player.similarLogs.filter((l) => check(l[stat])).length;

  const siteOdds = parseFloat(siteOddsText.replace(",", "."));
  const hasSiteOdds = Number.isFinite(siteOdds) && siteOdds > 1.01;
  const implied = hasSiteOdds ? 100 / siteOdds : null;
  const edge = implied !== null ? Math.round((probPct - implied) * 10) / 10 : null;

  // Kullanıcının girdiği barem ve orana göre anlık Güven Puanı (analyze.ts ile birebir aynı Son 5 formülü)
  const pDec = probPct / 100;
  const l5Rate = l5Logs.length ? l5Hit / l5Logs.length : pDec;
  const simRate = player.similarLogs.length ? simHit / player.similarLogs.length : pDec;
  let customConfRaw = 100 * (0.5 * pDec + 0.33 * l5Rate + 0.17 * simRate);
  if (edge !== null && edge > 0) customConfRaw += Math.min(5, edge * 0.4);
  if (hasSiteOdds) customConfRaw += 2;
  const customConf = player.missing ? 0 : Math.min(95, Math.max(20, Math.round(customConfRaw)));

  return (
    <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-950/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded bg-orange-500/20 px-2 py-0.5 text-[10px] font-bold text-orange-300">
              {player.teamAbbr} • {player.rawPos}
            </span>
            <h4 className="text-base font-extrabold text-white">{player.name}</h4>
            {player.injuryStatus && (
              <span className="rounded-full bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-300">
                {player.injuryStatus}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Ort. Süre: <strong className="text-slate-200">{player.avgMin} dk</strong> → Beklenen Süre:{" "}
            <strong className="text-emerald-400">{player.projMin} dk</strong> • {player.gamesPlayed} maç
          </p>
        </div>

        {/* Sayı / Ribaund / Asist / 3PT + Kombo Pazarlar */}
        <div className="flex flex-wrap gap-1 rounded-xl border border-slate-800 bg-slate-900 p-1 text-xs">
          {(
            [
              { k: "pts", short: "Sayı" },
              { k: "reb", short: "Rib" },
              { k: "ast", short: "Ast" },
              { k: "tpm", short: "3PT" },
              { k: "pra", short: "S+R+A" },
              { k: "pr", short: "S+R" },
              { k: "pa", short: "S+A" },
              { k: "ra", short: "R+A" },
            ] as Array<{ k: NbaStatKey; short: string }>
          ).map(({ k, short }) => (
            <button
              key={k}
              type="button"
              onClick={() => setStat(k)}
              className={`rounded-lg px-2.5 py-1.5 font-bold transition ${
                stat === k ? "bg-orange-500 text-slate-950" : "text-slate-300 hover:text-white"
              }`}
            >
              {short} ({player.props[k].projected})
            </button>
          ))}
        </div>
      </div>

      {/* İstatistik Özeti + Son 5 Bar Grafiği */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
        <div className="md:col-span-5 grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5">
            <div className="text-[10px] text-emerald-300">Model Projeksiyonu</div>
            <div className="text-xl font-black text-white">{prop.projected}</div>
            <div className="text-[10px] text-slate-400">
              Sezon: {prop.seasonAvg} • Ev: {prop.homeAvg ?? "-"} / Dep: {prop.awayAvg ?? "-"}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-2.5">
            <div className="text-[10px] text-slate-400">Son 5 Maç Ort.</div>
            <div className="text-lg font-bold text-white">{prop.l5Avg}</div>
            <div className="text-[10px] text-cyan-300">
              Benzer: {prop.similarAvg ?? "-"}
              {prop.h2hValues && prop.h2hValues.length > 0 && (
                <span className="text-amber-300"> • H2H: {prop.h2hAvg} ({prop.h2hValues.join(",")})</span>
              )}
            </div>
          </div>
        </div>

        <div className="md:col-span-7 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>Son 5 Maç ({fmtLine(customLine)} baremine göre)</span>
            <span className="font-bold text-emerald-400">
              Son 5: {l5Hit}/{l5Logs.length} • Benzer: {simHit}/{player.similarLogs.length}
            </span>
          </div>
          <MiniL5Bars
            values={l5Logs.map((l) => ({
              val: l[stat],
              opp: l.oppAbbr,
              min: l.min,
              hit: check(l[stat]),
            }))}
            line={customLine}
          />
        </div>
      </div>

      {/* Stake / Melbet Barem & Oran Kontrol */}
      <div className="rounded-xl border border-cyan-500/30 bg-cyan-950/15 p-3.5">
        {prop.extraLines && prop.extraLines.length > 0 && (
          <div className="mb-3 border-b border-slate-800/80 pb-2.5">
            <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-fuchsia-300">
              1xBet Açık Ek Toplamlar (Tıkla & Hesapla)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {prop.extraLines
                .filter((ex) => {
                  const o = ex.overOdds ?? ex.underOdds;
                  return o !== undefined && o >= 1.15 && o <= 4.5;
                })
                .slice(0, 12)
                .map((ex, idx) => {
                  const isMs = ex.milestone !== undefined;
                  const dir: "over" | "under" = isMs || ex.overOdds ? "over" : "under";
                  const odds = dir === "over" ? ex.overOdds : ex.underOdds;
                  const active = customLine === ex.line && customDir === dir;
                  return (
                    <button
                      key={`${ex.line}-${ex.milestone ?? "alt"}-${idx}`}
                      type="button"
                      onClick={() => {
                        setCustomLine(ex.line);
                        setCustomDir(dir);
                        if (odds) setSiteOddsText(String(odds));
                      }}
                      className={`rounded-lg border px-2 py-1 text-[11px] font-bold transition ${
                        active
                          ? "border-fuchsia-400 bg-fuchsia-500 text-slate-950"
                          : "border-fuchsia-500/30 bg-fuchsia-500/10 text-fuchsia-200 hover:bg-fuchsia-500/20"
                      }`}
                    >
                      {isMs ? `${ex.milestone}+` : `${fmtLine(ex.line)} ${dir === "over" ? "Üst" : "Alt"}`}
                      {odds ? ` @${odds.toFixed(2)}` : ""}
                    </button>
                  );
                })}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-cyan-300">
            Barem & Oran Kontrol {prop.isRealLine ? `(${prop.bookmaker} canlı baremi)` : "(Stake / Melbet baremini ayarla)"}
          </span>
          <span className="text-slate-300">
            Güven: <strong className={customConf >= 75 ? "text-emerald-400" : customConf >= 70 ? "text-cyan-300" : "text-amber-300"}>{customConf}/100</strong> • Olasılık:{" "}
            <strong className="text-emerald-400">%{probPct.toFixed(1)}</strong> • Adil Oran:{" "}
            <strong className="text-white">{(100 / Math.max(1, probPct)).toFixed(2)}</strong>
          </span>
        </div>

        <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="flex items-center overflow-hidden rounded-lg border border-slate-700 bg-slate-950">
            <button
              type="button"
              onClick={() => setCustomLine((l) => Math.max(0.5, l - 1))}
              className="h-9 w-10 border-r border-slate-800 text-base font-bold text-white hover:bg-slate-800"
            >
              −
            </button>
            <div className="flex-1 text-center text-sm font-extrabold text-white">
              {fmtLine(customLine)}
            </div>
            <button
              type="button"
              onClick={() => setCustomLine((l) => l + 1)}
              className="h-9 w-10 border-l border-slate-800 text-base font-bold text-white hover:bg-slate-800"
            >
              +
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-700 bg-slate-950 p-1">
            {(["over", "under"] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setCustomDir(d)}
                className={`rounded-md py-1 text-xs font-bold ${
                  customDir === d ? "bg-orange-500 text-slate-950" : "text-slate-300"
                }`}
              >
                {d === "over" ? "Üst" : "Alt"}
              </button>
            ))}
          </div>

          <input
            type="text"
            inputMode="decimal"
            value={siteOddsText}
            onChange={(e) => setSiteOddsText(e.target.value)}
            placeholder="Stake / Site Oranı (ör. 1.85)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-bold text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
          />
        </div>

        {hasSiteOdds && edge !== null && (
          <div
            className={`mt-2.5 flex flex-wrap items-center justify-between rounded-lg border px-3 py-1.5 text-xs ${
              edge >= 3 && probPct >= 56
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                : edge >= 0
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
            }`}
          >
            <span className="font-extrabold">
              {edge >= 3 && probPct >= 56
                ? "OYNA — Değerli + Yüksek Olasılık"
                : edge >= 0
                ? "DEĞERLİ — Orta Risk"
                : "UZAK DUR — Oran Kurtarmıyor"}
            </span>
            <span>
              Model %{probPct.toFixed(1)} vs Oran %{implied!.toFixed(1)} ({edge >= 0 ? "+" : ""}
              {edge.toFixed(1)}%)
            </span>
          </div>
        )}
      </div>

      {/* Analiz Gerekçeleri */}
      {prop.factors.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3 text-xs">
          <div className="mb-1.5 font-bold text-orange-300">Analiz Gerekçeleri (Tempo • DvP • Benzer Rakipler)</div>
          <ul className="space-y-1 text-slate-300 list-disc pl-4">
            {prop.factors.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Benzer Oyun Tarzlı Rakiplere Karşı Tablo */}
      <div>
        <div className="mb-1.5 text-xs font-bold text-slate-200">
          Benzer Oyun Tarzlı Rakiplere Karşı Maçları
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-800">
          <table className="w-full min-w-[440px] text-[11px]">
            <thead className="bg-slate-900 text-slate-400">
              <tr>
                <th className="px-2.5 py-1.5 text-left">Rakip</th>
                <th className="px-2 py-1.5 text-right">Benzerlik</th>
                <th className="px-2 py-1.5 text-right">Dk</th>
                <th className="px-2 py-1.5 text-right">Sayı</th>
                <th className="px-2 py-1.5 text-right">Rib</th>
                <th className="px-2 py-1.5 text-right">Ast</th>
                <th className="px-2 py-1.5 text-right">3PT</th>
                {(stat === "pra" || stat === "pr" || stat === "pa" || stat === "ra") && (
                  <th className="px-2 py-1.5 text-right text-orange-300">{prop.statLabel}</th>
                )}
              </tr>
            </thead>
            <tbody>
              {player.similarLogs.map((l) => (
                <tr key={l.gameId} className="border-t border-slate-800/70">
                  <td className="px-2.5 py-1.5 text-slate-200">
                    {l.isHome ? "(E)" : "(D)"} {l.opponent}
                    <span className="ml-1.5 text-[10px] text-slate-500">
                      {new Date(l.date).toLocaleDateString("tr-TR", { day: "2-digit", month: "short" })}
                    </span>
                  </td>
                  <td className="px-2 py-1.5 text-right font-semibold text-cyan-400">%{l.similarity}</td>
                  <td className="px-2 py-1.5 text-right text-slate-400">{l.min}</td>
                  <td className={`px-2 py-1.5 text-right font-bold ${stat === "pts" ? (check(l.pts) ? "text-emerald-400" : "text-rose-400") : "text-white"}`}>{l.pts}</td>
                  <td className={`px-2 py-1.5 text-right font-bold ${stat === "reb" ? (check(l.reb) ? "text-emerald-400" : "text-rose-400") : "text-white"}`}>{l.reb}</td>
                  <td className={`px-2 py-1.5 text-right font-bold ${stat === "ast" ? (check(l.ast) ? "text-emerald-400" : "text-rose-400") : "text-white"}`}>{l.ast}</td>
                  <td className={`px-2 py-1.5 text-right font-bold ${stat === "tpm" ? (check(l.tpm) ? "text-emerald-400" : "text-rose-400") : "text-white"}`}>{l.tpm}</td>
                  {(stat === "pra" || stat === "pr" || stat === "pa" || stat === "ra") && (
                    <td className={`px-2 py-1.5 text-right font-extrabold ${check(l[stat]) ? "text-emerald-400" : "text-rose-400"}`}>
                      {l[stat]}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default function NbaDashboard({ league = "nba" }: { league?: BasketLeague }) {
  const isEuro = league === "euroleague";
  const leagueTitle = isEuro ? "EuroLeague" : "NBA";

  const [status, setStatus] = useState<NbaStatus | null>(null);
  const [games, setGames] = useState<NbaCatalogGame[]>([]);
  const [selectedGameId, setSelectedGameId] = useState<number | null>(null);
  const [analysis, setAnalysis] = useState<
    (NbaGameAnalysis & { remainingCredits?: number | null; oddsError?: string | null }) | null
  >(null);
  const [selectedPlayerId, setSelectedPlayerId] = useState<number | null>(null);
  const [gameTab, setGameTab] = useState<"picks" | "players" | "injuries" | "style">("picks");
  const [statFilter, setStatFilter] = useState<"all" | NbaStatKey>("all");
  const [sideFilter, setSideFilter] = useState<"all" | "over" | "under">("all");
  const [lineTypeFilter, setLineTypeFilter] = useState<"all" | "main" | "extra">("all");
  const [onlyHighStake, setOnlyHighStake] = useState(false);
  const [loadingGame, setLoadingGame] = useState(false);

  // Günün Oyuncu Kuponu & Tarayıcı
  const [daily, setDaily] = useState<NbaPicksResponse | null>(null);
  const [dailySavedAt, setDailySavedAt] = useState<number | null>(null);
  const [loadingDaily, setLoadingDaily] = useState(false);
  const [dailyStat, setDailyStat] = useState<"all" | NbaStatKey>("all");
  const [dailyDir, setDailyDir] = useState<"all" | "over" | "under">("all");
  const [dailyLineType, setDailyLineType] = useState<"all" | "main" | "extra">("all");
  const [dailyOnlyHigh, setDailyOnlyHigh] = useState(false);
  const [bestListMode, setBestListMode] = useState<"single" | "combo">("single");
  const [warming, setWarming] = useState<{ done: number; total: number } | null>(null);
  const [cachedGameIds, setCachedGameIds] = useState<Set<number>>(new Set());

  const loadStatus = useCallback(async () => {
    const r = await fetch(`/api/nba/status?league=${league}`);
    const d = (await r.json()) as NbaStatus;
    setStatus(d);
    return d;
  }, [league]);

  const loadCatalog = useCallback(async (): Promise<NbaCatalogGame[]> => {
    const r = await fetch(`/api/nba/catalog?league=${league}&days=${isEuro ? 7 : 3}`);
    const d = await r.json();
    const list: NbaCatalogGame[] = d.games ?? [];
    setGames(list);
    return list;
  }, [league, isEuro]);

function recordBasketDailyToJournal(league: BasketLeague, d: NbaPicksResponse, savedAt: number) {
  if (!d?.withOdds || d.usedFallback || !d.allPicks?.length) return;
  const rows: SavedPick[] = [];
  for (const item of d.allPicks) {
    const pr = item.prop;
    if (!pr.isRealLine || pr.confidence < 65) continue;
    rows.push({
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
  upsertJournalPicks(rows);
}

function recordBasketGameToJournal(league: BasketLeague, d: NbaGameAnalysis, savedAt: number) {
  if (!d?.hasRealProps || !d.topPicks?.length) return;
  const matchLabel =
    league === "euroleague" ? `${d.home.abbr} - ${d.away.abbr}` : `${d.away.abbr} @ ${d.home.abbr}`;
  const rows: SavedPick[] = [];
  for (const tp of d.topPicks) {
    const pr = tp.prop;
    if (!pr.isRealLine || pr.confidence < 65) continue;
    rows.push({
      id: `b:${league}:${d.game.id}:${tp.playerId}:${pr.stat}:${pr.line}:${pr.bestSide}`,
      sport: league,
      eventId: d.game.id,
      date: d.game.date,
      match: matchLabel,
      market: pr.statLabel,
      selection: fmtJournalSelection({
        playerName: tp.playerName,
        statLabel: pr.statLabel,
        line: pr.line,
        side: pr.bestSide,
        milestone: pr.milestone,
      }),
      playerId: tp.playerId,
      playerName: tp.playerName,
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
  upsertJournalPicks(rows);
}

  const warmGamesFromServer = useCallback(
    async (gameIds: number[], force: boolean, allowFirstNetwork: boolean) => {
      const uniqueIds = [...new Set(gameIds)].slice(0, 16);
      if (uniqueIds.length === 0) return;

      const ready = new Set<number>();
      const toFetch: number[] = [];
      for (const id of uniqueIds) {
        const gKey = `tactiq_basket_game_v4:${league}:${id}`;
        if (!force) {
          const hit = readBrowserCache<NbaGameAnalysis>(gKey);
          if (hit?.data?.hasRealProps) {
            ready.add(id);
            continue;
          }
        }
        toFetch.push(id);
      }
      setCachedGameIds((prev) => new Set([...prev, ...ready]));
      if (toFetch.length === 0) return;

      setWarming({ done: 0, total: toFetch.length });
      let done = 0;

      const fetchOne = async (id: number, useNet: boolean) => {
        try {
          const gKey = `tactiq_basket_game_v4:${league}:${id}`;
          const qs = new URLSearchParams({ gameId: String(id), league });
          if (useNet) qs.set("fetchOdds", "1");
          const r = await fetch(`/api/nba/game?${qs}`);
          if (r.ok) {
            const d = (await r.json()) as NbaGameAnalysis;
            if (d.hasRealProps) {
              writeBrowserCache(gKey, d);
              recordBasketGameToJournal(league, d, Date.now());
              setCachedGameIds((prev) => new Set([...prev, id]));
              setAnalysis((cur) => (cur && cur.game.id === id ? d : cur));
            }
          }
        } catch {
          // yoksay
        }
        done++;
        setWarming({ done, total: toFetch.length });
      };

      // Sunucu RAM'i henüz ısınmadıysa ilk maçı tek başına (fetchOdds=1) beklet ki
      // kalan tüm maçlar sıcak 12 saatlik RAM havuzundan 0 ekstra krediyle paralel okunsun.
      let startIdx = 0;
      if (allowFirstNetwork && toFetch.length > 0) {
        await fetchOne(toFetch[0], true);
        startIdx = 1;
      }

      let idx = startIdx;
      await Promise.all(
        Array.from({ length: Math.min(4, toFetch.length - startIdx) }, async () => {
          while (idx < toFetch.length) {
            await fetchOne(toFetch[idx++], false);
          }
        })
      );
      setWarming(null);
    },
    [league]
  );

  const loadDaily = useCallback(
    async (withOdds = true, force = false): Promise<NbaPicksResponse | null> => {
      const cacheKey = `tactiq_basket_live_v4:${league}`;
      if (withOdds && !force) {
        const cached = readBrowserCache<NbaPicksResponse>(cacheKey);
        if (cached && cached.data.allPicks?.length > 0) {
          setDaily(cached.data);
          setDailySavedAt(cached.savedAt);
          recordBasketDailyToJournal(league, cached.data, cached.savedAt);
          return cached.data;
        }
      }
      setLoadingDaily(true);
      try {
        const qs = new URLSearchParams({
          league,
          days: String(isEuro ? 7 : 2),
          stat: "all",
          dir: "all",
          withOdds: withOdds ? "1" : "0",
        });
        if (force) qs.set("force", "1");
        const r = await fetch(`/api/nba/picks?${qs}`);
        const d = (await r.json()) as NbaPicksResponse;
        setDaily(d);
        if (withOdds && d.allPicks?.length > 0 && !d.oddsError) {
          const ts = d.fetchedAt || Date.now();
          setDailySavedAt(ts);
          writeBrowserCache(cacheKey, d, ts);
          recordBasketDailyToJournal(league, d, ts);
        } else if (!withOdds) {
          setDailySavedAt(null);
        }
        return d;
      } finally {
        setLoadingDaily(false);
      }
    },
    [league, isEuro]
  );

  /**
   * Tek tuşla: Günün Kuponu + Bültendeki TÜM maçları canlı 1xBet baremleriyle günceller
   * (NBA + EuroLeague toplam yalnızca 1 OddsPapi kredisi harcar, tüm maçları 12 saat tarayıcıda saklar).
   */
  const refreshAllLive = useCallback(
    async (force = false) => {
      if (force) setCachedGameIds(new Set());
      const [catalogList, dailyRes] = await Promise.all([
        loadCatalog(),
        loadDaily(true, force),
      ]);
      const upcomingIds = catalogList
        .filter((g) => g.status !== "FINAL")
        .map((g) => g.id);
      if (dailyRes?.allPicks?.length) {
        for (const p of dailyRes.allPicks) {
          if (!upcomingIds.includes(p.gameId)) upcomingIds.push(p.gameId);
        }
      }
      if (upcomingIds.length > 0 && !dailyRes?.oddsError) {
        // loadDaily taze çekim yaptıysa sunucu RAM'i zaten 12 saatlik 1xBet havuzuyla dolu (0 ekstra kredi!)
        // Eğer daily önbellekten geldiyse ve bazı maçlar eksikse ilk maçta sunucu RAM'ini uyandır (1 kredi)
        const dailyWasFreshFromServer = Boolean(force || (dailyRes && dailyRes.fetchedAt && Date.now() - dailyRes.fetchedAt < 60_000));
        await warmGamesFromServer(upcomingIds, force, !dailyWasFreshFromServer);
      }
    },
    [loadCatalog, loadDaily, warmGamesFromServer]
  );

  useEffect(() => {
    setSelectedGameId(null);
    setAnalysis(null);
    setSelectedPlayerId(null);
    setStatFilter("all");
    setDailyStat("all");
    setDailyDir("all");
    setCachedGameIds(new Set());
    loadStatus();
    // Siteye girince Günün Kuponu + TÜM maçları 12 saatlik canlı önbellekten (eskiyse 1 istekte) yükle
    refreshAllLive(false);
  }, [league, loadStatus, refreshAllLive]);

  const running = status?.sync.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(async () => {
      const s = await loadStatus();
      loadCatalog();
      if (!s.sync.running) refreshAllLive(false);
    }, 2500);
    return () => clearInterval(t);
  }, [running, loadStatus, loadCatalog, refreshAllLive]);

  const openGame = async (gameId: number, fetchOdds = false, missingIds?: number[], force = false) => {
    setSelectedGameId(gameId);
    const gCacheKey = `tactiq_basket_game_v4:${league}:${gameId}`;
    if (!fetchOdds && !force && missingIds === undefined) {
      const cached = readBrowserCache<
        NbaGameAnalysis & { remainingCredits?: number | null; oddsError?: string | null }
      >(gCacheKey);
      if (cached && cached.data.hasRealProps) {
        setAnalysis(cached.data);
        if (cached.data.players?.length) {
          setSelectedPlayerId(cached.data.players[0].id);
        }
        return;
      }
    }
    setLoadingGame(true);
    try {
      const qs = new URLSearchParams({ gameId: String(gameId), league });
      if (fetchOdds) qs.set("fetchOdds", "1");
      if (force) qs.set("force", "1");
      if (missingIds !== undefined) qs.set("missing", missingIds.join(","));
      const r = await fetch(`/api/nba/game?${qs}`);
      const d = await r.json();
      if (r.ok) {
        setAnalysis(d);
        if (d.hasRealProps && missingIds === undefined) {
          writeBrowserCache(gCacheKey, d);
          recordBasketGameToJournal(league, d, Date.now());
          setCachedGameIds((prev) => new Set([...prev, gameId]));
        }
        if (d.players?.length) {
          setSelectedPlayerId((prev) =>
            d.players.some((p: NbaPlayerAnalysis) => p.id === prev) ? prev : d.players[0].id
          );
        }
      }
    } finally {
      setLoadingGame(false);
    }
  };

  const toggleMissing = (playerId: number) => {
    if (!analysis || !selectedGameId) return;
    const set = new Set(analysis.missingPlayerIds);
    if (set.has(playerId)) set.delete(playerId);
    else set.add(playerId);
    openGame(selectedGameId, false, [...set]);
  };

  const syncPct =
    status?.sync.total && status.sync.total > 0
      ? Math.round((status.sync.done / status.sync.total) * 100)
      : 0;

  const activePlayer =
    analysis?.players.find((p) => p.id === selectedPlayerId) ?? analysis?.players[0] ?? null;

  return (
    <div className="space-y-4">
      {running && status && (
        <div className="rounded-2xl border border-orange-500/30 bg-orange-500/10 p-4">
          <div className="flex items-center justify-between text-xs text-orange-200">
            <span className="flex items-center gap-2 font-semibold">
              <Loader2 className="h-4 w-4 animate-spin text-orange-400" />
              {status.sync.message}
            </span>
            <span>%{syncPct}</span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div className="h-full bg-orange-400 transition-all" style={{ width: `${syncPct}%` }} />
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Sol Panel: NBA Bülteni */}
        <aside className="space-y-4 lg:col-span-4">
          <button
            type="button"
            onClick={() => refreshAllLive(true)}
            disabled={loadingDaily || Boolean(warming)}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-orange-500 px-3.5 py-2.5 text-xs font-extrabold text-slate-950 shadow-md shadow-orange-500/15 transition hover:bg-orange-400 disabled:opacity-70"
            title="Tek seferde Günün Kuponu ve tüm maçların canlı 1xBet baremlerini günceller (toplam 1 kredi)"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingDaily || warming ? "animate-spin" : ""}`} />
            {loadingDaily
              ? "Günün Kuponu Güncelleniyor..."
              : warming
              ? `Maçlar Güncelleniyor (${warming.done}/${warming.total})...`
              : `Tüm Maçları & Kuponu Güncelle`}
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedGameId(null);
              setAnalysis(null);
            }}
            className={`flex w-full items-center justify-between rounded-2xl border p-3.5 text-left transition ${
              !analysis
                ? "border-orange-500/60 bg-orange-500/15 text-orange-200"
                : "border-slate-800 bg-slate-900/60 text-slate-200 hover:border-slate-700"
            }`}
          >
            <span className="flex items-center gap-2 text-sm font-extrabold">
              <Ticket className="h-4 w-4 text-orange-400" />
              Günün {leagueTitle} Oyuncu Kuponu
            </span>
            <span className="text-[11px] text-slate-400">
              {status?.totals.withBoxscore ?? 0} maç verisi
            </span>
          </button>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                <CalendarDays className="h-4 w-4 text-orange-400" /> {leagueTitle} Bülteni ({games.length})
              </h2>
              <button
                type="button"
                onClick={async () => {
                  await fetch(`/api/nba/status?league=${league}`, { method: "POST" });
                  loadStatus();
                }}
                className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
                title={`${leagueTitle} verilerini güncelle`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
              </button>
            </div>

            {games.length === 0 ? (
              <p className="text-xs text-slate-500">
                {leagueTitle} 2026-27 sezonu verileri yükleniyor...
              </p>
            ) : (
              <div className="max-h-[65vh] space-y-2 overflow-y-auto pr-1">
                {games.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => openGame(g.id, false)}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      selectedGameId === g.id
                        ? "border-orange-500/70 bg-slate-900"
                        : "border-slate-800 bg-slate-950/50 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                      <span className="flex items-center gap-1.5">
                        {cachedGameIds.has(g.id) && (
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="Canlı 1xBet hazır" />
                        )}
                        {new Date(g.date).toLocaleString("tr-TR", {
                          day: "2-digit",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {g.overUnder && <span className="text-cyan-400">O/U {g.overUnder}</span>}
                        {g.spread !== null && (
                          <span className="text-orange-300">
                            {g.home.abbr} {g.spread > 0 ? `+${g.spread}` : g.spread}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs font-bold text-white">
                      <span>
                        {g.away.name}{" "}
                        {g.awayB2B && (
                          <span className="ml-1 rounded bg-rose-500/20 px-1 py-0.5 text-[9px] text-rose-300">B2B</span>
                        )}
                      </span>
                      {g.score.away !== null && <span className="text-orange-400">{g.score.away}</span>}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between text-xs font-bold text-slate-300">
                      <span>
                        @ {g.home.name}{" "}
                        {g.homeB2B && (
                          <span className="ml-1 rounded bg-rose-500/20 px-1 py-0.5 text-[9px] text-rose-300">B2B</span>
                        )}
                      </span>
                      {g.score.home !== null && <span className="text-orange-400">{g.score.home}</span>}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* Sağ Panel: Günün NBA Kuponu veya Maç Analizi */}
        <section className="lg:col-span-8">
          {loadingGame ? (
            <div className="flex h-64 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/50 text-sm text-slate-400">
              <Loader2 className="mr-2 h-5 w-5 animate-spin text-orange-400" />
              {leagueTitle} oyuncu profilleri, tempo, DvP ve sakatlıklar analiz ediliyor...
            </div>
          ) : analysis ? (
            <div className="space-y-4">
              {/* Maç Başlık Kartı */}
              <div className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 to-slate-950 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-slate-400">
                    <span className="font-bold text-orange-400">{leagueTitle} 2026-27</span> •{" "}
                    {new Date(analysis.game.date).toLocaleString("tr-TR", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                        analysis.game.blowoutRisk === "Yüksek"
                          ? "bg-rose-500/20 text-rose-300"
                          : analysis.game.blowoutRisk === "Orta"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-emerald-500/20 text-emerald-300"
                      }`}
                    >
                      Fark (Blowout) Riski: {analysis.game.blowoutRisk}
                    </span>
                    <button
                      type="button"
                      onClick={() => openGame(analysis.game.id, true, analysis.missingPlayerIds)}
                      className="inline-flex items-center gap-1 rounded-xl bg-orange-500 px-3 py-1.5 text-xs font-extrabold text-slate-950 hover:bg-orange-400"
                    >
                      <DollarSign className="h-3.5 w-3.5" />
                      {analysis.hasRealProps
                        ? `Canlı Barem (${analysis.oddsSource})`
                        : "Canlı 1xBet Barem & Oran Çek"}
                    </button>
                  </div>
                </div>

                {/* Takım Karşılaştırması */}
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {[
                    { t: analysis.away, tag: "Deplasman" },
                    { t: analysis.home, tag: "Ev Sahibi" },
                  ].map(({ t, tag }) => (
                    <div
                      key={t.id}
                      className="rounded-xl border border-slate-800 bg-slate-950/60 p-3"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          {t.logo && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={t.logo} alt="" className="h-8 w-8 object-contain" />
                          )}
                          <div>
                            <div className="text-sm font-extrabold text-white">
                              {t.name}{" "}
                              {t.isBackToBack && (
                                <span className="ml-1 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-300">
                                  B2B
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {tag} • {t.wins}G-{t.losses}M • {t.styleLabel}
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="mt-2 grid grid-cols-3 gap-1.5 text-center text-[11px]">
                        <div className="rounded bg-slate-900 py-1">
                          <span className="text-slate-500">Pace </span>
                          <strong className="text-orange-300">{t.pace}</strong>
                        </div>
                        <div className="rounded bg-slate-900 py-1">
                          <span className="text-slate-500">ORtg </span>
                          <strong className="text-emerald-400">{t.ortg}</strong>
                        </div>
                        <div className="rounded bg-slate-900 py-1">
                          <span className="text-slate-500">DRtg </span>
                          <strong className="text-cyan-400">{t.drtg}</strong>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {(analysis.injuries.home.length > 0 || analysis.injuries.away.length > 0) && (
                  <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-[11px] text-rose-200">
                    <div className="mb-1 flex items-center gap-1.5 font-bold text-rose-300">
                      <AlertTriangle className="h-3.5 w-3.5" /> Canlı Sakatlık Raporu
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      {[...analysis.injuries.away, ...analysis.injuries.home].slice(0, 8).map((inj, i) => (
                        <span key={i}>
                          <strong>{inj.name}</strong> ({inj.status})
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {analysis.oddsError && (
                  <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                    <span>{analysis.oddsError}</span>
                  </div>
                )}
              </div>

              {/* Maç Sekmeleri */}
              <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-800 bg-slate-900/70 p-1.5">
                {(
                  [
                    { id: "picks", label: "En Güçlü Oyuncu Bahisleri", icon: ShieldCheck },
                    { id: "players", label: "Oyuncu Detay & Stake Kontrol", icon: BarChart3 },
                    {
                      id: "injuries",
                      label: `Kadro / Sakatlık (${analysis.missingPlayerIds.length} eksik)`,
                      icon: UserMinus,
                    },
                    { id: "style", label: "Tempo, Stil & DvP", icon: Activity },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setGameTab(t.id)}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold transition ${
                        gameTab === t.id ? "bg-orange-500 text-slate-950" : "text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" /> {t.label}
                    </button>
                  );
                })}
              </div>

              {gameTab === "picks" && (() => {
                const enrichedPicks = analysis.topPicks
                  .filter(
                    (tp) =>
                      (statFilter === "all" || tp.prop.stat === statFilter) &&
                      (sideFilter === "all" || tp.prop.bestSide === sideFilter) &&
                      (lineTypeFilter === "all" ||
                        (lineTypeFilter === "extra" ? Boolean(tp.prop.isExtra) : !tp.prop.isExtra))
                  )
                  .map((tp) => {
                    const isB2B =
                      tp.teamAbbr === analysis.home.abbr
                        ? analysis.home.isBackToBack
                        : analysis.away.isBackToBack;
                    const stake = evalBasketStakeTier({
                      league,
                      prop: tp.prop,
                      blowoutRisk: analysis.game.blowoutRisk,
                      isB2B,
                    });
                    return { tp, stake };
                  });
                const highCount = enrichedPicks.filter((x) => x.stake.tier === "high").length;
                const shownPicks = onlyHighStake
                  ? enrichedPicks.filter((x) => x.stake.tier === "high")
                  : enrichedPicks;

                return (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setOnlyHighStake((v) => !v)}
                      className={`rounded-full border px-3 py-1 text-xs font-extrabold transition ${
                        onlyHighStake
                          ? "border-emerald-400 bg-emerald-500 text-slate-950"
                          : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                      }`}
                    >
                      ★ Sadece Yüksek Kasa (%3-5) ({highCount})
                    </button>
                    {(
                      [
                        { id: "all", label: "Tümü" },
                        { id: "pts", label: "Sayı" },
                        { id: "reb", label: "Ribaund" },
                        { id: "ast", label: "Asist" },
                        { id: "tpm", label: "Üçlük (3PT)" },
                        { id: "pra", label: "Sayı+Rib+Ast" },
                        { id: "pr", label: "Sayı+Ribaund" },
                        { id: "pa", label: "Sayı+Asist" },
                        { id: "ra", label: "Ribaund+Asist" },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setStatFilter(f.id)}
                        className={`rounded-full px-3 py-1 text-xs font-semibold ${
                          statFilter === f.id
                            ? "bg-orange-500 text-slate-950"
                            : "border border-slate-800 bg-slate-900 text-slate-300"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                    <div className="inline-flex rounded-full border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
                      {(
                        [
                          { id: "all", label: "Ana+Ek" },
                          { id: "main", label: "Ana Toplam" },
                          { id: "extra", label: "Ek Toplam (…+)" },
                        ] as const
                      ).map((lt) => (
                        <button
                          key={lt.id}
                          type="button"
                          onClick={() => setLineTypeFilter(lt.id)}
                          className={`rounded-full px-2.5 py-0.5 font-semibold transition ${
                            lineTypeFilter === lt.id
                              ? "bg-fuchsia-500 text-slate-950"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          {lt.label}
                        </button>
                      ))}
                    </div>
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
                          onClick={() => setSideFilter(d.id)}
                          className={`rounded-full px-2.5 py-0.5 font-semibold transition ${
                            sideFilter === d.id ? "bg-cyan-500 text-slate-950" : "text-slate-400 hover:text-white"
                          }`}
                        >
                          {d.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {shownPicks.length === 0 ? (
                    <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-6 text-center text-xs text-slate-400">
                      Bu maçta tüm 4 yüksek kasa kuralını (Güven, Son 5, Benzer Rakipler, Fark/B2B) aynı anda geçen tercih yok. Standart tercihler için filtreyi kapatabilirsin.
                    </div>
                  ) : (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {shownPicks.map(({ tp, stake }, idx) => {
                        const pr = tp.prop;
                        return (
                          <button
                            key={`${tp.playerId}-${pr.stat}-${pr.line}-${pr.bestSide}-${pr.isExtra ? "ex" : "m"}`}
                            type="button"
                            onClick={() => {
                              setSelectedPlayerId(tp.playerId);
                              setGameTab("players");
                            }}
                            className={`rounded-2xl border bg-slate-950/75 p-4 text-left transition hover:border-orange-500/60 ${stake.borderClass}`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
                              <span className="font-bold text-orange-300">
                                #{idx + 1} • {tp.teamAbbr} ({tp.pos})
                              </span>
                              <div className="flex flex-wrap items-center gap-1">
                                {pr.isExtra && (
                                  <span className="rounded-full border border-fuchsia-500/40 bg-fuchsia-500/15 px-2 py-0.5 font-extrabold text-fuchsia-300">
                                    Ek Toplam
                                  </span>
                                )}
                                <span className={`rounded-full border px-2 py-0.5 font-extrabold ${stake.badgeClass}`}>
                                  {stake.label}
                                </span>
                              </div>
                            </div>
                            <div className="mt-1.5 flex items-baseline justify-between gap-2">
                              <span className="text-sm font-extrabold text-white">{tp.playerName}</span>
                              <span className="text-xs font-bold text-slate-300">
                                Güven <strong className="text-emerald-400">{pr.confidence}</strong> •{" "}
                                <strong className="text-emerald-400">%{pr.bestProb.toFixed(1)}</strong>
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                              <span
                                className={`rounded-lg border px-2 py-0.5 text-xs font-bold ${
                                  pr.isExtra
                                    ? "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-200"
                                    : "border-orange-500/30 bg-orange-500/15 text-orange-200"
                                }`}
                              >
                                {fmtPropLabel(pr)}
                              </span>
                              <span className="text-xs font-bold text-white">
                                {pr.bestOdds ? `${pr.bestOdds.toFixed(2)} (${pr.bookmaker})` : `Adil ${pr.fairOdds.toFixed(2)}`}
                              </span>
                            </div>

                            <div className="mt-1.5 text-[10px] font-medium text-slate-300">
                              {stake.note}
                            </div>

                            <div className="mt-1.5 flex flex-wrap gap-x-3 text-[11px] text-slate-400">
                              <span>Proj: <strong className="text-white">{pr.projected}</strong></span>
                              <span>Son 5: <strong className="text-emerald-400">{pr.hits.l5.hit}/{pr.hits.l5.total}</strong></span>
                              {pr.hits.similar.total > 0 && (
                                <span>Benzer: <strong className="text-cyan-300">{pr.hits.similar.hit}/{pr.hits.similar.total}</strong></span>
                              )}
                            </div>

                            <MiniL5Bars values={pr.l5Values} line={pr.line} />

                            {pr.factors[0] && (
                              <p className="mt-2 text-[11px] text-slate-400 line-clamp-2">{pr.factors[0]}</p>
                            )}
                          </button>
                        );
                      })}
                  </div>
                  )}
                </div>
                );
              })()}

              {gameTab === "players" && (
                <div className="space-y-4">
                  <div className="flex flex-wrap gap-1.5">
                    {analysis.players.map((pl) => (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => setSelectedPlayerId(pl.id)}
                        className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                          activePlayer?.id === pl.id
                            ? "border-orange-500 bg-orange-500 text-slate-950"
                            : pl.missing
                            ? "border-rose-500/40 bg-rose-950/20 text-rose-300 line-through"
                            : "border-slate-800 bg-slate-900 text-slate-200 hover:border-slate-700"
                        }`}
                      >
                        <span className="mr-1 opacity-70">{pl.teamAbbr}</span>
                        {pl.name}
                      </button>
                    ))}
                  </div>
                  {activePlayer && <PlayerDetailCard player={activePlayer} />}
                </div>
              )}

              {gameTab === "injuries" && (
                <div className="space-y-3">
                  <p className="text-xs text-slate-400">
                    Oynamayacak oyuncuları tıklayıp <strong>Eksik</strong> işaretleyin; kalan takım arkadaşlarının Sayı, Ribaund ve Asist projeksiyonları Usage paylarına göre anlık yeniden hesaplanır.
                  </p>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {(["away", "home"] as const).map((side) => {
                      const team = side === "home" ? analysis.home : analysis.away;
                      const list = analysis.players.filter((p) => p.side === side);
                      return (
                        <div key={side} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-1.5">
                          <div className="text-xs font-bold text-orange-300 mb-2">{team.name} Rotasyonu</div>
                          {list.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => toggleMissing(p.id)}
                              className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
                                p.missing
                                  ? "border-rose-500/60 bg-rose-500/10 text-rose-300 line-through"
                                  : "border-slate-800 bg-slate-900/60 text-white hover:border-slate-700"
                              }`}
                            >
                              <span>
                                <strong>{p.name}</strong>{" "}
                                <span className="text-[10px] text-slate-400">
                                  ({p.rawPos} • {p.props.pts.seasonAvg}s / {p.props.reb.seasonAvg}r / {p.props.ast.seasonAvg}a)
                                </span>
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                  p.missing ? "bg-rose-500/20 text-rose-300" : "bg-emerald-500/15 text-emerald-300"
                                }`}
                              >
                                {p.missing ? "Eksik" : "Oynuyor"}
                              </span>
                            </button>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {gameTab === "style" && (
                <div className="space-y-4">
                  {/* Mevki Bazlı Savunma (DvP) */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                    <h4 className="mb-2 flex items-center gap-2 text-xs font-bold text-orange-300">
                      <Users className="h-4 w-4" /> Mevki Bazlı Savunma (DvP — 1.00 = Lig Ort., 1.05+ = Zayıf Savunma)
                    </h4>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
                      {[analysis.away, analysis.home].map((t) => (
                        <div key={t.id} className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                          <div className="mb-2 font-bold text-white">{t.name} Rakiplere Ne Veriyor?</div>
                          <table className="w-full text-[11px]">
                            <thead>
                              <tr className="text-slate-500">
                                <th className="text-left">Mevki</th>
                                <th className="text-right">Sayı</th>
                                <th className="text-right">Ribaund</th>
                                <th className="text-right">Asist</th>
                                <th className="text-right">3PT</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(["G", "F", "C"] as const).map((pos) => (
                                <tr key={pos} className="border-t border-slate-800">
                                  <td className="py-1 font-bold text-slate-300">
                                    {pos === "G" ? "Guard (G)" : pos === "F" ? "Forvet (F)" : "Pivot (C)"}
                                  </td>
                                  {(["pts", "reb", "ast", "tpm"] as const).map((k) => {
                                    const v = t.dvp[pos][k];
                                    return (
                                      <td
                                        key={k}
                                        className={`text-right font-bold ${
                                          v >= 1.04 ? "text-emerald-400" : v <= 0.96 ? "text-rose-400" : "text-slate-300"
                                        }`}
                                      >
                                        x{v.toFixed(2)}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* 9 Boyutlu Oyun Tarzı Profili */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2">
                    <div className="mb-2 flex justify-between text-xs font-bold">
                      <span className="text-orange-400">{analysis.away.name}</span>
                      <span className="text-slate-400">Oyun Tarzı Yüzdelik Dilimleri</span>
                      <span className="text-cyan-400">{analysis.home.name}</span>
                    </div>
                    {(Object.keys(NBA_STYLE_LABELS) as NbaStyleKey[]).map((k) => {
                      const a = analysis.away.percentiles[k] ?? 50;
                      const h = analysis.home.percentiles[k] ?? 50;
                      return (
                        <div key={k}>
                          <div className="flex justify-between text-[11px]">
                            <span className="font-bold text-orange-400">{a}</span>
                            <span className="text-slate-300">{NBA_STYLE_LABELS[k]}</span>
                            <span className="font-bold text-cyan-400">{h}</span>
                          </div>
                          <div className="flex h-1.5 gap-1 mt-0.5">
                            <div className="flex flex-1 justify-end rounded-l-full bg-slate-800 overflow-hidden">
                              <div className="bg-orange-500" style={{ width: `${a}%` }} />
                            </div>
                            <div className="flex-1 rounded-r-full bg-slate-800 overflow-hidden">
                              <div className="h-full bg-cyan-500" style={{ width: `${h}%` }} />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Varsayılan Görünüm: Günün En Güçlü NBA Oyuncu Kuponu & Tarayıcı */
            <div className="space-y-4">
              <div className="rounded-2xl border border-orange-500/30 bg-gradient-to-br from-slate-900 via-slate-900 to-orange-950/25 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-base font-extrabold text-white">
                      <Flame className="h-5 w-5 text-orange-400" />
                      Günün En Güçlü {leagueTitle} Oyuncu Tahminleri (Sayı • Ribaund • Asist • 3PT • Kombolar)
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Tempo, hücum/savunma verimliliği, mevki bazlı savunma (DvP), benzer rakipler, Ev/Dep, H2H ve Son 5 maç performansı tarar.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => loadDaily(false, false)}
                      disabled={loadingDaily}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingDaily ? "animate-spin" : ""}`} />
                      Tahmini Tara (0 Kredi)
                    </button>
                    <button
                      type="button"
                      onClick={() => refreshAllLive(true)}
                      disabled={loadingDaily || Boolean(warming)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-orange-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 hover:bg-orange-400 disabled:opacity-70"
                      title="12 saat beklemeden Günün Kuponu ve TÜM maçların canlı 1xBet oranlarını tek seferde yeniler (toplam 1 kredi)"
                    >
                      <DollarSign className="h-3.5 w-3.5" />
                      {warming
                        ? `Maçlar (${warming.done}/${warming.total})...`
                        : "Tümünü Güncelle (1xBet)"}
                    </button>
                  </div>
                </div>

                {(() => {
                  const filteredPool = (daily?.allPicks ?? []).filter(
                    (x) =>
                      (dailyStat === "all" || x.prop.stat === dailyStat) &&
                      (dailyDir === "all" || x.prop.bestSide === dailyDir) &&
                      (dailyLineType === "all" ||
                        (dailyLineType === "extra" ? Boolean(x.prop.isExtra) : !x.prop.isExtra))
                  );
                  const highCount = filteredPool.filter(
                    (x) =>
                      evalBasketStakeTier({
                        league,
                        prop: x.prop,
                        blowoutRisk: x.blowoutRisk,
                        isB2B: x.isB2B,
                      }).tier === "high"
                  ).length;
                  return (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDailyOnlyHigh((v) => !v)}
                    className={`rounded-full border px-3 py-1 text-xs font-extrabold transition ${
                      dailyOnlyHigh
                        ? "border-emerald-400 bg-emerald-500 text-slate-950"
                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                    }`}
                  >
                    ★ Sadece Yüksek Kasa (%3-5) ({highCount})
                  </button>
                  {(
                    [
                      { id: "all", label: "Tümü" },
                      { id: "pts", label: "Sayı" },
                      { id: "reb", label: "Ribaund" },
                      { id: "ast", label: "Asist" },
                      { id: "tpm", label: "Üçlük (3PT)" },
                      { id: "pra", label: "Sayı+Rib+Ast" },
                      { id: "pr", label: "Sayı+Ribaund" },
                      { id: "pa", label: "Sayı+Asist" },
                      { id: "ra", label: "Ribaund+Asist" },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setDailyStat(f.id)}
                      className={`rounded-full px-3 py-1 text-xs font-semibold ${
                        dailyStat === f.id
                          ? "bg-orange-500 text-slate-950"
                          : "border border-slate-800 bg-slate-900 text-slate-300"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                  <div className="inline-flex rounded-full border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
                    {(
                      [
                        { id: "all", label: "Ana+Ek" },
                        { id: "main", label: "Ana Toplam" },
                        { id: "extra", label: "Ek Toplam (…+)" },
                      ] as const
                    ).map((lt) => (
                      <button
                        key={lt.id}
                        type="button"
                        onClick={() => setDailyLineType(lt.id)}
                        className={`rounded-full px-2.5 py-0.5 font-semibold transition ${
                          dailyLineType === lt.id
                            ? "bg-fuchsia-500 text-slate-950"
                            : "text-slate-400 hover:text-white"
                        }`}
                      >
                        {lt.label}
                      </button>
                    ))}
                  </div>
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
                        onClick={() => setDailyDir(d.id)}
                        className={`rounded-full px-2.5 py-0.5 font-semibold transition ${
                          dailyDir === d.id ? "bg-cyan-500 text-slate-950" : "text-slate-400 hover:text-white"
                        }`}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>
                  );
                })()}
                {daily?.withOdds && !daily?.usedFallback && daily?.realOddsGames > 0 && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] text-emerald-300">
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 font-bold">
                      1xBet Canlı • {daily.realOddsGames} maç
                    </span>
                    <span className="text-slate-400">
                      {dailySavedAt ? `Güncellendi: ${fmtUpdatedTime(dailySavedAt)} • ` : ""}
                      12 saat önbellekte (ekstra kredi harcamaz)
                    </span>
                  </div>
                )}
                {daily?.oddsError && (
                  <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                    <span>{daily.oddsError}</span>
                  </div>
                )}
              </div>

              {loadingDaily ? (
                <div className="flex h-48 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/50 text-sm text-slate-400">
                  <Loader2 className="mr-2 h-5 w-5 animate-spin text-orange-400" />
                  {leagueTitle} maçları taranıyor...
                </div>
              ) : !daily || daily.allPicks.length === 0 ? (
                <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-8 text-center text-sm text-slate-400">
                  Yaklaşan {leagueTitle} maçları yüklendiğinde günün en güçlü oyuncu kuponu burada görünecek. Soldan herhangi bir maça da tıklayabilirsin.
                </div>
              ) : (() => {
                const filteredPool = daily.allPicks.filter(
                  (x) =>
                    (dailyStat === "all" || x.prop.stat === dailyStat) &&
                    (dailyDir === "all" || x.prop.bestSide === dailyDir) &&
                    (dailyLineType === "all" ||
                      (dailyLineType === "extra" ? Boolean(x.prop.isExtra) : !x.prop.isExtra))
                );

                // Filtrelenen havuzdan 4'lü kuponu anlık oluştur (her maçtan #1 sağlıklı tercih)
                const couponLegs: NbaDailyPick[] = [];
                const seenGames = new Set<number>();
                const seenPlayers = new Set<number>();
                for (const p of filteredPool) {
                  if (seenGames.has(p.gameId) || seenPlayers.has(p.playerId)) continue;
                  seenGames.add(p.gameId);
                  seenPlayers.add(p.playerId);
                  couponLegs.push(p);
                  if (couponLegs.length >= 4) break;
                }
                if (couponLegs.length < 4) {
                  for (const p of filteredPool) {
                    if (seenPlayers.has(p.playerId)) continue;
                    seenPlayers.add(p.playerId);
                    couponLegs.push(p);
                    if (couponLegs.length >= 4) break;
                  }
                }
                const couponTotalOdds =
                  Math.round(
                    couponLegs.reduce((acc, x) => acc * (x.prop.bestOdds ?? x.prop.fairOdds), 1) * 100
                  ) / 100;
                const couponGameIds = new Set(couponLegs.map((x) => x.gameId));

                // Her maçın en güvenilir #1 sağlıklı tercihi (aktif filtrelere göre, güven ↓)
                const bestPerGame: NbaDailyPick[] = [];
                const seenBestGames = new Set<number>();
                // Aynı maç 2'li oyuncu kombosu (her maçtan 2 FARKLI oyuncunun en güvenilir bahsi)
                const legsByGame = new Map<number, NbaDailyPick[]>();
                for (const p of filteredPool) {
                  if (!seenBestGames.has(p.gameId)) {
                    seenBestGames.add(p.gameId);
                    bestPerGame.push(p);
                  }
                  const arr = legsByGame.get(p.gameId) ?? [];
                  if (arr.length < 2 && !arr.some((x) => x.playerId === p.playerId)) {
                    arr.push(p);
                    legsByGame.set(p.gameId, arr);
                  }
                }
                const combosPerGame = [...legsByGame.values()]
                  .filter((arr) => arr.length === 2)
                  .map(([a, b]) => {
                    const oA = a.prop.bestOdds ?? a.prop.fairOdds;
                    const oB = b.prop.bestOdds ?? b.prop.fairOdds;
                    const comboOdds = Math.round(oA * oB * 100) / 100;
                    const avgConf = Math.round((a.prop.confidence + b.prop.confidence) / 2);
                    const minConf = Math.min(a.prop.confidence, b.prop.confidence);
                    const combinedProb =
                      Math.round((a.prop.bestProb / 100) * (b.prop.bestProb / 100) * 1000) / 10;
                    const oppositeTeams = a.teamAbbr !== b.teamAbbr;
                    return { a, b, comboOdds, avgConf, minConf, combinedProb, oppositeTeams };
                  })
                  .sort((x, y) => y.avgConf - x.avgConf || y.minConf - x.minConf);

                const displayItems = dailyOnlyHigh
                  ? filteredPool.filter(
                      (x) =>
                        evalBasketStakeTier({
                          league,
                          prop: x.prop,
                          blowoutRisk: x.blowoutRisk,
                          isB2B: x.isB2B,
                        }).tier === "high"
                    )
                  : couponLegs;

                return (
                <>
                  <div className={`rounded-2xl border bg-slate-900/80 p-5 ${dailyOnlyHigh ? "border-emerald-500/45" : "border-orange-500/40"}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                      <div className="flex items-center gap-2">
                        <Sparkles className={`h-4 w-4 ${dailyOnlyHigh ? "text-emerald-400" : "text-orange-400"}`} />
                        <h3 className="text-sm font-extrabold text-white">
                          {dailyOnlyHigh
                            ? `Yüksek Kasa Tekli / 2'li ${leagueTitle} Tercihleri (%3-5 Kasa)`
                            : `Önerilen 4'lü ${leagueTitle} Oyuncu Kuponu`}
                        </h3>
                        <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                          {daily.scannedGames} maç tarandı
                        </span>
                      </div>
                      {!dailyOnlyHigh && couponLegs.length > 0 && (
                        <div className="rounded-xl border border-orange-500/40 bg-orange-500/15 px-3 py-1 text-center">
                          <div className="text-[9px] text-orange-300">Toplam Oran</div>
                          <div className="text-base font-black text-orange-400">
                            {couponTotalOdds.toFixed(2)}
                          </div>
                        </div>
                      )}
                    </div>

                    {displayItems.length === 0 ? (
                      <div className="py-8 text-center text-xs text-slate-400">
                        Şu an tüm 4 yüksek kasa kuralını (Güven {isEuro ? "72+" : "75+"}, Son 5 ≥ 4/5, Benzer ≥ %65, Fark/B2B risksiz) aynı anda geçen tercih bulunmuyor. Standart tercihler için filtreyi kapatabilirsin.
                      </div>
                    ) : (
                    <div className="mt-3 space-y-2.5">
                      {displayItems.map((item, i) => {
                        const pr = item.prop;
                        const stake = evalBasketStakeTier({
                          league,
                          prop: pr,
                          blowoutRisk: item.blowoutRisk,
                          isB2B: item.isB2B,
                        });
                        return (
                          <div
                            key={`${item.gameId}-${item.playerId}-${pr.stat}-${pr.line}-${pr.bestSide}-${pr.isExtra ? "ex" : "m"}`}
                            className={`flex flex-col gap-2 rounded-xl border bg-slate-950/75 p-3.5 sm:flex-row sm:items-center sm:justify-between ${stake.borderClass}`}
                          >
                            <div className="flex-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                                <span>
                                  <strong className="text-orange-400">#{i + 1}</strong> • {item.matchLabel} •{" "}
                                  {item.teamAbbr} ({item.pos})
                                </span>
                                {pr.isExtra && (
                                  <span className="rounded-full border border-fuchsia-500/40 bg-fuchsia-500/15 px-2 py-0.5 font-extrabold text-fuchsia-300">
                                    Ek Toplam
                                  </span>
                                )}
                                <span className={`rounded-full border px-2 py-0.5 font-extrabold ${stake.badgeClass}`}>
                                  {stake.label}
                                </span>
                              </div>
                              <div className="mt-0.5 text-sm font-extrabold text-white">
                                {item.playerName}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-2">
                                <span
                                  className={`rounded-lg border px-2.5 py-0.5 text-xs font-extrabold ${
                                    pr.isExtra
                                      ? "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-200"
                                      : "border-orange-500/30 bg-orange-500/15 text-orange-200"
                                  }`}
                                >
                                  {fmtPropLabel(pr)}
                                </span>
                                <span className="text-xs text-slate-300">
                                  Proj: <strong className="text-white">{pr.projected}</strong>
                                </span>
                                <span className="text-[11px] text-emerald-400 font-semibold">
                                  Son 5: {pr.hits.l5.hit}/{pr.hits.l5.total}
                                </span>
                                {pr.hits.similar.total > 0 && (
                                  <span className="text-[11px] text-cyan-300">
                                    Benzer: {pr.hits.similar.hit}/{pr.hits.similar.total}
                                  </span>
                                )}
                                {pr.valueEdge !== undefined && pr.valueEdge > 0 && (
                                  <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                                    <TrendingUp className="h-3 w-3" /> +{pr.valueEdge}% Değer
                                  </span>
                                )}
                              </div>
                              <div className="mt-1 text-[10px] text-slate-400">{stake.note}</div>
                            </div>
                            <div className="flex items-center justify-between gap-3 sm:justify-end">
                              <div className="text-right">
                                <div className="text-[10px] text-slate-400">
                                  {pr.bestOdds ? pr.bookmaker : "Adil Oran"}
                                </div>
                                <div className="text-lg font-black text-orange-400">
                                  {(pr.bestOdds ?? pr.fairOdds).toFixed(2)}
                                </div>
                                <div className="text-[10px] text-slate-400">Güven: {pr.confidence}</div>
                              </div>
                              <button
                                type="button"
                                onClick={() => openGame(item.gameId, false)}
                                className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:border-orange-500/60"
                              >
                                İncele <ArrowRight className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    )}
                  </div>

                  {/* Her Maçın En Güvenilir #1 Tercihi & Aynı Maç 2'li Oyuncu Kombosu */}
                  {!dailyOnlyHigh && bestPerGame.length > 0 && (
                    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <BarChart3 className="h-4 w-4 text-cyan-400" />
                          <h3 className="text-sm font-extrabold text-white">
                            {bestListMode === "combo"
                              ? `Her Maçın En Güvenilir 2'li ${leagueTitle} Kombosu`
                              : `Her Maçın En Güvenilir #1 ${leagueTitle} Bahsi`}
                          </h3>
                          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                            {bestListMode === "combo" ? `${combosPerGame.length} kombo` : `${bestPerGame.length} maç`}
                          </span>
                        </div>
                        <div className="inline-flex rounded-full border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setBestListMode("single")}
                            className={`rounded-full px-3 py-1 font-bold transition ${
                              bestListMode === "single"
                                ? "bg-cyan-500 text-slate-950"
                                : "text-slate-400 hover:text-white"
                            }`}
                          >
                            Tekli (#1)
                          </button>
                          <button
                            type="button"
                            onClick={() => setBestListMode("combo")}
                            className={`rounded-full px-3 py-1 font-bold transition ${
                              bestListMode === "combo"
                                ? "bg-violet-500 text-white"
                                : "text-slate-400 hover:text-white"
                            }`}
                          >
                            2&apos;li Kombo (Aynı Maç)
                          </button>
                        </div>
                      </div>
                      {bestListMode === "combo" ? (
                        combosPerGame.length === 0 ? (
                          <div className="py-6 text-center text-xs text-slate-400">
                            Seçili filtrede aynı maçtan 2 farklı oyuncu bulunan kombo yok. Filtreleri genişletebilirsin.
                          </div>
                        ) : (
                          <div className="space-y-2.5">
                            {combosPerGame.map(({ a, b, comboOdds, avgConf, combinedProb, oppositeTeams }, idx) => (
                              <div
                                key={`combo-${a.gameId}-${a.playerId}-${b.playerId}`}
                                className="flex flex-col gap-3 rounded-xl border border-violet-500/30 bg-slate-950/75 p-3.5 transition hover:border-violet-400/60 sm:flex-row sm:items-center sm:justify-between"
                              >
                                <div className="min-w-0 flex-1 space-y-2">
                                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                                    <span className="font-extrabold text-violet-300">#{idx + 1}</span>
                                    <span className="font-bold text-slate-200">{a.matchLabel}</span>
                                    <span>
                                      •{" "}
                                      {new Date(a.date).toLocaleString("tr-TR", {
                                        day: "2-digit",
                                        month: "short",
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      })}
                                    </span>
                                    <span
                                      className={`rounded-full border px-1.5 py-0.5 text-[9px] font-bold ${
                                        oppositeTeams
                                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                          : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                                      }`}
                                    >
                                      {oppositeTeams ? "Karşılıklı Takım" : "Aynı Takım"}
                                    </span>
                                    <span className="text-slate-400">
                                      Birleşik Olasılık: <strong className="text-slate-200">%{combinedProb}</strong>
                                    </span>
                                  </div>
                                  {[a, b].map((leg, li) => {
                                    const pr = leg.prop;
                                    return (
                                      <div
                                        key={`leg-${li}-${leg.playerId}-${pr.stat}`}
                                        className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800/80 bg-slate-900/60 px-2.5 py-1.5 text-xs"
                                      >
                                        <span className="text-[10px] font-black text-violet-400">
                                          {li === 0 ? "1." : "2."}
                                        </span>
                                        <span className="font-extrabold text-white">
                                          {leg.playerName}{" "}
                                          <span className="font-normal text-slate-400">({leg.teamAbbr})</span>
                                        </span>
                                        <span
                                          className={`rounded border px-2 py-0.5 text-[11px] font-extrabold ${
                                            pr.isExtra
                                              ? "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-200"
                                              : "border-orange-500/30 bg-orange-500/15 text-orange-200"
                                          }`}
                                        >
                                          {fmtPropLabel(pr)}
                                        </span>
                                        {pr.isExtra && (
                                          <span className="rounded-full bg-fuchsia-500/15 px-1.5 py-0.5 text-[9px] font-bold text-fuchsia-300">
                                            Ek
                                          </span>
                                        )}
                                        <span className="text-[10px] text-emerald-400">
                                          S5: {pr.hits.l5.hit}/{pr.hits.l5.total}
                                        </span>
                                        <span className="ml-auto text-[11px] font-bold text-orange-300">
                                          @{(pr.bestOdds ?? pr.fairOdds).toFixed(2)}{" "}
                                          <span className="text-[10px] font-normal text-cyan-300">
                                            (G:{pr.confidence})
                                          </span>
                                        </span>
                                      </div>
                                    );
                                  })}
                                </div>
                                <div className="flex items-center justify-between gap-3 sm:flex-col sm:items-end sm:justify-center">
                                  <div className="flex items-center gap-2.5">
                                    <div className="rounded-lg border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-center">
                                      <div className="text-[8px] uppercase text-violet-200">Ort. Güven</div>
                                      <div className="text-sm font-black text-white">{avgConf}</div>
                                    </div>
                                    <div className="text-right">
                                      <div className="text-[9px] text-slate-400">Kombo Oran</div>
                                      <div className="text-lg font-black text-orange-400">
                                        ~{comboOdds.toFixed(2)}
                                      </div>
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => openGame(a.gameId, false)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:border-violet-400/60"
                                  >
                                    Maça Git <ArrowRight className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            ))}
                            <p className="text-[10px] text-slate-500">
                              * Aynı maç kombo (Bet Builder / Çoklu Oyuncu) oranları iki bacağın çarpımı olarak yaklaşık gösterilir; büro korelasyona göre küçük fark uygulayabilir.
                            </p>
                          </div>
                        )
                      ) : (
                      <div className="space-y-2">
                        {bestPerGame.map((item, idx) => {
                          const pr = item.prop;
                          const inCoupon = couponGameIds.has(item.gameId);
                          const stake = evalBasketStakeTier({
                            league,
                            prop: pr,
                            blowoutRisk: item.blowoutRisk,
                            isB2B: item.isB2B,
                          });
                          return (
                            <div
                              key={`best-${item.gameId}-${item.playerId}-${pr.stat}-${pr.line}-${pr.bestSide}`}
                              className="flex flex-col gap-2 rounded-xl border border-slate-800/90 bg-slate-950/70 p-3 transition hover:border-cyan-500/40 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                                  <span className="font-extrabold text-cyan-300">#{idx + 1}</span>
                                  <span className="font-bold text-slate-200">{item.matchLabel}</span>
                                  <span>
                                    •{" "}
                                    {new Date(item.date).toLocaleString("tr-TR", {
                                      day: "2-digit",
                                      month: "short",
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    })}
                                  </span>
                                  {inCoupon && (
                                    <span className="rounded-full border border-orange-500/40 bg-orange-500/15 px-1.5 py-0.5 text-[9px] font-extrabold text-orange-300">
                                      Kuponda
                                    </span>
                                  )}
                                  {pr.isExtra && (
                                    <span className="rounded-full border border-fuchsia-500/40 bg-fuchsia-500/15 px-1.5 py-0.5 text-[9px] font-extrabold text-fuchsia-300">
                                      Ek Toplam
                                    </span>
                                  )}
                                  <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-extrabold ${stake.badgeClass}`}>
                                    {stake.shortLabel}
                                  </span>
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-extrabold text-white">
                                    {item.playerName}{" "}
                                    <span className="font-normal text-slate-400">({item.teamAbbr})</span>
                                  </span>
                                  <span
                                    className={`rounded-md border px-2 py-0.5 text-[11px] font-extrabold ${
                                      pr.isExtra
                                        ? "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-200"
                                        : "border-orange-500/30 bg-orange-500/15 text-orange-200"
                                    }`}
                                  >
                                    {fmtPropLabel(pr)}
                                  </span>
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-2.5 text-[10px] text-slate-400">
                                  <span>
                                    Proj: <strong className="text-slate-200">{pr.projected}</strong>
                                  </span>
                                  <span className="font-semibold text-emerald-400">
                                    Son 5: {pr.hits.l5.hit}/{pr.hits.l5.total}
                                  </span>
                                  {pr.hits.similar.total > 0 && (
                                    <span className="text-cyan-300">
                                      Benzer: {pr.hits.similar.hit}/{pr.hits.similar.total}
                                    </span>
                                  )}
                                  {pr.valueEdge !== undefined && pr.valueEdge > 0 && (
                                    <span className="font-bold text-emerald-300">+{pr.valueEdge}% Değer</span>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center justify-between gap-3 sm:justify-end">
                                <div className="flex items-center gap-3">
                                  <div className="text-right">
                                    <div className="text-[9px] text-slate-400">
                                      {pr.bestOdds ? pr.bookmaker : "Adil"}
                                    </div>
                                    <div className="text-sm font-black text-orange-400">
                                      {(pr.bestOdds ?? pr.fairOdds).toFixed(2)}
                                    </div>
                                  </div>
                                  <div className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-center">
                                    <div className="text-[8px] uppercase text-cyan-300">Güven</div>
                                    <div className="text-sm font-black text-cyan-200">{pr.confidence}</div>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openGame(item.gameId, false)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:border-cyan-500/60"
                                >
                                  İncele <ArrowRight className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      )}
                    </div>
                  )}
                </>
                );
              })()}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
