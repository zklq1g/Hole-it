import type { DB } from "./assets";

export const CHUNK_SIZE = 20;
export type BiomeId = 0 | 1 | 2;

export interface EndlessItemMeta {
  key: string;
  radius: number;
  height: number;
  minY: number;
}

export interface Placement {
  key: string;
  x: number;
  y: number;
  z: number;
  ry: number;
}

export interface ChunkLayout {
  biome: BiomeId;
  placements: Placement[];
  isLandmark: boolean;
  landmarkPos?: { x: number; z: number };
  pickup?: { kind: "speed" | "surge"; x: number; z: number };
}

export interface EndlessStats {
  bestSize: number;
  bestEaten: number;
  bestDist: number;
}

const STATS_KEY = "sinkhole.endlessStats";

export function loadEndlessStats(): EndlessStats {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<EndlessStats>;
      return {
        bestSize: Number(p.bestSize) || 1,
        bestEaten: Number(p.bestEaten) || 0,
        bestDist: Number(p.bestDist) || 0,
      };
    }
  } catch { /* ignore */ }
  return { bestSize: 1, bestEaten: 0, bestDist: 0 };
}

export function saveEndlessStats(stats: EndlessStats) {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(stats));
  } catch { /* ignore */ }
}

export function hash2(seed: number, x: number, z: number): number {
  let h = (seed ^ Math.imul(x, 374761393) ^ Math.imul(z, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function makeRng(seed: number, cx: number, cz: number) {
  let s = (seed ^ Math.imul(cx + 1021, 73856093) ^ Math.imul(cz + 2039, 19349663)) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function biomeAt(seed: number, cx: number, cz: number): BiomeId {
  const bx = Math.floor(cx / 2);
  const bz = Math.floor(cz / 2);
  const v = hash2(seed + 7919, bx, bz);
  return v < 0.34 ? 0 : v < 0.67 ? 1 : 2;
}

const TOY_KW = ["duck", "toy", "lego", "brick", "robot", "rocket", "train", "car", "plane", "heli", "teddy", "plush", "bear", "ball", "dice", "abacus", "cat", "shark", "octopus"];
const KITCHEN_KW = ["bottle", "can", "cup", "mug", "pan", "pot", "fridge", "vending", "toaster", "blender", "plate", "fork", "spoon", "kettle", "box", "basket", "potato", "chips"];
const SWEET_KW = ["cake", "donut", "macaroon", "cookie", "candy", "jelly", "pudding", "ice", "popsicle", "pie", "tart", "croissant", "apple", "orange", "berry", "watermelon", "pumpkin", "choc"];

export function pickBiomeItems(db: DB): { byBiome: Record<BiomeId, EndlessItemMeta[]>; giants: EndlessItemMeta[] } {
  const all: EndlessItemMeta[] = [];
  for (const [k, d] of Object.entries(db.items)) {
    if (k === "bomb") continue;
    const r = Math.max(d.max[0] - d.min[0], d.max[2] - d.min[2]) / 2;
    const h = d.max[1] - d.min[1];
    if (r <= 0.08 || r >= 2.8 || h <= 0.08 || h >= 4.5) continue;
    all.push({ key: k, radius: r, height: h, minY: d.min[1] });
  }

  const classify = (m: EndlessItemMeta): BiomeId => {
    const nm = db.items[m.key].name.toLowerCase();
    if (TOY_KW.some((w) => nm.includes(w))) return 0;
    if (KITCHEN_KW.some((w) => nm.includes(w))) return 1;
    if (SWEET_KW.some((w) => nm.includes(w))) return 2;
    return (Number(m.key) % 3) as BiomeId;
  };

  const shuffle = <T>(arr: T[]) => {
    const c = [...arr];
    for (let i = c.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [c[i], c[j]] = [c[j], c[i]];
    }
    return c;
  };

  const byBiome: Record<BiomeId, EndlessItemMeta[]> = { 0: [], 1: [], 2: [] };
  const giantsAll = shuffle(all.filter((m) => m.radius >= 1.05));

  for (const b of [0, 1, 2] as BiomeId[]) {
    const pool = all.filter((m) => classify(m) === b);
    const small = shuffle(pool.filter((m) => m.radius < 0.34));
    const med = shuffle(pool.filter((m) => m.radius >= 0.34 && m.radius < 0.62));
    const large = shuffle(pool.filter((m) => m.radius >= 0.62 && m.radius < 1.05));

    const fallbackSmall = shuffle(all.filter((m) => m.radius < 0.34));
    const fallbackMed = shuffle(all.filter((m) => m.radius >= 0.34 && m.radius < 0.62));
    const fallbackLarge = shuffle(all.filter((m) => m.radius >= 0.62 && m.radius < 1.05));

    const picked = [
      ...(small.length >= 3 ? small : fallbackSmall).slice(0, 3),
      ...(med.length >= 3 ? med : fallbackMed).slice(0, 3),
      ...(large.length >= 2 ? large : fallbackLarge).slice(0, 2),
    ];
    byBiome[b] = picked;
  }

  return { byBiome, giants: giantsAll.slice(0, 4) };
}

export function generateChunkLayout(
  seed: number,
  cx: number,
  cz: number,
  holeLevel: number,
  biomeItems: Record<BiomeId, EndlessItemMeta[]>,
  giants: EndlessItemMeta[],
): ChunkLayout {
  const rng = makeRng(seed, cx, cz);
  const biome = biomeAt(seed, cx, cz);
  const pool = biomeItems[biome];
  const placements: Placement[] = [];
  if (pool.length === 0) return { biome, placements, isLandmark: false };

  const originX = cx * CHUNK_SIZE + CHUNK_SIZE * 0.5;
  const originZ = cz * CHUNK_SIZE + CHUNK_SIZE * 0.5;
  const isOrigin = cx === 0 && cz === 0;

  const tiny = pool.filter((m) => m.radius < 0.34);
  const smallMed = holeLevel <= 2 && tiny.length ? tiny : pool.filter((m) => m.radius < 0.62);
  const large = pool.filter((m) => m.radius >= 0.62);
  const pickSmallMed = () => (smallMed.length ? smallMed[Math.floor(rng() * smallMed.length)] : pool[0]);
  const pickLarge = () => (large.length ? large[Math.floor(rng() * large.length)] : pool[pool.length - 1]);

  const add = (m: EndlessItemMeta, x: number, y: number, z: number, ry = 0) => {
    if (isOrigin && x * x + z * z < 2.4 * 2.4) return;
    placements.push({ key: m.key, x, y, z, ry });
  };

  if (isOrigin && tiny.length) {
    const m = tiny[0];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      add(m, Math.cos(a) * 3.4, -m.minY + 0.01, Math.sin(a) * 3.4, a);
    }
  }

  // Landmark every ~4th chunk outside origin
  const isLandmark = !isOrigin && giants.length > 0 && ((Math.abs(cx * 7 + cz * 13) % 4 === 0) || rng() < 0.22);
  let landmarkPos: { x: number; z: number } | undefined;

  if (isLandmark) {
    const g = giants[Math.floor(rng() * giants.length)];
    const lx = originX + (rng() - 0.5) * 4;
    const lz = originZ + (rng() - 0.5) * 4;
    landmarkPos = { x: lx, z: lz };
    const baseY = -g.minY + 0.01;
    const layers = holeLevel >= 4 ? 2 : 1;
    for (let l = 0; l < layers; l++) add(g, lx, baseY + l * g.height, lz, rng() * Math.PI);
    // Guard ring of small/medium items around the landmark
    const ringM = pickSmallMed();
    const rr = Math.max(2.6, g.radius + ringM.radius + 0.9);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      add(ringM, lx + Math.cos(a) * rr, -ringM.minY + 0.01, lz + Math.sin(a) * rr, a);
    }
  } else {
    // Pick 2 formations per chunk for rich, continuous variety
    const formCount = isOrigin ? 2 : 2;
    for (let f = 0; f < formCount; f++) {
      const fx = originX + (f === 0 ? -4.2 : 4.2) + (rng() - 0.5) * 2.5;
      const fz = originZ + (f === 0 ? -3.5 : 3.5) + (rng() - 0.5) * 2.5;
      const roll = rng();

      if (roll < 0.28) {
        // Sweeping S-curve trail
        const m = pickSmallMed();
        const count = 10 + Math.floor(rng() * 5);
        const dir = rng() * Math.PI * 2;
        const cos = Math.cos(dir), sin = Math.sin(dir);
        const step = Math.max(0.65, m.radius * 2.4);
        for (let i = 0; i < count; i++) {
          const t = (i - count / 2) * step;
          const sway = Math.sin(i * 0.65) * 1.4;
          const x = fx + t * cos - sway * sin;
          const z = fz + t * sin + sway * cos;
          add(m, x, -m.minY + 0.01, z, dir);
        }
      } else if (roll < 0.52) {
        // Archimedes spiral
        const m = pickSmallMed();
        const count = 12 + Math.floor(rng() * 5);
        const spacing = Math.max(0.75, m.radius * 2.4);
        for (let i = 0; i < count; i++) {
          const a = i * 0.72;
          const r = 0.7 + a * 0.35 * spacing;
          add(m, fx + Math.cos(a) * r, -m.minY + 0.01, fz + Math.sin(a) * r, a);
        }
      } else if (roll < 0.78) {
        // Mega-grid (3x3 to 5x5 depending on holeLevel)
        const m = holeLevel >= 3 && rng() < 0.45 ? pickLarge() : pickSmallMed();
        const dim = holeLevel >= 5 && m.radius < 0.5 ? 5 : holeLevel >= 2 && m.radius < 0.6 ? 4 : 3;
        const step = Math.max(0.6, m.radius * 2.25);
        const half = (dim - 1) / 2;
        for (let ix = 0; ix < dim; ix++) {
          for (let iz = 0; iz < dim; iz++) {
            add(m, fx + (ix - half) * step, -m.minY + 0.01, fz + (iz - half) * step, 0);
          }
        }
      } else {
        // 3D stacked tower or pyramid
        const m = holeLevel >= 3 && rng() < 0.4 ? pickLarge() : pickSmallMed();
        if (rng() < 0.5) {
          const layers = m.radius < 0.6 ? 5 : 3;
          for (let l = 0; l < layers; l++) {
            add(m, fx, -m.minY + 0.01 + l * m.height, fz, l * 0.4);
          }
        } else {
          // 2x2 base + 1 on top
          const step = Math.max(0.55, m.radius * 2.1);
          for (const dx of [-0.5, 0.5]) {
            for (const dz of [-0.5, 0.5]) {
              add(m, fx + dx * step, -m.minY + 0.01, fz + dz * step, 0);
            }
          }
          add(m, fx, -m.minY + 0.01 + m.height, fz, 0.5);
        }
      }
    }
  }

  let pickup: ChunkLayout["pickup"];
  if (!isOrigin && rng() < 0.22) {
    pickup = {
      kind: rng() < 0.55 ? "speed" : "surge",
      x: originX + (rng() - 0.5) * 6,
      z: originZ + (rng() - 0.5) * 6,
    };
  }

  return { biome, placements, isLandmark, landmarkPos, pickup };
}
