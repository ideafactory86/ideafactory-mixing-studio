// Hercules Universal DJ (VID_06F8 / PID_B11A) Full-Performance Web MIDI Engine (v2)
// Unlocks 100% of DJControlUniversal.djm controls:
// - 8 Hot Cues + Shift Delete, 8 Auto Loops + Shift Loop In/Out/Halve/Double/Toggle
// - 8 FX Pads (Echo/Reverb/Flanger/Gate/HPF/LPF/Roll/All Off) + 8 Sampler Pads
// - All 4 Deck Mode Encoders (FX Wet, Gain/Filter, Loop Halve/Double, Sampler Vol)
// - 14-bit Pitch Faders with Soft Takeover (prevents BPM jumps after SYNC)
// - Capacitive Jog Touch + Vinyl Scratch + Outer Ring Pitch Bend
// - Empirically Tuned Anti-Chatter Rescue Filter for broken BROWSE_ENCODER (CC 0x36)
// - Full Hardware LED & 8-Segment Physical VU Meter Feedback + Live Visualizer Events

export const HERCULES_CC_NAMES = {
  0x01: "PITCH_A_REV_MSB",
  0x02: "PITCH_B_REV_MSB",
  0x21: "PITCH_A_REV_LSB",
  0x22: "PITCH_B_REV_LSB",
  0x30: "JOG_BEND_A",
  0x31: "JOG_BEND_B",
  0x32: "JOG_SCRATCH_A",
  0x33: "JOG_SCRATCH_B",
  0x36: "BROWSE_ENCODER",
  0x37: "PITCH_A_MSB",
  0x38: "PITCH_B_MSB",
  0x39: "LEVEL_A",
  0x3a: "LEVEL_B",
  0x3b: "HIGH_A",
  0x3c: "MEDIUM_A",
  0x3d: "BASS_A",
  0x3e: "HIGH_B",
  0x3f: "MEDIUM_B",
  0x40: "BASS_B",
  0x41: "XFADER",
  0x47: "PITCH_A_LSB",
  0x48: "PITCH_B_LSB",
  0x50: "FX_ENC_A",
  0x51: "SHFX_ENC_A",
  0x52: "CUE_ENC_A",
  0x53: "SHCUE_ENC_A",
  0x54: "SAMP_ENC_A",
  0x55: "SHSAMP_ENC_A",
  0x56: "LOOP_ENC_A",
  0x57: "SHLOOP_ENC_A",
  0x58: "FX_ENC_B",
  0x59: "SHFX_ENC_B",
  0x5a: "CUE_ENC_B",
  0x5b: "SHCUE_ENC_B",
  0x5c: "SAMP_ENC_B",
  0x5d: "SHSAMP_ENC_B",
  0x5e: "LOOP_ENC_B",
  0x5f: "SHLOOP_ENC_B",
};

export const FULL_FX_PADS = ["echo", "reverb", "flanger", "gate", "hpfSweep", "lpfDive", "roll", "allOff"];

export function decodeIncrementalDelta(val) {
  if (val === 0) return 0;
  if (val <= 0x3f) return val;
  return val - 0x80;
}

export class EncoderAntiChatterFilter {
  constructor(options = {}) {
    this.updateOptions(options);
    this.reset();
  }

  updateOptions(options = {}) {
    this.enabled = options.enabled !== undefined ? Boolean(options.enabled) : true;
    this.debounceMs = Number(options.debounceMs ?? 65);
    this.reverseLockMs = Number(options.reverseLockMs ?? 220);
    this.reverseConfirmTicks = Number(options.reverseConfirmTicks ?? 3);
    this.clampStep = Number(options.clampStep ?? 1);
    this.invertDirection = Boolean(options.invertDirection);
  }

  resetMotion() {
    this.lastEmitTs = -99999;
    this.lockDir = 0;
    this.revCount = 0;
  }

  reset() {
    this.resetMotion();
    this.stats = {
      rawTicks: 0,
      clampedSpikes: 0,
      blockedBounces: 0,
      blockedDebounce: 0,
      cleanSteps: 0,
    };
  }

  process(rawDelta, nowMs = performance.now()) {
    if (!rawDelta) return 0;
    this.stats.rawTicks += 1;

    const dir = (rawDelta > 0 ? 1 : -1) * (this.invertDirection ? -1 : 1);
    if (Math.abs(rawDelta) > this.clampStep) {
      this.stats.clampedSpikes += 1;
    }

    if (!this.enabled) {
      this.stats.cleanSteps += 1;
      return rawDelta * (this.invertDirection ? -1 : 1);
    }

    if (this.lockDir !== 0 && dir !== this.lockDir && nowMs - this.lastEmitTs < this.reverseLockMs) {
      this.revCount += 1;
      if (this.revCount < this.reverseConfirmTicks) {
        this.stats.blockedBounces += 1;
        return 0;
      }
    } else {
      this.revCount = 0;
    }

    if (nowMs - this.lastEmitTs < this.debounceMs && dir === this.lockDir) {
      this.stats.blockedDebounce += 1;
      return 0;
    }

    this.lastEmitTs = nowMs;
    this.lockDir = dir;
    this.revCount = 0;
    this.stats.cleanSteps += 1;
    return dir * Math.min(Math.abs(rawDelta), this.clampStep);
  }
}

export class HerculesMidiEngine {
  constructor(callbacks) {
    this.cb = callbacks; // { onAction, onRawMidi, onStatusChange, onFilterStats, onControlActivity, getSoftwarePitch }
    this.midiAccess = null;
    this.input = null;
    this.output = null;
    this.deviceName = "";
    this.connected = false;

    this.shiftA = false;
    this.shiftB = false;
    this.magicMode = false;
    this._heldMagic = new Set();
    this._heldPads = new Map();
    this._suppressedPadKeys = new Set();
    this._heldCue = new Set();
    this._welcomeTimer = null;
    this.pitchMsbA = 64;
    this.pitchMsbB = 64;
    this._pitchMsbTimer = { A: null, B: null };
    this._pflHoldTimer = { A: null, B: null };
    this._pflHoldFired = { A: false, B: false };
    this._pflTalkoverActive = false;

    // Soft Takeover prevents sudden BPM jumps on physical pitch slider after pressing SYNC
    this.softTakeover = true;
    this.invertPitch = true; // Universal DJ pitch CC increases as the fader moves up.
    this.swapLoadButtons = false; // Native Universal DJ channel 1 = A, channel 2 = B.
    this.ledOutputEnabled = false; // Physical LEDs default OFF (saves WinMM/USB traffic when dark).
    this.hardwareProfile = "dj"; // "dj" | "mc"
    this.cueDialControlsSampler = true; // Top pad dial (CUE/GAIN & SAMPLER) controls samplerVolume (0..250%).
    this.leftSamplerQuickSongs = true; // Unshifted Deck A SAMPLER 1..8 -> Quick Songs 1..8; Deck B -> Sound Effects.
    this._pitchLocked = { A: false, B: false };
    this._lastHwPitch = { A: null, B: null };

    this.encoderConfig = {
      enabled: true,
      debounceMs: 55,
      reverseLockMs: 150,
      reverseConfirmTicks: 2,
      clampStep: 1,
      disableBrowseKnob: false,
      invertBrowseDirection: false,
      remapBrowseTo: "none",
    };

    this._browsePressed = false;
    this._browseHoldTimer = null;
    this._browseHoldFired = false;
    this._browseShiftUsed = false;
    this._lastShiftCueTs = { A: -99999, B: -99999 };
    this._shiftJogAccum = { A: 0, B: 0 };
    this._jogTouch = { A: null, B: null };

    this.jogConfig = {
      enabled: true,
      sensitivity: 1.0,
      scratchSensitivity: 1.0,
      invertDirection: false,
    };

    this.customMappings = {};
    this.learnActionId = null;

    this.browseFilter = new EncoderAntiChatterFilter(this.encoderConfig);
    this._lastLedCache = new Map();
    this._blinkPhase = false;
    this._bridgeSend = null;
    this._bridgeConnected = false;
    this._bridgeOutQueue = [];
  }

