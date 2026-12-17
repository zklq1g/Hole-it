export class Joystick {
  enabled = false;
  private vec = { x: 0, y: 0 };
  private origin = { x: 0, y: 0 };
  private keys = new Set<string>();
  private pointerId = -1;
  private readonly radius = 60;
  private base: HTMLDivElement;
  private knob: HTMLDivElement;

  constructor(private el: HTMLElement, overlay: HTMLElement) {
    this.base = document.createElement("div");
    this.base.className = "joy-base";
    this.knob = document.createElement("div");
    this.knob.className = "joy-knob";
    this.base.appendChild(this.knob);
    overlay.appendChild(this.base);
    el.addEventListener("pointerdown", this.down);
    window.addEventListener("pointermove", this.move);
    window.addEventListener("pointerup", this.up);
    window.addEventListener("pointercancel", this.up);
    window.addEventListener("keydown", (e) => this.keys.add(e.code));
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("blur", () => this.keys.clear());
  }

  private rel(e: PointerEvent) {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private placeBase() {
    this.base.style.left = `${this.origin.x}px`;
    this.base.style.top = `${this.origin.y}px`;
  }

  private down = (e: PointerEvent) => {
    if (!this.enabled || this.pointerId !== -1) return;
    this.pointerId = e.pointerId;
    this.origin = this.rel(e);
    this.vec = { x: 0, y: 0 };
    this.placeBase();
    this.knob.style.transform = "translate(-50%, -50%)";
    this.base.classList.add("show");
  };

  private move = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    const p = this.rel(e);
    let dx = p.x - this.origin.x;
    let dy = p.y - this.origin.y;
    const d = Math.hypot(dx, dy);
    if (d > this.radius) {
      const k = (d - this.radius) / d; // floating joystick: drag the base along
      this.origin.x += dx * k;
      this.origin.y += dy * k;
      dx = p.x - this.origin.x;
      dy = p.y - this.origin.y;
      this.placeBase();
    }
    this.vec = { x: dx / this.radius, y: dy / this.radius };
    this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  };

  private up = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.reset();
  };

  reset() {
    this.pointerId = -1;
    this.vec = { x: 0, y: 0 };
    this.base.classList.remove("show");
  }

  /** x: right positive, y: screen-down positive; length <= 1 */
  get value() {
    let { x, y } = this.vec;
    const ptrLen = Math.hypot(x, y);
    if (ptrLen < 0.08) {
      x = 0;
      y = 0;
    } else {
      const mag = Math.min(1, (ptrLen - 0.08) / 0.92);
      const curved = mag * (0.45 + 0.55 * mag);
      x = (x / ptrLen) * curved;
      y = (y / ptrLen) * curved;
    }
    const k = this.keys;
    if (this.enabled) {
      if (k.has("ArrowLeft") || k.has("KeyA")) x -= 1;
      if (k.has("ArrowRight") || k.has("KeyD")) x += 1;
      if (k.has("ArrowUp") || k.has("KeyW")) y -= 1;
      if (k.has("ArrowDown") || k.has("KeyS")) y += 1;
    }
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    return { x, y };
  }
}
