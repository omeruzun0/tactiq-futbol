import { NextRequest, NextResponse } from "next/server";
import { analyzeMatch } from "@/lib/football/analyze";
import { FINISHED, StoredFixture, loadStore } from "@/lib/football/store";
import { analyzeNbaGame } from "@/lib/nba/analyze";
import { loadNbaStore } from "@/lib/nba/store";
import { BasketLeague, NbaPlayerBox, NbaStatKey } from "@/lib/nba/types";

export const dynamic = "force-dynamic";

export interface BacktestRow {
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

export interface MarketSummary {
  market: string;
  won: number;
  total: number;
  rate: number;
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

function runBasketBacktest(league: BasketLeague, days: number, minConf: number) {
  const store = loadNbaStore(league);
  const cutoff = Date.now() - days * 86400000;
  const finished = Object.values(store.games)
    .filter((g) => g.status === "FINAL" && g.players && g.ts >= cutoff)
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 45);

  const rows: BacktestRow[] = [];
  const byMarket = new Map<string, { won: number; total: number }>();

  for (const gm of finished) {
    try {
      // analyzeNbaGame zaten beforeTs = gm.ts ile o maçtan ÖNCEKİ verileri kullanır (sıfır veri sızıntısı)
      const analysis = analyzeNbaGame(gm.id, { league });
      const actualPlayers = new Map<number, NbaPlayerBox>();
      for (const p of [...(gm.players?.home ?? []), ...(gm.players?.away ?? [])]) {
        actualPlayers.set(p.id, p);
      }

      // Her maçtan en yüksek güvenli 5 tercihi test et
      const candidates = analysis.topPicks.filter((tp) => tp.prop.confidence >= minConf).slice(0, 6);
      for (const tp of candidates) {
        const box = actualPlayers.get(tp.playerId);
        if (!box || box.min < 5) continue; // maçta oynamadıysa / sakatlandıysa iptal (void)
        const val = boxStat(box, tp.prop.stat);
        const won = tp.prop.bestSide === "over" ? val > tp.prop.line : val < tp.prop.line;
        const mkt = tp.prop.statLabel;
        const cur = byMarket.get(mkt) ?? { won: 0, total: 0 };
        cur.total++;
        if (won) cur.won++;
        byMarket.set(mkt, cur);

        rows.push({
          id: `${gm.id}-${tp.playerId}-${tp.prop.stat}`,
          date: gm.date,
          match: `${gm.home.abbr} - ${gm.away.abbr}`,
          market: mkt,
          selection: `${tp.playerName} • ${tp.prop.line.toFixed(1).replace(".", ",")} ${tp.prop.bestSide === "over" ? "Üst" : "Alt"}`,
          confidence: tp.prop.confidence,
          probability: tp.prop.bestProb,
          actual: `${val} (${Math.round(box.min)} dk)`,
          won,
        });
      }
    } catch {
      // yoksay
    }
  }

  return summarize(rows, byMarket, finished.length);
}

function evalFootballPickActual(fx: StoredFixture, key: string): { actual: string; won: boolean } | null {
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

function runFootballBacktest(days: number, minConf: number) {
  const store = loadStore();
  const cutoff = Date.now() - days * 86400000;
  const finished = Object.values(store.fixtures)
    .filter((f) => FINISHED.has(f.status) && f.goals.home !== null && f.stats && f.ts >= cutoff)
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 45);

  const rows: BacktestRow[] = [];
  const byMarket = new Map<string, { won: number; total: number }>();

  for (const fx of finished) {
    try {
      const analysis = analyzeMatch(fx.home.id, fx.away.id, { fixtureId: fx.id, leagueId: fx.leagueId });
      const picks = analysis.topPicks.filter((p) => p.confidence >= minConf).slice(0, 3);
      for (const p of picks) {
        const res = evalFootballPickActual(fx, p.key);
        if (!res) continue;
        const cur = byMarket.get(p.group) ?? { won: 0, total: 0 };
        cur.total++;
        if (res.won) cur.won++;
        byMarket.set(p.group, cur);

        rows.push({
          id: `${fx.id}-${p.key}`,
          date: fx.date,
          match: `${fx.home.name} - ${fx.away.name}`,
          market: p.group,
          selection: p.label,
          confidence: p.confidence,
          probability: p.probability,
          actual: res.actual,
          won: res.won,
        });
      }
    } catch {
      // yoksay
    }
  }

  return summarize(rows, byMarket, finished.length);
}

function summarize(
  rows: BacktestRow[],
  byMarket: Map<string, { won: number; total: number }>,
  gamesChecked: number
) {
  const won = rows.filter((r) => r.won).length;
  const total = rows.length;
  const markets: MarketSummary[] = [...byMarket.entries()]
    .map(([market, v]) => ({
      market,
      won: v.won,
      total: v.total,
      rate: v.total ? Math.round((v.won / v.total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.rate - a.rate || b.total - a.total);

  return {
    gamesChecked,
    won,
    total,
    rate: total ? Math.round((won / total) * 1000) / 10 : 0,
    markets,
    rows: rows.slice(0, 60),
  };
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const sport = sp.get("sport") || "nba";
  const days = Math.min(30, Math.max(3, Number(sp.get("days") || 7)));
  const minConf = Math.min(90, Math.max(55, Number(sp.get("minConf") || 72)));

  if (sport === "football") {
    return NextResponse.json({ sport, days, minConf, ...runFootballBacktest(days, minConf) });
  }
  const league: BasketLeague = sport === "euroleague" ? "euroleague" : "nba";
  return NextResponse.json({ sport: league, days, minConf, ...runBasketBacktest(league, days, minConf) });
}
