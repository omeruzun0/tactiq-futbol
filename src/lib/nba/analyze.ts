import {
  NbaDataset,
  NbaTeamAgg,
  getNbaDataset,
  isBackToBack,
  nbaStyleSimilarity,
  teamProfileView,
} from "./dataset";
import { NbaGamePropsResult, normNbaName } from "./odds";
import {
  BasketLeague,
  NbaAltPropLine,
  NbaGameAnalysis,
  NbaInjuryEntry,
  NbaPlayerAnalysis,
  NbaPlayerGameLog,
  NbaPosGroup,
  NbaPropEvaluation,
  NbaPropLine,
  NbaStatKey,
  NbaStoredGame,
} from "./types";

const STAT_LABELS: Record<NbaStatKey, string> = {
  pts: "Sayı",
  reb: "Ribaund",
  ast: "Asist",
  tpm: "Üçlük (3PT)",
  pra: "Sayı+Rib+Ast",
  pr: "Sayı+Ribaund",
  pa: "Sayı+Asist",
  ra: "Ribaund+Asist",
};

const ALL_NBA_STATS: NbaStatKey[] = ["pts", "reb", "ast", "tpm", "pra", "pr", "pa", "ra"];

function logStatVal(l: { pts: number; reb: number; ast: number; tpm: number }, stat: NbaStatKey): number {
  if (stat === "pts") return l.pts;
  if (stat === "reb") return l.reb;
  if (stat === "ast") return l.ast;
  if (stat === "tpm") return l.tpm;
  if (stat === "pra") return l.pts + l.reb + l.ast;
  if (stat === "pr") return l.pts + l.reb;
  if (stat === "pa") return l.pts + l.ast;
  return l.reb + l.ast;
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

function overProbability(mean: number, stdDev: number, line: number): number {
  const safeStd = Math.max(1.0, stdDev);
  const z = (line - mean) / safeStd;
  return Math.min(0.95, Math.max(0.05, 1 - normalCdf(z)));
}

function r1(v: number) {
  return Math.round(v * 10) / 10;
}

function r2(v: number) {
  return Math.round(v * 100) / 100;
}

function mean(a: number[]): number {
  return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
}

function stdDev(a: number[], mu: number, isLowCount = false): number {
  const floor = isLowCount ? 0.95 : 1.2;
  if (a.length < 3) return Math.max(floor, Math.sqrt(Math.max(0.8, mu) * 1.3));
  const v = a.reduce((s, x) => s + (x - mu) ** 2, 0) / (a.length - 1);
  return Math.max(floor, Math.sqrt(v));
}

function findRealProp(
  propsData: NbaGamePropsResult | null,
  playerName: string,
  stat: NbaStatKey
): NbaPropLine | undefined {
  if (!propsData || propsData.byPlayer.size === 0) return undefined;
  const target = normNbaName(playerName);
  const exact = propsData.byPlayer.get(target)?.[stat];
  if (exact) return exact;
  const parts = target.split(" ");
  const last = parts[parts.length - 1] || "";
  const firstCh = parts[0]?.[0] || "";
  if (last.length < 3) return undefined;
  for (const [k, v] of propsData.byPlayer) {
    const kp = k.split(" ");
    if (kp[kp.length - 1] === last && kp[0]?.[0] === firstCh && v[stat]) {
      return v[stat];
    }
  }
  return undefined;
}

interface RawPlayerSeason {
  id: number;
  name: string;
  rawPos: string;
  pos: NbaPosGroup;
  logs: Array<{
    gameId: number;
    date: string;
    ts: number;
    oppId: number;
    opponent: string;
    oppAbbr: string;
    isHome: boolean;
    min: number;
    pts: number;
    reb: number;
    ast: number;
    tpm: number;
    fga: number;
  }>;
  avgMin: number;
  avgPts: number;
  avgReb: number;
  avgAst: number;
  avgTpm: number;
  avgFga: number;
}

function collectTeamPlayers(team: NbaTeamAgg, beforeTs: number, minMinutes: number): RawPlayerSeason[] {
  const map = new Map<number, RawPlayerSeason>();
  for (const m of team.matches) {
    if (m.ts >= beforeTs) continue;
    for (const p of m.players) {
      let cur = map.get(p.id);
      if (!cur) {
        cur = {
          id: p.id,
          name: p.name,
          rawPos: p.rawPos,
          pos: p.pos,
          logs: [],
          avgMin: 0,
          avgPts: 0,
          avgReb: 0,
          avgAst: 0,
          avgTpm: 0,
          avgFga: 0,
        };
        map.set(p.id, cur);
      }
      cur.logs.push({
        gameId: m.gameId,
        date: m.date,
        ts: m.ts,
        oppId: m.oppId,
        opponent: m.oppName,
        oppAbbr: m.oppAbbr,
        isHome: m.isHome,
        min: p.min,
        pts: p.pts,
        reb: p.reb,
        ast: p.ast,
        tpm: p.tpm ?? 0,
        fga: p.fga,
      });
    }
  }

  const out: RawPlayerSeason[] = [];
  for (const p of map.values()) {
    if (p.logs.length < 3) continue;
    p.logs.sort((a, b) => a.ts - b.ts);
    p.avgMin = mean(p.logs.map((l) => l.min));
    if (p.avgMin < minMinutes) continue;
    p.avgPts = mean(p.logs.map((l) => l.pts));
    p.avgReb = mean(p.logs.map((l) => l.reb));
    p.avgAst = mean(p.logs.map((l) => l.ast));
    p.avgTpm = mean(p.logs.map((l) => l.tpm));
    p.avgFga = mean(p.logs.map((l) => l.fga));
    out.push(p);
  }
  return out.sort((a, b) => b.avgMin - a.avgMin).slice(0, 10);
}

export interface AnalyzeNbaGameOptions {
  league?: BasketLeague;
  injuries?: { home: NbaInjuryEntry[]; away: NbaInjuryEntry[] };
  propsData?: NbaGamePropsResult | null;
  missingPlayerIds?: number[];
  spread?: number;
  overUnder?: number;
}

export function analyzeNbaGame(
  gameId: number,
  opts: AnalyzeNbaGameOptions = {}
): NbaGameAnalysis {
  const league: BasketLeague = opts.league ?? "nba";
  const ds: NbaDataset = getNbaDataset(league);
  const gm: NbaStoredGame | undefined = ds.games[gameId];
  if (!gm) throw new Error("Maç bulunamadı.");

  const H = ds.teams.get(gm.home.id);
  const A = ds.teams.get(gm.away.id);
  if (!H || !A) throw new Error("Takım verisi henüz yüklenmedi.");

  const spread = opts.spread ?? gm.spread;
  const overUnder = opts.overUnder ?? gm.overUnder;
  const absSpread = spread !== undefined ? Math.abs(spread) : 0;
  const blowoutRisk: "Düşük" | "Orta" | "Yüksek" =
    absSpread >= 11.5 ? "Yüksek" : absSpread >= 7.5 ? "Orta" : "Düşük";

  const injuries = opts.injuries ?? { home: [], away: [] };
  const propsData = opts.propsData ?? null;

  const autoOutIds = new Set<number>();
  const autoOutNames = new Set<string>();
  const injuryByPlayerId = new Map<number, string>();
  const injuryByName = new Map<string, string>();
  for (const list of [injuries.home, injuries.away]) {
    for (const inj of list) {
      const norm = normNbaName(inj.name);
      if (inj.playerId) injuryByPlayerId.set(inj.playerId, inj.status);
      injuryByName.set(norm, inj.status);
      const low = inj.status.toLowerCase();
      if (low.includes("out") || low.includes("doubtful")) {
        if (inj.playerId) autoOutIds.add(inj.playerId);
        autoOutNames.add(norm);
      }
    }
  }

  const missingSet = new Set<number>(opts.missingPlayerIds ?? [...autoOutIds]);

  const homeB2B = isBackToBack(H, gm.ts);
  const awayB2B = isBackToBack(A, gm.ts);

  const baseMatchPace = (H.pace + A.pace) / 2;
  const baseTotalRef = league === "euroleague" ? 162 : 225;
  const marketPaceBoost = overUnder ? Math.max(0.95, Math.min(1.06, overUnder / baseTotalRef)) : 1;
  const expectedMatchPace = baseMatchPace * (0.65 + 0.35 * marketPaceBoost);
  const minMinutesThreshold = league === "euroleague" ? 11 : 14;

  const allPlayers: NbaPlayerAnalysis[] = [];
  const extraTopPicks: NbaGameAnalysis["topPicks"] = [];

  const processSide = (
    team: NbaTeamAgg,
    opp: NbaTeamAgg,
    side: "home" | "away",
    b2b: boolean
  ) => {
    const roster = collectTeamPlayers(team, gm.ts, minMinutesThreshold);
    const isPlayerMissing = (p: RawPlayerSeason) =>
      opts.missingPlayerIds !== undefined
        ? missingSet.has(p.id)
        : missingSet.has(p.id) || autoOutNames.has(normNbaName(p.name));

    const missingRoster = roster.filter(isPlayerMissing);
    const activeRoster = roster.filter((p) => !isPlayerMissing(p));
    const missingPts = missingRoster.reduce((s, p) => s + p.avgPts, 0);
    const missingReb = missingRoster.reduce((s, p) => s + p.avgReb, 0);
    const missingAst = missingRoster.reduce((s, p) => s + p.avgAst, 0);
    const missingTpm = missingRoster.reduce((s, p) => s + p.avgTpm, 0);
    const activePtsSum = activeRoster.reduce((s, p) => s + p.avgPts, 0) || 85;
    const activeRebSum = activeRoster.reduce((s, p) => s + p.avgReb, 0) || 35;
    const activeAstSum = activeRoster.reduce((s, p) => s + p.avgAst, 0) || 20;
    const activeTpmSum = activeRoster.reduce((s, p) => s + p.avgTpm, 0) || 10;

    const paceFloor = league === "euroleague" ? 60 : 85;
    const paceFactor = Math.max(0.91, Math.min(1.1, expectedMatchPace / Math.max(paceFloor, team.pace)));

    for (const p of roster) {
      const isMissing = isPlayerMissing(p);
      if (isMissing) missingSet.add(p.id);
      const injStatus = injuryByPlayerId.get(p.id) ?? injuryByName.get(normNbaName(p.name));

      const recent5 = p.logs.slice(-5);
      const l5Min = mean(recent5.map((l) => l.min));
      let projMin = 0.65 * l5Min + 0.35 * p.avgMin;

      let blowoutFactor = 1;
      const starMinThreshold = league === "euroleague" ? 24 : 28;
      if (blowoutRisk === "Yüksek" && projMin >= starMinThreshold) {
        blowoutFactor = 0.92;
        projMin *= 0.92;
      } else if (blowoutRisk === "Orta" && projMin >= starMinThreshold + 4) {
        blowoutFactor = 0.97;
        projMin *= 0.97;
      }

      const b2bFactor = b2b ? 0.96 : 1;
      if (b2b) projMin *= 0.97;

      const usageBoostPts = !isMissing && missingPts >= 9 ? Math.min(1.16, 1 + (missingPts * 0.45) / activePtsSum) : 1;
      const usageBoostReb = !isMissing && missingReb >= 4 ? Math.min(1.15, 1 + (missingReb * 0.45) / activeRebSum) : 1;
      const usageBoostAst = !isMissing && missingAst >= 2.5 ? Math.min(1.16, 1 + (missingAst * 0.48) / activeAstSum) : 1;
      const usageBoostTpm = !isMissing && missingTpm >= 1.5 ? Math.min(1.15, 1 + (missingTpm * 0.42) / activeTpmSum) : 1;

      const finalizeEvaluation = (
        stat: NbaStatKey,
        projected: number,
        vals: number[],
        l5Vals: number[],
        topSimLogs: Array<{ log: RawPlayerSeason["logs"][number]; sim: number }>,
        dvpFactor: number,
        usageBoost: number
      ): NbaPropEvaluation => {
        const seasonAvg = mean(vals);
        const l5Avg = mean(l5Vals);

        // Ev / Deplasman ve H2H (bu sezon bu rakibe karşı) kırılımı
        const homeVals = p.logs.filter((l) => l.isHome).map((l) => logStatVal(l, stat));
        const awayVals = p.logs.filter((l) => !l.isHome).map((l) => logStatVal(l, stat));
        const homeAvg = homeVals.length ? r1(mean(homeVals)) : null;
        const awayAvg = awayVals.length ? r1(mean(awayVals)) : null;
        const h2hValues = p.logs.filter((l) => l.oppId === opp.id).map((l) => logStatVal(l, stat));
        const h2hAvg = h2hValues.length ? r1(mean(h2hValues)) : null;

        let similarAvg: number | null = null;
        if (topSimLogs.length >= 2) {
          const sw = topSimLogs.reduce((s, x) => s + x.sim, 0);
          similarAvg = topSimLogs.reduce((s, x) => s + logStatVal(x.log, stat) * x.sim, 0) / sw;
        }

        const sd = stdDev(vals, seasonAvg, stat === "tpm");

        const realProp = findRealProp(propsData, p.name, stat);
        // Gerçek bürolar (1xBet/Melbet/Stake) ana baremi sağa çarpık dağılımın medyanına (ort - 0.25) koyar
        const marketAnchor = 0.65 * seasonAvg + 0.35 * l5Avg;
        const estLine = Math.max(0.5, Math.floor(marketAnchor - 0.25) + 0.5);

        const buildEval = (spec: {
          line: number;
          overOdds?: number;
          underOdds?: number;
          bookmaker?: string;
          isRealLine: boolean;
          isExtra?: boolean;
          milestone?: number;
          extraLines?: NbaAltPropLine[];
        }): NbaPropEvaluation => {
          const line = spec.line;
          const pOver = overProbability(projected, sd, line);
          const pUnder = 1 - pOver;

          // "X veya daha fazla" (milestone) bahisleri yalnızca Üst yönünde oynanabilir
          let bestSide: "over" | "under";
          if (spec.milestone !== undefined || (spec.overOdds && !spec.underOdds)) {
            bestSide = "over";
          } else if (spec.underOdds && !spec.overOdds) {
            bestSide = "under";
          } else {
            bestSide = pOver >= pUnder ? "over" : "under";
          }

          const bestProb = bestSide === "over" ? pOver : pUnder;
          const bestOdds = bestSide === "over" ? spec.overOdds : spec.underOdds;
          const fairOdds = r2(1 / bestProb);
          const valueEdge =
            bestOdds && bestOdds > 1.01 ? r1(bestProb * 100 - 100 / bestOdds) : undefined;

          const hitCheck = (v: number) => (bestSide === "over" ? v > line : v < line);
          const l5Hit = l5Vals.filter(hitCheck).length;
          const seasonHit = vals.filter(hitCheck).length;
          const simHit = topSimLogs.filter((x) => hitCheck(logStatVal(x.log, stat))).length;

          const l5Rate = l5Vals.length ? l5Hit / l5Vals.length : bestProb;
          const simRate = topSimLogs.length ? simHit / topSimLogs.length : bestProb;

          // Son 5 maç + model olasılığı + benzer rakipler (Son 10 kullanılmaz)
          let conf = 100 * (0.5 * bestProb + 0.33 * l5Rate + 0.17 * simRate);
          if (valueEdge !== undefined && valueEdge > 0) conf += Math.min(5, valueEdge * 0.4);
          if (spec.isRealLine) conf += 2;
          if (isMissing) conf = 0;

          const factors: string[] = [];
          if (dvpFactor >= 1.04) {
            factors.push(
              `${opp.abbr} savunması ${p.pos} mevkisine lig ortalamasından %${Math.round((dvpFactor - 1) * 100)} fazla ${STAT_LABELS[stat].toLowerCase()} veriyor (DvP).`
            );
          } else if (dvpFactor <= 0.96) {
            factors.push(
              `${opp.abbr} savunması ${p.pos} mevkisini iyi kilitliyor (%${Math.round((1 - dvpFactor) * 100)} daha az ${STAT_LABELS[stat].toLowerCase()}).`
            );
          }
          if (h2hValues.length > 0) {
            factors.push(
              `Bu sezon ${opp.abbr} karşısında (${h2hValues.length} maç): ${h2hValues.join(", ")} (ort. ${h2hAvg}).`
            );
          }
          if (paceFactor >= 1.025) {
            factors.push(`Yüksek tempo maçı (Beklenen Pace ${r1(expectedMatchPace)} vs takım ort. ${team.pace}).`);
          } else if (paceFactor <= 0.975) {
            factors.push(`Yavaş tempo maçı (Beklenen Pace ${r1(expectedMatchPace)}).`);
          }
          if (similarAvg !== null && topSimLogs.length >= 2) {
            factors.push(
              `${opp.abbr} tarzı benzer rakiplere karşı ${topSimLogs.length} maçta ort. ${r1(similarAvg)} (${simHit}/${topSimLogs.length} ${bestSide === "over" ? "Üst" : "Alt"}).`
            );
          }
          if (usageBoost > 1.03) {
            factors.push(
              `Takımdaki eksikler (${missingRoster.map((m) => m.name.split(" ").pop()).join(", ")}) nedeniyle +${Math.round((usageBoost - 1) * 100)}% kullanım artışı.`
            );
          }
          if (b2b) factors.push("Back-to-Back (dün de maç oynadı — yorgunluk etkisi).");
          if (blowoutFactor < 0.96) factors.push(`Yüksek fark (Blowout) riski (Handikap ${spread}): son çeyrekte dinlendirilebilir.`);

          return {
            stat,
            statLabel: STAT_LABELS[stat],
            projected: r1(projected),
            seasonAvg: r1(seasonAvg),
            l5Avg: r1(l5Avg),
            l10Avg: r1(l5Avg),
            similarAvg: similarAvg !== null ? r1(similarAvg) : null,
            homeAvg,
            awayAvg,
            h2hValues,
            h2hAvg,
            stdDev: r2(sd),
            line,
            isRealLine: spec.isRealLine,
            isExtra: spec.isExtra,
            milestone: spec.milestone,
            extraLines: spec.extraLines,
            bookmaker: spec.bookmaker,
            overOdds: spec.overOdds,
            underOdds: spec.underOdds,
            overProb: r1(pOver * 100),
            underProb: r1(pUnder * 100),
            bestSide,
            bestProb: r1(bestProb * 100),
            bestOdds,
            fairOdds,
            valueEdge,
            confidence: Math.max(0, Math.min(98, Math.round(conf))),
            hits: {
              l5: { hit: l5Hit, total: l5Vals.length },
              l10: { hit: l5Hit, total: l5Vals.length },
              season: { hit: seasonHit, total: vals.length },
              similar: { hit: simHit, total: topSimLogs.length },
            },
            l5Values: recent5.map((l) => {
              const v = logStatVal(l, stat);
              return { val: v, opp: l.oppAbbr, min: Math.round(l.min), hit: hitCheck(v) };
            }),
            factors,
          };
        };

        const primaryEval = buildEval({
          line: realProp ? realProp.line : estLine,
          overOdds: realProp?.overOdds,
          underOdds: realProp?.underOdds,
          bookmaker: realProp?.bookmaker,
          isRealLine: Boolean(realProp),
          isExtra: realProp?.isExtra,
          milestone: realProp?.milestone,
          extraLines: realProp?.extraLines,
        });

        // 1xBet Ek Toplamlar ("… veya daha fazla" + alternatif alt/üst) içinden en güçlü oynanabilir fırsatı da yakala
        if (!isMissing && !injStatus && realProp?.extraLines && realProp.extraLines.length > 0) {
          let bestExtra: NbaPropEvaluation | null = null;
          for (const ex of realProp.extraLines) {
            const ev = buildEval({
              line: ex.line,
              overOdds: ex.overOdds,
              underOdds: ex.underOdds,
              bookmaker: ex.bookmaker ?? "1xBet Ek",
              isRealLine: true,
              isExtra: true,
              milestone: ex.milestone,
            });
            // Ana baremle birebir aynı çizgi+yön ise tekrar ekleme
            if (ev.line === primaryEval.line && ev.bestSide === primaryEval.bestSide) continue;
            // Oynanabilir 1.45 - 2.35 oran bandı ve anlamlı güven/değer
            if (!ev.bestOdds || ev.bestOdds < 1.45 || ev.bestOdds > 2.35) continue;
            if (ev.bestProb < 56) continue;
            if (!bestExtra || ev.confidence > bestExtra.confidence) {
              bestExtra = ev;
            }
          }
          if (bestExtra) {
            extraTopPicks.push({
              playerId: p.id,
              playerName: p.name,
              teamAbbr: team.abbr,
              pos: p.pos,
              prop: bestExtra,
            });
          }
        }

        return primaryEval;
      };

      const evalSingleStat = (stat: "pts" | "reb" | "ast" | "tpm"): NbaPropEvaluation => {
        const vals = p.logs.map((l) => l[stat]);
        const l5Vals = recent5.map((l) => l[stat]);
        const seasonAvg = mean(vals);
        const l5Avg = mean(l5Vals);

        const rateSeason = seasonAvg / Math.max(1, p.avgMin);
        const rateL5 = l5Avg / Math.max(1, l5Min);
        const blendedRate = 0.6 * rateL5 + 0.4 * rateSeason;
        let baseProj = blendedRate * projMin;

        const weightedSims = p.logs.map((l) => ({
          log: l,
          sim: nbaStyleSimilarity(ds, l.oppId, opp.id, stat),
        }));
        const topSimLogs = [...weightedSims]
          .sort((a, b) => b.sim - a.sim)
          .slice(0, Math.min(7, weightedSims.length))
          .filter((x) => x.sim >= 0.42);

        if (topSimLogs.length >= 2) {
          const sw = topSimLogs.reduce((s, x) => s + x.sim, 0);
          const simAvg = topSimLogs.reduce((s, x) => s + x.log[stat] * x.sim, 0) / sw;
          const simWeight = Math.min(0.32, topSimLogs.length * 0.055);
          baseProj = baseProj * (1 - simWeight) + simAvg * simWeight;
        }

        const dvpFactor = opp.dvp[p.pos][stat] ?? 1;
        const usageBoost =
          stat === "pts"
            ? usageBoostPts
            : stat === "reb"
            ? usageBoostReb
            : stat === "ast"
            ? usageBoostAst
            : usageBoostTpm;
        const homeAwayFactor = side === "home" ? 1.015 : 0.985;

        const projected = Math.max(
          0.1,
          baseProj * paceFactor * dvpFactor * b2bFactor * usageBoost * homeAwayFactor
        );

        return finalizeEvaluation(stat, projected, vals, l5Vals, topSimLogs, dvpFactor, usageBoost);
      };

      const ptsProp = evalSingleStat("pts");
      const rebProp = evalSingleStat("reb");
      const astProp = evalSingleStat("ast");
      const tpmProp = evalSingleStat("tpm");

      const evalCombo = (
        stat: "pra" | "pr" | "pa" | "ra",
        parts: Array<"pts" | "reb" | "ast">
      ): NbaPropEvaluation => {
        const projSum = parts.reduce(
          (s, k) => s + (k === "pts" ? ptsProp.projected : k === "reb" ? rebProp.projected : astProp.projected),
          0
        );
        const vals = p.logs.map((l) => logStatVal(l, stat));
        const l5Vals = recent5.map((l) => logStatVal(l, stat));
        const weightedSims = p.logs.map((l) => ({
          log: l,
          sim: nbaStyleSimilarity(ds, l.oppId, opp.id, stat),
        }));
        const topSimLogs = [...weightedSims]
          .sort((a, b) => b.sim - a.sim)
          .slice(0, Math.min(7, weightedSims.length))
          .filter((x) => x.sim >= 0.42);

        const dvpAvg = mean(parts.map((k) => opp.dvp[p.pos][k] ?? 1));
        const usageAvg = mean(
          parts.map((k) => (k === "pts" ? usageBoostPts : k === "reb" ? usageBoostReb : usageBoostAst))
        );
        return finalizeEvaluation(stat, projSum, vals, l5Vals, topSimLogs, dvpAvg, usageAvg);
      };

      const props: Record<NbaStatKey, NbaPropEvaluation> = {
        pts: ptsProp,
        reb: rebProp,
        ast: astProp,
        tpm: tpmProp,
        pra: evalCombo("pra", ["pts", "reb", "ast"]),
        pr: evalCombo("pr", ["pts", "reb"]),
        pa: evalCombo("pa", ["pts", "ast"]),
        ra: evalCombo("ra", ["reb", "ast"]),
      };
      const bestProp = ALL_NBA_STATS.map((k) => props[k]).sort(
        (a, b) => b.confidence - a.confidence
      )[0];

      const toLog = (l: (typeof p.logs)[number]): NbaPlayerGameLog => ({
        gameId: l.gameId,
        date: l.date,
        opponent: l.opponent,
        oppAbbr: l.oppAbbr,
        isHome: l.isHome,
        min: Math.round(l.min),
        pts: l.pts,
        reb: l.reb,
        ast: l.ast,
        tpm: l.tpm,
        pra: l.pts + l.reb + l.ast,
        pr: l.pts + l.reb,
        pa: l.pts + l.ast,
        ra: l.reb + l.ast,
        similarity: Math.round(nbaStyleSimilarity(ds, l.oppId, opp.id, "pts") * 100),
      });

      const recentLogs = p.logs.slice(-5).reverse().map(toLog);
      const similarLogs = [...p.logs]
        .map(toLog)
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 8);

      allPlayers.push({
        id: p.id,
        name: p.name,
        teamId: team.id,
        teamAbbr: team.abbr,
        side,
        rawPos: p.rawPos,
        pos: p.pos,
        gamesPlayed: p.logs.length,
        avgMin: r1(p.avgMin),
        projMin: r1(projMin),
        injuryStatus: injStatus,
        missing: isMissing,
        props,
        bestProp,
        recentLogs,
        similarLogs,
      });
    }
  };

  processSide(H, A, "home", homeB2B);
  processSide(A, H, "away", awayB2B);

  const minRotationMin = league === "euroleague" ? 20 : 25;
  const minEstLines: Record<NbaStatKey, number> =
    league === "euroleague"
      ? { pts: 8.5, reb: 4.5, ast: 3.5, tpm: 1.5, pra: 15.5, pr: 12.5, pa: 11.5, ra: 6.5 }
      : { pts: 10.5, reb: 4.5, ast: 3.5, tpm: 1.5, pra: 18.5, pr: 14.5, pa: 13.5, ra: 7.5 };
  const minTpmAvg = league === "euroleague" ? 1.4 : 1.8;

  const topPicks: NbaGameAnalysis["topPicks"] = [];
  for (const pl of allPlayers) {
    if (pl.missing || pl.injuryStatus) continue;
    const isMainMarketPlayer =
      league === "euroleague"
        ? pl.avgMin >= minRotationMin &&
          (pl.props.pts.seasonAvg >= 8.5 || pl.props.reb.seasonAvg >= 5.0 || pl.props.ast.seasonAvg >= 3.5)
        : pl.avgMin >= minRotationMin &&
          (pl.props.pts.seasonAvg >= 11.0 || pl.props.reb.seasonAvg >= 6.5 || pl.props.ast.seasonAvg >= 4.5);

    for (const stat of ALL_NBA_STATS) {
      const pr = pl.props[stat];
      if (pr.isRealLine) {
        // Canlı bahis sitesi (DraftKings/FanDuel) baremi varsa oynanabilir 1.45 - 2.45 oran bandı (yüksek değerli olasılıkta üst tavan yok!)
        if (pr.bestOdds && (pr.bestOdds < 1.45 || pr.bestOdds > 2.45)) continue;
        if (!pr.bestOdds && (pr.bestProb < 55 || pr.bestProb > 88)) continue;
      } else {
        // Tahmini barem zaten gerçek piyasa merkezine (.5) oturduğu için yüksek olasılık = yüksek değer (form/eşleşme avantajı)
        if (!isMainMarketPlayer) continue;
        if (stat === "tpm" && pr.seasonAvg < minTpmAvg) continue;
        if (pr.line < minEstLines[stat]) continue;
        if (pr.bestProb < 56 || pr.bestProb > 88) continue;
      }
      topPicks.push({
        playerId: pl.id,
        playerName: pl.name,
        teamAbbr: pl.teamAbbr,
        pos: pl.pos,
        prop: pr,
      });
    }
  }
  for (const ep of extraTopPicks) {
    topPicks.push(ep);
  }
  topPicks.sort((a, b) => b.prop.confidence - a.prop.confidence);

  return {
    league,
    game: {
      id: gm.id,
      date: gm.date,
      status: gm.status,
      spread,
      overUnder,
      blowoutRisk,
    },
    home: teamProfileView(H, gm.ts),
    away: teamProfileView(A, gm.ts),
    injuries,
    oddsSource: propsData?.source ?? null,
    hasRealProps: Boolean(propsData && propsData.byPlayer.size > 0),
    players: allPlayers.sort((a, b) => b.avgMin - a.avgMin),
    topPicks: topPicks.slice(0, 80),
    missingPlayerIds: [...missingSet],
    generatedAt: new Date().toISOString(),
  };
}
