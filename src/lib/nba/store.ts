import fs from "fs";
import path from "path";
import zlib from "zlib";
import { NbaStoreData } from "./types";

const DATA_DIR = path.join(process.cwd(), "data");
const STORE_FILE = path.join(DATA_DIR, "nba-store.json");
const SEED_FILE = path.join(process.cwd(), "src", "data", "nba-seed.json.gz");

type G = typeof globalThis & { __nbaStore?: NbaStoreData };
const g = globalThis as G;

/** NBA sezonu Ekim'de başlar; Ekim-Aralık için yıl+1 (2026-27 sezonu = 2027) */
export function currentNbaSeason(now = new Date()): number {
  return now.getMonth() >= 9 ? now.getFullYear() + 1 : now.getFullYear();
}

export function loadNbaStore(): NbaStoreData {
  if (g.__nbaStore) return g.__nbaStore;
  const season = currentNbaSeason();
  let data: NbaStoreData = { version: 1, season, games: {}, updatedAt: 0 };
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8")) as NbaStoreData;
      if (parsed.season === season) data = parsed;
    } else if (fs.existsSync(SEED_FILE)) {
      const raw = zlib.gunzipSync(fs.readFileSync(SEED_FILE)).toString("utf8");
      const parsed = JSON.parse(raw) as NbaStoreData;
      if (parsed.season === season) data = parsed;
    }
  } catch {
    // sıfırdan başla
  }
  g.__nbaStore = data;
  return data;
}

export function saveNbaStore(data: NbaStoreData) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  data.updatedAt = Date.now();
  g.__nbaStore = data;
  const tmp = STORE_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, STORE_FILE);
}
