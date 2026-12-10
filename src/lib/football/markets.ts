// Saf olasılık fonksiyonları ve bahis değerlendirme (sunucu + istemci)
import { BookmakerProfile, CountFamily, EvaluatedPick, MatchOdds, OutcomeSelection, Sample, TacticalReaction } from "./types";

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

  if (odds) {
    const exactLine = odds.lines?.[`${fam.key}:${line}`];
    if (exactLine) {
      const bo = dir === "over" ? exactLine.over : exactLine.under;
      if (bo) return attachOdds(base, bo, odds.provider);
    }
    if (fam.key === "goals:total" && odds.totalLine === line) {
      const bo = dir === "over" ? odds.overOdds : odds.underOdds;
      return attachOdds(base, bo, odds.provider);
    }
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
    else if (sel.key === "kg:var") bo = odds.bttsYes;
    else if (sel.key === "kg:yok") bo = odds.bttsNo;
    return attachOdds(base, bo, odds.provider);
  }
  return base;
}

/**
 * Bahis sitesine göre (İddaa vs Uluslararası) gerçekten açılan oynanabilir barem kontrolü.
 */
function isPlayableLine(
  fam: CountFamily,
  line: number,
  odds?: MatchOdds | null,
  bookie: BookmakerProfile = "international"
): boolean {
  // İlk yarı istatistik çizgileri (İY 1.5 korner vb.) çoğu sitede açılmadığı için otomatik öneriye girmez
  if (fam.period === "ht" && !fam.key.startsWith("htGoals:")) return false;

  if (fam.key === "goals:total") {
    if (odds?.totalLine && line === odds.totalLine) return true;
    return line >= 1.5 && line <= 3.5;
  }
  if (fam.key === "goals:home" || fam.key === "goals:away") {
    return bookie === "international" ? line >= 0.5 && line <= 2.5 : line === 0.5 || line === 1.5;
  }
  if (fam.key.startsWith("htGoals:")) {
    return line === 0.5 || line === 1.5;
  }

  // 1xBet / Melbet gerçek oynanabilir barem aralıkları
  if (fam.key === "corners:home" || fam.key === "corners:away") {
    if (line < 2.5 || line > 7.5) return false;
  }
  if (fam.key === "corners:total") {
    if (line < 7.5 || line > 12.5) return false;
  }
  if (fam.key === "yellow:total") {
    if (line < 2.5 || line > 6.5) return false;
  }
  if (fam.key === "yellow:home" || fam.key === "yellow:away") {
    if (line < 1.5 || line > 3.5) return false;
  }
  if (fam.key === "fouls:total") {
    if (line < 18.5 || line > 30.5) return false;
  }
  if (fam.key === "fouls:home" || fam.key === "fouls:away") {
    if (line < 8.5 || line > 16.5) return false;
  }
  if (fam.key === "shots:total") {
    if (line < 18.5 || line > 30.5) return false;
  }
  if (fam.key === "shots:home" || fam.key === "shots:away") {
    if (line < 7.5 || line > 17.5) return false;
  }
  if (fam.key === "sot:total") {
    if (line < 6.5 || line > 12.5) return false;
  }
  if (fam.key === "sot:home" || fam.key === "sot:away") {
    if (line < 2.5 || line > 6.5) return false;
  }
  if (fam.key === "offsides:total") {
    if (line < 1.5 || line > 5.5) return false;
  }
  if (fam.key === "offsides:home" || fam.key === "offsides:away") {
    if (line < 1.5 || line > 3.5) return false;
  }

  if (bookie === "iddaa") {
    if (fam.key === "corners:total") return line >= 8.5 && line <= 11.5;
    if (fam.key === "corners:home" || fam.key === "corners:away") return line >= 3.5 && line <= 6.5;
    if (fam.key === "yellow:total") return line >= 3.5 && line <= 5.5;
    return Math.abs(line - fam.mean) <= 1.05;
  }

  // 1xBet / Melbet gerçek ana barem penceresi (sağa çarpık dağılımlarda medyan = mean - 0.35 etrafında Üst/Alt dengeli)
  const med = fam.mean - 0.35;
  if (fam.key === "shots:total" || fam.key === "fouls:total" || fam.key === "corners:total") {
    return Math.abs(line - med) <= 1.6;
  }
  return Math.abs(line - med) <= 1.15;
}

