import { Dataset, TeamInfo } from "./dataset";
import { isEuropeLeague } from "./leagues";
import { FeatureKey, Metric, PlayerImpactProfile, TacticalReaction } from "./types";

export interface ReactionMultipliers {
  home: Partial<Record<Metric, number>>;
  away: Partial<Record<Metric, number>>;
  reactions: TacticalReaction[];
}

function mult(obj: Partial<Record<Metric, number>>, m: Metric, factor: number) {
  obj[m] = (obj[m] ?? 1) * factor;
}

function normClub(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const DERBY_PAIRS: Array<[string, string]> = [
  // Türkiye Süper Lig
  ["galatasaray", "fenerbahce"],
  ["galatasaray", "besiktas"],
  ["fenerbahce", "besiktas"],
  ["trabzonspor", "fenerbahce"],
  ["trabzonspor", "galatasaray"],
  ["trabzonspor", "besiktas"],
  ["goztepe", "altay"],
  // İngiltere
  ["arsenal", "tottenham"],
  ["arsenal", "chelsea"],
  ["chelsea", "tottenham"],
  ["liverpool", "everton"],
  ["liverpool", "manchester united"],
  ["manchester city", "manchester united"],
  ["newcastle", "sunderland"],
  ["crystal palace", "brighton"],
  ["west ham", "tottenham"],
  ["aston villa", "birmingham"],
  ["leeds", "manchester united"],
  // İspanya
  ["real madrid", "barcelona"],
  ["real madrid", "atletico madrid"],
  ["barcelona", "espanyol"],
  ["sevilla", "real betis"],
  ["athletic", "real sociedad"],
  ["valencia", "villarreal"],
  ["valencia", "levante"],
  // İtalya
  ["inter", "ac milan"],
  ["internazionale", "ac milan"],
  ["roma", "lazio"],
  ["juventus", "torino"],
  ["juventus", "inter"],
  ["juventus", "napoli"],
  ["juventus", "fiorentina"],
  ["genoa", "sampdoria"],
  // Almanya
  ["borussia dortmund", "schalke"],
  ["borussia dortmund", "bayern munich"],
  ["hamburg", "st pauli"],
  ["eintracht frankfurt", "mainz"],
  ["cologne", "monchengladbach"],
  ["koln", "monchengladbach"],
  ["union berlin", "hertha"],
  // Fransa
  ["paris saint germain", "marseille"],
  ["lyon", "saint etienne"],
  ["lens", "lille"],
  ["nice", "monaco"],
  ["nantes", "rennes"],
  // Portekiz & Hollanda
  ["benfica", "porto"],
  ["benfica", "sporting"],
  ["porto", "sporting"],
  ["braga", "guimaraes"],
  ["ajax", "feyenoord"],
  ["ajax", "psv"],
  ["feyenoord", "psv"],
];

function isDerbyMatch(homeName: string, awayName: string): boolean {
  const h = normClub(homeName);
  const a = normClub(awayName);
  return DERBY_PAIRS.some(
    ([x, y]) => (h.includes(x) && a.includes(y)) || (h.includes(y) && a.includes(x))
  );
}

/**
 * Takımın genel yüzdelik profilini (pct) o maçtaki Ev veya Deplasman performansına göre kaydırır.
 * En az 4 statlı iç/dış saha maçı varsa Ev/Deplasman kimlik farkını doğal şekilde yansıtır.
 */
function effectiveVenuePct(
  ds: Dataset,
  team: TeamInfo,
  isHome: boolean
): { pct: Partial<Record<FeatureKey, number>>; strongHomeShift: boolean; strongAwayDrop: boolean } {
  const base = { ...(ds.profiles.get(team.id)?.pct ?? {}) };
  const allStat = team.matches.filter((m) => m.sf && m.sa);
  const venueStat = allStat.filter((m) => m.isHome === isHome);
  const otherStat = allStat.filter((m) => m.isHome !== isHome);
  if (venueStat.length < 4 || allStat.length < 7) {
    return { pct: base, strongHomeShift: false, strongAwayDrop: false };
  }

  const avgOf = (list: typeof allStat, fn: (m: (typeof allStat)[number]) => number | undefined) => {
    const vals = list.map(fn).filter((v): v is number => v !== undefined && Number.isFinite(v));
    return vals.length >= 3 ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };

  const keys: Array<{ k: FeatureKey; fn: (m: (typeof allStat)[number]) => number | undefined }> = [
    { k: "possession", fn: (m) => m.sf?.possession },
    { k: "shotsFor", fn: (m) => m.sf?.shots },
    { k: "shotsAgainst", fn: (m) => m.sa?.shots },
    { k: "cornersFor", fn: (m) => m.sf?.corners },
    { k: "foulsCommitted", fn: (m) => m.sf?.fouls },
    { k: "foulsDrawn", fn: (m) => m.sa?.fouls },
    { k: "offsidesCommitted", fn: (m) => m.sf?.offsides },
    { k: "offsidesForced", fn: (m) => m.sa?.offsides },
  ];

  for (const { k, fn } of keys) {
    const allV = avgOf(allStat, fn);
    const venV = avgOf(venueStat, fn);
    if (allV && venV && allV > 0.2) {
      const rel = (venV - allV) / allV;
      const shift = Math.max(-16, Math.min(16, Math.round(rel * 42)));
      base[k] = Math.max(5, Math.min(95, (base[k] ?? 50) + shift));
    }
  }

  let strongHomeShift = false;
  let strongAwayDrop = false;
  if (otherStat.length >= 4) {
    const vShots = avgOf(venueStat, (m) => m.sf?.shots);
    const oShots = avgOf(otherStat, (m) => m.sf?.shots);
    const vCor = avgOf(venueStat, (m) => m.sf?.corners);
    const oCor = avgOf(otherStat, (m) => m.sf?.corners);
    if (isHome && vShots && oShots && vShots / oShots >= 1.24 && (!vCor || !oCor || vCor / oCor >= 1.15)) {
      strongHomeShift = true;
    }
    if (!isHome && vShots && oShots && vShots / oShots <= 0.78) {
      strongAwayDrop = true;
    }
  }

  return { pct: base, strongHomeShift, strongAwayDrop };
}

/**
 * İki takımın oyun tarzlarının çarpışmasından doğan taktiksel reaksiyonları
 * (Ev/Dep stil kayması, Fikstür Yorgunluğu, Derbi, İY Tempo, Ofsayt, Pres, Korner, Açık/Kilitli Oyun, Hakem)
 * ve eksik/yedek kilit oyuncuların pazarlara etkisini hesaplar.
 */
export function computeReactionsAndPlayerImpact(
  ds: Dataset,
  H: TeamInfo,
  A: TeamInfo,
  homePlayers: PlayerImpactProfile[],
  awayPlayers: PlayerImpactProfile[],
  refCtx?: { name: string; foulsFactor: number; yellowFactor: number; avgFouls?: number; avgYellow?: number },
  matchTs?: number
): ReactionMultipliers {
  // 0) EV / DEPLASMAN STİL KAYMASI (Ev sahibi ev kimliğiyle, deplasman dış saha kimliğiyle değerlendirilir)
  const hVen = effectiveVenuePct(ds, H, true);
  const aVen = effectiveVenuePct(ds, A, false);
  const hp = hVen.pct;
  const ap = aVen.pct;
  const home: Partial<Record<Metric, number>> = {};
  const away: Partial<Record<Metric, number>> = {};
  const reactions: TacticalReaction[] = [];

  if (hVen.strongHomeShift) {
    mult(home, "shots", 1.05);
    mult(home, "corners", 1.05);
    reactions.push({
      id: "venue-shift-home",
      title: `${H.name} İç Saha Baskı Kayması`,
      target: "home",
      metric: "shots",
      multiplier: 1.05,
      explanation: `${H.name} evinde deplasmana göre belirgin şekilde daha baskılı ve yüksek şut/korner hacmiyle oynuyor (iç saha stil kayması).`,
    });
  }
  if (aVen.strongAwayDrop) {
    mult(away, "shots", 0.94);
    reactions.push({
      id: "venue-shift-away",
      title: `${A.name} Deplasman Savunma Kayması`,
      target: "away",
      metric: "shots",
      multiplier: 0.94,
      explanation: `${A.name} deplasmanda evindeki oyuna kıyasla belirgin şekilde geride bekleyip daha az şut üretiyor.`,
    });
  }

  // 1) OFSAYT TUZAĞI ÇARPIŞMASI
  const checkOffsideTrap = (
    attacker: TeamInfo,
    defender: TeamInfo,
    attPct: typeof hp,
    defPct: typeof hp,
    side: "home" | "away"
  ) => {
    const trap = defPct.offsidesForced ?? 50;
    const direct = attPct.directness ?? 50;
    const attOff = attPct.offsidesCommitted ?? 50;
    if (trap >= 72) {
      const bonus = direct >= 60 || attOff >= 60 ? 1.14 : 1.08;
      mult(side === "home" ? home : away, "offsides", bonus);
      reactions.push({
        id: `offside-trap-${side}`,
        title: `${defender.name} Ofsayt Tuzağı Etkisi`,
        target: side,
        metric: "offsides",
        multiplier: bonus,
        explanation:
          attOff < 45
            ? `${attacker.name} normalde az ofsayta düşen bir takım (%${attOff} dilim) olsa da, ${defender.name} ofsayt tuzağında üst dilimde (%${trap}). Yüksek savunma hattı ${attacker.name}'in ofsayt sayısını normal ortalamasının üstüne çeker.`
            : `${defender.name} yüksek savunma hattıyla rakiplerini sık ofsayta düşürüyor (%${trap} dilim). ${attacker.name}'in dikine hücumları (%${direct}) bu tuzağa sık yakalanma riski taşıyor.`,
      });
    }
  };
  checkOffsideTrap(H, A, hp, ap, "home");
  checkOffsideTrap(A, H, ap, hp, "away");

  // 2) TOPA SAHİP OLMA + FAUL ALAN TAKIM vs YOĞUN PRES / SERT OYUN (FAUL & KART)
  const checkFoulPress = (
    fouler: TeamInfo,
    carrier: TeamInfo,
    fPct: typeof hp,
    cPct: typeof hp,
    side: "home" | "away"
  ) => {
    const poss = cPct.possession ?? 50;
    const drawn = cPct.foulsDrawn ?? 50;
    const press = fPct.press ?? 50;
    const rough = fPct.foulsCommitted ?? 50;
    if ((poss >= 66 || drawn >= 70) && (press >= 60 || rough >= 62)) {
      const fMult = 1.07;
      const yMult = 1.08;
      mult(side === "home" ? home : away, "fouls", fMult);
      mult(side === "home" ? home : away, "yellow", yMult);
      reactions.push({
        id: `foul-press-${side}`,
        title: `${fouler.name} Pres & Faul Baskısı`,
        target: side,
        metric: "fouls",
        multiplier: fMult,
        explanation: `${carrier.name} topu ayağında tutan (%${poss}) ve çok faul alan (%${drawn}) bir ekip. ${fouler.name}'in ön alan baskısı (%${press}) ve sertlik seviyesi (%${rough}) faul ve sarı kart sayısını yukarı çekiyor.`,
      });
    }
  };
  checkFoulPress(H, A, hp, ap, "home");
  checkFoulPress(A, H, ap, hp, "away");

  // 3) KAPALI SAVUNMA (DÜŞÜK BLOK) vs KANAT / KORNER BASKISI
  const checkCornerSiege = (
    attacker: TeamInfo,
    defender: TeamInfo,
    attPct: typeof hp,
    defPct: typeof hp,
    side: "home" | "away"
  ) => {
    const attPoss = attPct.possession ?? 50;
    const attCor = attPct.cornersFor ?? 50;
    const defPoss = defPct.possession ?? 50;
    if (attPoss >= 65 && attCor >= 65 && defPoss <= 42) {
      const cMult = 1.09;
      mult(side === "home" ? home : away, "corners", cMult);
      mult(side === "home" ? home : away, "shots", 1.05);
      reactions.push({
        id: `corner-siege-${side}`,
        title: `${attacker.name} Abluka & Korner Baskısı`,
        target: side,
        metric: "corners",
        multiplier: cMult,
        explanation: `${defender.name} topu rakibe bırakıp derinde bekleyen bir profil (%${defPoss} topa sahip olma). ${attacker.name}'in topa hakim (%${attPoss}) ve kanat/korner ağırlıklı (%${attCor}) oyunu korner sayısını artırır.`,
      });
    }
  };
  checkCornerSiege(H, A, hp, ap, "home");
  checkCornerSiege(A, H, ap, hp, "away");

  // 4) AÇIK OYUN / GEÇİŞ HÜCUMU ÇARPIŞMASI (Yüksek Tempo → Gol, KG Var, Şut Üst)
  const hShF = hp.shotsFor ?? 50;
  const aShF = ap.shotsFor ?? 50;
  const hShA = hp.shotsAgainst ?? 50;
  const aShA = ap.shotsAgainst ?? 50;
  const hDir = hp.directness ?? 50;
  const aDir = ap.directness ?? 50;
  if ((hShF >= 64 && aShF >= 64) || (hShA >= 65 && aShA >= 65) || (hDir >= 68 && aDir >= 68)) {
    mult(home, "goals", 1.05);
    mult(away, "goals", 1.05);
    mult(home, "shots", 1.06);
    mult(away, "shots", 1.06);
    mult(home, "sot", 1.05);
    mult(away, "sot", 1.05);
    reactions.push({
      id: "open-game-goals",
      title: "Açık Oyun & Yüksek Tempo Çarpışması",
      target: "both",
      metric: "goals",
      multiplier: 1.06,
      explanation: `İki takım da bu sahadaki kimlikleriyle yüksek şut/geçiş temposuyla oynuyor (${H.name} şut %${hShF}, ${A.name} şut %${aShF}). Karşılıklı pozisyon, Toplam Gol Üst ve KG Var ihtimali yükselir.`,
    });
    reactions.push({
      id: "open-game-shots",
      title: "Yüksek Şut Temposu Çarpışması",
      target: "both",
      metric: "shots",
      multiplier: 1.06,
      explanation: `İki açık oyun profilinin çarpışması toplam şut ve isabetli şut hacmini lig ortalamasının üstüne çeker.`,
    });
  }

  // 5) KİLİTLİ SAVUNMA / KONTROLLÜ TEMPO ÇARPIŞMASI (Düşük Pozisyon → Gol/Şut Alt)
  if (hShA <= 35 && aShA <= 35) {
    mult(home, "goals", 0.94);
    mult(away, "goals", 0.94);
    mult(home, "shots", 0.94);
    mult(away, "shots", 0.94);
    reactions.push({
      id: "locked-defense-goals",
      title: "Kilitli Savunma & Kontrollü Tempo",
      target: "both",
      metric: "goals",
      multiplier: 0.94,
      explanation: `Hem ${H.name} (rakibe şut %${hShA} dilim) hem ${A.name} (%${aShA}) ceza sahasını iyi kapatıyor. Düşük pozisyonlu, Gol Alt eğilimli maç profili.`,
    });
    reactions.push({
      id: "locked-defense-shots",
      title: "Kilitli Savunma (Düşük Şut Hacmi)",
      target: "both",
      metric: "shots",
      multiplier: 0.94,
      explanation: `İki takım da rakibine çok az şut izni veriyor (%${hShA} ve %${aShA}). Toplam Şut Alt ve İsabetli Şut Alt senaryosu güçlü.`,
    });
  }

  // 5b) TAKIM BAZLI ŞUT BOMBARDIMANI & ŞUT KİLİDİ ÇARPIŞMASI (Normal Şut + İsabetli Şut)
  const checkShotMatchup = (
    attacker: TeamInfo,
    defender: TeamInfo,
    attPct: typeof hp,
    defPct: typeof hp,
    side: "home" | "away"
  ) => {
    const attSh = attPct.shotsFor ?? 50;
    const attPoss = attPct.possession ?? 50;
    const defShA = defPct.shotsAgainst ?? 50;
    const defPoss = defPct.possession ?? 50;
    const bucket = side === "home" ? home : away;

    if ((attSh >= 65 || (attSh >= 58 && attPoss >= 65)) && defShA >= 65) {
      const sMult = attSh >= 72 && defShA >= 72 ? 1.1 : 1.07;
      mult(bucket, "shots", sMult);
      mult(bucket, "sot", 1 + (sMult - 1) * 0.85);
      reactions.push({
        id: `shot-bombardment-${side}`,
        title: `${attacker.name} Şut Bombardmanı Çarpışması`,
        target: side,
        metric: "shots",
        multiplier: sMult,
        explanation: `${attacker.name} bu sahada yüksek şut hacmiyle oynuyor (%${attSh} dilim), ${defender.name} ise rakiplerine çok şut veriyor (%${defShA}). ${attacker.name} Şut Üst ve İsabetli Şut Üst potansiyeli yüksek.`,
      });
    } else if (attSh <= 38 && (defShA <= 35 || defPoss >= 68)) {
      const sMult = 0.91;
      mult(bucket, "shots", sMult);
      mult(bucket, "sot", 0.92);
      reactions.push({
        id: `shot-wall-${side}`,
        title: `${defender.name} Şut Kilidi (Düşük Şut Baskısı)`,
        target: side,
        metric: "shots",
        multiplier: sMult,
        explanation: `${attacker.name} şut üretiminde alt dilimde (%${attSh}) ve ${defender.name} rakibine şut vermeyen / topu vermeyen (%${defShA} şut izni, %${defPoss} topa sahip olma) bir ekip. ${attacker.name} Şut Alt senaryosu öne çıkıyor.`,
      });
    }
  };
  checkShotMatchup(H, A, hp, ap, "home");
  checkShotMatchup(A, H, ap, hp, "away");

  // 6) AVRUPA KUPASI / 72 SAAT FİKSTÜR YORGUNLUĞU (NBA B2B'nin Futbol Karşılığı)
  if (matchTs) {
    const lastBefore = (t: TeamInfo) => {
      for (let i = t.matches.length - 1; i >= 0; i--) {
        if (t.matches[i].ts < matchTs - 6 * 3600000) return t.matches[i];
      }
      return null;
    };
    const hLast = lastBefore(H);
    const aLast = lastBefore(A);
    const hRest = hLast ? (matchTs - hLast.ts) / 86400000 : 99;
    const aRest = aLast ? (matchTs - aLast.ts) / 86400000 : 99;

    const checkFatigue = (
      tired: TeamInfo,
      fresh: TeamInfo,
      tiredRest: number,
      freshRest: number,
      lastMatch: ReturnType<typeof lastBefore>,
      tiredSide: "home" | "away"
    ) => {
      const wasEuro = lastMatch ? isEuropeLeague(lastMatch.leagueId) : false;
      if (tiredRest <= 3.6 && (freshRest >= 5.2 || (wasEuro && freshRest - tiredRest >= 1.5))) {
        const tiredBucket = tiredSide === "home" ? home : away;
        const freshBucket = tiredSide === "home" ? away : home;
        const freshSide = tiredSide === "home" ? "away" : "home";
        mult(tiredBucket, "fouls", 1.07);
        mult(tiredBucket, "yellow", 1.08);
        mult(freshBucket, "shots", 1.06);
        mult(freshBucket, "corners", 1.07);
        const tag = wasEuro ? "Avrupa Kupası dönüşü" : "sıkışık fikstür";
        reactions.push({
          id: `fatigue-foul-${tiredSide}`,
          title: `${tired.name} Fikstür Yorgunluğu (${tiredRest.toFixed(1)} gün)`,
          target: tiredSide,
          metric: "fouls",
          multiplier: 1.07,
          explanation: `${tired.name} ${tag} sadece ${tiredRest.toFixed(1)} gün dinlenmeyle çıkıyor (${fresh.name} ${Math.min(14, freshRest).toFixed(1)} gün dinlendi). Yorgun bacaklar faul/kart sayısını artırırken ${fresh.name}'in şut ve korner baskısını yükseltir.`,
        });
        reactions.push({
          id: `fatigue-press-${freshSide}`,
          title: `${fresh.name} Dinlenmiş Kadro Baskısı`,
          target: freshSide,
          metric: "corners",
          multiplier: 1.07,
          explanation: `${tired.name}'in ${tiredRest.toFixed(1)} günlük kısa dinlenme süresine karşı ${fresh.name} daha taze kadroyla şut ve korner üstünlüğü kurmaya yatkın.`,
        });
      }
    };
    checkFatigue(H, A, hRest, aRest, hLast, "home");
    checkFatigue(A, H, aRest, hRest, aLast, "away");
  }

  // 7) DERBİ & YÜKSEK GERİLİM ÇARPANI (Faul & Sarı Kart)
  if (isDerbyMatch(H.name, A.name)) {
    mult(home, "fouls", 1.09);
    mult(away, "fouls", 1.09);
    mult(home, "yellow", 1.13);
    mult(away, "yellow", 1.13);
    reactions.push({
      id: "derby-tension",
      title: "Derbi & Yüksek Gerilim Çarpışması",
      target: "both",
      metric: "yellow",
      multiplier: 1.13,
      explanation: `${H.name} - ${A.name} derbi/yüksek gerilimli rekabet maçı. Normal lig ortalamalarının üstünde ikili mücadele, faul ve sarı kart çıkma eğilimi çok yüksektir.`,
    });
    reactions.push({
      id: "derby-fouls",
      title: "Derbi Sertlik & Faul Etkisi",
      target: "both",
      metric: "fouls",
      multiplier: 1.09,
      explanation: `Derbi atmosferi ve yüksek tansiyon maçtaki toplam faul sayısını yukarı çeker.`,
    });
  }

  // 8) İLK YARI TEMPO ÇARPIŞMASI (Hızlı Başlayan vs Geç Açılan Takımlar)
  const htStats = (t: TeamInfo, isHome: boolean) => {
    const allHt = t.matches.filter((m) => m.htf !== null && m.hta !== null);
    const venHt = allHt.filter((m) => m.isHome === isHome);
    const list = venHt.length >= 4 ? venHt : allHt;
    if (list.length < 5) return null;
    const totals = list.map((m) => (m.htf ?? 0) + (m.hta ?? 0));
    const avg = totals.reduce((a, b) => a + b, 0) / totals.length;
    const over05 = totals.filter((v) => v >= 1).length / totals.length;
    return { n: list.length, avg, over05 };
  };
  const hHt = htStats(H, true);
  const aHt = htStats(A, false);
  if (hHt && aHt) {
    const combAvg = (hHt.avg + aHt.avg) / 2;
    if (hHt.over05 >= 0.72 && aHt.over05 >= 0.72 && combAvg >= 1.45) {
      mult(home, "htGoals", 1.08);
      mult(away, "htGoals", 1.08);
      reactions.push({
        id: "ht-fast-start",
        title: "Hızlı Başlayan İlk Yarı Çarpışması",
        target: "both",
        metric: "htGoals",
        multiplier: 1.08,
        explanation: `İki takım da ilk 45 dakikada çok hareketli (${H.name} İY gol %${Math.round(hHt.over05 * 100)}, ${A.name} %${Math.round(aHt.over05 * 100)}, ort. ${combAvg.toFixed(2)} İY gol). İlk Yarı Gol Üst senaryosu güçlü.`,
      });
    } else if (hHt.over05 <= 0.5 && aHt.over05 <= 0.5 && combAvg <= 0.95) {
      mult(home, "htGoals", 0.9);
      mult(away, "htGoals", 0.9);
      reactions.push({
        id: "ht-slow-start",
        title: "Kilitli İlk Yarı (Geç Açılan Maç)",
        target: "both",
        metric: "htGoals",
        multiplier: 0.9,
        explanation: `Her iki takımın da ilk yarıları genelde golsüz/kontrollü geçiyor (${H.name} İY gol %${Math.round(hHt.over05 * 100)}, ${A.name} %${Math.round(aHt.over05 * 100)}). İlk Yarı Alt profili belirgin.`,
      });
    }
  }

  // 9) HAKEM ETKİSİ × OYUN SERTLİĞİ (Faul & Kart)
  const hRough = Math.max(hp.foulsCommitted ?? 50, hp.press ?? 50);
  const aRough = Math.max(ap.foulsCommitted ?? 50, ap.press ?? 50);
  if (refCtx) {
    // 9a) Düdüğü bol hakem → Faul Üst etkisi (yüksek faullü hakem doğrudan faule ek ivme verir)
    if (refCtx.foulsFactor >= 1.11 || (refCtx.foulsFactor >= 1.07 && (hRough >= 58 || aRough >= 58))) {
      const fMult = refCtx.foulsFactor >= 1.13 ? 1.08 : 1.06;
      mult(home, "fouls", fMult);
      mult(away, "fouls", fMult);
      reactions.push({
        id: "ref-foul-high",
        title: `Düdüğü Bol Hakem (${refCtx.name}) → Faul Artışı`,
        target: "both",
        metric: "fouls",
        multiplier: fMult,
        explanation: `Hakem ${refCtx.name} lig ortalamasının üzerinde faul çalıyor (faul x${refCtx.foulsFactor.toFixed(2)}${refCtx.avgFouls ? `, ort. ${refCtx.avgFouls} faul/maç` : ""}) — Faul Üst beklentisi ve güveni güçleniyor.`,
      });
    } else if (refCtx.foulsFactor <= 0.92 && hRough <= 66 && aRough <= 66) {
      // 9b) Oyunu oynatan / az düdük çalan hakem → Faul Alt etkisi
      const fMult = refCtx.foulsFactor <= 0.88 ? 0.93 : 0.95;
      mult(home, "fouls", fMult);
      mult(away, "fouls", fMult);
      reactions.push({
        id: "ref-foul-low",
        title: `Akıcı Hakem (${refCtx.name}) → Faul Düşüşü`,
        target: "both",
        metric: "fouls",
        multiplier: fMult,
        explanation: `Hakem ${refCtx.name} oyunu fazla kesmiyor (faul x${refCtx.foulsFactor.toFixed(2)}${refCtx.avgFouls ? `, ort. ${refCtx.avgFouls} faul/maç` : ""}) — Faul Alt beklentisi ve güveni güçleniyor.`,
      });
    }

    // 9c) Sert hakem × sert takım → Sarı Kart Üst
    if ((refCtx.yellowFactor >= 1.12 || refCtx.foulsFactor >= 1.10) && (hRough >= 62 || aRough >= 62)) {
      const cMult = 1.08;
      mult(home, "yellow", cMult);
      mult(away, "yellow", cMult);
      reactions.push({
        id: "ref-card-clash",
        title: `Sert Hakem (${refCtx.name}) × Sert Oyun`,
        target: "both",
        metric: "yellow",
        multiplier: cMult,
        explanation: `Hakem ${refCtx.name} kart/faul eşiği yüksek (kart x${refCtx.yellowFactor.toFixed(2)}, faul x${refCtx.foulsFactor.toFixed(2)}) ve takımların sertlik profili yüksek — Sarı Kart Üst potansiyeli artıyor.`,
      });
    }
  }

  // 10) KAPALI SAVUNMAYI AÇAMAMA → UZAKTAN & BLOKLANAN ŞUT PARADOKSU (Normal Şut ↑, Korner ↑, İsabetli Şut ↓)
  const hasRx = (prefix: string) => reactions.some((r) => r.id.startsWith(prefix));
  const checkLowBlockLongShots = (
    attacker: TeamInfo,
    defender: TeamInfo,
    attPct: typeof hp,
    defPct: typeof hp,
    side: "home" | "away"
  ) => {
    const attPoss = attPct.possession ?? 50;
    const attStr = attPct.strength ?? 50;
    const defPoss = defPct.possession ?? 50;
    const defShA = defPct.shotsAgainst ?? 50;
    if (attPoss >= 63 && attStr >= 56 && defPoss <= 43 && defShA <= 55) {
      const bucket = side === "home" ? home : away;
      mult(bucket, "shots", 1.08);
      if (!hasRx(`corner-siege-${side}`)) mult(bucket, "corners", 1.07);
      mult(bucket, "sot", 0.92);
      reactions.push({
        id: `lowblock-shots-${side}`,
        title: `${attacker.name} Uzaktan & Bloklu Şut Ablukası`,
        target: side,
        metric: "shots",
        multiplier: 1.08,
        explanation: `${defender.name} düşük blokta kapanıp topu bırakıyor (%${defPoss}). ${attacker.name} (%${attPoss} topla oynama) kapalı savunmayı açamadıkça uzaktan ve defansa çarpan bloklu şutlar (hepsi Normal Şut sayılır) ile kornerleri artırır.`,
      });
      reactions.push({
        id: `lowblock-sot-${side}`,
        title: `${defender.name} Düşük Blok — İsabetli Şut Kilidi`,
        target: side,
        metric: "sot",
        multiplier: 0.92,
        explanation: `${defender.name} ceza sahası içinde yoğun blok yaptığı için ${attacker.name}'in şutları yüksek hacimli olsa da kaleyi bulma oranı (İsabetli Şut) baskılanır.`,
      });
    }
  };
  checkLowBlockLongShots(H, A, hp, ap, "home");
  checkLowBlockLongShots(A, H, ap, hp, "away");

  // 11) YÜKSEK HAT × KONTRA ATAK OFSAYTI & TAKTİKSEL SARI KART
  const checkCounterOffsideAndCards = (
    dom: TeamInfo,
    cnt: TeamInfo,
    domPct: typeof hp,
    cntPct: typeof hp,
    domSide: "home" | "away",
    cntSide: "home" | "away"
  ) => {
    const domPoss = domPct.possession ?? 50;
    const domPress = domPct.press ?? 50;
    const cntPoss = cntPct.possession ?? 50;
    const cntDir = cntPct.directness ?? 50;
    const cntOff = cntPct.offsidesCommitted ?? 50;
    if (domPoss >= 63 && domPress >= 56 && cntPoss <= 45 && (cntDir >= 58 || cntOff >= 55)) {
      const domBucket = domSide === "home" ? home : away;
      const cntBucket = cntSide === "home" ? home : away;
      if (!hasRx(`offside-trap-${cntSide}`) && domPoss >= 68 && domPress >= 65 && cntPoss <= 42 && cntDir >= 65 && cntOff >= 60) {
        mult(cntBucket, "offsides", 1.07);
        reactions.push({
          id: `counter-offside-${cntSide}`,
          title: `${cnt.name} Kontra Atak Ofsayt Riski`,
          target: cntSide,
          metric: "offsides",
          multiplier: 1.07,
          explanation: `${dom.name} topa %${domPoss} hakim olup çok önde konumlanıyor. ${cnt.name}'in savunma arkasına attığı dikine kontra topları (%${cntDir} dikine, %${cntOff} ofsayt) ofsayt riskini belirgin artırır.`,
        });
      }
      mult(domBucket, "yellow", 1.09);
      reactions.push({
        id: `counter-card-${domSide}`,
        title: `${dom.name} Kontra Kesme (Taktiksel Kart)`,
        target: domSide,
        metric: "yellow",
        multiplier: 1.09,
        explanation: `${dom.name} önde yakalandığında ${cnt.name}'in hızlı geçişlerini orta sahada taktiksel faullerle kesmek zorunda kalır — Sarı Kart Üst potansiyeli yükselir.`,
      });
    }
  };
  checkCounterOffsideAndCards(H, A, hp, ap, "home", "away");
  checkCounterOffsideAndCards(A, H, ap, hp, "away", "home");

  // 12) ŞUT KALİTESİ / İSABET ORANI (sot / shots) — Uzaktan Şutçu vs Klinik Bitirici
  const calcSotRatio = (t: TeamInfo) => {
    let sh = 0;
    let st = 0;
    let n = 0;
    for (const m of t.matches) {
      if (m.sf?.shots && m.sf?.sot !== undefined && m.sf.shots > 0) {
        sh += m.sf.shots;
        st += m.sf.sot;
        n++;
      }
    }
    return n >= 6 && sh >= 30 ? st / sh : null;
  };
  const checkShotQuality = (
    att: TeamInfo,
    defPct: typeof hp,
    attPct: typeof hp,
    side: "home" | "away"
  ) => {
    const ratio = calcSotRatio(att);
    if (ratio === null) return;
    const bucket = side === "home" ? home : away;
    if (ratio <= 0.305 && (attPct.shotsFor ?? 50) >= 58) {
      mult(bucket, "shots", 1.05);
      mult(bucket, "sot", 0.94);
      reactions.push({
        id: `longshot-volume-${side}`,
        title: `${att.name} Uzaktan/Yüksek Hacimli Şut Profili`,
        target: side,
        metric: "shots",
        multiplier: 1.05,
        explanation: `${att.name} çok şut deniyor ama isabet oranı düşük (%${Math.round(ratio * 100)} — uzaktan/bloklanan şut ağırlıklı). Normal Şut Üst için güçlü, İsabetli Şut için temkinli profil.`,
      });
    } else if (ratio >= 0.395 && (defPct.shotsAgainst ?? 50) >= 52) {
      mult(bucket, "sot", 1.07);
      reactions.push({
        id: `clinical-sot-${side}`,
        title: `${att.name} Klinik Bitirici (Yüksek İsabet)`,
        target: side,
        metric: "sot",
        multiplier: 1.07,
        explanation: `${att.name} şutlarını yüksek isabet oranıyla (%${Math.round(ratio * 100)}) çerçeveye gönderiyor — İsabetli Şut Üst için verimli eşleşme.`,
      });
    }
  };
  checkShotQuality(H, ap, hp, "home");
  checkShotQuality(A, hp, ap, "away");

  // 13) İNATÇI İLK YARI SAVUNMASI × FAVORİ PANİK ABLUKASI (Game State)
  const htConcededAvg = (t: TeamInfo) => {
    const vals = t.matches.filter((m) => m.hta !== null).map((m) => m.hta as number);
    return vals.length >= 5 ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const checkStubbornHt = (
    fav: TeamInfo,
    dog: TeamInfo,
    favPct: typeof hp,
    dogPct: typeof hp,
    favSide: "home" | "away"
  ) => {
    const strDiff = (favPct.strength ?? 50) - (dogPct.strength ?? 50);
    const dogHtConc = htConcededAvg(dog);
    if (strDiff >= 24 && (favPct.possession ?? 50) >= 58 && (dogPct.possession ?? 50) <= 47 && dogHtConc !== null && dogHtConc <= 0.48) {
      const favBucket = favSide === "home" ? home : away;
      mult(favBucket, "corners", 1.07);
      mult(favBucket, "shots", 1.05);
      mult(home, "htGoals", 0.93);
      mult(away, "htGoals", 0.93);
      reactions.push({
        id: `stubborn-ht-siege-${favSide}`,
        title: `${fav.name} Geç Çözülme / Panik Ablukası`,
        target: favSide,
        metric: "corners",
        multiplier: 1.07,
        explanation: `${dog.name} ilk yarıları çok iyi kilitliyor (ort. ${dogHtConc.toFixed(2)} İY gol yiyor). Skor 0-0 uzadıkça ${fav.name} 2. yarıda yoğun korner ve şut ablukasına girer.`,
      });
      reactions.push({
        id: `stubborn-ht-under`,
        title: `${dog.name} İnatçı İlk Yarı Savunması`,
        target: "both",
        metric: "htGoals",
        multiplier: 0.93,
        explanation: `${dog.name} ilk 45 dakikada çok az gol yiyor (ort. ${dogHtConc.toFixed(2)}). İlk yarı kilitli başlayabilir.`,
      });
    }
  };
  checkStubbornHt(H, A, hp, ap, "home");
  checkStubbornHt(A, H, ap, hp, "away");

  // 14) ELİT PAS İSABETİ × SABIRSIZ PRES (Faul & Kart Asimetrisi)
  const checkPassPress = (
    presser: TeamInfo,
    passer: TeamInfo,
    pPct: typeof hp,
    cPct: typeof hp,
    pSide: "home" | "away"
  ) => {
    if (hasRx(`foul-press-${pSide}`)) return;
    const passAcc = cPct.passAcc ?? 50;
    const poss = cPct.possession ?? 50;
    const press = pPct.press ?? 50;
    if (passAcc >= 72 && poss >= 60 && press >= 66) {
      const bucket = pSide === "home" ? home : away;
      mult(bucket, "fouls", 1.07);
      mult(bucket, "yellow", 1.08);
      reactions.push({
        id: `pass-press-foul-${pSide}`,
        title: `${passer.name} Pas Çemberi × ${presser.name} Presi`,
        target: pSide,
        metric: "yellow",
        multiplier: 1.08,
        explanation: `${passer.name} elit pas isabetiyle (%${passAcc} dilim) top çevirirken ${presser.name}'in sabırsız presi (%${press}) geç müdahalelere, faul ve sarı kartlara yol açar.`,
      });
    }
  };
  checkPassPress(H, A, hp, ap, "home");
  checkPassPress(A, H, ap, hp, "away");

  // 15) İKİNCİ YARI ÇÖZÜLME / GEÇ GOL PROFİLİ
  const secondHalfProfile = (t: TeamInfo) => {
    const valid = t.matches.filter((m) => m.htf !== null && m.hta !== null);
    if (valid.length < 6) return null;
    let tot2H = 0;
    let totAll = 0;
    for (const m of valid) {
      const g2 = Math.max(0, m.gf - (m.htf as number)) + Math.max(0, m.ga - (m.hta as number));
      tot2H += g2;
      totAll += m.gf + m.ga;
    }
    return { shAvg: tot2H / valid.length, shShare: totAll > 0 ? tot2H / totAll : 0.5 };
  };
  const h2H = secondHalfProfile(H);
  const a2H = secondHalfProfile(A);
  if (h2H && a2H && h2H.shAvg >= 1.75 && a2H.shAvg >= 1.75 && (h2H.shShare + a2H.shShare) / 2 >= 0.58) {
    mult(home, "goals", 1.05);
    mult(away, "goals", 1.05);
    reactions.push({
      id: "late-goals-surge",
      title: "İkinci Yarı Çözülme & Geç Gol Profili",
      target: "both",
      metric: "goals",
      multiplier: 1.06,
      explanation: `Her iki takımın maçlarında da gollerin büyük kısmı 2. yarıda geliyor (${H.name} ort. ${h2H.shAvg.toFixed(2)}, ${A.name} ort. ${a2H.shAvg.toFixed(2)} 2. yarı golü). Maç sonuna doğru açılma ve Gol Üst ihtimali yüksek.`,
    });
  }

  // 16) OYUNCU BAZLI EKSİK ETKİSİ (Kullanıcının "Eksik / Yedek" işaretlediği oyuncular)
  const applyMissingPlayers = (
    team: TeamInfo,
    opp: TeamInfo,
    players: PlayerImpactProfile[],
    teamSide: "home" | "away"
  ) => {
    const missing = players.filter((p) => p.missing);
    if (!missing.length) return;
    const teamBucket = teamSide === "home" ? home : away;
    const oppBucket = teamSide === "home" ? away : home;

    const totalFc = players.reduce((s, p) => s + p.foulsCommittedPg, 0) || 10;
    const totalFs = players.reduce((s, p) => s + p.foulsSufferedPg, 0) || 10;
    const totalSh = players.reduce((s, p) => s + p.shotsPg, 0) || 12;
    const totalYc = players.reduce((s, p) => s + p.yellowPg, 0) || 2;

    let dropFc = 0;
    let dropFs = 0;
    let dropSh = 0;
    let dropYc = 0;
    for (const p of missing) {
      // Yerine ortalama bir yedek girdiği için ham payın ~%55'i kadar net etki uygulanır
      dropFc += (p.foulsCommittedPg / totalFc) * 0.55;
      dropFs += (p.foulsSufferedPg / totalFs) * 0.55;
      dropSh += (p.shotsPg / totalSh) * 0.55;
      dropYc += (p.yellowPg / totalYc) * 0.55;
    }

    const clamp = (d: number) => Math.max(0.75, 1 - Math.min(0.25, d));
    const names = missing.map((m) => m.name).join(", ");

    if (dropSh >= 0.05) {
      const m = clamp(dropSh);
      mult(teamBucket, "shots", m);
      mult(teamBucket, "sot", m);
      mult(teamBucket, "goals", Math.max(0.82, 1 - dropSh * 0.8));
      reactions.push({
        id: `missing-att-${teamSide}`,
        title: `${team.name} Eksik Hücum Etkisi`,
        target: teamSide,
        metric: "shots",
        multiplier: Math.round(m * 100) / 100,
        explanation: `${names} eksik işaretlendi; ${team.name}'in şut ve gol beklentisi aşağı çekildi.`,
      });
    }
    if (dropFs >= 0.06) {
      const m = clamp(dropFs);
      mult(oppBucket, "fouls", m);
      mult(oppBucket, "yellow", Math.max(0.84, 1 - dropFs * 0.7));
      reactions.push({
        id: `missing-drawn-${teamSide}`,
        title: `${team.name} Faul Alan Oyuncu Eksik`,
        target: teamSide === "home" ? "away" : "home",
        metric: "fouls",
        multiplier: Math.round(m * 100) / 100,
        explanation: `${team.name}'de sık faul alan ${names} oynamadığı için ${opp.name}'in faul ve kart beklentisi düşürüldü.`,
      });
    }
    if (dropFc >= 0.06 || dropYc >= 0.08) {
      const m = clamp(dropFc);
      mult(teamBucket, "fouls", m);
      mult(teamBucket, "yellow", clamp(dropYc));
    }
  };

  applyMissingPlayers(H, A, homePlayers, "home");
  applyMissingPlayers(A, H, awayPlayers, "away");

  return { home, away, reactions };
}