  attachBridge(sendFn) {
    this._bridgeSend = sendFn;
  }

  setMagicMode(enabled) {
    const next = Boolean(enabled);
    if (next === this.magicMode) return;
    this.magicMode = next;
    this._releaseHeldFx(true);
    this.sendLed(0x90, 0x57, next ? 0x7f : 0);
    this.flushBridgeLeds();
  }

  forgetHeldFx() {
    // An old key-up must not undo a fresh toggle or fire stale momentary releases after ALL OFF.
    for (const [key, val] of this._heldPads) {
      if (val !== null) this._heldPads.set(key, null);
    }
  }

  _logicalPadKey(ch, note) {
    const bank = (note - 1) >> 4;
    const slot = (note - 1) & 7;
    return (ch << 5) | (bank << 3) | slot;
  }

  _releaseHeldFx(includeMomentary = false) {
    for (const [padKey, val] of this._heldPads) {
      if (!val) continue;
      if (typeof val === "string") {
        // The physical pad is still down. Its later release must stay silent.
        this._heldPads.set(padKey, null);
        this.cb.onAction?.({ type: "setFx", deck: (padKey >> 5) === 1 ? "B" : "A", fx: val, active: false });
      } else if (includeMomentary && typeof val === "object") {
        this._heldPads.set(padKey, null);
        this.cb.onAction?.(val);
      }
    }
  }

  _resetHeldControls() {
    clearTimeout(this._browseHoldTimer);
    clearTimeout(this._welcomeTimer);
    this._browseHoldTimer = this._welcomeTimer = null;
    this._browsePressed = this._browseHoldFired = this._browseShiftUsed = false;
    this._lastShiftCueTs.A = this._lastShiftCueTs.B = -99999;
    this.browseFilter.resetMotion();
    const wasShifted = this.shiftA || this.shiftB;
    this.shiftA = this.shiftB = false;
    if (wasShifted) this.cb.onShiftChange?.(false, { shiftA: false, shiftB: false });
    for (const deck of ["A", "B"]) {
      clearTimeout(this._pitchMsbTimer[deck]);
      this._pitchMsbTimer[deck] = null;
      clearTimeout(this._pflHoldTimer[deck]);
      this._pflHoldTimer[deck] = null;
      this._pflHoldFired[deck] = false;
      this._handleJogTouch(deck, false);
      if (this._heldCue.delete(deck)) this.cb.onAction?.({ type: "cueRelease", deck });
    }
    if (this._pflTalkoverActive) {
      this._pflTalkoverActive = false;
      this.cb.onAction?.({ type: "setTalkover", active: false, source: "pflHold" });
    }
    this._releaseHeldFx(true);
    this._heldPads.clear();
    this._suppressedPadKeys.clear();
    this._heldMagic.clear();
    this._bridgeOutQueue.length = 0;
    this._lastLedCache.clear();
  }

  handleBridgeStatus(st) {
    const wasConnected = this._bridgeConnected;
    this._bridgeConnected = Boolean(st && st.connected);
    if (wasConnected && !this._bridgeConnected) {
      this._resetHeldControls();
    }
    if (this._bridgeConnected) {
      this.connected = true;
      this.deviceName = st.deviceName || "DJHERCULESMIX Universal DJ";
      this._lastLedCache.clear();
      this.cb.onStatusChange?.({
        connected: true,
        supported: true,
        deviceName: this.deviceName,
        hasOutput: Boolean(st.hasOutput),
        justConnected: !wasConnected,
        reason: "connected",
        transport: "WinMM",
        message: `연결됨: ${this.deviceName} (입출력 LED 동기화 정상)`,
      });
    } else if (!this.input || this.input.state !== "connected") {
      this.connected = false;
      this.deviceName = "";
      const isAllocated = st?.reason === "busy_other_app" || (typeof st?.error === "string" && st.error.includes("=4"));
      const reason = isAllocated ? "busy_other_app" : st?.reason || "not_plugged";
      this.cb.onStatusChange?.({
        connected: false,
        supported: true,
        deviceName: "",
        hasOutput: false,
        reason,
        error: st?.error || "",
        transport: "WinMM",
        message: isAllocated
          ? "다른 DJ 프로그램(DJUCED 40 등)이 콘솔 MIDI 포트를 사용 중입니다. 종료하면 자동 연결됩니다."
          : "Hercules USB 콘솔 미감지 — USB 케이블을 연결하거나 뺐다 꽂으면 2.5초 내 자동 인식됩니다.",
      });
    }
  }

  handleBridgeMidi(status, d1, d2) {
    if (!this._bridgeConnected) {
      this._bridgeConnected = true;
      this.connected = true;
    }
    this._handleMessage({ data: [status, d1, d2] });
  }

  applySettings(settings) {
    if (!settings) return;
    if (settings.softTakeover !== undefined) this.softTakeover = Boolean(settings.softTakeover);
    if (settings.invertPitch !== undefined) this.invertPitch = Boolean(settings.invertPitch);
    if (settings.swapLoadButtons !== undefined) this.swapLoadButtons = Boolean(settings.swapLoadButtons);
    if (settings.ledOutputEnabled !== undefined) {
      const nextLed = Boolean(settings.ledOutputEnabled);
      if (nextLed && !this.ledOutputEnabled) this._lastLedCache.clear();
      this.ledOutputEnabled = nextLed;
    }
    if (settings.hardwareProfile === "dj" || settings.hardwareProfile === "mc") {
      this.hardwareProfile = settings.hardwareProfile;
    }
    if (settings.cueDialControlsSampler !== undefined) {
      this.cueDialControlsSampler = Boolean(settings.cueDialControlsSampler);
    }
    if (settings.leftSamplerQuickSongs !== undefined) {
      this.leftSamplerQuickSongs = Boolean(settings.leftSamplerQuickSongs);
    }
    if (settings.encoderFilter) {
      this.encoderConfig = { ...this.encoderConfig, ...settings.encoderFilter };
      this.browseFilter.updateOptions(this.encoderConfig);
    }
    if (settings.jogFilter) {
      this.jogConfig = { ...this.jogConfig, ...settings.jogFilter };
    }
    if (settings.customMappings) {
      this.customMappings = { ...settings.customMappings };
    }
  }

  getPitchTakeoverState(deckId) {
    const deck = deckId === "B" ? "B" : "A";
    const hwVal = this._lastHwPitch[deck];
    const swVal = this.cb.getSoftwarePitch ? this.cb.getSoftwarePitch(deck) : (hwVal ?? 0);
    const locked = Boolean(this.softTakeover && this._pitchLocked[deck] && hwVal !== null);
    let direction = 0;
    if (locked) {
      const needFaster = swVal > hwVal;
      direction = this.invertPitch ? (needFaster ? 1 : -1) : (needFaster ? -1 : 1);
    }
    return { deck, locked, hwVal, swVal, direction };
  }

