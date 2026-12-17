class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private last = new Map<string, number>();
  muted = localStorage.getItem("sinkhole.muted") === "1";

  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.7;
      this.master.connect(this.ctx.destination);
    } else if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
  }

  private tone(
    freq: number,
    endFreq: number,
    dur: number,
    type: OscillatorType,
    gainPeak: number,
    delay = 0,
  ) {
    const ctx = this.ctx!;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gainPeak, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.master!);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  private noiseBurst(dur: number, gainPeak: number, cutoff: number) {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = cutoff;
    const g = ctx.createGain();
    g.gain.value = gainPeak;
    src.connect(filter).connect(g).connect(this.master!);
    src.start();
  }

  play(name: string, opts: { volume?: number; rate?: number; throttleMs?: number } = {}) {
    if (!this.ctx || !this.master || this.muted) return;
    const now = performance.now();
    if (now - (this.last.get(name) ?? 0) < (opts.throttleMs ?? 30)) return;
    this.last.set(name, now);

    const v = opts.volume ?? 1;
    const r = opts.rate ?? 1;

    switch (name) {
      case "ButtonClick":
        this.tone(520, 680, 0.055, "triangle", 0.18 * v);
        break;
      case "CollectItem":
        this.tone(360 * r, 540 * r, 0.09, "sine", 0.2 * v);
        break;
      case "CollectGoalItem":
        this.tone(440 * r, 680 * r, 0.11, "triangle", 0.24 * v);
        break;
      case "GoalComplete":
        this.tone(523.25, 523.25, 0.11, "triangle", 0.25 * v, 0);
        this.tone(783.99, 783.99, 0.18, "triangle", 0.28 * v, 0.08);
        break;
      case "HoleGrow":
        this.tone(210, 440, 0.24, "sine", 0.3 * v, 0);
        this.tone(523.25, 659.25, 0.2, "triangle", 0.22 * v, 0.08);
        break;
      case "SpeedBooster":
      case "BoosterCollect":
        this.tone(520, 1040, 0.16, "triangle", 0.24 * v, 0);
        this.tone(780, 1320, 0.18, "sine", 0.2 * v, 0.06);
        break;
      case "GameComplete":
        [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
          this.tone(f, f, 0.22, "triangle", 0.24 * v, idx * 0.08);
        });
        break;
      case "GameWinConfetti":
        this.noiseBurst(0.18, 0.15 * v, 2400);
        break;
      case "GameFail":
        this.tone(340, 220, 0.18, "sawtooth", 0.16 * v, 0);
        this.tone(220, 130, 0.28, "sawtooth", 0.16 * v, 0.16);
        break;
      case "ClockTick":
        this.tone(920, 620, 0.04, "square", 0.08 * v);
        break;
      case "Bomb":
        this.tone(160, 38, 0.42, "sawtooth", 0.35 * v);
        this.noiseBurst(0.4, 0.35 * v, 700);
        break;
    }
  }

  setMuted(m: boolean) {
    this.muted = m;
    localStorage.setItem("sinkhole.muted", m ? "1" : "0");
    if (this.master) this.master.gain.value = m ? 0 : 0.7;
  }
}

export const sfx = new Sfx();
