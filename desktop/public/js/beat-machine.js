// BPM-Synced Live Beat Machine (7 Club & Freestyle Rap Patterns + Pad 8 Build-up -> Drop)
// Zero external audio files; pre-baked drum AudioBuffers cached once per AudioContext;
// 0% idle CPU when stopped (lookahead scheduler runs only while playing or building up).

export const BEAT_PATTERNS = [
  { id: "boombap", name: "붐뱁 힙합", short: "붐뱁", defaultBpm: 90,  minBpm: 72,  maxBpm: 112, swing: 0.14, hint: "프리스타일 랩 정석",   color: "#ff536d" },
  { id: "trap",    name: "트랩 808",   short: "트랩 808", defaultBpm: 138, minBpm: 115, maxBpm: 165, swing: 0.0,  hint: "국힙 808 + 롤링햇",   color: "#ff8075" },
  { id: "funk",    name: "올드스쿨 펑크", short: "펑크", defaultBpm: 104, minBpm: 88,  maxBpm: 122, swing: 0.12, hint: "바운스 랩 · 배틀",     color: "#ffaf65" },
  { id: "house",   name: "클럽 하우스", short: "하우스", defaultBpm: 124, minBpm: 110, maxBpm: 138, swing: 0.0,  hint: "가요 위 즉석 클럽믹스", color: "#37e3ce" },
  { id: "disco",   name: "디스코·레트로", short: "디스코", defaultBpm: 118, minBpm: 104, maxBpm: 134, swing: 0.03, hint: "회식·떼창 흥 돋우기",   color: "#fbd16c" },
  { id: "jersey",  name: "저지 클럽",   short: "저지클럽", defaultBpm: 135, minBpm: 118, maxBpm: 158, swing: 0.0,  hint: "쿵-쿵-쿵쿵쿵 바운스",  color: "#50c4ff" },
  { id: "dnb",     name: "드럼앤베이스", short: "DnB",   defaultBpm: 170, minBpm: 145, maxBpm: 192, swing: 0.0,  hint: "고속 브레이크 배틀",   color: "#978bff" },
];

const TAU = 2 * Math.PI;
const LOOKAHEAD_SEC = 0.11;
const SCHEDULER_MS = 25;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Pre-baked studio drum kit cached once per AudioContext (zero per-step buffer allocations).
const kitCache = new WeakMap();

function makeRng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2147483648) - 1;
}

function normalizePeak(out, target) {
  let peak = 0.001;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const g = target / peak;
  for (let i = 0; i < out.length; i++) out[i] *= g;
}

