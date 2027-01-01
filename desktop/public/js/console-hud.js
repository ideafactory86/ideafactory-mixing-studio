// ============================================================================
// 아이디어팩토리 믹싱 스튜디오 - Console Mirror HUD & Visual Hardware Feedback
// Self-contained ES module (`console-hud.js`) providing:
//   1. ConsoleMirrorHud  : Collapsible PC bottom bar (hotkey H) + Standalone Phone
//                          OLED Landscape Dashboard (`/?mode=hud`) mirroring
//                          Hercules Universal DJ with 6-color mode themes & <0.5% CPU
//   2. BigTouchHud       : Single reused GPU-composited center-top arc gauge overlay
//      & ShiftBorderGlow : Viewport gold/cyan edge glow while hardware SHIFT is held
//   3. GhostPitchGuide   : Soft Takeover ghost marker + pickup direction tag + LOCK 해제 flash
//   4. DeskEdgeGlow      : Dual 8px fixed bottom ruby/sapphire ambient console light strips
//   5. mountGuestMode    : Mobile-first Korean QR audience request/cheer UI (`/?mode=guest`)
// ============================================================================

const STYLE_ID = "consoleHudStyles";
const SVG_NS = "http://www.w3.org/2000/svg";

export const MODE_THEMES = {
  CUE:     { color: "#1da1ff", bg: "rgba(29, 161, 255, 0.22)", label: "CUE" },
  FX:      { color: "#f97316", bg: "rgba(249, 115, 22, 0.22)", label: "FX" },
  SAMPLER: { color: "#22c55e", bg: "rgba(34, 197, 94, 0.22)",  label: "SAMPLER" },
  LOOP:    { color: "#a855f7", bg: "rgba(168, 85, 247, 0.22)", label: "LOOP" },
  MAGIC:   { color: "#ec4899", bg: "rgba(236, 72, 153, 0.22)", label: "MAGIC" },
  REMIX:   { color: "#06b6d4", bg: "rgba(6, 182, 212, 0.22)",  label: "REMIX" },
};

export const SHIFT_GUIDE_ITEMS = {
  deckA: [
    { keyId: "shift_a_1", num: "1", label: "처음으로", sub: "00:00" },
    { keyId: "shift_a_2", num: "2", label: "하이라이트", sub: "후렴 점프" },
    { keyId: "shift_a_3", num: "3", label: "부드러운종료", sub: "2.5초 페이드" },
    { keyId: "shift_a_4", num: "4", label: "자동넘김", sub: "ON / OFF" },
    { keyId: "shift_a_5", num: "5", label: "에코종료", sub: "ECHO OUT" },
    { keyId: "shift_a_6", num: "6", label: "백스핀", sub: "BACKSPIN" },
    { keyId: "shift_a_7", num: "7", label: "슬로모(홀드)", sub: "HALFTIME" },
    { keyId: "shift_a_8", num: "8", label: "모든효과종료", sub: "음악 유지" },
  ],
  deckB: [
    { keyId: "shift_b_1", num: "1", label: "두구두구->팡파레", sub: "홀드 후 떼기" },
    { keyId: "shift_b_2", num: "2", label: "퀴즈출제", sub: "랜덤 곡" },
    { keyId: "shift_b_3", num: "3", label: "1초듣기", sub: "힌트" },
    { keyId: "shift_b_4", num: "4", label: "3초듣기", sub: "힌트" },
    { keyId: "shift_b_5", num: "5", label: "딩동댕", sub: "정답" },
    { keyId: "shift_b_6", num: "6", label: "땡", sub: "오답" },
    { keyId: "shift_b_7", num: "7", label: "정답공개", sub: "후렴 재생" },
    { keyId: "shift_b_8", num: "8", label: "조그 룰렛", sub: "조그 추첨" },
  ],
  transport: [
    { keyId: "shift_play", num: "PLAY", label: "2.5초 페이드" },
    { keyId: "shift_cue", num: "CUE", label: "하이라이트(2연타 처음)" },
    { keyId: "shift_sync", num: "SYNC", label: "프로전환" },
    { keyId: "shift_pfl_a", num: "PFL A", label: "MC멘트(-14dB)" },
    { keyId: "shift_pfl_b", num: "PFL B", label: "안전잠금" },
    { keyId: "rec_stop_fx", num: "REC (단독)", label: "모든효과종료" },
    { keyId: "shift_rec", num: "SHIFT+REC", label: "루프캡처" },
    { keyId: "shift_scratch", num: "SCR", label: "게이트" },
    { keyId: "shift_loop_party", num: "LOOP 6/7/8", label: "댄스배틀/폭탄/점수판" },
    { keyId: "shift_samp_enc", num: "SAMP노브", label: "뱅크/점수" },
    { keyId: "magic_beat_pads", num: "MAGIC 1~8", label: "1~7 비트 · 8 빌드업" },
    { keyId: "magic_beat_shift", num: "MAGIC+SHIFT", label: "1~4 끊기/벌스·훅/간단믹스/필인" },
  ],
};

function normalizeShiftKeyId(raw) {
  if (!raw) return "";
  const s = String(raw).trim().toLowerCase();
  const compact = s.replace(/[\s\-:]+/g, "_");
  // Direct canonical matches
  if (/^shift_[ab]_[1-8]$/.test(compact)) return compact;
  // Short MIDI engine keyIds: sa1..sa8, sb1..sb8
  const shortPad = compact.match(/^s([ab])([1-8])$/);
  if (shortPad) return `shift_${shortPad[1]}_${shortPad[2]}`;
  if (["shift_play", "shift_cue", "shift_sync", "shift_pfl_a", "shift_pfl_b", "rec_stop_fx", "shift_rec", "shift_scratch", "shift_loop_party", "shift_samp_enc", "magic_beat_pads", "magic_beat_shift"].includes(compact)) {
    return compact;
  }
  // Pattern aliases from MIDI engine / app actions
  const padMatch = compact.match(/(?:shift_)?(?:sampler_|samp_|pad_)?([ab])_(?:sampler_|samp_|pad_)?([1-8])$/)
    || compact.match(/(?:shift_)?(?:sampler_|samp_|pad_)([1-8])_([ab])$/);
  if (padMatch) {
    const deck = padMatch[1] === "a" || padMatch[1] === "b" ? padMatch[1] : padMatch[2];
    const num = padMatch[1] === "a" || padMatch[1] === "b" ? padMatch[2] : padMatch[1];
    return `shift_${deck}_${num}`;
  }
  const aliasMap = {
    play: "shift_play", cue: "shift_cue", sync: "shift_sync",
    pfla: "shift_pfl_a", pflb: "shift_pfl_b",
    loop6: "shift_loop_party", loop7: "shift_loop_party", loop8: "shift_loop_party",
    loopenc: "shift_loop_party", sampenc: "shift_samp_enc",
    seekstart: "shift_a_1", seek_start: "shift_a_1",
    jumphighlight: "shift_a_2", jump_highlight: "shift_a_2",
    smoothfadeout: "shift_a_3", smooth_fade_out: "shift_a_3",
    toggleautodj: "shift_a_4", toggle_auto_dj: "shift_a_4", autodj: "shift_a_4", auto_dj: "shift_a_4",
    echofreeze: "shift_a_5", echo_freeze: "shift_a_5", echoout: "shift_a_5", echo_out: "shift_a_5",
    backspin: "shift_a_6",
    halftime: "shift_a_7",
    stopallfx: "shift_a_8", stop_all_fx: "shift_a_8", clearalleffects: "shift_a_8",
    drumrollhold: "shift_b_1", drumroll: "shift_b_1",
    quizrandom: "shift_b_2", quiz_random: "shift_b_2",
    quizsnippet1: "shift_b_3", quiz_snippet_1: "shift_b_3",
    quizsnippet3: "shift_b_4", quiz_snippet_3: "shift_b_4",
    quizding: "shift_b_5", quiz_ding: "shift_b_5",
    quizbuzz: "shift_b_6", quiz_buzz: "shift_b_6",
    quizreveal: "shift_b_7", quiz_reveal: "shift_b_7",
    toggleroulette: "shift_b_8", roulette: "shift_b_8",
    shift_play_a: "shift_play", shift_play_b: "shift_play", play_a: "shift_play", play_b: "shift_play",
    shift_cue_a: "shift_cue", shift_cue_b: "shift_cue",
    shift_sync_a: "shift_sync", shift_sync_b: "shift_sync", protransition: "shift_sync", pro_transition: "shift_sync",
    toggletalkover: "shift_pfl_a", talkover: "shift_pfl_a", pfl_a: "shift_pfl_a",
    rec_talkover: "rec_stop_fx", stop_all_fx_rec: "rec_stop_fx",
    toggleloadlock: "shift_pfl_b", loadlock: "shift_pfl_b", load_lock: "shift_pfl_b", pfl_b: "shift_pfl_b",
    shift_record: "shift_rec", captureliveloop: "shift_rec", capture_live_loop: "shift_rec", rec: "shift_rec",
    cyclescratchgate: "shift_scratch", scratch_gate: "shift_scratch", scratch: "shift_scratch", scr: "shift_scratch",
    shift_loop_6: "shift_loop_party", shift_loop_7: "shift_loop_party", shift_loop_8: "shift_loop_party",
    shift_loop_a_6: "shift_loop_party", shift_loop_a_7: "shift_loop_party", shift_loop_a_8: "shift_loop_party",
    shift_loop_b_6: "shift_loop_party", shift_loop_b_7: "shift_loop_party", shift_loop_b_8: "shift_loop_party",
    toggledancebattle: "shift_loop_party", toggletimebomb: "shift_loop_party", togglescoreboard: "shift_loop_party",
    loop_6: "shift_loop_party", loop_7: "shift_loop_party", loop_8: "shift_loop_party",
    shift_samp_enc_a: "shift_samp_enc", shift_samp_enc_b: "shift_samp_enc", shsamp_enc_a: "shift_samp_enc", shsamp_enc_b: "shift_samp_enc",
    shiftsamplerenc: "shift_samp_enc", shift_sampler_enc: "shift_samp_enc",
    magic_beat: "magic_beat_pads", beat_pad: "magic_beat_pads", beat_buildup: "magic_beat_pads", buildup: "magic_beat_pads",
    beat_break: "magic_beat_shift", beat_intensity: "magic_beat_shift", beat_easymix: "magic_beat_shift",
    beat_autofill: "magic_beat_shift", beat_stop: "magic_beat_shift", magic_shift: "magic_beat_shift",
  };
  return aliasMap[compact] || compact;
}

const FX_PAD_SHORT = ["ECHO", "REVB", "FLNG", "GATE", "HPF", "LPF", "ROLL", "OFF"];
const FX_PAD_KEYS = ["echo", "reverb", "flanger", "gate", "hpfSweep", "lpfDive", "roll", "allOff"];
const LOOP_PAD_BEATS = [0.0625, 0.125, 0.25, 0.5, 1, 2, 4, 8];
const LOOP_PAD_SHORT = ["1/16", "1/8", "1/4", "1/2", "1B", "2B", "4B", "8B"];
const SAMPLER_DEFAULT_SHORT = ["나팔", "붐", "드럼", "축복", "에어혼", "박수", "함성", "드롭"];
export const MAGIC_BEAT_SHORT = ["붐뱁", "트랩", "펑크", "하우스", "디스코", "저지", "DnB", "빌드업"];
const MAGIC_DRUM_SHORT = MAGIC_BEAT_SHORT;
const BEAT_PATTERN_IDS = ["boombap", "trap", "funk", "house", "disco", "jersey", "dnb"];
const REMIX_PAD_SHORT = ["1BAR", "2X", "ROLL", "REV", "HI", "LO", "CLUB", "OFF"];
const VU_THRESHOLDS = [0.04, 0.14, 0.26, 0.4, 0.54, 0.68, 0.82, 0.94];

function clamp(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return n < min ? min : n > max ? max : n;
}

function fmtCueTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "--";
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function fmtRemain(cur, dur) {
  if (!Number.isFinite(dur) || dur <= 0) return "-00:00";
  const r = Math.max(0, Math.floor(dur - (cur || 0)));
  return `-${String(Math.floor(r / 60)).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}`;
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  return el;
}

// ==================== SCOPED STYLES (IDEMPOTENT) ====================
export function injectConsoleHudStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
/* ===== Console Mirror HUD, BigTouch HUD, Shift Glow, Ghost Pitch, Edge Glow & Guest Mode ===== */

