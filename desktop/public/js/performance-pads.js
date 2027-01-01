// 100% Copyright-Free Procedural Web Audio Soundboard Engine (zero external MP3 dependencies).
// Every built-in cue is synthesized locally in stereo PCM; users may also drop custom audio into the 'custom' bank.
export const LIVE_CLIPS = [
  { synthCue: "airhorn",  name: "에어혼",    hint: "뿜뿜뿜", family: "synth:airhorn" },
  { synthCue: "applause", name: "박수갈채",  hint: "2.4초",  family: "synth:applause" },
  { synthCue: "crowd",    name: "함성",      hint: "2.8초",  family: "synth:crowd" },
  { synthCue: "boom",     name: "붐",        hint: "충격",   family: "synth:boom" },
  { synthCue: "drum",     name: "드럼 스팅", hint: "리듬",   family: "synth:drum" },
  { synthCue: "bugle",    name: "기상나팔",  hint: "집중",   family: "synth:bugle" },
  { synthCue: "choir",    name: "축복 화음", hint: "4.2초",  family: "synth:choir", toggle: true },
];

// 4-Bank Event & Recreation Soundboard Definitions (100% Procedural WebAudio + User Custom Slots)
export const SOUNDBOARD_BANKS = {
  basic: [
    { kind: "synthCue", cue: "airhorn", name: "에어혼", hint: "뿜뿜뿜" },
    { kind: "synthCue", cue: "applause", name: "박수갈채", hint: "2.4초" },
    { kind: "synthCue", cue: "crowd", name: "함성", hint: "2.8초" },
    { kind: "synthCue", cue: "boom", name: "붐", hint: "충격", duck: true },
    { kind: "synthCue", cue: "drum", name: "드럼 스팅", hint: "리듬", duck: true },
    { kind: "synthCue", cue: "bugle", name: "기상나팔", hint: "집중" },
    { kind: "synthCue", cue: "choir", name: "축복 화음", hint: "4.2초", toggle: true },
    { kind: "subDrop", name: "서브드롭", hint: "4박" },
  ],
  ceremony: [
    { kind: "synthCue", cue: "fanfare", name: "팡파레", hint: "시상", duck: true },
    { kind: "synthCue", cue: "drumrollBurst", name: "두구두구", hint: "롤" },
    { kind: "synthCue", cue: "choir", name: "축복 화음", hint: "4.2초", toggle: true },
    { kind: "synthCue", cue: "crowd", name: "대함성", hint: "2.8초" },
    { kind: "synthCue", cue: "clink", name: "건배 짠", hint: "건배" },
    { kind: "synthCue", cue: "applause", name: "박수갈채", hint: "2.4초" },
    { kind: "synthCue", cue: "boom", name: "시상 붐", hint: "충격", duck: true },
    { kind: "subDrop", name: "VIP 드롭", hint: "4박" },
  ],
  variety: [
    { kind: "synthCue", cue: "dingdong", name: "딩동댕", hint: "정답" },
    { kind: "synthCue", cue: "buzzer", name: "땡!", hint: "오답" },
    { kind: "synthCue", cue: "sadTrombone", name: "실패음", hint: "아쉬움" },
    { kind: "synthCue", cue: "dudung", name: "두둥 충격", hint: "반전", duck: true },
    { kind: "synthCue", cue: "boing", name: "뿅 코믹", hint: "예능" },
    { kind: "synthCue", cue: "whistle", name: "호루라기", hint: "집중" },
    { kind: "synthCue", cue: "airhorn", name: "에어혼", hint: "뿜뿜뿜" },
    { kind: "synthCue", cue: "tada", name: "짜잔!", hint: "공개" },
  ],
  custom: Array.from({ length: 8 }, (_, i) => ({
    kind: "custom",
    slot: i,
    name: `내효과 ${i + 1}`,
    hint: "드래그 등록",
  })),
};

const CORE_SYNTH_CUES = [
  "airhorn", "applause", "crowd", "tada", "fanfare", "drumrollBurst",
];
const EXTRA_SYNTH_CUES = [
  "boom", "drum", "bugle", "choir", "drumrollLoop",
  "dingdong", "buzzer", "clink", "dudung", "boing", "whistle", "sadTrombone",
];
const ALL_SYNTH_CUES = [...CORE_SYNTH_CUES, ...EXTRA_SYNTH_CUES];
const LEGACY_DRUMS = ["kick", "clap", "hat", "snare", "tom", "rise", "drop", "scratch"];

const TAU = 2 * Math.PI;
const NAMES = ["kick", "clap", "hat", "snare", "fill", "roll", "rise", "drop", "scratch"];
const DURATIONS = { kick: .33, clap: .28, hat: .11, snare: .26, tom: .29, rise: .47, drop: 1.12, scratch: .55 };
const LEVELS = { kick: .39, clap: .27, hat: .17, snare: .29, tom: .29, rise: .27, drop: .42, scratch: .26 };
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const yieldFast = () => new Promise(done => setTimeout(done, 4));

// A voiced "ah" with three groups of harmonics. Scan it twice in both
// directions, slowing at each turnaround and gating the fader between cuts.
function scratchStab(samples, sr, random) {
  const vowel = new Float32Array(Math.ceil(sr * .2));
  const weights = [0, .28, .15, .18, .45, .95, .32, .37, .6, .21, .1, .04, .03, .03, .04, .085, .15, .1];
  let last = 0;
  for (let i = 0; i < vowel.length; i++) {
    const t = i / sr;
    const phase = TAU * (154 * t - 24 * t * t + .034 * Math.sin(31 * t));
    let s = 0;
    for (let h = 1; h < weights.length; h++) s += weights[h] * Math.sin(h * phase + h * h * .23);
    const noise = random();
    vowel[i] = s + .17 * (noise - last);
    last = noise;
  }
  for (const [offset, forward, backward, distance] of [[0, .132, .097, .131], [.274, .104, .162, .143]]) {
    const frames = Math.floor((forward + backward) * sr);
    for (let i = 0; i < frames; i++) {
      const t = i / sr;
      const push = t < forward;
      const u = push ? t / forward : (t - forward) / backward;
      const pos = (.021 + distance * (.5 + (push ? -.5 : .5) * Math.cos(Math.PI * u))) * sr;
      const k = Math.floor(pos);
      const gate = Math.min(1, u * 14, (1 - u) * 7) * (push ? 1 : .76);
      samples[Math.floor(offset * sr) + i] = gate * (vowel[k] + (vowel[k + 1] - vowel[k]) * (pos - k));
    }
  }
}

// Key 9 and SAMPLER 8 follow the deck tempo. The seven MP3s keep original speed.
const MIX = {
  6: { name: "scratchCut", beats: 1, level: .204 },
  7: { name: "subDrop", beats: 4, level: .378 },
};

// Each hit has its own membrane, stick transient and snare wire/hat noise.
function drum(out, sr, random, at, kind, hz, velocity) {
  const start = Math.round(at * sr);
  const snare = kind === "snare", hat = kind === "hat", kick = kind === "kick";
  const decay = hat ? .024 : snare ? .052 : kick ? .093 : .089;
  const count = Math.min(out.length - start, Math.ceil(5 * decay * sr));
  const lo = 1 - Math.exp(-TAU * (hat ? 5650 : 950) / sr);
  const hi = 1 - Math.exp(-TAU * 7600 / sr);
  let low = 0, high = 0;
  for (let i = 0; i < count; i++) {
    const n = random(), t = i / sr;
    low += lo * (n - low);
    high += hi * (n - high);
    const air = high - low + .3 * (n - high);
    const snap = Math.exp(-t / .007);
    const body = Math.exp(-t / decay);
    const phase = TAU * (hz * t + (kick ? 3.15 : snare ? .63 : 1.67) * (1 - Math.exp(-t / .021)));
    const shell = Math.sin(phase) + .32 * Math.sin(phase * 1.51 + .42) + .18 * Math.sin(phase * 2.36);
    const signal = hat ? 2.1 * air : snare ? .57 * shell + 1.65 * air : .94 * shell;
    out[start + i] += velocity * Math.min(1, i / (sr * .001)) * (body * signal + snap * air * .78);
  }
}

// Cut a raspy break sample on the forward and return strokes.
function scratchCut(out, sr, random) {
  const record = new Float32Array(Math.ceil(sr * .23));
  drum(record, sr, random, 0, "snare", 193, .57);
  let low = 0;
  for (let i = 0; i < record.length; i++) {
    const t = i / sr, n = random();
    low += .29 * (n - low);
    const p = TAU * (121 * t + 49 * t * t);
    const rasp = .44 * Math.sin(p * 3) + .38 * Math.sin(p * 6 + .37) + .2 * Math.sin(p * 13 + .96);
    record[i] += rasp * Math.exp(-t * 4) + (n - low) * (.11 + .49 * Math.min(1, t * 6));
  }
  for (const [start, duration, distance, reverse] of [
    [0, .132, .16, false], [.144, .086, .107, true], [.25, .077, .114, false],
    [.34, .055, .086, true], [.406, .094, .135, false],
  ]) {
    const length = Math.floor(sr * duration), offset = Math.round(start * sr);
    for (let i = 0; i < length; i++) {
      const u = i / length, travel = .5 - .5 * Math.cos(Math.PI * u);
      const p = (.004 + distance * (reverse ? 1 - travel : travel)) * sr;
      const k = Math.floor(p);
      const gate = Math.min(1, u * 10, (1 - u) * 8) * (reverse ? .78 : 1);
      out[offset + i] = (record[k] + (record[k + 1] - record[k]) * (p - k)) * gate;
    }
  }
}