  notifySoftwarePitchChanged(deckId) {
    if (this.softTakeover && this._lastHwPitch[deckId] !== null) {
      this._pitchLocked[deckId] = true;
      this.cb.onPitchTakeover?.(deckId, this.getPitchTakeoverState(deckId));
    }
  }

  isSupported() {
    return typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";
  }

  async connect({ preferBridge = false } = {}) {
    if (this._bridgeSend) {
      this._bridgeSend({ type: "midi_reconnect" });
      if (preferBridge) return this._bridgeConnected;
    }
    if (this._bridgeConnected) return true;
    if (!this.isSupported()) {
      if (!this._bridgeSend) {
        this.cb.onStatusChange?.({
          connected: false,
          supported: false,
          deviceName: "",
          message: "이 브라우저는 Web MIDI API를 지원하지 않습니다 (PC 데스크톱 앱 권장).",
        });
      }
      return false;
    }

    try {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
      this.midiAccess.onstatechange = () => this._bindPorts();
      return this._bindPorts();
    } catch (err) {
      if (!this._bridgeConnected) {
        this.cb.onStatusChange?.({
          connected: false,
          supported: true,
          deviceName: "",
          message: `MIDI 접근 오류: ${err.message}`,
        });
      }
      return false;
    }
  }

  _bindPorts() {
    if (this._bridgeConnected) return true;
    if (!this.midiAccess) return false;
    const inputs = Array.from(this.midiAccess.inputs.values());
    const outputs = Array.from(this.midiAccess.outputs.values());

    const matchHercules = (p) => /hercules|universal dj/i.test(p.name || "");
    const targetIn = inputs.find(matchHercules) || inputs[0] || null;
    const targetOut = outputs.find(matchHercules) || outputs.find((o) => !/microsoft gs/i.test(o.name || "")) || null;

    if (this.input && (this.input !== targetIn || targetIn?.state !== "connected")) {
      this.input.onmidimessage = null;
      this._resetHeldControls();
    }

    this.input = targetIn;
    this.output = targetOut;
    this.connected = Boolean(targetIn && targetIn.state === "connected");
    this.deviceName = targetIn ? targetIn.name : "";

    if (this.connected) {
      this.input.onmidimessage = (ev) => this._handleMessage(ev);
    }

    if (this.output && this.connected) {
      try { this.output.send([0xb0, 0x7f, 0x7f]); } catch {}
    }

    this._lastLedCache.clear();

    this.cb.onStatusChange?.({
      connected: this.connected,
      supported: true,
      deviceName: this.deviceName,
      hasOutput: Boolean(this.output),
      message: this.connected
        ? `연결됨: ${this.deviceName} (입출력 LED 동기화 활성)`
        : "Hercules USB 콘솔을 찾지 못했습니다. USB 연결을 확인하세요.",
    });

    return this.connected;
  }

  startLearn(actionId) {
    this.learnActionId = actionId;
  }

  cancelLearn() {
    this.learnActionId = null;
  }

  sendLed(status, note, value) {
    if (!this.connected || !this.ledOutputEnabled) return;
    const key = `${status}:${note}`;
    const v = value ? (typeof value === "number" ? value : 0x7f) : 0x00;
    if (this._lastLedCache.get(key) === v) return;
    this._lastLedCache.set(key, v);

    if (this._bridgeConnected && this._bridgeSend) {
      this._bridgeOutQueue.push([status, note, v]);
      return;
    }
    if (!this.output) return;
    try {
      this.output.send([status, note, v]);
    } catch {
      // ignore transient write errors
    }
  }

  flushBridgeLeds() {
    if (!this.ledOutputEnabled) {
      this._bridgeOutQueue.length = 0;
      return;
    }
    if (this._bridgeOutQueue.length > 0 && this._bridgeConnected && this._bridgeSend) {
      this._bridgeSend({ type: "midi_out", msgs: this._bridgeOutQueue });
      this._bridgeOutQueue = [];
    }
  }

  playWelcomeLightSweep(onDone) {
    if (!this.connected || !this.ledOutputEnabled) {
      onDone?.();
      return;
    }
    if (!this._bridgeConnected && !this.output) return;
    this._lastLedCache.clear();
    const sendDirect = (msgs) => {
      if (this._bridgeConnected && this._bridgeSend) {
        this._bridgeSend({ type: "midi_out", msgs });
      } else if (this.output) {
        msgs.forEach((m) => { try { this.output.send(m); } catch {} });
      }
    };
    // Crisp 240ms VU meter & transport welcome sweep AFTER B0 7F 7F control dump finishes!
    const up = [];
    for (let i = 0; i < 8; i++) {
      up.push([0x90, 0x60 + i, 0x7f], [0x91, 0x60 + i, 0x7f]);
    }
    up.push([0x90, 0x41, 0x7f], [0x91, 0x41, 0x7f], [0x90, 0x42, 0x7f], [0x91, 0x42, 0x7f], [0x90, 0x59, 0x7f], [0x90, 0x57, this.magicMode ? 0x7f : 0]);
    sendDirect(up);
    clearTimeout(this._welcomeTimer);
    this._welcomeTimer = setTimeout(() => {
      this._welcomeTimer = null;
      const clearVu = [];
      for (let i = 0; i < 8; i++) {
        clearVu.push([0x90, 0x60 + i, 0x00], [0x91, 0x60 + i, 0x00]);
      }
      sendDirect(clearVu);
      this._lastLedCache.clear();
      onDone?.();
    }, 260);
  }

