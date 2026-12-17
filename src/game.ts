import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { CONFIG } from "./config";
import { type DB, type LevelData, type Part, loadJSON, loadParts, pruneItemCache } from "./assets";
import {
  CHUNK_SIZE,
  type BiomeId,
  type EndlessItemMeta,
  type EndlessStats,
  generateChunkLayout,
  loadEndlessStats,
  pickBiomeItems,
  saveEndlessStats,
} from "./endless";
import { sfx } from "./audio";
import type { Joystick } from "./input";

const G_GROUND = 0x0001;
const G_ITEM = 0x0002;
const G_WALL = 0x0004;
const G_HOLE = 0x0008;
const groups = (member: number, filter: number) => (((member & 0xffff) << 16) | (filter & 0xffff)) >>> 0;

export interface GoalState { id: number; icon: string | null; total: number; left: number; }
export type FailReason = "time" | "bomb";
export type GameState = "loading" | "ready" | "playing" | "paused" | "won" | "failed";
export type PerfMode = "balanced" | "maxfps";

export interface GameEvents {
  onTime(seconds: number): void;
  onGoals(goals: GoalState[]): void;
  onCollect(goalIndex: number, screen: { x: number; y: number }): void;
  onSize(level: number, progress: number): void;
  onScore?(eaten: number): void;
  onEndlessHud?(info: {
    eaten: number;
    dist: number;
    flow: number;
    boostText: string;
    landmark: { x: number; y: number; dist: number } | null;
    milestone?: string;
  }): void;
  onFps?(fps: number): void;
  onWin(): void;
  onFail(reason: FailReason): void;
}