function subDrop(out, sr, random) {
  let phase = 0, last = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr, n = random();
    phase += TAU * (38 + 57 * Math.exp(-t / .43) + 110 * Math.exp(-t / .017)) / sr;
    // Upper partials keep the fall audible on small speakers.
    const shell = Math.sin(phase) + .36 * Math.sin(2 * phase + .14) + .27 * Math.sin(3 * phase);
    const grit = .16 * Math.sin(phase * 5) + .09 * Math.sin(phase * 7 + .81);
    const click = (n - last) * Math.exp(-t / .018);
    out[i] = (Math.tanh(shell * 1.36) + grit * Math.exp(-t / .91) + click * .36) * Math.exp(-t / .86);
    last = n;
  }
}

function renderMix(ctx, pad) {
  // Keep filter tuning and cache size independent of the output device.
  // Web Audio resamples each source to the actual context sample rate.
  const sr = 32000;
  const buf = ctx.createBuffer(1, Math.round(pad.beats * .5 * sr), sr);
  const out = buf.getChannelData(0);
  let seed = 0x31fa8d;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648) - 1;
  switch (pad.name) {
    case "scratchCut": scratchCut(out, sr, random); break;
    case "subDrop": subDrop(out, sr, random); break;
  }
  // Sparse room reflections, DC rejection, short fades, then level matching.
  const a = Math.round(.013 * sr), b = Math.round(.031 * sr), c = Math.round(.047 * sr);
  const room = pad.name === "subDrop" ? 0 : .14;
  const highpass = 1 - Math.exp(-TAU * 19 / sr);
  let dc = 0, energy = 0;
  for (let i = 0; i < out.length; i++) {
    let y = out[i];
    if (i >= a) y += room * out[i - a];
    if (i >= b) y -= room * .68 * out[i - b];
    if (i >= c) y += room * .41 * out[i - c];
    dc += highpass * (y - dc);
    out[i] = (y - dc) * Math.min(1, i / (sr * .001), (out.length - 1 - i) / (sr * .009));
    energy += out[i] * out[i];
  }
  const gain = pad.level / Math.max(.001, Math.sqrt(energy / out.length));
  for (let i = 0; i < out.length; i++) out[i] = .67 * Math.tanh(out[i] * gain / .67);
  return buf;
}