  syncLedsFromState(state, forceAll = false) {
    if (!this.connected || !state || !this.ledOutputEnabled) return;
    if (!this._bridgeConnected && !this.output) return;
    if (forceAll) this._lastLedCache.clear();
    const { deckA, deckB, beatmatch } = state;
    this._blinkPhase = Math.floor(performance.now() / 420) % 2 === 0;

    // Transport LEDs (PLAY steady when playing, blink when paused & loaded; CUE solid when loaded or idle standby)
    this.sendLed(0x90, 0x41, deckA.isPlaying ? 0x7f : deckA.loaded && this._blinkPhase ? 0x7f : 0);
    this.sendLed(0x91, 0x41, deckB.isPlaying ? 0x7f : deckB.loaded && this._blinkPhase ? 0x7f : 0);
    this.sendLed(0x90, 0x42, deckA.loaded ? 0x7f : 0x40);
    this.sendLed(0x91, 0x42, deckB.loaded ? 0x7f : 0x40);

    // SYNC LED lights up when deck syncActive is ON or Beatmatch BPM is locked!
    const syncLit = Boolean(beatmatch && beatmatch.ready && beatmatch.bpmMatched);
    this.sendLed(0x90, 0x43, (deckA.syncActive || syncLit) ? 0x7f : 0);
    this.sendLed(0x91, 0x43, (deckB.syncActive || syncLit) ? 0x7f : 0);

    this.sendLed(0x90, 0x53, deckA.pfl ? 0x7f : 0);
    this.sendLed(0x91, 0x53, deckB.pfl ? 0x7f : 0);
    this.sendLed(0x90, 0x59, state.scratchMode ? 0x7f : 0);
    const deckHasFx = (d) => Boolean(
      d && (
        d.echoFreezeActive || d.halftimeActive || d.brakeActive || d.buildUpActive
        || Math.abs(d.filter || 0) > 0.04
        || (d.stemMode && d.stemMode !== "full")
        || FULL_FX_PADS.some((fxName) => Boolean(d.fx?.[fxName]))
      )
    );
    const anyFxActive = Boolean(
      state.talkoverActive
      || state.beatActive
      || state.liveLoops?.some((l) => l?.playing)
      || deckHasFx(deckA)
      || deckHasFx(deckB)
    );
    this.sendLed(0x90, 0x58, anyFxActive ? 0x7f : 0);
    this.sendLed(0x90, 0x57, this.magicMode ? 0x7f : 0);

    // Hot Cue 1..8 LEDs
    for (let i = 0; i < 8; i++) {
      this.sendLed(0x90, 0x11 + i, deckA.hotCues[i] !== null ? 0x7f : 0);
      this.sendLed(0x91, 0x11 + i, deckB.hotCues[i] !== null ? 0x7f : 0);
    }

    // Full 8 FX Pad LEDs
    FULL_FX_PADS.forEach((fxName, idx) => {
      this.sendLed(0x90, 0x01 + idx, deckA.fx[fxName] ? 0x7f : 0);
      this.sendLed(0x91, 0x01 + idx, deckB.fx[fxName] ? 0x7f : 0);
    });

    // Loop Pad 1..8 LEDs
    const loopBeats = [0.0625, 0.125, 0.25, 0.5, 1, 2, 4, 8];
    loopBeats.forEach((b, idx) => {
      this.sendLed(0x90, 0x31 + idx, deckA.loopActive && deckA.loopBeats === b ? 0x7f : 0);
      this.sendLed(0x91, 0x31 + idx, deckB.loopActive && deckB.loopBeats === b ? 0x7f : 0);
    });

    // 8-Segment Physical VU Meter LEDs (90 60..67, 91 60..67)
    const thresholds = [0.02, 0.08, 0.18, 0.32, 0.48, 0.64, 0.8, 0.94];
    for (let i = 0; i < 8; i++) {
      this.sendLed(0x90, 0x60 + i, deckA.vu >= thresholds[i] ? 0x7f : 0);
      this.sendLed(0x91, 0x60 + i, deckB.vu >= thresholds[i] ? 0x7f : 0);
    }
    this.flushBridgeLeds();
  }

  _handleMessage(ev) {
    const [status, d1, d2] = ev.data;
    const msgType = status & 0xf0;
    const ch = status & 0x0f;
    const key = `${status.toString(16).toUpperCase().padStart(2, "0")}:${d1.toString(16).toUpperCase().padStart(2, "0")}`;

    let controlName = key;
    if (msgType === 0xb0) {
      controlName = HERCULES_CC_NAMES[d1] || `CC_${d1}`;
    } else if (msgType === 0x90 || msgType === 0x80) {
      controlName = this._noteLabel(ch, d1);
    }

    // Keep the action feedback visible when a pad is released.
    if (msgType !== 0x80 && !(msgType === 0x90 && d2 === 0)) this.cb.onControlActivity?.(controlName, d2);
    this.cb.onRawMidi?.({
      ts: performance.now(),
      status,
      d1,
      d2,
      key,
      controlName,
      rawHex: `${status.toString(16).toUpperCase().padStart(2, "0")} ${d1.toString(16).toUpperCase().padStart(2, "0")} ${d2.toString(16).toUpperCase().padStart(2, "0")}`,
    });

    if (this.learnActionId) {
      const isTrigger = msgType === 0xb0 || (msgType === 0x90 && d2 > 0);
      if (isTrigger) {
        const learned = this.learnActionId;
        this.learnActionId = null;
        this.customMappings[key] = learned;
        if (learned === "automix" && d2 > 0) this._heldMagic.add(key);
        this.cb.onAction?.({ type: "midiLearned", actionId: learned, key, controlName });
        return;
      }
    }

    // Normalize true Note Off (including nonzero release velocity) to its Note On key.
    const isNote = msgType === 0x90 || msgType === 0x80;
    const pressed = msgType !== 0x80 && d2 > 0;
    const pressKey = msgType === 0x80 ? "9" + key.slice(1) : key;
    if (this._heldMagic.has(pressKey)) return this._handleMagicButton(pressKey, pressed);
    if (isNote && ch < 2 && d1 >= 1 && d1 <= 0x40 && (this.magicMode || this._heldPads.has(this._logicalPadKey(ch, d1)))) {
      this._handleNote(ch, d1, pressed);
      return;
    }
    const mapping = this.customMappings[pressKey];
    if (pressKey === "90:57" || pressKey === "91:57" || mapping === "automix") return this._handleMagicButton(pressKey, pressed);
    if (mapping) {
      if (msgType !== 0x80) this._dispatchCustomMapping(mapping, msgType, d2);
      return;
    }

    if (msgType === 0xb0) {
      this._handleCC(d1, d2);
    } else if (isNote) {
      this._handleNote(ch, d1, pressed);
    }
  }

  _dispatchCustomMapping(actionId, msgType, d2) {
    if (actionId === "browse_encoder") {
      if (msgType === 0xb0) {
        const delta = decodeIncrementalDelta(d2);
        if (delta !== 0) this.cb.onAction?.({ type: "browseMove", delta: delta > 0 ? 1 : -1 });
      }
      return;
    }
    if (msgType === 0x90 && d2 === 0) return;
    const map = {
      browse_prev: { type: "browseMove", delta: -1 },
      browse_next: { type: "browseMove", delta: 1 },
      load_a: { type: "loadSelected", deck: "A" },
      load_b: { type: "loadSelected", deck: "B" },
      play_a: { type: "playPause", deck: "A" },
      play_b: { type: "playPause", deck: "B" },
      sync_a: { type: "sync", deck: "A" },
      sync_b: { type: "sync", deck: "B" },
    };
    if (map[actionId]) this.cb.onAction?.(map[actionId]);
  }

  _applyPitchWithTakeover(deckId, hwVal) {
    const prev = this._lastHwPitch[deckId];
    const val = (this.invertPitch ? -hwVal : hwVal) || 0;
    this._lastHwPitch[deckId] = val;
    if (this.softTakeover && this._pitchLocked[deckId]) {
      const swPitch = this.cb.getSoftwarePitch ? this.cb.getSoftwarePitch(deckId) : val;
      const crossed = prev !== null && ((prev < swPitch && val >= swPitch) || (prev > swPitch && val <= swPitch));
      if (Math.abs(val - swPitch) > 0.045 && !crossed) {
        this.cb.onPitchTakeover?.(deckId, this.getPitchTakeoverState(deckId));
        return; // Wait until physical slider catches or crosses software synced pitch
      }
      this._pitchLocked[deckId] = false;
      this.cb.onPitchTakeover?.(deckId, { ...this.getPitchTakeoverState(deckId), justUnlocked: true });
    }
    this.cb.onAction?.({ type: "pitch", deck: deckId, value: val });
  }

  _queuePitchMsb(deckId, val) {
    if (deckId === "A") this.pitchMsbA = val;
    else this.pitchMsbB = val;
    // Wait 3ms for paired 14-bit LSB so MSB/LSB never fire double spikes.
    clearTimeout(this._pitchMsbTimer[deckId]);
    this._pitchMsbTimer[deckId] = setTimeout(() => {
      this._pitchMsbTimer[deckId] = null;
      const msb = deckId === "A" ? this.pitchMsbA : this.pitchMsbB;
      const centered = (msb === 63 || msb === 64) ? 0 : (64 - msb) / 64;
      this._applyPitchWithTakeover(deckId, centered);
    }, 3);
  }