function buildDrumKit(ctx) {
  const existing = kitCache.get(ctx);
  if (existing) return existing;
  const sr = Math.min(48000, Math.max(24000, ctx.sampleRate || 44100));
  const kit = {};

  const render = (name, durSec, fn, targetPeak = 0.92) => {
    const len = Math.max(64, Math.ceil(durSec * sr));
    const buf = ctx.createBuffer(1, len, sr);
    const out = buf.getChannelData(0);
    fn(out, sr, makeRng(0x19a3c7 ^ (name.charCodeAt(0) * 997 + name.length * 131)));
    normalizePeak(out, targetPeak);
    kit[name] = buf;
  };

  // 1. Club punch kick
  render("kick", 0.34, (out, s, rand) => {
    let ph = 0, lp = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / s;
      const freq = 46 + 118 * Math.exp(-t / 0.019) + 45 * Math.exp(-t / 0.004);
      ph += TAU * freq / s;
      const n = rand();
      lp += 0.28 * (n - lp);
      const click = (n - lp) * Math.exp(-t / 0.0045) * 0.42;
      const body = Math.tanh((Math.sin(ph) + 0.16 * Math.sin(2 * ph)) * 1.45) * Math.exp(-t / 0.115);
      out[i] = (body + click) * Math.min(1, t / 0.0008) * Math.min(1, (out.length - i) / (s * 0.015));
    }
  }, 0.96);

  // 2. Warm deep boombap/disco kick
  render("kickDeep", 0.38, (out, s, rand) => {
    let ph = 0, lp = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / s;
      const freq = 42 + 86 * Math.exp(-t / 0.025);
      ph += TAU * freq / s;
      const n = rand();
      lp += 0.22 * (n - lp);
      const thump = Math.tanh((Math.sin(ph) + 0.22 * Math.sin(2 * ph + 0.2)) * 1.35) * Math.exp(-t / 0.145);
      const dust = lp * Math.exp(-t / 0.012) * 0.25;
      out[i] = (thump + dust) * Math.min(1, t / 0.0012) * Math.min(1, (out.length - i) / (s * 0.018));
    }
  }, 0.95);

  // 3. Body + wire snare (boombap/funk/disco)
  render("snare", 0.28, (out, s, rand) => {
    let lp = 0, hp = 0;
    const aLo = 1 - Math.exp(-TAU * 950 / s);
    const aHi = 1 - Math.exp(-TAU * 6800 / s);
    for (let i = 0; i < out.length; i++) {
      const t = i / s, n = rand();
      lp += aLo * (n - lp);
      hp += aHi * (n - hp);
      const wire = (hp - lp) + 0.35 * (n - hp);
      const ph = TAU * (186 * t + 0.72 * (1 - Math.exp(-t / 0.016)));
      const shell = (Math.sin(ph) + 0.32 * Math.sin(ph * 1.53)) * Math.exp(-t / 0.048);
      const snap = wire * Math.exp(-t / 0.068);
      out[i] = (shell * 0.62 + snap * 1.15) * Math.min(1, t / 0.0009) * Math.min(1, (out.length - i) / (s * 0.012));
    }
  }, 0.90);

  // 4. Tight crisp trap/DnB snare
  render("snareTight", 0.19, (out, s, rand) => {
    let lp = 0, hp = 0;
    const aLo = 1 - Math.exp(-TAU * 1350 / s);
    const aHi = 1 - Math.exp(-TAU * 7800 / s);
    for (let i = 0; i < out.length; i++) {
      const t = i / s, n = rand();
      lp += aLo * (n - lp);
      hp += aHi * (n - hp);
      const air = (hp - lp) + 0.45 * (n - hp);
      const ph = TAU * (232 * t + 0.85 * (1 - Math.exp(-t / 0.010)));
      const shell = Math.sin(ph) * Math.exp(-t / 0.032);
      out[i] = (shell * 0.56 + air * 1.25 * Math.exp(-t / 0.044)) * Math.min(1, t / 0.0007);
    }
  }, 0.90);

  // 5. Multi-tap club handclap
  render("clap", 0.27, (out, s, rand) => {
    let lp = 0, hp = 0;
    const aLo = 1 - Math.exp(-TAU * 850 / s);
    const aHi = 1 - Math.exp(-TAU * 5200 / s);
    for (let i = 0; i < out.length; i++) {
      const t = i / s, n = rand();
      lp += aLo * (n - lp);
      hp += aHi * (n - hp);
      const band = hp - lp;
      const age = t < 0.033 ? t % 0.011 : t - 0.033;
      const env = t < 0.033 ? Math.exp(-age / 0.0042) : Math.exp(-age / 0.046) + 0.14 * Math.exp(-t / 0.085);
      out[i] = band * env * Math.min(1, t / 0.001) * Math.min(1, (out.length - i) / (s * 0.015));
    }
  }, 0.88);

  // 6. Closed hi-hat
  render("hatClosed", 0.085, (out, s, rand) => {
    let hp = 0;
    const a = 1 - Math.exp(-TAU * 6200 / s);
    for (let i = 0; i < out.length; i++) {
      const t = i / s, n = rand();
      hp += a * (n - hp);
      const metal = Math.sin(TAU * 6841 * t) + Math.sin(TAU * 9127 * t) + Math.sin(TAU * 11437 * t);
      out[i] = ((n - hp) + 0.11 * metal) * Math.exp(-t / 0.018) * Math.min(1, t / 0.0006);
    }
  }, 0.72);

  // 7. Open hi-hat
  render("hatOpen", 0.28, (out, s, rand) => {
    let hp = 0;
    const a = 1 - Math.exp(-TAU * 5800 / s);
    for (let i = 0; i < out.length; i++) {
      const t = i / s, n = rand();
      hp += a * (n - hp);
      const metal = Math.sin(TAU * 6491 * t) + Math.sin(TAU * 8731 * t) + Math.sin(TAU * 10949 * t);
      out[i] = ((n - hp) + 0.13 * metal) * Math.exp(-t / 0.095) * Math.min(1, t / 0.001) * Math.min(1, (out.length - i) / (s * 0.02));
    }
  }, 0.74);

  // 8. Woody rim / sidestick
  render("rim", 0.08, (out, s, rand) => {
    let lp = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / s, n = rand();
      lp += 0.35 * (n - lp);
      const wood = Math.sin(TAU * 785 * t) * 0.7 + Math.sin(TAU * 1680 * t) * 0.5 + (n - lp) * 0.35;
      out[i] = wood * Math.exp(-t / 0.013) * Math.min(1, t / 0.0005);
    }
  }, 0.80);

  // 9. Shimmering crash cymbal
  render("crash", 1.15, (out, s, rand) => {
    let lp = 0, hp = 0;
    const aLo = 1 - Math.exp(-TAU * 3200 / s);
    const aHi = 1 - Math.exp(-TAU * 9800 / s);
    for (let i = 0; i < out.length; i++) {
      const t = i / s, n = rand();
      lp += aLo * (n - lp);
      hp += aHi * (n - hp);
      const body = (n - lp) + 0.25 * (hp - lp);
      const ring = 0.08 * (Math.sin(TAU * 3420 * t) + Math.sin(TAU * 5180 * t) + Math.sin(TAU * 7910 * t));
      const env = Math.min(1, t / 0.004) * Math.exp(-t / 0.34) * Math.min(1, (out.length - i) / (s * 0.06));
      out[i] = (body + ring) * env;
    }
  }, 0.82);

  // 10. High tom
  render("tomHi", 0.24, (out, s, rand) => {
    let ph = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / s;
      const freq = 118 + 72 * Math.exp(-t / 0.032);
      ph += TAU * freq / s;
      out[i] = (Math.sin(ph) + 0.22 * Math.sin(ph * 1.52) + rand() * 0.14 * Math.exp(-t / 0.01)) * Math.exp(-t / 0.068) * Math.min(1, t / 0.001);
    }
  }, 0.86);

  // 11. Low floor tom
  render("tomLo", 0.30, (out, s, rand) => {
    let ph = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / s;
      const freq = 72 + 56 * Math.exp(-t / 0.038);
      ph += TAU * freq / s;
      out[i] = (Math.sin(ph) + 0.24 * Math.sin(ph * 1.49) + rand() * 0.12 * Math.exp(-t / 0.012)) * Math.exp(-t / 0.088) * Math.min(1, t / 0.001);
    }
  }, 0.88);

  // 12. Explosive sub drop
  render("subDrop", 1.05, (out, s, rand) => {
    let ph = 0, last = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / s, n = rand();
      const freq = 36 + 64 * Math.exp(-t / 0.32) + 80 * Math.exp(-t / 0.016);
      ph += TAU * freq / s;
      const shell = Math.sin(ph) + 0.34 * Math.sin(2 * ph + 0.12) + 0.22 * Math.sin(3 * ph);
      const click = (n - last) * Math.exp(-t / 0.015) * 0.32;
      last = n;
      out[i] = (Math.tanh(shell * 1.35) + click) * Math.exp(-t / 0.48) * Math.min(1, t / 0.0015) * Math.min(1, (out.length - i) / (s * 0.04));
    }
  }, 0.94);

  kitCache.set(ctx, kit);
  return kit;
}

