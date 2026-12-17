import "./style.css";
import { Game, type GameEvents, type GoalState, type FailReason } from "./game";
import { type DB, loadJSON, uiUrl, iconUrl } from "./assets";
import { Joystick } from "./input";
import { sfx } from "./audio";

const LS_KEY = "sinkhole.level";
const canvas = document.getElementById("game") as HTMLCanvasElement;
const ui = document.getElementById("ui")!;

ui.innerHTML = `
<div id="loading" class="screen loading"><img class="splash-logo" src="${uiUrl("splashlogo")}" alt=""/><div class="loading-text" id="loading-text">Loading…</div></div>
<div id="hud" class="hud hidden">
  <div class="hud-top">
    <button id="btn-pause" class="icon-btn" aria-label="Pause"><img src="${uiUrl("pause-Icn")}" alt=""/></button>
    <button class="timer" id="timer" title="Click to pause/resume timer"><img class="clock" src="${uiUrl("clock-body")}" alt=""/><span id="timer-text">0:00</span><span id="timer-state" class="timer-state"></span></button>
    <div class="hud-right"><div class="fps-pill" id="hud-fps">-- FPS</div><div class="level-pill" id="hud-level">Lv 1</div></div>
  </div>
  <div class="goals" id="goals"></div>
  <div id="landmark-ptr" class="landmark-ptr hidden"><span class="lm-arrow">▲</span><span id="lm-dist">0m</span></div>
  <div id="toast" class="toast hidden"></div>
  <div class="size-bar" id="size-bar"><div class="size-fill" id="size-fill"></div><span id="size-text">Size 1</span></div>
</div>
<div id="home" class="screen home hidden">
  <div class="home-top"><button id="btn-bombs" class="perf-btn" aria-label="Bombs toggle">Bombs: Off</button><button id="btn-timer" class="perf-btn" aria-label="Timer toggle">Timer: On</button><button id="btn-perf" class="perf-btn" aria-label="Performance mode">Balanced</button><button id="btn-mute" class="icon-btn" aria-label="Sound">🔊</button></div>
  <div class="home-title">SINKHOLE</div>
  <div class="diff-banner" id="home-diff"></div>
  <div class="level-select">
    <button id="lvl-prev" class="arrow-btn" aria-label="Previous level">‹</button>
    <button id="lvl-jump" class="level-badge" title="Click to jump to a level"><span>Level</span><b id="home-level">1</b></button>
    <button id="lvl-next" class="arrow-btn" aria-label="Next level">›</button>
  </div>
  <div class="goal-preview" id="home-goals"></div>
  <button id="btn-play" class="img-btn play">Play</button>
  <button id="btn-endless" class="endless-btn">∞ Endless Mode</button>
  <div class="hint">Drag anywhere (or use WASD / arrow keys) to move the hole</div>
</div>
<div id="panel" class="screen modal hidden"><div class="card" id="panel-card"></div></div>
<div id="busy" class="busy hidden"><div class="spinner"></div></div>
`;

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const loading = el("loading"), hud = el("hud"), home = el("home"), panel = el("panel"), panelCard = el("panel-card"), busy = el("busy");
const goalsEl = el("goals"), timerEl = el("timer"), timerText = el("timer-text"), sizeFill = el("size-fill"), sizeText = el("size-text");
const sizeBar = el("size-bar"), landmarkPtr = el("landmark-ptr"), lmDist = el("lm-dist"), toastEl = el("toast");
let toastTimer = 0;
function showToast(msg: string) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.add("hidden"), 1800);
}
const show = (e: HTMLElement) => e.classList.remove("hidden");
const hide = (e: HTMLElement) => e.classList.add("hidden");
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

let db: DB;
let game: Game;
let current = 1;

const goalIcon = (g: GoalState) => (g.icon ? iconUrl(g.icon) : uiUrl("icn-goal-card"));

function renderGoals(container: HTMLElement, goals: GoalState[]) {
  container.innerHTML = goals.map((g, i) => `
    <div class="goal ${g.left === 0 ? "done" : ""}" data-i="${i}">
      <img class="goal-icon" src="${goalIcon(g)}" alt=""/>
      <span class="goal-count">${g.left}</span>
      <img class="goal-tick" src="${uiUrl("tick")}" alt=""/>
    </div>`).join("");
}