/* 1. PC Collapsible Bottom Console Mirror Drawer */
.ch-mirror-drawer {
  position: fixed;
  left: 10px;
  right: 10px;
  bottom: 10px;
  z-index: 88;
  background: rgba(6, 9, 16, 0.96);
  border: 1px solid rgba(159, 180, 213, 0.28);
  border-radius: 10px;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.78);
  padding: 6px 10px 8px;
  color: #f8fafc;
  font-family: var(--font-sans, "Noto Sans KR", "Segoe UI", sans-serif);
  font-variant-numeric: tabular-nums;
  transform: translate3d(0, 0, 0);
  transition: opacity 0.16s ease, transform 0.16s ease;
}
.ch-mirror-drawer[hidden] { display: none !important; }
.ch-mirror-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
  font-size: 11px;
}
.ch-mirror-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 800;
  color: #cbd5e1;
}
.ch-mode-chip {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 800;
  background: rgba(29, 161, 255, 0.2);
  color: #bae6fd;
  border: 1px solid rgba(29, 161, 255, 0.45);
}
.ch-beat-chip {
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 900;
  letter-spacing: 0.03em;
  background: rgba(236, 72, 153, 0.22);
  color: #f9a8d4;
  border: 1px solid rgba(236, 72, 153, 0.72);
  white-space: nowrap;
}
.ch-beat-chip[hidden] { display: none !important; }
.ch-beat-chip.is-break {
  background: rgba(245, 158, 11, 0.24);
  color: #fde68a;
  border-color: rgba(245, 158, 11, 0.78);
}
.ch-beat-chip.is-buildup {
  background: rgba(34, 211, 238, 0.24);
  color: #a5f3fc;
  border-color: rgba(34, 211, 238, 0.82);
}
.ch-mirror-close {
  height: 20px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid rgba(148, 163, 184, 0.25);
  background: #171f30;
  color: #cbd5e1;
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
}
.ch-mirror-close:hover { background: #263349; color: #fff; }
.ch-mirror-svg-wrap {
  width: 100%;
  max-height: 156px;
  display: flex;
  justify-content: center;
}
.ch-mirror-svg {
  width: 100%;
  max-width: 860px;
  height: auto;
  max-height: 152px;
  display: block;
}
.ch-svg-btn {
  cursor: pointer;
  fill: #151c2a;
  stroke: #334155;
  stroke-width: 1.2;
  transition: fill 0.08s ease, stroke 0.08s ease, opacity 0.08s ease;
}
.ch-svg-btn:hover { stroke: #94a3b8; }
.ch-svg-btn.is-on-a { fill: #ff2e55; stroke: #ff8fa3; }
.ch-svg-btn.is-on-b { fill: #1da1ff; stroke: #7dd3fc; }
.ch-svg-btn.is-on-green { fill: #22c55e; stroke: #86efac; }
.ch-svg-btn.is-on-amber { fill: #f59e0b; stroke: #fde68a; }
.ch-svg-btn.is-on-cyan { fill: #22d3ee; stroke: #a5f3fc; }
.ch-svg-btn.is-on-pink { fill: #ec4899; stroke: #f9a8d4; }
.ch-svg-btn.is-blink { opacity: 0.45; }
.ch-svg-pad {
  cursor: pointer;
  fill: #121826;
  stroke: #2c384e;
  stroke-width: 1.2;
  transition: fill 0.08s ease, stroke 0.08s ease;
}
.ch-svg-pad:hover { stroke: #cbd5e1; }
.ch-svg-pad.is-active { stroke-width: 1.8; }
.ch-svg-pad.is-pending { stroke-dasharray: 4 2; }
.ch-svg-vu { fill: #151d2d; transition: fill 0.06s linear; }
.ch-svg-vu.vu-lo { fill: #22c55e; }
.ch-svg-vu.vu-mid { fill: #f59e0b; }
.ch-svg-vu.vu-hi { fill: #ff2e55; }
.ch-svg-thumb { fill: #e2e8f0; stroke: #0a0e17; stroke-width: 1; }
.ch-svg-eq-ptr { stroke: #f8fafc; stroke-width: 2.2; stroke-linecap: round; }
.ch-svg-jog-ptr { stroke: #22d3ee; stroke-width: 3; stroke-linecap: round; }
.ch-svg-jog-ptr.deck-a { stroke: #ff2e55; }
.ch-svg-jog-ptr.deck-b { stroke: #1da1ff; }
.ch-svg-lbl {
  fill: #94a3b8;
  font-size: 9px;
  font-weight: 800;
  font-family: "Segoe UI", sans-serif;
  text-anchor: middle;
  pointer-events: none;
}
.hud-hit {
  stroke: #ffffff !important;
  stroke-width: 2.4 !important;
}
.ch-pad-strips {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 5px;
}
.ch-pad-strip {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 3px;
}
.ch-pad-cell {
  padding: 2px 3px;
  border-radius: 4px;
  background: #0d1320;
  border: 1px solid rgba(148, 163, 184, 0.2);
  text-align: center;
  font-size: 10px;
  font-weight: 700;
  color: #94a3b8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.ch-pad-cell.lit { color: #050912; font-weight: 900; border-color: transparent; }
.ch-pad-cell.is-pending { color: #a5f3fc; border-style: dashed; }

/* 2. BigTouchHud (Single GPU-composited floating center-top card) */
#bigTouchHud {
  position: fixed;
  top: 46px;
  left: 50%;
  transform: translate3d(-50%, -8px, 0) scale(0.96);
  z-index: 120;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 210px;
  max-width: 86vw;
  padding: 10px 16px;
  border-radius: 12px;
  background: rgba(8, 12, 22, 0.92);
  border: 1px solid rgba(34, 211, 238, 0.45);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.68);
  color: #f8fafc;
  pointer-events: none;
  opacity: 0;
  will-change: opacity, transform;
  transition: opacity 0.14s ease, transform 0.14s ease;
  font-family: var(--font-sans, "Noto Sans KR", "Segoe UI", sans-serif);
  font-variant-numeric: tabular-nums;
}
#bigTouchHud.visible {
  opacity: 1;
  transform: translate3d(-50%, 0, 0) scale(1);
}
.bth-gauge { width: 46px; height: 46px; flex-shrink: 0; }
.bth-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.bth-label {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  color: #94a3b8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bth-value {
  font-size: 20px;
  font-weight: 900;
  line-height: 1.1;
  color: #ffffff;
  white-space: nowrap;
}

/* 3. ShiftBorderGlow (Viewport edge indicator when SHIFT is held) */
#shiftBorderGlow {
  position: fixed;
  inset: 0;
  z-index: 115;
  pointer-events: none;
  opacity: 0;
  box-shadow: inset 0 0 0 3px rgba(245, 158, 11, 0.85), inset 0 0 28px rgba(34, 211, 238, 0.28);
  transition: opacity 0.12s ease;
}
body.hw-shift-active #shiftBorderGlow { opacity: 1; }
.shift-hold-pill {
  position: fixed;
  top: 6px;
  left: 50%;
  transform: translate3d(-50%, 0, 0);
  padding: 2px 12px;
  border-radius: 999px;
  background: #f59e0b;
  color: #140c02;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.1em;
}

/* 4. GhostPitchGuide (Soft Takeover indicator beside Pitch Slider) */
.deck-pitch-strip { position: relative; overflow: visible !important; }
.ch-ghost-pitch {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 20;
  opacity: 0;
  transition: opacity 0.14s ease;
}
.ch-ghost-pitch.visible { opacity: 1; }
.ch-ghost-marker {
  position: absolute;
  left: 2px;
  right: 2px;
  top: 3px;
  height: 6px;
  border-radius: 3px;
  background: rgba(245, 158, 11, 0.88);
  border: 1px solid #fde68a;
  box-shadow: 0 0 8px rgba(245, 158, 11, 0.7);
  will-change: transform;
}
.ch-ghost-tag {
  position: absolute;
  top: 50%;
  transform: translate3d(0, -50%, 0);
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(10, 14, 23, 0.94);
  border: 1px solid rgba(245, 158, 11, 0.75);
  color: #fde68a;
  font-size: 10px;
  font-weight: 800;
  white-space: nowrap;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.65);
}
.ch-ghost-pitch[data-deck="A"] .ch-ghost-tag { right: calc(100% + 5px); }
.ch-ghost-pitch[data-deck="B"] .ch-ghost-tag { left: calc(100% + 5px); }
.ch-ghost-pitch.unlocked .ch-ghost-marker { opacity: 0; }
.ch-ghost-pitch.unlocked .ch-ghost-tag {
  background: rgba(20, 83, 45, 0.95);
  border-color: #22c55e;
  color: #bbf7d0;
}

/* 5. DeskEdgeGlow (Fixed 8px bottom ambient console illumination strips) */
.ch-edge-glow {
  position: fixed;
  bottom: 0;
  height: 8px;
  width: 50vw;
  z-index: 80;
  pointer-events: none;
  opacity: 0;
  will-change: opacity;
  transition: opacity 0.08s linear;
}
#deskEdgeGlowA {
  left: 0;
  background: linear-gradient(90deg, rgba(255, 46, 85, 0.95) 0%, rgba(255, 46, 85, 0.7) 75%, transparent 100%);
  box-shadow: 0 -4px 18px rgba(255, 46, 85, 0.55);
}
#deskEdgeGlowB {
  right: 0;
  background: linear-gradient(270deg, rgba(29, 161, 255, 0.95) 0%, rgba(29, 161, 255, 0.7) 75%, transparent 100%);
  box-shadow: 0 -4px 18px rgba(29, 161, 255, 0.55);
}
.ch-edge-glow.drop-hit {
  background: linear-gradient(90deg, #fde68a, #22d3ee, #fde68a) !important;
  box-shadow: 0 -6px 24px rgba(253, 230, 138, 0.85) !important;
}

/* 6. Standalone Phone OLED Landscape HUD Mode (/?mode=hud) */
body[data-view="hud"] #topbar,
body[data-view="hud"] #statusDockBar,
body[data-view="hud"] #studioView,
body[data-view="hud"] #mobileView,
body[data-view="hud"] #deckTips { display: none !important; }
#standaloneHudRoot {
  position: fixed;
  inset: 0;
  z-index: 150;
  background: #03050a;
  color: #f8fafc;
  display: flex;
  flex-direction: column;
  padding: env(safe-area-inset-top, 6px) env(safe-area-inset-right, 10px) env(safe-area-inset-bottom, 6px) env(safe-area-inset-left, 10px);
  gap: 6px;
  font-family: var(--font-sans, "Noto Sans KR", "Segoe UI", sans-serif);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
}
.oled-top {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 8px;
  background: #0a0e17;
  border: 1px solid rgba(148, 163, 184, 0.2);
}
.oled-deck-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.oled-deck-info.b { text-align: right; }
.oled-title { font-size: 13px; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.oled-title.a { color: #fda4af; }
.oled-title.b { color: #7dd3fc; }
.oled-meta { font-size: 11px; color: #94a3b8; font-weight: 700; }
.oled-center-stat {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}
.oled-bpm { font-size: 18px; font-weight: 900; color: #22d3ee; line-height: 1; }
.oled-conn-row { display: inline-flex; align-items: center; gap: 5px; font-size: 10px; color: #94a3b8; }
.oled-dot { width: 7px; height: 7px; border-radius: 50%; background: #ef4444; display: inline-block; }
.oled-dot.ok { background: #22c55e; }
.oled-fs-btn {
  height: 20px;
  padding: 0 7px;
  font-size: 10px;
  font-weight: 800;
  border-radius: 4px;
  background: #171f30;
  border: 1px solid rgba(148, 163, 184, 0.25);
  color: #cbd5e1;
}
.oled-mid {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.oled-mid .ch-mirror-svg { max-width: 100%; max-height: 100%; height: 100%; width: auto; }
.oled-pads-bar {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  flex: 0 0 auto;
}
.oled-pad-bank {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 4px 6px;
  border-radius: 7px;
  background: #0a0e17;
  border: 1px solid rgba(148, 163, 184, 0.16);
}
.oled-bank-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  font-weight: 800;
  color: #94a3b8;
}
.oled-bank-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 3px;
}
.oled-pad-btn {
  height: 28px;
  padding: 0 4px;
  border-radius: 5px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: #131b2b;
  color: #e2e8f0;
  font-size: 10.5px;
  font-weight: 800;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.oled-pad-btn.lit { color: #04070e; border-color: transparent; }
.oled-pad-btn.is-pending { color: #a5f3fc; border-style: dashed; }
.oled-portrait-note {
  display: none;
  text-align: center;
  font-size: 11px;
  color: #f59e0b;
  padding: 2px 0;
}
@media (orientation: portrait) {
  .oled-portrait-note { display: block; }
  .oled-pads-bar { grid-template-columns: 1fr; }
}

/* 7. Audience QR Guest Mode (/?mode=guest) */
body[data-view="guest"] #topbar,
body[data-view="guest"] #statusDockBar,
body[data-view="guest"] #studioView,
body[data-view="guest"] #mobileView,
body[data-view="guest"] #deckTips,
body[data-view="guest"] dialog { display: none !important; }
body[data-view="guest"] { overflow-y: auto !important; background: #060912; }
#guestModeRoot {
  min-height: 100dvh;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px 16px 32px;
  background:
    radial-gradient(circle at 18% 12%, rgba(255, 46, 85, 0.2), transparent 44%),
    radial-gradient(circle at 82% 85%, rgba(29, 161, 255, 0.2), transparent 46%),
    #060912;
  color: #f8fafc;
  font-family: var(--font-sans, "Noto Sans KR", "Segoe UI", sans-serif);
}
.guest-card {
  width: 100%;
  max-width: 460px;
  background: rgba(13, 18, 30, 0.94);
  border: 1px solid rgba(159, 180, 213, 0.22);
  border-radius: 16px;
  padding: 20px 18px;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.65);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.guest-brand {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.guest-brand h1 {
  margin: 0;
  font-size: 18px;
  font-weight: 900;
  letter-spacing: -0.02em;
}
.guest-brand h1 span { color: #f59e0b; }
.guest-live-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 800;
  background: rgba(34, 211, 238, 0.14);
  border: 1px solid rgba(34, 211, 238, 0.4);
  color: #67e8f9;
}
.guest-now {
  padding: 10px 12px;
  border-radius: 10px;
  background: #0a0e17;
  border: 1px solid rgba(245, 158, 11, 0.28);
}
.guest-now-tag { font-size: 10.5px; font-weight: 800; color: #f59e0b; letter-spacing: 0.08em; }
.guest-now-title { font-size: 14px; font-weight: 800; margin-top: 2px; color: #f8fafc; word-break: keep-all; }
.guest-now-sub { font-size: 12px; color: #94a3b8; margin-top: 2px; }
.guest-form { display: flex; flex-direction: column; gap: 12px; }
.guest-field { display: flex; flex-direction: column; gap: 5px; }
.guest-field label { font-size: 12.5px; font-weight: 800; color: #cbd5e1; }
.guest-field input, .guest-field textarea {
  width: 100%;
  padding: 11px 12px;
  border-radius: 9px;
  border: 1px solid rgba(159, 180, 213, 0.26);
  background: #0a0e17;
  color: #ffffff;
  font-size: 15px;
  font-family: inherit;
  outline: none;
  user-select: text;
  -webkit-user-select: text;
}
.guest-field input:focus, .guest-field textarea:focus { border-color: #22d3ee; }
.guest-field textarea { resize: none; min-height: 76px; }
.guest-submit {
  height: 46px;
  border-radius: 10px;
  border: 0;
  background: linear-gradient(90deg, #ff2e55 0%, #1da1ff 100%);
  color: #ffffff;
  font-size: 15px;
  font-weight: 900;
  cursor: pointer;
}
.guest-submit:disabled { opacity: 0.5; cursor: not-allowed; }
.guest-status {
  padding: 10px 12px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 700;
  display: none;
}
.guest-status.ok { display: block; background: rgba(34, 197, 94, 0.16); border: 1px solid rgba(34, 197, 94, 0.55); color: #bbf7d0; }
.guest-status.err { display: block; background: rgba(255, 46, 85, 0.16); border: 1px solid rgba(255, 46, 85, 0.55); color: #fecdd3; }
.guest-foot {
  text-align: center;
  font-size: 11.5px;
  color: #64748b;
  line-height: 1.4;
}

/* 8. Live SHIFT Guide Cheat-Sheet Overlay (#shiftGuideOverlay) */
#shiftGuideOverlay {
  position: fixed;
  left: 50%;
  bottom: 12px;
  transform: translate3d(-50%, 14px, 0);
  width: min(980px, calc(100vw - 24px));
  z-index: 118;
  background: rgba(8, 12, 22, 0.94);
  border: 1.5px solid rgba(245, 158, 11, 0.7);
  border-radius: 12px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.84), 0 0 0 1px rgba(34, 211, 238, 0.16);
  padding: 10px 12px;
  color: #f8fafc;
  font-family: var(--font-sans, "Noto Sans KR", "Segoe UI", sans-serif);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  opacity: 0;
  will-change: opacity, transform;
  transition: opacity 0.14s ease, transform 0.14s ease;
}
#shiftGuideOverlay.visible {
  opacity: 1;
  transform: translate3d(-50%, 0, 0);
}
#shiftGuideOverlay.pinned {
  pointer-events: auto;
  border-color: rgba(34, 211, 238, 0.75);
}
.sg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.sg-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.sg-badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: #f59e0b;
  color: #140c02;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.08em;
  flex-shrink: 0;
}
#shiftGuideOverlay.pinned .sg-badge {
  background: #22d3ee;
  color: #05161c;
}
.sg-title {
  font-size: 12.5px;
  font-weight: 800;
  color: #e2e8f0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sg-hit-pill {
  padding: 2px 8px;
  border-radius: 5px;
  background: rgba(34, 211, 238, 0.16);
  border: 1px solid rgba(34, 211, 238, 0.5);
  color: #67e8f9;
  font-size: 11px;
  font-weight: 800;
  opacity: 0;
  transition: opacity 0.12s ease;
  white-space: nowrap;
}
.sg-hit-pill.active { opacity: 1; }
.sg-close-btn {
  display: none;
  height: 22px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: #171f30;
  color: #e2e8f0;
  font-size: 11px;
  font-weight: 800;
  cursor: pointer;
}
#shiftGuideOverlay.pinned .sg-close-btn { display: inline-flex; align-items: center; }
.sg-close-btn:hover { background: #263349; color: #fff; }
.sg-decks-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.sg-deck-col {
  background: rgba(15, 22, 36, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.18);
  border-radius: 8px;
  padding: 7px 8px;
}
.sg-deck-col.col-a { border-top: 2px solid #ff2e55; }
.sg-deck-col.col-b { border-top: 2px solid #1da1ff; }
.sg-col-title {
  font-size: 11px;
  font-weight: 900;
  margin-bottom: 6px;
  letter-spacing: 0.02em;
}
.sg-deck-col.col-a .sg-col-title { color: #fda4af; }
.sg-deck-col.col-b .sg-col-title { color: #7dd3fc; }
.sg-pad-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
}
.sg-tile {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  padding: 5px 6px;
  border-radius: 6px;
  background: #121a2b;
  border: 1px solid rgba(148, 163, 184, 0.22);
  color: #f8fafc;
  text-align: left;
  transition: background-color 0.1s ease, border-color 0.1s ease, transform 0.1s ease;
}
#shiftGuideOverlay.pinned .sg-tile { cursor: pointer; }
#shiftGuideOverlay.pinned .sg-tile:hover {
  background: #1d2a42;
  border-color: rgba(34, 211, 238, 0.65);
}
.sg-tile-top {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
}
.sg-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 15px;
  padding: 0 3px;
  border-radius: 3px;
  background: rgba(245, 158, 11, 0.22);
  color: #fde68a;
  font-size: 10px;
  font-weight: 900;
  flex-shrink: 0;
}
.sg-sub {
  font-size: 9.5px;
  color: #8e9cb2;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sg-lbl {
  font-size: 11.5px;
  font-weight: 800;
  color: #f1f5f9;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  width: 100%;
}
.sg-transport-row {
  margin-top: 8px;
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 5px;
}
.sg-tr-tile {
  padding: 4px 5px;
  border-radius: 6px;
  background: #101726;
  border: 1px solid rgba(148, 163, 184, 0.2);
  display: flex;
  flex-direction: column;
  gap: 1px;
  text-align: center;
  transition: background-color 0.1s ease, border-color 0.1s ease, transform 0.1s ease;
}
#shiftGuideOverlay.pinned .sg-tr-tile { cursor: pointer; }
#shiftGuideOverlay.pinned .sg-tr-tile:hover { border-color: #22d3ee; background: #1a273d; }
.sg-tr-key {
  font-size: 10px;
  font-weight: 900;
  color: #22d3ee;
  white-space: nowrap;
}
.sg-tr-lbl {
  font-size: 10px;
  font-weight: 700;
  color: #cbd5e1;
  line-height: 1.15;
  word-break: keep-all;
}
.sg-tile.is-hit, .sg-tr-tile.is-hit {
  background: rgba(245, 158, 11, 0.92) !important;
  border-color: #fef08a !important;
  box-shadow: 0 0 18px rgba(245, 158, 11, 0.65);
  transform: scale(1.03);
}
.sg-tile.is-hit .sg-lbl,
.sg-tile.is-hit .sg-sub,
.sg-tr-tile.is-hit .sg-tr-key,
.sg-tr-tile.is-hit .sg-tr-lbl {
  color: #0b0e14 !important;
}
.sg-tile.is-hit .sg-num {
  background: #0b0e14;
  color: #fde68a;
}
@media (max-width: 1060px) {
  .sg-transport-row { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
@media (max-width: 820px) {
  .sg-decks-grid { grid-template-columns: 1fr; }
  .sg-transport-row { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

/* OLED Phone HUD SHIFT mode banner */
#standaloneHudRoot.oled-shift-on {
  box-shadow: inset 0 0 0 3px rgba(245, 158, 11, 0.9);
}
.oled-shift-banner {
  display: none;
  padding: 4px 8px;
  border-radius: 6px;
  background: rgba(245, 158, 11, 0.2);
  border: 1px solid rgba(245, 158, 11, 0.7);
  color: #fde68a;
  font-size: 10.5px;
  font-weight: 800;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#standaloneHudRoot.oled-shift-on .oled-shift-banner { display: block; }
.oled-pad-btn.shift-hit {
  background: #fde68a !important;
  color: #090c14 !important;
  border-color: #ffffff !important;
}

/* 9. Pooled Zero-GC GPU Visual Impact Engine (#fxBurstLayer & #fxRippleLayer) */
/* Strictly transform/opacity only; zero blur filters or animated shadow repaint */
#fxBurstLayer, #fxRippleLayer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 950;
  overflow: hidden;
}
#fxBurstLayer[hidden], #fxRippleLayer[hidden] { display: none !important; }
.fx-ring {
  position: absolute;
  left: 50%;
  top: 46%;
  width: 140px;
  height: 140px;
  border-radius: 50%;
  border: 4px solid #22d3ee;
  opacity: 0;
  transform: translate3d(-50%, -50%, 0) scale(0.15);
  will-change: transform, opacity;
}
.fx-ring.run {
  animation: fxRingBurst 420ms cubic-bezier(0.16, 0.84, 0.32, 1) forwards;
}
.fx-ring.run-2 {
  animation: fxRingBurst 520ms cubic-bezier(0.16, 0.84, 0.32, 1) 75ms forwards;
}
@keyframes fxRingBurst {
  0% { opacity: 0.92; transform: translate3d(-50%, -50%, 0) scale(0.15); }
  100% { opacity: 0; transform: translate3d(-50%, -50%, 0) scale(3.2); }
}
.fx-spark {
  position: absolute;
  left: 50%;
  top: 46%;
  width: 10px;
  height: 5px;
  border-radius: 2px;
  opacity: 0;
  transform: translate3d(-50%, -50%, 0) scale(0.5);
  will-change: transform, opacity;
}
.fx-spark.run {
  animation: fxSparkFly var(--dur, 420ms) cubic-bezier(0.12, 0.82, 0.28, 1) forwards;
}
@keyframes fxSparkFly {
  0% {
    opacity: 1;
    transform: translate3d(-50%, -50%, 0) rotate(0deg) scale(1.1);
  }
  75% {
    opacity: 0.9;
  }
  100% {
    opacity: 0;
    transform: translate3d(calc(-50% + var(--dx, 120px)), calc(-50% + var(--dy, -80px)), 0) rotate(var(--rot, 160deg)) scale(0.35);
  }
}
.fx-edge-frame {
  position: absolute;
  inset: 0;
  border: 4px solid #22d3ee;
  opacity: 0;
  will-change: opacity;
}
.fx-edge-frame.run {
  animation: fxEdgeFlash 200ms ease-out forwards;
}
@keyframes fxEdgeFlash {
  0% { opacity: 0.85; }
  100% { opacity: 0; }
}
.fx-callout {
  position: absolute;
  left: 50%;
  top: 42%;
  padding: 8px 24px;
  border-radius: 10px;
  background: rgba(8, 12, 22, 0.92);
  border: 2px solid #fde68a;
  color: #ffffff;
  font-size: clamp(22px, 3vw, 38px);
  font-weight: 900;
  letter-spacing: 0.06em;
  white-space: nowrap;
  opacity: 0;
  transform: translate3d(-50%, -50%, 0) scale(0.6);
  will-change: transform, opacity;
}
.fx-callout.run {
  animation: fxCalloutPop 680ms cubic-bezier(0.16, 0.84, 0.32, 1) forwards;
}
@keyframes fxCalloutPop {
  0% { opacity: 0; transform: translate3d(-50%, -50%, 0) scale(0.6); }
  18% { opacity: 1; transform: translate3d(-50%, -50%, 0) scale(1.06); }
  75% { opacity: 1; transform: translate3d(-50%, -50%, 0) scale(1); }
  100% { opacity: 0; transform: translate3d(-50%, -62%, 0) scale(1.12); }
}
.fx-ripple {
  position: absolute;
  left: 0;
  top: 0;
  width: 44px;
  height: 44px;
  margin-left: -22px;
  margin-top: -22px;
  border-radius: 50%;
  border: 2.5px solid #22d3ee;
  opacity: 0;
  will-change: transform, opacity;
}
.fx-ripple.run {
  animation: fxTapRipple 260ms ease-out forwards;
}
@keyframes fxTapRipple {
  0% { opacity: 0.68; transform: translate3d(var(--rx, 0px), var(--ry, 0px), 0) scale(0.35); }
  100% { opacity: 0; transform: translate3d(var(--rx, 0px), var(--ry, 0px), 0) scale(1.9); }
}
`;
  document.head.appendChild(style);
}

// ==================== LIGHTWEIGHT HERCULES UNIVERSAL DJ SVG BUILDER (~74 NODES) ====================
function buildHerculesMirrorSvg(onVirtualCmd) {
  const svg = svgEl("svg", {
    class: "ch-mirror-svg",
    viewBox: "0 0 960 280",
    role: "img",
    "aria-label": "Hercules Universal DJ 가상 콘솔 미러 HUD",
  });

  // 1. Single static path for chassis frame, section dividers, fader slots, jog outer rings & EQ dial rings
  const staticPath = [
    // Outer chassis rounded-like border & deck dividers
    "M8 8 H952 V272 H8 Z",
    "M342 14 V266 M618 14 V266",
    // Pitch tracks (A left x=28, B right x=932)
    "M28 54 V214 M932 54 V214",
    // Level fader tracks (center A x=440, B x=520)
    "M440 132 V216 M520 132 V216",
    // Crossfader track (x=410..550, y=246)
    "M410 246 H550",
    // Jog outer rings (A cx=142 cy=118 r=54; B cx=818 cy=118 r=54)
    "M88 118 A54 54 0 1 0 196 118 A54 54 0 1 0 88 118",
    "M764 118 A54 54 0 1 0 872 118 A54 54 0 1 0 764 118",
    // Jog inner circles (r=22)
    "M120 118 A22 22 0 1 0 164 118 A22 22 0 1 0 120 118",
    "M796 118 A22 22 0 1 0 840 118 A22 22 0 1 0 796 118",
    // 6 EQ dial circles (A: x=382 y=82/134/186; B: x=578 y=82/134/186, r=15)
    "M367 82 A15 15 0 1 0 397 82 A15 15 0 1 0 367 82",
    "M367 134 A15 15 0 1 0 397 134 A15 15 0 1 0 367 134",
    "M367 186 A15 15 0 1 0 397 186 A15 15 0 1 0 367 186",
    "M563 82 A15 15 0 1 0 593 82 A15 15 0 1 0 563 82",
    "M563 134 A15 15 0 1 0 593 134 A15 15 0 1 0 563 134",
    "M563 186 A15 15 0 1 0 593 186 A15 15 0 1 0 563 186",
  ].join(" ");
  svg.appendChild(svgEl("path", { d: staticPath, fill: "#0a0e17", stroke: "#283448", "stroke-width": 1.6 }));

  const els = {
    A: { modeLeds: {}, pads: [], eq: {}, vu: [] },
    B: { modeLeds: {}, pads: [], eq: {}, vu: [] },
    center: {},
    byControl: new Map(),
  };

  const bindBtn = (node, cmd, payload, ctrlKey) => {
    if (ctrlKey) els.byControl.set(ctrlKey, node);
    if (onVirtualCmd && cmd) {
      node.addEventListener("click", (e) => {
        e.stopPropagation();
        onVirtualCmd(cmd, payload);
      });
    }
    return node;
  };

  // Build Deck A (Left) and Deck B (Right, symmetric)
  const modes = ["CUE", "FX", "SAMPLER", "LOOP"];
  for (const deck of ["A", "B"]) {
    const isA = deck === "A";
    const dEls = els[deck];

    // Top buttons: LOAD, PFL, SHIFT
    const loadX = isA ? 24 : 886;
    const pflX = isA ? 82 : 828;
    const shiftX = isA ? 280 : 630;
    dEls.load = bindBtn(svgEl("rect", { x: loadX, y: 18, width: 50, height: 22, rx: 4, class: "ch-svg-btn" }), "loadSelected", { deck }, `LOAD_${deck}`);
    dEls.pfl = bindBtn(svgEl("rect", { x: pflX, y: 18, width: 50, height: 22, rx: 4, class: "ch-svg-btn" }), "togglePfl", { deck }, `PFL_${deck}`);
    dEls.shift = bindBtn(svgEl("rect", { x: shiftX, y: 18, width: 50, height: 22, rx: 4, class: "ch-svg-btn" }), null, null, `SHIFT_${deck}`);
    svg.append(dEls.load, dEls.pfl, dEls.shift);

    // 4-Mode indicator LEDs (CUE / FX / SAMPLER / LOOP)
    modes.forEach((m, i) => {
      const x = isA ? 142 + i * 33 : 688 + i * 33;
      const led = bindBtn(
        svgEl("rect", { x, y: 20, width: 28, height: 18, rx: 3, class: "ch-svg-btn" }),
        "hudPadMode",
        { deck, mode: m },
        `MODE_${m}_${deck}`
      );
      dEls.modeLeds[m] = led;
      svg.appendChild(led);
    });

    // Pitch Fader thumb (y center 134, range +-72px)
    const pitchX = isA ? 18 : 922;
    dEls.pitchThumb = svgEl("rect", { x: pitchX, y: 127, width: 20, height: 14, rx: 3, class: "ch-svg-thumb" });
    els.byControl.set(`PITCH_${deck}_MSB`, dEls.pitchThumb);
    svg.appendChild(dEls.pitchThumb);

    // Jog Platter rotating indicator line
    const jogCx = isA ? 142 : 818;
    const jogCy = 118;
    dEls.jogPtr = svgEl("line", {
      x1: jogCx,
      y1: jogCy - 24,
      x2: jogCx,
      y2: jogCy - 48,
      class: `ch-svg-jog-ptr ${isA ? "deck-a" : "deck-b"}`,
    });
    els.byControl.set(`JOG_SCRATCH_${deck}`, dEls.jogPtr);
    els.byControl.set(`JOG_BEND_${deck}`, dEls.jogPtr);
    svg.appendChild(dEls.jogPtr);

    // Transport buttons: SYNC, CUE, PLAY
    const trXs = isA ? [60, 118, 176] : [862, 804, 746];
    dEls.sync = bindBtn(svgEl("rect", { x: trXs[0], y: 196, width: 46, height: 24, rx: 5, class: "ch-svg-btn" }), "sync", { deck }, `SYNC_${deck}`);
    dEls.cue = bindBtn(svgEl("circle", { cx: trXs[1] + 22, cy: 238, r: 19, class: "ch-svg-btn" }), "cue", { deck }, `CUE_${deck}`);
    dEls.play = bindBtn(svgEl("circle", { cx: trXs[2] + 22, cy: 238, r: 21, class: "ch-svg-btn" }), "playPause", { deck }, `PLAY_${deck}`);
    svg.append(dEls.sync, dEls.cue, dEls.play);

    // 2x4 Pad Grid (Pads 1..8)
    const padBaseX = isA ? 212 : 630;
    for (let i = 0; i < 8; i++) {
      const col = i % 4;
      const row = Math.floor(i / 4);
      const px = padBaseX + col * 30;
      const py = 186 + row * 38;
      const pad = bindBtn(
        svgEl("rect", { x: px, y: py, width: 26, height: 30, rx: 4, class: "ch-svg-pad", "data-pad-slot": `${deck}:${i}` }),
        "hudPad",
        { deck, slot: i },
        `PAD_${deck}_${i}`
      );
      dEls.pads.push(pad);
      svg.appendChild(pad);
    }

    // 3-Band EQ Pointers (HIGH / MID / LOW)
    const eqCx = isA ? 382 : 578;
    [
      { band: "high", cy: 82, ctrl: `HIGH_${deck}` },
      { band: "mid", cy: 134, ctrl: `MEDIUM_${deck}` },
      { band: "low", cy: 186, ctrl: `BASS_${deck}` },
    ].forEach((eq) => {
      const line = svgEl("line", { x1: eqCx, y1: eq.cy, x2: eqCx, y2: eq.cy - 12, class: "ch-svg-eq-ptr" });
      dEls.eq[eq.band] = { el: line, cx: eqCx, cy: eq.cy };
      els.byControl.set(eq.ctrl, line);
      svg.appendChild(line);
    });

    // Level Fader Thumb (y 132..216 -> 84px span; vol 1=top, 0=bottom)
    const lvX = isA ? 430 : 510;
    dEls.volThumb = svgEl("rect", { x: lvX, y: 144, width: 20, height: 12, rx: 3, class: "ch-svg-thumb" });
    els.byControl.set(`LEVEL_${deck}`, dEls.volThumb);
    svg.appendChild(dEls.volThumb);

    // 8-Segment VU Meter (bottom-up)
    const vuX = isA ? 464 : 484;
    for (let s = 0; s < 8; s++) {
      const vy = 207 - s * 11;
      const seg = svgEl("rect", { x: vuX, y: vy, width: 12, height: 8, rx: 1.5, class: "ch-svg-vu" });
      dEls.vu.push(seg);
      svg.appendChild(seg);
    }
  }

  // Center Controls: BROWSE encoder, MAGIC, REC (1-touch Stop All FX; SHIFT: Loop Capture), SCRATCH, Crossfader thumb
  els.center.browse = bindBtn(svgEl("circle", { cx: 480, cy: 40, r: 17, class: "ch-svg-btn" }), "browsePush", {}, "BROWSE_ENCODER");
  els.center.magic = bindBtn(svgEl("rect", { x: 408, y: 74, width: 42, height: 22, rx: 4, class: "ch-svg-btn" }), "toggleMagic", {}, "MAGIC");
  els.center.rec = bindBtn(
    svgEl("rect", {
      x: 459,
      y: 74,
      width: 42,
      height: 22,
      rx: 4,
      class: "ch-svg-btn",
      "aria-label": "REC · 모든 효과 종료 (SHIFT: 루프캡처)",
      "data-tooltip": "REC · 모든 효과 종료 (SHIFT: 루프캡처)",
    }),
    "stopAllFx",
    {},
    "STOP_ALL_FX_REC"
  );
  const recTip = svgEl("title");
  recTip.textContent = "REC · 모든 효과 종료 (SHIFT: 루프캡처)";
  els.center.rec.appendChild(recTip);
  els.byControl.set("REC", els.center.rec);
  els.byControl.set("MC_TALK_REC", els.center.rec);
  els.center.scratch = bindBtn(svgEl("rect", { x: 510, y: 74, width: 42, height: 22, rx: 4, class: "ch-svg-btn" }), "toggleScratch", {}, "SCRATCH");
  els.center.xfThumb = svgEl("rect", { x: 472, y: 235, width: 16, height: 22, rx: 3, class: "ch-svg-thumb" });
  els.byControl.set("XFADER", els.center.xfThumb);
  svg.append(els.center.browse, els.center.magic, els.center.rec, els.center.scratch, els.center.xfThumb);

  // Minimal high-value labels (6 crisp text nodes total)
  const labels = [
    [142, 122, "A"],
    [818, 122, "B"],
    [480, 43, "BRW"],
    [429, 88, "MAG"],
    [480, 88, "REC"],
    [531, 88, "SCR"],
  ];
  for (const [x, y, txt] of labels) {
    const t = svgEl("text", { x, y, class: "ch-svg-lbl" });
    t.textContent = txt;
    svg.appendChild(t);
  }

  return { svg, els };
}

// ==================== CONSOLE MIRROR CONTROLLER CORE ====================
function resolveBeatPatternIndex(beat) {
  if (!beat) return -1;
  if (typeof beat.patternIndex === "number" && beat.patternIndex >= 0 && beat.patternIndex < 7) {
    return beat.patternIndex;
  }
  if (beat.patternId) {
    const idx = BEAT_PATTERN_IDS.indexOf(String(beat.patternId).toLowerCase());
    if (idx >= 0) return idx;
  }
  return -1;
}

function resolvePendingPatternIndex(beat) {
  if (!beat) return -1;
  if (typeof beat.pendingPatternIndex === "number" && beat.pendingPatternIndex >= 0 && beat.pendingPatternIndex < 7) {
    return beat.pendingPatternIndex;
  }
  if (beat.pendingPatternId) {
    const idx = BEAT_PATTERN_IDS.indexOf(String(beat.pendingPatternId).toLowerCase());
    if (idx >= 0) return idx;
  }
  return -1;
}

function formatBeatChipStatus(beat) {
  if (!beat || (!beat.playing && !beat.buildupActive)) {
    return { visible: false, text: "", kind: "" };
  }
  const idx = resolveBeatPatternIndex(beat);
  const patLabel = (idx >= 0 ? MAGIC_BEAT_SHORT[idx] : "") || beat.patternShort || beat.patternName || "BEAT";
  const bpmNum = Number(beat.bpm);
  const bpmStr = Number.isFinite(bpmNum) && bpmNum > 0 ? `${Math.round(bpmNum)} BPM` : "";
  if (beat.buildupActive) {
    return { visible: true, text: bpmStr ? `BUILD-UP · ${bpmStr}` : "BUILD-UP", kind: "buildup" };
  }
  if (beat.breakActive) {
    return { visible: true, text: bpmStr ? `BREAK · ${patLabel} ${bpmStr}` : `BREAK · ${patLabel}`, kind: "break" };
  }
  return {
    visible: true,
    text: bpmStr ? `LIVE BEAT · ${patLabel} ${bpmStr}` : `LIVE BEAT · ${patLabel}`,
    kind: "live",
  };
}

function formatQuickSlotLabel(rawLabel, idx) {
  const s = String(rawLabel || "").trim();
  if (!s) return `Q${idx + 1}`;
  if (s.length <= 5) return s;
  const firstToken = s.split(/\s+/)[0] || "";
  if (firstToken.length >= 2 && firstToken.length <= 5) return firstToken;
  return s.slice(0, 5).trim() || `Q${idx + 1}`;
}

function createMirrorRenderer({ onVirtualCmd, padCellsA, padCellsB, modeChipA, modeChipB, beatChip } = {}) {
  const { svg, els } = buildHerculesMirrorSvg(onVirtualCmd);
  const prev = new Map();
  const hitTimers = new WeakMap();
  const padMode = { A: "CUE", B: "CUE" };
  let lastDeckSnap = null;

  function diffSet(key, val, apply) {
    if (prev.get(key) === val) return;
    prev.set(key, val);
    apply(val);
  }

  function resolveEffectiveMode(deck, extra = {}) {
    if (extra.magicMode) {
      return (extra.remixBank || extra.remixMode) ? "REMIX" : extra.funBank ? "SAMPLER" : "MAGIC";
    }
    return padMode[deck] || "CUE";
  }

  function getPadInfo(deck, deckState, mode, idx, extra = {}, beat = null, quickCtx = null) {
    if (mode === "CUE") {
      const t = deckState?.hotCues?.[idx];
      const lit = t !== null && t !== undefined;
      return { lit, pending: false, color: null, label: lit ? `${idx + 1}:${fmtCueTime(t)}` : `CUE ${idx + 1}`, title: "" };
    }
    if (mode === "FX") {
      const k = FX_PAD_KEYS[idx];
      const lit = Boolean(deckState?.fx?.[k]);
      return { lit, pending: false, color: null, label: FX_PAD_SHORT[idx], title: "" };
    }
    if (mode === "LOOP") {
      const beats = LOOP_PAD_BEATS[idx];
      const lit = Boolean(deckState?.loopActive && deckState?.loopBeats === beats);
      return { lit, pending: false, color: null, label: LOOP_PAD_SHORT[idx], title: "" };
    }
    if (mode === "MAGIC") {
      const label = MAGIC_BEAT_SHORT[idx] || MAGIC_DRUM_SHORT[idx] || `PAD ${idx + 1}`;
      if (idx === 7) {
        const buildupOn = Boolean(beat?.buildupActive);
        return { lit: buildupOn, pending: false, color: buildupOn ? "#22d3ee" : null, label, title: "" };
      }
      const activeIdx = resolveBeatPatternIndex(beat);
      const pendingIdx = resolvePendingPatternIndex(beat);
      const lit = Boolean(beat?.playing && activeIdx === idx);
      const pending = Boolean(beat?.playing && pendingIdx === idx && pendingIdx !== activeIdx);
      const color = lit ? (beat?.breakActive ? "#22d3ee" : "#ec4899") : null;
      return { lit, pending, color, label, title: "" };
    }
    if (mode === "REMIX") {
      return { lit: false, pending: false, color: null, label: REMIX_PAD_SHORT[idx], title: "" };
    }
    // SAMPLER: Deck A mirrors Quick Songs when enabled and not in magic/remix
    if (deck === "A" && quickCtx?.enabled) {
      const slot = Array.isArray(quickCtx.slots) ? quickCtx.slots[idx] : null;
      const rawLabel = slot && !slot.empty ? String(slot.label || "").trim() : "";
      const isEmpty = !slot || slot.empty === true || !rawLabel;
      const lit = Boolean(!isEmpty && slot.playing);
      return {
        lit,
        pending: false,
        color: lit ? "#22d3ee" : "#f59e0b",
        label: isEmpty ? `Q${idx + 1}` : formatQuickSlotLabel(rawLabel, idx),
        title: isEmpty ? `퀵송 ${idx + 1} (비어 있음)` : `퀵송 ${idx + 1}: ${rawLabel}`,
      };
    }
    // SAMPLER (Deck B or Left Quick Songs disabled)
    const custom = extra.customPadLabels?.[idx];
    return { lit: Boolean(extra.playingClips?.[idx]), pending: false, color: null, label: custom || SAMPLER_DEFAULT_SHORT[idx], title: "" };
  }

  function pulseControl(controlName) {
    if (!controlName) return;
    const node = els.byControl.get(controlName);
    if (!node) return;
    node.classList.add("hud-hit");
    clearTimeout(hitTimers.get(node));
    hitTimers.set(
      node,
      setTimeout(() => node.classList.remove("hud-hit"), 180)
    );
  }

  function setPadMode(deckId, mode) {
    const id = deckId === "B" ? "B" : "A";
    const upper = String(mode || "CUE").toUpperCase();
    if (!MODE_THEMES[upper]) return;
    padMode[id] = upper;
  }

  function updateFromState(snap, extra = {}) {
    if (!snap && !extra) return;
    if (snap && (snap.deckA || snap.deckB)) lastDeckSnap = snap;
    const effSnap = snap && (snap.deckA || snap.deckB) ? snap : (lastDeckSnap || snap || {});
    const beat = (extra && "beat" in extra)
      ? extra.beat
      : (snap && "beat" in snap)
        ? snap.beat
        : null;

    const effExtra = { ...extra };
    if (effExtra.magicMode === undefined && snap?.magicMode !== undefined) effExtra.magicMode = snap.magicMode;
    if (effExtra.remixBank === undefined && effExtra.remixMode === undefined && (snap?.remixBank !== undefined || snap?.remixMode !== undefined)) {
      effExtra.remixBank = Boolean(snap.remixBank || snap.remixMode);
    }
    if (effExtra.funBank === undefined && snap?.funBank !== undefined) effExtra.funBank = snap.funBank;
    if (effExtra.shiftA === undefined && effExtra.shiftB === undefined && (effExtra.shift !== undefined || snap?.shift !== undefined)) {
      const sh = Boolean(effExtra.shift ?? snap?.shift);
      effExtra.shiftA = sh;
      effExtra.shiftB = sh;
    }

    if (effExtra.padModeA) setPadMode("A", effExtra.padModeA);
    if (effExtra.padModeB) setPadMode("B", effExtra.padModeB);
    if (effExtra.padMode && typeof effExtra.padMode === "object") {
      if (effExtra.padMode.A && !effExtra.padModeA) setPadMode("A", effExtra.padMode.A);
      if (effExtra.padMode.B && !effExtra.padModeB) setPadMode("B", effExtra.padMode.B);
    }

    const quickSlots = (extra && "quickSlots" in extra)
      ? extra.quickSlots
      : (snap && "quickSlots" in snap)
        ? snap.quickSlots
        : effExtra.quickSlots;
    const rawLeftQuick = (extra && "leftSamplerQuickSongs" in extra)
      ? extra.leftSamplerQuickSongs
      : (snap && "leftSamplerQuickSongs" in snap)
        ? snap.leftSamplerQuickSongs
        : effExtra.leftSamplerQuickSongs;
    const hasQuickInfo = Array.isArray(quickSlots) || rawLeftQuick !== undefined;
    const leftQuickEnabled = hasQuickInfo && rawLeftQuick !== false;
    const quickCtx = { enabled: leftQuickEnabled, slots: Array.isArray(quickSlots) ? quickSlots : [] };

    if (beatChip) {
      const bStatus = formatBeatChipStatus(beat);
      const bKey = bStatus.visible ? `${bStatus.kind}|${bStatus.text}` : "off";
      diffSet("beatChip", bKey, () => {
        beatChip.hidden = !bStatus.visible;
        if (bStatus.visible) {
          beatChip.textContent = bStatus.text;
          beatChip.classList.toggle("is-break", bStatus.kind === "break");
          beatChip.classList.toggle("is-buildup", bStatus.kind === "buildup");
        } else {
          beatChip.classList.remove("is-break", "is-buildup");
        }
      });
    }

    if (effSnap.crossfader !== undefined) {
      const xf = clamp(effSnap.crossfader ?? 0.5, 0, 1);
      const xfDx = Math.round((xf - 0.5) * 124);
      diffSet("xf", xfDx, (dx) => {
        els.center.xfThumb.style.transform = `translate3d(${dx}px, 0, 0)`;
      });
    }

    diffSet("magic", Boolean(effExtra.magicMode || beat?.playing || beat?.buildupActive), (on) => els.center.magic.classList.toggle("is-on-pink", on));
    const deckHasFx = (d) => Boolean(
      d && (
        d.halftime ||
        d.echoFreezeActive ||
        (d.fx && Object.values(d.fx).some(Boolean)) ||
        Math.abs(Number(d.filter) || 0) > 0.08
      )
    );
    const anyFxActive = Boolean(
      effSnap.talkoverActive ||
      effExtra.talkoverActive ||
      beat?.playing ||
      beat?.buildupActive ||
      deckHasFx(effSnap.deckA) ||
      deckHasFx(effSnap.deckB)
    );
    diffSet("recFxActive", anyFxActive, (on) => {
      els.center.rec.classList.toggle("is-on-a", on);
      els.center.rec.classList.remove("is-on-amber");
    });
    if (effSnap.scratchMode !== undefined) {
      diffSet("scratch", Boolean(effSnap.scratchMode), (on) => els.center.scratch.classList.toggle("is-on-cyan", on));
    }

    const blink = Math.floor(Date.now() / 420) % 2 === 0;
    const syncLit = Boolean(effSnap.beatmatch?.ready && effSnap.beatmatch?.bpmMatched);

    for (const deck of ["A", "B"]) {
      const d = deck === "A" ? effSnap.deckA : effSnap.deckB;
      const dEls = els[deck];
      const isA = deck === "A";
      const onCls = isA ? "is-on-a" : "is-on-b";

      if (d) {
        const playKey = d.isPlaying ? "play" : d.loaded ? (blink ? "blink" : "idle") : "off";
        diffSet(`play_${deck}`, playKey, (k) => {
          dEls.play.classList.toggle("is-on-green", k === "play");
          dEls.play.classList.toggle("is-on-amber", k === "blink");
        });
        diffSet(`cue_${deck}`, Boolean(d.loaded), (on) => dEls.cue.classList.toggle("is-on-amber", on));
        diffSet(`sync_${deck}`, syncLit, (on) => dEls.sync.classList.toggle("is-on-cyan", on));
        diffSet(`pfl_${deck}`, Boolean(d.pfl), (on) => dEls.pfl.classList.toggle("is-on-amber", on));
        diffSet(`load_${deck}`, Boolean(d.loaded), (on) => dEls.load.classList.toggle(onCls, on));
        const shiftOn = Boolean(deck === "A" ? effExtra.shiftA : effExtra.shiftB);
        diffSet(`shift_${deck}`, shiftOn, (on) => dEls.shift.classList.toggle("is-on-amber", on));

        // Pitch thumb (-1..+1 -> +72px..-72px)
        const pitchDy = Math.round(-clamp(d.pitch ?? 0, -1, 1) * 72);
        diffSet(`pitch_${deck}`, pitchDy, (dy) => {
          dEls.pitchThumb.style.transform = `translate3d(0, ${dy}px, 0)`;
        });

        // Volume fader thumb (0..1 -> +66px..0px relative to top y=144)
        const volDy = Math.round((1 - clamp(d.volume ?? 0.85, 0, 1)) * 72 - 12);
        diffSet(`vol_${deck}`, volDy, (dy) => {
          dEls.volThumb.style.transform = `translate3d(0, ${dy}px, 0)`;
        });

        // Jog platter rotation (quantized to 4 deg steps to cut style writes!)
        const jogDeg = Math.round((((d.currentTime || 0) * 200) % 360) / 4) * 4;
        const jogCx = isA ? 142 : 818;
        diffSet(`jog_${deck}`, jogDeg, (deg) => {
          dEls.jogPtr.setAttribute("transform", `rotate(${deg} ${jogCx} 118)`);
        });

        // 3-Band EQ pointers (-1..+1 -> -135..+135 deg)
        for (const band of ["high", "mid", "low"]) {
          const deg = Math.round(clamp(d.eq?.[band] ?? 0, -1, 1) * 135);
          diffSet(`eq_${deck}_${band}`, deg, (angle) => {
            const item = dEls.eq[band];
            item.el.setAttribute("transform", `rotate(${angle} ${item.cx} ${item.cy})`);
          });
        }

        // 8-Segment VU Meter
        const vuVal = d.isPlaying ? clamp(d.vu ?? 0, 0, 1) : 0;
        let litSegs = 0;
        for (let i = 0; i < 8; i++) if (vuVal >= VU_THRESHOLDS[i]) litSegs = i + 1;
        diffSet(`vu_${deck}`, litSegs, (cnt) => {
          for (let i = 0; i < 8; i++) {
            const cls = i < cnt ? (i >= 6 ? "ch-svg-vu vu-hi" : i >= 4 ? "ch-svg-vu vu-mid" : "ch-svg-vu vu-lo") : "ch-svg-vu";
            dEls.vu[i].setAttribute("class", cls);
          }
        });
      }

      // Mode LEDs & 6-color themed 8 pads (updates cleanly even on beat-only partial snapshots)
      const effMode = resolveEffectiveMode(deck, effExtra);
      const isLeftQuick = deck === "A" && effMode === "SAMPLER" && !effExtra.magicMode && !(effExtra.remixBank || effExtra.remixMode) && quickCtx.enabled;
      const theme = isLeftQuick
        ? { color: "#f59e0b", bg: "rgba(245, 158, 11, 0.22)", label: "퀵송" }
        : (MODE_THEMES[effMode] || MODE_THEMES.CUE);
      const modeDiffKey = isLeftQuick ? "SAMPLER_QUICK" : effMode;
      diffSet(`mode_${deck}`, modeDiffKey, () => {
        for (const key of ["CUE", "FX", "SAMPLER", "LOOP"]) {
          const led = dEls.modeLeds[key];
          const isCur = key === effMode || (key === "CUE" && (effMode === "MAGIC" || effMode === "REMIX"));
          led.style.fill = isCur ? theme.color : "";
          led.style.stroke = isCur ? "#ffffff" : "";
        }
        const chip = deck === "A" ? modeChipA : modeChipB;
        if (chip) {
          chip.textContent = `${deck}: ${theme.label}`;
          chip.style.borderColor = theme.color;
          chip.style.color = theme.color;
          chip.style.background = theme.bg;
        }
      });

      const cells = deck === "A" ? padCellsA : padCellsB;
      const deckQuickCtx = isLeftQuick ? quickCtx : null;
      for (let i = 0; i < 8; i++) {
        const info = getPadInfo(deck, d, effMode, i, effExtra, beat, deckQuickCtx);
        const padAccent = info.color || theme.color;
        const pKey = `${modeDiffKey}|${info.lit ? 1 : 0}|${info.pending ? 1 : 0}|${padAccent}|${info.label}|${info.title || ""}`;
        diffSet(`pad_${deck}_${i}`, pKey, () => {
          const padRect = dEls.pads[i];
          padRect.classList.toggle("is-active", Boolean(info.lit));
          padRect.classList.toggle("is-pending", Boolean(info.pending));
          padRect.style.fill = info.lit ? padAccent : theme.bg;
          padRect.style.stroke = info.lit ? "#ffffff" : info.pending ? "#22d3ee" : padAccent;
          if (cells && cells[i]) {
            cells[i].textContent = info.label;
            cells[i].title = info.title || "";
            cells[i].classList.toggle("lit", Boolean(info.lit));
            cells[i].classList.toggle("is-active", Boolean(info.lit));
            cells[i].classList.toggle("is-pending", Boolean(info.pending));
            cells[i].style.background = info.lit ? padAccent : theme.bg;
            cells[i].style.borderColor = info.pending ? "#22d3ee" : padAccent;
          }
        });
      }
    }
  }

  return {
    svg,
    els,
    padMode,
    setPadMode,
    pulseControl,
    updateFromState,
    update: updateFromState,
  };
}

// ==================== MAIN STUDIO FACTORY: createConsoleHud(ctx) ====================
export function createConsoleHud(ctx = {}) {
  injectConsoleHudStyles();

  const onVirtualCmd = (cmd, payload) => {
    if (cmd === "hudPadMode") {
      mirror.setPadMode(payload.deck, payload.mode);
      if (ctx.engine?.getSnapshot) mirror.updateFromState(ctx.engine.getSnapshot(), lastExtra);
      return;
    }
    if (cmd === "hudPad") {
      const m = mirror.padMode[payload.deck] || "CUE";
      if (m === "CUE") ctx.onCmd?.("hotCue", { deck: payload.deck, index: payload.slot });
      else if (m === "FX") ctx.onCmd?.("toggleFx", { deck: payload.deck, fx: FX_PAD_KEYS[payload.slot] });
      else if (m === "LOOP") ctx.onCmd?.("autoLoop", { deck: payload.deck, beats: LOOP_PAD_BEATS[payload.slot] });
      else ctx.onCmd?.("sampler", { deck: payload.deck, slot: payload.slot });
      return;
    }
    ctx.onCmd?.(cmd, payload);
  };

  let lastExtra = {};

  // ---------- 1. Collapsible PC Console Mirror Drawer (hotkey H) ----------
  const drawer = document.createElement("aside");
  drawer.id = "consoleMirrorHud";
  drawer.className = "ch-mirror-drawer";
  drawer.hidden = true;
  drawer.setAttribute("aria-label", "가상 콘솔 미러 HUD");

  const drawerHead = document.createElement("div");
  drawerHead.className = "ch-mirror-head";
  const drawerTitle = document.createElement("div");
  drawerTitle.className = "ch-mirror-title";
  const titleTxt = document.createElement("span");
  titleTxt.textContent = "HERCULES UNIVERSAL DJ MIRROR HUD";
  const modeChipA = document.createElement("span");
  modeChipA.className = "ch-mode-chip";
  modeChipA.textContent = "A: CUE";
  const modeChipB = document.createElement("span");
  modeChipB.className = "ch-mode-chip";
  modeChipB.textContent = "B: CUE";
  const beatChip = document.createElement("span");
  beatChip.className = "ch-beat-chip";
  beatChip.hidden = true;
  drawerTitle.append(titleTxt, modeChipA, modeChipB, beatChip);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ch-mirror-close";
  closeBtn.textContent = "닫기 (H)";
  closeBtn.addEventListener("click", () => mirror.toggleVisible(false));
  drawerHead.append(drawerTitle, closeBtn);

  const svgWrap = document.createElement("div");
  svgWrap.className = "ch-mirror-svg-wrap";

  const padStrips = document.createElement("div");
  padStrips.className = "ch-pad-strips";
  const padCellsA = [];
  const padCellsB = [];
  for (const deck of ["A", "B"]) {
    const strip = document.createElement("div");
    strip.className = "ch-pad-strip";
    for (let i = 0; i < 8; i++) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "ch-pad-cell";
      cell.textContent = `${i + 1}`;
      cell.addEventListener("click", () => onVirtualCmd("hudPad", { deck, slot: i }));
      strip.appendChild(cell);
      (deck === "A" ? padCellsA : padCellsB).push(cell);
    }
    padStrips.appendChild(strip);
  }

  const renderer = createMirrorRenderer({ onVirtualCmd, padCellsA, padCellsB, modeChipA, modeChipB, beatChip });
  svgWrap.appendChild(renderer.svg);
  drawer.append(drawerHead, svgWrap, padStrips);
  document.body.appendChild(drawer);

  function applyMirrorUpdate(snap, extra) {
    if (extra && typeof extra === "object") {
      lastExtra = { ...lastExtra, ...extra };
    }
    if (snap && typeof snap === "object") {
      if ("beat" in snap && !(extra && "beat" in extra)) {
        lastExtra = { ...lastExtra, beat: snap.beat };
      }
      if ("quickSlots" in snap && !(extra && "quickSlots" in extra)) {
        lastExtra = { ...lastExtra, quickSlots: snap.quickSlots };
      }
      if ("leftSamplerQuickSongs" in snap && !(extra && "leftSamplerQuickSongs" in extra)) {
        lastExtra = { ...lastExtra, leftSamplerQuickSongs: snap.leftSamplerQuickSongs };
      }
    }
    if (!drawer.hidden) renderer.updateFromState(snap, lastExtra);
  }

  const mirror = {
    el: drawer,
    beatChipEl: beatChip,
    padMode: renderer.padMode,
    isVisible() {
      return !drawer.hidden;
    },
    toggleVisible(force) {
      const next = force !== undefined ? Boolean(force) : drawer.hidden;
      drawer.hidden = !next;
      drawer.dataset.overlayOpen = next ? "true" : "false";
      if (next && ctx.engine?.getSnapshot) {
        renderer.updateFromState(ctx.engine.getSnapshot(), lastExtra);
      } else if (next) {
        renderer.updateFromState(null, lastExtra);
      }
      return next;
    },
    setPadMode(deckId, mode) {
      renderer.setPadMode(deckId, mode);
    },
    pulseControl(name) {
      if (!drawer.hidden) renderer.pulseControl(name);
    },
    updateFromState: applyMirrorUpdate,
    update: applyMirrorUpdate,
  };

  // ---------- 2. BigTouchHud (Single Reused Center-Top Arc Gauge Card) ----------
  const bthEl = document.createElement("div");
  bthEl.id = "bigTouchHud";
  bthEl.setAttribute("aria-live", "polite");

  const gaugeSvg = svgEl("svg", { class: "bth-gauge", viewBox: "0 0 48 48" });
  const ARC_CIRC = 2 * Math.PI * 18;
  const ARC_SPAN = ARC_CIRC * 0.75; // 270 deg arc
  const bgCircle = svgEl("circle", {
    cx: 24,
    cy: 24,
    r: 18,
    fill: "none",
    stroke: "#243045",
    "stroke-width": 4.5,
    "stroke-linecap": "round",
    "stroke-dasharray": `${ARC_SPAN.toFixed(1)} ${ARC_CIRC.toFixed(1)}`,
    transform: "rotate(135 24 24)",
  });
  const valCircle = svgEl("circle", {
    cx: 24,
    cy: 24,
    r: 18,
    fill: "none",
    stroke: "#22d3ee",
    "stroke-width": 4.5,
    "stroke-linecap": "round",
    "stroke-dasharray": `${ARC_SPAN.toFixed(1)} ${ARC_CIRC.toFixed(1)}`,
    "stroke-dashoffset": (ARC_SPAN * 0.5).toFixed(1),
    transform: "rotate(135 24 24)",
  });
  gaugeSvg.append(bgCircle, valCircle);

  const bthInfo = document.createElement("div");
  bthInfo.className = "bth-info";
  const bthLabel = document.createElement("div");
  bthLabel.className = "bth-label";
  const bthValue = document.createElement("div");
  bthValue.className = "bth-value";
  bthInfo.append(bthLabel, bthValue);
  bthEl.append(gaugeSvg, bthInfo);
  document.body.appendChild(bthEl);

  let bigTouchEnabled = true;
  let bigTouchHideTimer = null;

  const bigTouch = {
    el: bthEl,
    setEnabled(enabled) {
      bigTouchEnabled = Boolean(enabled);
      if (!bigTouchEnabled) bthEl.classList.remove("visible");
    },
    isEnabled() {
      return bigTouchEnabled;
    },
    flashControl(label, valueText, norm01 = 0.5, accentHex = "#22d3ee") {
      if (!bigTouchEnabled) return;
      const n = clamp(norm01, 0, 1);
      const offset = ARC_SPAN * (1 - n);
      bthLabel.textContent = String(label || "");
      bthValue.textContent = String(valueText ?? "");
      valCircle.style.stroke = accentHex || "#22d3ee";
      valCircle.setAttribute("stroke-dashoffset", offset.toFixed(1));
      bthEl.style.borderColor = accentHex || "#22d3ee";
      bthEl.classList.add("visible");
      clearTimeout(bigTouchHideTimer);
      bigTouchHideTimer = setTimeout(() => {
        bthEl.classList.remove("visible");
      }, 900);
    },
  };

  // ---------- 3. ShiftBorderGlow + Live SHIFT Guide Cheat-Sheet Overlay ----------
  const shiftGlowEl = document.createElement("div");
  shiftGlowEl.id = "shiftBorderGlow";
  shiftGlowEl.innerHTML = `<span class="shift-hold-pill">SHIFT HOLD</span>`;
  document.body.appendChild(shiftGlowEl);

  const shiftGlow = {
    el: shiftGlowEl,
    setShiftActive(active) {
      const on = Boolean(active);
      document.body.classList.toggle("hw-shift-active", on);
    },
  };

  const shiftGuideEl = document.createElement("section");
  shiftGuideEl.id = "shiftGuideOverlay";
  shiftGuideEl.setAttribute("aria-label", "Hercules SHIFT 단축 조작 안내");
  shiftGuideEl.dataset.overlayOpen = "false";

  const sgHead = document.createElement("div");
  sgHead.className = "sg-head";
  const sgHeadLeft = document.createElement("div");
  sgHeadLeft.className = "sg-head-left";
  const sgBadge = document.createElement("span");
  sgBadge.className = "sg-badge";
  sgBadge.textContent = "SHIFT HOLD";
  const sgTitle = document.createElement("span");
  sgTitle.className = "sg-title";
  sgTitle.textContent = "Hercules SHIFT 단축 조작 | REC / Esc -> 모든 효과 종료";
  const sgHitPill = document.createElement("span");
  sgHitPill.className = "sg-hit-pill";
  sgHitPill.textContent = "";
  sgHeadLeft.append(sgBadge, sgTitle, sgHitPill);

  const sgCloseBtn = document.createElement("button");
  sgCloseBtn.type = "button";
  sgCloseBtn.className = "sg-close-btn";
  sgCloseBtn.textContent = "닫기";
  sgHead.append(sgHeadLeft, sgCloseBtn);

  const sgDecksGrid = document.createElement("div");
  sgDecksGrid.className = "sg-decks-grid";
  const shiftTileMap = new Map();
  const shiftHitTimers = new Map();
  let sgHitPillTimer = null;

  function makePadColumn(sideCls, colTitle, items) {
    const col = document.createElement("div");
    col.className = `sg-deck-col ${sideCls}`;
    const h = document.createElement("div");
    h.className = "sg-col-title";
    h.textContent = colTitle;
    const grid = document.createElement("div");
    grid.className = "sg-pad-grid";
    items.forEach((it) => {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "sg-tile";
      tile.dataset.shiftKey = it.keyId;
      tile.innerHTML = `<span class="sg-tile-top"><span class="sg-num">${it.num}</span><span class="sg-sub">${it.sub}</span></span><span class="sg-lbl">${it.label}</span>`;
      tile.addEventListener("click", () => {
        if (!shiftGuidePinned) return;
        shiftGuide.flashShiftKey(it.keyId, it.label);
        ctx.onShiftTileClick?.(it.keyId, it);
      });
      shiftTileMap.set(it.keyId, { el: tile, item: it });
      grid.appendChild(tile);
    });
    col.append(h, grid);
    return col;
  }

  sgDecksGrid.append(
    makePadColumn("col-a", "SHIFT + 왼쪽 SAMPLER (재생 덱 A/B 자동)", SHIFT_GUIDE_ITEMS.deckA),
    makePadColumn("col-b", "오른쪽 DECK B (SHIFT + SAMPLER 1~8 - 행사/퀴즈)", SHIFT_GUIDE_ITEMS.deckB)
  );

  const sgTrRow = document.createElement("div");
  sgTrRow.className = "sg-transport-row";
  SHIFT_GUIDE_ITEMS.transport.forEach((it) => {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "sg-tr-tile";
    tile.dataset.shiftKey = it.keyId;
    tile.innerHTML = `<span class="sg-tr-key">${it.num}</span><span class="sg-tr-lbl">${it.label}</span>`;
    tile.addEventListener("click", () => {
      if (!shiftGuidePinned) return;
      shiftGuide.flashShiftKey(it.keyId, `${it.num}: ${it.label}`);
      ctx.onShiftTileClick?.(it.keyId, it);
    });
    shiftTileMap.set(it.keyId, { el: tile, item: it });
    sgTrRow.appendChild(tile);
  });

  shiftGuideEl.append(sgHead, sgDecksGrid, sgTrRow);
  document.body.appendChild(shiftGuideEl);

  let shiftGuideHwActive = false;
  let shiftGuidePinned = false;

  function syncShiftGuideDom() {
    const visible = shiftGuideHwActive || shiftGuidePinned;
    shiftGuideEl.classList.toggle("visible", visible);
    shiftGuideEl.classList.toggle("pinned", shiftGuidePinned);
    shiftGuideEl.dataset.overlayOpen = visible ? "true" : "false";
    sgBadge.textContent = shiftGuideHwActive ? "SHIFT HOLD" : "SHIFT 안내 (고정)";
  }

  sgCloseBtn.addEventListener("click", () => shiftGuide.togglePinned(false));

  const shiftGuide = {
    el: shiftGuideEl,
    setVisible(visible, opts = {}) {
      if (opts && opts.pinned !== undefined) {
        shiftGuidePinned = Boolean(opts.pinned);
      } else {
        shiftGuideHwActive = Boolean(visible);
        if (opts && opts.force && !visible) shiftGuidePinned = false;
      }
      syncShiftGuideDom();
      return this.isVisible();
    },
    setHardwareShift(active) {
      shiftGuideHwActive = Boolean(active);
      syncShiftGuideDom();
    },
    togglePinned(force) {
      shiftGuidePinned = force !== undefined ? Boolean(force) : !shiftGuidePinned;
      syncShiftGuideDom();
      return shiftGuidePinned;
    },
    isVisible() {
      return shiftGuideHwActive || shiftGuidePinned;
    },
    isPinned() {
      return shiftGuidePinned;
    },
    flashShiftKey(keyId, labelOverride = "") {
      const norm = normalizeShiftKeyId(keyId);
      const entry = shiftTileMap.get(norm);
      if (entry) {
        entry.el.classList.add("is-hit");
        clearTimeout(shiftHitTimers.get(norm));
        shiftHitTimers.set(
          norm,
          setTimeout(() => {
            entry.el.classList.remove("is-hit");
            shiftHitTimers.delete(norm);
          }, 600)
        );
      }
      const label = labelOverride || (entry ? `${entry.item.num} ${entry.item.label}` : String(keyId || ""));
      if (label) {
        sgHitPill.textContent = `[실행] ${label}`;
        sgHitPill.classList.add("active");
        clearTimeout(sgHitPillTimer);
        sgHitPillTimer = setTimeout(() => sgHitPill.classList.remove("active"), 700);
      }
    },
  };

  // ---------- 4. GhostPitchGuide (Soft Takeover Pickup Guide) ----------
  const ghostState = {
    A: { mounted: false, wrap: null, marker: null, tag: null, wasLocked: false, unlockTimer: null },
    B: { mounted: false, wrap: null, marker: null, tag: null, wasLocked: false, unlockTimer: null },
  };

  function ensureGhostPitchMounted(deckId, customHost = null) {
    const id = deckId === "B" ? "B" : "A";
    const st = ghostState[id];
    if (st.mounted && st.wrap?.isConnected) return st;
    const host = customHost || document.getElementById(`pitchBox${id}`);
    if (!host) return null;
    const wrap = document.createElement("div");
    wrap.className = "ch-ghost-pitch";
    wrap.dataset.deck = id;
    const marker = document.createElement("div");
    marker.className = "ch-ghost-marker";
    const tag = document.createElement("div");
    tag.className = "ch-ghost-tag";
    wrap.append(marker, tag);
    host.appendChild(wrap);
    st.mounted = true;
    st.wrap = wrap;
    st.marker = marker;
    st.tag = tag;
    return st;
  }

  const ghostPitch = {
    mountPitchGuides(hostA, hostB) {
      if (hostA) ensureGhostPitchMounted("A", hostA);
      if (hostB) ensureGhostPitchMounted("B", hostB);
    },
    updatePitchTakeover(deckId, info = {}) {
      const id = deckId === "B" ? "B" : "A";
      const st = ensureGhostPitchMounted(id);
      if (!st) return;
      const locked = Boolean(info.locked);
      const hwVal = clamp(info.hwVal ?? 0, -1, 1);
      const swVal = clamp(info.swVal ?? 0, -1, 1);

      if (locked) {
        clearTimeout(st.unlockTimer);
        st.wasLocked = true;
        st.wrap.classList.remove("unlocked");
        st.wrap.classList.add("visible");
        // Pitch slider is rotated -90deg: +1 is top (0px), -1 is bottom (42px)
        const yPx = ((1 - hwVal) * 0.5) * 42;
        st.marker.style.transform = `translate3d(0, ${yPx.toFixed(1)}px, 0)`;
        let dir = info.direction;
        if (dir === undefined || dir === null || dir === 0) {
          dir = swVal > hwVal ? "up" : "down";
        } else if (typeof dir === "number") {
          dir = dir > 0 ? "up" : "down";
        }
        st.tag.textContent = dir === "up" ? "^ 올려서 맞춤" : "v 내려서 맞춤";
      } else if (st.wasLocked) {
        st.wasLocked = false;
        st.wrap.classList.add("visible", "unlocked");
        st.tag.textContent = "LOCK 해제";
        clearTimeout(st.unlockTimer);
        st.unlockTimer = setTimeout(() => {
          st.wrap.classList.remove("visible", "unlocked");
        }, 500);
      } else {
        st.wrap.classList.remove("visible", "unlocked");
      }
    },
  };

  // ---------- 5. DeskEdgeGlow (Fixed 8px Bottom Ambient Strips) ----------
  const glowA = document.createElement("div");
  glowA.id = "deskEdgeGlowA";
  glowA.className = "ch-edge-glow";
  const glowB = document.createElement("div");
  glowB.id = "deskEdgeGlowB";
  glowB.className = "ch-edge-glow";
  document.body.append(glowA, glowB);

  let edgeGlowEnabled = true;
  let lastOpA = -1;
  let lastOpB = -1;
  let lastDrop = false;

  const edgeGlow = {
    elA: glowA,
    elB: glowB,
    setEnabled(enabled) {
      edgeGlowEnabled = Boolean(enabled);
      glowA.hidden = !edgeGlowEnabled;
      glowB.hidden = !edgeGlowEnabled;
      if (!edgeGlowEnabled) {
        glowA.style.opacity = "0";
        glowB.style.opacity = "0";
        lastOpA = lastOpB = 0;
      }
    },
    isEnabled() {
      return edgeGlowEnabled;
    },
    update(vuA = 0, vuB = 0, dropPulse = 0) {
      if (!edgeGlowEnabled) return;
      const drop = clamp(dropPulse, 0, 1);
      const opA = drop > 0.35 ? 1 : clamp(vuA > 0.02 ? 0.14 + vuA * 0.86 : 0, 0, 1);
      const opB = drop > 0.35 ? 1 : clamp(vuB > 0.02 ? 0.14 + vuB * 0.86 : 0, 0, 1);
      const isDrop = drop > 0.35;

      if (isDrop !== lastDrop) {
        lastDrop = isDrop;
        glowA.classList.toggle("drop-hit", isDrop);
        glowB.classList.toggle("drop-hit", isDrop);
      }
      if (Math.abs(opA - lastOpA) >= 0.015) {
        lastOpA = opA;
        glowA.style.opacity = opA.toFixed(2);
      }
      if (Math.abs(opB - lastOpB) >= 0.015) {
        lastOpB = opB;
        glowB.style.opacity = opB.toFixed(2);
      }
    },
  };

  // ---------- 6. Pooled Zero-GC GPU Visual Impact Engine (fxBurst) ----------
  const fxLayer = document.createElement("div");
  fxLayer.id = "fxBurstLayer";
  fxLayer.hidden = true;
  fxLayer.setAttribute("aria-hidden", "true");

  const fxEdgeFrame = document.createElement("div");
  fxEdgeFrame.className = "fx-edge-frame";
  const fxRings = [document.createElement("div"), document.createElement("div")];
  fxRings.forEach((r) => { r.className = "fx-ring"; });

  const SPARK_COUNT = 16;
  const fxSparks = [];
  for (let i = 0; i < SPARK_COUNT; i++) {
    const sp = document.createElement("div");
    sp.className = "fx-spark";
    fxSparks.push(sp);
  }
  const fxCallout = document.createElement("div");
  fxCallout.className = "fx-callout";

  fxLayer.append(fxEdgeFrame, ...fxRings, ...fxSparks, fxCallout);
  document.body.appendChild(fxLayer);

  const rippleLayer = document.createElement("div");
  rippleLayer.id = "fxRippleLayer";
  rippleLayer.hidden = true;
  rippleLayer.setAttribute("aria-hidden", "true");
  const ripplePool = [];
  const rippleTimers = [null, null, null];
  for (let i = 0; i < 3; i++) {
    const rp = document.createElement("div");
    rp.className = "fx-ripple";
    ripplePool.push(rp);
    rippleLayer.appendChild(rp);
  }
  document.body.appendChild(rippleLayer);

  const BURST_PRESETS = {
    celebrate:  { color: "#f59e0b", palette: ["#ff2e55", "#f59e0b", "#22d3ee", "#22c55e", "#fde68a"], defaultLabel: "팡파레!" },
    drop:       { color: "#ff2e55", palette: ["#ff2e55", "#fde68a", "#22d3ee", "#f97316"], defaultLabel: "DROP!" },
    transition: { color: "#22d3ee", palette: ["#22d3ee", "#1da1ff", "#a855f7", "#fde68a"], defaultLabel: "MIX TRANSITION" },
    winner:     { color: "#fde68a", palette: ["#fde68a", "#f59e0b", "#ff2e55", "#22d3ee", "#22c55e"], defaultLabel: "당첨!" },
    explosion:  { color: "#ff2e55", palette: ["#ff2e55", "#f97316", "#fde68a", "#ef4444"], defaultLabel: "BOOM!" },
    hit:        { color: "#1da1ff", palette: ["#1da1ff", "#22d3ee", "#fde68a"], defaultLabel: "" },
  };

  let visualFxMode = "lite"; // "off" | "lite" | "full"
  let fxHideTimer = null;
  let fxStartRaf = null;
  let rippleCursor = 0;
  let activeRipples = 0;

  function scheduleNextFrame(fn) {
    if (typeof requestAnimationFrame === "function") return requestAnimationFrame(fn);
    return setTimeout(fn, 0);
  }

  function clearFxClasses() {
    fxEdgeFrame.classList.remove("run");
    fxRings[0].classList.remove("run");
    fxRings[1].classList.remove("run-2");
    fxCallout.classList.remove("run");
    for (let i = 0; i < SPARK_COUNT; i++) fxSparks[i].classList.remove("run");
  }

  const fxBurst = {
    el: fxLayer,
    rippleEl: rippleLayer,
    setMode(mode) {
      const m = mode === "off" || mode === "full" ? mode : "lite";
      visualFxMode = m;
      if (m === "off") {
        clearTimeout(fxHideTimer);
        clearFxClasses();
        fxLayer.hidden = true;
        rippleLayer.hidden = true;
      }
      return visualFxMode;
    },
    getMode() {
      return visualFxMode;
    },
    trigger(kind = "celebrate", opts = {}) {
      if (visualFxMode === "off") return false;
      const preset = BURST_PRESETS[kind] || BURST_PRESETS.celebrate;
      const mainColor = opts.color || preset.color;
      const palette = preset.palette;
      const isFull = visualFxMode === "full";
      const sparkCount = isFull ? 16 : 8;
      const durMs = isFull ? 540 : 420;
      const calloutText = opts.label !== undefined ? String(opts.label || "") : preset.defaultLabel;

      clearTimeout(fxHideTimer);
      if (fxStartRaf !== null) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(fxStartRaf);
        else clearTimeout(fxStartRaf);
        fxStartRaf = null;
      }

      clearFxClasses();
      fxLayer.hidden = false;

      fxRings[0].style.borderColor = mainColor;
      fxRings[1].style.borderColor = palette[1] || mainColor;
      fxEdgeFrame.style.borderColor = mainColor;

      const spreadBase = isFull ? 190 : 140;
      for (let i = 0; i < SPARK_COUNT; i++) {
        const sp = fxSparks[i];
        if (i >= sparkCount) {
          sp.style.opacity = "0";
          continue;
        }
        const angle = (i / sparkCount) * Math.PI * 2 + (i % 2 ? 0.14 : -0.1);
        const dist = spreadBase + ((i * 37) % 95);
        const dx = Math.round(Math.cos(angle) * dist);
        const dy = Math.round(Math.sin(angle) * dist);
        const rot = ((i % 2 ? 1 : -1) * (120 + (i * 23) % 140));
        sp.style.backgroundColor = palette[i % palette.length];
        sp.style.setProperty("--dx", `${dx}px`);
        sp.style.setProperty("--dy", `${dy}px`);
        sp.style.setProperty("--rot", `${rot}deg`);
        sp.style.setProperty("--dur", `${durMs}ms`);
      }

      if (isFull && calloutText) {
        fxCallout.textContent = calloutText;
        fxCallout.style.borderColor = mainColor;
      }

      fxStartRaf = scheduleNextFrame(() => {
        fxStartRaf = null;
        fxRings[0].classList.add("run");
        if (isFull) {
          fxRings[1].classList.add("run-2");
          fxEdgeFrame.classList.add("run");
          if (calloutText) fxCallout.classList.add("run");
        }
        for (let i = 0; i < sparkCount; i++) fxSparks[i].classList.add("run");
      });

      const cleanupMs = isFull && calloutText ? 740 : durMs + 100;
      fxHideTimer = setTimeout(() => {
        clearFxClasses();
        fxLayer.hidden = true;
        fxHideTimer = null;
      }, cleanupMs);
      return true;
    },
    rippleAt(elementOrRect, color = "#22d3ee") {
      if (visualFxMode === "off" || !elementOrRect) return false;
      let cx = 0;
      let cy = 0;
      if (typeof elementOrRect.getBoundingClientRect === "function") {
        const r = elementOrRect.getBoundingClientRect();
        if (!r || (!r.width && !r.height)) return false;
        cx = Math.round(r.left + r.width * 0.5);
        cy = Math.round(r.top + r.height * 0.5);
      } else if (Number.isFinite(elementOrRect.x) && Number.isFinite(elementOrRect.y)) {
        cx = Math.round(elementOrRect.x);
        cy = Math.round(elementOrRect.y);
      } else if (Number.isFinite(elementOrRect.left) && Number.isFinite(elementOrRect.top)) {
        cx = Math.round(elementOrRect.left + (elementOrRect.width || 0) * 0.5);
        cy = Math.round(elementOrRect.top + (elementOrRect.height || 0) * 0.5);
      } else {
        return false;
      }
      const idx = rippleCursor;
      rippleCursor = (rippleCursor + 1) % ripplePool.length;
      const rp = ripplePool[idx];
      clearTimeout(rippleTimers[idx]);
      rp.classList.remove("run");
      rp.style.borderColor = color || "#22d3ee";
      rp.style.setProperty("--rx", `${cx}px`);
      rp.style.setProperty("--ry", `${cy}px`);
      rippleLayer.hidden = false;
      activeRipples++;
      scheduleNextFrame(() => rp.classList.add("run"));
      rippleTimers[idx] = setTimeout(() => {
        rp.classList.remove("run");
        rippleTimers[idx] = null;
        activeRipples = Math.max(0, activeRipples - 1);
        if (activeRipples === 0) rippleLayer.hidden = true;
      }, 280);
      return true;
    },
    destroy() {
      clearTimeout(fxHideTimer);
      for (let i = 0; i < rippleTimers.length; i++) clearTimeout(rippleTimers[i]);
      fxLayer.remove();
      rippleLayer.remove();
    },
  };

  function destroy() {
    clearTimeout(bigTouchHideTimer);
    clearTimeout(sgHitPillTimer);
    for (const t of shiftHitTimers.values()) clearTimeout(t);
    shiftHitTimers.clear();
    clearTimeout(ghostState.A.unlockTimer);
    clearTimeout(ghostState.B.unlockTimer);
    fxBurst.destroy();
    drawer.remove();
    bthEl.remove();
    shiftGlowEl.remove();
    shiftGuideEl.remove();
    glowA.remove();
    glowB.remove();
    ghostState.A.wrap?.remove();
    ghostState.B.wrap?.remove();
  }

  return {
    mirror,
    bigTouch,
    shiftGlow,
    shiftGuide,
    ghostPitch,
    edgeGlow,
    fxBurst,
    // Direct convenience methods matching module contract
    flashControl: bigTouch.flashControl,
    setShiftActive: shiftGlow.setShiftActive,
    setShiftGuideVisible: shiftGuide.setVisible,
    flashShiftKey: shiftGuide.flashShiftKey,
    updatePitchTakeover: ghostPitch.updatePitchTakeover,
    updateEdgeGlow: edgeGlow.update,
    setEdgeGlowEnabled: edgeGlow.setEnabled,
    setBigTouchEnabled: bigTouch.setEnabled,
    triggerBurst: fxBurst.trigger,
    triggerRipple: fxBurst.rippleAt,
    setVisualFxMode: fxBurst.setMode,
    getVisualFxMode: fxBurst.getMode,
    toggleMirror: mirror.toggleVisible,
    setPadMode: mirror.setPadMode,
    pulseControl: mirror.pulseControl,
    updateFromState: mirror.updateFromState,
    update: mirror.update,
    destroy,
  };
}

// ==================== STANDALONE PHONE OLED DASHBOARD (/?mode=hud) ====================
export function mountStandaloneHudMode(options = {}) {
  injectConsoleHudStyles();
  document.body.dataset.view = "hud";
  document.title = "아이디어팩토리 - 콘솔 OLED 미러 HUD";

  const prevRoot = document.getElementById("standaloneHudRoot");
  if (prevRoot) prevRoot.remove();

  const root = document.createElement("main");
  root.id = "standaloneHudRoot";

  // Top telemetry bar
  const top = document.createElement("header");
  top.className = "oled-top";

  const deckInfoA = document.createElement("div");
  deckInfoA.className = "oled-deck-info a";
  const titleA = document.createElement("div");
  titleA.className = "oled-title a";
  titleA.textContent = "DECK A 대기 중";
  const metaA = document.createElement("div");
  metaA.className = "oled-meta";
  metaA.textContent = "120.0 BPM | -00:00";
  deckInfoA.append(titleA, metaA);

  const centerStat = document.createElement("div");
  centerStat.className = "oled-center-stat";
  const bpmEl = document.createElement("div");
  bpmEl.className = "oled-bpm";
  bpmEl.textContent = "120.0";
  const connRow = document.createElement("div");
  connRow.className = "oled-conn-row";
  const connDot = document.createElement("span");
  connDot.className = "oled-dot";
  const connText = document.createElement("span");
  connText.textContent = "연결 중";
  const fsBtn = document.createElement("button");
  fsBtn.type = "button";
  fsBtn.className = "oled-fs-btn";
  fsBtn.textContent = "전체화면";
  fsBtn.addEventListener("click", () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  });
  const oledBeatChip = document.createElement("span");
  oledBeatChip.className = "ch-beat-chip";
  oledBeatChip.hidden = true;
  connRow.append(connDot, connText, oledBeatChip, fsBtn);
  centerStat.append(bpmEl, connRow);

  const deckInfoB = document.createElement("div");
  deckInfoB.className = "oled-deck-info b";
  const titleB = document.createElement("div");
  titleB.className = "oled-title b";
  titleB.textContent = "DECK B 대기 중";
  const metaB = document.createElement("div");
  metaB.className = "oled-meta";
  metaB.textContent = "120.0 BPM | -00:00";
  deckInfoB.append(titleB, metaB);

  top.append(deckInfoA, centerStat, deckInfoB);

  const portraitNote = document.createElement("div");
  portraitNote.className = "oled-portrait-note";
  portraitNote.textContent = "가로 모드로 거치하면 콘솔 상단 OLED 계기판으로 최적화됩니다.";

  const shiftBanner = document.createElement("div");
  shiftBanner.className = "oled-shift-banner";
  shiftBanner.textContent = "SHIFT HOLD | A1~8:처음/하이라이트/페이드/자동넘김/에코/백스핀/슬로모/효과종료 | REC/Esc:모든효과종료 | SHIFT+REC:루프캡처 | MAGIC:1~7비트/8빌드업";

  // Middle full-bleed Console Mirror SVG
  const mid = document.createElement("section");
  mid.className = "oled-mid";

  // Bottom Deck A & B rich OLED Pad Label Strips
  const padsBar = document.createElement("section");
  padsBar.className = "oled-pads-bar";
  const padCellsA = [];
  const padCellsB = [];
  const modeChips = {};

  let ws = null;
  let lastSnap = null;
  let hudExtra = { padModeA: "CUE", padModeB: "CUE", shiftA: false, shiftB: false, magicMode: false };

  function sendWsCmd(cmd, payload = {}) {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify({ type: "cmd", cmd, payload }));
    }
  }

  function handleHudTap(cmd, payload) {
    if (cmd === "hudPadMode") {
      renderer.setPadMode(payload.deck, payload.mode);
      hudExtra[payload.deck === "A" ? "padModeA" : "padModeB"] = payload.mode;
      if (lastSnap) renderer.updateFromState(lastSnap, hudExtra);
      return;
    }
    if (cmd === "hudPad") {
      const m = renderer.padMode[payload.deck] || "CUE";
      if (m === "CUE") sendWsCmd("hotCue", { deck: payload.deck, index: payload.slot });
      else if (m === "FX") sendWsCmd("toggleFx", { deck: payload.deck, fx: FX_PAD_KEYS[payload.slot] });
      else if (m === "LOOP") sendWsCmd("autoLoop", { deck: payload.deck, beats: LOOP_PAD_BEATS[payload.slot] });
      else sendWsCmd("sampler", { deck: payload.deck, slot: payload.slot });
      return;
    }
    sendWsCmd(cmd, payload);
  }

  for (const deck of ["A", "B"]) {
    const bank = document.createElement("div");
    bank.className = "oled-pad-bank";
    const bHead = document.createElement("div");
    bHead.className = "oled-bank-head";
    const lbl = document.createElement("span");
    lbl.textContent = `DECK ${deck} PADS (1-8)`;
    const chip = document.createElement("span");
    chip.className = "ch-mode-chip";
    chip.textContent = `${deck}: CUE`;
    modeChips[deck] = chip;
    bHead.append(lbl, chip);

    const grid = document.createElement("div");
    grid.className = "oled-bank-grid";
    for (let i = 0; i < 8; i++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "oled-pad-btn";
      btn.textContent = `CUE ${i + 1}`;
      btn.addEventListener("click", () => handleHudTap("hudPad", { deck, slot: i }));
      grid.appendChild(btn);
      (deck === "A" ? padCellsA : padCellsB).push(btn);
    }
    bank.append(bHead, grid);
    padsBar.appendChild(bank);
  }

  const renderer = createMirrorRenderer({
    onVirtualCmd: handleHudTap,
    padCellsA,
    padCellsB,
    modeChipA: modeChips.A,
    modeChipB: modeChips.B,
    beatChip: oledBeatChip,
  });
  mid.appendChild(renderer.svg);

  root.append(top, shiftBanner, portraitNote, mid, padsBar);
  document.body.appendChild(root);

  let oledShiftHitTimer = null;
  function syncOledShiftOverlay() {
    const shiftOn = Boolean(hudExtra.shiftActive || hudExtra.shiftA || hudExtra.shiftB);
    root.classList.toggle("oled-shift-on", shiftOn);
    if (!shiftOn) {
      if (lastSnap) renderer.updateFromState(lastSnap, hudExtra);
      return;
    }
    modeChips.A.textContent = "A: SHIFT 재생덱(A/B 자동)";
    modeChips.A.style.borderColor = "#f59e0b";
    modeChips.A.style.color = "#fde68a";
    modeChips.A.style.background = "rgba(245, 158, 11, 0.22)";
    modeChips.B.textContent = "B: SHIFT 행사/퀴즈";
    modeChips.B.style.borderColor = "#f59e0b";
    modeChips.B.style.color = "#fde68a";
    modeChips.B.style.background = "rgba(245, 158, 11, 0.22)";
    SHIFT_GUIDE_ITEMS.deckA.forEach((it, idx) => {
      const btn = padCellsA[idx];
      if (!btn) return;
      btn.textContent = `${it.num} ${it.label}`;
      btn.classList.remove("lit");
      btn.style.background = "rgba(255, 46, 85, 0.2)";
      btn.style.borderColor = "#f59e0b";
    });
    SHIFT_GUIDE_ITEMS.deckB.forEach((it, idx) => {
      const btn = padCellsB[idx];
      if (!btn) return;
      btn.textContent = `${it.num} ${it.label}`;
      btn.classList.remove("lit");
      btn.style.background = "rgba(29, 161, 255, 0.2)";
      btn.style.borderColor = "#f59e0b";
    });
  }

  function flashOledShiftHit(rawKeyId) {
    const norm = normalizeShiftKeyId(rawKeyId);
    const m = norm.match(/^shift_([ab])_([1-8])$/);
    if (!m) return;
    const arr = m[1] === "a" ? padCellsA : padCellsB;
    const btn = arr[Number(m[2]) - 1];
    if (!btn) return;
    btn.classList.add("shift-hit");
    clearTimeout(oledShiftHitTimer);
    oledShiftHitTimer = setTimeout(() => btn.classList.remove("shift-hit"), 550);
  }

  function renderTelemetry(snap) {
    if (!snap) return;
    lastSnap = snap;
    const dA = snap.deckA;
    const dB = snap.deckB;
    if (dA) {
      titleA.textContent = dA.loaded ? dA.title : "DECK A 대기 중";
      metaA.textContent = `${(dA.bpm || 120).toFixed(1)} BPM | ${fmtRemain(dA.currentTime, dA.duration)}${dA.effectiveKey ? " | " + dA.effectiveKey : ""}`;
    }
    if (dB) {
      titleB.textContent = dB.loaded ? dB.title : "DECK B 대기 중";
      metaB.textContent = `${(dB.bpm || 120).toFixed(1)} BPM | ${fmtRemain(dB.currentTime, dB.duration)}${dB.effectiveKey ? " | " + dB.effectiveKey : ""}`;
    }
    const activeBeat = snap.beat || hudExtra.beat || null;
    const masterBpm = dA?.isPlaying
      ? dA.bpm
      : dB?.isPlaying
        ? dB.bpm
        : activeBeat?.playing && Number(activeBeat.bpm) > 0
          ? Number(activeBeat.bpm)
          : (dA?.loaded ? dA.bpm : dB?.bpm || 120);
    bpmEl.textContent = `${(masterBpm || 120).toFixed(1)}`;
    renderer.updateFromState(snap, hudExtra);
    if (hudExtra.shiftActive || hudExtra.shiftA || hudExtra.shiftB) syncOledShiftOverlay();
  }

  let closed = false;
  let reconnectTimer = null;

  function connect() {
    if (closed) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = options.wsUrl || `${proto}//${location.host}/ws`;
    ws = new WebSocket(wsUrl);
    ws.addEventListener("open", () => {
      connDot.classList.add("ok");
      connText.textContent = "OLED LIVE";
      ws.send(JSON.stringify({ type: "hello", role: "hud" }));
    });
    ws.addEventListener("close", () => {
      connDot.classList.remove("ok");
      connText.textContent = "재연결 중";
      if (!closed) reconnectTimer = setTimeout(connect, 2200);
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === "state" && msg.state) {
        renderTelemetry(msg.state);
      } else if (msg.type === "hud_state") {
        const payload = { ...(msg.hud || {}), ...msg };
        if (msg.state && typeof msg.state === "object") lastSnap = msg.state;
        if (payload.padMode && typeof payload.padMode === "object") {
          if (payload.padMode.A) payload.padModeA = payload.padMode.A;
          if (payload.padMode.B) payload.padModeB = payload.padMode.B;
        }
        hudExtra = { ...hudExtra, ...payload };
        if (payload.lastControl) renderer.pulseControl(payload.lastControl);
        if (lastSnap) renderer.updateFromState(lastSnap, hudExtra);
        syncOledShiftOverlay();
        if (payload.shiftKeyHit) flashOledShiftHit(payload.shiftKeyHit);
      } else if (msg.type === "clients") {
        const hosts = Number(msg.hosts) || 0;
        connText.textContent = hosts > 0 ? "PC 연결됨" : "PC 대기 중";
      }
    });
  }

  connect();

  return {
    root,
    renderer,
    destroy() {
      closed = true;
      clearTimeout(reconnectTimer);
      clearTimeout(oledShiftHitTimer);
      try { ws?.close(); } catch {}
      root.remove();
    },
  };
}

// ==================== AUDIENCE QR GUEST MODE (/?mode=guest) ====================
export function mountGuestMode(options = {}) {
  injectConsoleHudStyles();
  document.body.dataset.view = "guest";
  document.title = "아이디어팩토리 - 관객 신청곡 & 응원 보드";

  const prevRoot = document.getElementById("guestModeRoot");
  if (prevRoot) prevRoot.remove();

  const root = document.createElement("main");
  root.id = "guestModeRoot";

  const card = document.createElement("section");
  card.className = "guest-card";

  const brand = document.createElement("header");
  brand.className = "guest-brand";
  brand.innerHTML = `<h1>아이디어팩토리 <span>신청곡</span></h1>`;
  const livePill = document.createElement("span");
  livePill.className = "guest-live-pill";
  livePill.textContent = "LIVE 연결 중";
  brand.appendChild(livePill);

  const nowCard = document.createElement("div");
  nowCard.className = "guest-now";
  const nowTag = document.createElement("div");
  nowTag.className = "guest-now-tag";
  nowTag.textContent = "NOW ON STAGE";
  const nowTitle = document.createElement("div");
  nowTitle.className = "guest-now-title";
  nowTitle.textContent = "아이디어팩토리 믹싱 스튜디오";
  const nowSub = document.createElement("div");
  nowSub.className = "guest-now-sub";
  nowSub.textContent = "듣고 싶은 신청곡이나 전광판 응원 문구를 보내주세요!";
  nowCard.append(nowTag, nowTitle, nowSub);

  const form = document.createElement("form");
  form.className = "guest-form";
  form.noValidate = true;

  const makeField = (id, labelTxt, placeholder, maxLen, isArea = false) => {
    const wrap = document.createElement("div");
    wrap.className = "guest-field";
    const lbl = document.createElement("label");
    lbl.htmlFor = id;
    lbl.textContent = labelTxt;
    const input = document.createElement(isArea ? "textarea" : "input");
    input.id = id;
    if (!isArea) input.type = "text";
    input.placeholder = placeholder;
    input.maxLength = maxLen;
    wrap.append(lbl, input);
    return { wrap, input };
  };

  const fName = makeField("guestName", "닉네임 / 테이블 (선택)", "예: 3번 테이블 홍길동", 30);
  const fSong = makeField("guestSong", "신청곡 (가수 - 제목)", "예: 뉴진스 - Hype Boy", 100);
  const fCheer = makeField("guestCheer", "전광판 응원 / 축하 메시지", "예: 오늘 행사 최고! 모두 파이팅!", 120, true);

  const submitBtn = document.createElement("button");
  submitBtn.type = "submit";
  submitBtn.className = "guest-submit";
  submitBtn.textContent = "신청곡 / 응원 보내기";

  const statusBox = document.createElement("div");
  statusBox.className = "guest-status";
  statusBox.setAttribute("role", "status");

  const foot = document.createElement("div");
  foot.className = "guest-foot";
  foot.textContent = "보내주신 신청곡과 응원 문구는 DJ 확인 후 음악 및 대형 화면 자막으로 반영됩니다.";

  form.append(fName.wrap, fSong.wrap, fCheer.wrap, submitBtn, statusBox);
  card.append(brand, nowCard, form, foot);
  root.appendChild(card);
  document.body.appendChild(root);

  let cooldownTimer = null;
  let cooldownLeft = 0;

  function setStatus(kind, msg) {
    statusBox.className = `guest-status ${kind}`;
    statusBox.textContent = msg;
  }

  function startCooldown(sec = 5) {
    clearInterval(cooldownTimer);
    cooldownLeft = Math.max(1, Math.ceil(sec));
    submitBtn.disabled = true;
    submitBtn.textContent = `전송 완료 (${cooldownLeft}초 후 재전송 가능)`;
    cooldownTimer = setInterval(() => {
      cooldownLeft -= 1;
      if (cooldownLeft <= 0) {
        clearInterval(cooldownTimer);
        cooldownTimer = null;
        submitBtn.disabled = false;
        submitBtn.textContent = "신청곡 / 응원 보내기";
      } else {
        submitBtn.textContent = `전송 대기 중 (${cooldownLeft}초)`;
      }
    }, 1000);
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (cooldownLeft > 0) return;
    const name = fName.input.value.trim().slice(0, 30) || "관객";
    const song = fSong.input.value.trim().slice(0, 100);
    const cheer = fCheer.input.value.trim().slice(0, 120);
    if (!song && !cheer) {
      setStatus("err", "신청곡 또는 응원 메시지 중 하나 이상을 입력해 주세요.");
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = "전송 중...";
    try {
      const res = await fetch("/api/guest/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, song, cheer }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 429) {
        setStatus("err", data.error || "잠시 후 다시 전송해 주세요.");
        startCooldown(4);
        return;
      }
      if (!res.ok) {
        setStatus("err", data.error || "전송에 실패했습니다. 잠시 후 다시 시도해 주세요.");
        submitBtn.disabled = false;
        submitBtn.textContent = "신청곡 / 응원 보내기";
        return;
      }
      fSong.input.value = "";
      fCheer.input.value = "";
      setStatus("ok", "전송 완료! DJ 부스로 전달되었습니다.");
      startCooldown(5);
    } catch {
      setStatus("err", "네트워크 연결을 확인하고 다시 시도해 주세요.");
      submitBtn.disabled = false;
      submitBtn.textContent = "신청곡 / 응원 보내기";
    }
  });

  // Lightweight guest WS listener for live stage status (strictly respects Quiz Spoiler Shield!)
  let ws = null;
  let closed = false;
  let reconnectTimer = null;

  function applyVjState(st) {
    if (!st) return;
    if (st.quiz?.active && !st.quiz?.revealed) {
      nowTag.textContent = "QUIZ MODE";
      nowTitle.textContent = `Q.${String(st.quiz.round || 1).padStart(2, "0")} 노래맞추기 진행 중!`;
      nowSub.textContent = st.quiz.hintText || "정답을 맞춰 보세요!";
      return;
    }
    if (st.battle?.active) {
      nowTag.textContent = "DANCE BATTLE";
      nowTitle.textContent = `ROUND ${st.battle.round || 1}  |  ${st.battle.timeText || ""}`;
      nowSub.textContent = st.battle.subtitle || "무대에 큰 박수 부탁드립니다!";
      return;
    }
    if (st.banner?.visible && st.banner?.text) {
      nowTag.textContent = "EVENT NOTICE";
      nowTitle.textContent = st.banner.text + (st.banner.countdownText ? `  [${st.banner.countdownText}]` : "");
      nowSub.textContent = st.banner.subtitle || "아이디어팩토리 믹싱 스튜디오";
      return;
    }
    if (st.nowPlaying) {
      nowTag.textContent = "NOW PLAYING";
      nowTitle.textContent = st.nowPlaying.title || "아이디어팩토리 믹싱 스튜디오";
      nowSub.textContent = st.nowPlaying.artist || "신청곡과 응원 메시지를 보내주세요!";
    }
  }

  function connectWs() {
    if (closed) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = options.wsUrl || `${proto}//${location.host}/ws`;
    ws = new WebSocket(wsUrl);
    ws.addEventListener("open", () => {
      livePill.textContent = "LIVE 연결됨";
      ws.send(JSON.stringify({ type: "hello", role: "guest" }));
    });
    ws.addEventListener("close", () => {
      livePill.textContent = "재연결 중";
      if (!closed) reconnectTimer = setTimeout(connectWs, 3000);
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === "vj_state") {
        applyVjState(msg.state || msg);
      } else if (msg.type === "party_state") {
        const p = msg.state || msg;
        if (p?.roulette?.active && p.roulette.winner) {
          nowTag.textContent = "JOG ROULETTE";
          nowTitle.textContent = `[당첨] ${p.roulette.winner}`;
          nowSub.textContent = "축하합니다!";
        } else if (p?.bomb?.active || p?.bomb?.exploded) {
          nowTag.textContent = "TIME BOMB";
          nowTitle.textContent = p.bomb.exploded ? "BOOM! 시간 종료!" : (p.bomb.hiddenMode ? "시한폭탄 작동 중 (??:??)" : `남은 시간 ${p.bomb.timeText || ""}`);
          nowSub.textContent = "무대에 집중해 주세요!";
        } else if (p?.scoreboard?.tvVisible && Array.isArray(p.scoreboard.teams)) {
          nowTag.textContent = "TEAM SCOREBOARD";
          nowTitle.textContent = p.scoreboard.teams.map((t) => `${t.name} ${t.score}`).join("  |  ");
          nowSub.textContent = "팀 대결 진행 중!";
        }
      }
    });
  }
  connectWs();

  return {
    root,
    destroy() {
      closed = true;
      clearInterval(cooldownTimer);
      clearTimeout(reconnectTimer);
      try { ws?.close(); } catch {}
      root.remove();
    },
  };
}
