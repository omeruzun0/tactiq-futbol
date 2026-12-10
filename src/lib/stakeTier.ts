import { EvaluatedPick } from "@/lib/football/types";
import { BasketLeague, NbaPropEvaluation } from "@/lib/nba/types";

export type StakeTierKey = "high" | "standard" | "caution";

export interface StakeBadgeInfo {
  tier: StakeTierKey;
  label: string;
  shortLabel: string;
  badgeClass: string;
  borderClass: string;
  note: string;
}

const TIER_STYLES: Record<
  StakeTierKey,
  { label: string; shortLabel: string; badgeClass: string; borderClass: string }
> = {
  high: {
    label: "YÜKSEK KASA • %3-5 • Tekli",
    shortLabel: "YÜKSEK (%3-5)",
    badgeClass: "border-emerald-500/50 bg-emerald-500/20 text-emerald-300",
    borderClass: "border-emerald-500/45 shadow-sm shadow-emerald-500/10",
  },
  standard: {
    label: "STANDART • %2 KASA",
    shortLabel: "STANDART (%2)",
    badgeClass: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
    borderClass: "border-slate-800",
  },
  caution: {
    label: "DİKKAT • %1 KASA",
    shortLabel: "DİKKAT (%1)",
    badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    borderClass: "border-slate-800",
  },
};

export function evalBasketStakeTier(params: {
  league: BasketLeague;
  prop: NbaPropEvaluation;
  blowoutRisk?: "Düşük" | "Orta" | "Yüksek";
  isB2B?: boolean;
}): StakeBadgeInfo {
  const { league, prop, blowoutRisk, isB2B } = params;
  const highConf = league === "nba" ? 75 : 72;
  const stdConf = league === "nba" ? 72 : 68;

  const l5Ok = prop.hits.l5.total < 4 || prop.hits.l5.hit / prop.hits.l5.total >= 0.8;
  const simOk = prop.hits.similar.total < 2 || prop.hits.similar.hit / prop.hits.similar.total >= 0.65;

  const warnings: string[] = [];
  if (blowoutRisk === "Yüksek" && prop.bestSide === "over") warnings.push("Fark riski yüksek (Üst)");
  if (isB2B && prop.bestSide === "over") warnings.push("B2B yorgunluğu (Üst)");
  if (prop.valueEdge !== undefined && prop.valueEdge < 0) warnings.push("Oran değerli değil");

  if (prop.confidence >= highConf && l5Ok && simOk && warnings.length === 0) {
    return {
      tier: "high",
      ...TIER_STYLES.high,
      note: `✓ Güven ${prop.confidence} (${highConf}+) • ✓ Son 5 & Benzer uyumlu • ✓ Risksiz`,
    };
  }

  const reasons: string[] = [...warnings];
  if (prop.confidence < highConf) reasons.push(`Güven ${prop.confidence} (${highConf}+ gerekir)`);
  if (!l5Ok) reasons.push(`Son 5: ${prop.hits.l5.hit}/${prop.hits.l5.total}`);
  if (!simOk) reasons.push(`Benzer: ${prop.hits.similar.hit}/${prop.hits.similar.total}`);

  if (prop.confidence >= stdConf && warnings.length === 0) {
    return {
      tier: "standard",
      ...TIER_STYLES.standard,
      note: reasons.slice(0, 2).join(" • ") || "Standart kasa seviyesi",
    };
  }

  return {
    tier: "caution",
    ...TIER_STYLES.caution,
    note: reasons.slice(0, 2).join(" • ") || "Düşük tutarla veya pas geç",
  };
}

export function evalFootballStakeTier(pick: EvaluatedPick): StakeBadgeInfo {
  const simOk = pick.hitTotal < 3 || pick.hitCount / pick.hitTotal >= 0.65;
  const edgeBad = pick.valueEdge !== undefined && pick.valueEdge < 0;

  if (pick.confidence >= 72 && simOk && !edgeBad) {
    return {
      tier: "high",
      ...TIER_STYLES.high,
      note: `✓ Güven ${pick.confidence} (72+) • ✓ Benzer maçlar uyumlu • Tekli/2'li`,
    };
  }

  const reasons: string[] = [];
  if (edgeBad) reasons.push("Oran değerli değil");
  if (pick.confidence < 72) reasons.push(`Güven ${pick.confidence} (72+ gerekir)`);
  if (!simOk) reasons.push(`Benzer maç: ${pick.hitCount}/${pick.hitTotal}`);

  if (pick.confidence >= 68 && !edgeBad) {
    return {
      tier: "standard",
      ...TIER_STYLES.standard,
      note: reasons.slice(0, 2).join(" • ") || "Standart kasa seviyesi",
    };
  }

  return {
    tier: "caution",
    ...TIER_STYLES.caution,
    note: reasons.slice(0, 2).join(" • ") || "Düşük tutarla veya pas geç",
  };
}