  _commitPitchLsb(deckId, lsbVal) {
    clearTimeout(this._pitchMsbTimer[deckId]);
    this._pitchMsbTimer[deckId] = null;
    const msb = deckId === "A" ? this.pitchMsbA : this.pitchMsbB;
    const full14 = (msb << 7) | lsbVal;
    const centered = Math.abs(full14 - 8192) <= 24 ? 0 : (8192 - full14) / 8192;
    this._applyPitchWithTakeover(deckId, centered);
  }

  _handleCC(cc, val) {
    const remapTarget = this.encoderConfig.remapBrowseTo;
    const remapMap = {
      FX_ENC_A: 0x50,
      CUE_ENC_A: 0x52,
      LOOP_ENC_A: 0x56,
      FX_ENC_B: 0x58,
      CUE_ENC_B: 0x5a,
    };
    if (remapTarget && remapTarget !== "none" && cc === remapMap[remapTarget]) {
      const delta = decodeIncrementalDelta(val);
      if (delta !== 0) this.cb.onAction?.({ type: "browseMove", delta: delta > 0 ? 1 : -1 });
      return;
    }

    switch (cc) {
      case 0x36: {
        // Keep the row under the finger fixed while the press is being classified.
        if (this.encoderConfig.disableBrowseKnob || this._browsePressed) return;
        const rawDelta = decodeIncrementalDelta(val);
        const filtered = this.browseFilter.process(rawDelta, performance.now());
        this.cb.onFilterStats?.({ ...this.browseFilter.stats, lastRaw: rawDelta, lastFiltered: filtered });
        if (filtered !== 0) this.cb.onAction?.({ type: "browseMove", delta: filtered });
        break;
      }
      case 0x30:
      case 0x31:
      case 0x32:
      case 0x33: {
        const deck = (cc & 1) === 0 ? "A" : "B";
        const rawDelta = decodeIncrementalDelta(val);
        if (this.shiftA || this.shiftB) {
          this._shiftJogAccum[deck] += rawDelta;
          if (Math.abs(this._shiftJogAccum[deck]) >= 4) {
            const step = Math.sign(this._shiftJogAccum[deck]);
            this._shiftJogAccum[deck] = 0;
            this.cb.onAction?.({ type: "browseMove", delta: step });
          }
          break;
        }
        // If SHIFT was released first, ignore the rest of the same touch.
        if (this._jogTouch[deck] === "browse") break;
        if (!this.jogConfig.enabled) break;
        const d = this.jogConfig.invertDirection ? -rawDelta : rawDelta;
        const isScratch = cc >= 0x32 || this._jogTouch[deck] === "scratch";
        this.cb.onAction?.({
          type: "jogTurn",
          deck,
          delta: d,
          isScratch,
          sensitivity: isScratch ? this.jogConfig.scratchSensitivity : this.jogConfig.sensitivity,
        });
        break;
      }
      case 0x41: {
        const x = val <= 2 ? 0 : val >= 125 ? 1 : val / 127;
        this.cb.onAction?.({ type: "crossfader", value: x });
        break;
      }
      case 0x39: {
        const v = val <= 2 ? 0 : val >= 125 ? 1 : val / 127;
        this.cb.onAction?.({ type: "volume", deck: "A", value: v });
        break;
      }
      case 0x3a: {
        const v = val <= 2 ? 0 : val >= 125 ? 1 : val / 127;
        this.cb.onAction?.({ type: "volume", deck: "B", value: v });
        break;
      }
      case 0x3b:
        this.cb.onAction?.({ type: "eq", deck: "A", band: "high", value: val === 63 || val === 64 ? 0 : val < 63 ? (val - 63) / 63 : (val - 64) / 63 });
        break;
      case 0x3c:
        this.cb.onAction?.({ type: "eq", deck: "A", band: "mid", value: val === 63 || val === 64 ? 0 : val < 63 ? (val - 63) / 63 : (val - 64) / 63 });
        break;
      case 0x3d:
        this.cb.onAction?.({ type: "eq", deck: "A", band: "low", value: val === 63 || val === 64 ? 0 : val < 63 ? (val - 63) / 63 : (val - 64) / 63 });
        break;
      case 0x3e:
        this.cb.onAction?.({ type: "eq", deck: "B", band: "high", value: val === 63 || val === 64 ? 0 : val < 63 ? (val - 63) / 63 : (val - 64) / 63 });
        break;
      case 0x3f:
        this.cb.onAction?.({ type: "eq", deck: "B", band: "mid", value: val === 63 || val === 64 ? 0 : val < 63 ? (val - 63) / 63 : (val - 64) / 63 });
        break;
      case 0x40:
        this.cb.onAction?.({ type: "eq", deck: "B", band: "low", value: val === 63 || val === 64 ? 0 : val < 63 ? (val - 63) / 63 : (val - 64) / 63 });
        break;
      case 0x37:
      case 0x01:
        this._queuePitchMsb("A", val);
        break;
      case 0x47:
      case 0x21:
        this._commitPitchLsb("A", val);
        break;
      case 0x38:
      case 0x02:
        this._queuePitchMsb("B", val);
        break;
      case 0x48:
      case 0x22:
        this._commitPitchLsb("B", val);
        break;
      // Deck Mode Encoders (all 4 modes + Shift!)
      case 0x50: // FX_ENC_A
        this.cb.onAction?.({ type: "fxWetDelta", deck: "A", delta: decodeIncrementalDelta(val) * 0.05 });
        break;
      case 0x51: // SHFX_ENC_A -> FX Param / Beat Division
        this.cb.onAction?.({ type: "fxParamDelta", deck: "A", delta: decodeIncrementalDelta(val) * 0.08 });
        break;
      case 0x58: // FX_ENC_B
        this.cb.onAction?.({ type: "fxWetDelta", deck: "B", delta: decodeIncrementalDelta(val) * 0.05 });
        break;
      case 0x59: // SHFX_ENC_B
        this.cb.onAction?.({ type: "fxParamDelta", deck: "B", delta: decodeIncrementalDelta(val) * 0.08 });
        break;
      case 0x52: // CUE_ENC_A -> Sampler Volume (default) or Combo Filter A
      case 0x5a: { // CUE_ENC_B
        const d = decodeIncrementalDelta(val);
        if (!d) break;
        const deck = cc === 0x5a ? "B" : "A";
        if (this.cueDialControlsSampler) {
          this.cb.onAction?.({ type: "samplerVolDelta", delta: d * 0.10, source: "padDial" });
        } else {
          this.cb.onAction?.({ type: "filterDelta", deck, delta: d * 0.06 });
        }
        break;
      }
      case 0x53: // SHCUE_ENC_A -> Sampler Volume (default) or Gain Trim A
      case 0x5b: { // SHCUE_ENC_B
        const d = decodeIncrementalDelta(val);
        if (!d) break;
        const deck = cc === 0x5b ? "B" : "A";
        if (this.cueDialControlsSampler) {
          this.cb.onAction?.({ type: "samplerVolDelta", delta: d * 0.10, source: "padDial" });
        } else {
          this.cb.onAction?.({ type: "gainDelta", deck, delta: d * 0.06 });
        }
        break;
      }
      case 0x54: // SAMP_ENC_A -> Sampler Volume (+-10% per click, or shiftSamplerEnc if SHIFT held)
      case 0x5c: { // SAMP_ENC_B
        const d = decodeIncrementalDelta(val);
        if (!d) break;
        const deck = cc === 0x5c ? "B" : "A";
        if (this.shiftA || this.shiftB) {
          this.cb.onShiftKeyHit?.("sampEnc", "뱅크/점수");
          this.cb.onAction?.({ type: "shiftSamplerEnc", deck, delta: d > 0 ? 1 : -1, shiftActionKey: "sampEnc" });
        } else {
          this.cb.onAction?.({ type: "samplerVolDelta", delta: d * 0.10, source: "padDial" });
        }
        break;
      }
      case 0x55: // SHSAMP_ENC_A -> Soundboard Bank / Team A Score
      case 0x5d: { // SHSAMP_ENC_B -> Soundboard Bank / Team B Score
        const d = decodeIncrementalDelta(val);
        if (!d) break;
        const deck = cc === 0x5d ? "B" : "A";
        this.cb.onShiftKeyHit?.("sampEnc", "뱅크/점수");
        this.cb.onAction?.({ type: "shiftSamplerEnc", deck, delta: d > 0 ? 1 : -1, shiftActionKey: "sampEnc" });
        break;
      }
      case 0x56: // LOOP_ENC_A -> Resize loop when looping, else +-10s jump (or jumpSection when SHIFT held)
      case 0x5e: { // LOOP_ENC_B
        const d = decodeIncrementalDelta(val);
        if (!d) break;
        const deck = cc === 0x5e ? "B" : "A";
        if (this.shiftA || this.shiftB) {
          this.cb.onShiftKeyHit?.("loopEnc", "구간 점프");
          this.cb.onAction?.({ type: "jumpSection", deck, delta: d > 0 ? 1 : -1, shiftActionKey: "loopEnc" });
        } else {
          this.cb.onAction?.({ type: "loopEncTurn", deck, delta: d > 0 ? 1 : -1 });
        }
        break;
      }
      case 0x57: // SHLOOP_ENC_A -> Jump to next/previous song structure section
      case 0x5f: { // SHLOOP_ENC_B
        const d = decodeIncrementalDelta(val);
        if (!d) break;
        const deck = cc === 0x5f ? "B" : "A";
        this.cb.onShiftKeyHit?.("loopEnc", "구간 점프");
        this.cb.onAction?.({ type: "jumpSection", deck, delta: d > 0 ? 1 : -1, shiftActionKey: "loopEnc" });
        break;
      }
      default:
        break;
    }
  }

