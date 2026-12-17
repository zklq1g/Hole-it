import * as THREE from "three";
import {
  buildHoleColliderData,
  buildHoleParts,
  buildProceduralDB,
  generateProceduralLevel,
  getProceduralEnvParts,
  getProceduralIconUrl,
  getProceduralItemParts,
} from "./procedural";

export interface ItemDef { name: string; icon: string | null; min: number[]; max: number[]; hull: number[][]; }
export interface EnvDef { file: string; min: number[]; max: number[]; }
export interface SizeInfos { sizeIncrementValue: number; holeColliderIncrementValue: number; holeActualMaxLevel: number; levelSizeInfos: { sizeLevel: number; requiredAmount: number }[]; }
export interface DB { items: Record<string, ItemDef>; env: Record<string, EnvDef>; themes: number[]; levels: { n: number; id: string; items: number }[]; sizeInfos: SizeInfos; }
export interface LevelData { n: number; id: string; time: number; difficulty: number; goalType: number; goals: { id: number; amount: number }[]; pointAmount: number; bombs: number; ea: number; items: number[][]; env: number[][]; }
export interface Part { geometry: THREE.BufferGeometry; material: THREE.Material; }

const partsCache = new Map<string, Promise<Part[]>>();
const toonCache = new Map<THREE.Material, THREE.Material>();
let gradient: THREE.DataTexture | null = null;

const UI_SVGS: Record<string, string> = {
  splashlogo: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><radialGradient id="g" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#050711"/><stop offset="68%" stop-color="#0f1530"/><stop offset="86%" stop-color="#38e8ff"/><stop offset="100%" stop-color="#2b3cff"/></radialGradient></defs><circle cx="64" cy="64" r="56" fill="url(#g)" stroke="#fff" stroke-width="6"/><ellipse cx="64" cy="64" rx="34" ry="18" fill="none" stroke="#8ef05a" stroke-width="5" stroke-dasharray="12 8"/></svg>`,
  "pause-Icn": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="7" y="6" width="6" height="20" rx="2.5" fill="#2b3cff"/><rect x="19" y="6" width="6" height="20" rx="2.5" fill="#2b3cff"/></svg>`,
  "clock-body": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="26" r="18" fill="#ffd54f" stroke="#1b2448" stroke-width="3.5"/><circle cx="24" cy="26" r="13" fill="#ffffff"/><rect x="20" y="3" width="8" height="5" rx="2" fill="#ff7043" stroke="#1b2448" stroke-width="2.5"/><path d="M24 17 v9 l6 4" fill="none" stroke="#1b2448" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  tick: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#4cd964" stroke="#fff" stroke-width="2.5"/><path d="M9.5 16.5 l4.5 4.5 l8.5 -9.5" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  "icn-goal-card": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><polygon points="24,6 29,18 42,19 32,28 35,41 24,34 13,41 16,28 6,19 19,18" fill="#ffd54f" stroke="#1b2448" stroke-width="3" stroke-linejoin="round"/></svg>`,
  "star-2d": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><polygon points="48,8 59,32 86,35 66,54 71,81 48,68 25,81 30,54 10,35 37,32" fill="#ffd54f" stroke="#d98200" stroke-width="5" stroke-linejoin="round"/></svg>`,
  "rabbit-infail": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><circle cx="48" cy="52" r="30" fill="#ff7043" stroke="#1b2448" stroke-width="5"/><path d="M36 42 L44 50 M44 42 L36 50 M52 42 L60 50 M60 42 L52 50" stroke="#1b2448" stroke-width="4.5" stroke-linecap="round"/><path d="M36 66 Q48 56 60 66" fill="none" stroke="#1b2448" stroke-width="4.5" stroke-linecap="round"/></svg>`,
};

export const uiUrl = (name: string) => {
  const svg = UI_SVGS[name] ?? UI_SVGS["icn-goal-card"];
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

export const iconUrl = (file: string) => getProceduralIconUrl(file) || uiUrl("icn-goal-card");

export async function loadJSON<T>(path: string): Promise<T> {
  if (path === "db.json") return buildProceduralDB() as T;
  if (path === "hole/collider.json") return buildHoleColliderData() as T;
  const lvlMatch = /^levels\/(\d+)\.json$/.exec(path);
  if (lvlMatch) return generateProceduralLevel(Number(lvlMatch[1])) as T;
  throw new Error(`Unknown procedural resource: ${path}`);
}

function gradientMap(): THREE.DataTexture {
  if (!gradient) {
    gradient = new THREE.DataTexture(new Uint8Array([110, 165, 255, 255]), 4, 1, THREE.RedFormat);
    gradient.minFilter = THREE.LinearFilter;
    gradient.magFilter = THREE.LinearFilter;
    gradient.generateMipmaps = false;
    gradient.needsUpdate = true;
  }
  return gradient;
}

/** Cel-shaded toon material with bright lit side and clean shaded side. */
export function toonify(src: THREE.Material): THREE.Material {
  const hit = toonCache.get(src);
  if (hit) return hit;
  const s = src as THREE.MeshStandardMaterial;
  const m = new THREE.MeshToonMaterial({
    color: s.color ? s.color.clone() : new THREE.Color(1, 1, 1),
    map: s.map ?? null,
    gradientMap: gradientMap(),
    transparent: s.transparent,
    opacity: s.opacity,
    side: s.side,
  });
  if (m.map) m.map.anisotropy = 2;
  m.name = s.name;
  toonCache.set(src, m);
  return m;
}

const MAX_ITEM_CACHE = 48;

export function pruneItemCache(keepKeys?: Set<string>) {
  const itemKeys = [...partsCache.keys()].filter((k) => k.startsWith("items/"));
  if (itemKeys.length <= MAX_ITEM_CACHE) return;
  let toRemove = itemKeys.length - MAX_ITEM_CACHE;
  for (const k of itemKeys) {
    if (toRemove <= 0) break;
    const rawKey = k.split("|")[0];
    if (keepKeys?.has(rawKey)) continue;
    const p = partsCache.get(k);
    partsCache.delete(k);
    toRemove--;
    p?.then((parts) => {
      for (const part of parts) {
        part.geometry.dispose();
        const mat = part.material as THREE.MeshToonMaterial;
        mat.map?.dispose();
        mat.dispose();
      }
    }).catch(() => {});
  }
}

export function loadParts(path: string, toon = true): Promise<Part[]> {
  const key = `${path}|${toon}`;
  let p = partsCache.get(key);
  if (p) {
    partsCache.delete(key);
    partsCache.set(key, p);
    return p;
  }

  const tf = (m: THREE.Material) => (toon ? toonify(m) : m);
  p = Promise.resolve().then(() => {
    if (path === "hole/HoleGeo.glb") return buildHoleParts();
    if (path.startsWith("env/")) {
      const envParts = getProceduralEnvParts(path.slice(4), tf);
      if (envParts) return envParts;
    }
    if (path.startsWith("items/") && path.endsWith(".glb")) {
      const id = path.slice(6, -4);
      const itemParts = getProceduralItemParts(id, tf);
      if (itemParts) return itemParts;
    }
    throw new Error(`Unknown procedural mesh: ${path}`);
  });

  p.catch(() => partsCache.delete(key));
  partsCache.set(key, p);
  return p;
}
