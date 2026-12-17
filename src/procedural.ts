import * as THREE from "three";
import type { DB, ItemDef, LevelData, Part } from "./assets";

export interface ProceduralItemSpec {
  id: string;
  name: string;
  color: string;
  accent: string;
  radius: number;
  height: number;
  iconSvg: string;
  build: (toonify: (m: THREE.Material) => THREE.Material) => Part[];
}

function makeSolidTex(hex: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 8;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, 8, 8);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeCheckerTex(c1: string, c2: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = c1;
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = c2;
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillRect(64, 64, 64, 64);
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, 125, 125);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeHoleTex(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, "#38e8ff");
  grad.addColorStop(0.22, "#1f2b4d");
  grad.addColorStop(0.65, "#0b0e1c");
  grad.addColorStop(1, "#000000");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function mat(hex: string, toonify: (m: THREE.Material) => THREE.Material): THREE.Material {
  return toonify(new THREE.MeshStandardMaterial({ color: hex }));
}

function part(
  geometry: THREE.BufferGeometry,
  hex: string,
  toonify: (m: THREE.Material) => THREE.Material,
  tx = 0,
  ty = 0,
  tz = 0,
  rx = 0,
  ry = 0,
  rz = 0,
): Part {
  if (rx || ry || rz) {
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz));
    geometry.applyMatrix4(m);
  }
  if (tx || ty || tz) geometry.translate(tx, ty, tz);
  return { geometry, material: mat(hex, toonify) };
}

function svgIcon(bg: string, fg: string, shape: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="${bg}" stroke="#ffffff" stroke-width="4"/><g fill="${fg}" stroke="#1f2544" stroke-width="2.5" stroke-linejoin="round">${shape}</g></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// ------------------------------------------------------------------ Hole geometry & collider
export function buildHoleParts(): Part[] {
  const tex = makeHoleTex();
  const holeMat = new THREE.MeshStandardMaterial({ map: tex, color: 0xffffff });

  // Outer sleek rim + inner pit wall
  const rim = new THREE.TorusGeometry(0.885, 0.115, 16, 48);
  rim.rotateX(Math.PI / 2);

  // Cylinder skirt descending into the void
  const wall = new THREE.CylinderGeometry(0.84, 0.72, 1.5, 48, 1, true);
  wall.translate(0, -0.74, 0);
  // Flip normals inward so interior of pit is visible
  const idx = wall.index;
  if (idx) {
    for (let i = 0; i < idx.count; i += 3) {
      const b = idx.getX(i + 1);
      const c = idx.getX(i + 2);
      idx.setX(i + 1, c);
      idx.setX(i + 2, b);
    }
  }

  return [
    { geometry: rim, material: holeMat },
    { geometry: wall, material: holeMat },
  ];
}

export function buildHoleColliderData(): { vertices: number[]; indices: number[] } {
  const segs = 32;
  const innerR = 0.84;
  const outerR = 260;
  const depth = -8.5;
  const vertices: number[] = [];
  const indices: number[] = [];

  // Ring 0: inner rim at y=0 (indices 0..segs-1)
  // Ring 1: outer ground at y=0 (indices segs..2*segs-1)
  // Ring 2: inner pit bottom at y=depth (indices 2*segs..3*segs-1)
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    vertices.push(c * innerR, 0, s * innerR);
  }
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    vertices.push(c * outerR, 0, s * outerR);
  }
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    vertices.push(c * innerR, depth, s * innerR);
  }

  for (let i = 0; i < segs; i++) {
    const n = (i + 1) % segs;
    // Top ground annulus (+Y normal)
    const i0 = i, i1 = n;
    const o0 = segs + i, o1 = segs + n;
    indices.push(i0, o1, o0, i0, i1, o1);
    // Pit shaft wall (inward normal)
    const b0 = segs * 2 + i, b1 = segs * 2 + n;
    indices.push(i0, b1, i1, i0, b0, b1);
  }
  return { vertices, indices };
}

