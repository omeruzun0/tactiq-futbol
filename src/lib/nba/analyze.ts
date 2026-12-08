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
  pra: "Sayı+Rib+Ast",
  pr: "Sayı+Ribaund",
  pa: "Sayı+Asist",
  ra: "Ribaund+Asist",
};

const ALL_NBA_STATS: NbaStatKey[] = ["pts", "reb", "ast", "pra", "pr", "pa", "ra"];

function logStatVal(l: { pts: number; reb: number; ast: number }, stat: NbaStatKey): number {
  if (stat === "pts") return l.pts;
  if (stat === "reb") return l.reb;
  if (stat === "ast") return l.ast;
  if (stat === "pra") return l.pts + l.reb + l.ast;
  if (stat === "pr") return l.pts + l.reb;
  if (stat === "pa") return l.pts + l.ast;
  return l.reb + l.ast;
}

/** Standart Normal CDF (Abramowitz & Stegun yaklaşımı) */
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

/** Poisson/Negatif Binom kuyruğunu da hesaba katan gerçekçi Üst olasılığı */
function overProbability(mean: number, stdDev: number, line: number): number {
  const safeStd = Math.max(1.25, stdDev);
  // Süreklilik düzeltmesi zaten .5 baremde gömülü (örn. line=24.5 -> 25+ sayısı)
  const z = (line - mean) / safeStd;
  const pOver = 1 - normalCdf(z);
  return Math.min(0.95, Math.max(0.05, pOver));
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

function stdDev(a: number[], mu: number): number {
  if (a.length < 3) return Math.max(1.5, Math.sqrt(Math.max(1, mu) * 1.35));
  const v = a.reduce((s, x) => s + (x - mu) ** 2, 0) / (a.length - 1);
  return Math.max(1.2, Math.sqrt(v));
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
  // Soyad + ad ilk harfi eşleşmesi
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
    fga: number;
  }>;
  avgMin: number;
  avgPts: number;
  avgReb: number;
  avgAst: number;
  avgFga: number;
}

function collectTeamPlayers(team: NbaTeamAgg, beforeTs: number): RawPlayerSeason[] {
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
        fga: p.fga,
      });
    }
  }

  const out: RawPlayerSeason[] = [];
  for (const p of map.values()) {
    if (p.logs.length < 3) continue;
    p.logs.sort((a, b) => a.ts - b.ts); // eskiden yeniye
    p.avgMin = mean(p.logs.map((l) => l.min));
    if (p.avgMin < 14) continue; // sadece rotasyon oyuncuları
    p.avgPts = mean(p.logs.map((l) => l.pts));
    p.avgReb = mean(p.logs.map((l) => l.reb));
    p.avgAst = mean(p.logs.map((l) => l.ast));
    p.avgFga = mean(p.logs.map((l) => l.fga));
    out.push(p);
  }
  return out.sort((a, b) => b.avgMin - a.avgMin).slice(0, 9);
}

export interface AnalyzeNbaGameOptions {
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
  const ds: NbaDataset = getNbaDataset();
  const gm: NbaStoredGame | undefined = ds.games[gameId];
  if (!gm) throw new Error("NBA maçı bulunamadı.");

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

  // Sakatlık raporunda kesin "Out" olanları otomatik eksik setine al (kullanıcı geçersiz kılabilir)
  const autoOutIds = new Set<number>();
  const injuryByPlayerId = new Map<number, string>();
  const injuryByName = new Map<string, string>();
  for (const list of [injuries.home, injuries.away]) {
    for (const inj of list) {
      if (inj.playerId) injuryByPlayerId.set(inj.playerId, inj.status);
      injuryByName.set(normNbaName(inj.name), inj.status);
      if (inj.status.toLowerCase().includes("out") && inj.playerId) {
        autoOutIds.add(inj.playerId);
      }
    }
  }

  const missingSet = new Set<number>(opts.missingPlayerIds ?? [...autoOutIds]);

  const homeB2B = isBackToBack(H, gm.ts);
  const awayB2B = isBackToBack(A, gm.ts);

  // Maçın beklenen temposu
  const baseMatchPace = (H.pace + A.pace) / 2;
  const marketPaceBoost = overUnder ? Math.max(0.95, Math.min(1.06, overUnder / 225)) : 1;
  const expectedMatchPace = baseMatchPace * (0.65 + 0.35 * marketPaceBoost);

  const allPlayers: NbaPlayerAnalysis[] = [];