  _handleMagicButton(key, pressed) {
    if (!pressed) {
      this._heldMagic.delete(key);
      return;
    }
    if (this._heldMagic.has(key)) return;
    this._heldMagic.add(key);
    this.cb.onAction?.({ type: "toggleMagic" });
  }

  _handleJogTouch(deck, pressed) {
    const previous = this._jogTouch[deck];
    if (pressed) {
      if (previous) return;
      if (this.shiftA || this.shiftB) {
        this._jogTouch[deck] = "browse";
        return;
      }
      if (!this.jogConfig.enabled) return;
      this._jogTouch[deck] = "scratch";
    } else {
      this._jogTouch[deck] = null;
      this._shiftJogAccum[deck] = 0;
      if (previous !== "scratch") return;
    }
    this.cb.onAction?.({ type: "jogTouch", deck, pressed });
  }

  _triggerShiftCue(deck) {
    const now = performance.now();
    if (now - this._lastShiftCueTs[deck] <= 550) {
      this._lastShiftCueTs[deck] = -99999;
      this.cb.onShiftKeyHit?.("cue", "처음으로(0:00)");
      this.cb.onAction?.({ type: "seekStart", deck, shiftActionKey: "cue" });
    } else {
      this._lastShiftCueTs[deck] = now;
      this.cb.onShiftKeyHit?.("cue", "하이라이트");
      this.cb.onAction?.({ type: "jumpHighlight", deck, shiftActionKey: "cue" });
    }
  }

  _handleShiftSamplerPad(deck, slot, padKey) {
    if (deck === "A") {
      const aMap = [
        { key: "sa1", label: "처음으로", action: { type: "seekStart", deck: "active", preferredDeck: "A" } },
        { key: "sa2", label: "하이라이트", action: { type: "jumpHighlight", deck: "active", preferredDeck: "A" } },
        { key: "sa3", label: "부드러운종료", action: { type: "smoothFadeOut", deck: "active", preferredDeck: "A" } },
        { key: "sa4", label: "자동넘김", action: { type: "toggleAutoDj" } },
        { key: "sa5", label: "에코종료", action: { type: "echoFreeze", deck: "active", preferredDeck: "A" } },
        { key: "sa6", label: "백스핀", action: { type: "backspin", deck: "active", preferredDeck: "A" } },
        { key: "sa7", label: "슬로모(홀드)", action: { type: "halftime", deck: "active", preferredDeck: "A", active: true }, release: { type: "halftime", deck: "active", preferredDeck: "A", active: false } },
        { key: "sa8", label: "모든효과종료", action: { type: "stopAllFx" } },
      ];
      const item = aMap[slot];
      if (!item) return;
      if (item.release) this._heldPads.set(padKey, { ...item.release, shiftActionKey: item.key });
      this.cb.onShiftKeyHit?.(item.key, item.label);
      this.cb.onAction?.({ ...item.action, shiftActionKey: item.key });
      return;
    }
    const bMap = [
      { key: "sb1", label: "두구두구->팡파레", action: { type: "drumrollHold", deck: "B", active: true }, release: { type: "drumrollHold", deck: "B", active: false } },
      { key: "sb2", label: "퀴즈출제", action: { type: "quizRandom" } },
      { key: "sb3", label: "1초듣기", action: { type: "quizSnippet", seconds: 1 } },
      { key: "sb4", label: "3초듣기", action: { type: "quizSnippet", seconds: 3 } },
      { key: "sb5", label: "딩동댕", action: { type: "quizDing" } },
      { key: "sb6", label: "땡", action: { type: "quizBuzz" } },
      { key: "sb7", label: "정답공개", action: { type: "quizReveal" } },
      { key: "sb8", label: "조그 룰렛", action: { type: "toggleRoulette" } },
    ];
    const item = bMap[slot];
    if (!item) return;
    if (item.release) this._heldPads.set(padKey, { ...item.release, shiftActionKey: item.key });
    this.cb.onShiftKeyHit?.(item.key, item.label);
    this.cb.onAction?.({ ...item.action, shiftActionKey: item.key });
  }