// ------------------------------------------------------------------ Procedural 3D Item Catalog
export const ITEM_SPECS: ProceduralItemSpec[] = [
  // === Biome 0: Toybox / Arcade ===
  {
    id: "1", name: "ToyBrick", color: "#ff5252", accent: "#ff8a80", radius: 0.25, height: 0.28,
    iconSvg: svgIcon("#ffe0e0", "#ff5252", `<rect x="16" y="24" width="32" height="20" rx="3"/><rect x="21" y="18" width="8" height="6" rx="1"/><rect x="35" y="18" width="8" height="6" rx="1"/>`),
    build: (t) => [
      part(new THREE.BoxGeometry(0.42, 0.22, 0.26), "#ff5252", t, 0, 0.11, 0),
      part(new THREE.CylinderGeometry(0.055, 0.055, 0.06, 12), "#ff8a80", t, -0.1, 0.25, 0),
      part(new THREE.CylinderGeometry(0.055, 0.055, 0.06, 12), "#ff8a80", t, 0.1, 0.25, 0),
    ],
  },
  {
    id: "2", name: "DiceCube", color: "#f5f7ff", accent: "#3a4cff", radius: 0.26, height: 0.44,
    iconSvg: svgIcon("#e2e8ff", "#ffffff", `<rect x="16" y="16" width="32" height="32" rx="6"/><circle cx="25" cy="25" r="2.5" fill="#3a4cff"/><circle cx="39" cy="25" r="2.5" fill="#3a4cff"/><circle cx="32" cy="32" r="2.5" fill="#3a4cff"/><circle cx="25" cy="39" r="2.5" fill="#3a4cff"/><circle cx="39" cy="39" r="2.5" fill="#3a4cff"/>`),
    build: (t) => [
      part(new THREE.BoxGeometry(0.44, 0.44, 0.44), "#f5f7ff", t, 0, 0.22, 0),
      part(new THREE.CylinderGeometry(0.06, 0.06, 0.46, 12), "#3a4cff", t, 0, 0.22, 0),
      part(new THREE.CylinderGeometry(0.06, 0.06, 0.46, 12), "#3a4cff", t, 0, 0.22, 0, Math.PI / 2, 0, 0),
    ],
  },
  {
    id: "3", name: "ToyDuck", color: "#ffd54f", accent: "#ff7043", radius: 0.28, height: 0.46,
    iconSvg: svgIcon("#fff4cc", "#ffd54f", `<ellipse cx="30" cy="38" rx="14" ry="10"/><circle cx="36" cy="24" r="8"/><polygon points="43,23 51,26 43,29" fill="#ff7043"/>`),
    build: (t) => [
      part(new THREE.SphereGeometry(0.22, 14, 12), "#ffd54f", t, 0, 0.2, 0),
      part(new THREE.SphereGeometry(0.14, 14, 12), "#ffd54f", t, 0.09, 0.38, 0),
      part(new THREE.ConeGeometry(0.06, 0.14, 10), "#ff7043", t, 0.23, 0.37, 0, 0, 0, -Math.PI / 2),
    ],
  },
  {
    id: "4", name: "BallSport", color: "#ff9100", accent: "#3d2c2e", radius: 0.38, height: 0.72,
    iconSvg: svgIcon("#ffe6cc", "#ff9100", `<circle cx="32" cy="32" r="16"/><path d="M16 32h32M32 16v32" fill="none"/>`),
    build: (t) => [
      part(new THREE.SphereGeometry(0.36, 16, 14), "#ff9100", t, 0, 0.36, 0),
      part(new THREE.TorusGeometry(0.355, 0.025, 8, 24), "#3d2c2e", t, 0, 0.36, 0),
    ],
  },
  {
    id: "5", name: "RocketToy", color: "#e8eefc", accent: "#ff3d5a", radius: 0.42, height: 1.05,
    iconSvg: svgIcon("#dde8ff", "#e8eefc", `<path d="M32 12 C40 22 40 36 36 46 H28 C24 36 24 22 32 12Z"/><polygon points="32,12 38,22 26,22" fill="#ff3d5a"/>`),
    build: (t) => [
      part(new THREE.CylinderGeometry(0.22, 0.26, 0.62, 14), "#e8eefc", t, 0, 0.36, 0),
      part(new THREE.ConeGeometry(0.22, 0.36, 14), "#ff3d5a", t, 0, 0.85, 0),
      part(new THREE.BoxGeometry(0.64, 0.22, 0.06), "#ff3d5a", t, 0, 0.16, 0),
      part(new THREE.BoxGeometry(0.06, 0.22, 0.64), "#3a7bff", t, 0, 0.16, 0),
    ],
  },
  {
    id: "6", name: "RobotToy", color: "#4fc3f7", accent: "#2962ff", radius: 0.48, height: 0.96,
    iconSvg: svgIcon("#d7f3ff", "#4fc3f7", `<rect x="20" y="24" width="24" height="22" rx="4"/><rect x="23" y="14" width="18" height="10" rx="3"/><circle cx="28" cy="19" r="2" fill="#2962ff"/><circle cx="36" cy="19" r="2" fill="#2962ff"/>`),
    build: (t) => [
      part(new THREE.BoxGeometry(0.54, 0.52, 0.4), "#4fc3f7", t, 0, 0.3, 0),
      part(new THREE.BoxGeometry(0.38, 0.3, 0.34), "#81d4fa", t, 0, 0.72, 0),
      part(new THREE.BoxGeometry(0.76, 0.16, 0.16), "#2962ff", t, 0, 0.42, 0),
      part(new THREE.SphereGeometry(0.06, 10, 8), "#ffd54f", t, 0, 0.93, 0),
    ],
  },
  {
    id: "7", name: "ToyCar", color: "#29b6f6", accent: "#263238", radius: 0.74, height: 0.64,
    iconSvg: svgIcon("#d6f2ff", "#29b6f6", `<rect x="14" y="28" width="36" height="14" rx="4"/><rect x="21" y="18" width="20" height="11" rx="3"/><circle cx="22" cy="43" r="4.5" fill="#263238"/><circle cx="42" cy="43" r="4.5" fill="#263238"/>`),
    build: (t) => [
      part(new THREE.BoxGeometry(1.22, 0.32, 0.7), "#29b6f6", t, 0, 0.24, 0),
      part(new THREE.BoxGeometry(0.68, 0.28, 0.62), "#b3e5fc", t, -0.05, 0.52, 0),
      part(new THREE.CylinderGeometry(0.15, 0.15, 0.78, 12), "#263238", t, -0.36, 0.15, 0, Math.PI / 2, 0, 0),
      part(new THREE.CylinderGeometry(0.15, 0.15, 0.78, 12), "#263238", t, 0.36, 0.15, 0, Math.PI / 2, 0, 0),
    ],
  },
  {
    id: "8", name: "ToyCastleGiant", color: "#ab47bc", accent: "#ffd54f", radius: 1.25, height: 2.3,
    iconSvg: svgIcon("#f3dcf8", "#ab47bc", `<rect x="18" y="22" width="28" height="26"/><polygon points="32,10 44,22 20,22" fill="#ffd54f"/>`),
    build: (t) => [
      part(new THREE.BoxGeometry(1.8, 1.4, 1.8), "#ab47bc", t, 0, 0.7, 0),
      part(new THREE.CylinderGeometry(0.45, 0.5, 1.7, 12), "#ce93d8", t, 0, 1.45, 0),
      part(new THREE.ConeGeometry(0.6, 0.75, 12), "#ffd54f", t, 0, 2.3, 0),
    ],
  },

  // === Biome 1: Kitchen / Pantry ===
  {
    id: "9", name: "SodaCan", color: "#ef5350", accent: "#eceff1", radius: 0.23, height: 0.56,
    iconSvg: svgIcon("#ffdfdf", "#ef5350", `<rect x="22" y="16" width="20" height="32" rx="4"/><rect x="22" y="16" width="20" height="5" fill="#eceff1"/>`),
    build: (t) => [
      part(new THREE.CylinderGeometry(0.21, 0.21, 0.5, 16), "#ef5350", t, 0, 0.28, 0),
      part(new THREE.CylinderGeometry(0.19, 0.21, 0.05, 16), "#eceff1", t, 0, 0.54, 0),
      part(new THREE.CylinderGeometry(0.21, 0.19, 0.04, 16), "#eceff1", t, 0, 0.02, 0),
    ],
  },
  {
    id: "10", name: "CoffeeMug", color: "#26a69a", accent: "#4e342e", radius: 0.28, height: 0.44,
    iconSvg: svgIcon("#d7f5f1", "#26a69a", `<rect x="18" y="20" width="22" height="26" rx="4"/><path d="M40 24 h6 a5 5 0 0 1 0 12 h-6" fill="none"/>`),
    build: (t) => [
      part(new THREE.CylinderGeometry(0.22, 0.2, 0.42, 16), "#26a69a", t, 0, 0.21, 0),
      part(new THREE.CylinderGeometry(0.18, 0.18, 0.04, 14), "#4e342e", t, 0, 0.41, 0),
      part(new THREE.TorusGeometry(0.12, 0.035, 8, 16), "#26a69a", t, 0.22, 0.22, 0),
    ],
  },
  {
    id: "11", name: "BottleWater", color: "#42a5f5", accent: "#ffffff", radius: 0.24, height: 0.72,
    iconSvg: svgIcon("#dceeff", "#42a5f5", `<rect x="23" y="22" width="18" height="26" rx="4"/><rect x="27" y="14" width="10" height="8" rx="2" fill="#ffffff"/>`),
    build: (t) => [
      part(new THREE.CylinderGeometry(0.22, 0.22, 0.46, 14), "#42a5f5", t, 0, 0.23, 0),
      part(new THREE.ConeGeometry(0.22, 0.18, 14), "#90caf9", t, 0, 0.55, 0),
      part(new THREE.CylinderGeometry(0.08, 0.08, 0.1, 12), "#ffffff", t, 0, 0.67, 0),
    ],
  },
  {
    id: "12", name: "Toaster", color: "#b0bec5", accent: "#8d6e63", radius: 0.42, height: 0.54,
    iconSvg: svgIcon("#eaeff2", "#b0bec5", `<rect x="16" y="24" width="32" height="22" rx="5"/><rect x="22" y="16" width="8" height="8" fill="#d7a86e"/><rect x="34" y="16" width="8" height="8" fill="#d7a86e"/>`),
    build: (t) => [
      part(new THREE.BoxGeometry(0.68, 0.42, 0.44), "#b0bec5", t, 0, 0.21, 0),
      part(new THREE.BoxGeometry(0.2, 0.16, 0.26), "#d7a86e", t, -0.14, 0.46, 0),
      part(new THREE.BoxGeometry(0.2, 0.16, 0.26), "#d7a86e", t, 0.14, 0.46, 0),
    ],
  },
  {
    id: "13", name: "CookingPot", color: "#78909c", accent: "#ff7043", radius: 0.48, height: 0.52,
    iconSvg: svgIcon("#e2eaee", "#78909c", `<rect x="18" y="24" width="28" height="20" rx="4"/><path d="M18 22 h28" stroke="#ff7043" stroke-width="5"/>`),
    build: (t) => [
      part(new THREE.CylinderGeometry(0.42, 0.38, 0.4, 16), "#78909c", t, 0, 0.2, 0),
      part(new THREE.CylinderGeometry(0.44, 0.44, 0.07, 16), "#ff7043", t, 0, 0.43, 0),
      part(new THREE.SphereGeometry(0.08, 10, 8), "#37474f", t, 0, 0.5, 0),
    ],
  },
  {
    id: "14", name: "BoxCrate", color: "#d49b54", accent: "#a47134", radius: 0.55, height: 0.85,
    iconSvg: svgIcon("#f8ebd7", "#d49b54", `<rect x="16" y="16" width="32" height="32" rx="3"/><path d="M16 16 L48 48 M48 16 L16 48"/>`),
    build: (t) => [
      part(new THREE.BoxGeometry(0.85, 0.85, 0.85), "#d49b54", t, 0, 0.425, 0),
      part(new THREE.BoxGeometry(0.9, 0.14, 0.9), "#a47134", t, 0, 0.78, 0),
    ],
  },
  {
    id: "15", name: "Kettle", color: "#ffca28", accent: "#37474f", radius: 0.72, height: 0.95,
    iconSvg: svgIcon("#fff6d4", "#ffca28", `<path d="M22 46 L26 22 H38 L42 46 Z"/><path d="M24 22 A8 8 0 0 1 40 22" fill="none"/>`),
    build: (t) => [
      part(new THREE.CylinderGeometry(0.46, 0.68, 0.76, 16), "#ffca28", t, 0, 0.38, 0),
      part(new THREE.TorusGeometry(0.32, 0.06, 8, 16, Math.PI), "#37474f", t, 0, 0.74, 0),
    ],
  },
  {
    id: "16", name: "FridgeGiant", color: "#eceff1", accent: "#90a4ae", radius: 1.18, height: 2.4,
    iconSvg: svgIcon("#e4eef4", "#eceff1", `<rect x="20" y="12" width="24" height="40" rx="4"/><line x1="20" y1="27" x2="44" y2="27"/>`),
    build: (t) => [
      part(new THREE.BoxGeometry(1.5, 2.4, 1.45), "#eceff1", t, 0, 1.2, 0),
      part(new THREE.BoxGeometry(1.54, 0.06, 1.48), "#90a4ae", t, 0, 1.5, 0),
      part(new THREE.BoxGeometry(0.08, 0.45, 0.12), "#546e7a", t, 0.45, 1.85, 0.74),
      part(new THREE.BoxGeometry(0.08, 0.65, 0.12), "#546e7a", t, 0.45, 0.95, 0.74),
    ],
  },

  // === Biome 2: Sweet / Garden ===
  {
    id: "17", name: "AppleRed", color: "#e53935", accent: "#66bb6a", radius: 0.25, height: 0.46,
    iconSvg: svgIcon("#ffdede", "#e53935", `<circle cx="32" cy="35" r="14"/><path d="M32 21 Q38 14 42 18 Q38 23 32 21Z" fill="#66bb6a"/>`),
    build: (t) => [
      part(new THREE.SphereGeometry(0.24, 14, 12), "#e53935", t, 0, 0.22, 0),
      part(new THREE.CylinderGeometry(0.025, 0.025, 0.12, 8), "#6d4c41", t, 0, 0.46, 0),
      part(new THREE.BoxGeometry(0.14, 0.03, 0.08), "#66bb6a", t, 0.06, 0.47, 0, 0, 0, 0.35),
    ],
  },
  {
    id: "18", name: "OrangeFruit", color: "#fb8c00", accent: "#43a047", radius: 0.26, height: 0.48,
    iconSvg: svgIcon("#ffe8cc", "#fb8c00", `<circle cx="32" cy="33" r="15"/><circle cx="32" cy="18" r="3" fill="#43a047"/>`),
    build: (t) => [
      part(new THREE.SphereGeometry(0.25, 14, 12), "#fb8c00", t, 0, 0.25, 0),
      part(new THREE.ConeGeometry(0.06, 0.08, 8), "#43a047", t, 0, 0.5, 0),
    ],
  },
  {
    id: "19", name: "DonutPink", color: "#ff6fb5", accent: "#e6b87d", radius: 0.3, height: 0.22,
    iconSvg: svgIcon("#ffe0f0", "#ff6fb5", `<circle cx="32" cy="32" r="16"/><circle cx="32" cy="32" r="6" fill="#ffe0f0"/>`),
    build: (t) => [
      part(new THREE.TorusGeometry(0.2, 0.1, 12, 22), "#e6b87d", t, 0, 0.1, 0, Math.PI / 2, 0, 0),
      part(new THREE.TorusGeometry(0.2, 0.095, 12, 22), "#ff6fb5", t, 0, 0.125, 0, Math.PI / 2, 0, 0),
    ],
  },
  {
    id: "20", name: "Popsicle", color: "#26c6da", accent: "#d7a86e", radius: 0.28, height: 0.72,
    iconSvg: svgIcon("#d4f7fc", "#26c6da", `<rect x="22" y="14" width="20" height="28" rx="9"/><rect x="29" y="42" width="6" height="10" fill="#d7a86e"/>`),
    build: (t) => [
      part(new THREE.BoxGeometry(0.32, 0.44, 0.16), "#26c6da", t, 0, 0.46, 0),
      part(new THREE.CylinderGeometry(0.05, 0.05, 0.26, 8), "#d7a86e", t, 0, 0.13, 0),
    ],
  },
  {
    id: "21", name: "Cupcake", color: "#ec407a", accent: "#ffecb3", radius: 0.42, height: 0.68,
    iconSvg: svgIcon("#ffdbe8", "#ec407a", `<polygon points="20,34 44,34 40,50 24,50" fill="#ffecb3"/><path d="M18 34 Q32 14 46 34 Z"/>`),
    build: (t) => [
      part(new THREE.CylinderGeometry(0.36, 0.26, 0.34, 14), "#ffecb3", t, 0, 0.17, 0),
      part(new THREE.SphereGeometry(0.35, 14, 10), "#ec407a", t, 0, 0.42, 0),
      part(new THREE.SphereGeometry(0.09, 10, 8), "#d50000", t, 0, 0.74, 0),
    ],
  },
  {
    id: "22", name: "Watermelon", color: "#2e7d32", accent: "#81c784", radius: 0.52, height: 0.9,
    iconSvg: svgIcon("#d9f4db", "#2e7d32", `<ellipse cx="32" cy="32" rx="18" ry="14"/><path d="M22 20 Q28 32 22 44 M32 18 V46 M42 20 Q36 32 42 44" fill="none" stroke="#81c784"/>`),
    build: (t) => [
      part(new THREE.SphereGeometry(0.45, 16, 12), "#2e7d32", t, 0, 0.45, 0),
      part(new THREE.TorusGeometry(0.445, 0.03, 8, 22), "#81c784", t, 0, 0.45, 0),
    ],
  },
  {
    id: "23", name: "CakeTier", color: "#fff8e1", accent: "#ff7043", radius: 0.75, height: 1.05,
    iconSvg: svgIcon("#fff3db", "#fff8e1", `<rect x="16" y="32" width="32" height="16" rx="3"/><rect x="22" y="20" width="20" height="12" rx="3" fill="#ff7043"/>`),
    build: (t) => [
      part(new THREE.CylinderGeometry(0.7, 0.7, 0.48, 18), "#fff8e1", t, 0, 0.24, 0),
      part(new THREE.CylinderGeometry(0.48, 0.48, 0.42, 18), "#ff80ab", t, 0, 0.68, 0),
      part(new THREE.CylinderGeometry(0.05, 0.05, 0.22, 8), "#ffd54f", t, 0, 0.98, 0),
    ],
  },
  {
    id: "24", name: "PumpkinGiant", color: "#ff6d00", accent: "#388e3c", radius: 1.2, height: 1.85,
    iconSvg: svgIcon("#ffe3cc", "#ff6d00", `<ellipse cx="32" cy="36" rx="19" ry="15"/><rect x="29" y="14" width="6" height="9" fill="#388e3c"/>`),
    build: (t) => [
      part(new THREE.SphereGeometry(1.15, 16, 12), "#ff6d00", t, 0, 0.92, 0),
      part(new THREE.CylinderGeometry(0.18, 0.26, 0.42, 10), "#388e3c", t, 0, 2.02, 0),
    ],
  },

  // === Hazard ===
  {
    id: "bomb", name: "Bomb", color: "#263238", accent: "#ff1744", radius: 0.4, height: 0.8,
    iconSvg: svgIcon("#ffd6dc", "#263238", `<circle cx="32" cy="36" r="14"/><line x1="32" y1="22" x2="39" y2="14" stroke="#ff1744" stroke-width="4"/>`),
    build: (t) => [
      part(new THREE.SphereGeometry(0.38, 16, 14), "#263238", t, 0, 0.38, 0),
      part(new THREE.TorusGeometry(0.38, 0.035, 8, 22), "#ff1744", t, 0, 0.38, 0, Math.PI / 2, 0, 0),
      part(new THREE.CylinderGeometry(0.06, 0.08, 0.14, 10), "#455a64", t, 0, 0.77, 0),
      part(new THREE.SphereGeometry(0.075, 10, 8), "#ffab00", t, 0, 0.87, 0),
    ],
  },
];