// Helper: fit deck BPM into pattern's musical sweet spot via 0.5x / 1x / 2x.
export function fitPatternBpm(deckBpm, pattern, tempoRatio = "auto") {
  const base = Number(deckBpm) || 120;
  if (tempoRatio === 0.5 || tempoRatio === 1 || tempoRatio === 2) {
    return { bpm: Math.round(clamp(base * tempoRatio, 55, 210) * 10) / 10, ratio: tempoRatio };
  }
  const min = pattern?.minBpm ?? 75;
  const max = pattern?.maxBpm ?? 175;
  const def = pattern?.defaultBpm ?? 120;
  if (base >= min && base <= max) {
    return { bpm: Math.round(base * 10) / 10, ratio: 1 };
  }
  const candidates = [1, 0.5, 2].map((r) => {
    const val = base * r;
    const distRange = val < min ? min - val : val > max ? val - max : 0;
    const distDef = Math.abs(val - def);
    return { r, val, distRange, distDef };
  });
  candidates.sort((a, b) => (a.distRange - b.distRange) || (a.distDef - b.distDef));
  const best = candidates[0];
  return { bpm: Math.round(clamp(best.val, 60, 200) * 10) / 10, ratio: best.r };
}

export class LiveBeatMachine {
  constructor(engine, callbacks = {}) {
    this.engine = engine;
    this.cb = callbacks; // { onChange, onStep, onDrop }
    this.ctx = null;
    this.kit = null;
    this.beatBus = null;
    this._shaper = null;

    this.playing = false;
    this.patternIndex = 0;
    this.pendingPatternIndex = null;
    this.syncMode = "auto"; // "auto" | "free"
    this.tempoRatio = "auto"; // "auto" | 0.5 | 1 | 2
    this.manualBpm = BEAT_PATTERNS[0].defaultBpm;
    this.bpm = BEAT_PATTERNS[0].defaultBpm;
    this.activeRatio = 1;
    this.syncedDeck = null; // "A" | "B" | null
    this._heldBpm = BEAT_PATTERNS[0].defaultBpm;

    this.step = 0;
    this.bar = 0;
    this.intensity = "hook"; // "verse" | "hook"
    this.breakActive = false;
    this._breakReentryAccent = false;
    this.autoFill = true;
    this._forceFillBar = -1;
    this._crashOnNextBar1 = false;

    this.buildupActive = false;
    this._buildupStartedAt = 0;
    this._buildupNextTime = 0;
    this._buildupHitCount = 0;
    this._buildupWasPlaying = false;

    this.easyMix = false;
    this._easyMixDeckId = null;
    this._easyMixSavedLow = 0;

    this.volume = clamp(Number(engine?.beatVolume ?? 1.0), 0, 2.0);
    this._timer = null;
    this._nextStepTime = 0;
    // Fixed 4-slot zero-GC ring buffer so lookahead kicks never erase the active decaying pulse.
    this._kickTimes = new Float64Array(4).fill(-10000);
    this._kickAmps = new Float32Array(4);
    this._kickCursor = 0;
    this._activeVoices = new Set();

    engine?.on?.("stateChanged", () => this._syncEngineVolume());
    engine?.on?.("deckLoaded", ({ deckId } = {}) => {
      if (this.easyMix && deckId && this._easyMixDeckId === deckId) {
        this._easyMixSavedLow = 0;
        const d = this.engine.getDeck?.(deckId);
        if (d) d.setEQ("low", -0.78);
      }
    });
  }

  get isPlaying() {
    return this.playing;
  }

  _syncEngineVolume() {
    if (this.engine && Number.isFinite(this.engine.beatVolume) && this.engine.beatVolume !== this.volume) {
      this.volume = clamp(this.engine.beatVolume, 0, 2.0);
      this._applyBusVolume();
    }
  }

