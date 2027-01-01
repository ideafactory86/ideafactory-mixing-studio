// ============================================================================
// 아이디어팩토리 믹싱 스튜디오 - Creative Event Modes Module (event-modes.js)
// Self-contained ES module providing 4 cohesive live event controllers:
//   1. quiz        : Song-Guessing Game Mode + TV Spoiler Shield + Web Audio Chime/Buzzer
//   2. cuesheet    : Ceremony/Event Rundown + Per-Track MC Memo + Auto Hot Cue 1 Standby
//   3. danceBattle : 30s Dance Battle Challenge + 4s Airhorn + Auto Backspin/EchoFreeze Swap
//   4. standbyVj   : Live VJ 2.0 Popout (24-band Spectrum, Spoiler Shield, MC Banner/Countdown,
//                    Dance Battle HUD, Corner QR Badge) + Guest Request Approval Queue
// ============================================================================

const STYLE_ID = "eventModesStyles";

function pad2(n) {
  return String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, "0");
}

function fmtMmSs(sec) {
  const s = Math.max(0, Math.ceil(Number(sec) || 0));
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}

function fmtTimeFloor(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const s = Math.floor(sec);
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}

function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

// ==================== PURE-JS ISO/IEC 18004 QR SVG GENERATOR (V1-V5, EC-L) ====================
// Fallback so Standby TV always renders a genuine scannable QR for /?mode=guest
// even when server /api/info only supplies the remote QR SVG.
const QR_GF_EXP = new Uint8Array(512);
const QR_GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    QR_GF_EXP[i] = x;
    QR_GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
})();

function qrGfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]];
}

function qrRsCompute(data, ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = QR_GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= qrGfMul(poly[j], factor);
    }
    poly = next;
  }
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const coef = data[i] ^ rem[0];
    for (let j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1];
    rem[ecLen - 1] = 0;
    if (coef !== 0) {
      for (let j = 0; j < ecLen; j++) rem[j] ^= qrGfMul(poly[j + 1], coef);
    }
  }
  return rem;
}

const QR_VER_SPECS = [
  null,
  { size: 21, dataBytes: 19, ecBytes: 7, align: [] },
  { size: 25, dataBytes: 34, ecBytes: 10, align: [6, 18] },
  { size: 29, dataBytes: 55, ecBytes: 15, align: [6, 22] },
  { size: 33, dataBytes: 80, ecBytes: 20, align: [6, 26] },
  { size: 37, dataBytes: 108, ecBytes: 26, align: [6, 30] },
];

// Precomputed 15-bit BCH format info for EC Level L (01) and masks 0..7
const QR_FORMAT_L = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];

export function generateQrSvg(text) {
  const raw = new TextEncoder().encode(String(text || ""));
  let ver = 0;
  for (let v = 1; v < QR_VER_SPECS.length; v++) {
    if (raw.length + 2 <= QR_VER_SPECS[v].dataBytes) {
      ver = v;
      break;
    }
  }
  if (!ver) return "";
  const spec = QR_VER_SPECS[ver];
  const n = spec.size;

  // Encode byte mode stream: 0100 + 8-bit length + payload + terminator + pad bytes
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(raw.length, 8);
  for (let i = 0; i < raw.length; i++) pushBits(raw[i], 8);
  const maxBits = spec.dataBytes * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const dataBytes = new Uint8Array(spec.dataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataBytes[i] = b;
  }
  const padSeq = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataBytes; i++, p ^= 1) {
    dataBytes[i] = padSeq[p];
  }
  const ecBytes = qrRsCompute(dataBytes, spec.ecBytes);
  const codewords = new Uint8Array(spec.dataBytes + spec.ecBytes);
  codewords.set(dataBytes, 0);
  codewords.set(ecBytes, spec.dataBytes);

  // Build matrix & function mask
  const mat = Array.from({ length: n }, () => new Uint8Array(n));
  const isFn = Array.from({ length: n }, () => new Uint8Array(n));
  const setFn = (r, c, v) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    mat[r][c] = v ? 1 : 0;
    isFn[r][c] = 1;
  };
  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inCore = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inCore &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(r, c, dark ? 1 : 0);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFn(6, i, i % 2 === 0 ? 1 : 0);
    setFn(i, 6, i % 2 === 0 ? 1 : 0);
  }
  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === n - 7) || (ar === n - 7 && ac === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFn(ar + dr, ac + dc, dark ? 1 : 0);
        }
      }
    }
  }
  // Reserve format areas + dark module
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setFn(8, i, 0);
      setFn(i, 8, 0);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, n - 1 - i, 0);
    setFn(n - 1 - i, 8, 0);
  }
  setFn(n - 8, 8, 1);

  // Place data bits in zigzag columns (toggle upward per 2-col strip so skipping col 6 preserves parity)
  let bitIdx = 0;
  let upward = true;
  const totalBits = codewords.length * 8;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let step = 0; step < n; step++) {
      const row = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (isFn[row][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        mat[row][c] = bit;
      }
    }
    upward = !upward;
  }

  // Pick mask 0..7 minimizing simple run/balance penalty
  const maskFns = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];
  let bestMask = 0;
  let bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    const fn = maskFns[m];
    let darkCount = 0;
    let penalty = 0;
    for (let r = 0; r < n; r++) {
      let run = 1;
      let prev = -1;
      for (let c = 0; c < n; c++) {
        const v = isFn[r][c] ? mat[r][c] : mat[r][c] ^ (fn(r, c) ? 1 : 0);
        if (v) darkCount++;
        if (v === prev) {
          run++;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty += 1;
        } else {
          prev = v;
          run = 1;
        }
      }
    }
    const pctDiff = Math.abs((darkCount * 100) / (n * n) - 50);
    penalty += Math.floor(pctDiff / 5) * 10;
    if (penalty < bestScore) {
      bestScore = penalty;
      bestMask = m;
    }
  }

  // Apply chosen mask
  const applyMask = maskFns[bestMask];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!isFn[r][c] && applyMask(r, c)) mat[r][c] ^= 1;
    }
  }

  // Write format info
  const fmt = QR_FORMAT_L[bestMask];
  const fmtCoords1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const fmtCoords2 = [
    [n - 1, 8], [n - 2, 8], [n - 3, 8], [n - 4, 8], [n - 5, 8], [n - 6, 8], [n - 7, 8],
    [8, n - 8], [8, n - 7], [8, n - 6], [8, n - 5], [8, n - 4], [8, n - 3], [8, n - 2], [8, n - 1],
  ];
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> (14 - i)) & 1;
    const [r1, c1] = fmtCoords1[i];
    const [r2, c2] = fmtCoords2[i];
    mat[r1][c1] = bit;
    mat[r2][c2] = bit;
  }

  // Compact single-path SVG (1 quiet-zone module border)
  const quiet = 2;
  const vb = n + quiet * 2;
  let d = "";
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!mat[r][c]) { c++; continue; }
      const start = c;
      while (c < n && mat[r][c]) c++;
      d += `M${start + quiet},${r + quiet}h${c - start}v1h${-(c - start)}z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" shape-rendering="crispEdges"><rect width="${vb}" height="${vb}" fill="#ffffff"/><path fill="#090b10" d="${d}"/></svg>`;
}