const SPEC_BY_ID = new Map(ITEM_SPECS.map((s) => [s.id, s]));

export function getProceduralItemParts(id: string, toonify: (m: THREE.Material) => THREE.Material): Part[] | null {
  return SPEC_BY_ID.get(id)?.build(toonify) ?? null;
}

export function getProceduralIconUrl(id: string): string {
  return SPEC_BY_ID.get(id)?.iconSvg ?? "";
}

// ------------------------------------------------------------------ Procedural Environment
const THEME_PALETTES: Record<number, { floorA: string; floorB: string; sky: string; wall: string; trim: string }> = {
  1: { floorA: "#a8df74", floorB: "#9ad465", sky: "#8ccf58", wall: "#ffffff", trim: "#58a846" },
  2: { floorA: "#ffd09b", floorB: "#f5c187", sky: "#f2ae66", wall: "#fff3e6", trim: "#e07b42" },
  3: { floorA: "#9fe3ff", floorB: "#8bd4f5", sky: "#76c4eb", wall: "#f2fbff", trim: "#3888d8" },
};

export function getProceduralEnvParts(file: string, toonify: (m: THREE.Material) => THREE.Material): Part[] | null {
  const m = /^(\d+)_(\d+)\.glb$/.exec(file);
  if (!m) return null;
  const type = Number(m[1]);
  const theme = Number(m[2]);
  const pal = THEME_PALETTES[theme] ?? THEME_PALETTES[1];

  if (type === 5) {
    const tex = makeCheckerTex(pal.floorA, pal.floorB);
    const geo = new THREE.BoxGeometry(5, 0.08, 5);
    geo.translate(0, -0.04, 0);
    const matObj = toonify(new THREE.MeshStandardMaterial({ map: tex, color: 0xffffff }));
    return [{ geometry: geo, material: matObj }];
  }
  if (type === 4) {
    const tex = makeSolidTex(pal.sky);
    const geo = new THREE.PlaneGeometry(10, 10);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, -0.2, 0);
    const matObj = toonify(new THREE.MeshStandardMaterial({ map: tex, color: 0xffffff }));
    return [{ geometry: geo, material: matObj }];
  }
  if (type === 1) {
    return [
      part(new THREE.BoxGeometry(5, 0.72, 0.48), pal.wall, toonify, 0, 0.36, 0),
      part(new THREE.BoxGeometry(5.04, 0.16, 0.54), pal.trim, toonify, 0, 0.74, 0),
    ];
  }
  return null;
}