/** Seçili bahis sitesinin marjına göre beklenen piyasa oranı (İddaa ~%11, 1xBet/Melbet ~%4.5) */
export function estimatedSiteOdds(fairOdds: number, bookie: BookmakerProfile): number {
  const payout = bookie === "iddaa" ? 0.89 : 0.955;
  return Math.max(1.02, Math.round(fairOdds * payout * 100) / 100);
}

export interface RankOptions {
  limit?: number;
  minOdds?: number;
  maxOdds?: number;
  odds?: MatchOdds | null;
  mode?: "all" | "real_odds" | "stats";
  bookie?: BookmakerProfile;
  group?: string;
  dir?: "all" | "over" | "under";
  reactions?: TacticalReaction[];
  onlyTactical?: boolean;
}

/**
 * Bir bahis seçiminin maçtaki aktif Taktiksel Reaksiyonlarla (stil çarpışması) örtüşüp örtüşmediğini kontrol eder.
 * Aynı yöndeyse güven puanını artırıp etiketler; ters yöndeyse küçük puan kırar.
 */
function applyReactionAlignment(
  pick: EvaluatedPick,
  reactions?: TacticalReaction[]
): EvaluatedPick {
  if (!reactions || reactions.length === 0) return pick;

  let metric: string | null = null;
  let side: "home" | "away" | "total" = "total";
  let dir: "over" | "under" | null = null;

  if (pick.key === "kg:var") {
    metric = "goals";
    side = "total";
    dir = "over";
  } else if (pick.key === "kg:yok") {
    metric = "goals";
    side = "total";
    dir = "under";
  } else if (pick.key === "iykg:var") {
    metric = "htGoals";
    side = "total";
    dir = "over";
  } else if (pick.key === "iykg:yok") {
    metric = "htGoals";
    side = "total";
    dir = "under";
  } else {
    const parts = pick.key.split(":");
    if (parts.length === 4) {
      metric = parts[0].replace(/^ht_/, "");
      side = parts[1] as "home" | "away" | "total";
      dir = parts[3] as "over" | "under";
    }
  }
  if (!metric || !dir) return pick;

  let bestAligned: { rx: TacticalReaction; bonus: number } | null = null;
  let opposingPenalty = 0;

  for (const rx of reactions) {
    const noSotSpill =
      rx.id.startsWith("lowblock-") || rx.id.startsWith("longshot-volume-");
    const exactMetric = rx.metric === metric;
    const metricMatches =
      exactMetric ||
      (rx.metric === "shots" &&
        ((metric === "sot" && !noSotSpill) || (metric === "corners" && rx.id === "venue-shift-home"))) ||
      (rx.metric === "fouls" && metric === "yellow") ||
      (rx.metric === "yellow" && metric === "fouls" && rx.id.startsWith("pass-press-")) ||
      (rx.metric === "corners" &&
        metric === "shots" &&
        (rx.id.startsWith("corner-siege") ||
          rx.id.startsWith("fatigue-press") ||
          rx.id.startsWith("stubborn-ht-siege"))) ||
      (rx.metric === "goals" && metric === "htGoals");
    if (!metricMatches) continue;

    const sideMatches =
      rx.target === "both" ||
      rx.target === side ||
      (side === "total" && rx.multiplier !== 1);
    if (!sideMatches) continue;

    const boostsOver = rx.multiplier > 1;
    const isAligned = (boostsOver && dir === "over") || (!boostsOver && dir === "under");
    const strength = Math.abs(rx.multiplier - 1);

    if (isAligned) {
      const exactSide = rx.target === side || rx.target === "both";
      const baseBonus = strength >= 0.08 ? (exactSide ? 5 : 3) : exactSide ? 4 : 2;
      const bonus = exactMetric ? baseBonus : Math.max(2, baseBonus - 1);
      if (!bestAligned || bonus > bestAligned.bonus) {
        bestAligned = { rx, bonus };
      }
    } else if ((rx.target === side || rx.target === "both") && exactMetric) {
      opposingPenalty = Math.max(opposingPenalty, strength >= 0.08 ? 4 : 2);
    }
  }

  if (bestAligned) {
    return {
      ...pick,
      confidence: Math.min(92, pick.confidence + bestAligned.bonus),
      reactionTag: bestAligned.rx.title,
      reactionDelta: bestAligned.bonus,
    };
  }
  if (opposingPenalty > 0) {
    return {
      ...pick,
      confidence: Math.max(35, pick.confidence - opposingPenalty),
      reactionDelta: -opposingPenalty,
    };
  }
  return pick;
}