  const processSide = (
    team: NbaTeamAgg,
    opp: NbaTeamAgg,
    side: "home" | "away",
    b2b: boolean
  ) => {
    const roster = collectTeamPlayers(team, gm.ts);

    // Eksik oyuncuların toplam şut / ribaund / asist hacmini hesapla (Usage redistribution)
    const missingRoster = roster.filter((p) => missingSet.has(p.id));
    const activeRoster = roster.filter((p) => !missingSet.has(p.id));
    const missingPts = missingRoster.reduce((s, p) => s + p.avgPts, 0);
    const missingReb = missingRoster.reduce((s, p) => s + p.avgReb, 0);
    const missingAst = missingRoster.reduce((s, p) => s + p.avgAst, 0);
    const activePtsSum = activeRoster.reduce((s, p) => s + p.avgPts, 0) || 100;
    const activeRebSum = activeRoster.reduce((s, p) => s + p.avgReb, 0) || 40;
    const activeAstSum = activeRoster.reduce((s, p) => s + p.avgAst, 0) || 24;

    const paceFactor = Math.max(0.91, Math.min(1.1, expectedMatchPace / Math.max(85, team.pace)));

    for (const p of roster) {
      const isMissing = missingSet.has(p.id);
      const injStatus = injuryByPlayerId.get(p.id) ?? injuryByName.get(normNbaName(p.name));

      const recent5 = p.logs.slice(-5);
      const recent10 = p.logs.slice(-10);
      const l5Min = mean(recent5.map((l) => l.min));
      let projMin = 0.5 * l5Min + 0.3 * mean(recent10.map((l) => l.min)) + 0.2 * p.avgMin;

      // Blowout (fark) riski: 28+ dk oynayan yıldızların dakikası kısalır
      let blowoutFactor = 1;
      if (blowoutRisk === "Yüksek" && projMin >= 28) {
        blowoutFactor = 0.92;
        projMin *= 0.92;
      } else if (blowoutRisk === "Orta" && projMin >= 32) {
        blowoutFactor = 0.97;
        projMin *= 0.97;
      }

      // Back-to-back yorgunluğu
      const b2bFactor = b2b ? 0.96 : 1;
      if (b2b) projMin *= 0.97;

      // Takım içi sakatlık / eksik oyuncu Usage artışı (sadece aktif oyunculara)
      const usageBoostPts = !isMissing && missingPts >= 10 ? Math.min(1.16, 1 + (missingPts * 0.45) / activePtsSum) : 1;
      const usageBoostReb = !isMissing && missingReb >= 5 ? Math.min(1.15, 1 + (missingReb * 0.45) / activeRebSum) : 1;
      const usageBoostAst = !isMissing && missingAst >= 3 ? Math.min(1.16, 1 + (missingAst * 0.48) / activeAstSum) : 1;

      const evalSingleStat = (stat: "pts" | "reb" | "ast"): NbaPropEvaluation => {
        const vals = p.logs.map((l) => l[stat]);
        const l5Vals = recent5.map((l) => l[stat]);
        const l10Vals = recent10.map((l) => l[stat]);
        const seasonAvg = mean(vals);
        const l5Avg = mean(l5Vals);
        const l10Avg = mean(l10Vals);

        // Dakika bazlı temel beklenti (son 5, son 10 ve sezon harmanı)
        const rateSeason = seasonAvg / Math.max(1, p.avgMin);
        const rateL10 = l10Avg / Math.max(1, mean(recent10.map((l) => l.min)));
        const rateL5 = l5Avg / Math.max(1, l5Min);
        const blendedRate = 0.4 * rateL5 + 0.35 * rateL10 + 0.25 * rateSeason;
        let baseProj = blendedRate * projMin;

        // Benzer oyun tarzındaki rakiplere karşı performans
        const weightedSims = p.logs.map((l) => ({
          log: l,
          sim: nbaStyleSimilarity(ds, l.oppId, opp.id, stat),
        }));
        const topSimLogs = [...weightedSims]
          .sort((a, b) => b.sim - a.sim)
          .slice(0, Math.min(7, weightedSims.length))
          .filter((x) => x.sim >= 0.42);

        let similarAvg: number | null = null;
        if (topSimLogs.length >= 2) {
          const sw = topSimLogs.reduce((s, x) => s + x.sim, 0);
          similarAvg = topSimLogs.reduce((s, x) => s + x.log[stat] * x.sim, 0) / sw;
          const simWeight = Math.min(0.32, topSimLogs.length * 0.055);
          baseProj = baseProj * (1 - simWeight) + similarAvg * simWeight;
        }

        // Tempo, Mevki Bazlı Savunma (DvP), B2B ve Sakatlık Usage çarpanlarını uygula
        const dvpFactor = opp.dvp[p.pos][stat] ?? 1;
        const usageBoost = stat === "pts" ? usageBoostPts : stat === "reb" ? usageBoostReb : usageBoostAst;
        const homeAwayFactor = side === "home" ? 1.015 : 0.985;

        const projected = Math.max(
          0.3,
          baseProj * paceFactor * dvpFactor * b2bFactor * usageBoost * homeAwayFactor
        );

        return finalizeEvaluation(stat, projected, vals, l5Vals, l10Vals, topSimLogs, dvpFactor, usageBoost);
      };

      const finalizeEvaluation = (
        stat: NbaStatKey,
        projected: number,
        vals: number[],
        l5Vals: number[],
        l10Vals: number[],
        topSimLogs: Array<{ log: RawPlayerSeason["logs"][number]; sim: number }>,
        dvpFactor: number,
        usageBoost: number
      ): NbaPropEvaluation => {
        const seasonAvg = mean(vals);
        const l5Avg = mean(l5Vals);
        const l10Avg = mean(l10Vals);
        let similarAvg: number | null = null;
        if (topSimLogs.length >= 2) {
          const sw = topSimLogs.reduce((s, x) => s + x.sim, 0);
          similarAvg = topSimLogs.reduce((s, x) => s + logStatVal(x.log, stat) * x.sim, 0) / sw;
        }

        const sd = stdDev(vals, seasonAvg);

        // Gerçek bahis sitesi baremi (The Odds API) varsa onu al, yoksa gerçekçi .5 barem
        const realProp = findRealProp(propsData, p.name, stat);
        const line = realProp ? realProp.line : Math.max(0.5, Math.round(seasonAvg) - 0.5);

        const pOver = overProbability(projected, sd, line);
        const pUnder = 1 - pOver;

        const bestSide: "over" | "under" = pOver >= pUnder ? "over" : "under";
        const bestProb = bestSide === "over" ? pOver : pUnder;
        const bestOdds = bestSide === "over" ? realProp?.overOdds : realProp?.underOdds;
        const fairOdds = r2(1 / bestProb);
        const valueEdge =
          bestOdds && bestOdds > 1.01 ? r1(bestProb * 100 - 100 / bestOdds) : undefined;

        const hitCheck = (v: number) => (bestSide === "over" ? v > line : v < line);
        const l5Hit = l5Vals.filter(hitCheck).length;
        const l10Hit = l10Vals.filter(hitCheck).length;
        const seasonHit = vals.filter(hitCheck).length;
        const simHit = topSimLogs.filter((x) => hitCheck(logStatVal(x.log, stat))).length;

        const l5Rate = l5Vals.length ? l5Hit / l5Vals.length : bestProb;
        const l10Rate = l10Vals.length ? l10Hit / l10Vals.length : bestProb;
        const simRate = topSimLogs.length ? simHit / topSimLogs.length : bestProb;

        let conf =
          100 * (0.5 * bestProb + 0.18 * l5Rate + 0.15 * l10Rate + 0.17 * simRate);
        if (valueEdge !== undefined && valueEdge > 0) conf += Math.min(5, valueEdge * 0.4);
        if (realProp) conf += 2;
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
        if (blowoutFactor < 0.96) factors.push(`Yüksek fark (Blowout) riski (Handikap ${spread}): 4. çeyrekte dinlendirilebilir.`);

        return {
          stat,
          statLabel: STAT_LABELS[stat],
          projected: r1(projected),
          seasonAvg: r1(seasonAvg),
          l5Avg: r1(l5Avg),
          l10Avg: r1(l10Avg),
          similarAvg: similarAvg !== null ? r1(similarAvg) : null,
          stdDev: r2(sd),
          line,
          isRealLine: Boolean(realProp),
          bookmaker: realProp?.bookmaker,
          overOdds: realProp?.overOdds,
          underOdds: realProp?.underOdds,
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
            l10: { hit: l10Hit, total: l10Vals.length },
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

      const ptsProp = evalSingleStat("pts");
      const rebProp = evalSingleStat("reb");
      const astProp = evalSingleStat("ast");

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
        const l10Vals = recent10.map((l) => logStatVal(l, stat));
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
        return finalizeEvaluation(stat, projSum, vals, l5Vals, l10Vals, topSimLogs, dvpAvg, usageAvg);
      };

      const props: Record<NbaStatKey, NbaPropEvaluation> = {
        pts: ptsProp,
        reb: rebProp,
        ast: astProp,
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
        pra: l.pts + l.reb + l.ast,
        pr: l.pts + l.reb,
        pa: l.pts + l.ast,
        ra: l.reb + l.ast,
        similarity: Math.round(nbaStyleSimilarity(ds, l.oppId, opp.id, "pts") * 100),
      });

      const recentLogs = p.logs.slice(-10).reverse().map(toLog);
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

  // En güçlü oyuncu bahislerini sırala (eksik olmayan, minimum oynanabilir baremli — tüm 7 pazar)
  const topPicks: NbaGameAnalysis["topPicks"] = [];
  for (const pl of allPlayers) {
    if (pl.missing) continue;
    for (const stat of ALL_NBA_STATS) {
      const pr = pl.props[stat];
      if (pr.bestOdds && pr.bestOdds < 1.30) continue;
      if (!pr.bestOdds && (pr.bestProb < 56 || pr.bestProb > 85)) continue;
      if (pr.line < 1.5 && (stat === "pts" || stat === "pra" || stat === "pr" || stat === "pa")) continue;
      topPicks.push({
        playerId: pl.id,
        playerName: pl.name,
        teamAbbr: pl.teamAbbr,
        pos: pl.pos,
        prop: pr,
      });
    }
  }
  topPicks.sort((a, b) => b.prop.confidence - a.prop.confidence);

  return {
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
    topPicks: topPicks.slice(0, 36),
    missingPlayerIds: [...missingSet],
    generatedAt: new Date().toISOString(),
  };
}