  _handleNote(ch, note, pressed) {
    const deck = ch === 1 ? "B" : "A";
    const anyShift = this.shiftA || this.shiftB;

    if (note === 0x44) {
      const wasShifted = this.shiftA || this.shiftB;
      if (deck === "A") this.shiftA = pressed;
      else this.shiftB = pressed;
      this.cb.onPadShift?.(deck);
      const isShifted = this.shiftA || this.shiftB;
      if (wasShifted !== isShifted) {
        this.cb.onShiftChange?.(isShifted, { shiftA: this.shiftA, shiftB: this.shiftB });
        for (const side of ["A", "B"]) {
          this._shiftJogAccum[side] = 0;
          if (pressed && this._jogTouch[side] === "scratch") {
            this._handleJogTouch(side, false);
            this._jogTouch[side] = "browse";
          }
        }
      }
      return;
    }

    if (note === 0x52) {
      this._handleJogTouch(deck, pressed);
      return;
    }

    if (note === 0x42) {
      if (pressed && anyShift && !this._heldCue.has(deck)) {
        this._triggerShiftCue(deck);
        return;
      }
      if (pressed) this._heldCue.add(deck);
      else if (!this._heldCue.delete(deck)) return;
      this.cb.onAction?.({ type: pressed ? "cuePress" : "cueRelease", deck });
      return;
    }

    // SHIFT + PFL A/B (either unshifted 0x53 while SHIFT held, or hardware 0x56).
    if (note === 0x53 && anyShift && pressed) {
      if (deck === "A") {
        this.cb.onShiftKeyHit?.("pflA", "MC멘트(-14dB)");
        this.cb.onAction?.({ type: "toggleTalkover", shiftActionKey: "pflA" });
      } else {
        this.cb.onShiftKeyHit?.("pflB", "안전잠금");
        this.cb.onAction?.({ type: "toggleLoadLock", shiftActionKey: "pflB" });
      }
      return;
    }

    // MC profile: unshifted PFL 500ms hold acts as momentary MC Talkover; short tap toggles PFL.
    if (note === 0x53 && this.hardwareProfile === "mc") {
      if (pressed) {
        clearTimeout(this._pflHoldTimer[deck]);
        this._pflHoldFired[deck] = false;
        this._pflHoldTimer[deck] = setTimeout(() => {
          this._pflHoldTimer[deck] = null;
          this._pflHoldFired[deck] = true;
          this._pflTalkoverActive = true;
          this.cb.onAction?.({ type: "setTalkover", active: true, source: "pflHold" });
        }, 500);
      } else {
        const hadPending = Boolean(this._pflHoldTimer[deck]);
        clearTimeout(this._pflHoldTimer[deck]);
        this._pflHoldTimer[deck] = null;
        if (this._pflHoldFired[deck]) {
          this._pflHoldFired[deck] = false;
          this._pflTalkoverActive = false;
          this.cb.onAction?.({ type: "setTalkover", active: false, source: "pflHold" });
        } else if (hadPending) {
          this.cb.onAction?.({ type: "togglePfl", deck });
        }
      }
      return;
    }

    // Four banks of eight pads, each followed by eight shifted notes.
    // Key by logical (deck, bank, slot) so releasing SHIFT before releasing a pad never leaks!
    if (ch < 2 && note >= 0x01 && note <= 0x40) {
      const padKey = this._logicalPadKey(ch, note);
      if (!pressed) {
        const wasSuppressed = this._suppressedPadKeys.delete(padKey);
        if (!wasSuppressed) this.cb.onPadKey?.(deck, note, false);
        const held = this._heldPads.get(padKey);
        this._heldPads.delete(padKey);
        if (typeof held === "string") this.cb.onAction?.({ type: "setFx", deck, fx: held, active: false });
        else if (held && typeof held === "object") this.cb.onAction?.(held);
        return;
      }
      if (this._heldPads.has(padKey)) return;
      const shifted = Boolean(((note - 1) & 8) || this.shiftA || this.shiftB);
      const slot = (note - 1) & 7;

      // MAGIC mode intercepts ALL 4 pad banks (FX, CUE, SAMPLER, LOOP) immediately!
      if (this.magicMode) {
        this._suppressedPadKeys.add(padKey);
        this._heldPads.set(padKey, {
          type: shifted ? "performanceShiftRelease" : "performancePadRelease",
          deck,
          slot,
        });
        this.cb.onAction?.({ type: shifted ? "performanceShift" : "performancePad", deck, slot });
        return;
      }

      // Route SHIFT + Pads 1..8 in BOTH FX (0x01..0x10) and SAMPLER (0x21..0x30) banks to the SHIFT HOLD layer
      // so dead-LED consoles booted in FX mode never fire FX holds instead of SHIFT HOLD actions.
      const isShiftActionPad = ((note >= 0x01 && note <= 0x10) || (note >= 0x21 && note <= 0x30)) && shifted;
      this._heldPads.set(padKey, null);
      if (isShiftActionPad) {
        this._suppressedPadKeys.add(padKey);
        this._handleShiftSamplerPad(deck, slot, padKey);
        return;
      }
      this.cb.onPadKey?.(deck, note, true);

      // SAMPLER bank (unshifted): Left(A) 1..8 -> Quick Songs (when leftSamplerQuickSongs=true) & Right(B) 1..8 -> Sound Effects.
      if (note >= 0x21 && note <= 0x30) {
        if (deck === "A" && this.leftSamplerQuickSongs) {
          this.cb.onAction?.({ type: "triggerQuickSlot", slot, deck: "A" });
        } else {
          this.cb.onAction?.({ type: "performanceFun", deck, slot });
        }
        return;
      }
      // Free SHIFT + LOOP 6, 7, 8 (0x3E..0x40 or 0x36..0x38 while shifted) -> Dance Battle / Time Bomb / Scoreboard.
      if (note >= 0x31 && note <= 0x40 && shifted && slot >= 5 && slot <= 7) {
        if (slot === 5) {
          this.cb.onShiftKeyHit?.("loop6", "댄스배틀");
          this.cb.onAction?.({ type: "toggleDanceBattle", shiftActionKey: "loop6" });
        } else if (slot === 6) {
          this.cb.onShiftKeyHit?.("loop7", "시한폭탄");
          this.cb.onAction?.({ type: "toggleTimeBomb", shiftActionKey: "loop7" });
        } else {
          this.cb.onShiftKeyHit?.("loop8", "팀 점수판");
          this.cb.onAction?.({ type: "toggleScoreboard", shiftActionKey: "loop8" });
        }
        return;
      }
      if (note <= 0x10 && slot === 7) {
        this.cb.onAction?.({ type: "stopAllFx", deck });
        return;
      }
      if (note <= 0x10 && slot === 6) {
        const fx = FULL_FX_PADS[slot];
        // A temporary press must not turn off an effect that was already latched.
        if (this.cb.isFxActive?.(deck, fx)) return;
        this._heldPads.set(padKey, fx);
        this.cb.onAction?.({ type: "setFx", deck, fx, active: true });
        return;
      }
    }

    // The centre encoder is Note 0x5c on channel 1. CC 0x5c is a different control.
    if (ch === 0 && note === 0x5c) {
      if (this.encoderConfig.disableBrowseKnob) return;
      if (pressed) {
        if (this._browsePressed) return;
        this._browsePressed = true;
        clearTimeout(this._browseHoldTimer);
        this._browseHoldFired = false;
        this._browseShiftUsed = this.shiftA || this.shiftB;
        if (this._browseShiftUsed) {
          this.cb.onAction?.({ type: "browsePushLong" });
          return;
        }
        this._browseHoldTimer = setTimeout(() => {
          if (!this._browsePressed) return;
          this._browseHoldFired = true;
          this.cb.onAction?.({ type: "browsePushLong" });
        }, 400);
      } else if (this._browsePressed) {
        this._browsePressed = false;
        clearTimeout(this._browseHoldTimer);
        this.browseFilter.resetMotion();
        if (!this._browseHoldFired && !this._browseShiftUsed) {
          this.cb.onAction?.({ type: "browsePush" });
        }
        this._browseHoldFired = this._browseShiftUsed = false;
      }
      return;
    }

    if (!pressed) return;

    const isShifted = this.shiftA || this.shiftB;
    if ((ch === 0 || ch === 1) && note === 0x58) {
      if (isShifted) {
        this.cb.onShiftKeyHit?.("rec", "루프 캡처");
        return this.cb.onAction?.({ type: "captureLiveLoop", shiftActionKey: "rec" });
      }
      return this.cb.onAction?.({ type: "stopAllFx" });
    }
    if (ch === 0 && note === 0x59) {
      if (isShifted) {
        this.cb.onShiftKeyHit?.("scr", "스크래치 게이트");
        return this.cb.onAction?.({ type: "cycleScratchGate", shiftActionKey: "scr" });
      }
      return this.cb.onAction?.({ type: "toggleScratch" });
    }

    if (note === 0x41) {
      if (isShifted) {
        this.cb.onShiftKeyHit?.("play", "2.5초 페이드");
        return this.cb.onAction?.({ type: "smoothFadeOut", deck, shiftActionKey: "play" });
      }
      return this.cb.onAction?.({ type: "playPause", deck });
    }
    if (note === 0x49) {
      this.cb.onShiftKeyHit?.("play", "2.5초 페이드");
      return this.cb.onAction?.({ type: "smoothFadeOut", deck, shiftActionKey: "play" });
    }
    if (note === 0x4a) {
      return this._triggerShiftCue(deck);
    }
    if (note === 0x43) {
      if (isShifted) {
        const style = deck === "A" ? "echoDrop" : "backspinHorn";
        this.cb.onShiftKeyHit?.("sync", deck === "A" ? "에코드롭 전환" : "백스핀 전환");
        return this.cb.onAction?.({ type: "proTransition", style, deck, shiftActionKey: "sync" });
      }
      return this.cb.onAction?.({ type: "sync", deck });
    }
    if (note === 0x4b) {
      const style = deck === "A" ? "echoDrop" : "backspinHorn";
      this.cb.onShiftKeyHit?.("sync", deck === "A" ? "에코드롭 전환" : "백스핀 전환");
      return this.cb.onAction?.({ type: "proTransition", style, deck, shiftActionKey: "sync" });
    }
    if ((note >= 0x45 && note <= 0x48) || (note >= 0x4d && note <= 0x50)) {
      const mode = ["FX", "CUE", "SAMPLER", "LOOP"][(note - 0x45) & 7];
      this.cb.onPadModeChange?.(deck, mode);
      return this.cb.onAction?.({ type: "padMode", deck, mode });
    }
    if (note === 0x51 || note === 0x54) {
      const target = this._loadDeck(deck);
      const force = Boolean(note === 0x54 || this.shiftA || this.shiftB);
      if (force) this.cb.onShiftKeyHit?.("load", `${target} 강제 로드`);
      return this.cb.onAction?.({ type: "loadSelected", deck: target, force });
    }
    if (note === 0x53) return this.cb.onAction?.({ type: "togglePfl", deck });
    if (note === 0x56) {
      if (deck === "A") {
        this.cb.onShiftKeyHit?.("pflA", "MC멘트(-14dB)");
        return this.cb.onAction?.({ type: "toggleTalkover", shiftActionKey: "pflA" });
      }
      this.cb.onShiftKeyHit?.("pflB", "안전잠금");
      return this.cb.onAction?.({ type: "toggleLoadLock", shiftActionKey: "pflB" });
    }

    // Hot Cues 1..8 & Shift Delete
    if (note >= 0x11 && note <= 0x18) return this.cb.onAction?.({ type: "hotCue", deck, index: note - 0x11, clear: false });
    if (note >= 0x19 && note <= 0x20) return this.cb.onAction?.({ type: "hotCue", deck, index: note - 0x19, clear: true });

    // FX Pads 1..6 (toggle)
    if (note >= 0x01 && note <= 0x06) {
      return this.cb.onAction?.({ type: "toggleFx", deck, fx: FULL_FX_PADS[note - 0x01] });
    }

    // Loop Pads 1..8 + Shift Loop Controls
    if (note >= 0x31 && note <= 0x38) {
      const beats = [0.0625, 0.125, 0.25, 0.5, 1, 2, 4, 8];
      return this.cb.onAction?.({ type: "autoLoop", deck, beats: beats[note - 0x31] });
    }
    if (note === 0x39) return this.cb.onAction?.({ type: "loopIn", deck });
    if (note === 0x3a) return this.cb.onAction?.({ type: "loopOut", deck });
    if (note === 0x3b) return this.cb.onAction?.({ type: "loopResize", deck, factor: 0.5 });
    if (note === 0x3c) return this.cb.onAction?.({ type: "loopResize", deck, factor: 2 });
    if (note === 0x3d) return this.cb.onAction?.({ type: "exitLoop", deck });
  }