  _applyBusVolume() {
    if (!this.beatBus || !this.ctx) return;
    // 1.25x make-up gain so live beats cut cleanly alongside full-volume tracks.
    const gain = clamp(this.volume, 0, 2.0) * 1.25;
    this.beatBus.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.01);
  }

  _ensureAudio() {
    const ctx = this.engine.ensureContext();
    if (!this.beatBus || this.ctx !== ctx) {
      this.ctx = ctx;
      this.kit = buildDrumKit(ctx);
      this.beatBus = ctx.createGain();
      this.beatBus.gain.value = clamp(this.volume, 0, 2.0) * 1.25;
      const pre = ctx.createGain();
      pre.gain.value = 0.5;
      const shaper = ctx.createWaveShaper();
      shaper.curve = Float32Array.from({ length: 1025 }, (_, i) => {
        const x = (i / 512 - 1) * 2;
        return 0.90 * Math.tanh(x / 0.90);
      });
      this.beatBus.connect(pre);
      pre.connect(shaper);
      shaper.connect(this.engine.masterGain || this.engine.masterInput);
      this._shaper = shaper;
    }
    return ctx;
  }

  _getActiveDeck() {
    const a = this.engine?.deckA;
    const b = this.engine?.deckB;
    const aPlay = Boolean(a && a.isPlaying && a.buffer);
    const bPlay = Boolean(b && b.isPlaying && b.buffer);
    if (aPlay && bPlay) {
      return (this.engine.crossfader ?? 0.5) > 0.55 ? b : a;
    }
    if (aPlay) return a;
    if (bPlay) return b;
    return null;
  }

  _resolveTempo() {
    const pat = BEAT_PATTERNS[this.patternIndex] || BEAT_PATTERNS[0];
    if (this.syncMode === "auto") {
      const deck = this._getActiveDeck();
      if (deck) {
        const deckBpm = deck.getEffectiveBpm?.() || deck.bpm || 120;
        const fitted = fitPatternBpm(deckBpm, pat, this.tempoRatio);
        this.bpm = fitted.bpm;
        this.activeRatio = fitted.ratio;
        this.syncedDeck = deck.id;
        this._heldBpm = fitted.bpm;
        return { bpm: fitted.bpm, deck, ratio: fitted.ratio };
      }
      // If a deck was playing and just paused, hold its last BPM seamlessly for freestyle!
      if (this.playing && this.syncedDeck) {
        this.syncedDeck = null;
        this.bpm = this._heldBpm;
        return { bpm: this._heldBpm, deck: null, ratio: 1 };
      }
    }
    this.syncedDeck = null;
    this.activeRatio = 1;
    this.bpm = clamp(this.manualBpm, 60, 195);
    this._heldBpm = this.bpm;
    return { bpm: this.bpm, deck: null, ratio: 1 };
  }

  _playSample(name, at, velocity = 1.0, rate = 1.0, hpfHz = 0) {
    if (!this.kit || !this.kit[name] || !this.ctx || !this.beatBus) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.kit[name];
    if (rate !== 1.0) src.playbackRate.value = clamp(rate, 0.4, 2.5);
    const gain = this.ctx.createGain();
    gain.gain.value = clamp(velocity, 0, 1.5);
    let filt = null;
    if (hpfHz > 30) {
      filt = this.ctx.createBiquadFilter();
      filt.type = "highpass";
      filt.frequency.value = hpfHz;
      src.connect(filt);
      filt.connect(gain);
    } else {
      src.connect(gain);
    }
    gain.connect(this.beatBus);
    this._activeVoices.add(src);
    src.onended = () => {
      this._activeVoices.delete(src);
      try { src.disconnect(); } catch {}
      try { filt?.disconnect(); } catch {}
      try { gain.disconnect(); } catch {}
    };
    src.start(at);
  }

  playSub808(at, hz = 55, dur = 0.34, vel = 0.85) {
    if (!this.ctx || !this.beatBus) return;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    const safeHz = clamp(hz, 32, 220);
    const safeDur = clamp(dur, 0.08, 0.9);
    osc.type = "sine";
    osc.frequency.setValueAtTime(safeHz * 1.65, at);
    osc.frequency.exponentialRampToValueAtTime(safeHz, at + 0.016);
    env.gain.setValueAtTime(0.0001, at);
    env.gain.linearRampToValueAtTime(clamp(vel, 0.05, 1.2) * 0.72, at + 0.005);
    env.gain.exponentialRampToValueAtTime(0.001, at + safeDur);
    osc.connect(env);
    env.connect(this.beatBus);
    this._activeVoices.add(osc);
    osc.onended = () => {
      this._activeVoices.delete(osc);
      try { osc.disconnect(); env.disconnect(); } catch {}
    };
    osc.start(at);
    osc.stop(at + safeDur + 0.01);
  }

  _markKick(at, strength = 0.9) {
    if (!this.ctx) return;
    const delayMs = Math.max(0, (at - this.ctx.currentTime) * 1000);
    const idx = this._kickCursor;
    this._kickTimes[idx] = performance.now() + delayMs;
    this._kickAmps[idx] = clamp(strength, 0.2, 1.0);
    this._kickCursor = (idx + 1) & 3;
  }

  getKickPulse(nowMs = performance.now()) {
    let best = 0;
    for (let i = 0; i < 4; i++) {
      const dt = nowMs - this._kickTimes[i];
      if (dt < -12 || dt > 520) continue;
      const val = dt <= 0 ? this._kickAmps[i] : this._kickAmps[i] * Math.exp(-dt / 155);
      if (val > best) best = val;
    }
    return clamp(best, 0, 1);
  }

  _scheduleFillStep(patId, step, at, stepDur) {
    // Steps 12..15 genre-specific bar-4 drum fill.
    if (patId === "trap" || patId === "house") {
      const idx = step - 12;
      const pitch = 0.92 + idx * 0.11;
      const voice = patId === "trap" ? "snareTight" : "clap";
      this._playSample(voice, at, 0.65 + idx * 0.09, pitch);
      if (step >= 14) {
        this._playSample(voice, at + stepDur * 0.5, 0.78 + idx * 0.06, pitch + 0.08);
      }
      if (step === 15) this._playSample("kick", at + stepDur * 0.5, 0.75);
    } else if (patId === "jersey") {
      this._playSample("kick", at, 0.96);
      this._playSample("clap", at, 0.72);
      if (step >= 14) this._playSample("kick", at + stepDur * 0.5, 0.92);
    } else if (patId === "dnb") {
      if (step === 12) this._playSample("snareTight", at, 0.95);
      else if (step === 13) this._playSample("kick", at, 0.92);
      else if (step === 14) {
        this._playSample("snareTight", at, 0.94, 1.05);
        this._playSample("snareTight", at + stepDur * 0.5, 0.80, 1.12);
      } else {
        this._playSample("snareTight", at, 1.0, 1.18);
        this._playSample("tomHi", at + stepDur * 0.5, 0.82);
      }
    } else {
      // boombap, funk, disco: classic tom/snare turnaround
      if (step === 12) this._playSample("snare", at, 0.96);
      else if (step === 13) this._playSample("tomHi", at, 0.88);
      else if (step === 14) {
        this._playSample("tomLo", at, 0.90);
        this._playSample("snare", at + stepDur * 0.5, 0.64);
      } else {
        this._playSample("tomLo", at, 0.92);
        this._playSample("snare", at + stepDur * 0.5, 0.94);
      }
    }
    this._crashOnNextBar1 = true;
  }

  _schedulePatternStep(pat, step, bar, at, stepDur) {
    const hook = this.intensity === "hook";
    const bar2 = (bar & 1) === 1;
    let isKick = false;

    // Re-entry accent when releasing Break
    if (this._breakReentryAccent && step % 4 === 0) {
      this._breakReentryAccent = false;
      this._playSample("crash", at, 0.78);
      this._playSample("kick", at, 1.0);
      this._markKick(at, 1.0);
      isKick = true;
    }

    // Bar-1 crash on hook cycle or right after an auto-fill
    if (step === 0 && (this._crashOnNextBar1 || (hook && bar % 4 === 0 && bar > 0))) {
      this._crashOnNextBar1 = false;
      this._playSample("crash", at, 0.62);
    }

    // Bar-4 auto-fill or manual one-bar fill (steps 12..15)
    const inFill = step >= 12 && ((this.autoFill && bar % 4 === 3) || this._forceFillBar === bar);
    if (inFill) {
      this._scheduleFillStep(pat.id, step, at, stepDur);
      if (step === 15 && this._forceFillBar === bar) this._forceFillBar = -1;
      return true;
    }

    switch (pat.id) {
      case "boombap": {
        if (step === 0 || step === 10 || (step === 7) || (hook && bar2 && step === 14)) {
          const vel = step === 0 ? 1.0 : step === 10 ? 0.94 : step === 7 ? 0.76 : 0.64;
          this._playSample("kickDeep", at, vel);
          this._markKick(at, vel);
          isKick = true;
        }
        if (step === 4 || step === 12) this._playSample("snare", at, step === 12 ? 1.0 : 0.95);
        if (hook && step === 15) this._playSample("rim", at, 0.44);
        if (step % 2 === 0) {
          if (hook && step === 14) this._playSample("hatOpen", at, 0.56);
          else this._playSample("hatClosed", at, step % 4 === 0 ? 0.68 : 0.44);
        } else if (hook && (step === 3 || step === 11)) {
          this._playSample("hatClosed", at, 0.30);
        }
        if (hook && (step === 0 || step === 10)) {
          const hz = bar2 ? (step === 0 ? 43.65 : 49.0) : (step === 0 ? 49.0 : 55.0);
          this.playSub808(at, hz, stepDur * 3.4, 0.78);
        }
        break;
      }

      case "trap": {
        const kickHit = step === 0 || step === 10 || (hook && !bar2 && step === 3) || (bar2 && (step === 6 || (hook && step === 11)));
        if (kickHit) {
          const vel = step === 0 ? 1.0 : 0.88;
          this._playSample("kick", at, vel);
          this._markKick(at, vel);
          isKick = true;
        }
        // Halftime snare on beat 3 (step 8)
        if (step === 8) {
          this._playSample("snareTight", at, 1.0);
          if (hook) this._playSample("clap", at, 0.76);
        }
        if (hook && step === 4) this._playSample("hatOpen", at, 0.52);
        // Rolling 16th/32nd trap hi-hat ratchets!
        if (!hook) {
          if (step % 2 === 0) this._playSample("hatClosed", at, step % 4 === 0 ? 0.66 : 0.42);
        } else {
          this._playSample("hatClosed", at, step % 2 === 0 ? 0.62 : 0.40);
          if (step === 6 || step === 14) {
            this._playSample("hatClosed", at + stepDur * 0.5, 0.48, 1.08);
          } else if (step === 13 || step === 15) {
            this._playSample("hatClosed", at + stepDur / 3, 0.46, 1.12);
            this._playSample("hatClosed", at + (stepDur * 2) / 3, 0.42, 1.18);
          }
        }
        // Pitched 808 bassline
        if (step === 0) this.playSub808(at, bar2 ? 49.0 : 55.0, stepDur * 4.2, hook ? 0.96 : 0.72);
        else if (bar2 && step === 6 && hook) this.playSub808(at, 55.0, stepDur * 2.8, 0.86);
        else if (step === 10) this.playSub808(at, bar2 ? 43.65 : 65.41, stepDur * 3.5, hook ? 0.92 : 0.68);
        else if (!bar2 && step === 14 && hook) this.playSub808(at, 61.74, stepDur * 1.9, 0.82);
        break;
      }

      case "funk": {
        if (step === 0 || step === 6 || step === 10 || (hook && step === 2) || (hook && bar2 && step === 11)) {
          const vel = step === 0 ? 1.0 : step === 10 ? 0.92 : 0.76;
          this._playSample("kickDeep", at, vel);
          this._markKick(at, vel);
          isKick = true;
        }
        if (step === 4 || step === 12) {
          this._playSample("snare", at, 0.98);
          if (hook) this._playSample("clap", at, 0.62);
        } else if (step === 7 || step === 9 || (hook && step === 15)) {
          this._playSample("snare", at, 0.38, 1.06);
        }
        if (hook && step === 14) this._playSample("hatOpen", at, 0.62);
        else if (hook || step % 2 === 0) {
          this._playSample("hatClosed", at, step % 2 === 0 ? 0.66 : 0.34);
        }
        if (hook && (step === 0 || step === 6 || step === 10 || step === 14)) {
          const hz = step === 0 ? 82.41 : step === 6 ? 98.0 : step === 10 ? 110.0 : 98.0;
          this.playSub808(at, hz, stepDur * 1.5, 0.76);
        }
        break;
      }

      case "house": {
        if (step % 4 === 0) {
          const vel = step === 0 ? 1.0 : 0.94;
          this._playSample("kick", at, vel);
          this._markKick(at, vel);
          isKick = true;
        }
        if (step === 4 || step === 12) {
          this._playSample("clap", at, 0.92);
          if (hook) this._playSample("snareTight", at, 0.45);
        }
        if (step % 4 === 2) {
          this._playSample("hatOpen", at, hook ? 0.72 : 0.56);
        } else if (hook && step % 2 === 1) {
          this._playSample("hatClosed", at, 0.40);
        } else if (step % 4 === 0) {
          this._playSample("hatClosed", at, 0.32);
        }
        if (hook && (step === 3 || step === 11)) this._playSample("rim", at, 0.48);
        if (hook && step % 4 === 2) {
          const hz = bar2 ? (step < 8 ? 49.0 : 65.41) : (step < 8 ? 55.0 : 61.74);
          this.playSub808(at, hz, stepDur * 1.35, 0.76);
        }
        break;
      }

      case "disco": {
        if (step % 4 === 0) {
          this._playSample("kickDeep", at, step === 0 ? 1.0 : 0.94);
          this._markKick(at, 0.95);
          isKick = true;
        }
        if (step === 4 || step === 12) {
          this._playSample("snare", at, 0.92);
          this._playSample("clap", at, 0.74);
        }
        if (step % 4 === 2) {
          this._playSample("hatOpen", at, hook ? 0.74 : 0.58);
        } else if (hook || step % 2 === 0) {
          this._playSample("hatClosed", at, step % 2 === 0 ? 0.58 : 0.42);
        }
        if (hook && step % 2 === 0) {
          const root = step < 8 ? 55.0 : step < 12 ? 65.41 : 73.42;
          const hz = step % 4 === 0 ? root : root * 2;
          this.playSub808(at, hz, stepDur * 1.45, 0.74);
        }
        break;
      }

      case "jersey": {
        // Signature 5-hit Jersey Club kick: 0, 4, 8, 11, 14 ("kung-kung-kung-kung-kung")
        if (step === 0 || step === 4 || step === 8 || step === 11 || step === 14) {
          const vel = step === 0 || step === 8 ? 1.0 : 0.94;
          this._playSample("kick", at, vel);
          this._markKick(at, vel);
          isKick = true;
          if (hook) {
            const hz = step < 8 ? 65.41 : step === 8 ? 73.42 : 55.0;
            this.playSub808(at, hz, stepDur * 1.8, 0.80);
          }
        }
        if (step === 4 || step === 12) this._playSample("clap", at, 0.88);
        if (hook && (step === 2 || step === 10)) this._playSample("rim", at, 0.56);
        if (step % 2 === 0) {
          if (hook && (step === 6 || step === 14)) this._playSample("hatOpen", at, 0.58);
          else this._playSample("hatClosed", at, 0.50);
        }
        break;
      }

      case "dnb": {
        if (step === 0 || step === 10 || (hook && bar2 && step === 14)) {
          this._playSample("kick", at, step === 0 ? 1.0 : 0.94);
          this._markKick(at, 0.96);
          isKick = true;
        }
        if (step === 4 || step === 12) {
          this._playSample("snareTight", at, 1.0);
        } else if (hook && (step === 7 || step === 9 || step === 15)) {
          this._playSample("snareTight", at, 0.42, 1.08);
        }
        if (hook && (step === 2 || step === 10)) this._playSample("hatOpen", at, 0.52);
        else this._playSample("hatClosed", at, step % 2 === 0 ? 0.62 : 0.36);
        if (hook && (step === 0 || step === 10)) {
          this.playSub808(at, bar2 ? 43.65 : (step === 0 ? 49.0 : 55.0), stepDur * 3.8, 0.86);
        }
        break;
      }
    }
    return isKick;
  }

  _tickScheduler() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const { bpm, deck, ratio } = this._resolveTempo();
    const beatSec = 60 / Math.max(55, bpm);
    const stepDur = beatSec / 4;

    if (this.easyMix && this.playing) this._syncEasyMixDeck(deck);

    // Handle Pad 8 Build-up accelerating snare roll
    if (this.buildupActive) {
      while (this._buildupNextTime < now + LOOKAHEAD_SEC) {
        const elapsedBeats = Math.max(0, (this._buildupNextTime - this._buildupStartedAt) / beatSec);
        const div = elapsedBeats < 1 ? 1 : elapsedBeats < 2 ? 2 : elapsedBeats < 3 ? 4 : 8; // 1/4 -> 1/8 -> 1/16 -> 1/32
        const progress = Math.min(1, elapsedBeats / 4);
        const hpfHz = 240 + progress * 3100;
        const rate = 0.90 + progress * 0.65;
        const vel = 0.56 + progress * 0.44;
        this._playSample("snareTight", this._buildupNextTime, vel, rate, hpfHz);
        this._buildupHitCount++;
        this._buildupNextTime += beatSec / div;
      }
      // Keep internal beat clock advancing quietly if playing underneath buildup
      if (this.playing) {
        while (this._nextStepTime < now + LOOKAHEAD_SEC) {
          this.step = (this.step + 1) & 15;
          if (this.step === 0) this.bar++;
          this._nextStepTime += stepDur;
        }
      }
      return;
    }

    if (!this.playing) return;

    while (this._nextStepTime < now + LOOKAHEAD_SEC) {
      // Quantized pattern switch at next beat boundary (steps 0, 4, 8, 12)
      if (this.pendingPatternIndex !== null && (this.step % 4 === 0)) {
        const oldPat = BEAT_PATTERNS[this.patternIndex] || BEAT_PATTERNS[0];
        this.patternIndex = this.pendingPatternIndex;
        this.pendingPatternIndex = null;
        const nextPat = BEAT_PATTERNS[this.patternIndex] || BEAT_PATTERNS[0];
        if (!deck && Math.abs(this.manualBpm - oldPat.defaultBpm) < 0.05) {
          this.manualBpm = nextPat.defaultBpm;
          this.bpm = nextPat.defaultBpm;
          this._heldBpm = nextPat.defaultBpm;
        }
        this._emitChange();
      }
      const pat = BEAT_PATTERNS[this.patternIndex] || BEAT_PATTERNS[0];
      const swingOffset = (this.step & 1) === 1 ? pat.swing * stepDur : 0;
      const playAt = this._nextStepTime + swingOffset;

      let isKick = false;
      if (!this.breakActive) {
        isKick = this._schedulePatternStep(pat, this.step, this.bar, playAt, stepDur);
      }

      const firedStep = this.step;
      const firedBar = this.bar;
      this.cb.onStep?.({ step: firedStep, bar: firedBar, isKick, isDrop: false, bpm: this.bpm });

      // Gentle continuous phase nudge (<= 1.5ms/step) to stay locked to active deck beatgrid.
      let phaseNudge = 0;
      if (this.syncMode === "auto" && deck && deck.isPlaying) {
        const deckPosAtStep = deck.getCurrentTime() + Math.max(0, this._nextStepTime - now) * deck.getPlaybackRate();
        const deckSrcBeat = 60 / Math.max(50, deck.baseBpm || 120);
        const stepsFromGrid = ((deckPosAtStep - (deck.beatOffset || 0)) / deckSrcBeat) * ratio * 4;
        let errSteps = stepsFromGrid - Math.round(stepsFromGrid); // -0.5..+0.5
        if (errSteps > 0.5) errSteps -= 1;
        if (errSteps < -0.5) errSteps += 1;
        phaseNudge = clamp(-errSteps * stepDur, -0.0015, 0.0015);
      }

      this.step = (this.step + 1) & 15;
      if (this.step === 0) this.bar++;
      this._nextStepTime += stepDur + phaseNudge;
    }
  }

  _startTimer() {
    if (this._timer) return;
    this._timer = setInterval(() => this._tickScheduler(), SCHEDULER_MS);
  }

  _stopTimer() {
    if (!this._timer) return;
    clearInterval(this._timer);
    this._timer = null;
  }

  _syncEasyMixDeck(activeDeck = this._getActiveDeck()) {
    if (!this.easyMix || !this.playing) {
      this._restoreEasyMix();
      return;
    }
    const nextId = activeDeck ? activeDeck.id : null;
    if (nextId === this._easyMixDeckId) return;
    this._restoreEasyMix();
    if (activeDeck) {
      this._easyMixDeckId = activeDeck.id;
      this._easyMixSavedLow = activeDeck.eq?.low ?? 0;
      activeDeck.setEQ("low", -0.78);
    }
  }

  _restoreEasyMix() {
    if (!this._easyMixDeckId) return;
    const d = this.engine?.getDeck?.(this._easyMixDeckId);
    const saved = this._easyMixSavedLow;
    this._easyMixDeckId = null;
    this._easyMixSavedLow = 0;
    if (d) d.setEQ("low", saved);
  }

  start(indexOrId = null) {
    if (indexOrId !== null && indexOrId !== undefined) {
      const idx = this._resolvePatternIndex(indexOrId);
      if (idx >= 0) this.patternIndex = idx;
    }
    const ctx = this._ensureAudio();
    const pat = BEAT_PATTERNS[this.patternIndex] || BEAT_PATTERNS[0];
    const deck = this.syncMode === "auto" ? this._getActiveDeck() : null;
    if (!deck && !this.playing) {
      this.manualBpm = pat.defaultBpm;
    }
    const { bpm, ratio } = this._resolveTempo();
    const stepDur = (60 / Math.max(55, bpm)) / 4;
    const now = ctx.currentTime;

    this.playing = true;
    this.pendingPatternIndex = null;
    this.step = 0;
    this.bar = 0;
    this._crashOnNextBar1 = false;
    this._forceFillBar = -1;

    // Align initial start tightly to active deck's next 16th-note phase when synced.
    let startAt = now + 0.012;
    if (deck) {
      const deckSrcBeat = 60 / Math.max(50, deck.baseBpm || 120);
      const pos = deck.getCurrentTime();
      const stepsFromGrid = ((pos - (deck.beatOffset || 0)) / deckSrcBeat) * ratio * 4;
      const frac = stepsFromGrid - Math.floor(stepsFromGrid);
      const waitSec = (1 - frac) * stepDur;
      if (waitSec >= 0.008 && waitSec <= stepDur * 1.05) startAt = now + waitSec;
      const beatStep = ((Math.ceil(stepsFromGrid) % 16) + 16) % 16;
      this.step = beatStep;
    }
    this._nextStepTime = startAt;
    if (this.easyMix) this._syncEasyMixDeck(deck);
    this._startTimer();
    this._tickScheduler();
    this._emitChange();
    return true;
  }

  stop() {
    const wasActive = this.playing || this.buildupActive;
    this.playing = false;
    this.buildupActive = false;
    this.pendingPatternIndex = null;
    this.breakActive = false;
    this._breakReentryAccent = false;
    this._forceFillBar = -1;
    this._stopTimer();
    this._restoreEasyMix();
    // Fade out any queued lookahead voices cleanly.
    if (this.ctx) {
      const stopAt = this.ctx.currentTime + 0.015;
      for (const v of this._activeVoices) {
        try { v.stop(stopAt); } catch {}
      }
      this._activeVoices.clear();
    }
    if (wasActive) this._emitChange();
  }

  _resolvePatternIndex(indexOrId) {
    if (typeof indexOrId === "number" && Number.isInteger(indexOrId)) {
      return indexOrId >= 0 && indexOrId < BEAT_PATTERNS.length ? indexOrId : -1;
    }
    if (typeof indexOrId === "string") {
      return BEAT_PATTERNS.findIndex((p) => p.id === indexOrId);
    }
    return -1;
  }

  selectPattern(indexOrId, { toggle = true } = {}) {
    const idx = this._resolvePatternIndex(indexOrId);
    if (idx < 0) return false;
    if (!this.playing) {
      return this.start(idx);
    }
    if (this.patternIndex === idx && this.pendingPatternIndex === null && toggle) {
      this.stop();
      return false;
    }
    if (this.patternIndex === idx && this.pendingPatternIndex !== null) {
      this.pendingPatternIndex = null;
      this._emitChange();
      return true;
    }
    // Quantize pattern swap to the next beat boundary (steps 0, 4, 8, 12).
    this.pendingPatternIndex = idx;
    this._emitChange();
    return true;
  }

  startBuildup() {
    const ctx = this._ensureAudio();
    if (this.buildupActive) return true;
    this._buildupWasPlaying = this.playing;
    this.buildupActive = true;
    this._buildupStartedAt = ctx.currentTime;
    this._buildupNextTime = ctx.currentTime + 0.01;
    this._buildupHitCount = 0;
    this._startTimer();
    this._tickScheduler();
    this._emitChange();
    return true;
  }

  releaseBuildup() {
    if (!this.buildupActive) return false;
    const ctx = this._ensureAudio();
    const now = ctx.currentTime;
    this.buildupActive = false;

    // Explosive Drop on beat 1!
    const dropAt = now + 0.008;
    this._playSample("crash", dropAt, 0.96);
    this._playSample("subDrop", dropAt, 0.94);
    this._playSample("kick", dropAt, 1.0);
    this._markKick(dropAt, 1.0);

    const pat = BEAT_PATTERNS[this.patternIndex] || BEAT_PATTERNS[0];
    if (this._buildupWasPlaying || this.playing) {
      const { bpm } = this._resolveTempo();
      const stepDur = (60 / Math.max(55, bpm)) / 4;
      this.playing = true;
      this.breakActive = false;
      this.bar = 0;
      // Step 0 impact just fired above -> schedule step 1 immediately on grid!
      this.step = 1;
      this._nextStepTime = dropAt + stepDur;
      if (this.easyMix) this._syncEasyMixDeck();
      this._startTimer();
    } else {
      this._stopTimer();
    }

    const detail = { label: "DROP!", patternId: pat ? pat.id : null, bpm: this.bpm };
    this.cb.onStep?.({ step: 0, bar: 0, isKick: true, isDrop: true, bpm: this.bpm });
    this.cb.onDrop?.(detail);
    this.engine?.emit?.("beatDrop", detail);
    this._emitChange();
    return true;
  }

  triggerOneBarFill() {
    if (!this.playing) return false;
    this._forceFillBar = this.bar;
    this._emitChange();
    return true;
  }

  setBreak(active) {
    const next = Boolean(active);
    if (this.breakActive === next) return this.breakActive;
    this.breakActive = next;
    if (!next && this.playing) {
      this._breakReentryAccent = true;
    }
    this._emitChange();
    return this.breakActive;
  }

  toggleBreak() {
    return this.setBreak(!this.breakActive);
  }

  setIntensity(mode) {
    const next = mode === "verse" ? "verse" : "hook";
    if (this.intensity === next) return this.intensity;
    this.intensity = next;
    this._emitChange();
    return this.intensity;
  }

  toggleIntensity() {
    return this.setIntensity(this.intensity === "hook" ? "verse" : "hook");
  }

  setAutoFill(enabled) {
    this.autoFill = Boolean(enabled);
    this._emitChange();
    return this.autoFill;
  }

  setEasyMix(enabled) {
    const next = Boolean(enabled);
    if (this.easyMix === next) return this.easyMix;
    this.easyMix = next;
    if (next && this.playing) this._syncEasyMixDeck();
    else if (!next) this._restoreEasyMix();
    this._emitChange();
    return this.easyMix;
  }

  toggleEasyMix() {
    return this.setEasyMix(!this.easyMix);
  }

  setSyncMode(mode) {
    const next = mode === "free" ? "free" : "auto";
    if (this.syncMode === next) return this.syncMode;
    this.syncMode = next;
    this._resolveTempo();
    this._emitChange();
    return this.syncMode;
  }

  setTempoRatio(ratio) {
    const valid = ratio === 0.5 || ratio === 1 || ratio === 2 ? ratio : "auto";
    this.tempoRatio = valid;
    this._resolveTempo();
    this._emitChange();
    return this.tempoRatio;
  }

  setManualBpm(bpm) {
    const v = Number(bpm);
    if (!Number.isFinite(v)) return this.manualBpm;
    this.manualBpm = Math.round(clamp(v, 60, 195) * 10) / 10;
    if (this.syncMode === "free" || !this._getActiveDeck()) {
      this.bpm = this.manualBpm;
      this._heldBpm = this.manualBpm;
    }
    this._emitChange();
    return this.manualBpm;
  }

  nudgeManualBpm(delta) {
    return this.setManualBpm(this.manualBpm + (Number(delta) || 0));
  }

  setVolume(val) {
    const v = Number(val);
    if (!Number.isFinite(v)) return this.volume;
    this.volume = clamp(v, 0, 2.0);
    this._applyBusVolume();
    if (this.engine?.setBeatVolume && this.engine.beatVolume !== this.volume) {
      this.engine.setBeatVolume(this.volume);
    }
    this._emitChange();
    return this.volume;
  }

  getState() {
    const pat = BEAT_PATTERNS[this.patternIndex] || BEAT_PATTERNS[0];
    const pendingPat = this.pendingPatternIndex !== null ? BEAT_PATTERNS[this.pendingPatternIndex] : null;
    return {
      playing: this.playing,
      patternId: pat.id,
      patternIndex: this.patternIndex,
      pendingPatternId: pendingPat ? pendingPat.id : null,
      patternName: pat.name,
      patternShort: pat.short,
      bpm: Math.round(this.bpm * 10) / 10,
      tempoRatio: this.activeRatio,
      tempoRatioSetting: this.tempoRatio,
      syncedDeck: this.syncedDeck,
      syncMode: this.syncMode,
      step: this.step,
      bar: this.bar,
      intensity: this.intensity,
      breakActive: this.breakActive,
      buildupActive: this.buildupActive,
      autoFill: this.autoFill,
      easyMix: this.easyMix,
      volume: this.volume,
    };
  }

  _emitChange() {
    const st = this.getState();
    this.cb.onChange?.(st);
    this.engine?.emit?.("beatStateChanged", st);
  }
}