/**
 * Her pazar ailesinden seçili bahis sitesinde (1xBet/Melbet veya İddaa) gerçekten karşılığı olan
 * barem ve oran bandındaki en güvenilir seçimi bulur ve güven puanına göre sıralar.
 */
export function rankTopPicks(
  families: CountFamily[],
  outcomes: OutcomeSelection[],
  opts: RankOptions = {}
): EvaluatedPick[] {
  const limit = opts.limit ?? 12;
  const minOdds = opts.minOdds ?? 1.40;
  const maxOdds = opts.maxOdds ?? 2.60;
  const mode = opts.mode ?? "all";
  const bookie = opts.bookie ?? "international";
  const groupFilter = opts.group && opts.group !== "all" ? opts.group : null;
  const dirFilter = opts.dir && opts.dir !== "all" ? opts.dir : null;
  const reactions = opts.reactions;
  const onlyTactical = Boolean(opts.onlyTactical);
  const odds = opts.odds;

  const best = new Map<string, EvaluatedPick>();

  const consider = (familyKey: string, rawPick: EvaluatedPick, isStatMarket: boolean) => {
    if (groupFilter) {
      if (groupFilter === "shots") {
        if (!familyKey.startsWith("shots:")) return;
      } else if (groupFilter === "sot") {
        if (!familyKey.startsWith("sot:")) return;
      } else if (rawPick.group !== groupFilter) {
        return;
      }
    }

    // İddaa profilindeysek canlı uluslararası oranı İddaa marjına uyarla (~%6.5 düşüş), 1xBet/Melbet'te direkt kullan
    const oddsAdjusted: EvaluatedPick =
      rawPick.bookOdds && bookie === "iddaa"
        ? {
            ...rawPick,
            bookOdds: Math.max(1.04, Math.round(rawPick.bookOdds * 0.935 * 100) / 100),
            bookProvider: "İddaa Tahmini (Piyasa)",
            valueEdge: Math.round((rawPick.probability - (100 / Math.max(1.04, rawPick.bookOdds * 0.935))) * 10) / 10,
          }
        : rawPick;

    // Taktiksel reaksiyon uyumunu (destek +3/+5 veya ters yön -2/-4) uygula
    const pick = applyReactionAlignment(oddsAdjusted, reactions);
    if (onlyTactical && !pick.reactionTag) return;

    if (mode === "real_odds" && !pick.bookOdds) return;
    if (mode === "stats" && !isStatMarket) return;

    // Piyasa oranıyla model arasında gerçekçi olmayan aşırı sapma (+24% üstü) varsa küçük örneklem gürültüsüdür — ele
    if (pick.bookOdds && pick.valueEdge !== undefined && pick.valueEdge > 24) return;

    const effectiveOdds = pick.bookOdds ?? estimatedSiteOdds(pick.fairOdds, bookie);
    if (effectiveOdds < minOdds || effectiveOdds > maxOdds) return;

    if (pick.probability < 45) return;

    const enriched: EvaluatedPick = pick.bookOdds
      ? pick
      : { ...pick, fairOdds: effectiveOdds };

    const cur = best.get(familyKey);
    // Tüm pazarlar (Gol, KG, MS, Korner, Faul, Şut, Kart, Ofsayt) eşit şartlarda yarışır
    const score = (x: EvaluatedPick) =>
      x.confidence + (x.valueEdge && x.valueEdge > 0 ? Math.min(2.5, x.valueEdge * 0.25) : 0);

    if (!cur || score(enriched) > score(cur)) best.set(familyKey, enriched);
  };

  for (const fam of families) {
    const isStat = fam.group !== "Goller" && fam.group !== "Maç Sonucu";
    for (const line of fam.lines) {
      if (!isPlayableLine(fam, line, odds, bookie)) continue;
      if (!dirFilter || dirFilter === "over") consider(fam.key, evaluateCountLine(fam, line, "over", odds), isStat);
      if (!dirFilter || dirFilter === "under") consider(fam.key, evaluateCountLine(fam, line, "under", odds), isStat);
    }
  }
  if (!dirFilter) {
    for (const sel of outcomes) {
      consider(sel.market, evaluateOutcome(sel, odds), false);
    }
  }

  return [...best.values()]
    .sort((a, b) => {
      const sa = a.confidence + (a.valueEdge && a.valueEdge > 0 ? Math.min(2.5, a.valueEdge * 0.25) : 0);
      const sb = b.confidence + (b.valueEdge && b.valueEdge > 0 ? Math.min(2.5, b.valueEdge * 0.25) : 0);
      return sb - sa;
    })
    .slice(0, limit);
}