  _loadDeck(deck) {
    return this.swapLoadButtons ? (deck === "A" ? "B" : "A") : deck;
  }

  _noteLabel(ch, note) {
    const deck = ch === 1 ? "B" : "A";
    if (ch === 0 && note === 0x5c) return "BROWSE_PUSH";
    if (ch === 0 && note === 0x59) return "SCRATCH_MODE";
    if ((ch === 0 || ch === 1) && note === 0x58) return "STOP_ALL_FX_REC";
    if ((ch === 0 || ch === 1) && note === 0x57) return "MAGIC";
    if (note === 0x41) return `PLAY_${deck}`;
    if (note === 0x42) return `CUE_${deck}`;
    if (note === 0x43) return `SYNC_${deck}`;
    if (note === 0x44) return `SHIFT_${deck}`;
    if ((note >= 0x45 && note <= 0x48) || (note >= 0x4d && note <= 0x50)) {
      const mode = ["FX", "CUE", "SAMPLER", "LOOP"][(note - 0x45) & 7];
      return `${note >= 0x4d ? "SHIFT_" : ""}MODE_${mode}_${deck}`;
    }
    if (note === 0x49) return `SHIFT_PLAY_${deck}`;
    if (note === 0x4a) return `SHIFT_CUE_${deck}`;
    if (note === 0x4b) return `SHIFT_SYNC_${deck}`;
    if (note === 0x51 || note === 0x54) return `${note === 0x54 ? "SHIFT_" : ""}LOAD_${this._loadDeck(deck)}`;
    if (note === 0x52) return `JOG_TOUCH_${deck}`;
    if (note === 0x53) return `PFL_${deck}`;
    if (note === 0x56) return `SHIFT_PFL_${deck}`;
    if (note >= 0x01 && note <= 0x08) return `FX_PAD${note}_${deck}`;
    if (note >= 0x09 && note <= 0x10) return `SHIFT_FX${note - 8}_${deck}`;
    if (note >= 0x11 && note <= 0x18) return `HOTCUE${note - 0x10}_${deck}`;
    if (note >= 0x19 && note <= 0x20) return `DEL_CUE${note - 0x18}_${deck}`;
    if (note >= 0x21 && note <= 0x28) return `SAMPLER${note - 0x20}_${deck}`;
    if (note >= 0x29 && note <= 0x30) return `SHIFT_SAMPLER${note - 0x28}_${deck}`;
    if (note >= 0x31 && note <= 0x38) return `LOOP${note - 0x30}_${deck}`;
    if (note >= 0x39 && note <= 0x40) return `SHIFT_LOOP${note - 0x38}_${deck}`;
    return `NOTE_0x${note.toString(16).toUpperCase()}_${deck}`;
  }
}