// ==================== SCOPED NOCTURNE STYLES (IDEMPOTENT) ====================
export function injectEventModesStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
/* ===== Event Modes Scoped Nocturne UI ===== */
.em-panel {
  background: #101521;
  border: 1px solid rgba(159, 180, 213, 0.22);
  border-radius: 8px;
  color: #f8fafc;
  font-family: var(--font-sans, "Noto Sans KR", "Segoe UI", sans-serif);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.em-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
}
.em-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 4px;
  font-weight: 800;
  font-size: 11px;
  letter-spacing: 0.04em;
  background: #1e293b;
  color: #cbd5e1;
  border: 1px solid rgba(148, 163, 184, 0.25);
  white-space: nowrap;
}
.em-badge.quiz-on { background: rgba(245, 158, 11, 0.22); color: #fde68a; border-color: rgba(245, 158, 11, 0.55); }
.em-badge.battle-on { background: rgba(255, 46, 85, 0.22); color: #fda4af; border-color: rgba(255, 46, 85, 0.55); }
.em-badge.on-air { background: #ff2e55; color: #ffffff; border-color: transparent; }
.em-badge.up-next { background: rgba(34, 211, 238, 0.2); color: #67e8f9; border-color: rgba(34, 211, 238, 0.5); }
.em-badge.ok { background: rgba(34, 197, 94, 0.2); color: #86efac; border-color: rgba(34, 197, 94, 0.5); }
.em-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border-radius: 5px;
  border: 1px solid rgba(159, 180, 213, 0.24);
  background: #1a2232;
  color: #e2e8f0;
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s, border-color 0.12s, opacity 0.12s;
}
.em-btn:hover { background: #263349; border-color: rgba(159, 180, 213, 0.45); color: #ffffff; }
.em-btn:active { transform: translateY(1px); }
.em-btn.primary { background: #1d4ed8; border-color: #60a5fa; color: #ffffff; }
.em-btn.primary:hover { background: #2563eb; }
.em-btn.accent-a { background: rgba(255, 46, 85, 0.22); border-color: rgba(255, 46, 85, 0.55); color: #fecdd3; }
.em-btn.accent-a:hover, .em-btn.accent-a.active { background: #ff2e55; color: #ffffff; border-color: transparent; }
.em-btn.accent-b { background: rgba(29, 161, 255, 0.2); border-color: rgba(29, 161, 255, 0.5); color: #bae6fd; }
.em-btn.accent-b:hover, .em-btn.accent-b.active { background: #1da1ff; color: #061220; border-color: transparent; }
.em-btn.accent-green { background: rgba(34, 197, 94, 0.2); border-color: rgba(34, 197, 94, 0.55); color: #bbf7d0; }
.em-btn.accent-green:hover, .em-btn.accent-green.active { background: #22c55e; color: #06210f; border-color: transparent; }
.em-btn.accent-amber { background: rgba(245, 158, 11, 0.2); border-color: rgba(245, 158, 11, 0.55); color: #fde68a; }
.em-btn.accent-amber:hover, .em-btn.accent-amber.active { background: #f59e0b; color: #1a1002; border-color: transparent; }
.em-btn.accent-cyan { background: rgba(34, 211, 238, 0.18); border-color: rgba(34, 211, 238, 0.5); color: #a5f3fc; }
.em-btn.accent-cyan:hover, .em-btn.accent-cyan.active { background: #22d3ee; color: #052026; border-color: transparent; }
.em-btn.danger { background: rgba(239, 68, 68, 0.18); border-color: rgba(248, 113, 113, 0.45); color: #fecaca; }
.em-btn.danger:hover { background: #dc2626; color: #ffffff; border-color: transparent; }
.em-btn.mini { height: 22px; padding: 0 6px; font-size: 11px; }
.em-btn.active { background: #22d3ee; color: #052026; border-color: transparent; }
.em-input, .em-select {
  height: 26px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid rgba(159, 180, 213, 0.24);
  background: #0a0e17;
  color: #f8fafc;
  font-size: 12px;
  outline: none;
}
.em-input:focus, .em-select:focus { border-color: #22d3ee; }
.em-sep { width: 1px; height: 18px; background: rgba(148, 163, 184, 0.22); flex-shrink: 0; }
.em-spacer { flex: 1 1 auto; }
.em-quiz-peek {
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 7px;
  border-radius: 4px;
  background: #0a0e17;
  border: 1px solid rgba(148, 163, 184, 0.22);
  color: #94a3b8;
  font-size: 11.5px;
  font-weight: 700;
}
.em-quiz-peek.has-answer { color: #67e8f9; border-color: rgba(34, 211, 238, 0.45); }
.em-quiz-peek.revealed { color: #fde68a; border-color: rgba(245, 158, 11, 0.55); }
.em-quiz-folder-sel {
  max-width: 195px;
  min-width: 120px;
  height: 26px;
  font-size: 11.5px;
  font-weight: 700;
  border-color: rgba(34, 211, 238, 0.42);
}
.em-badge.quiz-warn {
  background: rgba(245, 158, 11, 0.2);
  color: #fde68a;
  border-color: rgba(245, 158, 11, 0.55);
}
.em-battle-clock {
  font-family: var(--font-mono, monospace);
  font-size: 15px;
  font-weight: 900;
  color: #22d3ee;
  padding: 2px 8px;
  border-radius: 5px;
  background: #0a0e17;
  border: 1px solid rgba(34, 211, 238, 0.35);
}
.em-battle-clock.urgent { color: #ff2e55; border-color: rgba(255, 46, 85, 0.65); }

/* Cue Sheet Rundown */
.em-cs-wrap { display: flex; flex-direction: column; gap: 6px; padding: 8px; }
.em-cs-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.em-cs-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 260px;
  overflow-y: auto;
}
.em-cs-empty {
  padding: 14px 10px;
  text-align: center;
  color: #8e9cb2;
  background: #0a0e17;
  border: 1px dashed rgba(148, 163, 184, 0.22);
  border-radius: 6px;
}
.em-cs-row {
  display: grid;
  grid-template-columns: 28px minmax(110px, 1.2fr) minmax(130px, 1.5fr) auto;
  align-items: center;
  gap: 6px;
  padding: 5px 7px;
  border-radius: 6px;
  background: #141b29;
  border: 1px solid rgba(148, 163, 184, 0.14);
}
.em-cs-row.is-on-air {
  background: rgba(255, 46, 85, 0.12);
  border-color: rgba(255, 46, 85, 0.55);
}
.em-cs-row.is-up-next {
  background: rgba(34, 211, 238, 0.08);
  border-color: rgba(34, 211, 238, 0.42);
}
.em-cs-num {
  font-weight: 800;
  color: #94a3b8;
  text-align: center;
  font-size: 11px;
}
.em-cs-title-box { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.em-cs-title {
  font-weight: 700;
  color: #f1f5f9;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.em-cs-sub { display: flex; align-items: center; gap: 5px; font-size: 10.5px; color: #94a3b8; }
.em-cs-memo { width: 100%; height: 24px; font-size: 11.5px; }
.em-cs-actions { display: inline-flex; align-items: center; gap: 3px; flex-wrap: nowrap; }

/* VJ Controls & Guest Queue */
.em-vj-wrap { display: flex; flex-direction: column; gap: 8px; padding: 8px; }
.em-vj-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.em-vj-presets { display: flex; flex-wrap: wrap; gap: 4px; }
.em-gq-wrap { display: flex; flex-direction: column; gap: 6px; padding: 8px; }
.em-gq-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.em-gq-list { display: flex; flex-direction: column; gap: 5px; max-height: 240px; overflow-y: auto; }
.em-gq-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  background: #141b29;
  border: 1px solid rgba(148, 163, 184, 0.16);
}
.em-gq-info { min-width: 0; flex: 1 1 180px; display: flex; flex-direction: column; gap: 2px; }
.em-gq-song { font-weight: 700; color: #f8fafc; word-break: keep-all; }
.em-gq-cheer { color: #67e8f9; font-size: 11.5px; word-break: keep-all; }
.em-gq-meta { color: #94a3b8; font-size: 10.5px; }
.em-gq-btns { display: inline-flex; gap: 4px; flex-shrink: 0; }
@media (max-width: 780px) {
  .em-cs-row { grid-template-columns: 24px 1fr; }
  .em-cs-memo, .em-cs-actions { grid-column: 1 / -1; }
}

/* Party Mini-Apps: Jog Roulette, Team Scoreboard, Time Bomb */
.em-rl-wrap {
  display: grid;
  grid-template-columns: 164px minmax(0, 1fr);
  gap: 12px;
  padding: 10px;
  align-items: center;
}
.em-rl-wheel-box {
  position: relative;
  width: 158px;
  height: 158px;
  margin: 0 auto;
  display: grid;
  place-items: center;
}
.em-rl-canvas { width: 156px; height: 156px; display: block; }
.em-rl-pointer {
  position: absolute;
  top: -2px;
  left: 50%;
  transform: translateX(-50%);
  width: 0;
  height: 0;
  border-left: 8px solid transparent;
  border-right: 8px solid transparent;
  border-top: 14px solid #fde68a;
  filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.8));
}
.em-rl-controls { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.em-rl-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.em-rl-winner {
  padding: 4px 10px;
  border-radius: 6px;
  background: rgba(245, 158, 11, 0.16);
  border: 1px solid rgba(245, 158, 11, 0.55);
  color: #fde68a;
  font-weight: 900;
  font-size: 13px;
}
.em-rl-names {
  width: 100%;
  min-height: 46px;
  padding: 5px 8px;
  border-radius: 5px;
  border: 1px solid rgba(159, 180, 213, 0.24);
  background: #0a0e17;
  color: #f8fafc;
  font-family: inherit;
  font-size: 11.5px;
  resize: vertical;
  outline: none;
}
.em-rl-names:focus { border-color: #22d3ee; }
.em-rl-hist { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.em-rl-chip {
  padding: 1px 6px;
  border-radius: 4px;
  background: #172033;
  border: 1px solid rgba(148, 163, 184, 0.22);
  color: #cbd5e1;
  font-size: 11px;
  font-weight: 700;
}

.em-sb-wrap { display: flex; flex-direction: column; gap: 8px; padding: 8px; }
.em-sb-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.em-sb-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(168px, 1fr));
  gap: 8px;
}
.em-sb-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 8px;
  background: #141b29;
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-top: 3px solid var(--team-color, #22d3ee);
}
.em-sb-card.is-lead {
  box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.65);
  background: #192234;
}
.em-sb-top { display: flex; align-items: center; gap: 5px; }
.em-sb-name { flex: 1 1 auto; min-width: 0; font-weight: 800; }
.em-sb-score {
  font-family: var(--font-mono, monospace);
  font-size: 26px;
  font-weight: 900;
  color: #ffffff;
  text-align: center;
  line-height: 1.1;
}
.em-sb-btns { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; }

.em-bomb-wrap { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; padding: 8px 10px; }
.em-bomb-wrap.exploded {
  background: rgba(127, 29, 29, 0.45);
  border-color: #ff2e55;
}
.em-bomb-clock {
  font-family: var(--font-mono, monospace);
  font-size: 18px;
  font-weight: 900;
  color: #fde68a;
  padding: 2px 10px;
  border-radius: 6px;
  background: #0a0e17;
  border: 1px solid rgba(245, 158, 11, 0.5);
  min-width: 82px;
  text-align: center;
}
.em-bomb-clock.urgent { color: #ff2e55; border-color: #ff2e55; }
.em-bomb-clock.boom { background: #ff2e55; color: #ffffff; border-color: #fde68a; }
@media (max-width: 640px) {
  .em-rl-wrap { grid-template-columns: 1fr; }
}
`;
  document.head.appendChild(style);
}

// ==================== STANDBY LIVE VJ 2.0 POPOUT HTML BUILDER ====================
export function buildStandbyPopoutHtml({ guestUrl = "", qrSvg = "", showBrandCredit = true } = {}) {
  const safeGuestUrl = String(guestUrl || "").trim();
  const finalQrSvg = qrSvg && String(qrSvg).includes("<svg")
    ? String(qrSvg)
    : safeGuestUrl
      ? generateQrSvg(safeGuestUrl)
      : "";
  const initialCredit = showBrandCredit !== false;

  const bootPayload = safeJsonForScript({ guestUrl: safeGuestUrl, hasQr: Boolean(finalQrSvg), showBrandCredit: initialCredit });

  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <title>아이디어팩토리 믹싱 스튜디오 - 대기화면 (LIVE VJ 2.0)</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      width: 100%;
      height: 100%;
      background: #060912;
      overflow: hidden;
      font-family: "Noto Sans KR", "Segoe UI Variable", "Segoe UI", sans-serif;
      color: #f8fafc;
      user-select: none;
      font-variant-numeric: tabular-nums;
    }
    video {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: contain;
      background: #000;
      z-index: 2;
    }
    #popVideoYt {
      z-index: 3;
      opacity: 0;
      transition: opacity 0.25s;
    }
    .audio-bg {
      position: absolute;
      inset: 0;
      z-index: 1;
      background:
        radial-gradient(circle at 20% 24%, rgba(255, 46, 85, 0.24), transparent 46%),
        radial-gradient(circle at 80% 76%, rgba(29, 161, 255, 0.24), transparent 50%),
        radial-gradient(circle at 50% 45%, rgba(34, 211, 238, 0.10), transparent 54%),
        #060912;
      transition: opacity 0.35s;
    }
    #popVizCanvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      display: block;
    }
    .logo-center {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      pointer-events: none;
      text-align: center;
      z-index: 2;
    }
    .logo-main {
      font-size: clamp(24px, 3.8vw, 54px);
      font-weight: 900;
      letter-spacing: 0.16em;
      color: rgba(248, 250, 252, 0.22);
    }
    .logo-sub {
      font-size: clamp(12px, 1.35vw, 20px);
      font-weight: 800;
      letter-spacing: 0.3em;
      color: rgba(245, 158, 11, 0.34);
      margin-top: 8px;
    }

    /* Existing Now Playing Lower Third */
    .overlay {
      position: fixed;
      left: 28px;
      right: 28px;
      bottom: 36px;
      z-index: 10;
      padding: 16px 22px;
      border-radius: 14px;
      background: rgba(10, 14, 23, 0.86);
      border: 1px solid rgba(245, 158, 11, 0.32);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65);
      transition: opacity 0.22s ease, transform 0.22s ease;
    }
    .overlay.quiz-locked {
      opacity: 0 !important;
      pointer-events: none !important;
    }
    .tag {
      display: inline-block;
      font-size: 12px;
      font-weight: 900;
      letter-spacing: 0.1em;
      color: #f59e0b;
      margin-bottom: 4px;
    }
    .title {
      font-size: clamp(22px, 2.6vw, 34px);
      font-weight: 900;
      line-height: 1.2;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sub {
      font-size: clamp(13px, 1.2vw, 17px);
      color: #cbd5e1;
      margin-top: 4px;
      font-weight: 600;
    }
    .next {
      font-size: 14px;
      color: #86efac;
      margin-top: 6px;
      font-weight: 700;
    }

    /* Dance Battle HUD Overlay */
    #popBattleOverlay {
      position: fixed;
      top: 26px;
      left: 50%;
      transform: translate3d(-50%, 0, 0);
      z-index: 15;
      min-width: min(560px, 86vw);
      padding: 18px 28px;
      border-radius: 16px;
      background: rgba(10, 14, 23, 0.92);
      border: 2px solid #ff2e55;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.72);
      text-align: center;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s ease, border-color 0.2s ease;
    }
    #popBattleOverlay.visible { opacity: 1; }
    #popBattleOverlay.urgent { border-color: #f59e0b; background: rgba(38, 10, 18, 0.94); }
    .battle-kicker {
      font-size: 13px;
      font-weight: 900;
      letter-spacing: 0.2em;
      color: #22d3ee;
    }
    .battle-main {
      display: flex;
      align-items: baseline;
      justify-content: center;
      gap: 20px;
      margin-top: 6px;
    }
    .battle-round {
      font-size: clamp(24px, 3vw, 40px);
      font-weight: 900;
      color: #f8fafc;
    }
    .battle-timer {
      font-size: clamp(34px, 4.6vw, 64px);
      font-weight: 900;
      color: #ff2e55;
      letter-spacing: 0.03em;
    }
    #popBattleOverlay.urgent .battle-timer { color: #fde68a; }
    .battle-bar-track {
      margin-top: 12px;
      height: 8px;
      width: 100%;
      border-radius: 99px;
      background: rgba(148, 163, 184, 0.2);
      overflow: hidden;
    }
    .battle-bar-fill {
      height: 100%;
      width: 100%;
      transform-origin: left center;
      background: linear-gradient(90deg, #ff2e55, #f59e0b, #22d3ee);
      transition: transform 0.2s linear;
    }
    .battle-sub {
      margin-top: 8px;
      font-size: 15px;
      color: #cbd5e1;
      font-weight: 700;
    }

    /* MC Banner & Countdown & Cheer Ticker Overlay */
    #popBannerOverlay {
      position: fixed;
      inset: 0;
      z-index: 18;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 36px;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.25s ease;
    }
    #popBannerOverlay.visible { opacity: 1; }
    .banner-card {
      max-width: 88vw;
      padding: 26px 40px;
      border-radius: 18px;
      background: rgba(10, 14, 23, 0.90);
      border: 2px solid rgba(34, 211, 238, 0.55);
      box-shadow: 0 20px 56px rgba(0, 0, 0, 0.78);
      text-align: center;
    }
    .banner-card.hidden-card { display: none; }
    .banner-kicker {
      font-size: 13px;
      font-weight: 900;
      letter-spacing: 0.2em;
      color: #f59e0b;
      margin-bottom: 8px;
    }
    .banner-text {
      font-size: clamp(30px, 4.8vw, 68px);
      font-weight: 900;
      line-height: 1.2;
      color: #ffffff;
      word-break: keep-all;
    }
    .banner-sub {
      margin-top: 10px;
      font-size: clamp(16px, 2vw, 26px);
      font-weight: 700;
      color: #cbd5e1;
    }
    .banner-countdown {
      margin-top: 16px;
      display: inline-block;
      padding: 8px 26px;
      border-radius: 12px;
      background: rgba(245, 158, 11, 0.16);
      border: 1px solid rgba(245, 158, 11, 0.6);
      font-size: clamp(36px, 5.4vw, 76px);
      font-weight: 900;
      color: #fde68a;
      letter-spacing: 0.06em;
    }
    .banner-countdown.hidden-el { display: none; }
    .cheer-ticker {
      position: fixed;
      left: 28px;
      right: 28px;
      top: 22px;
      z-index: 19;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 12px 22px;
      border-radius: 999px;
      background: rgba(10, 14, 23, 0.92);
      border: 1px solid rgba(34, 211, 238, 0.65);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.65);
      opacity: 0;
      transform: translate3d(0, -14px, 0);
      transition: opacity 0.25s ease, transform 0.25s ease;
      pointer-events: none;
    }
    .cheer-ticker.visible {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
    .cheer-tag {
      padding: 3px 10px;
      border-radius: 999px;
      background: #22d3ee;
      color: #05161c;
      font-size: 13px;
      font-weight: 900;
      flex-shrink: 0;
    }
    .cheer-body {
      font-size: clamp(18px, 2.2vw, 28px);
      font-weight: 800;
      color: #f8fafc;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Quiz Mode Spoiler Shield Overlay (Opaque full-screen cover so zero leaks!) */
    #popQuizOverlay {
      position: fixed;
      inset: 0;
      z-index: 22;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 32px;
      background:
        radial-gradient(circle at 25% 25%, rgba(255, 46, 85, 0.28), transparent 45%),
        radial-gradient(circle at 75% 75%, rgba(29, 161, 255, 0.28), transparent 45%),
        #060912;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.22s ease;
      text-align: center;
    }
    #popQuizOverlay.visible { opacity: 1; pointer-events: auto; }
    .quiz-pill {
      padding: 6px 18px;
      border-radius: 999px;
      background: rgba(245, 158, 11, 0.2);
      border: 1px solid rgba(245, 158, 11, 0.6);
      color: #fde68a;
      font-size: 15px;
      font-weight: 900;
      letter-spacing: 0.16em;
    }
    .quiz-round-num {
      margin-top: 14px;
      font-size: clamp(54px, 9vw, 118px);
      font-weight: 900;
      line-height: 1;
      color: #22d3ee;
      letter-spacing: 0.04em;
    }
    .quiz-headline {
      margin-top: 14px;
      font-size: clamp(32px, 5vw, 66px);
      font-weight: 900;
      color: #ffffff;
      word-break: keep-all;
      max-width: 86vw;
    }
    .quiz-artist {
      margin-top: 10px;
      font-size: clamp(18px, 2.4vw, 32px);
      font-weight: 700;
      color: #94a3b8;
    }
    #popQuizOverlay.revealed .quiz-round-num { color: #f59e0b; }
    #popQuizOverlay.revealed .quiz-headline { color: #fde68a; }
    #popQuizOverlay.revealed .quiz-artist { color: #e2e8f0; }
    .quiz-bars {
      margin-top: 28px;
      height: 74px;
      display: flex;
      align-items: flex-end;
      justify-content: center;
      gap: 8px;
    }
    .quiz-bar {
      width: 12px;
      height: 68px;
      border-radius: 6px;
      background: linear-gradient(180deg, #22d3ee 0%, #1da1ff 50%, #ff2e55 100%);
      transform-origin: bottom center;
      transform: scaleY(0.16);
      transition: transform 0.08s linear;
    }
    .quiz-hint-tag {
      margin-top: 20px;
      font-size: clamp(16px, 1.8vw, 24px);
      font-weight: 800;
      color: #cbd5e1;
      min-height: 30px;
    }
    .quiz-feedback {
      position: fixed;
      top: 32px;
      left: 50%;
      transform: translate3d(-50%, -10px, 0);
      padding: 12px 34px;
      border-radius: 14px;
      font-size: clamp(24px, 3.4vw, 46px);
      font-weight: 900;
      letter-spacing: 0.08em;
      opacity: 0;
      transition: opacity 0.16s ease, transform 0.16s ease;
      pointer-events: none;
    }
    .quiz-feedback.ding {
      opacity: 1;
      transform: translate3d(-50%, 0, 0);
      background: rgba(34, 197, 94, 0.92);
      color: #05200f;
      box-shadow: 0 0 36px rgba(34, 197, 94, 0.55);
    }
    .quiz-feedback.buzz {
      opacity: 1;
      transform: translate3d(-50%, 0, 0);
      background: rgba(255, 46, 85, 0.94);
      color: #ffffff;
      box-shadow: 0 0 36px rgba(255, 46, 85, 0.55);
    }

    /* Party Mode Stage Overlays (Roulette, Scoreboard, Time Bomb) */
    .party-stage-overlay {
      position: fixed;
      inset: 0;
      z-index: 23;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 28px;
      background:
        radial-gradient(circle at 22% 20%, rgba(255, 46, 85, 0.25), transparent 45%),
        radial-gradient(circle at 78% 80%, rgba(29, 161, 255, 0.25), transparent 45%),
        rgba(6, 9, 18, 0.96);
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.22s ease;
      text-align: center;
    }
    .party-stage-overlay.visible { opacity: 1; }
    .party-kicker {
      padding: 5px 16px;
      border-radius: 999px;
      background: rgba(34, 211, 238, 0.16);
      border: 1px solid rgba(34, 211, 238, 0.55);
      color: #67e8f9;
      font-size: 14px;
      font-weight: 900;
      letter-spacing: 0.16em;
    }
    .pop-rl-stage {
      position: relative;
      margin-top: 16px;
      width: min(460px, 66vh, 84vw);
      height: min(460px, 66vh, 84vw);
      display: grid;
      place-items: center;
    }
    #popRouletteCanvas { width: 100%; height: 100%; display: block; }
    .pop-rl-needle {
      position: absolute;
      top: -8px;
      left: 50%;
      transform: translateX(-50%);
      width: 0;
      height: 0;
      border-left: 16px solid transparent;
      border-right: 16px solid transparent;
      border-top: 28px solid #fde68a;
      filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.85));
    }
    .pop-rl-banner {
      margin-top: 16px;
      padding: 10px 30px;
      border-radius: 14px;
      background: rgba(10, 14, 23, 0.92);
      border: 2px solid rgba(245, 158, 11, 0.7);
      font-size: clamp(24px, 4vw, 54px);
      font-weight: 900;
      color: #fde68a;
      min-height: 54px;
    }
    .pop-rl-banner.won {
      background: linear-gradient(90deg, rgba(255, 46, 85, 0.92), rgba(245, 158, 11, 0.92));
      color: #ffffff;
      border-color: #fef08a;
      box-shadow: 0 0 40px rgba(245, 158, 11, 0.55);
    }
    .pop-score-grid {
      margin-top: 24px;
      width: min(980px, 90vw);
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 20px;
    }
    .pop-score-card {
      padding: 24px 20px;
      border-radius: 18px;
      background: rgba(14, 20, 34, 0.94);
      border: 2px solid rgba(148, 163, 184, 0.25);
      border-top: 6px solid var(--team-color, #22d3ee);
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.65);
    }
    .pop-score-card.lead {
      border-color: #fde68a;
      box-shadow: 0 0 36px rgba(245, 158, 11, 0.35);
    }
    .pop-score-lead-tag {
      display: inline-block;
      padding: 3px 10px;
      border-radius: 999px;
      background: #f59e0b;
      color: #140c02;
      font-size: 12px;
      font-weight: 900;
      letter-spacing: 0.1em;
      margin-bottom: 8px;
    }
    .pop-score-name { font-size: clamp(22px, 3vw, 38px); font-weight: 900; color: #f8fafc; }
    .pop-score-num {
      margin-top: 10px;
      font-size: clamp(54px, 8vw, 108px);
      font-weight: 900;
      line-height: 1;
      color: #ffffff;
    }
    #popBombOverlay.urgent {
      background:
        radial-gradient(circle at 50% 50%, rgba(255, 46, 85, 0.38), rgba(18, 6, 12, 0.96) 65%);
    }
    #popBombOverlay.exploded {
      background: radial-gradient(circle at 50% 50%, #ff2e55 0%, #7f1d1d 55%, #1a0408 100%);
    }
    .pop-bomb-ring {
      margin-top: 20px;
      width: min(340px, 52vh);
      height: min(340px, 52vh);
      border-radius: 50%;
      border: 8px solid rgba(245, 158, 11, 0.75);
      background: rgba(10, 14, 23, 0.88);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      box-shadow: 0 0 46px rgba(245, 158, 11, 0.35);
    }
    #popBombOverlay.urgent .pop-bomb-ring {
      border-color: #ff2e55;
      box-shadow: 0 0 64px rgba(255, 46, 85, 0.75);
    }
    #popBombOverlay.exploded .pop-bomb-ring {
      border-color: #fde68a;
      background: rgba(127, 29, 29, 0.92);
    }
    .pop-bomb-time {
      font-size: clamp(56px, 9.5vw, 120px);
      font-weight: 900;
      line-height: 1;
      color: #fde68a;
    }
    #popBombOverlay.exploded .pop-bomb-time { color: #ffffff; font-size: clamp(46px, 7.5vw, 96px); }
    .pop-bomb-sub {
      margin-top: 16px;
      font-size: clamp(20px, 2.8vw, 36px);
      font-weight: 900;
      color: #f8fafc;
    }

    /* Live Beat Machine Corner Pill (hidden when stopped -> 0 overhead) */
    #popBeatPill {
      position: fixed;
      top: 38px;
      left: 22px;
      z-index: 16;
      display: inline-flex;
      align-items: center;
      gap: 9px;
      padding: 8px 16px;
      border-radius: 999px;
      background: rgba(10, 14, 23, 0.92);
      border: 1.5px solid rgba(236, 72, 153, 0.72);
      box-shadow: 0 10px 26px rgba(0, 0, 0, 0.65);
      color: #f8fafc;
      font-size: clamp(13px, 1.35vw, 18px);
      font-weight: 900;
      letter-spacing: 0.04em;
      pointer-events: none;
      opacity: 0;
      transform: translate3d(-10px, 0, 0);
      transition: opacity 0.16s ease, transform 0.16s ease, border-color 0.14s ease;
    }
    #popBeatPill[hidden] { display: none !important; }
    #popBeatPill.visible {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
    #popBeatPill.is-break {
      border-color: #f59e0b;
      background: rgba(34, 18, 6, 0.94);
      color: #fde68a;
    }
    #popBeatPill.is-buildup {
      border-color: #22d3ee;
      background: rgba(6, 26, 36, 0.94);
      color: #a5f3fc;
    }
    .pop-beat-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: #ec4899;
      flex-shrink: 0;
      transform: scale(1);
      transition: transform 0.07s ease-out;
    }
    #popBeatPill.is-break .pop-beat-dot { background: #f59e0b; }
    #popBeatPill.is-buildup .pop-beat-dot { background: #22d3ee; }

    /* Lightweight 2D Canvas Celebration Burst (hidden when idle -> 0% overhead) */
    #popFxCanvas {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      z-index: 24;
      pointer-events: none;
    }
    #popFxCanvas[hidden] { display: none !important; }

    /* Optional Corner QR Badge */
    #popQrCorner {
      position: fixed;
      top: 20px;
      right: 22px;
      z-index: 25;
      width: 176px;
      padding: 10px;
      border-radius: 14px;
      background: rgba(10, 14, 23, 0.92);
      border: 1px solid rgba(34, 211, 238, 0.55);
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.7);
      text-align: center;
      opacity: 0;
      pointer-events: none;
      transform: translate3d(12px, 0, 0);
      transition: opacity 0.2s ease, transform 0.2s ease;
    }
    #popQrCorner.visible {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
    .qr-svg-box {
      width: 144px;
      height: 144px;
      margin: 0 auto;
      background: #ffffff;
      border-radius: 8px;
      padding: 4px;
      display: grid;
      place-items: center;
    }
    .qr-svg-box svg { width: 100%; height: 100%; display: block; }
    .qr-label {
      margin-top: 7px;
      font-size: 13px;
      font-weight: 900;
      color: #67e8f9;
    }
    .qr-url {
      margin-top: 2px;
      font-size: 10px;
      color: #94a3b8;
      word-break: break-all;
      line-height: 1.25;
    }
    /* Subtle Bottom-Right Brand Credit Pill */
    #popBrandCredit {
      position: fixed;
      right: 28px;
      bottom: 8px;
      z-index: 26;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 12px;
      border-radius: 999px;
      background: rgba(8, 12, 22, 0.78);
      border: 1px solid rgba(245, 158, 11, 0.34);
      color: rgba(226, 232, 240, 0.82);
      font-size: 11.5px;
      font-weight: 700;
      letter-spacing: 0.02em;
      pointer-events: none;
      opacity: 0;
      transform: translate3d(0, 6px, 0);
      transition: opacity 0.2s ease, transform 0.2s ease;
      white-space: nowrap;
    }
    #popBrandCredit[hidden] { display: none !important; }
    #popBrandCredit.visible {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
    .pop-credit-gold {
      color: #fbbf24;
      font-weight: 900;
    }
    .pop-credit-sep {
      color: rgba(245, 158, 11, 0.55);
    }
    .hint {
      position: fixed;
      top: 12px;
      left: 16px;
      color: rgba(255, 255, 255, 0.38);
      font-size: 12px;
      font-weight: 700;
      z-index: 12;
      pointer-events: none;
    }
  </style>
</head>
<body>
  <div class="audio-bg" id="popAudioBg">
    <canvas id="popVizCanvas"></canvas>
    <div class="logo-center" id="popLogoCenter">
      <div class="logo-main">IDEA FACTORY</div>
      <div class="logo-sub">MIXING STUDIO PRO</div>
    </div>
  </div>

  <video id="popVideoA" muted playsinline></video>
  <video id="popVideoB" muted playsinline></video>
  <video id="popVideoYt" muted playsinline></video>

  <div class="overlay" id="popOverlay">
    <div class="tag">IDEA FACTORY | NOW PLAYING</div>
    <div class="title" id="popNowTitle">아이디어팩토리 믹싱 스튜디오 - 대기 중</div>
    <div class="sub" id="popNowSub">유튜브 영상이나 음악을 재생하면 실시간 표시됩니다</div>
    <div class="next" id="popNextLine"></div>
  </div>

  <div id="popBattleOverlay" aria-live="polite">
    <div class="battle-kicker">DANCE BATTLE CHALLENGE</div>
    <div class="battle-main">
      <span class="battle-round" id="popBattleRound">ROUND 1</span>
      <span class="battle-timer" id="popBattleTimer">00:25</span>
    </div>
    <div class="battle-bar-track"><div class="battle-bar-fill" id="popBattleFill"></div></div>
    <div class="battle-sub" id="popBattleSub">무대 중앙으로 나와 주세요!</div>
  </div>

  <div class="cheer-ticker" id="popCheerTicker">
    <span class="cheer-tag" id="popCheerTag">관객 응원</span>
    <span class="cheer-body" id="popCheerBody"></span>
  </div>

  <div id="popBannerOverlay" aria-live="polite">
    <div class="banner-card hidden-card" id="popBannerCard">
      <div class="banner-kicker">EVENT NOTICE</div>
      <div class="banner-text" id="popBannerText"></div>
      <div class="banner-sub" id="popBannerSub"></div>
      <div class="banner-countdown hidden-el" id="popBannerCountdown">00:00</div>
    </div>
  </div>

  <div id="popQuizOverlay" aria-live="polite">
    <div class="quiz-feedback" id="popQuizFeedback"></div>
    <div class="quiz-pill" id="popQuizPill">SONG QUIZ MODE</div>
    <div class="quiz-round-num" id="popQuizRound">Q.01</div>
    <div class="quiz-headline" id="popQuizHeadline">이 노래는?</div>
    <div class="quiz-artist" id="popQuizArtist">음악을 잘 듣고 제목을 맞춰 주세요!</div>
    <div class="quiz-bars" id="popQuizBars"></div>
    <div class="quiz-hint-tag" id="popQuizHint">대기 중</div>
  </div>

  <div id="popRouletteOverlay" class="party-stage-overlay" aria-live="polite">
    <div class="party-kicker">CONSOLE JOG ROULETTE</div>
    <div class="pop-rl-stage">
      <canvas id="popRouletteCanvas" width="520" height="520"></canvas>
      <div class="pop-rl-needle"></div>
    </div>
    <div class="pop-rl-banner" id="popRouletteBanner">콘솔 조그휠을 돌려 추첨하세요!</div>
  </div>

  <div id="popScoreOverlay" class="party-stage-overlay" aria-live="polite">
    <div class="party-kicker">TEAM SCOREBOARD</div>
    <div class="pop-score-grid" id="popScoreGrid"></div>
  </div>

  <div id="popBombOverlay" class="party-stage-overlay" aria-live="polite">
    <div class="party-kicker" id="popBombKicker">TIME BOMB CHALLENGE</div>
    <div class="pop-bomb-ring">
      <div class="pop-bomb-time" id="popBombTime">00:30</div>
    </div>
    <div class="pop-bomb-sub" id="popBombSub">폭탄이 터지기 전에 넘기세요!</div>
  </div>

  <div id="popBeatPill" hidden aria-live="polite">
    <span class="pop-beat-dot" id="popBeatDot"></span>
    <span id="popBeatText">LIVE BEAT</span>
  </div>

  <canvas id="popFxCanvas" hidden></canvas>

  <div id="popQrCorner">
    <div class="qr-svg-box" id="popQrSvgBox">${finalQrSvg}</div>
    <div class="qr-label">신청곡 / 응원 보내기</div>
    <div class="qr-url" id="popQrUrl">${escHtml(safeGuestUrl)}</div>
  </div>

  <div id="popBrandCredit" class="${initialCredit ? "visible" : ""}"${initialCredit ? "" : " hidden"} aria-label="Powered by 아이디어팩토리 · idea-factory.co.kr">Powered by <span class="pop-credit-gold">아이디어팩토리</span> <span class="pop-credit-sep">·</span> idea-factory.co.kr</div>

  <div class="hint">더블클릭: 전체화면 | 하단 클릭: 자막 숨김/표시</div>

  <script>
    (() => {
      const BOOT = ${bootPayload};
      const canvas = document.getElementById("popVizCanvas");
      const ctx2d = canvas ? canvas.getContext("2d") : null;
      const audioBg = document.getElementById("popAudioBg");
      const overlay = document.getElementById("popOverlay");
      const quizOverlay = document.getElementById("popQuizOverlay");
      const quizRound = document.getElementById("popQuizRound");
      const quizHeadline = document.getElementById("popQuizHeadline");
      const quizArtist = document.getElementById("popQuizArtist");
      const quizHint = document.getElementById("popQuizHint");
      const quizPill = document.getElementById("popQuizPill");
      const quizFeedback = document.getElementById("popQuizFeedback");
      const quizBarsHost = document.getElementById("popQuizBars");
      const battleOverlay = document.getElementById("popBattleOverlay");
      const battleRound = document.getElementById("popBattleRound");
      const battleTimer = document.getElementById("popBattleTimer");
      const battleFill = document.getElementById("popBattleFill");
      const battleSub = document.getElementById("popBattleSub");
      const bannerOverlay = document.getElementById("popBannerOverlay");
      const bannerCard = document.getElementById("popBannerCard");
      const bannerText = document.getElementById("popBannerText");
      const bannerSub = document.getElementById("popBannerSub");
      const bannerCountdown = document.getElementById("popBannerCountdown");
      const cheerTicker = document.getElementById("popCheerTicker");
      const cheerTag = document.getElementById("popCheerTag");
      const cheerBody = document.getElementById("popCheerBody");
      const qrCorner = document.getElementById("popQrCorner");
      const qrSvgBox = document.getElementById("popQrSvgBox");
      const qrUrlEl = document.getElementById("popQrUrl");
      const brandCreditEl = document.getElementById("popBrandCredit");
      const rlOverlay = document.getElementById("popRouletteOverlay");
      const rlCanvas = document.getElementById("popRouletteCanvas");
      const rlCtx = rlCanvas ? rlCanvas.getContext("2d") : null;
      const rlBanner = document.getElementById("popRouletteBanner");
      const scoreOverlay = document.getElementById("popScoreOverlay");
      const scoreGrid = document.getElementById("popScoreGrid");
      const bombOverlay = document.getElementById("popBombOverlay");
      const bombKicker = document.getElementById("popBombKicker");
      const bombTime = document.getElementById("popBombTime");
      const bombSub = document.getElementById("popBombSub");
      const fxCanvas = document.getElementById("popFxCanvas");
      const fxCtx = fxCanvas ? fxCanvas.getContext("2d") : null;
      const beatPill = document.getElementById("popBeatPill");
      const beatDot = document.getElementById("popBeatDot");
      const beatText = document.getElementById("popBeatText");
      const RL_COLORS = ["#ff2e55", "#1da1ff", "#22d3ee", "#f59e0b", "#22c55e", "#a855f7", "#ec4899", "#3b82f6"];

      // Lightweight 2D Canvas Celebration Burst (0 particles / 0 rAF when idle!)
      let fxRafId = null;
      let fxEndTs = 0;
      let fxStartTs = 0;
      let fxParticles = null;
      let fxRingColor = "#fde68a";
      let fxLabel = "";
      let fxLastDraw = 0;

      function runCelebrationFrame(nowTs) {
        fxRafId = null;
        if (!fxCanvas || !fxCtx || document.hidden || nowTs >= fxEndTs || !fxParticles) {
          if (fxCtx && fxCanvas) fxCtx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
          if (fxCanvas) fxCanvas.hidden = true;
          fxParticles = null;
          return;
        }
        if (nowTs - fxLastDraw < 34) {
          fxRafId = requestAnimationFrame(runCelebrationFrame);
          return;
        }
        const dt = Math.min(0.06, Math.max(0.01, (nowTs - (fxLastDraw || fxStartTs)) / 1000));
        fxLastDraw = nowTs;
        const t = Math.max(0, Math.min(1, (nowTs - fxStartTs) / 900));
        const w = fxCanvas.width;
        const h = fxCanvas.height;
        const cx = w * 0.5;
        const cy = h * 0.45;
        fxCtx.clearRect(0, 0, w, h);

        // Expanding shockwave ring
        if (t < 0.72) {
          const rt = t / 0.72;
          const rad = (0.06 + rt * 0.46) * Math.min(w, h);
          fxCtx.save();
          fxCtx.globalAlpha = (1 - rt) * 0.85;
          fxCtx.beginPath();
          fxCtx.arc(cx, cy, rad, 0, Math.PI * 2);
          fxCtx.strokeStyle = fxRingColor;
          fxCtx.lineWidth = Math.max(3, (1 - rt) * 10);
          fxCtx.stroke();
          fxCtx.restore();
        }

        // 24 lightweight confetti/spark rectangles
        const fadeAlpha = t > 0.65 ? Math.max(0, (1 - t) / 0.35) : 1;
        fxCtx.save();
        fxCtx.globalAlpha = fadeAlpha;
        for (let i = 0; i < fxParticles.length; i++) {
          const p = fxParticles[i];
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.vy += p.g * dt;
          p.vx *= 0.97;
          p.rot += p.vr * dt;
          fxCtx.save();
          fxCtx.translate(p.x, p.y);
          fxCtx.rotate(p.rot);
          fxCtx.fillStyle = p.color;
          fxCtx.fillRect(-p.w * 0.5, -p.h * 0.5, p.w, p.h);
          fxCtx.restore();
        }
        fxCtx.restore();

        // Optional bold center callout
        if (fxLabel) {
          const txtAlpha = t < 0.14 ? t / 0.14 : t > 0.72 ? Math.max(0, (1 - t) / 0.28) : 1;
          fxCtx.save();
          fxCtx.globalAlpha = txtAlpha;
          fxCtx.font = "900 " + Math.round(Math.min(w, h) * 0.085) + "px 'Noto Sans KR', sans-serif";
          fxCtx.textAlign = "center";
          fxCtx.textBaseline = "middle";
          fxCtx.lineWidth = 6;
          fxCtx.strokeStyle = "rgba(6, 9, 18, 0.92)";
          fxCtx.strokeText(fxLabel, cx, cy);
          fxCtx.fillStyle = "#fde68a";
          fxCtx.fillText(fxLabel, cx, cy);
          fxCtx.restore();
        }

        fxRafId = requestAnimationFrame(runCelebrationFrame);
      }

      function triggerPopCelebration(kind, label) {
        if (!fxCanvas || !fxCtx || document.hidden) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const w = Math.max(320, Math.floor(window.innerWidth * dpr));
        const h = Math.max(200, Math.floor(window.innerHeight * dpr));
        if (fxCanvas.width !== w || fxCanvas.height !== h) {
          fxCanvas.width = w;
          fxCanvas.height = h;
        }
        const palettes = {
          celebrate: ["#ff2e55", "#f59e0b", "#22d3ee", "#22c55e", "#fde68a"],
          winner: ["#fde68a", "#f59e0b", "#ff2e55", "#22d3ee", "#22c55e"],
          drop: ["#ff2e55", "#fde68a", "#22d3ee", "#f97316"],
          transition: ["#22d3ee", "#1da1ff", "#a855f7", "#fde68a"],
          explosion: ["#ff2e55", "#f97316", "#fde68a", "#ef4444"],
        };
        const pal = palettes[kind] || palettes.celebrate;
        fxRingColor = kind === "explosion" || kind === "drop" ? "#ff2e55" : kind === "transition" ? "#22d3ee" : "#fde68a";
        fxLabel = label ? String(label).slice(0, 32) : "";
        const cx = w * 0.5;
        const cy = h * 0.45;
        const speedBase = Math.min(w, h) * 0.62;
        const list = [];
        for (let i = 0; i < 24; i++) {
          const ang = (i / 24) * Math.PI * 2 + (Math.random() - 0.5) * 0.22;
          const spd = speedBase * (0.45 + Math.random() * 0.75);
          list.push({
            x: cx,
            y: cy,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - speedBase * 0.22,
            g: speedBase * 1.15,
            rot: Math.random() * Math.PI * 2,
            vr: (Math.random() - 0.5) * 10,
            w: 10 + (i % 3) * 4,
            h: 5 + (i % 2) * 3,
            color: pal[i % pal.length],
          });
        }
        fxParticles = list;
        fxStartTs = performance.now();
        fxEndTs = fxStartTs + 900;
        fxLastDraw = 0;
        fxCanvas.hidden = false;
        if (fxRafId) cancelAnimationFrame(fxRafId);
        fxRafId = requestAnimationFrame(runCelebrationFrame);
      }

      function drawPopRoulette(entries, angle, winnerIndex) {
        if (!rlCtx || !rlCanvas) return;
        const w = rlCanvas.width;
        const h = rlCanvas.height;
        const cx = w * 0.5;
        const cy = h * 0.5;
        const r = Math.min(cx, cy) - 10;
        rlCtx.clearRect(0, 0, w, h);
        const list = Array.isArray(entries) && entries.length ? entries : ["1", "2", "3", "4"];
        const n = list.length;
        const step = (Math.PI * 2) / n;
        for (let i = 0; i < n; i++) {
          const a0 = angle + i * step;
          const a1 = a0 + step;
          rlCtx.beginPath();
          rlCtx.moveTo(cx, cy);
          rlCtx.arc(cx, cy, r, a0, a1);
          rlCtx.closePath();
          rlCtx.fillStyle = i === winnerIndex ? "#fde68a" : RL_COLORS[i % RL_COLORS.length];
          rlCtx.fill();
          rlCtx.strokeStyle = "#060912";
          rlCtx.lineWidth = n > 40 ? 1 : 2;
          rlCtx.stroke();
        }
        // Readable labels (decimate label density smoothly if > 36 slices)
        const labelEvery = n > 60 ? 4 : n > 36 ? 2 : 1;
        rlCtx.save();
        rlCtx.font = "900 " + (n > 28 ? "13px" : n > 14 ? "16px" : "22px") + " 'Noto Sans KR', sans-serif";
        rlCtx.textAlign = "right";
        rlCtx.textBaseline = "middle";
        for (let i = 0; i < n; i++) {
          if (i % labelEvery !== 0 && i !== winnerIndex) continue;
          const mid = angle + (i + 0.5) * step;
          rlCtx.save();
          rlCtx.translate(cx, cy);
          rlCtx.rotate(mid);
          rlCtx.fillStyle = i === winnerIndex ? "#0a0e17" : "#ffffff";
          const txt = String(list[i]).slice(0, 12);
          rlCtx.fillText(txt, r - 14, 0);
          rlCtx.restore();
        }
        rlCtx.restore();
        // Center hub
        rlCtx.beginPath();
        rlCtx.arc(cx, cy, 34, 0, Math.PI * 2);
        rlCtx.fillStyle = "#0a0e17";
        rlCtx.fill();
        rlCtx.lineWidth = 4;
        rlCtx.strokeStyle = "#22d3ee";
        rlCtx.stroke();
      }

      // Build 16 lightweight quiz spectrum bars once
      const quizBarEls = [];
      for (let i = 0; i < 16; i++) {
        const b = document.createElement("div");
        b.className = "quiz-bar";
        quizBarsHost.appendChild(b);
        quizBarEls.push(b);
      }

      const BANDS = 24;
      const smooth = new Float32Array(BANDS);
      const peaks = new Float32Array(BANDS);
      let lastDrawTs = 0;
      let lastSpecCallTs = 0;
      let cw = 0;
      let ch = 0;
      let barGrad = null;
      let quizActive = false;
      let quizFeedbackTimer = null;
      let lastBeatPillKey = "off";
      let lastBeatDotScale = "";
      let beatMeta = {
        playing: false,
        buildupActive: false,
        breakActive: false,
        patternName: "",
        bpm: 0,
        step: 0,
        kickPulse: 0,
      };

      function applyBeatPillDom(b) {
        if (!beatPill || !beatText) return;
        const active = Boolean(b && (b.playing || b.buildupActive));
        if (!active) {
          if (lastBeatPillKey !== "off") {
            lastBeatPillKey = "off";
            beatPill.className = "";
            beatPill.hidden = true;
          }
          if (beatDot && lastBeatDotScale !== "") {
            lastBeatDotScale = "";
            beatDot.style.transform = "";
          }
          return;
        }
        const bpmNum = Number(b.bpm);
        const bpmStr = Number.isFinite(bpmNum) && bpmNum > 0 ? Math.round(bpmNum) + " BPM" : "";
        const patName = String(b.patternName || b.patternShort || "BEAT").trim();
        let modeCls = "visible";
        let txt = "LIVE BEAT · " + patName + (bpmStr ? " · " + bpmStr : "");
        if (b.buildupActive) {
          modeCls = "visible is-buildup";
          txt = bpmStr ? "BUILD-UP · " + bpmStr : "BUILD-UP · GET READY!";
        } else if (b.breakActive) {
          modeCls = "visible is-break";
          txt = "DROP THE BEAT!";
        }
        const key = modeCls + "|" + txt;
        if (key !== lastBeatPillKey) {
          lastBeatPillKey = key;
          beatPill.hidden = false;
          beatPill.className = modeCls;
          beatText.textContent = txt;
        }
        if (beatDot) {
          const kp = b.breakActive ? 0 : Math.max(0, Math.min(1, Number(b.kickPulse) || 0));
          const sc = (1 + kp * 0.55).toFixed(2);
          if (sc !== lastBeatDotScale) {
            lastBeatDotScale = sc;
            beatDot.style.transform = "scale(" + sc + ")";
          }
        }
      }

      function ensureCanvasSize() {
        if (!canvas || !ctx2d) return false;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const w = Math.max(320, Math.floor(window.innerWidth * dpr));
        const h = Math.max(200, Math.floor(window.innerHeight * dpr));
        if (w !== cw || h !== ch) {
          cw = canvas.width = w;
          ch = canvas.height = h;
          barGrad = ctx2d.createLinearGradient(0, ch * 0.92, cw, ch * 0.25);
          barGrad.addColorStop(0, "#ff2e55");
          barGrad.addColorStop(0.5, "#22d3ee");
          barGrad.addColorStop(1, "#1da1ff");
        }
        return true;
      }

      function drawSpectrum(bins, vuA, vuB, beatPhase, beatInfo) {
        if (document.hidden) return;
        const now = performance.now();
        if (now - lastDrawTs < 41) return; // Cap cleanly at <= 24 FPS
        lastDrawTs = now;

        let beatPulse = 0;
        let beatBreak = false;
        let beatPlaying = false;
        if (typeof beatInfo === "number") {
          beatPulse = Math.max(0, Math.min(1, beatInfo));
          beatPlaying = beatPulse > 0.01;
        } else if (beatInfo && typeof beatInfo === "object") {
          beatPlaying = Boolean(beatInfo.playing || beatInfo.buildupActive);
          beatBreak = Boolean(beatInfo.breakActive);
          beatPulse = beatPlaying && !beatBreak ? Math.max(0, Math.min(1, Number(beatInfo.kickPulse) || 0)) : 0;
          if ("playing" in beatInfo || "buildupActive" in beatInfo || "breakActive" in beatInfo) {
            beatMeta = { ...beatMeta, ...beatInfo, kickPulse: beatPulse };
            applyBeatPillDom(beatMeta);
          }
        } else if (beatMeta.playing || beatMeta.buildupActive) {
          beatPlaying = true;
          beatBreak = Boolean(beatMeta.breakActive);
          beatPulse = beatBreak ? 0 : Math.max(0, Math.min(1, Number(beatMeta.kickPulse) || 0));
        }

        // If quiz spoiler shield is visible, drive the 16 quiz bars lightly instead of background canvas
        if (quizActive) {
          const energy = Math.max(vuA || 0, vuB || 0, beatPulse * 0.8);
          for (let i = 0; i < 16; i++) {
            let v = 0.14;
            if (bins && bins.length) {
              const idx = Math.min(bins.length - 1, Math.floor((i * bins.length) / 18));
              v = Math.max(0.14, (bins[idx] / 255) * 0.95);
            } else if (energy > 0.02) {
              v = Math.max(0.16, Math.min(1, energy * (0.5 + 0.5 * Math.sin(now * 0.012 + i * 0.65))));
            }
            quizBarEls[i].style.transform = "scaleY(" + v.toFixed(3) + ")";
          }
          return;
        }

        // Skip drawing background visualizer when live video covers it
        if (audioBg && audioBg.style.opacity === "0") return;
        if (!ensureCanvasSize()) return;

        ctx2d.clearRect(0, 0, cw, ch);
        const vuMax = Math.max(vuA || 0, vuB || 0);
        const beatHit = vuMax > 0.03 ? Math.max(0, 1 - Math.abs((beatPhase || 0) - 0.08) * 3.2) : 0;
        const deckPulse = vuMax * 0.8 + beatHit * 0.35;
        const liveBeatEnergy = beatPlaying ? beatPulse * 0.88 : 0;
        const pulse = Math.max(0, Math.min(1, Math.max(deckPulse, liveBeatEnergy)));

        // Beat-Reactive Pulsing Center Neon Ring
        const cx = cw * 0.5;
        const cy = ch * 0.42;
        const baseR = Math.min(cw, ch) * 0.17;
        const r1 = baseR + pulse * baseR * 0.36;
        const r2 = baseR * 1.28 + pulse * baseR * 0.5;

        ctx2d.save();
        ctx2d.beginPath();
        ctx2d.arc(cx, cy, r2, 0, Math.PI * 2);
        ctx2d.strokeStyle = "rgba(34, 211, 238, " + (0.1 + pulse * 0.28).toFixed(3) + ")";
        ctx2d.lineWidth = Math.max(2, cw * 0.0024);
        ctx2d.stroke();

        ctx2d.beginPath();
        ctx2d.arc(cx, cy, r1, 0, Math.PI * 2);
        if (vuMax <= 0.03 && liveBeatEnergy > 0.02) {
          ctx2d.strokeStyle = "rgba(236, 72, 153, " + (0.24 + pulse * 0.64).toFixed(3) + ")";
        } else {
          ctx2d.strokeStyle = vuA >= vuB
            ? "rgba(255, 46, 85, " + (0.22 + pulse * 0.62).toFixed(3) + ")"
            : "rgba(29, 161, 255, " + (0.22 + pulse * 0.62).toFixed(3) + ")";
        }
        ctx2d.lineWidth = Math.max(3, cw * 0.0044);
        ctx2d.stroke();
        ctx2d.restore();

        // Symmetric 24-Band Mirror Club Spectrum Bars + Peak Caps
        const marginX = cw * 0.06;
        const usableW = cw - marginX * 2;
        const step = usableW / BANDS;
        const barW = Math.max(6, step * 0.66);
        const horizonY = ch * 0.72;
        const maxUpH = ch * 0.34;
        const maxMirrorH = ch * 0.14;
        const half = BANDS >> 1;

        // Subtle club horizon line
        ctx2d.fillStyle = "rgba(34, 211, 238, 0.22)";
        ctx2d.fillRect(marginX, horizonY, usableW, 2);

        for (let i = 0; i < BANDS; i++) {
          // Symmetric center-outward frequency mapping (bass strong in center, treble at edges)
          const distFromCenter = Math.abs(i - (half - 0.5));
          const freqNorm = distFromCenter / half;
          let raw = 0;
          if (bins && bins.length) {
            const bIdx = Math.min(bins.length - 1, Math.floor(freqNorm * (bins.length * 0.72)));
            raw = bins[bIdx] / 255;
          } else if (vuMax > 0.01) {
            raw = Math.min(1, vuMax * (0.48 + 0.52 * Math.abs(Math.sin(distFromCenter * 0.55 + now * 0.006))));
          }
          if (liveBeatEnergy > 0.01) {
            const bassShape = (1 - freqNorm * 0.72) * (0.62 + 0.38 * Math.abs(Math.cos(distFromCenter * 0.55 + (beatMeta.step || 0) * 0.45)));
            const beatLift = liveBeatEnergy * bassShape;
            raw = Math.min(1, Math.max(raw, beatLift * 0.85) + beatLift * 0.22);
          }
          smooth[i] = raw > smooth[i] ? smooth[i] * 0.32 + raw * 0.68 : smooth[i] * 0.76 + raw * 0.24;
          if (smooth[i] > peaks[i]) peaks[i] = smooth[i];
          else peaks[i] = Math.max(0, peaks[i] - 0.025);

          const upH = Math.max(4, smooth[i] * maxUpH);
          const refH = Math.max(2, smooth[i] * maxMirrorH);
          const x = marginX + i * step + (step - barW) * 0.5;

          ctx2d.fillStyle = barGrad;
          ctx2d.fillRect(x, horizonY - upH, barW, upH);

          // Mirror floor reflection
          ctx2d.save();
          ctx2d.globalAlpha = 0.32;
          ctx2d.fillRect(x, horizonY + 3, barW, refH);
          ctx2d.restore();

          // Peak cap above upper bar
          const py = horizonY - Math.max(6, peaks[i] * maxUpH) - 5;
          ctx2d.fillStyle = "#fde68a";
          ctx2d.fillRect(x, py, barW, 3);
        }
      }

      window.__vjApi = {
        updateSpectrum(bins, vuA, vuB, beatPhase, beatInfo) {
          lastSpecCallTs = performance.now();
          drawSpectrum(bins, vuA, vuB, beatPhase, beatInfo);
        },
        setBeatState(b) {
          const active = Boolean(b && (b.playing || b.buildupActive));
          if (!active) {
            const wasActive = Boolean(beatMeta.playing || beatMeta.buildupActive);
            beatMeta = {
              playing: false,
              buildupActive: false,
              breakActive: false,
              patternName: "",
              bpm: 0,
              step: 0,
              kickPulse: 0,
            };
            applyBeatPillDom(beatMeta);
            if (wasActive && !document.hidden && performance.now() - lastSpecCallTs > 90) {
              drawSpectrum(null, 0, 0, 0, 0);
            }
            return;
          }
          beatMeta = {
            playing: Boolean(b.playing),
            buildupActive: Boolean(b.buildupActive),
            breakActive: Boolean(b.breakActive),
            patternName: String(b.patternName || b.patternShort || ""),
            bpm: Number(b.bpm) || 0,
            step: Number(b.step) || 0,
            kickPulse: Math.max(0, Math.min(1, Number(b.kickPulse) || 0)),
          };
          applyBeatPillDom(beatMeta);
          // Only trigger a lightweight fallback canvas frame if updateSpectrum isn't driving it
          if (!document.hidden && performance.now() - lastSpecCallTs > 90) {
            drawSpectrum(null, 0, 0, ((beatMeta.step || 0) % 4) / 4, beatMeta);
          }
        },
        setQuiz(q) {
          const active = Boolean(q && q.active);
          quizActive = active;
          quizOverlay.classList.toggle("visible", active);
          overlay.classList.toggle("quiz-locked", active && !(q && q.revealed));
          if (!active) {
            quizOverlay.classList.remove("revealed");
            return;
          }
          const revealed = Boolean(q.revealed);
          quizOverlay.classList.toggle("revealed", revealed);
          const rNum = String(Math.max(1, Number(q.round) || 1)).padStart(2, "0");
          quizRound.textContent = "Q." + rNum;
          quizPill.textContent = revealed ? "ANSWER REVEAL" : "SONG QUIZ MODE";
          if (revealed) {
            quizHeadline.textContent = q.title || "정답 공개";
            quizArtist.textContent = q.artist || "축하합니다!";
            quizHint.textContent = "후렴 재생 중";
          } else {
            quizHeadline.textContent = q.prompt || "이 노래는?";
            quizArtist.textContent = q.playingSnippet ? "집중해서 들어보세요!" : "정답을 아시는 분은 손을 들어주세요!";
            quizHint.textContent = q.hintText || "출제 대기 중";
          }
          if (q.feedback === "ding" || q.feedback === "buzz") {
            clearTimeout(quizFeedbackTimer);
            quizFeedback.className = "quiz-feedback " + q.feedback;
            quizFeedback.textContent = q.feedback === "ding" ? "DING-DONG! 정답!" : "BUZZ! 땡!";
            quizFeedbackTimer = setTimeout(() => {
              quizFeedback.className = "quiz-feedback";
            }, 950);
          }
        },
        setBattle(b) {
          const active = Boolean(b && b.active);
          battleOverlay.classList.toggle("visible", active);
          if (!active) return;
          battleRound.textContent = "ROUND " + (b.round || 1);
          battleTimer.textContent = b.timeText || "00:25";
          const ratio = Math.max(0, Math.min(1, Number(b.ratio) || 0));
          battleFill.style.transform = "scaleX(" + ratio.toFixed(3) + ")";
          battleOverlay.classList.toggle("urgent", Boolean(b.urgent));
          battleSub.textContent = b.subtitle || "무대 중앙으로 나와 주세요!";
        },
        setBanner(bn) {
          const showCard = Boolean(bn && bn.visible && (bn.text || bn.countdownText));
          bannerOverlay.classList.toggle("visible", showCard);
          bannerCard.classList.toggle("hidden-card", !showCard);
          if (showCard) {
            bannerText.textContent = bn.text || "";
            bannerSub.textContent = bn.subtitle || "";
            const hasCd = Boolean(bn.countdownText);
            bannerCountdown.classList.toggle("hidden-el", !hasCd);
            if (hasCd) bannerCountdown.textContent = bn.countdownText;
          }
        },
        setCheer(ch) {
          const show = Boolean(ch && ch.visible && ch.text);
          cheerTicker.classList.toggle("visible", show);
          if (show) {
            cheerTag.textContent = ch.tag || "관객 응원";
            cheerBody.textContent = ch.text;
          }
        },
        setQr(show, url, svgMarkup) {
          if (svgMarkup && String(svgMarkup).includes("<svg")) {
            qrSvgBox.innerHTML = svgMarkup;
          }
          if (url) qrUrlEl.textContent = url;
          qrCorner.classList.toggle("visible", Boolean(show));
        },
        setBrandCredit(show) {
          if (!brandCreditEl) return;
          const on = Boolean(show);
          brandCreditEl.hidden = !on;
          brandCreditEl.classList.toggle("visible", on);
        },
        setPartyOverlay(p) {
          if (!p) return;
          // 1. Roulette overlay
          const rl = p.roulette;
          const rlShow = Boolean(rl && rl.active);
          rlOverlay.classList.toggle("visible", rlShow);
          if (rlShow) {
            drawPopRoulette(rl.entries, Number(rl.angle) || 0, rl.spinning ? -1 : (rl.winnerIndex ?? -1));
            const won = Boolean(!rl.spinning && rl.winner);
            rlBanner.classList.toggle("won", won);
            rlBanner.textContent = won
              ? "[당첨] " + rl.winner + " !!"
              : rl.spinning
                ? (rl.braking ? "감속 중..." : "추첨 회전 중...")
                : "콘솔 조그휠을 돌려 추첨하세요!";
          }
          // 2. Scoreboard overlay
          const sb = p.scoreboard;
          const sbShow = Boolean(sb && sb.tvVisible && !rlShow);
          scoreOverlay.classList.toggle("visible", sbShow);
          if (sbShow && Array.isArray(sb.teams)) {
            const maxScore = Math.max(...sb.teams.map((t) => Number(t.score) || 0));
            const leaders = sb.teams.filter((t) => (Number(t.score) || 0) === maxScore && maxScore > 0);
            const soloLead = leaders.length === 1;
            scoreGrid.innerHTML = "";
            sb.teams.forEach((t) => {
              const isLead = soloLead && (Number(t.score) || 0) === maxScore;
              const card = document.createElement("div");
              card.className = "pop-score-card" + (isLead ? " lead" : "");
              card.style.setProperty("--team-color", t.color || "#22d3ee");
              if (isLead) {
                const tag = document.createElement("div");
                tag.className = "pop-score-lead-tag";
                tag.textContent = "1ST LEAD";
                card.appendChild(tag);
              }
              const nm = document.createElement("div");
              nm.className = "pop-score-name";
              nm.textContent = t.name || "TEAM";
              const num = document.createElement("div");
              num.className = "pop-score-num";
              num.textContent = String(Number(t.score) || 0);
              card.append(nm, num);
              scoreGrid.appendChild(card);
            });
          }
          // 3. Time Bomb overlay
          const bm = p.bomb;
          const bmShow = Boolean(bm && (bm.active || bm.exploded));
          bombOverlay.classList.toggle("visible", bmShow);
          bombOverlay.classList.toggle("urgent", Boolean(bm && bm.active && bm.urgent));
          bombOverlay.classList.toggle("exploded", Boolean(bm && bm.exploded));
          if (bmShow) {
            if (bm.exploded) {
              bombKicker.textContent = "TIME OVER";
              bombTime.textContent = "BOOM!";
              bombSub.textContent = "시간 종료! 폭탄이 터졌습니다!";
            } else {
              bombKicker.textContent = bm.hiddenMode ? "MYSTERY TIME BOMB" : "TIME BOMB CHALLENGE";
              bombTime.textContent = bm.hiddenMode ? "??:??" : (bm.timeText || "00:30");
              bombSub.textContent = bm.urgent ? "곧 터집니다!! 빨리 넘기세요!!" : "폭탄이 터지기 전에 넘기세요!";
            }
          }
        },
        triggerCelebration(kind, label) {
          triggerPopCelebration(kind, label);
        },
      };

      document.body.addEventListener("dblclick", () => {
        if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
        else document.exitFullscreen().catch(() => {});
      });
      overlay.addEventListener("click", (e) => {
        e.stopPropagation();
        overlay.style.opacity = overlay.style.opacity === "0" ? "1" : "0";
      });
      // Initial single idle frame so ring looks crisp immediately
      drawSpectrum(null, 0, 0, 0);
    })();
  </script>
</body>
</html>`;
}

// ==================== MAIN FACTORY: createEventModes(ctx) ====================
export function createEventModes(ctx = {}) {
  injectEventModesStyles();

  const notify = (msg) => {
    try { ctx.showToast?.(msg); } catch {}
  };
  const emitUi = () => {
    try { ctx.onUiChange?.(); } catch {}
  };
  const getDeck = (deckId) => ctx.engine?.getDeck?.(deckId) || null;
  const hasDeckAudio = (deck) => Boolean(deck && (deck.buffer || deck.mix));

  function ensureAudioCtx() {
    if (ctx.engine?.ensureContext) return ctx.engine.ensureContext();
    if (ctx.engine?.ctx) return ctx.engine.ctx;
    const AC = typeof window !== "undefined" ? (window.AudioContext || window.webkitAudioContext) : null;
    if (!AC) return null;
    if (!ensureAudioCtx._fallback) ensureAudioCtx._fallback = new AC();
    if (ensureAudioCtx._fallback.state === "suspended") ensureAudioCtx._fallback.resume().catch(() => {});
    return ensureAudioCtx._fallback;
  }

  function getSfxDestination(audioCtx) {
    if (ctx.engine?.masterInput && ctx.engine?.ctx === audioCtx) return ctx.engine.masterInput;
    return audioCtx.destination;
  }

  function getPlayableTracks() {
    const raw = ctx.getTracks?.() || [];
    return raw.filter((t) => t && !t.isFolder && !t.isParentUp && (t.id || t.url || t.file));
  }

  function pickStandbyDeckId(preferredOppositeOf = null) {
    const dA = getDeck("A");
    const dB = getDeck("B");
    const playA = Boolean(dA?.isPlaying);
    const playB = Boolean(dB?.isPlaying);
    if (playA && !playB) return "B";
    if (playB && !playA) return "A";
    if (preferredOppositeOf === "A") return "B";
    if (preferredOppositeOf === "B") return "A";
    return "A";
  }

  function playDeckSafe(deckId) {
    if (ctx.playDeck) {
      ctx.playDeck(deckId);
    } else {
      const d = getDeck(deckId);
      d?.play?.(false);
    }
  }

  function pauseDeckSafe(deckId) {
    if (ctx.pauseDeck) {
      ctx.pauseDeck(deckId);
    } else {
      const d = getDeck(deckId);
      d?.pause?.();
    }
  }

  function restoreDeckRecordGain(deckId) {
    const d = getDeck(deckId);
    const audioCtx = ctx.engine?.ctx;
    const g = d?.nodes?.recordGain?.gain;
    if (!g || !audioCtx) return;
    const now = audioCtx.currentTime;
    try {
      g.cancelScheduledValues(now);
      g.setValueAtTime(1, now);
    } catch {}
  }

  // ==========================================================================
  // SUB-CONTROLLER 4 (initialized early so quiz/battle/cuesheet can drive TV)
  // standbyVj — LIVE VJ 2.0 + MC Banner/Countdown + QR + Guest Queue
  // ==========================================================================
  const vjState = {
    quiz: { active: false, round: 0, revealed: false, prompt: "이 노래는?", title: "", artist: "", hintText: "", playingSnippet: false, feedback: null },
    battle: { active: false, round: 1, timeText: "00:25", ratio: 1, urgent: false, subtitle: "" },
    banner: { visible: false, text: "", subtitle: "", countdownSec: 0, countdownEndTs: 0, countdownText: "" },
    cheer: { visible: false, tag: "관객 응원", text: "", timerId: null },
    beat: {
      playing: false,
      patternId: "",
      patternIndex: -1,
      patternName: "",
      bpm: 0,
      step: 0,
      intensity: "hook",
      breakActive: false,
      easyMix: false,
      buildupActive: false,
      kickPulse: 0,
    },
    showQr: false,
    showBrandCredit: ctx.getSettings?.()?.showBrandCredit !== false,
    guestUrl: "",
    qrSvg: "",
    countdownTimerId: null,
    lastSpectrumPushTs: 0,
    lastBeatMetaKey: "off",
    lastBeatPushTs: 0,
  };

  let vjControlRefs = null;
  let guestQueueEl = null;
  let guestQueueCallbacks = {};
  let guestRequests = [];

  function resolveGuestInfo() {
    const info = ctx.getServerInfo?.() || {};
    const base = info.primaryUrl || (typeof location !== "undefined" ? location.origin : "");
    const guestUrl = vjState.guestUrl || (base ? `${base.replace(/\/$/, "")}/?mode=guest` : "");
    let qrSvg = vjState.qrSvg || info.guestQrSvg || "";
    if (!qrSvg && guestUrl) {
      qrSvg = generateQrSvg(guestUrl);
    }
    return { guestUrl, qrSvg };
  }

  function getPopApi() {
    const win = ctx.getVjPopoutWin?.();
    if (!win || win.closed) return null;
    try {
      return win.__vjApi || null;
    } catch {
      return null;
    }
  }

  function broadcastVjState() {
    const snap = getVjState();
    try {
      ctx.sendWs?.({ type: "vj_state", state: snap });
    } catch {}
  }

  function getVjState() {
    const dA = getDeck("A");
    const dB = getDeck("B");
    const activeDeck = (ctx.engine?.crossfader ?? 0.5) <= 0.5
      ? (hasDeckAudio(dA) ? dA : dB)
      : (hasDeckAudio(dB) ? dB : dA);
    const quizLocked = Boolean(vjState.quiz.active && !vjState.quiz.revealed);
    return {
      quiz: {
        active: vjState.quiz.active,
        round: vjState.quiz.round,
        revealed: vjState.quiz.revealed,
        title: vjState.quiz.revealed ? vjState.quiz.title : "",
        artist: vjState.quiz.revealed ? vjState.quiz.artist : "",
        hintText: vjState.quiz.hintText,
      },
      battle: { ...vjState.battle },
      banner: {
        visible: vjState.banner.visible,
        text: vjState.banner.text,
        subtitle: vjState.banner.subtitle,
        countdownText: vjState.banner.countdownText,
      },
      cheer: {
        visible: vjState.cheer.visible,
        tag: vjState.cheer.tag,
        text: vjState.cheer.text,
      },
      beat: {
        playing: Boolean(vjState.beat.playing),
        patternId: vjState.beat.patternId || "",
        patternIndex: vjState.beat.patternIndex,
        patternName: vjState.beat.patternName || "",
        bpm: Math.round(Number(vjState.beat.bpm) || 0),
        intensity: vjState.beat.intensity || "hook",
        breakActive: Boolean(vjState.beat.breakActive),
        easyMix: Boolean(vjState.beat.easyMix),
        buildupActive: Boolean(vjState.beat.buildupActive),
      },
      showQr: vjState.showQr,
      showBrandCredit: Boolean(vjState.showBrandCredit),
      nowPlaying: quizLocked
        ? { title: `Q.${pad2(vjState.quiz.round || 1)} 노래맞추기 진행 중`, artist: "스포일러 차단 중", quizLocked: true }
        : {
            title: hasDeckAudio(activeDeck) ? (activeDeck.track?.title || "NOW PLAYING") : "아이디어팩토리 믹싱 스튜디오",
            artist: hasDeckAudio(activeDeck) ? (activeDeck.track?.artist || "") : "대기 중",
            quizLocked: false,
          },
    };
  }

  let getPartyStateRef = () => ({});

  function syncAllToPopout() {
    const api = getPopApi();
    if (!api) return false;
    api.setQuiz(vjState.quiz);
    api.setBattle(vjState.battle);
    api.setBanner(vjState.banner);
    api.setCheer(vjState.cheer);
    api.setBeatState?.(vjState.beat);
    const { guestUrl, qrSvg } = resolveGuestInfo();
    api.setQr(vjState.showQr, guestUrl, qrSvg);
    api.setBrandCredit?.(vjState.showBrandCredit);
    api.setPartyOverlay?.(getPartyStateRef());
    return true;
  }

  function updateBannerCountdownTick() {
    if (!vjState.banner.visible || !vjState.banner.countdownEndTs) {
      clearInterval(vjState.countdownTimerId);
      vjState.countdownTimerId = null;
      return;
    }
    const rem = Math.max(0, (vjState.banner.countdownEndTs - Date.now()) / 1000);
    const nextTxt = fmtMmSs(rem);
    if (nextTxt !== vjState.banner.countdownText) {
      vjState.banner.countdownText = nextTxt;
      getPopApi()?.setBanner(vjState.banner);
      broadcastVjState();
    }
    if (rem <= 0) {
      clearInterval(vjState.countdownTimerId);
      vjState.countdownTimerId = null;
    }
  }

  function setBanner({ text = "", subtitle = "", countdownSec = 0, visible = true } = {}) {
    clearInterval(vjState.countdownTimerId);
    vjState.countdownTimerId = null;
    const sec = Math.max(0, Number(countdownSec) || 0);
    vjState.banner = {
      visible: Boolean(visible),
      text: String(text || "").trim(),
      subtitle: String(subtitle || "").trim(),
      countdownSec: sec,
      countdownEndTs: sec > 0 && visible ? Date.now() + sec * 1000 : 0,
      countdownText: sec > 0 && visible ? fmtMmSs(sec) : "",
    };
    if (vjState.banner.visible && vjState.banner.countdownEndTs) {
      vjState.countdownTimerId = setInterval(updateBannerCountdownTick, 500);
    }
    getPopApi()?.setBanner(vjState.banner);
    broadcastVjState();
    updateVjControlsUi();
    emitUi();
  }

  function clearBanner() {
    setBanner({ visible: false, text: "", subtitle: "", countdownSec: 0 });
  }

  function broadcastCheer(itemOrText, durationMs = 15000) {
    clearTimeout(vjState.cheer.timerId);
    let tag = "관객 응원";
    let text = "";
    if (typeof itemOrText === "string") {
      text = itemOrText.trim();
    } else if (itemOrText && typeof itemOrText === "object") {
      const who = String(itemOrText.name || "관객").trim();
      const parts = [];
      if (itemOrText.cheer) parts.push(String(itemOrText.cheer).trim());
      if (itemOrText.song) parts.push(`[신청곡] ${String(itemOrText.song).trim()}`);
      tag = who || "관객 응원";
      text = parts.join("  |  ");
    }
    if (!text) {
      vjState.cheer = { visible: false, tag: "관객 응원", text: "", timerId: null };
      getPopApi()?.setCheer(vjState.cheer);
      broadcastVjState();
      return;
    }
    vjState.cheer = {
      visible: true,
      tag,
      text,
      timerId: durationMs > 0
        ? setTimeout(() => {
            vjState.cheer.visible = false;
            vjState.cheer.timerId = null;
            getPopApi()?.setCheer(vjState.cheer);
            broadcastVjState();
          }, durationMs)
        : null,
    };
    getPopApi()?.setCheer(vjState.cheer);
    broadcastVjState();
    notify(`[TV 자막 송출] ${tag}: ${text}`);
  }

  function setQrVisible(show, opts = {}) {
    if (opts.guestUrl) vjState.guestUrl = opts.guestUrl;
    if (opts.qrSvg) vjState.qrSvg = opts.qrSvg;
    vjState.showQr = Boolean(show);
    const { guestUrl, qrSvg } = resolveGuestInfo();
    getPopApi()?.setQr(vjState.showQr, guestUrl, qrSvg);
    broadcastVjState();
    updateVjControlsUi();
    emitUi();
  }

  function syncBrandCreditCheckbox() {
    if (typeof document === "undefined") return;
    const chk = document.getElementById("chkVjBrandCredit");
    if (!chk) return;
    chk.checked = Boolean(vjState.showBrandCredit);
    if (chk.dataset.vjBrandBound !== "1") {
      chk.dataset.vjBrandBound = "1";
      chk.addEventListener("change", () => {
        setBrandCreditVisible(Boolean(chk.checked), { save: true });
      });
    }
  }

  function setBrandCreditVisible(show, { save = false } = {}) {
    vjState.showBrandCredit = Boolean(show);
    getPopApi()?.setBrandCredit?.(vjState.showBrandCredit);
    syncBrandCreditCheckbox();
    if (save) {
      try { ctx.saveSettings?.({ showBrandCredit: vjState.showBrandCredit }); } catch {}
    }
    broadcastVjState();
    updateVjControlsUi();
    emitUi();
    return vjState.showBrandCredit;
  }

  function setQuizOverlay(payload) {
    vjState.quiz = { ...vjState.quiz, ...payload };
    getPopApi()?.setQuiz(vjState.quiz);
    broadcastVjState();
  }

  function setBattleOverlay(payload) {
    vjState.battle = { ...vjState.battle, ...payload };
    getPopApi()?.setBattle(vjState.battle);
    broadcastVjState();
  }

  function updateSpectrum(bins, vuA = 0, vuB = 0, beatPhase = 0, beatInfo = null) {
    const now = performance.now();
    if (now - vjState.lastSpectrumPushTs < 41) return; // Cap <= 24 FPS
    const api = getPopApi();
    if (!api) return;
    vjState.lastSpectrumPushTs = now;
    const effBeat = beatInfo !== null && beatInfo !== undefined
      ? beatInfo
      : (vjState.beat.playing || vjState.beat.buildupActive ? vjState.beat : null);
    api.updateSpectrum(bins, vuA, vuB, beatPhase, effBeat);
  }

  function setBeatState(beatState) {
    const active = Boolean(beatState && (beatState.playing || beatState.buildupActive));
    if (!active) {
      if (vjState.lastBeatMetaKey === "off") return; // 0 extra work when already stopped!
      vjState.lastBeatMetaKey = "off";
      vjState.beat = {
        playing: false,
        patternId: "",
        patternIndex: -1,
        patternName: "",
        bpm: 0,
        step: 0,
        intensity: "hook",
        breakActive: false,
        easyMix: false,
        buildupActive: false,
        kickPulse: 0,
      };
      getPopApi()?.setBeatState?.(vjState.beat);
      broadcastVjState();
      return;
    }

    const kpRaw = Number(beatState.kickPulse);
    const kp = Number.isFinite(kpRaw) ? (kpRaw < 0 ? 0 : kpRaw > 1 ? 1 : kpRaw) : 0;
    const bpmNum = Number(beatState.bpm) || 0;
    const pIdx = typeof beatState.patternIndex === "number" ? beatState.patternIndex : -1;
    const nextBeat = {
      playing: Boolean(beatState.playing),
      patternId: String(beatState.patternId || ""),
      patternIndex: pIdx,
      patternName: String(beatState.patternName || beatState.patternShort || ""),
      bpm: bpmNum,
      step: Number(beatState.step) || 0,
      intensity: beatState.intensity === "verse" ? "verse" : "hook",
      breakActive: Boolean(beatState.breakActive),
      easyMix: Boolean(beatState.easyMix),
      buildupActive: Boolean(beatState.buildupActive),
      kickPulse: kp,
    };
    vjState.beat = nextBeat;

    const metaKey = `${nextBeat.playing ? 1 : 0}|${nextBeat.buildupActive ? 1 : 0}|${nextBeat.breakActive ? 1 : 0}|${nextBeat.patternIndex}|${nextBeat.patternName}|${Math.round(nextBeat.bpm)}|${nextBeat.intensity}|${nextBeat.easyMix ? 1 : 0}`;
    const metaChanged = metaKey !== vjState.lastBeatMetaKey;
    if (metaChanged) {
      vjState.lastBeatMetaKey = metaKey;
      broadcastVjState();
    }

    const api = getPopApi();
    if (!api) return; // 0 extra work when StandbyVJ popout is closed!
    const now = performance.now();
    if (metaChanged || now - vjState.lastBeatPushTs >= 41) {
      vjState.lastBeatPushTs = now;
      api.setBeatState?.(nextBeat);
    }
  }

  function triggerCelebration(kind = "celebrate", label = "") {
    getPopApi()?.triggerCelebration?.(kind, label);
  }

  function updateVjControlsUi() {
    syncBrandCreditCheckbox();
    if (!vjControlRefs) return;
    vjControlRefs.qrBtn.classList.toggle("active", vjState.showQr);
    vjControlRefs.qrBtn.textContent = vjState.showQr ? "관객 QR: ON" : "관객 QR: OFF";
    vjControlRefs.statusBadge.textContent = vjState.banner.visible ? "자막 송출 중" : "자막 대기";
    vjControlRefs.statusBadge.classList.toggle("ok", vjState.banner.visible);
  }

  function mountVjControls(containerEl) {
    if (!containerEl) return;
    injectEventModesStyles();
    containerEl.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "em-panel em-vj-wrap";

    const row1 = document.createElement("div");
    row1.className = "em-vj-row";
    const badge = document.createElement("span");
    badge.className = "em-badge";
    badge.textContent = "자막 대기";

    const txtInput = document.createElement("input");
    txtInput.type = "text";
    txtInput.className = "em-input";
    txtInput.style.flex = "1 1 200px";
    txtInput.placeholder = "TV 배너 문구 (예: 14:00 개회식 시작까지 / 수상자: 홍길동님)";
    txtInput.setAttribute("aria-label", "TV 배너 문구");

    const minInput = document.createElement("input");
    minInput.type = "number";
    minInput.className = "em-input";
    minInput.style.width = "64px";
    minInput.min = "0";
    minInput.max = "180";
    minInput.value = "0";
    minInput.title = "카운트다운 (분, 0이면 시계 없음)";
    minInput.setAttribute("aria-label", "카운트다운 분");

    const minLbl = document.createElement("span");
    minLbl.style.color = "#94a3b8";
    minLbl.textContent = "분";

    const sendBtn = document.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "em-btn accent-cyan";
    sendBtn.textContent = "TV 송출";

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "em-btn";
    clearBtn.textContent = "배너 숨김";

    const qrBtn = document.createElement("button");
    qrBtn.type = "button";
    qrBtn.className = "em-btn accent-amber";
    qrBtn.textContent = "관객 QR: OFF";

    const openTvBtn = document.createElement("button");
    openTvBtn.type = "button";
    openTvBtn.className = "em-btn";
    openTvBtn.textContent = "대기화면 열기";

    row1.append(badge, txtInput, minInput, minLbl, sendBtn, clearBtn, qrBtn, openTvBtn);

    const presetsRow = document.createElement("div");
    presetsRow.className = "em-vj-presets";
    const presets = [
      { label: "개회식 5분 전", text: "잠시 후 행사가 시작됩니다", min: 5 },
      { label: "수상자 발표", text: "축하합니다! 무대 위로 올라와 주세요", min: 0 },
      { label: "건배! 파이팅!", text: "건배! 오늘도 파이팅!", min: 0 },
      { label: "쉬는 시간 10분", text: "잠시 휴식 시간입니다", min: 10 },
    ];
    presets.forEach((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "em-btn mini";
      b.textContent = p.label;
      b.addEventListener("click", () => {
        txtInput.value = p.text;
        minInput.value = String(p.min);
        setBanner({ text: p.text, countdownSec: p.min * 60, visible: true });
      });
      presetsRow.appendChild(b);
    });

    sendBtn.addEventListener("click", () => {
      const text = txtInput.value.trim();
      const mins = Math.max(0, Number(minInput.value) || 0);
      if (!text && mins <= 0) {
        notify("송출할 배너 문구나 카운트다운 시간을 입력해 주세요.");
        return;
      }
      setBanner({ text: text || "카운트다운", countdownSec: mins * 60, visible: true });
      notify("대기화면 TV에 자막을 송출했습니다.");
    });
    txtInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); sendBtn.click(); }
    });
    clearBtn.addEventListener("click", () => {
      clearBanner();
      broadcastCheer("");
      notify("대기화면 배너/자막을 숨겼습니다.");
    });
    qrBtn.addEventListener("click", () => {
      setQrVisible(!vjState.showQr);
      notify(vjState.showQr ? "관객 TV 구석 QR 신청곡 배지 ON" : "관객 TV QR 배지 OFF");
    });
    openTvBtn.addEventListener("click", () => {
      ctx.openVjPopout?.();
      setTimeout(syncAllToPopout, 120);
    });

    wrap.append(row1, presetsRow);
    containerEl.appendChild(wrap);
    vjControlRefs = { statusBadge: badge, txtInput, minInput, qrBtn };
    updateVjControlsUi();
  }

  // ----- Guest Request Approval Queue Helper -----
  function renderGuestQueueInternal() {
    if (!guestQueueEl) return;
    guestQueueEl.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "em-panel em-gq-wrap";

    const head = document.createElement("div");
    head.className = "em-gq-head";
    const titleBadge = document.createElement("span");
    titleBadge.className = "em-badge" + (guestRequests.length ? " ok" : "");
    titleBadge.textContent = `관객 신청곡 / 응원 (${guestRequests.length})`;

    const qrToggle = document.createElement("button");
    qrToggle.type = "button";
    qrToggle.className = "em-btn mini accent-amber" + (vjState.showQr ? " active" : "");
    qrToggle.textContent = vjState.showQr ? "TV QR ON" : "TV QR OFF";
    qrToggle.addEventListener("click", () => {
      setQrVisible(!vjState.showQr);
      renderGuestQueueInternal();
    });

    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "em-btn mini";
    refreshBtn.textContent = "새로고침";
    refreshBtn.addEventListener("click", () => guestQueue.fetchRequests());

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "em-btn mini danger";
    clearBtn.textContent = "전체 비우기";
    clearBtn.addEventListener("click", async () => {
      if (!guestRequests.length) return;
      if (clearBtn.dataset.armed !== "1") {
        clearBtn.dataset.armed = "1";
        clearBtn.textContent = "한번 더 클릭";
        setTimeout(() => {
          if (clearBtn.isConnected) {
            clearBtn.dataset.armed = "";
            clearBtn.textContent = "전체 비우기";
          }
        }, 2500);
        return;
      }
      await guestQueue.deleteRequest(null);
    });

    const spacer = document.createElement("span");
    spacer.className = "em-spacer";
    head.append(titleBadge, qrToggle, spacer, refreshBtn, clearBtn);

    const list = document.createElement("div");
    list.className = "em-gq-list";
    if (!guestRequests.length) {
      const empty = document.createElement("div");
      empty.className = "em-cs-empty";
      empty.textContent = "도착한 신청곡/응원이 없습니다. TV 구석 QR을 켜면 관객이 핸드폰으로 보낼 수 있습니다.";
      list.appendChild(empty);
    } else {
      guestRequests.forEach((item) => {
        const card = document.createElement("div");
        card.className = "em-gq-item";
        const info = document.createElement("div");
        info.className = "em-gq-info";

        const meta = document.createElement("div");
        meta.className = "em-gq-meta";
        const dt = item.ts ? new Date(item.ts) : new Date();
        meta.textContent = `${item.name || "관객"}  |  ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
        info.appendChild(meta);

        if (item.song) {
          const songEl = document.createElement("div");
          songEl.className = "em-gq-song";
          songEl.textContent = `[신청곡] ${item.song}`;
          info.appendChild(songEl);
        }
        if (item.cheer) {
          const cheerEl = document.createElement("div");
          cheerEl.className = "em-gq-cheer";
          cheerEl.textContent = `[응원] ${item.cheer}`;
          info.appendChild(cheerEl);
        }

        const btns = document.createElement("div");
        btns.className = "em-gq-btns";
        if (item.song) {
          const ytBtn = document.createElement("button");
          ytBtn.type = "button";
          ytBtn.className = "em-btn mini accent-b";
          ytBtn.textContent = "유튜브 검색";
          ytBtn.addEventListener("click", () => guestQueueCallbacks.onSearchYoutube?.(item.song, item));
          btns.appendChild(ytBtn);
        }
        const tvBtn = document.createElement("button");
        tvBtn.type = "button";
        tvBtn.className = "em-btn mini accent-cyan" + (item.status === "approved" ? " active" : "");
        tvBtn.textContent = item.status === "approved" ? "송출됨" : "TV 자막 송출";
        tvBtn.addEventListener("click", () => {
          broadcastCheer(item);
          if (item.id) {
            fetch(`/api/guest/requests/${encodeURIComponent(item.id)}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: "approved" }),
            }).catch(() => {});
          }
          guestQueueCallbacks.onBroadcastCheer?.(item);
        });
        btns.appendChild(tvBtn);

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "em-btn mini danger";
        delBtn.textContent = "삭제";
        delBtn.addEventListener("click", async () => {
          await guestQueue.deleteRequest(item.id);
          guestQueueCallbacks.onDelete?.(item);
        });
        btns.appendChild(delBtn);

        card.append(info, btns);
        list.appendChild(card);
      });
    }

    wrap.append(head, list);
    guestQueueEl.appendChild(wrap);
  }

  const guestQueue = {
    getRequests() {
      return [...guestRequests];
    },
    setRequests(items) {
      guestRequests = Array.isArray(items) ? items.slice(0, 50) : [];
      renderGuestQueueInternal();
      emitUi();
    },
    async fetchRequests() {
      try {
        const res = await fetch("/api/guest/requests");
        if (!res.ok) return guestRequests;
        const data = await res.json();
        this.setRequests(data.items || []);
      } catch {}
      return guestRequests;
    },
    async deleteRequest(id) {
      try {
        const url = id ? `/api/guest/requests/${encodeURIComponent(id)}` : "/api/guest/requests";
        const res = await fetch(url, { method: "DELETE" });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (Array.isArray(data.items)) this.setRequests(data.items);
          else this.setRequests(id ? guestRequests.filter((x) => x.id !== id) : []);
        }
      } catch {}
    },
    renderQueue(containerEl, callbacks = {}) {
      guestQueueEl = containerEl || null;
      guestQueueCallbacks = callbacks || {};
      renderGuestQueueInternal();
    },
  };

  syncBrandCreditCheckbox();

  const standbyVj = {
    buildStandbyPopoutHtml(opts = {}) {
      return buildStandbyPopoutHtml({
        showBrandCredit: vjState.showBrandCredit,
        ...opts,
      });
    },
    updateSpectrum,
    setBeatState,
    triggerCelebration,
    setBanner,
    clearBanner,
    broadcastCheer,
    setQrVisible,
    setBrandCreditVisible,
    setShowBrandCredit: setBrandCreditVisible,
    getShowBrandCredit: () => Boolean(vjState.showBrandCredit),
    setQuizOverlay,
    setBattleOverlay,
    syncAllToPopout,
    getVjState,
    mountVjControls,
    guestQueue,
  };

  // ==========================================================================
  // SUB-CONTROLLER 1: quiz — [노래맞추기 게임 모드 + 관객 TV 스포일러 자동 차단]
  // ==========================================================================
  const quizState = {
    active: false,
    round: 0,
    currentTrack: null,
    deckId: "A",
    revealed: false,
    snippetTimer: null,
    snippetStopTimer: null,
    playingSnippet: false,
    folderPath: "",
    pool: [],
    playedIds: new Set(),
    lastSnippetMode: null,
    djPeekHidden: false,
  };

  let quizBarRefs = null;
  let lastQuizFolderOptsSig = "";

  function normFolderPath(p) {
    if (!p) return "";
    let s = String(p).trim().replace(/\\/g, "/");
    while (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
    return s;
  }

  function folderBasename(p) {
    const n = normFolderPath(p);
    if (!n) return "";
    const idx = n.lastIndexOf("/");
    return idx >= 0 ? n.slice(idx + 1) : n;
  }

  function dirnameOfPath(filePath) {
    const n = normFolderPath(filePath);
    if (!n) return "";
    const idx = n.lastIndexOf("/");
    return idx > 0 ? n.slice(0, idx) : "";
  }

  function getTrackFolderPath(track) {
    if (!track || typeof track !== "object") return "";
    if (track.folderPath) return normFolderPath(track.folderPath);
    if (track.fullPath) return dirnameOfPath(track.fullPath);
    if (track.path) return dirnameOfPath(track.path);
    if (track.folder) return normFolderPath(track.folder);
    return "";
  }

  function getTrackFullNormalizedPath(track) {
    if (!track || typeof track !== "object") return "";
    if (track.fullPath) return normFolderPath(track.fullPath);
    if (track.path) return normFolderPath(track.path);
    const fp = getTrackFolderPath(track);
    const nm = String(track.name || track.title || "").trim();
    return fp && nm ? `${fp}/${nm}` : fp;
  }

  function extractPortableMusicSuffix(p) {
    const n = normFolderPath(p);
    const m = n.match(/(?:^|\/)((?:music|tracks)(?:\/.*)?)$/i);
    return m ? m[1].toLowerCase() : "";
  }

  function isDedicatedQuizFolderName(name) {
    const lo = String(name || "").trim().toLowerCase();
    return lo === "노래맞추기" || lo === "quiz" || lo === "song quiz" || lo === "songquiz";
  }

  function getAllQuizSourceTracks() {
    const combined = [];
    const seen = new Set();
    const pushList = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const t of arr) {
        if (!t || t.isFolder || t.isParentUp) continue;
        if (!t.id && !t.url && !t.file && !t.path && !t.fullPath) continue;
        const key = String(t.id || t.fullPath || t.path || `${getTrackFolderPath(t)}/${t.title || ""}`).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        combined.push(t);
      }
    };
    if (typeof ctx.getAllTracks === "function") {
      pushList(ctx.getAllTracks());
      pushList(ctx.getTracks?.());
    } else {
      pushList(ctx.getTracks?.());
    }
    return combined;
  }

  function trackMatchesQuizFolder(track, targetFolderPath) {
    const target = normFolderPath(targetFolderPath);
    if (!target) return false;
    const targetLo = target.toLowerCase();
    const tf = getTrackFolderPath(track);
    if (!tf) return false;
    const tfLo = tf.toLowerCase();
    if (tfLo === targetLo || tfLo.startsWith(targetLo + "/")) return true;
    const fullLo = getTrackFullNormalizedPath(track).toLowerCase();
    if (fullLo && fullLo.startsWith(targetLo + "/")) return true;
    return false;
  }

  function getQuizTracksForFolder(folderPath) {
    const target = normFolderPath(folderPath);
    if (!target) return [];
    return getAllQuizSourceTracks().filter((t) => trackMatchesQuizFolder(t, target));
  }

  function collectQuizFolderOptions() {
    const all = getAllQuizSourceTracks();
    const byKey = new Map();
    const quizAncestors = new Map();

    for (const t of all) {
      const fp = getTrackFolderPath(t);
      if (!fp) continue;
      const key = fp.toLowerCase();
      let entry = byKey.get(key);
      if (!entry) {
        const name = folderBasename(fp) || fp;
        entry = {
          path: fp,
          name,
          displayName: name,
          count: 0,
          isQuizNamed: isDedicatedQuizFolderName(name),
        };
        byKey.set(key, entry);
      }
      entry.count += 1;

      // Also detect ancestor named "노래맞추기" or "Quiz" when tracks live only inside its subfolders
      const segs = fp.split("/");
      for (let i = 0; i < segs.length - 1; i++) {
        if (isDedicatedQuizFolderName(segs[i])) {
          const ancPath = segs.slice(0, i + 1).join("/");
          const ancKey = ancPath.toLowerCase();
          quizAncestors.set(ancKey, (quizAncestors.get(ancKey) || 0) + 1);
          break;
        }
      }
    }

    for (const [ancKey, subCount] of quizAncestors.entries()) {
      if (byKey.has(ancKey)) {
        byKey.get(ancKey).count += subCount;
      } else {
        // Recover original casing from any child folder
        let origAnc = "";
        for (const item of byKey.values()) {
          if (item.path.toLowerCase().startsWith(ancKey + "/")) {
            origAnc = item.path.slice(0, ancKey.length);
            break;
          }
        }
        const pathVal = origAnc || ancKey;
        const name = folderBasename(pathVal) || "노래맞추기";
        byKey.set(ancKey, {
          path: pathVal,
          name,
          displayName: name,
          count: subCount,
          isQuizNamed: true,
        });
      }
    }

    const list = Array.from(byKey.values());
    // Disambiguate duplicate folder basenames with parent/name
    const baseCounts = new Map();
    for (const it of list) {
      const k = it.name.toLowerCase();
      baseCounts.set(k, (baseCounts.get(k) || 0) + 1);
    }
    for (const it of list) {
      if ((baseCounts.get(it.name.toLowerCase()) || 0) > 1) {
        const parent = folderBasename(dirnameOfPath(it.path));
        if (parent) it.displayName = `${parent}/${it.name}`;
      }
    }

    list.sort((a, b) => {
      if (a.isQuizNamed !== b.isQuizNamed) return a.isQuizNamed ? -1 : 1;
      return a.displayName.localeCompare(b.displayName, "ko", { numeric: true });
    });
    return list;
  }

  function findRemappedQuizFolder(candidatePath, options) {
    const cand = normFolderPath(candidatePath);
    if (!cand) return "";
    const candLo = cand.toLowerCase();
    const exact = options.find((o) => o.path.toLowerCase() === candLo);
    if (exact) return exact.path;
    if (getQuizTracksForFolder(cand).length > 0) return cand;

    const candSuffix = extractPortableMusicSuffix(cand);
    if (candSuffix) {
      const bySuffix = options.find((o) => extractPortableMusicSuffix(o.path) === candSuffix);
      if (bySuffix) return bySuffix.path;
    }
    const candBase = folderBasename(cand).toLowerCase();
    if (candBase) {
      const byBase = options.find((o) => o.name.toLowerCase() === candBase);
      if (byBase) return byBase.path;
    }
    return "";
  }

  function resolveDefaultQuizFolder() {
    const options = collectQuizFolderOptions();

    // 1. Keep current folder if it matches >= 1 track (or remap across PCs)
    if (quizState.folderPath) {
      if (getQuizTracksForFolder(quizState.folderPath).length > 0) {
        return quizState.folderPath;
      }
      const remappedCur = findRemappedQuizFolder(quizState.folderPath, options);
      if (remappedCur) {
        quizState.folderPath = remappedCur;
        return remappedCur;
      }
    }

    // 2. Check persisted quizFolder setting (exact or cross-PC suffix/basename match)
    const savedRaw = ctx.getQuizFolder?.() || ctx.getSettings?.()?.quizFolder || "";
    const saved = normFolderPath(savedRaw);
    if (saved) {
      const matchedSaved = findRemappedQuizFolder(saved, options);
      if (matchedSaved) {
        quizState.folderPath = matchedSaved;
        return matchedSaved;
      }
    }

    // 3. Auto-select dedicated "노래맞추기" or "Quiz" folder if present
    const dedicated = options.find((o) => o.isQuizNamed && o.count > 0);
    if (dedicated) {
      quizState.folderPath = dedicated.path;
      return dedicated.path;
    }

    // 4. Otherwise cleanly auto-select the first non-empty specific user folder (NEVER whole-library random!)
    const firstNonEmpty = options.find((o) => o.count > 0);
    if (firstNonEmpty) {
      quizState.folderPath = firstNonEmpty.path;
      return firstNonEmpty.path;
    }

    quizState.folderPath = "";
    return "";
  }

  function getQuizPool() {
    const folder = resolveDefaultQuizFolder();
    if (!folder) return [];
    return getQuizTracksForFolder(folder);
  }

  function setQuizFolder(folderPath, { save = true, notifyUser = false } = {}) {
    const norm = normFolderPath(folderPath);
    const changed = norm.toLowerCase() !== quizState.folderPath.toLowerCase();
    quizState.folderPath = norm;
    if (changed) {
      quizState.playedIds.clear();
    }
    quizState.pool = norm ? getQuizTracksForFolder(norm) : [];
    if (save) {
      if (typeof ctx.onQuizFolderChange === "function") {
        try { ctx.onQuizFolderChange(norm); } catch {}
      } else {
        try { ctx.saveSettings?.({ quizFolder: norm }); } catch {}
      }
    }
    syncQuizBarUi();
    emitUi();
    if (notifyUser) {
      if (norm) {
        const lbl = folderBasename(norm) || norm;
        notify(`[퀴즈 출제 폴더] '${lbl}' 지정 완료 (${quizState.pool.length}곡)`);
      } else {
        notify("[퀴즈 출제 폴더] 지정이 해제되었습니다. 출제할 폴더를 선택해 주세요.");
      }
    }
    return norm;
  }

  function syncQuizFolderSelect() {
    resolveDefaultQuizFolder();
    if (!quizBarRefs?.folderSelect) return collectQuizFolderOptions();
    const sel = quizBarRefs.folderSelect;
    const options = collectQuizFolderOptions();
    const curPath = quizState.folderPath;
    const hasCurInOpts = Boolean(curPath && options.some((o) => o.path.toLowerCase() === curPath.toLowerCase()));
    const extraCount = curPath && !hasCurInOpts ? getQuizTracksForFolder(curPath).length : 0;

    const sig = `${curPath}|${extraCount}|` + options.map((o) => `${o.path}:${o.count}`).join(",");
    if (sig !== lastQuizFolderOptsSig) {
      lastQuizFolderOptsSig = sig;
      sel.innerHTML = "";
      if (!curPath) {
        const ph = document.createElement("option");
        ph.value = "";
        ph.textContent = "-- 출제 폴더 선택 --";
        sel.appendChild(ph);
      }
      if (curPath && !hasCurInOpts) {
        const extraOpt = document.createElement("option");
        extraOpt.value = curPath;
        extraOpt.textContent = `${folderBasename(curPath) || curPath} (${extraCount}곡)`;
        sel.appendChild(extraOpt);
      }
      options.forEach((opt) => {
        const o = document.createElement("option");
        o.value = opt.path;
        o.textContent = `${opt.displayName} (${opt.count}곡)`;
        sel.appendChild(o);
      });
    }
    const matchedOpt = curPath
      ? options.find((o) => o.path.toLowerCase() === curPath.toLowerCase())
      : null;
    sel.value = matchedOpt ? matchedOpt.path : curPath;
    return options;
  }

  function playDingDong() {
    ctx.playQuizHit(0);
    if (quizState.active) {
      setQuizOverlay({ feedback: "ding" });
      setTimeout(() => { vjState.quiz.feedback = null; }, 50);
    }
    notify("[퀴즈] 딩동댕! 정답!");
  }

  function playBuzzer() {
    ctx.playQuizHit(1);
    if (quizState.active) {
      setQuizOverlay({ feedback: "buzz" });
      setTimeout(() => { vjState.quiz.feedback = null; }, 50);
    }
    notify("[퀴즈] 땡! 오답!");
  }

  function clearQuizSnippetTimers(restoreGain = true) {
    clearTimeout(quizState.snippetTimer);
    clearTimeout(quizState.snippetStopTimer);
    quizState.snippetTimer = null;
    quizState.snippetStopTimer = null;
    quizState.playingSnippet = false;
    if (restoreGain) restoreDeckRecordGain(quizState.deckId);
  }

  function syncQuizBarUi() {
    if (!quizBarRefs) return;
    syncQuizFolderSelect();
    const { active, round, currentTrack, revealed, playingSnippet, djPeekHidden, folderPath } = quizState;
    const poolTracks = folderPath ? getQuizTracksForFolder(folderPath) : [];
    const total = poolTracks.length;
    const played = Math.min(total, quizState.playedIds.size);
    const folderLabel = folderBasename(folderPath) || "";

    quizBarRefs.root.hidden = !active;
    quizBarRefs.roundBadge.textContent = active ? `QUIZ Q.${pad2(round || 1)}` : "QUIZ OFF";
    quizBarRefs.roundBadge.classList.toggle("quiz-on", active);
    if (quizBarRefs.folderCountBadge) {
      if (folderPath && total > 0) {
        quizBarRefs.folderCountBadge.textContent = `${folderLabel} ${played}/${total}`;
        quizBarRefs.folderCountBadge.classList.remove("quiz-warn");
        quizBarRefs.folderCountBadge.classList.add("ok");
      } else {
        quizBarRefs.folderCountBadge.textContent = "폴더 미지정";
        quizBarRefs.folderCountBadge.classList.remove("ok");
        quizBarRefs.folderCountBadge.classList.add("quiz-warn");
      }
    }
    if (!currentTrack) {
      quizBarRefs.peek.textContent = folderPath && total > 0
        ? `[${folderLabel}] 출제 대기 - [랜덤 출제] 클릭`
        : "먼저 음악 폴더를 추가하고 출제 폴더를 선택하세요.";
      quizBarRefs.peek.classList.remove("revealed", "has-answer");
    } else if (revealed) {
      quizBarRefs.peek.textContent = `[정답] ${currentTrack.title}${currentTrack.artist ? " - " + currentTrack.artist : ""}`;
      quizBarRefs.peek.classList.add("revealed");
      quizBarRefs.peek.classList.remove("has-answer");
    } else {
      quizBarRefs.peek.textContent = djPeekHidden
        ? "[DJ 정답 숨김 중]"
        : `[DJ전용] ${currentTrack.title}${currentTrack.artist ? " - " + currentTrack.artist : ""}`;
      quizBarRefs.peek.classList.remove("revealed");
      quizBarRefs.peek.classList.toggle("has-answer", !djPeekHidden);
    }
    quizBarRefs.btnPeekToggle.textContent = djPeekHidden ? "정답보기" : "정답숨김";
    quizBarRefs.snippetBtns.forEach(({ btn, mode }) => {
      btn.classList.toggle("active", playingSnippet && quizState.lastSnippetMode === mode);
    });
    quizBarRefs.btnReveal.classList.toggle("active", revealed);
  }

  const quiz = {
    toggle(force) {
      const next = force !== undefined ? Boolean(force) : !quizState.active;
      if (next === quizState.active) {
        syncQuizBarUi();
        return quizState.active;
      }
      quizState.active = next;
      if (next) {
        quizState.pool = getQuizPool();
        quizState.revealed = false;
        setQuizOverlay({
          active: true,
          round: Math.max(1, quizState.round || 1),
          revealed: false,
          prompt: "이 노래는?",
          title: "",
          artist: "",
          hintText: "잠시 후 문제가 출제됩니다!",
          playingSnippet: false,
          feedback: null,
        });
        const folderLbl = folderBasename(quizState.folderPath);
        notify(
          folderLbl
            ? `[퀴즈 모드 ON] '${folderLbl}' 폴더 (${quizState.pool.length}곡) 출제 준비 · TV 스포일러 차단됨`
            : "[퀴즈 모드 ON] 먼저 음악 폴더를 추가하고 출제 폴더를 선택하세요."
        );
      } else {
        clearQuizSnippetTimers(true);
        setQuizOverlay({ active: false, revealed: false, playingSnippet: false, feedback: null });
        notify("[퀴즈 모드 OFF] 일반 대기화면으로 복귀했습니다.");
      }
      syncQuizBarUi();
      emitUi();
      return quizState.active;
    },

    async pickRandom() {
      if (!quizState.active) this.toggle(true);
      clearQuizSnippetTimers(true);
      const tracks = getQuizPool();
      if (!tracks.length) {
        notify("먼저 음악 폴더를 추가하고 출제 폴더를 선택하세요.");
        syncQuizBarUi();
        return null;
      }
      const folderLabel = folderBasename(quizState.folderPath) || quizState.folderPath || "지정";
      let candidates = tracks.filter((t) => !quizState.playedIds.has(t.id));
      if (!candidates.length) {
        quizState.playedIds.clear();
        candidates = tracks;
        notify(`[퀴즈] '${folderLabel}' 폴더 전곡 출제 완료 · 다시 섞습니다`);
      }
      const chosen = candidates[Math.floor(Math.random() * candidates.length)];
      quizState.playedIds.add(chosen.id);
      quizState.pool = candidates.filter((t) => t.id !== chosen.id);
      quizState.round += 1;
      quizState.currentTrack = chosen;
      quizState.revealed = false;
      quizState.lastSnippetMode = null;

      // Pause both decks so no stray audio leaks before snippet
      pauseDeckSafe("A");
      pauseDeckSafe("B");
      const targetDeck = pickStandbyDeckId(quizState.deckId);
      quizState.deckId = targetDeck;

      // Lock TV spoiler shield BEFORE loading the track!
      setQuizOverlay({
        active: true,
        round: quizState.round,
        revealed: false,
        prompt: "이 노래는?",
        title: "",
        artist: "",
        hintText: "문제 준비 중...",
        playingSnippet: false,
        feedback: null,
      });

      if (ctx.loadTrackToDeck) {
        const ok = await ctx.loadTrackToDeck(chosen, targetDeck);
        if (!ok) {
          notify("문제 곡 로드에 실패했습니다. 다시 출제해 주세요.");
          return null;
        }
      }
      const deck = getDeck(targetDeck);
      pauseDeckSafe(targetDeck);
      deck?.seek?.(0);
      restoreDeckRecordGain(targetDeck);

      setQuizOverlay({
        active: true,
        round: quizState.round,
        revealed: false,
        prompt: "이 노래는?",
        title: "",
        artist: "",
        hintText: "1초 / 3초 / 5초 듣기를 눌러주세요!",
        playingSnippet: false,
      });
      syncQuizBarUi();
      emitUi();
      notify(`[퀴즈 Q.${pad2(quizState.round)}] '${folderLabel}' -> Deck ${targetDeck} 장전 (${chosen.title} · TV 차단됨)`);
      return chosen;
    },

    async playSnippet(seconds = 3) {
      if (!quizState.active) this.toggle(true);
      let deck = getDeck(quizState.deckId);
      if (!quizState.currentTrack) {
        if ((deck?.buffer || deck?.mix) && deck.track) {
          quizState.currentTrack = deck.track;
          if (!quizState.round) quizState.round = 1;
        } else {
          const picked = await this.pickRandom();
          if (!picked) return false;
          deck = getDeck(quizState.deckId);
        }
      }
      if (!hasDeckAudio(deck)) {
        notify("먼저 [랜덤 출제]로 문제 곡을 불러오세요.");
        return false;
      }

      clearQuizSnippetTimers(true);
      pauseDeckSafe(quizState.deckId);

      const isHighlight = seconds === "highlight";
      const dur = deck.duration || 0;
      const cue1 = deck.hotCues?.[0];
      const startPos = isHighlight
        ? (Number.isFinite(cue1) && cue1 !== null ? cue1 : dur > 16 ? Math.min(dur * 0.35, dur - 6) : 0)
        : 0;
      const playSec = isHighlight ? 5 : Math.max(0.4, Math.min(15, Number(seconds) || 3));
      const hintLabel = isHighlight ? "하이라이트 힌트 재생 중!" : `${playSec}초 듣기 재생 중!`;

      deck.seek(startPos);
      restoreDeckRecordGain(quizState.deckId);
      // Make sure crossfader lets this quiz deck be heard
      if (ctx.engine) {
        const xf = ctx.engine.crossfader;
        if (quizState.deckId === "A" && xf > 0.75) ctx.engine.setCrossfader(0.25);
        else if (quizState.deckId === "B" && xf < 0.25) ctx.engine.setCrossfader(0.75);
      }

      quizState.playingSnippet = true;
      quizState.lastSnippetMode = seconds;
      playDeckSafe(quizState.deckId);

      setQuizOverlay({
        active: true,
        round: Math.max(1, quizState.round),
        revealed: false,
        prompt: "이 노래는?",
        hintText: hintLabel,
        playingSnippet: true,
      });
      syncQuizBarUi();
      emitUi();

      const fadeMs = 50;
      const fadeStartMs = Math.max(30, Math.round(playSec * 1000) - fadeMs);
      const deckIdSnap = quizState.deckId;

      quizState.snippetTimer = setTimeout(() => {
        const d = getDeck(deckIdSnap);
        const audioCtx = ctx.engine?.ctx;
        const g = d?.nodes?.recordGain?.gain;
        if (g && audioCtx) {
          const now = audioCtx.currentTime;
          try {
            g.cancelScheduledValues(now);
            g.setValueAtTime(Math.max(0.0001, g.value || 1), now);
            g.linearRampToValueAtTime(0.0001, now + fadeMs / 1000);
          } catch {}
        }
        quizState.snippetStopTimer = setTimeout(() => {
          pauseDeckSafe(deckIdSnap);
          getDeck(deckIdSnap)?.seek?.(startPos);
          setTimeout(() => restoreDeckRecordGain(deckIdSnap), 20);
          quizState.playingSnippet = false;
          quizState.snippetTimer = null;
          quizState.snippetStopTimer = null;
          if (quizState.active && !quizState.revealed) {
            setQuizOverlay({
              playingSnippet: false,
              hintText: isHighlight ? "하이라이트 힌트 완료 - 정답은?" : `${playSec}초 듣기 완료 - 정답은?`,
            });
          }
          syncQuizBarUi();
          emitUi();
        }, fadeMs + 10);
      }, fadeStartMs);

      return true;
    },

    stopSnippet() {
      clearQuizSnippetTimers(true);
      pauseDeckSafe(quizState.deckId);
      if (quizState.active && !quizState.revealed) {
        setQuizOverlay({ playingSnippet: false, hintText: "재생 일시정지" });
      }
      syncQuizBarUi();
      emitUi();
    },

    playDingDong,
    playBuzzer,

    revealAnswer() {
      clearQuizSnippetTimers(true);
      const deck = getDeck(quizState.deckId);
      const tr = quizState.currentTrack || deck?.track;
      if (!tr) {
        notify("공개할 문제 곡이 없습니다.");
        return false;
      }
      quizState.currentTrack = tr;
      quizState.revealed = true;
      restoreDeckRecordGain(quizState.deckId);

      // Jump to Hot Cue 1 or 35% chorus and play dramatically
      if (hasDeckAudio(deck)) {
        const dur = deck.duration || 0;
        const cue1 = deck.hotCues?.[0];
        const chorusPos = Number.isFinite(cue1) && cue1 !== null
          ? cue1
          : dur > 24
            ? Math.min(dur * 0.35, dur - 10)
            : 0;
        deck.seek(chorusPos);
        playDeckSafe(quizState.deckId);
      }

      setQuizOverlay({
        active: true,
        round: Math.max(1, quizState.round),
        revealed: true,
        title: tr.title || "정답 공개",
        artist: tr.artist || "",
        hintText: "정답 공개! 후렴 재생 중",
        playingSnippet: false,
      });
      triggerCelebration("celebrate", tr.title || "정답 공개!");
      syncQuizBarUi();
      emitUi();
      notify(`[정답 공개] ${tr.title}${tr.artist ? " - " + tr.artist : ""}`);
      return true;
    },

    getState() {
      const poolTracks = quizState.folderPath ? getQuizTracksForFolder(quizState.folderPath) : [];
      return {
        active: quizState.active,
        round: quizState.round,
        deckId: quizState.deckId,
        revealed: quizState.revealed,
        playingSnippet: quizState.playingSnippet,
        lastSnippetMode: quizState.lastSnippetMode,
        folderPath: quizState.folderPath,
        folderName: folderBasename(quizState.folderPath),
        poolTotal: poolTracks.length,
        playedCount: Math.min(poolTracks.length, quizState.playedIds.size),
        poolRemaining: quizState.pool.length,
        currentTrack: quizState.currentTrack
          ? {
              id: quizState.currentTrack.id,
              title: quizState.currentTrack.title,
              artist: quizState.currentTrack.artist || "",
            }
          : null,
      };
    },

    setFolder: setQuizFolder,
    getFolder: () => resolveDefaultQuizFolder(),
    getFolderOptions: collectQuizFolderOptions,
    refreshFolders: () => {
      syncQuizFolderSelect();
      if (quizBarRefs) syncQuizBarUi();
      return collectQuizFolderOptions();
    },
    getPool: getQuizPool,
    pickRandomTrack(...args) {
      return this.pickRandom(...args);
    },

    mountQuizBar(el) {
      if (!el) return;
      injectEventModesStyles();
      el.innerHTML = "";
      lastQuizFolderOptsSig = "";
      const root = document.createElement("div");
      root.className = "em-panel em-bar";
      root.hidden = !quizState.active;

      const roundBadge = document.createElement("span");
      roundBadge.className = "em-badge quiz-on";
      roundBadge.textContent = "QUIZ Q.01";

      const folderSelect = document.createElement("select");
      folderSelect.className = "em-select em-quiz-folder-sel";
      folderSelect.title = "노래맞추기 출제 폴더 지정 (지정 폴더 내에서만 랜덤 출제)";
      folderSelect.setAttribute("aria-label", "노래맞추기 출제 폴더");
      folderSelect.addEventListener("change", () => {
        setQuizFolder(folderSelect.value, { save: true, notifyUser: true });
      });

      const btnUseCurrentFolder = document.createElement("button");
      btnUseCurrentFolder.type = "button";
      btnUseCurrentFolder.className = "em-btn mini accent-b";
      btnUseCurrentFolder.textContent = "현재폴더";
      btnUseCurrentFolder.title = "지금 탐색 중인 폴더를 노래맞추기 출제 폴더로 지정";
      btnUseCurrentFolder.addEventListener("click", () => {
        const curDir = normFolderPath(ctx.getCurrentBrowseDir?.() || "");
        if (!curDir) {
          notify("먼저 탐색기에서 출제할 폴더를 열어 주세요.");
          return;
        }
        const matched = getQuizTracksForFolder(curDir);
        if (!matched.length) {
          notify(`'${folderBasename(curDir) || curDir}' 폴더에 출제할 음악 파일이 없습니다.`);
          return;
        }
        setQuizFolder(curDir, { save: true, notifyUser: true });
      });

      const folderCountBadge = document.createElement("span");
      folderCountBadge.className = "em-badge em-quiz-folder-badge";
      folderCountBadge.textContent = "폴더 미지정";

      const btnRandom = document.createElement("button");
      btnRandom.type = "button";
      btnRandom.className = "em-btn primary";
      btnRandom.textContent = "랜덤 출제";
      btnRandom.addEventListener("click", () => quiz.pickRandom());

      const snippetModes = [
        { mode: 1, label: "1초" },
        { mode: 3, label: "3초" },
        { mode: 5, label: "5초" },
        { mode: "highlight", label: "하이라이트" },
      ];
      const snippetBtns = snippetModes.map((m) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "em-btn accent-cyan";
        btn.textContent = m.label;
        btn.addEventListener("click", () => quiz.playSnippet(m.mode));
        return { btn, mode: m.mode };
      });

      const btnDing = document.createElement("button");
      btnDing.type = "button";
      btnDing.className = "em-btn accent-green";
      btnDing.textContent = "딩동댕";
      btnDing.addEventListener("click", () => quiz.playDingDong());

      const btnBuzz = document.createElement("button");
      btnBuzz.type = "button";
      btnBuzz.className = "em-btn accent-a";
      btnBuzz.textContent = "땡";
      btnBuzz.addEventListener("click", () => quiz.playBuzzer());

      const btnReveal = document.createElement("button");
      btnReveal.type = "button";
      btnReveal.className = "em-btn accent-amber";
      btnReveal.textContent = "정답 공개";
      btnReveal.addEventListener("click", () => quiz.revealAnswer());

      const peek = document.createElement("span");
      peek.className = "em-quiz-peek";
      peek.textContent = "출제 대기";

      const btnPeekToggle = document.createElement("button");
      btnPeekToggle.type = "button";
      btnPeekToggle.className = "em-btn mini";
      btnPeekToggle.textContent = "정답숨김";
      btnPeekToggle.addEventListener("click", () => {
        quizState.djPeekHidden = !quizState.djPeekHidden;
        syncQuizBarUi();
      });

      const btnTv = document.createElement("button");
      btnTv.type = "button";
      btnTv.className = "em-btn mini";
      btnTv.textContent = "TV 열기";
      btnTv.addEventListener("click", () => {
        ctx.openVjPopout?.();
        setTimeout(syncAllToPopout, 120);
      });

      const btnClose = document.createElement("button");
      btnClose.type = "button";
      btnClose.className = "em-btn mini danger";
      btnClose.textContent = "종료";
      btnClose.addEventListener("click", () => quiz.toggle(false));

      const sep0 = document.createElement("span");
      sep0.className = "em-sep";
      const sep1 = document.createElement("span");
      sep1.className = "em-sep";
      const sep2 = document.createElement("span");
      sep2.className = "em-sep";
      const spacer = document.createElement("span");
      spacer.className = "em-spacer";

      root.append(
        roundBadge,
        folderSelect,
        btnUseCurrentFolder,
        folderCountBadge,
        sep0,
        btnRandom,
        sep1,
        ...snippetBtns.map((x) => x.btn),
        sep2,
        btnDing,
        btnBuzz,
        btnReveal,
        spacer,
        peek,
        btnPeekToggle,
        btnTv,
        btnClose
      );
      el.appendChild(root);
      quizBarRefs = {
        root,
        roundBadge,
        folderSelect,
        btnUseCurrentFolder,
        folderCountBadge,
        peek,
        btnPeekToggle,
        snippetBtns,
        btnReveal,
      };
      syncQuizBarUi();
    },
  };

  // ==========================================================================
  // SUB-CONTROLLER 2: cuesheet — [행사 큐시트(런다운) + 곡별 MC 메모 + Hot Cue 1 대기]
  // ==========================================================================
  const cuesheetState = {
    items: [],
    currentIndex: -1,
    activeDeck: "A",
  };
  let cuesheetHost = null;
  const memoSyncTimers = new Map();

  function hydrateCueSheetFromSettings(settings) {
    const src = settings || ctx.getSettings?.() || {};
    const list = Array.isArray(src.cuesheets) ? src.cuesheets : [];
    cuesheetState.items = list
      .filter((x) => x && (x.trackId || x.title))
      .map((x, idx) => ({
        entryId: x.entryId || `cs_${Date.now()}_${idx}`,
        trackId: String(x.trackId || ""),
        title: String(x.title || "Untitled"),
        artist: String(x.artist || ""),
        fullPath: String(x.fullPath || ""),
        url: String(x.url || (x.trackId ? `/api/stream/${x.trackId}` : "")),
        durationText: String(x.durationText || "--:--"),
        hasVideo: Boolean(x.hasVideo),
        memo: String(x.memo || ""),
        autoCue1: x.autoCue1 !== undefined ? Boolean(x.autoCue1) : true,
      }));
  }

  function persistCueSheet() {
    const serialized = cuesheetState.items.map((x) => ({
      entryId: x.entryId,
      trackId: x.trackId,
      title: x.title,
      artist: x.artist,
      fullPath: x.fullPath,
      url: x.url,
      durationText: x.durationText,
      hasVideo: x.hasVideo,
      memo: x.memo,
      autoCue1: x.autoCue1,
    }));
    try {
      ctx.saveSettings?.({ cuesheets: serialized });
    } catch {}
  }

  function syncTrackMetaMemo(trackId, memo, autoCue1) {
    if (!trackId || String(trackId).startsWith("local_")) return;
    clearTimeout(memoSyncTimers.get(trackId));
    memoSyncTimers.set(
      trackId,
      setTimeout(() => {
        memoSyncTimers.delete(trackId);
        fetch("/api/track-meta", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: trackId, note: String(memo || ""), autoCue1: Boolean(autoCue1) }),
        }).catch(() => {});
      }, 350)
    );
  }

  function renderCueSheetInternal() {
    if (!cuesheetHost) return;
    injectEventModesStyles();
    cuesheetHost.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "em-panel em-cs-wrap";

    const head = document.createElement("div");
    head.className = "em-cs-head";

    const titleBadge = document.createElement("span");
    titleBadge.className = "em-badge";
    titleBadge.textContent = `행사 큐시트 (${cuesheetState.items.length}곡)`;

    const btnAdd = document.createElement("button");
    btnAdd.type = "button";
    btnAdd.className = "em-btn accent-b";
    btnAdd.textContent = "+ 선택곡 담기";
    btnAdd.addEventListener("click", () => {
      const sel = ctx.getSelectedTrack?.();
      if (!sel || sel.isFolder) {
        notify("곡 목록에서 큐시트에 담을 노래를 먼저 선택해 주세요.");
        return;
      }
      cuesheet.addTrack(sel);
    });

    const btnNext = document.createElement("button");
    btnNext.type = "button";
    btnNext.className = "em-btn primary";
    btnNext.textContent = "다음 큐 장전 -> 대기덱";
    btnNext.addEventListener("click", () => cuesheet.loadNextToStandbyDeck());

    const btnClear = document.createElement("button");
    btnClear.type = "button";
    btnClear.className = "em-btn mini danger";
    btnClear.textContent = "비우기";
    btnClear.addEventListener("click", () => {
      if (!cuesheetState.items.length) return;
      if (btnClear.dataset.armed !== "1") {
        btnClear.dataset.armed = "1";
        btnClear.textContent = "한번 더 클릭";
        setTimeout(() => {
          if (btnClear.isConnected) {
            btnClear.dataset.armed = "";
            btnClear.textContent = "비우기";
          }
        }, 2500);
        return;
      }
      cuesheet.clearAll();
    });

    const spacer = document.createElement("span");
    spacer.className = "em-spacer";
    head.append(titleBadge, btnAdd, btnNext, spacer, btnClear);

    const list = document.createElement("div");
    list.className = "em-cs-list";

    if (!cuesheetState.items.length) {
      const empty = document.createElement("div");
      empty.className = "em-cs-empty";
      empty.textContent = "행사 순서대로 곡을 담아두세요 (예: 입장 -> 내빈소개 -> 점화 -> 시상 -> 퇴장).";
      list.appendChild(empty);
    } else {
      const nextIdx = cuesheetState.currentIndex + 1 < cuesheetState.items.length
        ? cuesheetState.currentIndex + 1
        : 0;
      cuesheetState.items.forEach((item, idx) => {
        const isOnAir = idx === cuesheetState.currentIndex;
        const isUpNext = cuesheetState.items.length > 0 && idx === nextIdx && !isOnAir;
        const row = document.createElement("div");
        row.className = "em-cs-row" + (isOnAir ? " is-on-air" : isUpNext ? " is-up-next" : "");

        const num = document.createElement("div");
        num.className = "em-cs-num";
        num.textContent = pad2(idx + 1);

        const titleBox = document.createElement("div");
        titleBox.className = "em-cs-title-box";
        const titleEl = document.createElement("div");
        titleEl.className = "em-cs-title";
        titleEl.textContent = item.title;
        titleEl.title = item.title;

        const subEl = document.createElement("div");
        subEl.className = "em-cs-sub";
        if (isOnAir) {
          const b = document.createElement("span");
          b.className = "em-badge on-air";
          b.textContent = "ON AIR";
          subEl.appendChild(b);
        } else if (isUpNext) {
          const b = document.createElement("span");
          b.className = "em-badge up-next";
          b.textContent = "UP NEXT";
          subEl.appendChild(b);
        }
        const metaTxt = document.createElement("span");
        metaTxt.textContent = `${item.artist || "로컬"}  |  ${item.durationText || "--:--"}`;
        subEl.appendChild(metaTxt);
        titleBox.append(titleEl, subEl);

        const memoInput = document.createElement("input");
        memoInput.type = "text";
        memoInput.className = "em-input em-cs-memo";
        memoInput.value = item.memo || "";
        memoInput.placeholder = "MC 메모 (예: 대표님 등단 / 0:32 하이라이트)";
        memoInput.setAttribute("aria-label", `${item.title} MC 메모`);
        memoInput.addEventListener("input", (e) => {
          cuesheet.updateMemo(idx, e.target.value, false);
        });

        const actions = document.createElement("div");
        actions.className = "em-cs-actions";

        const btnCue1 = document.createElement("button");
        btnCue1.type = "button";
        btnCue1.className = "em-btn mini accent-amber" + (item.autoCue1 ? " active" : "");
        btnCue1.textContent = "CUE1";
        btnCue1.title = "로드 시 Hot Cue 1 지점에 자동 일시정지 대기";
        btnCue1.addEventListener("click", () => cuesheet.toggleAutoCue1(idx));

        const btnLoad = document.createElement("button");
        btnLoad.type = "button";
        btnLoad.className = "em-btn mini accent-cyan";
        btnLoad.textContent = "장전";
        btnLoad.addEventListener("click", () => cuesheet.loadItemAt(idx));

        const btnUp = document.createElement("button");
        btnUp.type = "button";
        btnUp.className = "em-btn mini";
        btnUp.textContent = "^";
        btnUp.title = "위로 이동";
        btnUp.disabled = idx === 0;
        btnUp.addEventListener("click", () => cuesheet.move(idx, -1));

        const btnDn = document.createElement("button");
        btnDn.type = "button";
        btnDn.className = "em-btn mini";
        btnDn.textContent = "v";
        btnDn.title = "아래로 이동";
        btnDn.disabled = idx === cuesheetState.items.length - 1;
        btnDn.addEventListener("click", () => cuesheet.move(idx, 1));

        const btnDel = document.createElement("button");
        btnDel.type = "button";
        btnDel.className = "em-btn mini danger";
        btnDel.textContent = "X";
        btnDel.title = "항목 삭제";
        btnDel.addEventListener("click", () => cuesheet.removeAt(idx));

        actions.append(btnCue1, btnLoad, btnUp, btnDn, btnDel);
        row.append(num, titleBox, memoInput, actions);
        list.appendChild(row);
      });
    }

    wrap.append(head, list);
    cuesheetHost.appendChild(wrap);
  }

  hydrateCueSheetFromSettings();

  const cuesheet = {
    loadFromSettings(settings) {
      hydrateCueSheetFromSettings(settings);
      renderCueSheetInternal();
    },

    addTrack(track, memo = "", autoCue1 = true) {
      const tr = track || ctx.getSelectedTrack?.();
      if (!tr || tr.isFolder) return null;
      const entry = {
        entryId: `cs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        trackId: String(tr.id || ""),
        title: String(tr.title || tr.name || "Untitled"),
        artist: String(tr.artist || ""),
        fullPath: String(tr.fullPath || tr.folderPath || ""),
        url: String(tr.url || (tr.id ? `/api/stream/${tr.id}` : "")),
        durationText: String(tr.durationText || "--:--"),
        hasVideo: Boolean(tr.hasVideo),
        memo: String(memo || tr.note || ""),
        autoCue1: Boolean(autoCue1),
      };
      cuesheetState.items.push(entry);
      persistCueSheet();
      if (entry.memo) syncTrackMetaMemo(entry.trackId, entry.memo, entry.autoCue1);
      renderCueSheetInternal();
      emitUi();
      notify(`[큐시트] "${entry.title}" 추가됨 (총 ${cuesheetState.items.length}곡)`);
      return entry;
    },

    removeAt(idx) {
      if (idx < 0 || idx >= cuesheetState.items.length) return;
      cuesheetState.items.splice(idx, 1);
      if (cuesheetState.currentIndex === idx) cuesheetState.currentIndex = -1;
      else if (cuesheetState.currentIndex > idx) cuesheetState.currentIndex -= 1;
      persistCueSheet();
      renderCueSheetInternal();
      emitUi();
    },

    move(idx, delta) {
      const next = idx + delta;
      if (idx < 0 || idx >= cuesheetState.items.length || next < 0 || next >= cuesheetState.items.length) return;
      const [moved] = cuesheetState.items.splice(idx, 1);
      cuesheetState.items.splice(next, 0, moved);
      if (cuesheetState.currentIndex === idx) cuesheetState.currentIndex = next;
      else if (cuesheetState.currentIndex === next) cuesheetState.currentIndex = idx;
      persistCueSheet();
      renderCueSheetInternal();
      emitUi();
    },

    updateMemo(idx, memo, rerender = true) {
      const item = cuesheetState.items[idx];
      if (!item) return;
      item.memo = String(memo ?? "");
      persistCueSheet();
      syncTrackMetaMemo(item.trackId, item.memo, item.autoCue1);
      if (rerender) renderCueSheetInternal();
    },

    toggleAutoCue1(idx) {
      const item = cuesheetState.items[idx];
      if (!item) return;
      item.autoCue1 = !item.autoCue1;
      persistCueSheet();
      syncTrackMetaMemo(item.trackId, item.memo, item.autoCue1);
      renderCueSheetInternal();
    },

    clearAll() {
      cuesheetState.items = [];
      cuesheetState.currentIndex = -1;
      persistCueSheet();
      renderCueSheetInternal();
      emitUi();
      notify("[큐시트] 목록을 모두 비웠습니다.");
    },

    async loadItemAt(idx, forcedDeckId = null) {
      const item = cuesheetState.items[idx];
      if (!item) return false;
      const allTracks = getPlayableTracks();
      const matched = allTracks.find((t) => t.id === item.trackId);
      const trackObj = matched || {
        id: item.trackId,
        title: item.title,
        artist: item.artist,
        url: item.url || (item.trackId ? `/api/stream/${item.trackId}` : ""),
        durationText: item.durationText,
        hasVideo: item.hasVideo,
        source: "local",
      };
      if (!trackObj.url && !trackObj.file) {
        notify(`[큐시트] "${item.title}" 스트림 경로를 찾을 수 없습니다.`);
        return false;
      }

      const targetDeck = forcedDeckId === "A" || forcedDeckId === "B"
        ? forcedDeckId
        : pickStandbyDeckId(cuesheetState.activeDeck);

      const ok = ctx.loadTrackToDeck ? await ctx.loadTrackToDeck(trackObj, targetDeck) : false;
      if (!ok) return false;

      cuesheetState.currentIndex = idx;
      cuesheetState.activeDeck = targetDeck;

      const deck = getDeck(targetDeck);
      let cueNote = "";
      if (item.autoCue1 && hasDeckAudio(deck)) {
        const cue1 = deck.hotCues?.[0];
        if (Number.isFinite(cue1) && cue1 !== null) {
          pauseDeckSafe(targetDeck);
          deck.seek(cue1);
          deck.cuePoint = cue1;
          cueNote = ` | Hot Cue 1 (${fmtTimeFloor(cue1)}) 자동 대기`;
        }
      }
      renderCueSheetInternal();
      emitUi();
      notify(`[큐시트 ${pad2(idx + 1)}] Deck ${targetDeck} 장전: ${item.title}${cueNote}${item.memo ? " | " + item.memo : ""}`);
      return true;
    },

    async loadNextToStandbyDeck() {
      if (!cuesheetState.items.length) {
        notify("큐시트가 비어 있습니다. 먼저 행사 곡을 담아주세요.");
        return false;
      }
      const nextIdx = cuesheetState.currentIndex + 1 < cuesheetState.items.length
        ? cuesheetState.currentIndex + 1
        : 0;
      return this.loadItemAt(nextIdx);
    },

    getState() {
      const idx = cuesheetState.currentIndex;
      const nextIdx = cuesheetState.items.length > 0
        ? (idx + 1 < cuesheetState.items.length ? idx + 1 : 0)
        : -1;
      return {
        items: cuesheetState.items,
        currentIndex: idx,
        activeDeck: cuesheetState.activeDeck,
        onAirItem: idx >= 0 ? cuesheetState.items[idx] || null : null,
        upNextItem: nextIdx >= 0 && nextIdx !== idx ? cuesheetState.items[nextIdx] || null : null,
      };
    },

    render(containerEl) {
      cuesheetHost = containerEl || null;
      renderCueSheetInternal();
    },
  };

  // ==========================================================================
  // SUB-CONTROLLER 3: danceBattle — [댄스배틀 30초 챌린지]
  // ==========================================================================
  const battleState = {
    active: false,
    round: 0,
    remainingSec: 25,
    totalSec: 25,
    countdownAirhornFired: false,
    currentDeck: "A",
    transitionMode: "backspin", // "backspin" | "echoFreeze"
    pool: [],
    poolCursor: 0,
    endTs: 0,
    timerId: null,
    handoffTimerId: null,
    advancing: false,
  };

  let battleBarRefs = null;

  function playSynthAirhornFallback() {
    const audioCtx = ensureAudioCtx();
    if (!audioCtx) return;
    const dest = getSfxDestination(audioCtx);
    const now = audioCtx.currentTime + 0.01;
    // Punchy 3-blast reggaeton/party airhorn synth fallback
    const bursts = [
      { at: 0, dur: 0.14 },
      { at: 0.17, dur: 0.14 },
      { at: 0.34, dur: 0.52 },
    ];
    bursts.forEach((b) => {
      const env = audioCtx.createGain();
      const flt = audioCtx.createBiquadFilter();
      flt.type = "bandpass";
      flt.frequency.setValueAtTime(1150, now + b.at);
      flt.Q.value = 1.4;
      env.gain.setValueAtTime(0.0001, now + b.at);
      env.gain.linearRampToValueAtTime(0.26, now + b.at + 0.015);
      env.gain.setValueAtTime(0.24, now + b.at + b.dur - 0.03);
      env.gain.exponentialRampToValueAtTime(0.0001, now + b.at + b.dur);
      [440, 554.37, 659.25].forEach((f, idx) => {
        const osc = audioCtx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(f * 0.96, now + b.at);
        osc.frequency.linearRampToValueAtTime(f, now + b.at + 0.04);
        osc.connect(flt);
        osc.start(now + b.at);
        osc.stop(now + b.at + b.dur + 0.03);
        if (idx === 0) {
          osc.onended = () => {
            try { flt.disconnect(); env.disconnect(); } catch {}
          };
        }
      });
      flt.connect(env);
      env.connect(dest);
    });
  }

  function fireBattleAirhorn() {
    if (ctx.playSfx) {
      try {
        ctx.playSfx("airhorn", battleState.currentDeck);
        return;
      } catch {}
    }
    playSynthAirhornFallback();
  }

  function seekToHighlightStart(deck) {
    if (!hasDeckAudio(deck)) return;
    const dur = deck.duration || 0;
    const cue1 = deck.hotCues?.[0];
    const pos = Number.isFinite(cue1) && cue1 !== null
      ? cue1
      : dur > 22
        ? Math.min(dur * 0.35, dur - battleState.totalSec - 2)
        : 0;
    deck.seek(Math.max(0, pos));
  }

  function nextBattleTrackFromPool() {
    if (!battleState.pool.length) return null;
    const tr = battleState.pool[battleState.poolCursor % battleState.pool.length];
    battleState.poolCursor = (battleState.poolCursor + 1) % battleState.pool.length;
    return tr;
  }

  async function preloadOppositeBattleDeck(activeDeckId) {
    const opp = activeDeckId === "A" ? "B" : "A";
    const tr = nextBattleTrackFromPool();
    if (!tr || !ctx.loadTrackToDeck) return;
    try {
      const ok = await ctx.loadTrackToDeck(tr, opp);
      if (ok) {
        pauseDeckSafe(opp);
        seekToHighlightStart(getDeck(opp));
      }
    } catch {}
  }

  function syncBattleBarUi() {
    if (!battleBarRefs) return;
    const { active, round, remainingSec, totalSec, transitionMode } = battleState;
    const timeText = fmtMmSs(remainingSec);
    battleBarRefs.badge.textContent = active ? `BATTLE ROUND ${round}` : "DANCE BATTLE";
    battleBarRefs.badge.classList.toggle("battle-on", active);
    battleBarRefs.clock.textContent = `ROUND ${Math.max(1, round)} - ${timeText}`;
    battleBarRefs.clock.classList.toggle("urgent", active && remainingSec <= 4);
    battleBarRefs.btnStart.textContent = active ? "진행 중" : `시작 (${totalSec}초)`;
    battleBarRefs.btnStart.classList.toggle("active", active);
    battleBarRefs.btnNext.disabled = !active;
    battleBarRefs.btnStop.disabled = !active;
    battleBarRefs.selSec.value = String(totalSec);
    battleBarRefs.selFx.value = transitionMode;
  }

  const danceBattle = {
    async start(totalSec = 25, options = {}) {
      const sec = Math.max(10, Math.min(60, Number(totalSec) || 25));
      battleState.totalSec = sec;
      if (options.transitionMode === "echoFreeze" || options.transitionMode === "backspin") {
        battleState.transitionMode = options.transitionMode;
      }
      const tracks = getPlayableTracks();
      const sel = ctx.getSelectedTrack?.();
      battleState.pool = tracks;
      battleState.poolCursor = sel ? Math.max(0, tracks.findIndex((t) => t.id === sel.id)) : 0;

      const dA = getDeck("A");
      const dB = getDeck("B");
      if (!battleState.pool.length && !hasDeckAudio(dA) && !hasDeckAudio(dB)) {
        notify("댄스배틀을 시작할 음악이 없습니다. 폴더를 열거나 덱에 곡을 올려주세요.");
        return false;
      }

      clearInterval(battleState.timerId);
      clearTimeout(battleState.handoffTimerId);
      battleState.active = true;
      battleState.round = 0;
      battleState.advancing = false;
      battleState.currentDeck = "B"; // so first nextRound switches cleanly to A

      await this.nextRound(true);
      battleState.timerId = setInterval(() => this.tick(), 250);
      syncBattleBarUi();
      emitUi();
      notify(`[댄스배틀 시작] 라운드당 ${sec}초 | 종료 4초 전 에어혼 자동 발사`);
      return true;
    },

    async nextRound(isFirst = false) {
      if (!battleState.active) return false;
      battleState.advancing = true;
      clearTimeout(battleState.handoffTimerId);

      const outgoingDeck = battleState.currentDeck;
      const incomingDeck = outgoingDeck === "A" ? "B" : "A";
      battleState.round += 1;
      battleState.countdownAirhornFired = false;
      battleState.remainingSec = battleState.totalSec;
      battleState.currentDeck = incomingDeck;

      if (!isFirst) {
        pauseDeckSafe(outgoingDeck);
      } else {
        pauseDeckSafe("A");
        pauseDeckSafe("B");
      }

      const targetDeckObj = getDeck(incomingDeck);
      // On first round (or if opposite deck wasn't preloaded yet), load from pool now
      if ((isFirst || !hasDeckAudio(targetDeckObj)) && battleState.pool.length && ctx.loadTrackToDeck) {
        const tr = nextBattleTrackFromPool();
        if (tr) await ctx.loadTrackToDeck(tr, incomingDeck);
      }

      const loadedDeck = getDeck(incomingDeck);
      seekToHighlightStart(loadedDeck);
      ctx.engine?.setCrossfader?.(incomingDeck === "A" ? 0 : 1);
      playDeckSafe(incomingDeck);

      battleState.endTs = performance.now() + battleState.totalSec * 1000;
      battleState.advancing = false;

      setBattleOverlay({
        active: true,
        round: battleState.round,
        timeText: fmtMmSs(battleState.totalSec),
        ratio: 1,
        urgent: false,
        subtitle: loadedDeck?.track?.title ? `DECK ${incomingDeck} | ${loadedDeck.track.title}` : `DECK ${incomingDeck} CHALLENGER`,
      });
      syncBattleBarUi();
      emitUi();

      // Silently preload next round onto opposite deck so 0s transition is instant
      if (battleState.pool.length > 1) {
        preloadOppositeBattleDeck(incomingDeck);
      }
      return true;
    },

    tick() {
      if (!battleState.active || battleState.advancing) return;
      const rem = Math.max(0, (battleState.endTs - performance.now()) / 1000);
      battleState.remainingSec = rem;
      const timeText = fmtMmSs(rem);
      const ratio = battleState.totalSec > 0 ? rem / battleState.totalSec : 0;
      const urgent = rem <= 4;

      if (rem <= 4 && !battleState.countdownAirhornFired) {
        battleState.countdownAirhornFired = true;
        fireBattleAirhorn();
        notify(`[댄스배틀 ROUND ${battleState.round}] 4초 남음! 다음 참가자 준비!`);
      }

      const curDeckObj = getDeck(battleState.currentDeck);
      setBattleOverlay({
        active: true,
        round: battleState.round,
        timeText,
        ratio,
        urgent,
        subtitle: urgent
          ? "교대 준비! NEXT CHALLENGER!"
          : curDeckObj?.track?.title
            ? `DECK ${battleState.currentDeck} | ${curDeckObj.track.title}`
            : `ROUND ${battleState.round} 진행 중`,
      });
      syncBattleBarUi();

      if (rem <= 0) {
        battleState.advancing = true;
        const outId = battleState.currentDeck;
        if (battleState.transitionMode === "echoFreeze") {
          if (ctx.triggerEchoFreeze) ctx.triggerEchoFreeze(outId);
          else getDeck(outId)?.triggerEchoFreeze?.() ?? pauseDeckSafe(outId);
        } else {
          if (ctx.triggerBackspin) ctx.triggerBackspin(outId);
          else getDeck(outId)?.triggerBackspin?.() ?? pauseDeckSafe(outId);
        }
        battleState.handoffTimerId = setTimeout(() => {
          if (battleState.active) this.nextRound(false);
        }, 560);
      }
    },

    stop() {
      clearInterval(battleState.timerId);
      clearTimeout(battleState.handoffTimerId);
      battleState.timerId = null;
      battleState.handoffTimerId = null;
      battleState.active = false;
      battleState.advancing = false;
      setBattleOverlay({ active: false });
      syncBattleBarUi();
      emitUi();
      notify("[댄스배틀 종료]");
    },

    setTransitionMode(mode) {
      if (mode === "backspin" || mode === "echoFreeze") {
        battleState.transitionMode = mode;
        syncBattleBarUi();
      }
    },

    setTotalSec(sec) {
      battleState.totalSec = Math.max(10, Math.min(60, Number(sec) || 25));
      if (!battleState.active) battleState.remainingSec = battleState.totalSec;
      syncBattleBarUi();
    },

    getState() {
      return {
        active: battleState.active,
        round: battleState.round,
        remainingSec: Math.round(battleState.remainingSec * 10) / 10,
        totalSec: battleState.totalSec,
        countdownAirhornFired: battleState.countdownAirhornFired,
        currentDeck: battleState.currentDeck,
        transitionMode: battleState.transitionMode,
      };
    },

    mountBattleBar(el) {
      if (!el) return;
      injectEventModesStyles();
      el.innerHTML = "";
      const root = document.createElement("div");
      root.className = "em-panel em-bar";

      const badge = document.createElement("span");
      badge.className = "em-badge";
      badge.textContent = "DANCE BATTLE";

      const clock = document.createElement("span");
      clock.className = "em-battle-clock";
      clock.textContent = `ROUND 1 - ${fmtMmSs(battleState.totalSec)}`;

      const selSec = document.createElement("select");
      selSec.className = "em-select";
      selSec.setAttribute("aria-label", "배틀 라운드 시간");
      [15, 20, 25, 30, 45].forEach((s) => {
        const opt = document.createElement("option");
        opt.value = String(s);
        opt.textContent = `${s}초`;
        if (s === battleState.totalSec) opt.selected = true;
        selSec.appendChild(opt);
      });
      selSec.addEventListener("change", (e) => danceBattle.setTotalSec(Number(e.target.value)));

      const selFx = document.createElement("select");
      selFx.className = "em-select";
      selFx.setAttribute("aria-label", "배틀 전환 효과");
      [
        { v: "backspin", t: "전환: BACKSPIN" },
        { v: "echoFreeze", t: "전환: ECHO FREEZE" },
      ].forEach((o) => {
        const opt = document.createElement("option");
        opt.value = o.v;
        opt.textContent = o.t;
        selFx.appendChild(opt);
      });
      selFx.addEventListener("change", (e) => danceBattle.setTransitionMode(e.target.value));

      const btnStart = document.createElement("button");
      btnStart.type = "button";
      btnStart.className = "em-btn accent-a";
      btnStart.textContent = `시작 (${battleState.totalSec}초)`;
      btnStart.addEventListener("click", () => {
        if (!battleState.active) danceBattle.start(Number(selSec.value), { transitionMode: selFx.value });
      });

      const btnNext = document.createElement("button");
      btnNext.type = "button";
      btnNext.className = "em-btn accent-cyan";
      btnNext.textContent = "다음 라운드";
      btnNext.addEventListener("click", () => danceBattle.nextRound(false));

      const btnStop = document.createElement("button");
      btnStop.type = "button";
      btnStop.className = "em-btn danger";
      btnStop.textContent = "종료";
      btnStop.addEventListener("click", () => danceBattle.stop());

      const spacer = document.createElement("span");
      spacer.className = "em-spacer";

      root.append(badge, clock, selSec, selFx, btnStart, btnNext, btnStop, spacer);
      el.appendChild(root);
      battleBarRefs = { root, badge, clock, selSec, selFx, btnStart, btnNext, btnStop };
      syncBattleBarUi();
    },
  };

  // ==========================================================================
  // SUB-CONTROLLERS 5, 6, 7: Console-First Party Mini-Apps
  //   - roulette   : Physical Hercules Jog-Wheel Prize Roulette
  //   - scoreboard : 2~4 Team Scoreboard + Lead Overtake Cheer SFX
  //   - timeBomb   : Fixed / Hidden Random Time Bomb + Heartbeat -> Explosion
  // ==========================================================================
  const PARTY_COLORS = ["#ff2e55", "#1da1ff", "#22c55e", "#f59e0b"];
  const WHEEL_COLORS = ["#ff2e55", "#1da1ff", "#22d3ee", "#f59e0b", "#22c55e", "#a855f7", "#ec4899", "#3b82f6"];
  const TWO_PI = Math.PI * 2;

  function pushPartyToTvAndWs(includeWs = true) {
    const st = getPartyState();
    getPopApi()?.setPartyOverlay?.(st);
    if (includeWs) {
      try { ctx.sendWs?.({ type: "party_state", state: st }); } catch {}
    }
  }

  function playWheelPegClick(speedNorm = 0.5) {
    const audioCtx = ensureAudioCtx();
    if (!audioCtx) return;
    const dest = getSfxDestination(audioCtx);
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const env = audioCtx.createGain();
    osc.type = "triangle";
    const baseHz = 980 + Math.min(1, Math.max(0, speedNorm)) * 680;
    osc.frequency.setValueAtTime(baseHz, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.022);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.22, now + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.026);
    osc.connect(env);
    env.connect(dest);
    osc.start(now);
    osc.stop(now + 0.03);
    osc.onended = () => { try { osc.disconnect(); env.disconnect(); } catch {} };
  }

  function playPartyFanfare() {
    if (ctx.playSfx) {
      try {
        ctx.playSfx("fanfare");
        return;
      } catch {}
    }
    const audioCtx = ensureAudioCtx();
    if (!audioCtx) return;
    const dest = getSfxDestination(audioCtx);
    const now = audioCtx.currentTime + 0.01;
    // Celebratory C-major brass/bell fanfare
    const seq = [
      { f: 523.25, at: 0.0, dur: 0.14 },
      { f: 659.25, at: 0.11, dur: 0.14 },
      { f: 783.99, at: 0.22, dur: 0.16 },
      { f: 1046.5, at: 0.34, dur: 0.65 },
      { f: 783.99, at: 0.34, dur: 0.65 },
      { f: 659.25, at: 0.34, dur: 0.65 },
    ];
    seq.forEach((n) => {
      const osc = audioCtx.createOscillator();
      const env = audioCtx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(n.f, now + n.at);
      env.gain.setValueAtTime(0.0001, now + n.at);
      env.gain.linearRampToValueAtTime(0.18, now + n.at + 0.015);
      env.gain.exponentialRampToValueAtTime(0.0001, now + n.at + n.dur);
      osc.connect(env);
      env.connect(dest);
      osc.start(now + n.at);
      osc.stop(now + n.at + n.dur + 0.03);
      osc.onended = () => { try { osc.disconnect(); env.disconnect(); } catch {} };
    });
  }

  function playLeadCheerSfx() {
    if (ctx.playSfx) {
      try {
        ctx.playSfx("crowd");
        return;
      } catch {}
    }
    playDingDong();
  }

  function playScoreBlip(positive = true) {
    const audioCtx = ensureAudioCtx();
    if (!audioCtx) return;
    const dest = getSfxDestination(audioCtx);
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const env = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(positive ? 740 : 320, now);
    osc.frequency.linearRampToValueAtTime(positive ? 980 : 250, now + 0.07);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.14, now + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
    osc.connect(env);
    env.connect(dest);
    osc.start(now);
    osc.stop(now + 0.1);
    osc.onended = () => { try { osc.disconnect(); env.disconnect(); } catch {} };
  }

  function playBombHeartbeat(urgency01 = 0) {
    const audioCtx = ensureAudioCtx();
    if (!audioCtx) return;
    const dest = getSfxDestination(audioCtx);
    const now = audioCtx.currentTime;
    const u = Math.max(0, Math.min(1, urgency01));
    // Double heartbeat thump (lub-dub)
    [0, 0.11 - u * 0.04].forEach((offset, idx) => {
      const osc = audioCtx.createOscillator();
      const env = audioCtx.createGain();
      osc.type = "sine";
      const f0 = (idx === 0 ? 92 : 76) + u * 36;
      osc.frequency.setValueAtTime(f0, now + offset);
      osc.frequency.exponentialRampToValueAtTime(34, now + offset + 0.12);
      env.gain.setValueAtTime(0.0001, now + offset);
      env.gain.linearRampToValueAtTime(0.26 + u * 0.12, now + offset + 0.01);
      env.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.13);
      osc.connect(env);
      env.connect(dest);
      osc.start(now + offset);
      osc.stop(now + offset + 0.15);
      osc.onended = () => { try { osc.disconnect(); env.disconnect(); } catch {} };
    });
  }

  function playBombExplosion() {
    if (ctx.playSfx) {
      try { ctx.playSfx("boom"); } catch {}
    }
    const audioCtx = ensureAudioCtx();
    if (!audioCtx) return;
    const dest = getSfxDestination(audioCtx);
    const now = audioCtx.currentTime;
    // Sub drop + filtered noise explosion blast
    const sub = audioCtx.createOscillator();
    const subEnv = audioCtx.createGain();
    sub.type = "sine";
    sub.frequency.setValueAtTime(135, now);
    sub.frequency.exponentialRampToValueAtTime(24, now + 0.95);
    subEnv.gain.setValueAtTime(0.0001, now);
    subEnv.gain.linearRampToValueAtTime(0.45, now + 0.015);
    subEnv.gain.exponentialRampToValueAtTime(0.0001, now + 1.05);
    sub.connect(subEnv);
    subEnv.connect(dest);
    sub.start(now);
    sub.stop(now + 1.08);
    sub.onended = () => { try { sub.disconnect(); subEnv.disconnect(); } catch {} };

    const noiseLen = Math.floor(audioCtx.sampleRate * 1.1);
    const buf = audioCtx.createBuffer(1, noiseLen, audioCtx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / noiseLen, 1.8);
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const lp = audioCtx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(1400, now);
    lp.frequency.exponentialRampToValueAtTime(180, now + 1.0);
    const nEnv = audioCtx.createGain();
    nEnv.gain.setValueAtTime(0.36, now);
    nEnv.gain.exponentialRampToValueAtTime(0.0001, now + 1.08);
    src.connect(lp);
    lp.connect(nEnv);
    nEnv.connect(dest);
    src.start(now);
    src.onended = () => { try { src.disconnect(); lp.disconnect(); nEnv.disconnect(); } catch {} };
  }

  // ---------- 5. roulette — [콘솔 물리 조그휠 추첨 룰렛] ----------
  const initSettings = ctx.getSettings?.() || {};
  const initRange = initSettings.rouletteRange || {};
  const rlState = {
    active: false,
    mode: Array.isArray(initSettings.rouletteNames) && initSettings.rouletteNames.length >= 2 ? "names" : "range",
    min: Number.isFinite(Number(initRange.min)) ? Math.max(0, Math.floor(Number(initRange.min))) : 1,
    max: Number.isFinite(Number(initRange.max)) ? Math.max(2, Math.floor(Number(initRange.max))) : 50,
    names: Array.isArray(initSettings.rouletteNames) ? initSettings.rouletteNames.map(String).filter(Boolean).slice(0, 100) : [],
    angle: 0,
    velocity: 0,
    spinning: false,
    braking: false,
    winner: "",
    winnerIndex: -1,
    history: [],
    lastSliceIdx: -1,
    lastClickTs: 0,
    lastFrameTs: 0,
    lastTvPushTs: 0,
    rafId: null,
  };
  let rlRefs = null;

  function getRouletteEntries() {
    if (rlState.mode === "names" && rlState.names.length >= 2) {
      return rlState.names.slice(0, 100);
    }
    const lo = Math.min(rlState.min, rlState.max);
    const hi = Math.max(lo + 1, Math.min(lo + 199, Math.max(rlState.min, rlState.max)));
    const out = [];
    for (let i = lo; i <= hi; i++) out.push(String(i));
    return out;
  }

  function getRouletteSliceIndex(angle, count) {
    if (!count) return -1;
    const step = TWO_PI / count;
    const rel = (((-Math.PI / 2 - angle) % TWO_PI) + TWO_PI) % TWO_PI;
    return Math.floor(rel / step) % count;
  }

  function drawMiniRouletteCanvas() {
    if (!rlRefs || !rlRefs.canvas) return;
    const c = rlRefs.canvas;
    const g = c.getContext?.("2d");
    if (!g) return;
    const w = c.width;
    const h = c.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const r = Math.min(cx, cy) - 4;
    g.clearRect(0, 0, w, h);
    const entries = getRouletteEntries();
    const n = entries.length;
    const step = TWO_PI / n;
    for (let i = 0; i < n; i++) {
      const a0 = rlState.angle + i * step;
      const a1 = a0 + step;
      g.beginPath();
      g.moveTo(cx, cy);
      g.arc(cx, cy, r, a0, a1);
      g.closePath();
      g.fillStyle = !rlState.spinning && i === rlState.winnerIndex ? "#fde68a" : WHEEL_COLORS[i % WHEEL_COLORS.length];
      g.fill();
      g.strokeStyle = "#080c15";
      g.lineWidth = n > 40 ? 0.6 : 1;
      g.stroke();
    }
    g.beginPath();
    g.arc(cx, cy, 16, 0, TWO_PI);
    g.fillStyle = "#0a0e17";
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = rlState.active ? "#f59e0b" : "#334155";
    g.stroke();
  }

  function syncRouletteUi() {
    if (!rlRefs) return;
    drawMiniRouletteCanvas();
    rlRefs.btnToggle.classList.toggle("active", rlState.active);
    rlRefs.btnToggle.textContent = rlState.active ? "조그휠 룰렛: ON" : "조그휠 룰렛: OFF";
    rlRefs.winnerBox.textContent = rlState.spinning
      ? (rlState.braking ? "브레이크 감속 중..." : "회전 중...")
      : rlState.winner
        ? `[당첨] ${rlState.winner}`
        : "조그휠을 돌리거나 [돌리기] 클릭";
    rlRefs.modeRangeBtn.classList.toggle("active", rlState.mode === "range");
    rlRefs.modeNamesBtn.classList.toggle("active", rlState.mode === "names");
    rlRefs.rangeRow.hidden = rlState.mode !== "range";
    rlRefs.namesRow.hidden = rlState.mode !== "names";
    rlRefs.histWrap.innerHTML = "";
    if (!rlState.history.length) {
      const s = document.createElement("span");
      s.style.color = "#64748b";
      s.textContent = "당첨 기록 없음";
      rlRefs.histWrap.appendChild(s);
    } else {
      rlState.history.slice(0, 8).forEach((w, idx) => {
        const chip = document.createElement("span");
        chip.className = "em-rl-chip";
        chip.textContent = `${idx + 1}. ${w}`;
        rlRefs.histWrap.appendChild(chip);
      });
    }
  }

  function stopRouletteLoop() {
    if (rlState.rafId !== null) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rlState.rafId);
      else clearTimeout(rlState.rafId);
      rlState.rafId = null;
    }
  }

  function scheduleRouletteFrame() {
    if (rlState.rafId !== null) return;
    const stepFn = (ts) => {
      rlState.rafId = null;
      stepRoulettePhysics(typeof ts === "number" ? ts : performance.now());
    };
    if (typeof requestAnimationFrame === "function") {
      rlState.rafId = requestAnimationFrame(stepFn);
    } else {
      rlState.rafId = setTimeout(() => stepFn(performance.now()), 33);
    }
  }

  function stepRoulettePhysics(nowTs) {
    if (!rlState.spinning) return;
    if (!rlState.lastFrameTs) rlState.lastFrameTs = nowTs;
    const elapsedMs = nowTs - rlState.lastFrameTs;
    // Cap wheel physics visual repaint at ~30 FPS for low-spec laptops
    if (elapsedMs < 30 && typeof requestAnimationFrame === "function") {
      scheduleRouletteFrame();
      return;
    }
    const dt = Math.min(0.08, Math.max(0.01, elapsedMs / 1000));
    rlState.lastFrameTs = nowTs;

    rlState.angle = (rlState.angle + rlState.velocity * dt) % TWO_PI;
    const frictionBase = rlState.braking ? 0.05 : 0.42;
    rlState.velocity *= Math.pow(frictionBase, dt);

    const entries = getRouletteEntries();
    const sliceIdx = getRouletteSliceIndex(rlState.angle, entries.length);
    if (sliceIdx !== rlState.lastSliceIdx) {
      rlState.lastSliceIdx = sliceIdx;
      if (nowTs - rlState.lastClickTs >= 34) {
        rlState.lastClickTs = nowTs;
        playWheelPegClick(Math.abs(rlState.velocity) / 28);
      }
    }

    if (Math.abs(rlState.velocity) < 0.08) {
      rlState.velocity = 0;
      rlState.spinning = false;
      rlState.braking = false;
      rlState.winnerIndex = sliceIdx;
      rlState.winner = entries[sliceIdx] || "";
      if (rlState.winner) {
        rlState.history.unshift(rlState.winner);
        if (rlState.history.length > 20) rlState.history.length = 20;
        playPartyFanfare();
        triggerCelebration("winner", `[당첨] ${rlState.winner}`);
        notify(`[조그 룰렛 당첨] ${rlState.winner}!!`);
      }
      syncRouletteUi();
      pushPartyToTvAndWs(true);
      emitUi();
      return;
    }

    drawMiniRouletteCanvas();
    if (nowTs - rlState.lastTvPushTs >= 42) {
      rlState.lastTvPushTs = nowTs;
      pushPartyToTvAndWs(false);
    }
    scheduleRouletteFrame();
  }

  const roulette = {
    loadFromSettings(settings) {
      const s = settings || ctx.getSettings?.() || {};
      const r = s.rouletteRange || {};
      if (Number.isFinite(Number(r.min))) rlState.min = Math.max(0, Math.floor(Number(r.min)));
      if (Number.isFinite(Number(r.max))) rlState.max = Math.max(rlState.min + 1, Math.floor(Number(r.max)));
      if (Array.isArray(s.rouletteNames)) {
        rlState.names = s.rouletteNames.map(String).filter(Boolean).slice(0, 100);
        if (rlState.names.length >= 2) rlState.mode = "names";
      }
      syncRouletteUi();
    },

    toggle(force) {
      const next = force !== undefined ? Boolean(force) : !rlState.active;
      rlState.active = next;
      if (!next) {
        stopRouletteLoop();
        rlState.spinning = false;
        rlState.velocity = 0;
        rlState.braking = false;
      }
      syncRouletteUi();
      pushPartyToTvAndWs(true);
      emitUi();
      notify(next ? "[조그 룰렛 ON] 콘솔 조그휠을 돌리면 추첨 룰렛이 회전합니다!" : "[조그 룰렛 OFF] 조그휠이 DJ 제어로 복귀했습니다.");
      return rlState.active;
    },

    isActive() {
      return rlState.active;
    },

    setConfig({ mode, min, max, names } = {}) {
      if (mode === "range" || mode === "names") rlState.mode = mode;
      if (min !== undefined && Number.isFinite(Number(min))) rlState.min = Math.max(0, Math.floor(Number(min)));
      if (max !== undefined && Number.isFinite(Number(max))) rlState.max = Math.max(rlState.min + 1, Math.floor(Number(max)));
      if (Array.isArray(names)) {
        rlState.names = names.map((s) => String(s).trim()).filter(Boolean).slice(0, 100);
      } else if (typeof names === "string") {
        rlState.names = names.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean).slice(0, 100);
      }
      try {
        ctx.saveSettings?.({
          rouletteRange: { min: rlState.min, max: rlState.max },
          rouletteNames: rlState.names,
        });
      } catch {}
      rlState.winner = "";
      rlState.winnerIndex = -1;
      syncRouletteUi();
      if (rlState.active) pushPartyToTvAndWs(true);
    },

    spinByJog(delta) {
      const d = Number(delta) || 0;
      if (!d) return;
      if (!rlState.active) rlState.active = true;
      const clamped = Math.max(-36, Math.min(36, d));
      const impulse = clamped * 0.48 + Math.sign(clamped) * 1.4;
      rlState.velocity = Math.max(-38, Math.min(38, rlState.velocity + impulse));
      rlState.winner = "";
      rlState.winnerIndex = -1;
      if (!rlState.spinning) {
        rlState.spinning = true;
        rlState.lastFrameTs = performance.now();
        syncRouletteUi();
        pushPartyToTvAndWs(true);
        scheduleRouletteFrame();
      }
    },

    brakeByJogTouch(pressed) {
      rlState.braking = Boolean(pressed);
      if (rlState.spinning) syncRouletteUi();
    },

    spinButton() {
      if (!rlState.active) rlState.active = true;
      const dir = Math.random() < 0.5 ? 1 : -1;
      rlState.velocity = dir * (20 + Math.random() * 14);
      rlState.braking = false;
      rlState.winner = "";
      rlState.winnerIndex = -1;
      rlState.spinning = true;
      rlState.lastFrameTs = performance.now();
      syncRouletteUi();
      pushPartyToTvAndWs(true);
      scheduleRouletteFrame();
    },

    clearHistory() {
      rlState.history = [];
      syncRouletteUi();
    },

    getState() {
      return {
        active: rlState.active,
        mode: rlState.mode,
        min: rlState.min,
        max: rlState.max,
        names: rlState.names,
        entries: getRouletteEntries(),
        angle: rlState.angle,
        spinning: rlState.spinning,
        braking: rlState.braking,
        winner: rlState.winner,
        winnerIndex: rlState.winnerIndex,
        history: [...rlState.history],
      };
    },

    mountRoulettePanel(el) {
      if (!el) return;
      injectEventModesStyles();
      el.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = "em-panel em-rl-wrap";

      const wheelBox = document.createElement("div");
      wheelBox.className = "em-rl-wheel-box";
      const canvas = document.createElement("canvas");
      canvas.className = "em-rl-canvas";
      canvas.width = 156;
      canvas.height = 156;
      const pointer = document.createElement("div");
      pointer.className = "em-rl-pointer";
      wheelBox.append(canvas, pointer);

      const controls = document.createElement("div");
      controls.className = "em-rl-controls";

      const row1 = document.createElement("div");
      row1.className = "em-rl-row";
      const btnToggle = document.createElement("button");
      btnToggle.type = "button";
      btnToggle.className = "em-btn accent-amber";
      btnToggle.addEventListener("click", () => roulette.toggle());

      const btnSpin = document.createElement("button");
      btnSpin.type = "button";
      btnSpin.className = "em-btn accent-a";
      btnSpin.textContent = "돌리기";
      btnSpin.addEventListener("click", () => roulette.spinButton());

      const btnTv = document.createElement("button");
      btnTv.type = "button";
      btnTv.className = "em-btn";
      btnTv.textContent = "TV 열기";
      btnTv.addEventListener("click", () => {
        ctx.openVjPopout?.();
        setTimeout(syncAllToPopout, 120);
      });

      const winnerBox = document.createElement("span");
      winnerBox.className = "em-rl-winner";
      row1.append(btnToggle, btnSpin, btnTv, winnerBox);

      const row2 = document.createElement("div");
      row2.className = "em-rl-row";
      const modeRangeBtn = document.createElement("button");
      modeRangeBtn.type = "button";
      modeRangeBtn.className = "em-btn mini";
      modeRangeBtn.textContent = "번호 범위";
      modeRangeBtn.addEventListener("click", () => roulette.setConfig({ mode: "range" }));

      const modeNamesBtn = document.createElement("button");
      modeNamesBtn.type = "button";
      modeNamesBtn.className = "em-btn mini";
      modeNamesBtn.textContent = "참가자 명단";
      modeNamesBtn.addEventListener("click", () => roulette.setConfig({ mode: "names" }));

      const rangeRow = document.createElement("div");
      rangeRow.className = "em-rl-row";
      const inMin = document.createElement("input");
      inMin.type = "number";
      inMin.className = "em-input";
      inMin.style.width = "60px";
      inMin.value = String(rlState.min);
      inMin.setAttribute("aria-label", "최소 번호");
      const dash = document.createElement("span");
      dash.textContent = "~";
      const inMax = document.createElement("input");
      inMax.type = "number";
      inMax.className = "em-input";
      inMax.style.width = "66px";
      inMax.value = String(rlState.max);
      inMax.setAttribute("aria-label", "최대 번호");
      const applyRange = () => roulette.setConfig({ mode: "range", min: Number(inMin.value), max: Number(inMax.value) });
      inMin.addEventListener("change", applyRange);
      inMax.addEventListener("change", applyRange);
      rangeRow.append(inMin, dash, inMax);
      [30, 50, 100].forEach((cap) => {
        const pb = document.createElement("button");
        pb.type = "button";
        pb.className = "em-btn mini";
        pb.textContent = `1~${cap}`;
        pb.addEventListener("click", () => {
          inMin.value = "1";
          inMax.value = String(cap);
          roulette.setConfig({ mode: "range", min: 1, max: cap });
        });
        rangeRow.appendChild(pb);
      });
      row2.append(modeRangeBtn, modeNamesBtn, rangeRow);

      const namesRow = document.createElement("div");
      namesRow.className = "em-rl-row";
      const namesArea = document.createElement("textarea");
      namesArea.className = "em-rl-names";
      namesArea.placeholder = "쉼표 또는 줄바꿈으로 참가자 이름 입력 (예: 홍길동, 김철수, 이영희, 박민수)";
      namesArea.value = rlState.names.join(", ");
      namesArea.addEventListener("change", () => roulette.setConfig({ mode: "names", names: namesArea.value }));
      namesRow.appendChild(namesArea);

      const histRow = document.createElement("div");
      histRow.className = "em-rl-row";
      const histLbl = document.createElement("span");
      histLbl.className = "em-badge";
      histLbl.textContent = "당첨 기록";
      const histWrap = document.createElement("div");
      histWrap.className = "em-rl-hist";
      const btnClearHist = document.createElement("button");
      btnClearHist.type = "button";
      btnClearHist.className = "em-btn mini";
      btnClearHist.textContent = "초기화";
      btnClearHist.addEventListener("click", () => roulette.clearHistory());
      histRow.append(histLbl, histWrap, btnClearHist);

      controls.append(row1, row2, namesRow, histRow);
      wrap.append(wheelBox, controls);
      el.appendChild(wrap);
      rlRefs = { canvas, btnToggle, winnerBox, modeRangeBtn, modeNamesBtn, rangeRow, namesRow, histWrap };
      syncRouletteUi();
    },
  };

  // ---------- 6. scoreboard — [팀 대결 점수판] ----------
  const initTeams = Array.isArray(initSettings.scoreboard) && initSettings.scoreboard.length >= 2
    ? initSettings.scoreboard.slice(0, 4).map((t, i) => ({
        name: String(t?.name || `${String.fromCharCode(65 + i)}팀`).slice(0, 20),
        score: Number.isFinite(Number(t?.score)) ? Math.floor(Number(t.score)) : 0,
        color: PARTY_COLORS[i % PARTY_COLORS.length],
      }))
    : [
        { name: "A팀", score: 0, color: PARTY_COLORS[0] },
        { name: "B팀", score: 0, color: PARTY_COLORS[1] },
      ];

  const sbState = {
    teams: initTeams,
    tvVisible: false,
    lastLeaderIdx: -1,
  };
  let sbHost = null;

  function computeSoloLeaderIdx() {
    let max = -Infinity;
    let idx = -1;
    let ties = 0;
    sbState.teams.forEach((t, i) => {
      if (t.score > max) { max = t.score; idx = i; ties = 1; }
      else if (t.score === max) { ties += 1; }
    });
    return ties === 1 && max > 0 ? idx : -1;
  }
  sbState.lastLeaderIdx = computeSoloLeaderIdx();

  function persistScoreboard() {
    try {
      ctx.saveSettings?.({
        scoreboard: sbState.teams.map((t) => ({ name: t.name, score: t.score })),
      });
    } catch {}
  }

  function renderScoreboardInternal() {
    if (!sbHost) return;
    injectEventModesStyles();
    sbHost.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "em-panel em-sb-wrap";

    const head = document.createElement("div");
    head.className = "em-sb-head";
    const badge = document.createElement("span");
    badge.className = "em-badge";
    badge.textContent = `팀 대결 점수판 (${sbState.teams.length}팀)`;

    const btnTv = document.createElement("button");
    btnTv.type = "button";
    btnTv.className = "em-btn accent-cyan" + (sbState.tvVisible ? " active" : "");
    btnTv.textContent = sbState.tvVisible ? "TV 점수판: ON" : "TV 점수판: OFF";
    btnTv.addEventListener("click", () => scoreboard.toggleTvOverlay());

    const btnAddTeam = document.createElement("button");
    btnAddTeam.type = "button";
    btnAddTeam.className = "em-btn mini";
    btnAddTeam.textContent = "+ 팀 추가";
    btnAddTeam.disabled = sbState.teams.length >= 4;
    btnAddTeam.addEventListener("click", () => scoreboard.addTeam());

    const btnRemTeam = document.createElement("button");
    btnRemTeam.type = "button";
    btnRemTeam.className = "em-btn mini";
    btnRemTeam.textContent = "- 팀 제거";
    btnRemTeam.disabled = sbState.teams.length <= 2;
    btnRemTeam.addEventListener("click", () => scoreboard.removeTeam());

    const btnReset = document.createElement("button");
    btnReset.type = "button";
    btnReset.className = "em-btn mini danger";
    btnReset.textContent = "점수 초기화";
    btnReset.addEventListener("click", () => scoreboard.resetScores());

    const spacer = document.createElement("span");
    spacer.className = "em-spacer";
    head.append(badge, btnTv, spacer, btnAddTeam, btnRemTeam, btnReset);

    const grid = document.createElement("div");
    grid.className = "em-sb-grid";
    const leaderIdx = computeSoloLeaderIdx();

    sbState.teams.forEach((team, idx) => {
      const card = document.createElement("div");
      card.className = "em-sb-card" + (idx === leaderIdx ? " is-lead" : "");
      card.style.setProperty("--team-color", team.color);

      const top = document.createElement("div");
      top.className = "em-sb-top";
      const nameIn = document.createElement("input");
      nameIn.type = "text";
      nameIn.className = "em-input em-sb-name";
      nameIn.maxLength = 20;
      nameIn.value = team.name;
      nameIn.setAttribute("aria-label", `팀 ${idx + 1} 이름`);
      nameIn.addEventListener("change", (e) => scoreboard.setTeamName(idx, e.target.value));
      top.appendChild(nameIn);
      if (idx === leaderIdx) {
        const lTag = document.createElement("span");
        lTag.className = "em-badge quiz-on";
        lTag.textContent = "LEAD";
        top.appendChild(lTag);
      }

      const sc = document.createElement("div");
      sc.className = "em-sb-score";
      sc.textContent = String(team.score);

      const btns = document.createElement("div");
      btns.className = "em-sb-btns";
      [
        { d: -10, lbl: "-10", cls: "em-btn mini" },
        { d: 10, lbl: "+10", cls: "em-btn mini accent-green" },
        { d: 50, lbl: "+50", cls: "em-btn mini accent-amber" },
      ].forEach((b) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = b.cls;
        btn.textContent = b.lbl;
        btn.addEventListener("click", () => scoreboard.addScore(idx, b.d));
        btns.appendChild(btn);
      });

      card.append(top, sc, btns);
      grid.appendChild(card);
    });

    wrap.append(head, grid);
    sbHost.appendChild(wrap);
  }

  const scoreboard = {
    loadFromSettings(settings) {
      const s = settings || ctx.getSettings?.() || {};
      if (Array.isArray(s.scoreboard) && s.scoreboard.length >= 2) {
        sbState.teams = s.scoreboard.slice(0, 4).map((t, i) => ({
          name: String(t?.name || `${String.fromCharCode(65 + i)}팀`).slice(0, 20),
          score: Number.isFinite(Number(t?.score)) ? Math.floor(Number(t.score)) : 0,
          color: PARTY_COLORS[i % PARTY_COLORS.length],
        }));
        sbState.lastLeaderIdx = computeSoloLeaderIdx();
        renderScoreboardInternal();
      }
    },

    addScore(teamIdx, delta) {
      const idx = Number(teamIdx);
      const d = Math.trunc(Number(delta) || 0);
      if (!sbState.teams[idx] || !d) return;
      const prevLeader = sbState.lastLeaderIdx;
      sbState.teams[idx].score = Math.max(-9999, Math.min(99999, sbState.teams[idx].score + d));
      const newLeader = computeSoloLeaderIdx();
      sbState.lastLeaderIdx = newLeader;
      if (newLeader !== -1 && newLeader !== prevLeader && d > 0) {
        playLeadCheerSfx();
        triggerCelebration("celebrate", `${sbState.teams[newLeader].name} 선두 역전!`);
        notify(`[점수판 역전!] ${sbState.teams[newLeader].name} 선두 (${sbState.teams[newLeader].score}점)!`);
      } else {
        playScoreBlip(d > 0);
      }
      persistScoreboard();
      renderScoreboardInternal();
      pushPartyToTvAndWs(true);
      emitUi();
    },

    setTeamName(teamIdx, name) {
      const t = sbState.teams[teamIdx];
      if (!t) return;
      t.name = String(name || "").trim().slice(0, 20) || `${String.fromCharCode(65 + teamIdx)}팀`;
      persistScoreboard();
      pushPartyToTvAndWs(true);
    },

    addTeam() {
      if (sbState.teams.length >= 4) return;
      const i = sbState.teams.length;
      sbState.teams.push({ name: `${String.fromCharCode(65 + i)}팀`, score: 0, color: PARTY_COLORS[i % PARTY_COLORS.length] });
      persistScoreboard();
      renderScoreboardInternal();
      pushPartyToTvAndWs(true);
    },

    removeTeam() {
      if (sbState.teams.length <= 2) return;
      sbState.teams.pop();
      sbState.lastLeaderIdx = computeSoloLeaderIdx();
      persistScoreboard();
      renderScoreboardInternal();
      pushPartyToTvAndWs(true);
    },

    resetScores() {
      sbState.teams.forEach((t) => { t.score = 0; });
      sbState.lastLeaderIdx = -1;
      persistScoreboard();
      renderScoreboardInternal();
      pushPartyToTvAndWs(true);
      emitUi();
      notify("[점수판] 모든 팀 점수를 초기화했습니다.");
    },

    toggleTvOverlay(force) {
      sbState.tvVisible = force !== undefined ? Boolean(force) : !sbState.tvVisible;
      renderScoreboardInternal();
      pushPartyToTvAndWs(true);
      emitUi();
      notify(sbState.tvVisible ? "[TV 점수판 ON] 대기화면에 팀 점수를 표시합니다." : "[TV 점수판 OFF]");
      return sbState.tvVisible;
    },

    isTvVisible() {
      return sbState.tvVisible;
    },

    getState() {
      return {
        teams: sbState.teams.map((t) => ({ ...t })),
        tvVisible: sbState.tvVisible,
        leaderIndex: computeSoloLeaderIdx(),
      };
    },

    mountScoreboardPanel(el) {
      sbHost = el || null;
      renderScoreboardInternal();
    },
  };

  // ---------- 7. timeBomb — [시한폭탄 타이머 게임] ----------
  const bombState = {
    active: false,
    exploded: false,
    hiddenMode: false,
    totalSec: 30,
    remainingSec: 30,
    endTs: 0,
    tickTimerId: null,
    beatTimerId: null,
    explodeResetTimerId: null,
  };
  let bombRefs = null;

  function syncBombUi() {
    if (!bombRefs) return;
    bombRefs.wrap.classList.toggle("exploded", bombState.exploded);
    bombRefs.badge.classList.toggle("battle-on", bombState.active || bombState.exploded);
    bombRefs.badge.textContent = bombState.exploded
      ? "BOOM!"
      : bombState.active
        ? (bombState.hiddenMode ? "BOMB (숨김)" : "BOMB 작동 중")
        : "시한폭탄";
    bombRefs.clock.classList.toggle("urgent", bombState.active && bombState.remainingSec <= 6);
    bombRefs.clock.classList.toggle("boom", bombState.exploded);
    bombRefs.clock.textContent = bombState.exploded
      ? "BOOM!"
      : bombState.active && bombState.hiddenMode
        ? "??:??"
        : fmtMmSs(bombState.remainingSec);
    bombRefs.btnToggle.textContent = bombState.active || bombState.exploded ? "중지" : "폭탄 시작";
    bombRefs.btnToggle.classList.toggle("active", bombState.active);
    bombRefs.btnHidden.classList.toggle("active", bombState.hiddenMode);
  }

  function scheduleNextBombHeartbeat() {
    clearTimeout(bombState.beatTimerId);
    if (!bombState.active) return;
    const rem = Math.max(0, (bombState.endTs - performance.now()) / 1000);
    if (rem <= 0.15) return;
    const progress = bombState.totalSec > 0 ? 1 - rem / bombState.totalSec : 1;
    const urgency = Math.max(progress, rem <= 6 ? 1 - rem / 6 : 0);
    playBombHeartbeat(urgency);
    const intervalMs = Math.round(920 - urgency * 740);
    bombState.beatTimerId = setTimeout(scheduleNextBombHeartbeat, Math.max(165, intervalMs));
  }

  function bombTick() {
    if (!bombState.active) return;
    const rem = Math.max(0, (bombState.endTs - performance.now()) / 1000);
    bombState.remainingSec = rem;
    if (rem <= 0) {
      clearInterval(bombState.tickTimerId);
      clearTimeout(bombState.beatTimerId);
      bombState.tickTimerId = null;
      bombState.beatTimerId = null;
      bombState.active = false;
      bombState.exploded = true;
      bombState.remainingSec = 0;
      playBombExplosion();
      triggerCelebration("explosion", "BOOM! 시간 종료!");
      syncBombUi();
      pushPartyToTvAndWs(true);
      emitUi();
      notify("[시한폭탄 BOOM!] 시간 종료!");
      clearTimeout(bombState.explodeResetTimerId);
      bombState.explodeResetTimerId = setTimeout(() => {
        if (bombState.exploded && !bombState.active) {
          bombState.exploded = false;
          bombState.remainingSec = bombState.totalSec;
          syncBombUi();
          pushPartyToTvAndWs(true);
        }
      }, 5000);
      return;
    }
    syncBombUi();
    pushPartyToTvAndWs(false);
  }

  const timeBomb = {
    start(sec = 30, hiddenMode = undefined) {
      clearInterval(bombState.tickTimerId);
      clearTimeout(bombState.beatTimerId);
      clearTimeout(bombState.explodeResetTimerId);
      let durSec;
      if (sec === "random") {
        durSec = 12 + Math.floor(Math.random() * 37); // 12..48s random
        bombState.hiddenMode = hiddenMode !== undefined ? Boolean(hiddenMode) : true;
      } else {
        durSec = Math.max(5, Math.min(120, Number(sec) || 30));
        if (hiddenMode !== undefined) bombState.hiddenMode = Boolean(hiddenMode);
      }
      bombState.totalSec = durSec;
      bombState.remainingSec = durSec;
      bombState.active = true;
      bombState.exploded = false;
      bombState.endTs = performance.now() + durSec * 1000;
      bombState.tickTimerId = setInterval(bombTick, 200);
      scheduleNextBombHeartbeat();
      syncBombUi();
      pushPartyToTvAndWs(true);
      emitUi();
      notify(bombState.hiddenMode ? "[시한폭탄 시작] 랜덤/숨김 카운트다운 작동!" : `[시한폭탄 시작] ${durSec}초 카운트다운!`);
      return true;
    },

    stop() {
      clearInterval(bombState.tickTimerId);
      clearTimeout(bombState.beatTimerId);
      clearTimeout(bombState.explodeResetTimerId);
      bombState.tickTimerId = null;
      bombState.beatTimerId = null;
      bombState.explodeResetTimerId = null;
      bombState.active = false;
      bombState.exploded = false;
      bombState.remainingSec = bombState.totalSec;
      syncBombUi();
      pushPartyToTvAndWs(true);
      emitUi();
      notify("[시한폭탄 중지]");
    },

    toggle(sec, hiddenMode) {
      if (bombState.active || bombState.exploded) {
        this.stop();
        return false;
      }
      return this.start(sec ?? bombState.totalSec, hiddenMode);
    },

    getState() {
      return {
        active: bombState.active,
        exploded: bombState.exploded,
        hiddenMode: bombState.hiddenMode,
        totalSec: bombState.totalSec,
        remainingSec: Math.round(bombState.remainingSec * 10) / 10,
        timeText: fmtMmSs(bombState.remainingSec),
        urgent: bombState.active && bombState.remainingSec <= 6,
      };
    },

    mountBombPanel(el) {
      if (!el) return;
      injectEventModesStyles();
      el.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = "em-panel em-bomb-wrap";

      const badge = document.createElement("span");
      badge.className = "em-badge";
      badge.textContent = "시한폭탄";

      const clock = document.createElement("span");
      clock.className = "em-bomb-clock";
      clock.textContent = fmtMmSs(bombState.totalSec);

      const selSec = document.createElement("select");
      selSec.className = "em-select";
      selSec.setAttribute("aria-label", "시한폭탄 시간");
      [
        { v: "15", t: "15초" },
        { v: "20", t: "20초" },
        { v: "30", t: "30초" },
        { v: "45", t: "45초" },
        { v: "60", t: "60초" },
        { v: "random", t: "랜덤 (12~48초)" },
      ].forEach((o) => {
        const opt = document.createElement("option");
        opt.value = o.v;
        opt.textContent = o.t;
        if (o.v === String(bombState.totalSec)) opt.selected = true;
        selSec.appendChild(opt);
      });

      const btnHidden = document.createElement("button");
      btnHidden.type = "button";
      btnHidden.className = "em-btn mini accent-amber";
      btnHidden.textContent = "시간 숨김";
      btnHidden.title = "남은 초를 ??:?? 로 숨겨 긴장감 극대화";
      btnHidden.addEventListener("click", () => {
        bombState.hiddenMode = !bombState.hiddenMode;
        syncBombUi();
        if (bombState.active) pushPartyToTvAndWs(true);
      });

      const btnToggle = document.createElement("button");
      btnToggle.type = "button";
      btnToggle.className = "em-btn accent-a";
      btnToggle.textContent = "폭탄 시작";
      btnToggle.addEventListener("click", () => {
        if (bombState.active || bombState.exploded) timeBomb.stop();
        else timeBomb.start(selSec.value === "random" ? "random" : Number(selSec.value), bombState.hiddenMode);
      });

      wrap.append(badge, clock, selSec, btnHidden, btnToggle);
      el.appendChild(wrap);
      bombRefs = { wrap, badge, clock, selSec, btnHidden, btnToggle };
      syncBombUi();
    },
  };

  function getPartyState() {
    return {
      roulette: roulette.getState(),
      scoreboard: scoreboard.getState(),
      bomb: timeBomb.getState(),
    };
  }
  getPartyStateRef = getPartyState;

  // ==================== UNIFIED REMOTE COMMAND ROUTER ====================
  async function handleRemoteCommand(cmd, payload = {}) {
    switch (cmd) {
      case "quiz_toggle":
        quiz.toggle(payload.force);
        return true;
      case "quiz_random":
        await quiz.pickRandom();
        return true;
      case "quiz_snippet":
        await quiz.playSnippet(payload.seconds ?? payload.mode ?? 3);
        return true;
      case "quiz_ding":
        quiz.playDingDong();
        return true;
      case "quiz_buzz":
        quiz.playBuzzer();
        return true;
      case "quiz_reveal":
        quiz.revealAnswer();
        return true;
      case "quiz_set_folder":
        quiz.setFolder(payload.folderPath ?? payload.path ?? "", { save: true, notifyUser: false });
        return true;
      case "battle_start":
        await danceBattle.start(payload.totalSec ?? 25, payload);
        return true;
      case "battle_next":
        await danceBattle.nextRound(false);
        return true;
      case "battle_stop":
        danceBattle.stop();
        return true;
      case "cuesheet_next":
        await cuesheet.loadNextToStandbyDeck();
        return true;
      case "cuesheet_load":
        await cuesheet.loadItemAt(Number(payload.index ?? 0), payload.deck || null);
        return true;
      case "vj_banner":
        setBanner(payload);
        return true;
      case "vj_clear_banner":
        clearBanner();
        return true;
      case "vj_qr_toggle":
        setQrVisible(payload.show !== undefined ? Boolean(payload.show) : !vjState.showQr);
        return true;
      case "vj_brand_credit":
        setBrandCreditVisible(payload.show !== undefined ? Boolean(payload.show) : !vjState.showBrandCredit, { save: true });
        return true;
      case "vj_cheer":
        broadcastCheer(payload.item || payload.text || "", payload.durationMs);
        return true;
      case "vj_celebrate":
        triggerCelebration(payload.kind || "celebrate", payload.label || "축포! 파이팅!");
        return true;
      case "roulette_toggle":
        roulette.toggle(payload.force);
        return true;
      case "roulette_spin":
        roulette.spinButton();
        return true;
      case "roulette_config":
        roulette.setConfig(payload);
        return true;
      case "score_add":
        scoreboard.addScore(Number(payload.teamIdx ?? payload.team ?? 0), Number(payload.delta ?? 10));
        return true;
      case "score_reset":
        scoreboard.resetScores();
        return true;
      case "score_tv_toggle":
        scoreboard.toggleTvOverlay(payload.force);
        return true;
      case "bomb_toggle":
        timeBomb.toggle(payload.sec ?? payload.seconds, payload.hiddenMode);
        return true;
      case "bomb_start":
        timeBomb.start(payload.sec ?? payload.seconds ?? 30, payload.hiddenMode);
        return true;
      case "bomb_stop":
        timeBomb.stop();
        return true;
      default:
        return false;
    }
  }

  function destroy() {
    clearQuizSnippetTimers(true);
    clearInterval(battleState.timerId);
    clearTimeout(battleState.handoffTimerId);
    clearInterval(vjState.countdownTimerId);
    clearTimeout(vjState.cheer.timerId);
    stopRouletteLoop();
    clearInterval(bombState.tickTimerId);
    clearTimeout(bombState.beatTimerId);
    clearTimeout(bombState.explodeResetTimerId);
    for (const t of memoSyncTimers.values()) clearTimeout(t);
    memoSyncTimers.clear();
  }

  function loadFromSettings(settings) {
    cuesheet.loadFromSettings(settings);
    roulette.loadFromSettings(settings);
    scoreboard.loadFromSettings(settings);
    if (settings && typeof settings.showBrandCredit === "boolean") {
      setBrandCreditVisible(settings.showBrandCredit, { save: false });
    } else {
      syncBrandCreditCheckbox();
    }
    if (settings && typeof settings.quizFolder === "string") {
      quizState.folderPath = normFolderPath(settings.quizFolder);
    }
    quiz.refreshFolders();
  }

  return {
    quiz,
    cuesheet,
    danceBattle,
    standbyVj,
    guestQueue,
    roulette,
    scoreboard,
    timeBomb,
    getPartyState,
    loadFromSettings,
    handleRemoteCommand,
    destroy,
  };
}