// Synthesize Korean event & recreation cues cleanly in Web Audio (zero external files).
export function renderSynthCue(ctx, cue) {
  const sr = 32000;
  let seed = 0x51a7c3;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648) - 1;
  const durations = {
    airhorn: 1.48,
    crowd: 2.80,
    boom: 2.10,
    drum: 1.05,
    bugle: 2.35,
    choir: 4.20,
    fanfare: 2.1,
    drumrollLoop: 0.72,
    drumrollBurst: 1.55,
    clink: 1.05,
    applause: 2.40,
    tada: 1.45,
    dingdong: 1.15,
    buzzer: 0.85,
    sadTrombone: 1.95,
    dudung: 1.35,
    boing: 0.55,
    whistle: 0.95,
  };
  const dur = durations[cue] || 1.0;
  const len = Math.round(dur * sr);

  // Classic DJ / reggae triple-blast brass airhorn ("Poom-Poom-Pooooom!").
  if (cue === "airhorn") {
    const buf = ctx.createBuffer(2, len, sr);
    const left = buf.getChannelData(0);
    const right = buf.getChannelData(1);
    const blasts = [
      [0.000, 0.145, 0.96],
      [0.185, 0.145, 1.00],
      [0.375, 0.980, 1.05],
    ];
    // Multi-reed brass cluster (G4 / B4 / D5 / G5 + detuned twin horns for stereo width).
    const voicesL = [391.0, 492.5, 586.0, 782.0, 394.8, 788.0];
    const voicesR = [393.5, 495.5, 589.5, 786.5, 389.5, 780.0];
    const sawHarmonics = (ph) => (
      0.55 * Math.sin(ph) +
      0.34 * Math.sin(2 * ph + 0.18) +
      0.24 * Math.sin(3 * ph + 0.35) +
      0.16 * Math.sin(4 * ph + 0.10) +
      0.11 * Math.sin(5 * ph + 0.42) +
      0.07 * Math.sin(6 * ph)
    );
    for (const [st, d, amp] of blasts) {
      const s0 = Math.round(st * sr);
      const cnt = Math.min(len - s0, Math.round(d * sr));
      const phL = new Float64Array(voicesL.length);
      const phR = new Float64Array(voicesR.length);
      for (let i = 0; i < cnt; i++) {
        const t = i / sr;
        const scoop = 1 + 0.048 * Math.exp(-t / 0.016) - 0.018 * Math.max(0, (t - d + 0.09) / 0.09);
        const env = Math.min(1, t / 0.004) * Math.min(1, (d - t) / 0.022) * (d > 0.3 ? Math.exp(-Math.max(0, t - 0.25) / 1.15) : 1);
        let vL = 0, vR = 0;
        for (let k = 0; k < voicesL.length; k++) {
          phL[k] += (TAU * voicesL[k] * scoop) / sr;
          phR[k] += (TAU * voicesR[k] * scoop) / sr;
          vL += sawHarmonics(phL[k]);
          vR += sawHarmonics(phR[k]);
        }
        left[s0 + i] += Math.tanh((vL / voicesL.length) * 2.1) * env * amp * 0.62;
        right[s0 + i] += Math.tanh((vR / voicesR.length) * 2.1) * env * amp * 0.62;
      }
    }
    // Resonant nasal horn body (bandpass emphasis around 1.65kHz) + short club reflections.
    const w0 = (TAU * 1650) / sr, alpha = Math.sin(w0) / (2 * 1.15);
    const b0 = alpha / (1 + alpha), a1 = (-2 * Math.cos(w0)) / (1 + alpha), a2 = (1 - alpha) / (1 + alpha);
    let lx1 = 0, lx2 = 0, ly1 = 0, ly2 = 0;
    let rx1 = 0, rx2 = 0, ry1 = 0, ry2 = 0;
    for (let i = 0; i < len; i++) {
      const xl = left[i], xr = right[i];
      const yl = b0 * (xl - lx2) - a1 * ly1 - a2 * ly2;
      lx2 = lx1; lx1 = xl; ly2 = ly1; ly1 = yl;
      const yr = b0 * (xr - rx2) - a1 * ry1 - a2 * ry2;
      rx2 = rx1; rx1 = xr; ry2 = ry1; ry1 = yr;
      left[i] = xl * 0.58 + yl * 0.72;
      right[i] = xr * 0.58 + yr * 0.72;
    }
    const d1 = Math.round(0.023 * sr), d2 = Math.round(0.049 * sr);
    for (let i = d2; i < len; i++) {
      left[i] += 0.16 * right[i - d1] + 0.09 * left[i - d2];
      right[i] += 0.16 * left[i - d1] + 0.09 * right[i - d2];
    }
    let peak = 0.001;
    const tailStart = Math.round(1.28 * sr);
    for (let i = 0; i < len; i++) {
      const tail = i > tailStart ? Math.max(0, (len - 1 - i) / (len - 1 - tailStart)) : 1;
      left[i] *= tail; right[i] *= tail;
      peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    }
    const norm = 0.76 / peak;
    for (let i = 0; i < len; i++) {
      left[i] = Math.tanh(left[i] * norm * 1.15) * 0.84;
      right[i] = Math.tanh(right[i] * norm * 1.15) * 0.84;
    }
    return buf;
  }

  // Energetic stadium crowd cheer swell (2.80s stereo vowel formants + excited cheers + wide hall).
  if (cue === "crowd") {
    const buf = ctx.createBuffer(2, len, sr);
    const left = buf.getChannelData(0);
    const right = buf.getChannelData(1);
    const rand01 = () => (random() + 1) * 0.5;
    // Three stereo formant resonator bands modeling cheering "Wooo / Ahhh!" crowd energy.
    const makeBand = (fc, q) => {
      const w0 = (TAU * fc) / sr, a = Math.sin(w0) / (2 * q);
      return { b0: a / (1 + a), a1: (-2 * Math.cos(w0)) / (1 + a), a2: (1 - a) / (1 + a), x1: 0, x2: 0, y1: 0, y2: 0 };
    };
    const stepBand = (b, x) => {
      const y = b.b0 * (x - b.x2) - b.a1 * b.y1 - b.a2 * b.y2;
      b.x2 = b.x1; b.x1 = x; b.y2 = b.y1; b.y1 = y;
      return y;
    };
    const bandsL = [makeBand(560, 2.4), makeBand(1160, 2.8), makeBand(2320, 2.2), makeBand(3700, 1.5)];
    const bandsR = [makeBand(595, 2.4), makeBand(1210, 2.8), makeBand(2460, 2.2), makeBand(3920, 1.5)];
    const weights = [0.75, 1.0, 0.65, 0.28];
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const swell = Math.min(1, t / 0.045) * (t < 1.85 ? (0.82 + 0.24 * Math.sin((t / 1.85) * Math.PI)) : Math.exp(-(t - 1.85) / 0.42));
      const nL = random(), nR = random();
      let sL = 0, sR = 0;
      for (let b = 0; b < 4; b++) {
        sL += stepBand(bandsL[b], nL) * weights[b];
        sR += stepBand(bandsR[b], nR) * weights[b];
      }
      left[i] = sL * swell;
      right[i] = sR * swell;
    }
    // Layered excited cheering voice arcs ("Wooo!") panned across the stereo stadium field.
    for (let v = 0; v < 22; v++) {
      const st = rand01() * 0.55;
      const vd = 0.65 + rand01() * 1.15;
      const s0 = Math.round(st * sr);
      const cnt = Math.min(len - s0, Math.round(vd * sr));
      const fBase = 260 + rand01() * 440;
      const pan = (rand01() * 2 - 1) * 0.88;
      const gL = Math.cos((pan + 1) * Math.PI * 0.25);
      const gR = Math.sin((pan + 1) * Math.PI * 0.25);
      let ph = rand01() * TAU;
      for (let i = 0; i < cnt; i++) {
        const u = i / cnt, t = i / sr;
        const f = fBase * (1 + 0.14 * Math.sin(Math.PI * u) + 0.015 * Math.sin(TAU * (5.2 + v * 0.2) * t));
        ph += (TAU * f) / sr;
        const env = Math.sin(Math.PI * u) * (0.045 + 0.02 * (v % 3));
        const tone = (0.62 * Math.sin(ph) + 0.28 * Math.sin(2 * ph) + 0.10 * Math.sin(3 * ph)) * env;
        left[s0 + i] += tone * gL;
        right[s0 + i] += tone * gR;
      }
    }
    // Scattered celebratory handclaps mixed inside the stadium cheer.
    for (let c = 0; c < 48; c++) {
      const at = 0.03 + rand01() * 2.05;
      const s0 = Math.round(at * sr);
      const cnt = Math.min(len - s0, Math.round(0.035 * sr));
      const pan = (rand01() * 2 - 1) * 0.9;
      const gL = Math.cos((pan + 1) * Math.PI * 0.25), gR = Math.sin((pan + 1) * Math.PI * 0.25);
      const cb = makeBand(1200 + rand01() * 1100, 2.2);
      for (let i = 0; i < cnt; i++) {
        const env = Math.exp(-(i / sr) / 0.009) * 0.34;
        const y = stepBand(cb, random() * env);
        left[s0 + i] += y * gL;
        right[s0 + i] += y * gR;
      }
    }
    const d1 = Math.round(0.027 * sr), d2 = Math.round(0.053 * sr);
    for (let i = d2; i < len; i++) {
      left[i] += 0.20 * right[i - d1] + 0.11 * left[i - d2];
      right[i] += 0.20 * left[i - d1] + 0.11 * right[i - d2];
    }
    let peak = 0.001;
    const headRamp = Math.round(0.002 * sr), tailStart = Math.round(2.10 * sr);
    for (let i = 0; i < len; i++) {
      const h = i < headRamp ? i / headRamp : 1;
      const tail = i > tailStart ? Math.pow(Math.max(0, (len - 1 - i) / (len - 1 - tailStart)), 1.4) : 1;
      left[i] *= h * tail; right[i] *= h * tail;
      peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    }
    const norm = 0.72 / peak;
    for (let i = 0; i < len; i++) {
      left[i] = Math.tanh(left[i] * norm * 1.12) * 0.80;
      right[i] = Math.tanh(right[i] * norm * 1.12) * 0.80;
    }
    return buf;
  }

  // Cinematic deep sub-impact boom (2.10s stereo: 105Hz->34Hz drop + punch transient + low hall tail).
  if (cue === "boom") {
    const buf = ctx.createBuffer(2, len, sr);
    const left = buf.getChannelData(0);
    const right = buf.getChannelData(1);
    let ph = 0, lpL = 0, lpR = 0;
    const fLp = 1 - Math.exp(-TAU * 420 / sr);
    const transient = new Float32Array(len);
    drum(transient, sr, random, 0.0, "kick", 92, 1.05);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const freq = 34 + 71 * Math.exp(-t / 0.115) + 18 * Math.exp(-t / 0.55);
      ph += (TAU * freq) / sr;
      const bodyEnv = Math.min(1, t / 0.003) * Math.exp(-t / 0.62);
      const sub = (Math.sin(ph) + 0.34 * Math.sin(2 * ph + 0.15) + 0.18 * Math.sin(3 * ph)) * bodyEnv;
      // Wide stereo low-rumble impact explosion tail.
      const nL = random(), nR = random();
      lpL += fLp * (nL - lpL);
      lpR += fLp * (nR - lpR);
      const rumbleEnv = Math.min(1, t / 0.006) * Math.exp(-t / 0.42);
      const snapEnv = Math.exp(-t / 0.022);
      left[i] = Math.tanh((sub * 1.15 + transient[i] * 0.68 + lpL * rumbleEnv * 0.72 + nL * snapEnv * 0.24) * 1.1);
      right[i] = Math.tanh((sub * 1.15 + transient[i] * 0.68 + lpR * rumbleEnv * 0.72 + nR * snapEnv * 0.24) * 1.1);
    }
    let peak = 0.001;
    const tailStart = Math.round(1.65 * sr);
    for (let i = 0; i < len; i++) {
      const tail = i > tailStart ? Math.max(0, (len - 1 - i) / (len - 1 - tailStart)) : 1;
      left[i] *= tail; right[i] *= tail;
      peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    }
    const norm = 0.78 / peak;
    for (let i = 0; i < len; i++) {
      left[i] *= norm;
      right[i] *= norm;
    }
    return buf;
  }

  // Comedy ba-dum-tss / rimshot drum sting (1.05s stereo).
  if (cue === "drum") {
    const buf = ctx.createBuffer(2, len, sr);
    const left = buf.getChannelData(0);
    const right = buf.getChannelData(1);
    const hits = new Float32Array(len);
    drum(hits, sr, random, 0.000, "snare", 205, 0.92);
    drum(hits, sr, random, 0.000, "tom", 168, 0.55);
    drum(hits, sr, random, 0.145, "tom", 112, 0.95);
    drum(hits, sr, random, 0.145, "kick", 68, 0.80);
    drum(hits, sr, random, 0.315, "hat", 5200, 0.90);
    // Sparkling stereo cymbal splash ("TSS!") at 0.315s.
    const cStart = Math.round(0.315 * sr);
    let hpL = 0, hpR = 0;
    const fHp = 1 - Math.exp(-TAU * 4600 / sr);
    const metalFreqs = [3420, 4890, 6170, 7910, 9540];
    for (let i = 0; i < len; i++) {
      let cL = 0, cR = 0;
      if (i >= cStart) {
        const t = (i - cStart) / sr;
        const env = Math.min(1, t / 0.002) * Math.exp(-t / 0.24);
        const nL = random(), nR = random();
        hpL += fHp * (nL - hpL);
        hpR += fHp * (nR - hpR);
        let mL = 0, mR = 0;
        for (let k = 0; k < metalFreqs.length; k++) {
          mL += Math.sin(TAU * metalFreqs[k] * t);
          mR += Math.sin(TAU * (metalFreqs[k] * 1.013) * t + 0.5);
        }
        cL = ((nL - hpL) * 0.58 + (mL / metalFreqs.length) * 0.26) * env;
        cR = ((nR - hpR) * 0.58 + (mR / metalFreqs.length) * 0.26) * env;
      }
      left[i] = hits[i] * 0.88 + cL * 0.72;
      right[i] = hits[i] * 0.88 + cR * 0.72;
    }
    let peak = 0.001;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    const norm = 0.76 / peak;
    for (let i = 0; i < len; i++) {
      left[i] = Math.tanh(left[i] * norm * 1.1) * 0.84;
      right[i] = Math.tanh(right[i] * norm * 1.1) * 0.84;
    }
    return buf;
  }

  // Bright 4-note brass attention bugle call (2.35s stereo: G4 -> C5 -> E5 -> G5!).
  if (cue === "bugle") {
    const buf = ctx.createBuffer(2, len, sr);
    const left = buf.getChannelData(0);
    const right = buf.getChannelData(1);
    const notes = [
      [0.000, 0.215, 392.00, 0.85],
      [0.240, 0.215, 523.25, 0.90],
      [0.480, 0.245, 659.25, 0.95],
      [0.755, 1.480, 783.99, 1.05],
    ];
    for (const [st, d, freq, amp] of notes) {
      const s0 = Math.round(st * sr);
      const cnt = Math.min(len - s0, Math.round(d * sr));
      let phL = 0, phR = 0;
      for (let i = 0; i < cnt; i++) {
        const t = i / sr;
        const vib = d > 0.5 && t > 0.14 ? 1 + 0.006 * Math.sin(TAU * 5.8 * t) : 1;
        const scoop = 1 - 0.024 * Math.exp(-t / 0.014);
        phL += (TAU * freq * vib * scoop) / sr;
        phR += (TAU * (freq * 1.0025) * vib * scoop) / sr;
        const env = Math.min(1, t / 0.012) * Math.exp(-t / (d * 1.25)) * Math.min(1, (d - t) / 0.035);
        const bright = 0.65 + 0.35 * Math.exp(-t / 0.18);
        const brass = (ph) => (
          0.52 * Math.sin(ph) +
          0.34 * Math.sin(2 * ph + 0.15) +
          0.22 * bright * Math.sin(3 * ph + 0.25) +
          0.14 * bright * Math.sin(4 * ph) +
          0.07 * bright * Math.sin(5 * ph)
        );
        left[s0 + i] += brass(phL) * env * amp * 0.52;
        right[s0 + i] += brass(phR) * env * amp * 0.52;
      }
    }
    const d1 = Math.round(0.021 * sr), d2 = Math.round(0.047 * sr);
    for (let i = d2; i < len; i++) {
      left[i] += 0.20 * right[i - d1] + 0.11 * left[i - d2];
      right[i] += 0.20 * left[i - d1] + 0.11 * right[i - d2];
    }
    let peak = 0.001;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    const norm = 0.72 / peak;
    for (let i = 0; i < len; i++) {
      left[i] = Math.tanh(left[i] * norm * 1.12) * 0.80;
      right[i] = Math.tanh(right[i] * norm * 1.12) * 0.80;
    }
    return buf;
  }

  // Lush celebratory Major-7th angelic shimmer choir pad (4.20s stereo).
  if (cue === "choir") {
    const buf = ctx.createBuffer(2, len, sr);
    const left = buf.getChannelData(0);
    const right = buf.getChannelData(1);
    const chord = [
      [261.63, -0.50, 0.26], // C4
      [392.00,  0.40, 0.22], // G4
      [493.88, -0.35, 0.18], // B4 (Maj7 glow)
      [523.25,  0.00, 0.24], // C5
      [659.25,  0.55, 0.20], // E5
      [783.99, -0.60, 0.16], // G5
      [1046.50, 0.30, 0.11], // C6 angelic top
    ];
    for (let v = 0; v < chord.length; v++) {
      const [freq, pan, amp] = chord[v];
      const gL = Math.cos((pan + 1) * Math.PI * 0.25);
      const gR = Math.sin((pan + 1) * Math.PI * 0.25);
      const detune = 1 + (v % 2 === 0 ? 0.0032 : -0.0032);
      let ph1 = v * 0.7, ph2 = v * 1.3;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const vib = 1 + 0.0045 * Math.sin(TAU * (4.8 + v * 0.27) * t);
        ph1 += (TAU * freq * vib) / sr;
        ph2 += (TAU * freq * detune * vib) / sr;
        const attack = Math.min(1, t / 0.18);
        const swell = 0.78 + 0.22 * Math.sin(Math.min(1, t / 2.2) * Math.PI);
        const release = t > 2.85 ? Math.pow(Math.max(0, (dur - t) / (dur - 2.85)), 1.55) : 1;
        const env = attack * swell * release * amp;
        const voice = (
          0.58 * (Math.sin(ph1) + Math.sin(ph2)) * 0.5 +
          0.26 * (Math.sin(2 * ph1 + 0.2) + Math.sin(2 * ph2)) * 0.5 +
          0.11 * Math.sin(3 * ph1) +
          0.05 * Math.sin(4 * ph2)
        ) * env;
        left[i] += voice * gL;
        right[i] += voice * gR;
      }
    }
    // Delicate sparkle bell shimmer on the opening downbeat.
    const chimes = [[0.01, 1046.50, -0.5], [0.09, 1318.51, 0.5], [0.18, 1567.98, -0.35], [0.27, 1975.53, 0.4]];
    for (const [st, f, pan] of chimes) {
      const s0 = Math.round(st * sr);
      const gL = Math.cos((pan + 1) * Math.PI * 0.25), gR = Math.sin((pan + 1) * Math.PI * 0.25);
      for (let i = s0; i < len; i++) {
        const t = (i - s0) / sr;
        const c = Math.sin(TAU * f * t) * Math.min(1, t / 0.004) * Math.exp(-t / 0.75) * 0.11;
        left[i] += c * gL;
        right[i] += c * gR;
      }
    }
    let peak = 0.001;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    const norm = 0.66 / peak;
    for (let i = 0; i < len; i++) {
      left[i] = Math.tanh(left[i] * norm * 1.08) * 0.76;
      right[i] = Math.tanh(right[i] * norm * 1.08) * 0.76;
    }
    return buf;
  }

  // Lush 2-channel Stereo Crowd Applause (2.40s, instant 0.000s onset burst + 140 claps + hall warmth).
  if (cue === "applause") {
    const buf = ctx.createBuffer(2, len, sr);
    const left = buf.getChannelData(0);
    const right = buf.getChannelData(1);
    const rand01 = () => (random() + 1) * 0.5;
    const totalClaps = 140;

    for (let c = 0; c < totalClaps; c++) {
      let at;
      if (c < 18) {
        // Instant 0.000s .. 0.024s onset burst so Pad #6 hits with zero fade-in lag.
        at = (c / 18) * 0.022 + rand01() * 0.002;
      } else if (c < 120) {
        // Dense enthusiastic swell across 0.025s .. 1.75s.
        at = 0.025 + ((c - 18) / 102) * 1.70 + (rand01() - 0.5) * 0.04;
      } else {
        // Organic trailing claps across 1.75s .. 2.18s.
        at = 1.75 + ((c - 120) / 20) * 0.42 + rand01() * 0.03;
      }
      at = Math.max(0, Math.min(dur - 0.08, at));

      // Individual palm-cavity resonant bandpass (750Hz .. 2300Hz) + stereo pan + 0.35ms ITD.
      const pan = (rand01() * 2 - 1) * 0.92;
      const angle = (pan + 1) * Math.PI * 0.25;
      const gainL = Math.cos(angle);
      const gainR = Math.sin(angle);
      const itd = Math.round(pan * 0.00035 * sr);

      const fc = 750 + rand01() * 1550;
      const q = 2.1 + rand01() * 1.5;
      const w0 = (TAU * fc) / sr;
      const alpha = Math.sin(w0) / (2 * q);
      const b0 = alpha / (1 + alpha);
      const a1 = (-2 * Math.cos(w0)) / (1 + alpha);
      const a2 = (1 - alpha) / (1 + alpha);

      const slapGap = 0.004 + rand01() * 0.0045;
      const decay = 0.009 + rand01() * 0.009;
      const clapDur = Math.min(0.075, decay * 5.2 + slapGap);
      const cnt = Math.min(len - Math.round(at * sr), Math.round(clapDur * sr));
      const baseIdx = Math.round(at * sr);
      const swellWeight = at < 0.03 ? 1.15 : at < 1.65 ? (0.85 + 0.30 * Math.sin((at / 1.65) * Math.PI)) : Math.max(0.22, (2.25 - at) / 0.65);
      const amp = (0.28 + rand01() * 0.24) * swellWeight;

      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < cnt; i++) {
        const t = i / sr;
        const n = random();
        // 2-stage palm slap transient: immediate contact + cupped secondary slap.
        const e1 = Math.exp(-t / decay);
        const e2 = t >= slapGap ? 0.62 * Math.exp(-(t - slapGap) / (decay * 1.25)) : 0;
        const env = (e1 + e2) * Math.min(1, i / 12);
        const x0 = n * env;
        const y0 = b0 * (x0 - x2) - a1 * y1 - a2 * y2;
        x2 = x1; x1 = x0; y2 = y1; y1 = y0;
        const sample = (y0 * 1.65 + x0 * 0.14) * amp;

        const iL = baseIdx + i + (itd > 0 ? itd : 0);
        const iR = baseIdx + i + (itd < 0 ? -itd : 0);
        if (iL >= 0 && iL < len) left[iL] += sample * gainL;
        if (iR >= 0 && iR < len) right[iR] += sample * gainR;
      }
    }

    // Subtle warm crowd cheer formant bed underneath (0.015s .. 1.95s).
    let lpL = 0, hpL = 0, lpR = 0, hpR = 0;
    const fLp = 1 - Math.exp(-TAU * 1350 / sr);
    const fHp = 1 - Math.exp(-TAU * 420 / sr);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const bedEnv = Math.min(1, t / 0.04) * (t < 1.65 ? 1 : Math.exp(-(t - 1.65) / 0.30));
      const nL = random(), nR = random();
      lpL += fLp * (nL - lpL); hpL += fHp * (lpL - hpL);
      lpR += fLp * (nR - lpR); hpR += fHp * (lpR - hpR);
      left[i] += (lpL - hpL) * bedEnv * 0.16;
      right[i] += (lpR - hpR) * bedEnv * 0.16;
    }

    // Short diffuse stereo hall reflections for natural tail decay across 1.75s .. 2.40s.
    const d1 = Math.round(0.019 * sr), d2 = Math.round(0.037 * sr), d3 = Math.round(0.061 * sr);
    for (let i = d3; i < len; i++) {
      const l = left[i], r = right[i];
      left[i] = l + 0.19 * right[i - d1] + 0.13 * left[i - d2] - 0.08 * right[i - d3];
      right[i] = r + 0.19 * left[i - d1] + 0.13 * right[i - d2] - 0.08 * left[i - d3];
    }

    // Micro 1.5ms click-free head ramp + natural tail fade + stereo normalization.
    let peak = 0.001;
    const headRamp = Math.round(0.0015 * sr);
    const tailStart = Math.round(1.80 * sr);
    for (let i = 0; i < len; i++) {
      const h = i < headRamp ? i / headRamp : 1;
      const tail = i > tailStart ? Math.pow(Math.max(0, (len - 1 - i) / (len - 1 - tailStart)), 1.35) : 1;
      left[i] *= h * tail;
      right[i] *= h * tail;
      peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    }
    const norm = 0.72 / peak;
    for (let i = 0; i < len; i++) {
      left[i] = Math.tanh(left[i] * norm * 1.15) * 0.80;
      right[i] = Math.tanh(right[i] * norm * 1.15) * 0.80;
    }
    return buf;
  }

  // Bright game-show reveal "Ta-Da!!" (1.45s stereo, instant 0.000s attack + sparkle chime).
  if (cue === "tada") {
    const buf = ctx.createBuffer(2, len, sr);
    const left = buf.getChannelData(0);
    const right = buf.getChannelData(1);
    const mono = new Float32Array(len);

    // Pickup "Ta-" at 0.000s (instant attack) -> triumphant "-Da!!" Cmaj9 chord at 0.155s.
    const hits = [
      [0.000, 0.145, [196.00, 293.66, 392.00, 587.33], 0.58],
      [0.155, 1.240, [261.63, 329.63, 392.00, 523.25, 587.33, 659.25, 783.99], 0.86],
    ];
    for (const [st, d, freqs, amp] of hits) {
      const s0 = Math.round(st * sr), cnt = Math.min(len - s0, Math.round(d * sr));
      for (let i = 0; i < cnt; i++) {
        const t = i / sr;
        const env = Math.min(1, t / 0.004) * Math.exp(-t / (d * 0.72)) * Math.min(1, (cnt - i) / (sr * 0.035));
        let v = 0;
        for (const f of freqs) {
          const p = TAU * f * t;
          v += 0.56 * Math.sin(p) + 0.30 * Math.sin(2 * p + 0.15) + 0.16 * Math.sin(3 * p) + 0.07 * Math.sin(4 * p);
        }
        mono[s0 + i] += (v / freqs.length) * env * amp;
      }
    }
    drum(mono, sr, random, 0.000, "snare", 220, 0.48);
    drum(mono, sr, random, 0.155, "kick", 64, 0.82);

    // Shimmering stereo sparkle bell arpeggio on the reveal chord.
    const bells = [
      [0.155, 1046.50, -0.45],
      [0.210, 1318.51,  0.45],
      [0.265, 1567.98, -0.55],
      [0.325, 2093.00,  0.55],
    ];
    for (const [st, f, pan] of bells) {
      const s0 = Math.round(st * sr);
      const gL = Math.cos((pan + 1) * Math.PI * 0.25);
      const gR = Math.sin((pan + 1) * Math.PI * 0.25);
      for (let i = s0; i < len; i++) {
        const t = (i - s0) / sr;
        const env = Math.min(1, t / 0.002) * Math.exp(-t / 0.36);
        const bell = (Math.sin(TAU * f * t) + 0.28 * Math.sin(TAU * f * 2 * t)) * env * 0.28;
        left[i] += bell * gL;
        right[i] += bell * gR;
      }
    }

    // Light cymbal shimmer + merge mono brass into stereo.
    let hp = 0;
    const cStart = Math.round(0.155 * sr);
    for (let i = 0; i < len; i++) {
      let sh = 0;
      if (i >= cStart) {
        const t = (i - cStart) / sr, n = random();
        hp += 0.42 * (n - hp);
        sh = (n - hp) * Math.exp(-t / 0.42) * 0.18;
      }
      left[i] += mono[i] + sh;
      right[i] += mono[i] - sh * 0.85;
    }

    let peak = 0.001;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    const norm = 0.68 / peak;
    for (let i = 0; i < len; i++) {
      left[i] = Math.tanh(left[i] * norm * 1.12) * 0.78;
      right[i] = Math.tanh(right[i] * norm * 1.12) * 0.78;
    }
    return buf;
  }

  const buf = ctx.createBuffer(1, len, sr);
  const out = buf.getChannelData(0);

  if (cue === "drumrollLoop") {
    // Seamless 12-hit marching snare roll loop (~16.7 hits/sec).
    const hits = 12, step = dur / hits;
    for (let h = 0; h < hits; h++) {
      const jitter = (h % 2 === 0 ? 0 : 0.004);
      const hz = 186 + (h % 2 === 0 ? 6 : -5) + (h % 3) * 2;
      const vel = 0.72 + (h % 4 === 0 ? 0.14 : 0) + (h % 2 === 0 ? 0.06 : -0.05);
      drum(out, sr, random, h * step + jitter, "snare", hz, vel);
    }
    // Wrap tail energy smoothly back into head for seamless loop.
    const wrap = Math.round(0.06 * sr);
    for (let i = 0; i < wrap; i++) {
      const w = i / wrap;
      out[i] = out[i] * w + out[len - wrap + i] * (1 - w);
    }
  } else if (cue === "drumrollBurst") {
    for (let h = 0; h < 22; h++) {
      const at = h * 0.056;
      const vel = 0.42 + (h / 22) * 0.58;
      drum(out, sr, random, at, "snare", 184 + h * 1.4, vel);
    }
    drum(out, sr, random, 1.26, "kick", 62, 1.05);
    drum(out, sr, random, 1.26, "snare", 210, 1.0);
  } else if (cue === "fanfare") {
    // Classic bright brass award fanfare: C5 - G4 - C5 - E5! + cymbal shimmer.
    const notes = [
      [0.00, 0.14, [523.25, 261.63]],
      [0.16, 0.14, [392.00, 196.00]],
      [0.32, 0.16, [523.25, 261.63]],
      [0.50, 1.45, [523.25, 659.25, 783.99, 1046.5]],
    ];
    for (const [st, d, freqs] of notes) {
      const s0 = Math.round(st * sr), cnt = Math.min(len - s0, Math.round(d * sr));
      for (let i = 0; i < cnt; i++) {
        const t = i / sr;
        const env = Math.min(1, t / 0.015) * Math.exp(-t / (d * 0.85)) * Math.min(1, (cnt - i) / (sr * 0.03));
        let v = 0;
        for (const f of freqs) {
          const p = TAU * f * t;
          v += 0.55 * Math.sin(p) + 0.34 * Math.sin(2 * p + 0.2) + 0.18 * Math.sin(3 * p) + 0.08 * Math.sin(4 * p);
        }
        out[s0 + i] += (v / freqs.length) * env * 0.52;
      }
    }
    // Crash shimmer on final chord.
    let hp1 = 0, hp2 = 0;
    const cStart = Math.round(0.50 * sr);
    for (let i = cStart; i < len; i++) {
      const t = (i - cStart) / sr, n = random();
      hp1 += 0.45 * (n - hp1);
      hp2 += 0.22 * (hp1 - hp2);
      out[i] += (n - hp1) * Math.exp(-t / 0.55) * 0.26;
    }
    drum(out, sr, random, 0.50, "kick", 58, 0.85);
  } else if (cue === "clink") {
    // Crystal wine glass cheers clink + sparkling overtones.
    const freqs = [2420, 3890, 5610, 7420, 9150];
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      let s = 0;
      for (let k = 0; k < freqs.length; k++) {
        const decay = 0.38 / (1 + k * 0.55);
        s += Math.sin(TAU * freqs[k] * t) * Math.exp(-t / decay) * (1 / (1 + k * 0.45));
      }
      const second = t > 0.11 ? Math.sin(TAU * 2680 * (t - 0.11)) * Math.exp(-(t - 0.11) / 0.32) * 0.55 : 0;
      out[i] = (s * 0.48 + second) * Math.min(1, t / 0.002);
    }
  } else if (cue === "dingdong") {
    // Bright Korean quiz correct chime: C5 -> E5 -> G5 -> C6!
    const notes = [[0.0, 523.25], [0.14, 659.25], [0.28, 783.99], [0.43, 1046.5]];
    for (const [st, f] of notes) {
      const s0 = Math.round(st * sr);
      for (let i = s0; i < len; i++) {
        const t = (i - s0) / sr;
        const env = Math.min(1, t / 0.004) * Math.exp(-t / 0.34);
        out[i] += (Math.sin(TAU * f * t) + 0.32 * Math.sin(TAU * f * 2 * t) + 0.12 * Math.sin(TAU * f * 3 * t)) * env * 0.38;
      }
    }
  } else if (cue === "buzzer") {
    // Classic game-show wrong buzzer ("Ttaeng!").
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = Math.min(1, t / 0.008) * Math.min(1, (dur - t) / 0.06);
      const p1 = (t * 148) % 1, p2 = (t * 155.5) % 1;
      const saw = ((p1 * 2 - 1) + (p2 * 2 - 1)) * 0.5;
      out[i] = Math.tanh(saw * 2.1) * env * 0.45;
    }
  } else if (cue === "sadTrombone") {
    // Descending comic wah-wah-wah-waaaah.
    const notes = [[0.0, 0.34, 293.66, 293.66], [0.38, 0.34, 277.18, 277.18], [0.76, 0.34, 261.63, 261.63], [1.14, 0.78, 246.94, 218.0]];
    for (const [st, d, f0, f1] of notes) {
      const s0 = Math.round(st * sr), cnt = Math.min(len - s0, Math.round(d * sr));
      let ph = 0;
      for (let i = 0; i < cnt; i++) {
        const u = i / cnt, t = i / sr;
        const vib = u > 0.25 && f1 < f0 ? Math.sin(TAU * 5.8 * t) * 5.5 : 0;
        const freq = f0 + (f1 - f0) * u * u + vib;
        ph += TAU * freq / sr;
        const env = Math.min(1, t / 0.025) * Math.min(1, (d - t) / 0.045);
        const brass = 0.55 * Math.sin(ph) + 0.35 * Math.sin(2 * ph) + 0.2 * Math.sin(3 * ph) + 0.1 * Math.sin(4 * ph);
        out[s0 + i] += Math.tanh(brass * 1.4) * env * 0.46;
      }
    }
  } else if (cue === "dudung") {
    // Dramatic Korean variety shock hit: Du-DUNG!
    drum(out, sr, random, 0.0, "kick", 82, 0.78);
    drum(out, sr, random, 0.19, "kick", 54, 1.15);
    drum(out, sr, random, 0.19, "snare", 155, 0.85);
    const s0 = Math.round(0.19 * sr);
    for (let i = s0; i < len; i++) {
      const t = (i - s0) / sr;
      const env = Math.min(1, t / 0.01) * Math.exp(-t / 0.46);
      const chord = Math.sin(TAU * 110 * t) + 0.7 * Math.sin(TAU * 155.56 * t) + 0.6 * Math.sin(TAU * 220 * t) + 0.45 * Math.sin(TAU * 311.13 * t);
      out[i] += Math.tanh(chord * 0.9) * env * 0.36;
    }
  } else if (cue === "boing") {
    // Upward cartoon pop/boing.
    let ph = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const freq = 230 + 680 * (1 - Math.exp(-t / 0.085)) + 55 * Math.sin(TAU * 18 * t) * Math.exp(-t / 0.22);
      ph += TAU * freq / sr;
      const env = Math.min(1, t / 0.005) * Math.exp(-t / 0.19);
      out[i] = (Math.sin(ph) + 0.28 * Math.sin(2 * ph)) * env * 0.55;
    }
  } else if (cue === "whistle") {
    // Referee trill pea-whistle.
    let ph = 0, lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr, n = random();
      lp += 0.35 * (n - lp);
      const trill = 1 + 0.045 * Math.sin(TAU * 29 * t);
      const freq = 2850 * trill;
      ph += TAU * freq / sr;
      const env = Math.min(1, t / 0.018) * Math.min(1, (dur - t) / 0.05) * (0.78 + 0.22 * Math.sin(TAU * 29 * t));
      out[i] = (Math.sin(ph) * 0.55 + (n - lp) * 0.14) * env;
    }
  }

  let peak = 0.001;
  for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(out[i]));
  const norm = 0.58 / peak;
  for (let i = 0; i < len; i++) out[i] = Math.tanh(out[i] * norm * 1.1) * 0.72;
  return buf;
}

