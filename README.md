# SinkHole

3D hole-physics arcade game in the browser, built with **Three.js**, **Rapier3D (WASM)**, **TypeScript**, and **Vite**.

Zero ads. Zero tracking. Zero external assets — every 3D mesh, collider, sound effect, and level is generated procedurally in ~900 KB gzipped.

![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178c6?style=flat-square)
![Three.js](https://img.shields.io/badge/Three.js-0.170-000000?style=flat-square)
![Rapier3D](https://img.shields.io/badge/Rapier3D-WASM-ef4444?style=flat-square)
![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)

<p align="center">
  <img src="docs/demo.gif" alt="SinkHole gameplay in Level Mode and Endless Mode" width="720" />
</p>

> Full 720p gameplay capture: [`docs/demo.mp4`](docs/demo.mp4)

---

## Highlights

- **No Ads, No Energy Timers, No Paywalls** — Opens directly into gameplay with no banners, interstitials, or forced waits.
- **100 Procedural Levels** — Deterministic levels (`1`–`100`) with Normal, Hard, and Super Hard tiers, target item goals, and an instant **Jump to Level** picker (`?level=N` URL param also supported).
- **∞ Endless Open-World Mode** — Infinite chunk-streamed `20×20m` world across 3 biomes, giant landmarks with an edge-of-screen directional radar, `Turbo Speed` / `Size Surge` pickups, and `localStorage` personal bests (`?mode=endless`).
- **Rule & Graphics Toggles** — Flip **Bombs (`Off`/`On`)**, freeze **Timer (`On`/`Paused`)** from the menu or by clicking the live HUD clock, and switch between **Balanced** (shadows + higher DPR) and **Max FPS**.
- **100% Procedural Assets** — Cel-shaded multi-part 3D models (`MeshToonMaterial`), procedural trimesh pit collider, Web Audio API synthesized SFX, and SVG/CSS UI. No external asset packs or network fetches.

## Controls

| Action | Desktop | Touch / Mouse |
| :--- | :--- | :--- |
| Move hole | `WASD` or `Arrow Keys` | Drag anywhere (virtual joystick) |
| Start / Quick play | `Enter` or `Space` | Tap `Play` or `∞ Endless Mode` |
| Pause / Resume | `Esc` (auto-pauses on tab switch) | Tap `‖` button |
| Freeze / Resume timer | — | Click the HUD clock |

## Run Locally

```bash
git clone https://github.com/zklq1g/Hole-it.git
cd Hole-it
npm install
npm run dev
```

Production build & preview:

```bash
npm run build
npm run preview
```

Deploy to Vercel:

```bash
npx vercel --prod
```

## Architecture Notes

- **Stencil Ground Cutout** (`src/game.ts`) — A stencil-write disk travels with the hole (`renderOrder = -100`) so ground meshes skip fragments inside the rim, revealing the dark pit shaft beneath without boolean mesh CSG.
- **Spatial-Grid Lazy Physics** (`src/game.ts`) — Static items stay as lightweight `InstancedMesh` transforms until the hole enters their `2×2m` spatial cell, keeping hundreds of objects at 60 FPS in Rapier WASM.
- **Origin Recentering** (`src/game.ts`, `src/endless.ts`) — Endless Mode shifts world coordinates back toward `(0, 0)` every `500m` to prevent floating-point jitter during long runs.

## License

[MIT](LICENSE)
