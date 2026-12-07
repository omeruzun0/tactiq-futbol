// Saf olasılık fonksiyonları ve bahis değerlendirme (sunucu + istemci)
import { CountFamily, EvaluatedPick, MatchOdds, OutcomeSelection, Sample } from "./types";

export function poissonPmf(lambda: number, maxK: number): number[] {
  const out: number[] = [];
  let p = Math.exp(-lambda);
  for (let k = 0; k <= maxK; k++) {
    out.push(p);
    p = (p * lambda) / (k + 1);
  }
  return normalize(out);
}

/** Negatif binom (aşırı yayılım) — r büyüdükçe Poisson'a yaklaşır */
export function negBinPmf(mean: number, r: number, maxK: number): number[] {
  if (r >= 500 || mean <= 0) return poissonPmf(Math.max(mean, 0.01), maxK);
  const q = mean / (r + mean);
  const out: number[] = [];
  let p = Math.pow(r / (r + mean), r);
  for (let k = 0; k <= maxK; k++) {
    out.push(p);
    p = (p * (k + r) * q) / (k + 1);
  }
  return normalize(out);
}

export function convolve(a: number[], b: number[]): number[] {
  const out = new Array(a.length + b.length - 1).fill(0);
  for (let i = 0; i < a.length; i++) {
    if (a[i] < 1e-12) continue;
    for (let j = 0; j < b.length; j++) out[i + j] += a[i] * b[j];
  }
  return normalize(out);
}

function normalize(arr: number[]): number[] {
  const s = arr.reduce((x, y) => x + y, 0) || 1;
  return arr.map((v) => v / s);
}

export function probOver(pmf: number[], line: number): number {
  let p = 0;
  for (let k = 0; k < pmf.length; k++) if (k > line) p += pmf[k];
  return Math.min(1, Math.max(0, p));
}

/** Dixon-Coles düzeltmeli skor matrisi */
export function scoreMatrix(lh: number, la: number, maxGoals = 10, rho = -0.06): number[][] {
  const ph = poissonPmf(lh, maxGoals);
  const pa = poissonPmf(la, maxGoals);
  const m: number[][] = [];
  let total = 0;
  for (let h = 0; h <= maxGoals; h++) {
    m[h] = [];
    for (let a = 0; a <= maxGoals; a++) {
      let tau = 1;
      if (h === 0 && a === 0) tau = 1 - lh * la * rho;
      else if (h === 0 && a === 1) tau = 1 + lh * rho;
      else if (h === 1 && a === 0) tau = 1 + la * rho;
      else if (h === 1 && a === 1) tau = 1 - rho;
      const v = ph[h] * pa[a] * Math.max(tau, 0.01);
      m[h][a] = v;
      total += v;
    }
  }
  for (let h = 0; h <= maxGoals; h++) for (let a = 0; a <= maxGoals; a++) m[h][a] /= total;
  return m;
}

function computeConfidence(p: number, hit: number | null, nEff: number): number {
  const sampleConf = Math.min(1, nEff / 8);
  const hitShrunk = hit === null ? p : (nEff * hit + 2 * p) / (nEff + 2);
  const agreement = hit === null ? 0.5 : 1 - Math.min(1, Math.abs(p - hit) * 2);
  return Math.round(100 * (0.6 * p + 0.25 * hitShrunk + 0.08 * sampleConf + 0.07 * agreement));
}

function weightedHit(items: Array<{ hit: boolean; w: number; top: boolean }>) {
  let sw = 0;
  let sw2 = 0;
  let sh = 0;
  let hc = 0;
  let ht = 0;
  for (const it of items) {
    sw += it.w;
    sw2 += it.w * it.w;
    if (it.hit) sh += it.w;
    if (it.top) {
      ht++;
      if (it.hit) hc++;
    }
  }
  return {
    hit: sw > 0 ? sh / sw : null,
    nEff: sw2 > 0 ? (sw * sw) / sw2 : 0,
    hitCount: hc,
    hitTotal: ht,
  };
}

export function fmtLine(line: number): string {
  return line.toFixed(1).replace(".", ",");
}

function attachOdds(pick: EvaluatedPick, bookOdds?: number, provider?: string): EvaluatedPick {
  if (!bookOdds || bookOdds <= 1.01) return pick;
  const impliedPct = (1 / bookOdds) * 100;
  return {
    ...pick,
    bookOdds,
    bookProvider: provider,
    valueEdge: Math.round((pick.probability - impliedPct) * 10) / 10,
  };
}

export function evaluateCountLine(
  fam: CountFamily,
  line: number,
  dir: "over" | "under",
  odds?: MatchOdds | null
): EvaluatedPick {
  const pOver = probOver(fam.pmf, line);
  const p = dir === "over" ? pOver : 1 - pOver;
  const items = fam.samples.map((s: Sample) => ({
    hit: dir === "over" ? s.v > line : s.v < line,
    w: s.w,
    top: s.top,
  }));
  const wh = weightedHit(items);
  const base: EvaluatedPick = {
    key: `${fam.key}:${line}:${dir}`,
    group: fam.group,
    market: fam.label,
    label: `${fam.label} ${fmtLine(line)} ${dir === "over" ? "Üst" : "Alt"}`,
    probability: Math.round(p * 1000) / 10,
    hitRate: wh.hit === null ? null : Math.round(wh.hit * 1000) / 10,
    hitCount: wh.hitCount,
    hitTotal: wh.hitTotal,
    confidence: computeConfidence(p, wh.hit, wh.nEff),
    fairOdds: p > 0 ? Math.round((1 / p) * 100) / 100 : 99,
  };

  if (odds && fam.key === "goals:total" && odds.totalLine === line) {
    const bo = dir === "over" ? odds.overOdds : odds.underOdds;
    return attachOdds(base, bo, odds.provider);
  }
  return base;
}