function synthesize(ctx, name) {
  const sr = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.ceil(DURATIONS[name] * sr), sr);
  const data = buffer.getChannelData(0);
  let seed = 0x2f73bc1;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648) - 1;
  if (name === "scratch") scratchStab(data, sr, random);
  else {
    let low = 0, high = 0;
    const lp = 1 - Math.exp(-TAU * 920 / sr);
    const hp = 1 - Math.exp(-TAU * 6100 / sr);
    for (let i = 0; i < data.length; i++) {
      const t = i / sr;
      const n = random();
      low += lp * (n - low);
      high += hp * (n - high);
      const mid = high - low;
      const air = n - high;
      let s;
      if (name === "kick" || name === "drop") {
        const drop = name === "drop";
        const phase = TAU * ((drop ? 42 : 49) * t + (drop ? 4.3 : 2.8) * (1 - Math.exp(-t / (drop ? .062 : .023))));
        const body = Math.sin(phase) + .16 * Math.sin(2 * phase);
        s = body * Math.exp(-t / (drop ? .235 : .075)) + mid * (drop ? .61 : .38) * Math.exp(-t / (drop ? .052 : .006));
      } else if (name === "clap") {
        const age = t < .036 ? t % .012 : t - .036;
        s = mid * (Math.exp(-age / (t < .036 ? .0048 : .032)) + .15 * Math.exp(-t / .077));
      } else if (name === "hat") {
        const metal = Math.sin(TAU * 7187 * t) + Math.sin(TAU * 9473 * t);
        s = (air + .11 * metal) * Math.exp(-t / .019);
      } else if (name === "snare") {
        const body = Math.sin(TAU * (184 * t + .56 * (1 - Math.exp(-t * 87))));
        s = .54 * body * Math.exp(-t / .042) + (mid + .58 * air) * Math.exp(-t / .049);
      } else if (name === "tom") {
        const phase = TAU * (128 * t + 1.8 * (1 - Math.exp(-t * 37)));
        s = (Math.sin(phase) + .21 * Math.sin(1.52 * phase)) * Math.exp(-t / .065) + .23 * mid * Math.exp(-t / .011);
      } else s = n; // A short looping noise bed for a live band-pass sweep.
      data[i] = name === "rise" ? s : s * Math.min(1, t * 1250, (data.length - i) / (sr * .012));
    }
  }
  let peak = .001;
  for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
  const gain = LEVELS[name] / peak;
  for (let i = 0; i < data.length; i++) data[i] *= gain;
  return buffer;
}