// ------------------------------------------------------------------ Procedural DB & Levels
const TOTAL_LEVELS = 100;

export function buildProceduralDB(): DB {
  const items: Record<string, ItemDef> = {};
  for (const s of ITEM_SPECS) {
    items[s.id] = {
      name: s.name,
      icon: s.id,
      min: [-s.radius, 0, -s.radius],
      max: [s.radius, s.height, s.radius],
      hull: [],
    };
  }
  const env: DB["env"] = {};
  for (const theme of [1, 2, 3]) {
    env[`1_${theme}`] = { file: `1_${theme}.glb`, min: [-2.5, 0, -0.25], max: [2.5, 0.8, 0.25] };
    env[`4_${theme}`] = { file: `4_${theme}.glb`, min: [-5, -0.2, -5], max: [5, -0.2, 5] };
    env[`5_${theme}`] = { file: `5_${theme}.glb`, min: [-2.5, -0.08, -2.5], max: [2.5, 0, 2.5] };
  }
  const levels = Array.from({ length: TOTAL_LEVELS }, (_, i) => ({
    n: i + 1,
    id: `Level_${String(i + 1).padStart(3, "0")}`,
    items: 45 + (i % 6) * 15,
  }));

  const levelSizeInfos = Array.from({ length: 12 }, (_, i) => ({
    sizeLevel: i + 1,
    requiredAmount: Math.round(8 * (i + 1) + 2 * i * (i + 1)),
  }));

  return {
    items,
    env,
    themes: [1, 2, 3],
    levels,
    sizeInfos: {
      sizeIncrementValue: 0.26,
      holeColliderIncrementValue: 0.26,
      holeActualMaxLevel: 12,
      levelSizeInfos,
    },
  };
}