function updateGoals(goals: GoalState[]) {
  const cards = goalsEl.children;
  if (cards.length !== goals.length) { renderGoals(goalsEl, goals); return; }
  goals.forEach((g, i) => {
    const c = cards[i] as HTMLElement;
    c.querySelector(".goal-count")!.textContent = String(g.left);
    c.classList.toggle("done", g.left === 0);
  });
}

const events: GameEvents = {
  onTime(sec) { timerText.textContent = fmt(sec); timerEl.classList.toggle("warn", sec <= 10); },
  onGoals(goals) { updateGoals(goals); },
  onCollect(gi) {
    const card = goalsEl.children[gi] as HTMLElement | undefined;
    if (!card) return;
    card.classList.remove("pulse");
    void card.offsetWidth;
    card.classList.add("pulse");
  },
  onSize(level, prog) { sizeFill.style.width = `${Math.round(prog * 100)}%`; sizeText.textContent = `Size ${level}`; },
  onScore(eaten) { if (game.endless) timerText.textContent = `∞ ${eaten}`; },
  onEndlessHud(info) {
    if (!game.endless) return;
    const boost = info.boostText ? ` · ${info.boostText}` : "";
    timerText.textContent = `∞ ${info.eaten} · ${info.dist}m${boost}`;
    sizeBar.classList.toggle("flow", info.flow >= 4 || info.boostText.includes("TURBO"));
    if (info.milestone) showToast(info.milestone);
    if (info.landmark) {
      landmarkPtr.classList.remove("hidden");
      const r = ui.getBoundingClientRect();
      const pad = 42;
      const px = r.width / 2 + info.landmark.x * (r.width / 2 - pad);
      const py = r.height / 2 + info.landmark.y * (r.height / 2 - pad - 30);
      landmarkPtr.style.left = `${px}px`;
      landmarkPtr.style.top = `${py}px`;
      const deg = (Math.atan2(info.landmark.x, -info.landmark.y) * 180) / Math.PI;
      (landmarkPtr.querySelector(".lm-arrow") as HTMLElement).style.transform = `rotate(${deg}deg)`;
      lmDist.textContent = `★ ${info.landmark.dist}m`;
    } else {
      landmarkPtr.classList.add("hidden");
    }
  },
  onFps(fps) { el("hud-fps").textContent = `${fps} FPS`; },
  onWin() { showWin(); },
  onFail(r) { showFail(r); },
};

async function selectLevel(n: number) {
  const total = db.levels.length;
  current = ((n - 1 + total) % total) + 1;
  el("home-level").textContent = String(current);
  show(busy);
  const ok = await game.loadLevel(current);
  hide(busy);
  if (!ok) return;
  const lvl = game.level!;
  const diff = el("home-diff");
  diff.textContent = lvl.difficulty >= 2 ? "SUPER HARD" : lvl.difficulty === 1 ? "HARD" : "";
  diff.className = `diff-banner ${lvl.difficulty >= 2 ? "super" : lvl.difficulty === 1 ? "hard" : ""}`;
  renderGoals(el("home-goals"), game.goals);
  el("hud-level").textContent = `Lv ${current}`;
}

function showHome() { hide(hud); hide(panel); show(home); }

function play() {
  sfx.unlock();
  sfx.play("ButtonClick");
  hide(home); hide(panel); show(hud);
  if (game.endless) {
    goalsEl.innerHTML = "";
    el("hud-level").textContent = "Endless";
    timerText.textContent = `∞ ${game.collected} · 0m`;
    landmarkPtr.classList.add("hidden");
    sizeBar.classList.remove("flow");
  } else {
    renderGoals(goalsEl, game.goals);
    el("hud-level").textContent = `Lv ${current}`;
    landmarkPtr.classList.add("hidden");
    sizeBar.classList.remove("flow");
    localStorage.setItem(LS_KEY, String(current));
  }
  syncTimerUi();
  game.start();
}

async function startEndless() {
  sfx.unlock();
  sfx.play("ButtonClick");
  show(busy);
  const ok = await game.loadEndless();
  hide(busy);
  if (!ok) return;
  play();
}

function showPanel(html: string) { panelCard.innerHTML = html; show(panel); }