export class PerformancePads {
  constructor(engine) {
    this.engine = engine;
    this.samples = new Map();
    this.groups = new Set();
    this.last = new Map();
    this.loading = new Map();
    this.pending = new Map();
    this.soundboardBank = "basic";
    this.customPads = new Array(8).fill(null);
    this._drumroll = null;
    this.drumrollActive = false;
    this._duckCallback = (deckId, opts) => {
      this.engine.duckOppositeDeck?.(deckId, opts?.db ?? -9, opts?.ms ?? 140);
    };
    engine.on?.("deckLoaded", () => this.warmClips());
    engine.on?.("stateChanged", () => this._volume());
  }

  setDuckCallback(fn) {
    this._duckCallback = typeof fn === "function" ? fn : null;
  }

  setSoundboardBank(bank) {
    if (!Object.prototype.hasOwnProperty.call(SOUNDBOARD_BANKS, bank)) return false;
    if (this.soundboardBank === bank) return true;
    this.soundboardBank = bank;
    this.engine.emit("clipChange");
    return true;
  }

  getSoundboardBank() {
    return this.soundboardBank;
  }

  registerCustomPad(slot, url, label = "") {
    if (!Number.isInteger(slot) || slot < 0 || slot > 7) return false;
    const cacheKey = `custom:${slot}`;
    this.samples.delete(cacheKey);
    this.loading.delete(cacheKey);
    if (!url) {
      this.customPads[slot] = null;
    } else {
      this.customPads[slot] = {
        url: String(url),
        label: String(label || `내효과 ${slot + 1}`).slice(0, 20),
      };
    }
    this.engine.emit("clipChange");
    return true;
  }