function seededRng(seed: number) {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NON_BOMB_NORMAL = ITEM_SPECS.filter((s) => s.id !== "bomb" && s.radius < 1.0);
const SMALL_SPECS = NON_BOMB_NORMAL.filter((s) => s.radius <= 0.31);
const MED_SPECS = NON_BOMB_NORMAL.filter((s) => s.radius > 0.31 && s.radius <= 0.56);
const LARGE_SPECS = NON_BOMB_NORMAL.filter((s) => s.radius > 0.56);

export function generateProceduralLevel(n: number): LevelData {
  const rng = seededRng(n * 7919 + 1337);
  const gridTiles = n <= 3 ? 3 : n <= 12 ? 4 : n <= 40 ? 5 : 6;
  const half = (gridTiles * 5) / 2;

  const env: number[][] = [];
  // Floor tiles (type 5) + sky probe (type 4)
  env.push([4, 0, -0.2, 0, 0, 0, 0, 1, 1, 1, 1]);
  for (let ix = 0; ix < gridTiles; ix++) {
    for (let iz = 0; iz < gridTiles; iz++) {
      const x = -half + (ix + 0.5) * 5;
      const z = -half + (iz + 0.5) * 5;
      env.push([5, x, -0.02, z, 0, 0, 0, 1, 1, 1, 1]);
    }
  }
  // Perimeter walls (type 1)
  const q90 = Math.SQRT1_2;
  for (let i = 0; i < gridTiles; i++) {
    const p = -half + (i + 0.5) * 5;
    env.push([1, p, 0, -half, 0, 0, 0, 1, 1, 1, 1]);
    env.push([1, p, 0, half, 0, 0, 0, 1, 1, 1, 1]);
    env.push([1, -half, 0, p, 0, q90, 0, q90, 1, 1, 1]);
    env.push([1, half, 0, p, 0, q90, 0, q90, 1, 1, 1]);
  }

  const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];
  const smallGoalA = pick(SMALL_SPECS);
  let smallGoalB = pick(SMALL_SPECS);
  if (smallGoalB.id === smallGoalA.id && SMALL_SPECS.length > 1) {
    smallGoalB = SMALL_SPECS[(SMALL_SPECS.indexOf(smallGoalA) + 1) % SMALL_SPECS.length];
  }
  const medGoal = pick(MED_SPECS);
  const largeGoal = n >= 4 ? pick(LARGE_SPECS) : medGoal;

  const items: number[][] = [];
  const counts = new Map<string, number>();
  const spawnSafe = half - 1.8;

  const addItem = (spec: ProceduralItemSpec, x: number, y: number, z: number, ry = 0, s = 1) => {
    const lim = half - 1.2 - spec.radius * s;
    if (Math.abs(x) > lim || Math.abs(z) > lim) return;
    // Leave starting pocket near bottom edge clear for hole
    if (Math.hypot(x, z - (half - 2.4)) < 2.1) return;
    const sy = Math.sin(ry * 0.5);
    const cy = Math.cos(ry * 0.5);
    items.push([Number(spec.id), x, y, z, 0, sy, 0, cy, s]);
    counts.set(spec.id, (counts.get(spec.id) ?? 0) + 1);
  };

  // 1. Starter clusters of small items (first cluster directly ahead of spawn!)
  const startClusters = 3 + Math.min(4, Math.floor(n / 5));
  for (let c = 0; c < startClusters; c++) {
    const spec = c % 2 === 0 ? smallGoalA : smallGoalB;
    const cx = c === 0 ? 0 : (rng() - 0.5) * (spawnSafe * 1.4);
    const cz = c === 0 ? half - 5.2 : (rng() - 0.5) * (spawnSafe * 1.3);
    const rows = 3 + (n >= 5 ? 1 : 0);
    const step = Math.max(0.62, spec.radius * 2.4);
    for (let ix = 0; ix < rows; ix++) {
      for (let iz = 0; iz < rows; iz++) {
        addItem(spec, cx + (ix - (rows - 1) / 2) * step, 0.01, cz + (iz - (rows - 1) / 2) * step, rng() * Math.PI);
      }
    }
  }

  // 2. Spiral / ring of medium goal items
  const medRings = 2 + Math.min(3, Math.floor(n / 10));
  for (let r = 0; r < medRings; r++) {
    const cx = (rng() - 0.5) * (spawnSafe * 1.2);
    const cz = (rng() - 0.5) * (spawnSafe * 1.2);
    const ringCount = 7 + (n >= 8 ? 3 : 0);
    const rad = Math.max(1.5, medGoal.radius * 3.2);
    for (let i = 0; i < ringCount; i++) {
      const a = (i / ringCount) * Math.PI * 2;
      addItem(medGoal, cx + Math.cos(a) * rad, 0.01, cz + Math.sin(a) * rad, a);
    }
  }

  // 3. Stacked towers of large goal items (unlocked after growing!)
  if (n >= 4) {
    const towers = 2 + Math.min(4, Math.floor(n / 12));
    for (let t = 0; t < towers; t++) {
      const tx = (rng() - 0.5) * (spawnSafe * 1.15);
      const tz = (rng() - 0.5) * (spawnSafe * 1.15);
      const layers = n >= 12 ? 3 : 2;
      for (let l = 0; l < layers; l++) {
        addItem(largeGoal, tx, 0.01 + l * largeGoal.height, tz, l * 0.45);
      }
    }
  }

  // 4. Extra filler variety so arena feels lively
  const fillerCount = 12 + Math.min(24, n);
  for (let i = 0; i < fillerCount; i++) {
    const spec = pick(SMALL_SPECS);
    addItem(spec, (rng() - 0.5) * spawnSafe * 1.6, 0.01, (rng() - 0.5) * spawnSafe * 1.6, rng() * Math.PI * 2);
  }

  const goals: { id: number; amount: number }[] = [];
  const pushGoal = (spec: ProceduralItemSpec, frac: number) => {
    const avail = counts.get(spec.id) ?? 0;
    if (avail > 0) goals.push({ id: Number(spec.id), amount: Math.max(1, Math.min(avail, Math.ceil(avail * frac))) });
  };
  pushGoal(smallGoalA, 0.75);
  pushGoal(smallGoalB, 0.75);
  pushGoal(medGoal, 0.7);
  if (n >= 4) pushGoal(largeGoal, 0.65);

  const difficulty = n % 10 === 0 ? 2 : n % 5 === 0 ? 1 : 0;
  const bombs = n >= 3 ? Math.min(8, 1 + Math.floor(n / 4)) : 0;
  const time = difficulty === 2 ? 110 : difficulty === 1 ? 130 : 150;

  return {
    n,
    id: `Level_${String(n).padStart(3, "0")}`,
    time,
    difficulty,
    goalType: 0,
    goals,
    pointAmount: items.length,
    bombs,
    ea: (n - 1) % 3,
    items,
    env,
  };
}