function confetti() {
  const colors = ["#ff4d6d", "#ffd93d", "#6bcB77", "#4d96ff", "#c77dff", "#ff8c42"];
  for (let i = 0; i < 70; i++) {
    const c = document.createElement("div");
    c.className = "confetti";
    c.style.left = `${Math.random() * 100}%`;
    c.style.background = colors[i % colors.length];
    c.style.setProperty("--dx", `${(Math.random() - 0.5) * 160}px`);
    c.style.animationDuration = `${1.8 + Math.random() * 1.6}s`;
    c.style.animationDelay = `${Math.random() * 0.4}s`;
    ui.appendChild(c);
    setTimeout(() => c.remove(), 4000);
  }
}

function showWin() {
  localStorage.setItem(LS_KEY, String(current >= db.levels.length ? 1 : current + 1));
  showPanel(`
    <div class="ribbon win">Level ${current}</div>
    <img class="win-art" src="${uiUrl("star-2d")}" alt=""/>
    <div class="panel-title">Completed!</div>
    <button class="img-btn green" data-act="next">Next</button>
    <button class="link-btn" data-act="home">Home</button>`);
  confetti();
}

function showFail(r: FailReason) {
  showPanel(`
    <div class="ribbon fail">${r === "bomb" ? "Boom!" : "Time's Up!"}</div>
    <img class="fail-art" src="${uiUrl("rabbit-infail")}" alt=""/>
    <div class="panel-sub">${r === "bomb" ? "You swallowed a bomb." : "You ran out of time."}</div>
    <button class="img-btn green" data-act="retry">Try Again</button>
    <button class="link-btn" data-act="home">Home</button>`);
}

function perfLabel() { return game.perfMode === "maxfps" ? "Max FPS" : "Balanced"; }
function timerLabel() { return game.timerPaused ? "Timer: Paused" : "Timer: On"; }
function bombsLabel() { return game.bombsEnabled ? "Bombs: On" : "Bombs: Off"; }
function syncPerfUi() {
  el("btn-perf").textContent = perfLabel();
  const pbtn = panelCard.querySelector<HTMLElement>("[data-act='toggle-perf']");
  if (pbtn) pbtn.textContent = `Perf: ${perfLabel()}`;
}
function syncTimerUi() {
  timerEl.classList.toggle("frozen", !game.endless && game.timerPaused);
  el("timer-state").textContent = game.endless ? "" : (game.timerPaused ? "⏸" : "");
  el("btn-timer").textContent = timerLabel();
  const tbtn = panelCard.querySelector<HTMLElement>("[data-act='toggle-timer']");
  if (tbtn) tbtn.textContent = timerLabel();
}
function syncBombsUi() {
  el("btn-bombs").textContent = bombsLabel();
  const bbtn = panelCard.querySelector<HTMLElement>("[data-act='toggle-bombs']");
  if (bbtn) bbtn.textContent = bombsLabel();
}

function showPause() {
  game.pause();
  const st = game.endless ? game.getEndlessStats() : null;
  const bestHtml = st ? `<div class="panel-sub">Best: Size ${st.bestSize} · ${st.bestEaten} eaten · ${st.bestDist}m</div>` : "";
  const extra = game.endless ? "" : `<button class="perf-pill-btn" data-act="toggle-bombs">${bombsLabel()}</button><button class="perf-pill-btn" data-act="toggle-timer">${timerLabel()}</button>`;
  showPanel(`
    <div class="ribbon">Paused</div>
    ${bestHtml}
    <button class="img-btn green" data-act="resume">Resume</button>
    <button class="img-btn red" data-act="retry">Restart</button>
    ${extra}
    <button class="perf-pill-btn" data-act="toggle-perf">Perf: ${perfLabel()}</button>
    <button class="link-btn" data-act="home">Home</button>`);
}

function showJump() {
  showPanel(`
    <div class="ribbon">Jump to Level</div>
    <div class="panel-sub">Enter level (1 – ${db.levels.length})</div>
    <input id="jump-input" class="jump-input" type="number" min="1" max="${db.levels.length}" value="${current}" inputmode="numeric" />
    <button class="img-btn green" data-act="go-jump">Go</button>
    <button class="link-btn" data-act="close-jump">Cancel</button>`);
  const inp = el<HTMLInputElement>("jump-input");
  inp.focus();
  inp.select();
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") panelCard.querySelector<HTMLElement>("[data-act='go-jump']")?.click();
  });
}