  getSoundboardPads(bank = this.soundboardBank) {
    const list = SOUNDBOARD_BANKS[bank] || SOUNDBOARD_BANKS.basic;
    return list.map((item, slot) => {
      if (item.kind === "custom") {
        const cfg = this.customPads[slot];
        return {
          slot,
          bank,
          kind: "custom",
          name: cfg ? cfg.label : item.name,
          hint: cfg ? "커스텀" : "드래그 등록",
          bound: Boolean(cfg),
          playing: this.isClipPlaying(slot, bank),
        };
      }
      return {
        slot,
        bank,
        kind: item.kind,
        name: item.name,
        hint: item.hint,
        bound: true,
        playing: this.isClipPlaying(slot, bank),
      };
    });
  }

  _volume() {
    if (!this.bus) return;
    const level = clamp(Number(this.engine.samplerVolume ?? 1.25) || 0, 0, 2.5);
    if (level === this.level) return;
    const busGain = level * 1.15;
    const clipGain = level * 1.25;
    if (this.level === undefined) {
      this.bus.gain.value = busGain;
      this.clipBus.gain.value = clipGain;
    } else {
      const now = this.ctx.currentTime;
      this.bus.gain.setTargetAtTime(busGain, now, .008);
      this.clipBus.gain.setTargetAtTime(clipGain, now, .008);
    }
    this.level = level;
  }