export function evaluateOutcome(sel: OutcomeSelection, odds?: MatchOdds | null): EvaluatedPick {
  const wh = weightedHit(sel.samples);
  const p = sel.probability;
  const base: EvaluatedPick = {
    key: sel.key,
    group: sel.group,
    market: sel.market,
    label: sel.label,
    probability: Math.round(p * 1000) / 10,
    hitRate: wh.hit === null ? null : Math.round(wh.hit * 1000) / 10,
    hitCount: wh.hitCount,
    hitTotal: wh.hitTotal,
    confidence: computeConfidence(p, wh.hit, wh.nEff),
    fairOdds: p > 0 ? Math.round((1 / p) * 100) / 100 : 99,
  };

  if (odds) {
    let bo: number | undefined;
    if (sel.key === "ms:1") bo = odds.homeWin;
    else if (sel.key === "ms:x") bo = odds.draw;
    else if (sel.key === "ms:2") bo = odds.awayWin;
    else if (sel.key === "cs:1x") bo = odds.doubleChance1X;
    else if (sel.key === "cs:x2") bo = odds.doubleChanceX2;
    return attachOdds(base, bo, odds.provider);
  }
  return base;
}

/**
 * Bahis sitelerinde (iddaa vb.) gerçekten açılan oynanabilir ana barem kontrolü.
 * 0.5 Üst Toplam Gol veya ortalamadan çok uzak (1.05 oranlı) çizgileri eler.
 */
function isPlayableLine(fam: CountFamily, line: number, odds?: MatchOdds | null): boolean {
  // Maç sonu toplam golde 0.5 (1.03 oran) ve 5.5 gibi uç çizgileri önerme
  if (fam.key === "goals:total") {
    if (odds?.totalLine && line === odds.totalLine) return true;
    return line >= 1.5 && line <= 3.5;
  }
  // Takım golü: sadece 0.5 ve 1.5
  if (fam.key === "goals:home" || fam.key === "goals:away") {
    return line === 0.5 || line === 1.5;
  }
  // İY gol: sadece 0.5 ve 1.5
  if (fam.key.startsWith("htGoals:")) {
    return line === 0.5 || line === 1.5;
  }
  // Diğer sayısal pazarlarda (faul, korner, kart, şut, ofsayt): sadece ana barem civarı (±1.5)
  return Math.abs(line - fam.mean) <= 1.55;
}

export interface RankOptions {
  limit?: number;
  /** Minimum oynanabilir oran (varsayılan 1.30 — ~%77 olasılık tavanı, 1.05'lik anlamsız çizgileri eler) */
  minOdds?: number;
  /** Maksimum oran (varsayılan 2.60 — çok riskli sürprizleri eler) */
  maxOdds?: number;
  odds?: MatchOdds | null;
  mode?: "all" | "real_odds" | "stats";
}

/**
 * Her pazar ailesinden gerçekten oynanabilir (sitede karşılığı olan barem ve oran bandındaki)
 * en güvenilir seçimi bulur ve güven puanına göre sıralar.
 */
export function rankTopPicks(
  families: CountFamily[],
  outcomes: OutcomeSelection[],
  opts: RankOptions = {}
): EvaluatedPick[] {
  const limit = opts.limit ?? 12;
  const minOdds = opts.minOdds ?? 1.30;
  const maxOdds = opts.maxOdds ?? 2.60;
  const mode = opts.mode ?? "all";
  const odds = opts.odds;

  const best = new Map<string, EvaluatedPick>();

  const consider = (familyKey: string, pick: EvaluatedPick, isStatMarket: boolean) => {
    if (mode === "real_odds" && !pick.bookOdds) return;
    if (mode === "stats" && !isStatMarket) return;

    const effectiveOdds = pick.bookOdds ?? pick.fairOdds;
    if (effectiveOdds < minOdds || effectiveOdds > maxOdds) return;

    // Model olasılığı çok düşük olmasın (en az %42)
    if (pick.probability < 42) return;

    const cur = best.get(familyKey);
    // Gerçek oranı olup pozitif değer (valueEdge > 0) veren tercihlere küçük bonus
    const score = (x: EvaluatedPick) =>
      x.confidence + (x.bookOdds ? 2 : 0) + (x.valueEdge && x.valueEdge > 0 ? Math.min(4, x.valueEdge * 0.4) : 0);

    if (!cur || score(pick) > score(cur)) best.set(familyKey, pick);
  };

  for (const fam of families) {
    const isStat = fam.group !== "Goller" && fam.group !== "Maç Sonucu";
    for (const line of fam.lines) {
      if (!isPlayableLine(fam, line, odds)) continue;
      consider(fam.key, evaluateCountLine(fam, line, "over", odds), isStat);
      consider(fam.key, evaluateCountLine(fam, line, "under", odds), isStat);
    }
  }
  for (const sel of outcomes) {
    consider(sel.market, evaluateOutcome(sel, odds), false);
  }

  return [...best.values()]
    .sort((a, b) => {
      const sa = a.confidence + (a.valueEdge && a.valueEdge > 0 ? Math.min(4, a.valueEdge * 0.4) : 0);
      const sb = b.confidence + (b.valueEdge && b.valueEdge > 0 ? Math.min(4, b.valueEdge * 0.4) : 0);
      return sb - sa;
    })
    .slice(0, limit);
}