interface ItemType {
  key: string; meshes: THREE.InstancedMesh[]; insts: ItemInst[]; cap: number;
  radius: number; height: number; minY: number; cx: number; cy: number; cz: number; hx: number; hy: number; hz: number; dirty: boolean;
}
interface ItemInst {
  id: number; type: ItemType; body: RAPIER.RigidBody | null; scale: number; idx: number; alive: boolean; isBomb: boolean;
  sx: number; sy: number; sz: number; sqx: number; sqy: number; sqz: number; sqw: number; awake: boolean;
  gx: number; gz: number;
  px: number; py: number; pz: number; pqx: number; pqy: number; pqz: number; pqw: number;
}

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  level: LevelData | null = null;
  endless = false;
  state: GameState = "loading";
  perfMode: PerfMode = (localStorage.getItem("sinkhole.perf") as PerfMode) || "balanced";
  timerPaused = localStorage.getItem("sinkhole.timerPaused") === "1";
  bombsEnabled = localStorage.getItem("sinkhole.bombs") === "1";
  goals: GoalState[] = [];
  timeLeft = 0;
  holeLevel = 1;
  collected = 0;

  private sun: THREE.DirectionalLight;
  private fog: THREE.Fog;
  private world: RAPIER.World | null = null;
  private kcc: RAPIER.KinematicCharacterController | null = null;
  private groundBody: RAPIER.RigidBody | null = null;
  private holeBody: RAPIER.RigidBody | null = null;
  private groundCollider: RAPIER.Collider | null = null;
  private holeCtrl: RAPIER.Collider | null = null;
  private colliderVerts = new Float32Array(0);
  private colliderIdx = new Uint32Array(0);
  private levelRoot = new THREE.Group();
  private holeGroup = new THREE.Group();
  private types = new Map<string, ItemType>();
  private items: ItemInst[] = [];
  private endlessSeed = 0;
  private endlessBiomeItems: Record<BiomeId, EndlessItemMeta[]> = { 0: [], 1: [], 2: [] };
  private endlessGiants: EndlessItemMeta[] = [];
  private endlessFloorMeshes: THREE.InstancedMesh[][] = [[], [], []];
  private endlessChunkMap = new Map<
    string,
    {
      cx: number;
      cz: number;
      biome: BiomeId;
      items: ItemInst[];
      landmark?: { x: number; z: number };
      pickup?: { kind: "speed" | "surge"; x: number; z: number; mesh: THREE.Mesh; collected: boolean };
    }
  >();
  private lastChunkX = 999999;
  private lastChunkZ = 999999;
  private chunkOffsetX = 0;
  private chunkOffsetZ = 0;
  private endlessDist = 0;
  private speedBoostT = 0;
  private flowStreak = 0;
  private endlessStats: EndlessStats = loadEndlessStats();
  private pendingToast = "";
  private lastHudEmitT = 0;
  private readonly pickupGeo = new THREE.OctahedronGeometry(0.42, 0);
  private readonly speedPickupMat = new THREE.MeshBasicMaterial({ color: 0xffd54f });
  private readonly surgePickupMat = new THREE.MeshBasicMaterial({ color: 0x38e8ff });
  private readonly cellSize = 2.0;
  private grid = new Map<string, ItemInst[]>();
  private activeItems = new Set<ItemInst>();
  private arena: THREE.Box3 | null = null;
  private groundMatCache = new Map<THREE.Material, THREE.Material>();
  private holePos = new THREE.Vector2();
  private prevHolePos = new THREE.Vector2();
  private renderHolePos = new THREE.Vector2();
  private holeVel = new THREE.Vector2();
  private holeVisual = CONFIG.holeBaseScale;
  private holePunch = 0;
  private camTarget = new THREE.Vector3();
  private camZoomApplied = -1;
  private shake = 0;
  private combo = 0;
  private lastCollectT = 0;
  private acc = 0;
  private lastT = 0;
  private lastTick = -1;
  private loadToken = 0;
  private frameCount = 0;
  private fpsFrames = 0;
  private fpsLastT = 0;
  private shadowDirty = true;
  private readonly isMobile = window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 768;
  private readonly sizeStep: number;
  private readonly maxSize: number;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly pq = new THREE.Quaternion();
  private readonly v3 = new THREE.Vector3();
  private readonly pv3 = new THREE.Vector3();
  private readonly s3 = new THREE.Vector3();

  constructor(private canvas: HTMLCanvasElement, private db: DB, private input: Joystick, private events: GameEvents) {
    this.sizeStep = db.sizeInfos?.sizeIncrementValue || 0.25;
    this.maxSize = db.sizeInfos?.holeActualMaxLevel || 10;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: window.devicePixelRatio < 1.5,
      stencil: true,
      powerPreference: "high-performance",
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.camera = new THREE.PerspectiveCamera(CONFIG.camFov, 1, 0.1, 400);
    const ambient = new THREE.AmbientLight(0xffffff, CONFIG.ambient * Math.PI);
    this.sun = new THREE.DirectionalLight(0xffffff, CONFIG.sun * Math.PI);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(CONFIG.shadowMapSize, CONFIG.shadowMapSize);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.camera.near = 0.5;
    this.applyPerfMode();
    const bg = new THREE.Color(0x9fd36a);
    this.scene.background = bg;
    this.fog = new THREE.Fog(bg.getHex(), 30, 80);
    this.scene.fog = this.fog;
    this.scene.add(ambient, this.sun, this.sun.target, this.levelRoot, this.holeGroup);
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    this.resize();
  }

  async init() {
    await RAPIER.init();
    const col = await loadJSON<{ vertices: number[]; indices: number[] }>("hole/collider.json");
    this.colliderVerts = new Float32Array(col.vertices);
    this.colliderIdx = new Uint32Array(col.indices);
    await this.buildHoleVisual();
    this.renderer.setAnimationLoop((t) => this.frame(t));
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.renderer.setAnimationLoop(null);
      } else {
        this.lastT = 0;
        this.fpsLastT = 0;
        this.fpsFrames = 0;
        this.renderer.setAnimationLoop((t) => this.frame(t));
      }
    });
  }

  setPerfMode(mode: PerfMode) {
    this.perfMode = mode;
    localStorage.setItem("sinkhole.perf", mode);
    this.applyPerfMode();
  }

  setTimerPaused(paused: boolean) {
    this.timerPaused = paused;
    localStorage.setItem("sinkhole.timerPaused", paused ? "1" : "0");
  }

  setBombsEnabled(enabled: boolean) {
    this.bombsEnabled = enabled;
    localStorage.setItem("sinkhole.bombs", enabled ? "1" : "0");
    if (!enabled) {
      for (const it of [...this.items]) {
        if (it.alive && it.isBomb) this.removeItem(it);
      }
    }
  }

  private applyPerfMode() {
    const maxDpr = this.perfMode === "maxfps" ? (this.isMobile ? 1.25 : 1.5) : (this.isMobile ? 1.5 : 2);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, maxDpr));
    this.renderer.shadowMap.enabled = this.perfMode === "balanced";
    this.shadowDirty = true;
    this.resize();
  }

  resize() {
    const p = this.canvas.parentElement!;
    const w = Math.max(1, p.clientWidth), h = Math.max(1, p.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w / h > 1 ? CONFIG.camFov * 0.88 : CONFIG.camFov;
    this.camera.updateProjectionMatrix();
  }

  // ------------------------------------------------------------------ hole visual
  private async buildHoleVisual() {
    const parts = await loadParts("hole/HoleGeo.glb", false);
    for (const p of parts) {
      const src = p.material as THREE.MeshStandardMaterial;
      const mat = new THREE.MeshBasicMaterial({ map: src.map ?? null, color: 0xffffff, side: THREE.FrontSide });
      const m = new THREE.Mesh(p.geometry, mat);
      m.renderOrder = 1;
      this.holeGroup.add(m);
    }
    const bottom = new THREE.Mesh(new THREE.CircleGeometry(CONFIG.holeInnerRadius * 1.02, 48), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    bottom.rotation.x = -Math.PI / 2;
    bottom.position.y = -0.74;
    this.holeGroup.add(bottom);
    // Stencil disk: marks the hole opening so ground tiles are not drawn there.
    const diskMat = new THREE.MeshBasicMaterial({
      colorWrite: false, depthWrite: false, depthTest: false,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc,
      stencilZPass: THREE.ReplaceStencilOp, stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp,
    });
    const disk = new THREE.Mesh(new THREE.CircleGeometry(CONFIG.holeOuterRadius * 0.985, 64), diskMat);
    disk.rotation.x = -Math.PI / 2;
    disk.position.y = 0.01;
    disk.renderOrder = -100;
    this.holeGroup.add(disk);
  }

  private groundMat(src: THREE.Material): THREE.Material {
    let m = this.groundMatCache.get(src);
    if (!m) {
      m = src.clone();
      m.stencilWrite = true;
      m.stencilRef = 1;
      m.stencilFunc = THREE.NotEqualStencilFunc;
      m.stencilFail = THREE.KeepStencilOp;
      m.stencilZFail = THREE.KeepStencilOp;
      m.stencilZPass = THREE.KeepStencilOp;
      m.stencilWriteMask = 0x00;
      this.groundMatCache.set(src, m);
    }
    return m;
  }

  // ------------------------------------------------------------------ level loading
  private envKey(type: number, theme: number): string | null {
    for (const k of [`${type}_${theme}`, `${type}_1`, `${type}_0`]) if (this.db.env[k]) return k;
    return null;
  }

  async loadLevel(n: number): Promise<boolean> {
    const token = ++this.loadToken;
    this.state = "loading";
    const lvl = await loadJSON<LevelData>(`levels/${n}.json`);
    const themes = this.db.themes?.length ? this.db.themes : [1];
    const theme = themes[(lvl.ea || 0) % themes.length];
    const envKeys = new Set<string>();
    for (const e of lvl.env) { const k = this.envKey(e[0], theme); if (k) envKeys.add(k); }
    const counts = new Map<string, number>();
    for (const it of lvl.items) { const k = String(it[0]); if (this.db.items[k]) counts.set(k, (counts.get(k) ?? 0) + 1); }
    const bombs = this.bombsEnabled && this.db.items["bomb"] ? Math.min(lvl.bombs || 0, 12) : 0;
    if (bombs > 0) counts.set("bomb", bombs);
    const envParts = new Map<string, Part[]>();
    const itemParts = new Map<string, Part[]>();
    await Promise.all([
      ...[...envKeys].map(async (k) => { envParts.set(k, await loadParts(`env/${this.db.env[k].file}`)); }),
      ...[...counts.keys()].map(async (k) => {
        try { itemParts.set(k, await loadParts(k === "bomb" ? "items/bomb.glb" : `items/${k}.glb`)); }
        catch (e) { console.warn("item load failed", k, e); }
      }),
    ]);
    if (token !== this.loadToken) return false;

    this.clearLevel();
    this.endless = false;
    const keep = new Set([...counts.keys()].map((k) => (k === "bomb" ? "items/bomb.glb" : `items/${k}.glb`)));
    pruneItemCache(keep);
    this.level = lvl;
    const world = new RAPIER.World({ x: 0, y: CONFIG.gravity, z: 0 });
    world.timestep = 1 / 60;
    this.world = world;
    this.kcc = world.createCharacterController(0.02);
    this.kcc.setSlideEnabled(true);
    this.groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.holeBody = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());

    this.buildEnv(lvl, theme, envParts);
    if (this.arena) {
      const c = this.arena.getCenter(this.v3);
      const depth = this.arena.max.z - this.arena.min.z;
      this.holePos.set(c.x, this.arena.max.z - Math.max(1.6, depth * 0.15));
    } else {
      this.holePos.set(0, 0);
    }
    this.buildItems(lvl, counts, itemParts, bombs);
    this.nudgeStartHole();
    this.setupGoals(lvl);

    this.holeLevel = 1;
    this.collected = 0;
    this.combo = 0;
    this.lastCollectT = 0;
    this.holeVel.set(0, 0);
    this.prevHolePos.copy(this.holePos);
    this.renderHolePos.copy(this.holePos);
    this.holeVisual = this.targetScale();
    this.holePunch = 0;
    this.placeHole(false);
    this.rebuildHoleColliders();
    this.timeLeft = lvl.time;
    this.lastTick = -1;
    this.shake = 0;
    this.acc = 0;
    this.shadowDirty = true;
    this.updateCamera(0, true);
    this.events.onTime(Math.ceil(this.timeLeft));
    this.events.onGoals(this.goals);
    this.events.onSize(1, 0);
    this.state = "ready";
    return true;
  }

  getEndlessStats(): EndlessStats {
    return this.endlessStats;
  }

  async loadEndless(): Promise<boolean> {
    const token = ++this.loadToken;
    this.state = "loading";

    const { byBiome, giants } = pickBiomeItems(this.db);
    const chosenKeys = new Set<string>();
    for (const b of [0, 1, 2] as BiomeId[]) for (const m of byBiome[b]) chosenKeys.add(m.key);
    for (const g of giants) chosenKeys.add(g.key);

    const itemParts = new Map<string, Part[]>();
    const [floor0, floor1, floor2, grassParts] = await Promise.all([
      loadParts(`env/${this.db.env["5_1"].file}`),
      loadParts(`env/${this.db.env["5_2"]?.file ?? this.db.env["5_1"].file}`),
      loadParts(`env/${this.db.env["5_3"]?.file ?? this.db.env["5_1"].file}`),
      loadParts(`env/${this.db.env["4_1"].file}`),
      ...[...chosenKeys].map(async (k) => {
        try { itemParts.set(k, await loadParts(`items/${k}.glb`)); }
        catch { /* skip */ }
      }),
    ]);
    if (token !== this.loadToken) return false;

    this.clearLevel();
    this.endless = true;
    this.level = null;
    this.endlessSeed = Math.floor(Math.random() * 1e9);
    this.endlessBiomeItems = byBiome;
    this.endlessGiants = giants;
    this.chunkOffsetX = 0;
    this.chunkOffsetZ = 0;
    this.lastChunkX = 999999;
    this.lastChunkZ = 999999;
    this.endlessDist = 0;
    this.speedBoostT = 0;
    this.flowStreak = 0;
    this.pendingToast = "";

    const keep = new Set([...itemParts.keys()].map((k) => `items/${k}.glb`));
    pruneItemCache(keep);

    const world = new RAPIER.World({ x: 0, y: CONFIG.gravity, z: 0 });
    world.timestep = 1 / 60;
    this.world = world;
    this.kcc = world.createCharacterController(0.02);
    this.kcc.setSlideEnabled(true);
    this.groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.holeBody = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());

    // 3 pooled biome floor layers (up to 7x7 chunks * 16 tiles/chunk = 784)
    const floorCap = 784;
    const floorSets = [floor0, floor1, floor2];
    for (let b = 0; b < 3; b++) {
      this.endlessFloorMeshes[b] = floorSets[b].map((p) => {
        const im = new THREE.InstancedMesh(p.geometry, this.groundMat(p.material), floorCap);
        im.receiveShadow = true;
        im.castShadow = false;
        im.frustumCulled = false;
        im.renderOrder = -50;
        im.count = 0;
        this.levelRoot.add(im);
        return im;
      });
    }
    for (const p of grassParts) {
      this.applySkyFromMaterial(p.material);
      break;
    }

    this.arena = null;
    this.holePos.set(0, 0);

    // Pre-allocate instanced item pools
    for (const [key, p] of itemParts) {
      const def = this.db.items[key];
      if (!def) continue;
      const radius = Math.max(def.max[0] - def.min[0], def.max[2] - def.min[2]) / 2;
      const cap = radius < 0.58 ? 220 : 80;
      const meshes = p.map((part) => {
        const im = new THREE.InstancedMesh(part.geometry, part.material, cap);
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        im.castShadow = false;
        im.receiveShadow = false;
        im.frustumCulled = false;
        im.count = 0;
        this.levelRoot.add(im);
        return im;
      });
      const height = Math.max(0.05, def.max[1] - def.min[1]);
      const cx = (def.min[0] + def.max[0]) * 0.5;
      const cy = (def.min[1] + def.max[1]) * 0.5;
      const cz = (def.min[2] + def.max[2]) * 0.5;
      const hx = (def.max[0] - def.min[0]) * 0.45;
      const hy = (def.max[1] - def.min[1]) * 0.48;
      const hz = (def.max[2] - def.min[2]) * 0.45;
      this.types.set(key, { key, meshes, insts: [], cap, radius, height, minY: def.min[1], cx, cy, cz, hx, hy, hz, dirty: true });
    }

    this.goals = [];
    this.holeLevel = 1;
    this.collected = 0;
    this.combo = 0;
    this.lastCollectT = 0;
    this.holeVel.set(0, 0);
    this.prevHolePos.copy(this.holePos);
    this.renderHolePos.copy(this.holePos);
    this.holeVisual = this.targetScale();
    this.holePunch = 0;
    this.placeHole(false);
    this.rebuildHoleColliders();
    this.updateEndlessChunks();

    this.timeLeft = 0;
    this.lastTick = -1;
    this.shake = 0;
    this.acc = 0;
    this.shadowDirty = true;
    this.updateCamera(0, true);
    this.events.onGoals([]);
    this.events.onSize(1, 0);
    this.events.onScore?.(0);
    this.state = "ready";
    return true;
  }

  private updateEndlessChunks() {
    const hcx = Math.floor((this.holePos.x + this.chunkOffsetX) / CHUNK_SIZE);
    const hcz = Math.floor((this.holePos.y + this.chunkOffsetZ) / CHUNK_SIZE);
    if (hcx === this.lastChunkX && hcz === this.lastChunkZ) return;
    this.lastChunkX = hcx;
    this.lastChunkZ = hcz;

    const R = this.holeLevel >= 6 ? 3 : 2;
    // Unload far chunks
    for (const [ckey, ch] of [...this.endlessChunkMap.entries()]) {
      if (Math.max(Math.abs(ch.cx - hcx), Math.abs(ch.cz - hcz)) > R + 1) {
        for (const it of ch.items) {
          if (it.alive) this.removeItem(it);
        }
        if (ch.pickup) this.levelRoot.remove(ch.pickup.mesh);
        this.endlessChunkMap.delete(ckey);
      }
    }

    // Load entering chunks
    for (let cx = hcx - R; cx <= hcx + R; cx++) {
      for (let cz = hcz - R; cz <= hcz + R; cz++) {
        const ckey = `${cx},${cz}`;
        if (this.endlessChunkMap.has(ckey)) continue;
        const layout = generateChunkLayout(this.endlessSeed, cx, cz, this.holeLevel, this.endlessBiomeItems, this.endlessGiants);
        const spawned: ItemInst[] = [];
        for (const pl of layout.placements) {
          const t = this.types.get(pl.key);
          if (!t || t.insts.length >= t.cap) continue;
          const sy = Math.sin(pl.ry * 0.5), cy = Math.cos(pl.ry * 0.5);
          const wx = pl.x - this.chunkOffsetX;
          const wz = pl.z - this.chunkOffsetZ;
          const inst = this.spawn(t, Number(pl.key), wx, pl.y, wz, 0, sy, 0, cy, 1);
          spawned.push(inst);
        }
        let pickup: { kind: "speed" | "surge"; x: number; z: number; mesh: THREE.Mesh; collected: boolean } | undefined;
        if (layout.pickup) {
          const px = layout.pickup.x - this.chunkOffsetX;
          const pz = layout.pickup.z - this.chunkOffsetZ;
          const mat = layout.pickup.kind === "speed" ? this.speedPickupMat : this.surgePickupMat;
          const mesh = new THREE.Mesh(this.pickupGeo, mat);
          mesh.position.set(px, 0.8, pz);
          this.levelRoot.add(mesh);
          pickup = { kind: layout.pickup.kind, x: px, z: pz, mesh, collected: false };
        }
        const landmark = layout.landmarkPos
          ? { x: layout.landmarkPos.x - this.chunkOffsetX, z: layout.landmarkPos.z - this.chunkOffsetZ }
          : undefined;
        this.endlessChunkMap.set(ckey, { cx, cz, biome: layout.biome, items: spawned, landmark, pickup });
      }
    }

    this.rebuildEndlessFloor();
  }

  private rebuildEndlessFloor() {
    const counts = [0, 0, 0];
    const m = new THREE.Matrix4();
    for (const ch of this.endlessChunkMap.values()) {
      const b = ch.biome;
      const baseX = ch.cx * CHUNK_SIZE - this.chunkOffsetX;
      const baseZ = ch.cz * CHUNK_SIZE - this.chunkOffsetZ;
      for (let tx = 0; tx < 4; tx++) {
        for (let tz = 0; tz < 4; tz++) {
          const idx = counts[b];
          if (idx >= 784) continue;
          m.makeTranslation(baseX + (tx + 0.5) * 5, -0.02, baseZ + (tz + 0.5) * 5);
          for (const im of this.endlessFloorMeshes[b]) im.setMatrixAt(idx, m);
          counts[b]++;
        }
      }
    }
    for (let b = 0; b < 3; b++) {
      for (const im of this.endlessFloorMeshes[b]) {
        im.count = counts[b];
        im.instanceMatrix.needsUpdate = true;
      }
    }
  }

  private recenterOrigin() {
    const shiftX = Math.trunc(this.holePos.x / CHUNK_SIZE) * CHUNK_SIZE;
    const shiftZ = Math.trunc(this.holePos.y / CHUNK_SIZE) * CHUNK_SIZE;
    if (shiftX === 0 && shiftZ === 0) return;
    this.chunkOffsetX += shiftX;
    this.chunkOffsetZ += shiftZ;
    this.holePos.x -= shiftX;
    this.holePos.y -= shiftZ;
    this.prevHolePos.x -= shiftX;
    this.prevHolePos.y -= shiftZ;
    this.renderHolePos.x -= shiftX;
    this.renderHolePos.y -= shiftZ;
    this.camTarget.x -= shiftX;
    this.camTarget.z -= shiftZ;

    this.grid.clear();
    for (const it of this.items) {
      if (!it.alive) continue;
      it.sx -= shiftX;
      it.sz -= shiftZ;
      it.px -= shiftX;
      it.pz -= shiftZ;
      if (it.body) {
        const p = it.body.translation();
        it.body.setTranslation({ x: p.x - shiftX, y: p.y, z: p.z - shiftZ }, false);
      }
      this.gridAdd(it, Math.floor(it.sx / this.cellSize), Math.floor(it.sz / this.cellSize));
    }
    for (const t of this.types.values()) t.dirty = true;
    for (const ch of this.endlessChunkMap.values()) {
      if (ch.landmark) { ch.landmark.x -= shiftX; ch.landmark.z -= shiftZ; }
      if (ch.pickup) {
        ch.pickup.x -= shiftX;
        ch.pickup.z -= shiftZ;
        ch.pickup.mesh.position.x = ch.pickup.x;
        ch.pickup.mesh.position.z = ch.pickup.z;
      }
    }
    this.placeHole(false);
    this.rebuildEndlessFloor();
  }

  private clearLevel() {
    for (const c of [...this.levelRoot.children]) {
      this.levelRoot.remove(c);
      if ((c as THREE.InstancedMesh).isInstancedMesh) (c as THREE.InstancedMesh).dispose();
    }
    this.types.clear();
    this.items = [];
    this.endlessChunkMap.clear();
    this.endlessFloorMeshes = [[], [], []];
    this.grid.clear();
    this.activeItems.clear();
    this.arena = null;
    if (this.world) {
      if (this.kcc) this.world.removeCharacterController(this.kcc);
      this.world.free();
    }
    this.world = null;
    this.kcc = null;
    this.groundBody = null;
    this.holeBody = null;
    this.groundCollider = null;
    this.holeCtrl = null;
  }

  private buildEnv(lvl: LevelData, theme: number, envParts: Map<string, Part[]>) {
    const world = this.world!;
    const bounds = new THREE.Box3();
    const wallVerts: number[] = [];
    const wallIdx: number[] = [];
    const batches = new Map<string, { part: Part; isGround: boolean; matrices: THREE.Matrix4[] }>();
    let skySet = false;
    for (const e of lvl.env) {
      const [type, x, y, z, qx, qy, qz, qw, sx, sy, sz] = e;
      const key = this.envKey(type, theme);
      const parts = key ? envParts.get(key) : undefined;
      if (!parts || !key) continue;
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(qx, qy, qz, qw), new THREE.Vector3(sx, sy, sz));
      const isGround = type === 4 || type === 5;
      for (let pi = 0; pi < parts.length; pi++) {
        const p = parts[pi];
        const bKey = `${key}#${pi}`;
        let batch = batches.get(bKey);
        if (!batch) {
          batch = { part: p, isGround, matrices: [] };
          batches.set(bKey, batch);
        }
        batch.matrices.push(m);
        if (type === 4 && !skySet) { skySet = this.applySkyFromMaterial(p.material); }
        if (type === 5) {
          const b = new THREE.Box3().setFromBufferAttribute(p.geometry.attributes.position as THREE.BufferAttribute).applyMatrix4(m);
          bounds.union(b);
        }
        if (!isGround) {
          const pos = p.geometry.attributes.position;
          const base = wallVerts.length / 3;
          for (let i = 0; i < pos.count; i++) {
            this.v3.fromBufferAttribute(pos as THREE.BufferAttribute, i).applyMatrix4(m);
            wallVerts.push(this.v3.x, this.v3.y, this.v3.z);
          }
          const idx = p.geometry.index;
          if (idx) for (let i = 0; i < idx.count; i++) wallIdx.push(base + idx.getX(i));
          else for (let i = 0; i < pos.count; i++) wallIdx.push(base + i);
        }
      }
    }
    for (const { part, isGround, matrices } of batches.values()) {
      const im = new THREE.InstancedMesh(part.geometry, isGround ? this.groundMat(part.material) : part.material, matrices.length);
      im.receiveShadow = true;
      im.castShadow = !isGround;
      if (isGround) im.renderOrder = -50;
      for (let i = 0; i < matrices.length; i++) im.setMatrixAt(i, matrices[i]);
      im.instanceMatrix.needsUpdate = true;
      this.levelRoot.add(im);
    }
    if (wallIdx.length) {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
      const cd = RAPIER.ColliderDesc.trimesh(new Float32Array(wallVerts), new Uint32Array(wallIdx))
        .setCollisionGroups(groups(G_WALL, G_ITEM | G_HOLE)).setFriction(0.3);
      world.createCollider(cd, body);
    }
    if (!bounds.isEmpty()) {
      this.arena = bounds;
    } else if (lvl.items.length) {
      const b = new THREE.Box3();
      for (const it of lvl.items) b.expandByPoint(this.v3.set(it[1], 0, it[3]));
      this.arena = b.expandByScalar(2);
    }
  }

  private applySkyFromMaterial(mat: THREE.Material): boolean {
    const m = mat as THREE.MeshToonMaterial;
    const img = m.map?.image as CanvasImageSource | undefined;
    if (!img) return false;
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 8;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0, 8, 8);
      const d = g.getImageData(0, 0, 8, 8).data;
      let r = 0, gg = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
      const n = d.length / 4;
      const col = new THREE.Color().setRGB(r / n / 255, gg / n / 255, b / n / 255, THREE.SRGBColorSpace).multiply(m.color);
      (this.scene.background as THREE.Color).copy(col);
      this.fog.color.copy(col);
      return true;
    } catch {
      return false;
    }
  }

  private buildItems(lvl: LevelData, counts: Map<string, number>, parts: Map<string, Part[]>, bombs: number) {
    const castItemShadows = lvl.items.length <= 400;
    for (const [key, cap] of counts) {
      const p = parts.get(key);
      const def = this.db.items[key];
      if (!p || !def) continue;
      const meshes = p.map((part) => {
        const im = new THREE.InstancedMesh(part.geometry, part.material, cap);
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        im.castShadow = castItemShadows;
        im.receiveShadow = false;
        im.frustumCulled = false;
        im.count = 0;
        this.levelRoot.add(im);
        return im;
      });
      const radius = Math.max(def.max[0] - def.min[0], def.max[2] - def.min[2]) / 2;
      const height = Math.max(0.05, def.max[1] - def.min[1]);
      const cx = (def.min[0] + def.max[0]) * 0.5;
      const cy = (def.min[1] + def.max[1]) * 0.5;
      const cz = (def.min[2] + def.max[2]) * 0.5;
      const hx = (def.max[0] - def.min[0]) * 0.45;
      const hy = (def.max[1] - def.min[1]) * 0.48;
      const hz = (def.max[2] - def.min[2]) * 0.45;
      this.types.set(key, { key, meshes, insts: [], cap, radius, height, minY: def.min[1], cx, cy, cz, hx, hy, hz, dirty: true });
    }
    for (const it of lvl.items) {
      const t = this.types.get(String(it[0]));
      if (t) this.spawn(t, it[0], it[1], it[2], it[3], it[4], it[5], it[6], it[7], it[8]);
    }
    const bt = this.types.get("bomb");
    if (bt && bombs > 0 && this.arena) {
      const s = 0.55 / Math.max(0.05, bt.radius * 2);
      const a = this.arena;
      let placed = 0;
      for (let tries = 0; tries < bombs * 40 && placed < bombs; tries++) {
        const x = THREE.MathUtils.lerp(a.min.x + 1, a.max.x - 1, Math.random());
        const z = THREE.MathUtils.lerp(a.min.z + 1, a.max.z - 1, Math.random());
        if (Math.hypot(x - this.holePos.x, z - this.holePos.y) < 2.5) continue;
        const blocked = this.items.some((i) => (i.sx - x) ** 2 + (i.sz - z) ** 2 < 0.8 * 0.8);
        if (blocked) continue;
        this.spawn(bt, -1, x, -bt.minY * s + 0.01, z, 0, 0, 0, 1, s);
        placed++;
      }
    }
  }

  private nudgeStartHole() {
    if (!this.arena || this.items.length === 0) return;
    const a = this.arena;
    const baseScale = CONFIG.holeBaseScale;
    const inner = CONFIG.holeInnerRadius * baseScale * 1.1;
    const margin = CONFIG.holeOuterRadius * baseScale * 0.5;
    const clampX = (x: number) => (a.max.x - a.min.x > 2 * margin ? THREE.MathUtils.clamp(x, a.min.x + margin, a.max.x - margin) : (a.min.x + a.max.x) / 2);
    const clampZ = (z: number) => (a.max.z - a.min.z > 2 * margin ? THREE.MathUtils.clamp(z, a.min.z + margin, a.max.z - margin) : (a.min.z + a.max.z) / 2);

    let bestX = this.holePos.x, bestZ = this.holePos.y;
    let bestScore = Infinity;
    for (const dz of [0, 0.8]) {
      for (const dx of [0, -1.2, 1.2]) {
        const cx = clampX(this.holePos.x + dx);
        const cz = clampZ(this.holePos.y + dz);
        let score = (dx === 0 && dz === 0) ? 0 : 0.05;
        for (const it of this.items) {
          const d2 = (it.sx - cx) ** 2 + (it.sz - cz) ** 2;
          const r = inner + it.type.radius * it.scale;
          if (it.isBomb && d2 < 2.2 * 2.2) score += 1000;
          else if (d2 < r * r) score += 1;
        }
        if (score < bestScore) { bestScore = score; bestX = cx; bestZ = cz; }
      }
    }
    this.holePos.set(bestX, bestZ);
  }

  private cellKey(gx: number, gz: number) { return `${gx},${gz}`; }

  private gridAdd(it: ItemInst, gx: number, gz: number) {
    it.gx = gx;
    it.gz = gz;
    const k = this.cellKey(gx, gz);
    let cell = this.grid.get(k);
    if (!cell) { cell = []; this.grid.set(k, cell); }
    cell.push(it);
  }

  private gridRemove(it: ItemInst) {
    const k = this.cellKey(it.gx, it.gz);
    const cell = this.grid.get(k);
    if (!cell) return;
    const idx = cell.indexOf(it);
    if (idx >= 0) {
      const last = cell.pop()!;
      if (idx < cell.length) cell[idx] = last;
      if (cell.length === 0) this.grid.delete(k);
    }
  }

  private spawn(t: ItemType, id: number, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number, s: number): ItemInst {
    const gx = Math.floor(x / this.cellSize);
    const gz = Math.floor(z / this.cellSize);
    const inst: ItemInst = {
      id, type: t, body: null, scale: s, idx: t.insts.length, alive: true, isBomb: t.key === "bomb",
      sx: x, sy: y, sz: z, sqx: qx, sqy: qy, sqz: qz, sqw: qw, awake: false, gx, gz,
      px: x, py: y, pz: z, pqx: qx, pqy: qy, pqz: qz, pqw: qw,
    };
    t.insts.push(inst);
    this.items.push(inst);
    this.gridAdd(inst, gx, gz);
    return inst;
  }

  private activateBody(it: ItemInst) {
    const world = this.world!;
    const t = it.type;
    const s = it.scale;
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(it.sx, it.sy, it.sz)
        .setRotation({ x: it.sqx, y: it.sqy, z: it.sqz, w: it.sqw })
        .setLinearDamping(CONFIG.itemLinearDamping)
        .setAngularDamping(CONFIG.itemAngularDamping)
        .setCanSleep(true),
    );
    const cd = RAPIER.ColliderDesc.cuboid(Math.max(0.03, t.hx * s), Math.max(0.03, t.hy * s), Math.max(0.03, t.hz * s))
      .setTranslation(t.cx * s, t.cy * s, t.cz * s)
      .setCollisionGroups(groups(G_ITEM, G_GROUND | G_ITEM | G_WALL))
      .setFriction(CONFIG.itemFriction)
      .setRestitution(CONFIG.itemRestitution)
      .setDensity(1);
    world.createCollider(cd, body);
    it.body = body;
    it.awake = true;
    it.px = it.sx; it.py = it.sy; it.pz = it.sz;
    it.pqx = it.sqx; it.pqy = it.sqy; it.pqz = it.sqz; it.pqw = it.sqw;
    this.activeItems.add(it);
  }

  private deactivateBody(it: ItemInst) {
    if (!it.body) return;
    const p = it.body.translation();
    const r = it.body.rotation();
    it.sx = p.x; it.sy = p.y; it.sz = p.z;
    it.sqx = r.x; it.sqy = r.y; it.sqz = r.z; it.sqw = r.w;
    it.px = p.x; it.py = p.y; it.pz = p.z;
    it.pqx = r.x; it.pqy = r.y; it.pqz = r.z; it.pqw = r.w;
    const ngx = Math.floor(p.x / this.cellSize);
    const ngz = Math.floor(p.z / this.cellSize);
    if (ngx !== it.gx || ngz !== it.gz) {
      this.gridRemove(it);
      this.gridAdd(it, ngx, ngz);
    }
    this.world?.removeRigidBody(it.body);
    it.body = null;
    it.awake = false;
    this.activeItems.delete(it);
    it.type.dirty = true;
  }

  private setupGoals(lvl: LevelData) {
    const present = new Map<number, number>();
    for (const it of this.items) if (!it.isBomb) present.set(it.id, (present.get(it.id) ?? 0) + 1);
    this.goals = [];
    if (lvl.goalType === 0) {
      for (const g of lvl.goals) {
        const amt = Math.min(g.amount, present.get(g.id) ?? 0);
        if (amt > 0) this.goals.push({ id: g.id, icon: this.db.items[String(g.id)]?.icon ?? null, total: amt, left: amt });
      }
    }
    if (this.goals.length === 0) {
      const total = this.items.filter((i) => !i.isBomb).length;
      const amt = lvl.pointAmount > 0 ? Math.min(lvl.pointAmount, total) : total;
      this.goals.push({ id: -1, icon: null, total: amt, left: amt });
    }
  }

  // ------------------------------------------------------------------ hole
  private targetScale() { return CONFIG.holeBaseScale + this.sizeStep * (this.holeLevel - 1); }

  private placeHole(kinematic: boolean) {
    const t = { x: this.holePos.x, y: 0, z: this.holePos.y };
    this.groundBody?.setTranslation(t, true);
    if (kinematic) this.holeBody?.setNextKinematicTranslation(t);
    else this.holeBody?.setTranslation(t, true);
  }

  private rebuildHoleColliders() {
    const world = this.world;
    if (!world || !this.groundBody || !this.holeBody) return;
    const s = this.targetScale();
    const cs = s * CONFIG.colliderScaleRatio;
    if (this.groundCollider) world.removeCollider(this.groundCollider, false);
    const v = new Float32Array(this.colliderVerts.length);
    for (let i = 0; i < v.length; i++) v[i] = this.colliderVerts[i] * cs;
    this.groundCollider = world.createCollider(
      RAPIER.ColliderDesc.trimesh(v, this.colliderIdx).setCollisionGroups(groups(G_GROUND, G_ITEM)).setFriction(CONFIG.holeFriction),
      this.groundBody,
    );
    if (this.holeCtrl) world.removeCollider(this.holeCtrl, false);
    this.holeCtrl = world.createCollider(
      RAPIER.ColliderDesc.cylinder(0.4, CONFIG.holeOuterRadius * s * CONFIG.holeWallRadiusRatio)
        .setTranslation(0, 0.45, 0)
        .setCollisionGroups(groups(G_HOLE, G_WALL)),
      this.holeBody,
    );
  }

  private moveHole(dt: number) {
    const v = this.input.value;
    const flowMul = this.endless ? 1 + Math.min(0.22, this.flowStreak * 0.025) + (this.speedBoostT > 0 ? 0.35 : 0) : 1;
    const speed = (CONFIG.holeSpeedBase + CONFIG.holeSpeedPerScale * this.holeVisual) * flowMul;
    const tx = v.x * speed, tz = v.y * speed;
    const k = 1 - Math.exp(-dt * CONFIG.holeAccel);
    this.holeVel.x += (tx - this.holeVel.x) * k;
    this.holeVel.y += (tz - this.holeVel.y) * k;
    if (v.x === 0 && v.y === 0 && this.holeVel.lengthSq() < 1e-5) {
      this.holeVel.set(0, 0);
      return;
    }
    const desired = { x: this.holeVel.x * dt, y: 0, z: this.holeVel.y * dt };
    let mx = desired.x, mz = desired.z;
    if (this.kcc && this.holeCtrl) {
      this.kcc.computeColliderMovement(this.holeCtrl, desired, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC, groups(G_HOLE, G_WALL));
      const mv = this.kcc.computedMovement();
      mx = mv.x; mz = mv.z;
      if (Math.abs(desired.x) > 1e-5 && Math.abs(mx) < Math.abs(desired.x) * 0.25) this.holeVel.x *= 0.2;
      if (Math.abs(desired.z) > 1e-5 && Math.abs(mz) < Math.abs(desired.z) * 0.25) this.holeVel.y *= 0.2;
    }
    this.holePos.x += mx;
    this.holePos.y += mz;
    if (this.endless) {
      this.endlessDist += Math.hypot(mx, mz);
    } else if (this.arena) {
      const m = CONFIG.holeOuterRadius * this.targetScale() * 0.5;
      const a = this.arena;
      this.holePos.x = a.max.x - a.min.x > 2 * m ? THREE.MathUtils.clamp(this.holePos.x, a.min.x + m, a.max.x - m) : (a.min.x + a.max.x) / 2;
      this.holePos.y = a.max.z - a.min.z > 2 * m ? THREE.MathUtils.clamp(this.holePos.y, a.min.z + m, a.max.z - m) : (a.min.z + a.max.z) / 2;
    }
    this.placeHole(true);
  }

  // ------------------------------------------------------------------ simulation
  private snapshotPose(it: ItemInst) {
    if (!it.body) return;
    const p = it.body.translation();
    const r = it.body.rotation();
    it.px = p.x; it.py = p.y; it.pz = p.z;
    it.pqx = r.x; it.pqy = r.y; it.pqz = r.z; it.pqw = r.w;
  }

  private fixedStep(dt: number) {
    const world = this.world!;
    this.prevHolePos.copy(this.holePos);
    if (this.state === "playing") this.moveHole(dt);

    const s = this.targetScale();
    const hx = this.holePos.x, hz = this.holePos.y;
    const inner = CONFIG.holeInnerRadius * s;
    const outer = CONFIG.holeOuterRadius * s;
    const wakeR = outer + 0.12;
    const spawnR = outer + 0.15;
    const despawnR = outer + 1.5;
    const collectY = -CONFIG.collectDepth * s;

    // Query only spatial grid cells near the hole rim
    const maxR = spawnR + 3.0;
    const minGX = Math.floor((hx - maxR) / this.cellSize);
    const maxGX = Math.floor((hx + maxR) / this.cellSize);
    const minGZ = Math.floor((hz - maxR) / this.cellSize);
    const maxGZ = Math.floor((hz + maxR) / this.cellSize);

    for (let gx = minGX; gx <= maxGX; gx++) {
      for (let gz = minGZ; gz <= maxGZ; gz++) {
        const cell = this.grid.get(this.cellKey(gx, gz));
        if (!cell) continue;
        for (let i = 0; i < cell.length; i++) {
          const it = cell[i];
          if (!it.alive || it.body) continue;
          const itemR = it.type.radius * it.scale;
          const sr = spawnR + itemR;
          const d2 = (it.sx - hx) ** 2 + (it.sz - hz) ** 2;
          if (d2 < sr * sr) this.activateBody(it);
        }
      }
    }

    for (const it of this.activeItems) {
      if (!it.alive || !it.body) continue;
      if (it.awake) {
        this.snapshotPose(it);
      } else {
        const itemR = it.type.radius * it.scale;
        const wr = wakeR + itemR;
        const d2 = (it.sx - hx) ** 2 + (it.sz - hz) ** 2;
        if (d2 < wr * wr || !it.body.isSleeping()) {
          it.body.wakeUp();
          it.awake = true;
          this.snapshotPose(it);
        }
      }
    }

    world.step();

    for (const it of [...this.activeItems]) {
      if (!it.alive || !it.body) continue;
      if (!it.awake) {
        const itemR = it.type.radius * it.scale;
        const dr = despawnR + itemR;
        if ((it.sx - hx) ** 2 + (it.sz - hz) ** 2 > dr * dr) {
          this.deactivateBody(it);
        }
        continue;
      }

      const p = it.body.translation();
      it.sx = p.x;
      it.sy = p.y;
      it.sz = p.z;
      if (p.y < collectY) { this.collect(it); continue; }

      const dx = p.x - hx, dz = p.z - hz;
      const itemR = it.type.radius * it.scale;
      const wr = wakeR + itemR;
      const dr = despawnR + itemR;
      const d2 = dx * dx + dz * dz;

      if (d2 < wr * wr) {
        if (it.body.isSleeping()) it.body.wakeUp();
        if (p.y < -0.04 && Math.sqrt(d2) < inner * 1.05) {
          const lv = it.body.linvel();
          it.body.setLinvel({
            x: (hx - p.x) * 6,
            y: Math.min(lv.y, -2.5),
            z: (hz - p.z) * 6,
          }, true);
        }
      } else if (it.body.isSleeping()) {
        if (d2 > dr * dr) {
          this.deactivateBody(it);
        } else {
          const r = it.body.rotation();
          it.sqx = r.x; it.sqy = r.y; it.sqz = r.z; it.sqw = r.w;
          const ngx = Math.floor(p.x / this.cellSize);
          const ngz = Math.floor(p.z / this.cellSize);
          if (ngx !== it.gx || ngz !== it.gz) {
            this.gridRemove(it);
            this.gridAdd(it, ngx, ngz);
          }
          it.type.dirty = true;
          it.awake = false;
        }
      }
    }

    if (this.endless && this.state === "playing") {
      const pickR = outer + 0.6;
      for (const ch of this.endlessChunkMap.values()) {
        const pk = ch.pickup;
        if (!pk || pk.collected) continue;
        if ((pk.x - hx) ** 2 + (pk.z - hz) ** 2 < pickR * pickR) {
          pk.collected = true;
          this.levelRoot.remove(pk.mesh);
          if (pk.kind === "speed") {
            this.speedBoostT = 7;
            this.pendingToast = "⚡ Turbo Speed!";
            sfx.play("SpeedBooster");
          } else {
            this.collected += 8;
            this.pendingToast = "+8 Size Surge!";
            sfx.play("BoosterCollect");
            this.checkGrowth();
          }
        }
      }
      if (Math.abs(this.holePos.x) > 500 || Math.abs(this.holePos.y) > 500) {
        this.recenterOrigin();
      }
      this.updateEndlessChunks();
    }
  }

  private removeItem(it: ItemInst) {
    if (!it.alive) return;
    it.alive = false;
    this.activeItems.delete(it);
    this.gridRemove(it);
    const t = it.type;
    const last = t.insts.pop()!;
    if (last !== it) { t.insts[it.idx] = last; last.idx = it.idx; }
    t.dirty = true;
    if (it.body) {
      this.world?.removeRigidBody(it.body);
      it.body = null;
    }
  }

  private collect(it: ItemInst) {
    this.removeItem(it);
    if (this.state !== "playing") return;
    if (it.isBomb) {
      sfx.play("Bomb");
      this.shake = 0.5;
      navigator.vibrate?.(200);
      this.finish(false, "bomb");
      return;
    }
    this.collected++;
    this.holePunch = Math.max(this.holePunch, 0.06);
    const now = performance.now();
    this.combo = now - this.lastCollectT < 650 ? Math.min(this.combo + 1, 14) : 0;
    this.lastCollectT = now;
    const rate = 0.94 + this.combo * 0.035;
    if (this.endless) {
      this.flowStreak = Math.min(12, this.flowStreak + 1);
      this.events.onScore?.(this.collected);
      sfx.play("CollectGoalItem", { throttleMs: 45, rate });
      navigator.vibrate?.(10);
      this.checkGrowth();
      return;
    }
    const gi = this.goals.findIndex((g) => (g.id === it.id || g.id === -1) && g.left > 0);
    if (gi >= 0) {
      const g = this.goals[gi];
      g.left--;
      sfx.play("CollectGoalItem", { throttleMs: 45, rate });
      navigator.vibrate?.(10);
      this.events.onCollect(gi, this.holeScreen());
      if (g.left === 0) sfx.play("GoalComplete");
      this.events.onGoals(this.goals);
      if (this.goals.every((x) => x.left === 0)) this.finish(true);
    } else {
      sfx.play("CollectItem", { throttleMs: 45, volume: 0.7, rate });
    }
    this.checkGrowth();
  }

  private checkGrowth() {
    const infos = this.db.sizeInfos?.levelSizeInfos ?? [];
    const req = (l: number) => {
      if (this.endless) return Math.round(8 * l + 2 * l * (l - 1));
      return infos.find((s) => s.sizeLevel === l)?.requiredAmount;
    };
    const capLevel = this.endless ? 999 : this.maxSize;
    let grew = false;
    while (this.holeLevel < capLevel) {
      const r = req(this.holeLevel);
      if (r === undefined || this.collected < r) break;
      this.holeLevel++;
      grew = true;
    }
    if (grew) {
      sfx.play("HoleGrow");
      this.holePunch = 0.22;
      this.rebuildHoleColliders();
      if (this.endless && this.holeLevel % 5 === 0) this.pendingToast = `Size ${this.holeLevel}!`;
    }
    const prev = this.holeLevel > 1 ? req(this.holeLevel - 1) ?? 0 : 0;
    const next = req(this.holeLevel);
    const prog = next === undefined || this.holeLevel >= capLevel ? 1 : (this.collected - prev) / Math.max(1, next - prev);
    this.events.onSize(this.holeLevel, THREE.MathUtils.clamp(prog, 0, 1));
  }

  private finish(win: boolean, reason: FailReason = "time") {
    if (this.state !== "playing") return;
    this.state = win ? "won" : "failed";
    this.input.enabled = false;
    this.input.reset();
    if (win) {
      sfx.play("GameComplete");
      setTimeout(() => sfx.play("GameWinConfetti"), 250);
      setTimeout(() => this.events.onWin(), 900);
    } else {
      if (reason === "time") sfx.play("GameFail");
      else setTimeout(() => sfx.play("GameFail"), 600);
      setTimeout(() => this.events.onFail(reason), reason === "bomb" ? 1200 : 700);
    }
  }

  private holeScreen() {
    this.v3.set(this.renderHolePos.x, 0, this.renderHolePos.y).project(this.camera);
    const r = this.canvas.getBoundingClientRect();
    return { x: (this.v3.x * 0.5 + 0.5) * r.width, y: (-this.v3.y * 0.5 + 0.5) * r.height };
  }

  // ------------------------------------------------------------------ public controls
  start() { if (this.state === "ready") { this.state = "playing"; this.input.enabled = true; } }
  pause() { if (this.state === "playing") { this.state = "paused"; this.input.enabled = false; this.input.reset(); this.holeVel.set(0, 0); } }
  resume() { if (this.state === "paused") { this.state = "playing"; this.input.enabled = true; this.lastT = 0; } }

  // ------------------------------------------------------------------ frame loop
  private syncTypes(alpha: number): boolean {
    let anyActive = false;
    const touched = new Set<ItemType>();
    for (const t of this.types.values()) {
      if (!t.dirty) continue;
      const n = t.insts.length;
      for (let i = 0; i < n; i++) {
        const it = t.insts[i];
        if (it.awake && it.body) {
          const p = it.body.translation();
          const r = it.body.rotation();
          this.pv3.set(it.px, it.py, it.pz);
          this.v3.set(p.x, p.y, p.z);
          this.v3.lerpVectors(this.pv3, this.v3, alpha);
          this.pq.set(it.pqx, it.pqy, it.pqz, it.pqw);
          this.q.set(r.x, r.y, r.z, r.w);
          this.pq.slerp(this.q, alpha);
          const depthFade = this.v3.y < -0.2 * this.holeVisual
            ? THREE.MathUtils.clamp(1 + (this.v3.y + 0.2 * this.holeVisual) / (0.85 * this.holeVisual), 0.25, 1)
            : 1;
          this.m4.compose(this.v3, this.pq, this.s3.setScalar(it.scale * depthFade));
          anyActive = true;
        } else {
          this.m4.compose(this.v3.set(it.sx, it.sy, it.sz), this.q.set(it.sqx, it.sqy, it.sqz, it.sqw), this.s3.setScalar(it.scale));
        }
        for (const m of t.meshes) m.setMatrixAt(i, this.m4);
      }
      for (const m of t.meshes) { m.count = n; m.instanceMatrix.needsUpdate = true; }
      t.dirty = false;
      touched.add(t);
    }

    for (const it of this.activeItems) {
      if (!it.alive || !it.awake || !it.body || touched.has(it.type)) continue;
      const p = it.body.translation();
      const r = it.body.rotation();
      this.pv3.set(it.px, it.py, it.pz);
      this.v3.set(p.x, p.y, p.z);
      this.v3.lerpVectors(this.pv3, this.v3, alpha);
      this.pq.set(it.pqx, it.pqy, it.pqz, it.pqw);
      this.q.set(r.x, r.y, r.z, r.w);
      this.pq.slerp(this.q, alpha);
      const depthFade = this.v3.y < -0.2 * this.holeVisual
        ? THREE.MathUtils.clamp(1 + (this.v3.y + 0.2 * this.holeVisual) / (0.85 * this.holeVisual), 0.25, 1)
        : 1;
      this.m4.compose(this.v3, this.pq, this.s3.setScalar(it.scale * depthFade));
      for (const m of it.type.meshes) {
        m.setMatrixAt(it.idx, this.m4);
        m.instanceMatrix.needsUpdate = true;
      }
      anyActive = true;
    }
    return anyActive;
  }

  private updateCamera(dt: number, snap = false) {
    const zoom = 1 + (CONFIG.camZoomPerLevel * Math.max(0, this.holeVisual - CONFIG.holeBaseScale)) / this.sizeStep;
    const [ox, oy, oz] = CONFIG.camOffset;
    const hx = snap ? this.holePos.x : this.renderHolePos.x;
    const hz = snap ? this.holePos.y : this.renderHolePos.y;
    this.v3.set(hx, 0, hz + CONFIG.camLookAhead * zoom);
    if (snap) this.camTarget.copy(this.v3);
    else this.camTarget.lerp(this.v3, 1 - Math.exp(-dt * CONFIG.camFollow));
    this.camera.position.set(this.camTarget.x + ox * zoom, this.camTarget.y + oy * zoom, this.camTarget.z + oz * zoom);
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt);
      const a = this.shake * 0.3;
      this.camera.position.x += (Math.random() - 0.5) * a;
      this.camera.position.y += (Math.random() - 0.5) * a;
    }
    this.camera.lookAt(this.camTarget);
    this.sun.position.set(this.camTarget.x + 4, 16, this.camTarget.z + 5);
    this.sun.target.position.copy(this.camTarget);
    if (snap || Math.abs(zoom - this.camZoomApplied) > 0.02) {
      this.camZoomApplied = zoom;
      const e = CONFIG.shadowExtent * zoom;
      const sc = this.sun.shadow.camera;
      sc.left = -e; sc.right = e; sc.top = e; sc.bottom = -e; sc.far = Math.max(60, 60 * zoom);
      sc.updateProjectionMatrix();
      this.camera.far = Math.max(400, 120 * zoom);
      this.camera.updateProjectionMatrix();
      const dist = Math.hypot(oy, oz) * zoom;
      this.fog.near = dist * 2.2;
      this.fog.far = dist * 5;
    }
  }

  private frame(tMs: number) {
    const now = tMs / 1000;
    const dt = this.lastT ? Math.min(0.05, now - this.lastT) : 0;
    this.lastT = now;

    this.frameCount++;
    this.fpsFrames++;
    if (this.fpsLastT === 0) this.fpsLastT = tMs;
    else if (tMs - this.fpsLastT >= 500) {
      this.events.onFps?.(Math.round((this.fpsFrames * 1000) / (tMs - this.fpsLastT)));
      this.fpsFrames = 0;
      this.fpsLastT = tMs;
    }

    if (this.world && (this.state === "playing" || this.state === "won" || this.state === "failed")) {
      this.acc += dt;
      let n = 0;
      while (this.acc >= 1 / 60 && n < CONFIG.maxSubSteps) { this.fixedStep(1 / 60); this.acc -= 1 / 60; n++; }
      if (n >= CONFIG.maxSubSteps) this.acc = 0;
    }
    if (this.endless && this.state === "playing") {
      if (this.speedBoostT > 0) this.speedBoostT = Math.max(0, this.speedBoostT - dt);
      if (this.flowStreak > 0 && performance.now() - this.lastCollectT > 1500) this.flowStreak = 0;
      for (const ch of this.endlessChunkMap.values()) {
        const pk = ch.pickup;
        if (pk && !pk.collected) {
          pk.mesh.rotation.y += dt * 2.4;
          pk.mesh.position.y = 0.8 + Math.sin(now * 3.5 + pk.x) * 0.18;
        }
      }
      if (tMs - this.lastHudEmitT >= 100) {
        this.lastHudEmitT = tMs;
        // Personal bests
        const distM = Math.round(this.endlessDist);
        let dirtyStats = false;
        if (this.holeLevel > this.endlessStats.bestSize) { this.endlessStats.bestSize = this.holeLevel; dirtyStats = true; }
        if (this.collected > this.endlessStats.bestEaten) { this.endlessStats.bestEaten = this.collected; dirtyStats = true; }
        if (distM > this.endlessStats.bestDist) { this.endlessStats.bestDist = distM; dirtyStats = true; }
        if (dirtyStats) saveEndlessStats(this.endlessStats);

        // Nearest landmark edge pointer when holeLevel >= 2
        let landmark: { x: number; y: number; dist: number } | null = null;
        if (this.holeLevel >= 2) {
          let bestD2 = Infinity;
          let bestL: { x: number; z: number } | null = null;
          for (const ch of this.endlessChunkMap.values()) {
            if (!ch.landmark) continue;
            const d2 = (ch.landmark.x - this.renderHolePos.x) ** 2 + (ch.landmark.z - this.renderHolePos.y) ** 2;
            if (d2 < bestD2) { bestD2 = d2; bestL = ch.landmark; }
          }
          if (bestL && bestD2 > 16) {
            this.v3.set(bestL.x, 0.5, bestL.z).project(this.camera);
            let sx = this.v3.x;
            let sy = -this.v3.y;
            if (this.v3.z > 1) { sx = -sx; sy = -sy; }
            const mag = Math.max(Math.abs(sx), Math.abs(sy), 1);
            landmark = { x: sx / mag, y: sy / mag, dist: Math.round(Math.sqrt(bestD2)) };
          }
        }
        const boostText = this.speedBoostT > 0 ? "⚡ TURBO" : this.flowStreak >= 4 ? `🔥 x${this.flowStreak}` : "";
        const milestone = this.pendingToast || undefined;
        this.pendingToast = "";
        this.events.onEndlessHud?.({ eaten: this.collected, dist: distM, flow: this.flowStreak, boostText, landmark, milestone });
      }
    }
    if (this.state === "playing" && !this.endless && !this.timerPaused) {
      this.timeLeft -= dt;
      const sec = Math.max(0, Math.ceil(this.timeLeft));
      if (sec !== this.lastTick) {
        this.lastTick = sec;
        this.events.onTime(sec);
        if (sec <= 10 && sec > 0) sfx.play("ClockTick", { throttleMs: 0 });
      }
      if (this.timeLeft <= 0) this.finish(false, "time");
    }
    const alpha = THREE.MathUtils.clamp(this.acc * 60, 0, 1);
    this.renderHolePos.lerpVectors(this.prevHolePos, this.holePos, alpha);
    const target = this.targetScale();
    this.holeVisual += (target - this.holeVisual) * (1 - Math.exp(-dt * 7));
    this.holePunch *= Math.exp(-dt * 12);
    this.holeGroup.position.set(this.renderHolePos.x, 0, this.renderHolePos.y);
    this.holeGroup.scale.setScalar(this.holeVisual * (1 + this.holePunch));
    const anyActive = this.world ? this.syncTypes(alpha) : false;
    this.updateCamera(dt);
    if (this.renderer.shadowMap.enabled) {
      const activePlay = this.state === "playing" || this.state === "won" || this.state === "failed";
      const moving = (activePlay && (this.holeVel.lengthSq() > 1e-4 || anyActive)) || this.shadowDirty;
      const dense = this.items.length > 800;
      if (moving && (!dense || this.frameCount % 2 === 0 || this.shadowDirty)) {
        this.renderer.shadowMap.needsUpdate = true;
        this.shadowDirty = false;
      }
    }
    this.renderer.render(this.scene, this.camera);
  }
}