  _prepareBus() {
    const ctx = this.engine.ensureContext();
    if (!this.bus) {
      this.ctx = ctx;
      this.bus = ctx.createGain();
      // 1/3x pre-scaling gives [-3, +3] headroom so 250% sampler boost stays punchy without harsh clipping.
      const softPre = ctx.createGain();
      softPre.gain.value = 1 / 3;
      const soft = ctx.createWaveShaper();
      soft.curve = Float32Array.from({ length: 513 }, (_, i) => {
        const x = (i / 256 - 1) * 3;
        return .88 * Math.tanh(x / .88);
      });
      this.bus.connect(softPre);
      softPre.connect(soft);

      // Keep transients linear up to 0.82 and smoothly round peaks up to 0.98 ceiling.
      this.clipBus = ctx.createGain();
      const guardPre = ctx.createGain();
      guardPre.gain.value = 1 / 3;
      const guard = ctx.createWaveShaper();
      guard.curve = Float32Array.from({ length: 2049 }, (_, i) => {
        const v = (i / 1024 - 1) * 3, a = Math.abs(v);
        return a <= .82 ? v : Math.sign(v) * (.82 + .16 * Math.tanh((a - .82) / .16));
      });
      soft.connect(guardPre);
      this.clipBus.connect(guardPre);
      guardPre.connect(guard);
      guard.connect(this.engine.masterInput);
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    this._volume();
  }

  _prepare(slot) {
    this._prepareBus();
    const ctx = this.ctx;
    const pad = MIX[slot - NAMES.length];
    if (pad) {
      if (!this.samples.has(pad.name)) this.samples.set(pad.name, renderMix(ctx, pad));
      return;
    }
    const names = slot === 4 ? ["snare", "kick", "tom"] : slot === 5 ? ["snare"] : [NAMES[slot]];
    for (const name of names) if (!this.samples.has(name)) this.samples.set(name, synthesize(ctx, name));
  }

  clubDrop() {
    // Share the prewarmed drop with the sampler, without using its master bus.
    if (!this.samples.has("subDrop")) this._prepare(NAMES.length + 7);
    return this.samples.get("subDrop");
  }

  _timing(deckId) {
    const e = this.engine;
    const preferB = deckId === "B" || (deckId !== "A" && e.crossfader > .5);
    const first = preferB ? e.deckB : e.deckA;
    const other = preferB ? e.deckA : e.deckB;
    const d = first?.isPlaying ? first : other?.isPlaying ? other : null;
    const info = d?.getBeatInfo();
    const now = this.ctx.currentTime;
    if (!d?.isPlaying || !info) return { now, at: now, beat: .5 };
    const beat = clamp(info.secPerBeat / d.getPlaybackRate() || .5, .2, 1.5);
    // Play the first hit immediately. The remaining pattern follows deck BPM.
    return { now, at: now, beat };
  }

  _release(group, when) {
    if (group.cut <= when) return;
    group.cut = when;
    const end = when + .008;
    group.gate.gain.cancelScheduledValues(when);
    group.gate.gain.setValueAtTime(when <= group.at ? 0 : 1, when);
    group.gate.gain.linearRampToValueAtTime(0, end);
    for (const source of group.sources) {
      try { source.stop(end); } catch {}
    }
  }

  _voice(group, name, when, volume = 1, rate = 1) {
    const ctx = this.ctx;
    group.hits.push(when);
    const src = ctx.createBufferSource();
    src.buffer = this.samples.get(name);
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    let sweep;
    if (name === "rise") {
      src.loop = true;
      sweep = ctx.createBiquadFilter();
      sweep.type = "bandpass";
      sweep.Q.value = .85;
      sweep.frequency.setValueAtTime(260, when);
      sweep.frequency.exponentialRampToValueAtTime(7900, group.end);
      src.connect(sweep);
      sweep.connect(gain);
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(.95, group.end - .09);
      gain.gain.linearRampToValueAtTime(0, group.end);
    } else src.connect(gain);
    gain.connect(group.gate);
    group.sources.add(src);
    src.onended = () => {
      try { src.disconnect(); } catch {}
      try { sweep?.disconnect(); } catch {}
      try { gain.disconnect(); } catch {}
      group.sources.delete(src);
      if (!group.sources.size) {
        try { group.gate.disconnect(); } catch {}
        this.groups.delete(group);
        if (group.sampleSlot != null) this.engine.emit("clipChange");
      }
    };
    src.start(when);
    if (group.end !== Infinity) src.stop(group.end);
  }

  trigger(slot, deckId) {
    if (!Number.isInteger(slot) || slot < 0 || slot > 7) return false;
    return this._play(slot, deckId);
  }

  scratch(deckId) {
    return this._play(8, deckId);
  }

  burst(bass, deckId) { return this._play(NAMES.length + (bass ? 7 : 6), deckId); }

  _loadUrl(cacheKey, url, ctx) {
    if (this.samples.has(cacheKey)) return this.samples.get(cacheKey);
    if (!this.loading.has(cacheKey)) {
      const ready = fetch(url).then(async response => {
        if (!response.ok) throw Error("Custom pad HTTP " + response.status);
        const buffer = await ctx.decodeAudioData(await response.arrayBuffer());
        this.samples.set(cacheKey, buffer);
        return buffer;
      }).finally(() => this.loading.delete(cacheKey));
      this.loading.set(cacheKey, ready);
    }
    return this.loading.get(cacheKey);
  }

  _ensureSynthCue(cueName, ctxOverride = null) {
    if (!this.samples.has(cueName)) {
      const targetCtx = ctxOverride || (this._prepareBus(), this.ctx);
      this.samples.set(cueName, renderSynthCue(targetCtx, cueName));
    }
    return this.samples.get(cueName);
  }

  // Pure procedural WebAudio warm-up (zero network fetches, zero external MP3 dependencies):
  // Priority 1: pre-bake subDrop, scratchCut, and the 6 high-frequency core event synth cues.
  // Priority 2: pre-bake remaining procedural soundboard cues during idle slices.
  // Priority 3: lazily warm legacy single-hit drums during idle time.
  warmClips(preload = false) {
    if (this.warming) return this.warming;
    const missingCore = CORE_SYNTH_CUES.filter(name => !this.samples.has(name));
    const missingExtra = EXTRA_SYNTH_CUES.filter(name => !this.samples.has(name));
    const missingMix = [MIX[7], MIX[6]].filter(pad => !this.samples.has(pad.name));
    const missingLegacy = LEGACY_DRUMS.filter(name => !this.samples.has(name));
    if (!missingCore.length && !missingExtra.length && !missingMix.length && !missingLegacy.length) return;
    let ctx = this.ctx || this.engine.ctx;
    if (!ctx && preload && globalThis.OfflineAudioContext) {
      try { ctx = new OfflineAudioContext(2, 1, 48000); } catch { return; }
    }
    if (!ctx) return;
    const idle = () => new Promise(done => globalThis.requestIdleCallback
      ? requestIdleCallback(() => done(), { timeout: 120 })
      : setTimeout(done, 12));
    const run = async () => {
      // Priority 1: subDrop, scratchCut, and high-frequency core cues with fast 4ms yields.
      for (const pad of missingMix) {
        if (this.samples.has(pad.name)) continue;
        await yieldFast();
        if (!this.samples.has(pad.name)) this.samples.set(pad.name, renderMix(ctx, pad));
      }
      for (const cueName of missingCore) {
        if (this.samples.has(cueName)) continue;
        await yieldFast();
        if (!this.samples.has(cueName)) this.samples.set(cueName, renderSynthCue(ctx, cueName));
      }
      // Priority 2: remaining procedural soundboard cues during idle slices.
      for (const cueName of missingExtra) {
        if (this.samples.has(cueName)) continue;
        await idle();
        if (!this.samples.has(cueName)) this.samples.set(cueName, renderSynthCue(ctx, cueName));
      }
      // Priority 3: legacy single-hit drums lazily last during idle slices.
      for (const name of missingLegacy) {
        if (this.samples.has(name)) continue;
        await idle();
        if (!this.samples.has(name)) this.samples.set(name, synthesize(ctx, name));
      }
    };
    this.warming = run().catch(() => {}).finally(() => { this.warming = null; });
    return this.warming;
  }

  isClipPlaying(index, bank = this.soundboardBank) {
    const item = (SOUNDBOARD_BANKS[bank] || SOUNDBOARD_BANKS.basic)?.[index];
    for (const g of this.groups) {
      if (g.cut !== Infinity) continue;
      if (item?.kind === "clip") {
        if (g.clipIndex === item.clipIndex) return true;
      } else if (item?.kind === "synthCue") {
        if (g.family === "synth:" + item.cue) return true;
      } else if (item?.kind === "custom") {
        if (g.family === "custom:" + index) return true;
      } else if (g.sampleSlot === index && (!g.bank || g.bank === bank)) {
        return true;
      }
    }
    return false;
  }

  // Hold-to-loop drumroll -> release to burst into celebration fanfare!
  startDrumrollHold(deckId = null) {
    this._prepareBus();
    this._stopDrumrollHold(false);
    const ctx = this.ctx;
    const buf = this._ensureSynthCue("drumrollLoop");
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(0.45, now + 0.04);
    gain.gain.linearRampToValueAtTime(1.05, now + 3.8);
    src.connect(gain);
    gain.connect(this.clipBus);
    src.start(now);
    this._drumroll = { src, gain, deckId, startedAt: now };
    this.drumrollActive = true;
    this.engine.emit("clipChange");
    return true;
  }

  _stopDrumrollHold(emit = true) {
    const roll = this._drumroll;
    if (!roll) return;
    this._drumroll = null;
    this.drumrollActive = false;
    if (this.ctx) {
      const now = this.ctx.currentTime;
      roll.gain.gain.cancelScheduledValues(now);
      roll.gain.gain.setValueAtTime(roll.gain.gain.value, now);
      roll.gain.gain.linearRampToValueAtTime(0, now + 0.04);
      roll.src.onended = () => { try { roll.src.disconnect(); roll.gain.disconnect(); } catch {} };
      try { roll.src.stop(now + 0.045); } catch {}
    }
    if (emit) this.engine.emit("clipChange");
  }

  releaseDrumrollFanfare(deckId = null) {
    if (!this.drumrollActive) return false;
    const targetDeck = deckId || this._drumroll?.deckId || null;
    this._stopDrumrollHold(false);
    this._playSynthCue("fanfare", -1, targetDeck, true);
    this.engine.emit("clipChange");
    return true;
  }

  _playSynthCue(cueName, sampleSlot, deckId, duck = false, bank = this.soundboardBank, toggle = false) {
    this._prepareBus();
    const ctx = this.ctx;
    const buffer = this._ensureSynthCue(cueName);
    const family = "synth:" + cueName;
    let wasPlaying = false;
    for (const g of this.groups) {
      if (g.family === family && g.cut === Infinity) {
        wasPlaying = true;
        this._release(g, ctx.currentTime);
      }
    }
    if (toggle && wasPlaying) {
      this.engine.emit("clipChange");
      return false;
    }
    const at = ctx.currentTime;
    const end = at + buffer.duration;
    const src = ctx.createBufferSource();
    const gate = ctx.createGain();
    src.buffer = buffer;
    gate.gain.setValueAtTime(1, at);
    src.connect(gate);
    gate.connect(this.clipBus);
    const group = { sampleSlot, bank, family, deckId, at, end, gate, hits: [at], cut: Infinity, sources: new Set([src]) };
    src.onended = () => {
      try { src.disconnect(); gate.disconnect(); } catch {}
      group.sources.clear();
      this.groups.delete(group);
      this.engine.emit("clipChange");
    };
    src.start(at);
    this.groups.add(group);
    // Leave the other deck at the level set by the DJ.
    this.engine.emit("clipChange");
    return true;
  }

  _playLiveClip(clipIndex, sampleSlot, deckId, bank = this.soundboardBank) {
    const info = LIVE_CLIPS[clipIndex];
    if (!info || !info.synthCue) return false;
    return this._playSynthCue(info.synthCue, sampleSlot, deckId, Boolean(info.duck), bank, Boolean(info.toggle));
  }

  _startCustomBuffer(slot, family, buffer, deckId) {
    const ctx = this.ctx;
    const at = ctx.currentTime, end = at + buffer.duration;
    const src = ctx.createBufferSource(), gate = ctx.createGain();
    src.buffer = buffer;
    gate.gain.setValueAtTime(1, at);
    src.connect(gate);
    gate.connect(this.clipBus);
    const group = { sampleSlot: slot, bank: "custom", family, deckId, at, end, gate, hits: [at], cut: Infinity, sources: new Set([src]) };
    src.onended = () => {
      try { src.disconnect(); gate.disconnect(); } catch {}
      group.sources.clear();
      this.groups.delete(group);
      this.engine.emit("clipChange");
    };
    src.start(at);
    this.groups.add(group);
    this.engine.emit("clipChange");
    return true;
  }

  _playCustomPad(slot, deckId) {
    const cfg = this.customPads[slot];
    if (!cfg || !cfg.url) return false;
    this._prepareBus();
    const ctx = this.ctx;
    const family = "custom:" + slot;
    for (const g of this.groups) {
      if (g.family === family) this._release(g, ctx.currentTime);
    }
    const cached = this.samples.get(family);
    if (cached) {
      return this._startCustomBuffer(slot, family, cached, deckId);
    }
    const token = { index: slot };
    this.pending.set(family, token);
    return Promise.resolve(this._loadUrl(family, cfg.url, ctx)).then(buffer => {
      if (this.pending.get(family) !== token || !buffer) return false;
      this.pending.delete(family);
      return this._startCustomBuffer(slot, family, buffer, deckId);
    }).catch(() => {
      if (this.pending.get(family) === token) this.pending.delete(family);
      return false;
    });
  }

  // Synchronous zero-microtask fast path when sample is cached; returns Promise only on cache miss.
  triggerBankPad(index, deckId, bank = this.soundboardBank) {
    const list = SOUNDBOARD_BANKS[bank] || SOUNDBOARD_BANKS.basic;
    if (!Number.isInteger(index) || index < 0 || index >= list.length) return false;
    const item = list[index];
    if (!item) return false;
    if (item.kind === "subDrop") return this.burst(true, deckId);
    if (item.kind === "clip") return this._playLiveClip(item.clipIndex, index, deckId, bank);
    if (item.kind === "synthCue") return this._playSynthCue(item.cue, index, deckId, Boolean(item.duck), bank, Boolean(item.toggle));
    if (item.kind === "custom") return this._playCustomPad(index, deckId);
    return false;
  }

  reaction(index, deckId, bankOverride = null) {
    const bank = bankOverride || this.soundboardBank || "basic";
    const list = SOUNDBOARD_BANKS[bank] || SOUNDBOARD_BANKS.basic;
    if (!Number.isInteger(index) || index < 0 || index >= list.length) return false;
    return this.triggerBankPad(index, deckId, bank);
  }

  _play(slot, deckId) {
    this._prepare(slot);
    const { now, at, beat } = this._timing(deckId);
    const prev = this.last.get(slot);
    if (prev && (now - prev.now < .032 || Math.abs(at - prev.at) < .026)) return false;
    this.last.set(slot, { now, at });
    const pad = MIX[slot - NAMES.length];
    for (const group of this.groups) {
      const rhythm = slot === 4 || slot === 5;
      if (slot === group.slot || (rhythm && [4, 5].includes(group.slot)) ||
          (slot === 7 && [0, 4, 5, 6].includes(group.slot))) this._release(group, at);
    }
    const beats = pad?.beats ?? (slot >= 4 && slot <= 6 ? 4 : Infinity);
    const end = at + beat * beats;
    const gate = this.ctx.createGain();
    gate.connect(this.bus);
    const group = { slot, at, end, gate, deckId, hits: [], cut: Infinity, sources: new Set() };
    this.groups.add(group);
    if (end !== Infinity) {
      gate.gain.setValueAtTime(1, end - .017);
      gate.gain.linearRampToValueAtTime(0, end);
    }
    if (pad) {
      const rawRate = this.samples.get(pad.name).duration / (beat * beats);
      const rate = pad.name === "subDrop" ? clamp(rawRate, 0.72, 1.35) : rawRate;
      this._voice(group, pad.name, at, 1, rate);
      // The independent keyboard scratch must not light or cancel SAMPLER 7.
      if (pad.name === "subDrop") {
        group.sampleSlot = 7;
        this._duckCallback?.(deckId, { db: -9, ms: 140, kind: "subDrop" });
        this.engine.emit("clipChange");
      }
    } else if (slot === 4) {
      // Four beats: accented backbeat, ghost notes, descending toms.
      for (const [step, instrument, velocity, pitch] of [
        [0, "kick", .80], [2, "snare", .51], [4, "snare", .96], [5, "snare", .36],
        [7, "snare", .61], [8, "kick", .66], [9, "tom", .79, 1.4], [10, "tom", .59, 1.31],
        [12, "snare", .86], [13, "tom", .84, 1.14], [14, "tom", .83, .97], [15, "tom", .93, .78],
      ]) this._voice(group, instrument, at + step * beat / 4, velocity, pitch);
    } else if (slot === 5) {
      // Eighths -> sixteenths -> thirty-seconds, with rising pitch and accents.
      for (let n = 0; n < 32; n += n < 16 ? 4 : n < 24 ? 2 : 1) {
        const velocity = (.37 + n * .015) * (n % 4 === 0 ? 1 : .76);
        this._voice(group, "snare", at + beat * n / 8, velocity, .88 + n * .016);
      }
    } else {
      this._voice(group, NAMES[slot], at, 1, slot === 8 ? clamp(.5 / beat, .88, 1.16) : 1);
      if (slot === 7) this._duckCallback?.(deckId, { db: -9, ms: 140, kind: "drop" });
    }
    return true;
  }

  // Follow the audio clock, including individual hits in fills and accelerating rolls.
  lastHit(deckId, now) {
    let hit = -10;
    for (const g of this.groups) {
      if (g.deckId !== deckId || g.cut <= now || g.at > now) continue;
      for (let i = g.hits.length - 1; i >= 0; i--) {
        if (g.hits[i] <= now) { hit = Math.max(hit, g.hits[i]); break; }
      }
    }
    return hit;
  }

  stop() {
    this.pending.clear();
    const active = this.groups.size > 0 || this.drumrollActive;
    this._stopDrumrollHold(false);
    if (this.ctx) {
      for (const group of this.groups) this._release(group, this.ctx.currentTime);
    }
    // The bank is idle now. Scheduled sources may deliver onended later.
    this.groups.clear();
    this.last.clear();
    if (active) this.engine.emit("clipChange");
  }
}