panelCard.addEventListener("click", async (e) => {
  const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
  if (!act) return;
  sfx.play("ButtonClick");
  if (act === "resume") { hide(panel); game.resume(); }
  else if (act === "retry") { hide(panel); if (game.endless) { await startEndless(); } else { await selectLevel(current); play(); } }
  else if (act === "next") { hide(panel); await selectLevel(current + 1); play(); }
  else if (act === "home") { hide(panel); await selectLevel(current); showHome(); }
  else if (act === "toggle-perf") { game.setPerfMode(game.perfMode === "balanced" ? "maxfps" : "balanced"); syncPerfUi(); }
  else if (act === "toggle-timer") { game.setTimerPaused(!game.timerPaused); syncTimerUi(); }
  else if (act === "toggle-bombs") { game.setBombsEnabled(!game.bombsEnabled); syncBombsUi(); }
  else if (act === "close-jump") { hide(panel); }
  else if (act === "go-jump") {
    const val = parseInt(el<HTMLInputElement>("jump-input").value, 10);
    hide(panel);
    if (Number.isFinite(val) && val >= 1) await selectLevel(Math.min(db.levels.length, val));
  }
});

function wireUi() {
  el("btn-play").addEventListener("click", play);
  el("btn-endless").addEventListener("click", () => { void startEndless(); });
  el("btn-pause").addEventListener("click", () => { sfx.play("ButtonClick"); if (game.state === "playing") showPause(); });
  el("lvl-prev").addEventListener("click", () => { sfx.unlock(); sfx.play("ButtonClick"); void selectLevel(current - 1); });
  el("lvl-next").addEventListener("click", () => { sfx.unlock(); sfx.play("ButtonClick"); void selectLevel(current + 1); });
  el("lvl-jump").addEventListener("click", () => { sfx.unlock(); sfx.play("ButtonClick"); showJump(); });
  const mute = el("btn-mute");
  mute.textContent = sfx.muted ? "🔇" : "🔊";
  mute.addEventListener("click", () => { sfx.unlock(); sfx.setMuted(!sfx.muted); mute.textContent = sfx.muted ? "🔇" : "🔊"; });
  const perfBtn = el("btn-perf");
  perfBtn.textContent = perfLabel();
  perfBtn.addEventListener("click", () => {
    sfx.unlock(); sfx.play("ButtonClick");
    game.setPerfMode(game.perfMode === "balanced" ? "maxfps" : "balanced");
    syncPerfUi();
  });
  syncBombsUi();
  el("btn-bombs").addEventListener("click", () => {
    sfx.unlock(); sfx.play("ButtonClick");
    game.setBombsEnabled(!game.bombsEnabled);
    syncBombsUi();
  });
  syncTimerUi();
  timerEl.addEventListener("click", () => {
    if (game.endless) return;
    sfx.unlock(); sfx.play("ButtonClick");
    game.setTimerPaused(!game.timerPaused);
    syncTimerUi();
  });
  el("btn-timer").addEventListener("click", () => {
    sfx.unlock(); sfx.play("ButtonClick");
    game.setTimerPaused(!game.timerPaused);
    syncTimerUi();
  });
  window.addEventListener("pointerdown", () => sfx.unlock());
  window.addEventListener("keydown", (e) => {
    if ((e.code === "Enter" || e.code === "Space") && !home.classList.contains("hidden") && game.state === "ready") play();
    if (e.code === "Escape" && game.state === "playing") showPause();
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden && game.state === "playing") showPause(); });
}

async function boot() {
  try {
    db = await loadJSON<DB>("db.json");
    const input = new Joystick(canvas, ui);
    game = new Game(canvas, db, input, events);
    await game.init();
    wireUi();
    const qs = new URLSearchParams(location.search);
    const param = Number(qs.get("level"));
    const saved = Number(localStorage.getItem(LS_KEY) || "1");
    await selectLevel(param > 0 ? param : saved > 0 ? saved : 1);
    hide(loading);
    if (qs.get("mode") === "endless") {
      await startEndless();
    } else {
      showHome();
    }
  } catch (err) {
    console.error(err);
    el("loading-text").textContent = `Failed to load: ${(err as Error).message}`;
  }
}

void boot();
