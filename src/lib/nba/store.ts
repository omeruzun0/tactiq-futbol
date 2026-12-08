import fs from "fs";
import path from "path";
import zlib from "zlib";
import { BasketLeague, NbaStoreData } from "./types";

const DATA_DIR = path.join(process.cwd(), "data");

type G = typeof globalThis & { __basketStores?: Partial<Record<BasketLeague, NbaStoreData>> };
const g = globalThis as G;
if (!g.__basketStores) g.__basketStores = {};

/** NBA: Ekim-Aralık için yıl+1 (2026-27 = 2027); EuroLeague: başlangıç yılı (2026-27 = 2026) */
export function currentBasketSeason(league: BasketLeague = "nba", now = new Date()): number {
  if (league === "euroleague") {
    return now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
  }
  return now.getMonth() >= 9 ? now.getFullYear() + 1 : now.getFullYear();
}

export const currentNbaSeason = (now = new Date()) => currentBasketSeason("nba", now);

function storePaths(league: BasketLeague) {
  return {
    storeFile: path.join(DATA_DIR, league === "euroleague" ? "euroleague-store.json" : "nba-store.json"),
    seedFile: path.join(
      process.cwd(),
      "src",
      "data",
      league === "euroleague" ? "euroleague-seed.json.gz" : "nba-seed.json.gz"
    ),
  };
}

export function loadNbaStore(league: BasketLeague = "nba"): NbaStoreData {
  if (g.__basketStores![league]) return g.__basketStores![league]!;
  const season = currentBasketSeason(league);
  const { storeFile, seedFile } = storePaths(league);
  let data: NbaStoreData = { version: 1, season, games: {}, updatedAt: 0 };
  try {
    if (fs.existsSync(storeFile)) {
      const parsed = JSON.parse(fs.readFileSync(storeFile, "utf8")) as NbaStoreData;
      if (parsed.season === season) data = parsed;
    } else if (fs.existsSync(seedFile)) {
      const raw = zlib.gunzipSync(fs.readFileSync(seedFile)).toString("utf8");
      const parsed = JSON.parse(raw) as NbaStoreData;
      if (parsed.season === season) data = parsed;
    }
  } catch {
    // sıfırdan başla
  }
  g.__basketStores![league] = data;
  return data;
}

export function saveNbaStore(data: NbaStoreData, league: BasketLeague = "nba") {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  data.updatedAt = Date.now();
  g.__basketStores![league] = data;
  const { storeFile } = storePaths(league);
  const tmp = storeFile + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, storeFile);
}
