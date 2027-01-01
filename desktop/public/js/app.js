import { installCompactStudio, calibrateQuickSong } from "./compact-studio.js";
import { installBeatPanel } from "./live-beat-panel.js";
import { createVideoDeck } from "./video-deck.js";
import { createVideoNext } from "./video-next.js";
let videoDeck, videoNext, resumeVideo = "";
import { PerformancePads, LIVE_CLIPS, SOUNDBOARD_BANKS } from "./performance-pads.js";
import { LiveBeatMachine, BEAT_PATTERNS } from "./beat-machine.js";
import { DJAudioEngine } from "./audio-engine.js";
import { HerculesMidiEngine, FULL_FX_PADS } from "./midi-engine.js";
import { createEventModes, buildStandbyPopoutHtml } from "./event-modes.js";
import { createConsoleHud, mountStandaloneHudMode, mountGuestMode } from "./console-hud.js";

const $ = (id) => document.getElementById(id);
const qs = (sel, root = document) => root.querySelector(sel);
const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const SAMPLER_LABELS = [...LIVE_CLIPS.map(c => c.name), "서브 드롭"];

const LEARN_ACTIONS = [
  { id: "browse_prev", label: "이전 곡 이동 (선곡 위)" },
  { id: "browse_next", label: "다음 곡 이동 (선곡 아래)" },
  { id: "browse_encoder", label: "회전 노브로 선곡 (대체 인코더)" },
  { id: "load_a", label: "선택곡 -> Deck A 로드" },
  { id: "load_b", label: "선택곡 -> Deck B 로드" },
  { id: "play_a", label: "Deck A 재생 / 일시정지" },
  { id: "play_b", label: "Deck B 재생 / 일시정지" },
  { id: "sync_a", label: "Deck A SYNC" },
  { id: "sync_b", label: "Deck B SYNC" },
  { id: "automix", label: "MAGIC (라이브 패드 전환)" },
];

const state = {
  viewMode: "studio",
  isDesktop: false,
  isAndroid: false,
  tracks: [],
  soloTracks: [],
  filteredTracks: [],
  studioRows: [], // Unified rows in main table: [.. parent] + [subfolders] + [filteredTracks]
  onlineResults: [],
  cachedOnline: [],
  folderMode: "all",
  currentDir: "",
  folderRoots: { pinned: [], drives: [] },
  dirListing: { dir: "", parent: null, breadcrumbs: [], subfolders: [], tracks: [] },
  previewTrackId: null,
  selectedIndex: 0,
  onlineSelectedIndex: 0,
  cachedSelectedIndex: 0,
  activeDockTab: "tabLocal",
  browseTargetDeck: "A",
  autoSwitchDeckOnLoad: true,
  browseFocus: "tracks", // 'tracks' | 'folders'
  consoleView: false,
  folderCursorIndex: 0,
  folderNavItems: [],
  recentFolders: [],
  youtubeWithVideo: true,
  vdjVisible: false,
  browserExpanded: false,
  vdjFx: "fade",
  deckVideoUrl: { A: "", B: "" },
  deckObjectUrl: { A: null, B: null },
  vjPopoutWin: null,
  uiScale: 1.0,
  autoDjLoading: false,
  deckAlreadyPlayed: { A: false, B: false },
  autoNext: {
    enabled: false,
    mode: "mix",
    leadSec: 12,
    order: "sequential",
    loopList: true,
  },
  mobileFxDeck: "A",
  settings: null,
  cuesDb: {},
  remoteHostState: null,
  ws: null,
  wsConnected: false,
  midiLogLines: [],
  midiConnected: false,
  serverInfo: null,
  remoteCount: 0,
  targetFps: 60,
  studioFps: 60,
  ecoMode: false,
  needsDraw: true,
  controlsDirty: true,
  deckDirty: { A: true, B: true },
  overviewCache: { A: null, B: null },
  zoomTileCache: { A: new Map(), B: new Map() },
  loadLock: false,
  loadLockConfirm: { A: 0, B: 0 },
  playedTrackIds: new Set(),
  deckPlaySec: { A: 0, B: 0 },
  deckEndingState: { A: "", B: "" },
  harmonicHighlight: false,
  mobileXyLatch: false,
  mobileGyroFx: false,
  trueSlipMode: false,
  edgeGlow: true,
  bigTouchHud: true,
  ledOutputEnabled: false,
  cueDialControlsSampler: true,
  leftSamplerQuickSongs: true,
  quickDeckTarget: "A",
  hardwareProfile: "dj",
  soundboardBank: "basic",
  tonePlayMode: false,
  scratchGateMode: 0,
  stemMashupActive: false,
  talkoverActive: false,
  vjPopoutRefs: null,
  guestRequests: [],
  vjOverlay: { banner: "", countdownEnd: 0, showQr: false },
  activeMoodTag: "",
  setlistSessions: [],
  quickSlots: Array.from({ length: 8 }, (_, slot) => ({ slot, label: "", path: "", startSec: 0, missing: false, track: null })),
  toastSlots: Array.from({ length: 8 }, (_, slot) => ({ slot, label: "", path: "", startSec: 0, missing: false, track: null })),
  quickConfigTab: "quick",
  favoriteTracks: [],
  favoritePathSet: new Set(),
  favoriteIdSet: new Set(),
  editingQuickSlot: 0,
  assigningQuickTrack: null,
  selectedMobileTrack: null,
  shiftGuidePinned: false,
  lastShiftKeyHit: null,
  visualFx: "lite",
  ytLive: {
    active: false,
    loading: false,
    currentItem: null,
    stream: null,
    volume: 0.85,
    speed: 1.0,
    autoDuck: true,
    autoNext: true,
    ducked: false,
    preloadedUrl: "",
    preloadedStream: null,
    preloadingUrl: "",
  },
};

const engine = new DJAudioEngine();
const performancePads = new PerformancePads(engine);
let eventModes = null;
let consoleHud = null;
let beatStepEls = [];
let lastBeatStepIdx = -1;
let lastStandbyBeatSig = "";
const beatMachine = new LiveBeatMachine(engine, {
  onChange: (st) => syncBeatMachineUI(st),
  onStep: ({ step, isKick }) => {
    if (beatStepEls.length === 16) {
      if (lastBeatStepIdx >= 0 && lastBeatStepIdx < 16) beatStepEls[lastBeatStepIdx].classList.remove("is-now");
      if (step >= 0 && step < 16) {
        beatStepEls[step].classList.add("is-now");
        lastBeatStepIdx = step;
      }
    }
    if (isKick) markDirty();
  },
  onDrop: ({ label } = {}) => {
    lastEdgeDropTs = performance.now();
    const txt = label || "DROP!";
    consoleHud?.fxBurst?.trigger?.("drop", { color: "#ff536d", label: txt });
    eventModes?.standbyVj?.triggerCelebration?.("drop", txt);
    showHwHud("LIVE BEAT · " + txt, true);
    markDirty();
  },
});
const vjSpectrumBuf = new Uint8Array(24);
let lastVjSpecTs = 0;
let lastEdgeDropTs = 0;

const midi = new HerculesMidiEngine({
  onAction: (act) => handleMidiAction(act),
  onPadKey: guideKey,
  onPadShift: id => {
    updateGuide(id);
    if (midi.shiftA || midi.shiftB) highlightTip("shift");
    if (midi.magicMode) renderPanelLabels();
  },
  onShiftChange: (active) => {
    consoleHud?.setShiftActive?.(active);
    consoleHud?.shiftGuide?.setHardwareShift?.(Boolean(active));
    pushHostState(true);
  },
  onShiftKeyHit: (keyId, label) => {
    consoleHud?.shiftGuide?.flashShiftKey?.(keyId, label);
    state.lastShiftKeyHit = { keyId, label: label || "", ts: Date.now() };
    if (label) showHwHud("SHIFT · " + label, true);
    pushHostState(true);
  },
  onPadModeChange: (deck, mode) => {
    consoleHud?.setPadMode(deck, mode);
    consoleHud?.updateFromState(engine.getSnapshot(), buildConsoleHudExtra());
    pushHostState(true);
  },
  onPitchTakeover: (deck, info) => {
    consoleHud?.updatePitchTakeover(deck, info);
  },
  onRawMidi: (ev) => appendMidiLog(ev),
  onStatusChange: (info) => updateMidiStatusUI(info),
  onFilterStats: (st) => updateFilterStatsUI(st),
  onControlActivity: (name, val) => handleHardwareActivity(name, val),
  getSoftwarePitch: (deckId) => engine.getDeck(deckId).pitch,
  isFxActive: (deckId, fx) => Boolean(engine.getDeck(deckId).fx[fx]),
});

// ==================== HARDWARE LIVE VISUAL FEEDBACK (ZERO-REPAINT THROTTLED) ====================
let hwHudTimer = null;
let lastHwHudTs = 0;
function showHwHud(text, immediate = false) {
  const now = performance.now();
  if (!immediate && now - lastHwHudTs < 120) return;
  lastHwHudTs = now;
  const pill = $("hwActivityPill");
  if (!pill) return;
  if (pill.textContent !== text) pill.textContent = text;
  if (!pill.classList.contains("active")) pill.classList.add("active");
  clearTimeout(hwHudTimer);
  hwHudTimer = setTimeout(() => pill.classList.remove("active"), 1400);
}

let midiInLampTimer = null;
let lastMidiLampTs = 0;
function flashMidiInLamp() {
  const now = performance.now();
  if (now - lastMidiLampTs < 160) return;
  lastMidiLampTs = now;
  const el = $("midiInLamp");
  if (!el) return;
  if (!el.classList.contains("lit-in")) el.classList.add("lit-in");
  clearTimeout(midiInLampTimer);
  midiInLampTimer = setTimeout(() => el.classList.remove("lit-in"), 160);
}

function handleHardwareActivity(name, val) {
  flashMidiInLamp();
  consoleHud?.pulseControl(name);
  if (name === "BROWSE_PUSH") return;
  const norm = Math.max(0, Math.min(1, Number(val || 0) / 127));
  if (name === "XFADER") {
    const pctB = Math.round(norm * 100);
    showHwHud(`HW: XFADER A ${100 - pctB}% / B ${pctB}%`);
    consoleHud?.flashControl("CROSSFADER", `A ${100 - pctB} / B ${pctB}`, norm, "#22d3ee");
  } else if (name === "LEVEL_A") {
    const pct = Math.round(norm * 100);
    showHwHud(`HW: DECK A VOL ${pct}%`);
    consoleHud?.flashControl("DECK A VOL", `${pct}%`, norm, "#ff2e55");
  } else if (name === "LEVEL_B") {
    const pct = Math.round(norm * 100);
    showHwHud(`HW: DECK B VOL ${pct}%`);
    consoleHud?.flashControl("DECK B VOL", `${pct}%`, norm, "#1da1ff");
  } else if (/^(HIGH|MID|MEDIUM|LOW|BASS|FILTER)_[AB]$/.test(name)) {
    const side = name.endsWith("_A") ? "A" : "B";
    const db = ((norm - 0.5) * 24).toFixed(1);
    const rawBand = name.slice(0, -2);
    const bandLabel = rawBand === "MEDIUM" ? "MID" : rawBand === "BASS" ? "LOW" : rawBand;
    const lbl = `${bandLabel} ${side}`;
    showHwHud(`HW: ${lbl} ${Number(db) >= 0 ? "+" : ""}${db}dB`);
    consoleHud?.flashControl(lbl, `${Number(db) >= 0 ? "+" : ""}${db} dB`, norm, side === "A" ? "#ff2e55" : "#1da1ff");
  } else if (name === "BROWSE_ENCODER") {
    showHwHud("HW: BROWSE 노브");
  } else {
    showHwHud(`HW: ${name}`);
  }
}

// ==================== CONTROLLABLE LIVE YOUTUBE PLAYER (INSTANT STREAMING) ====================
const ytLiveAudio = new Audio();
ytLiveAudio.preload = "auto";
ytLiveAudio.volume = 0.85;
if ("preservesPitch" in ytLiveAudio) ytLiveAudio.preservesPitch = true;
let ytDuckAnim = null;
let liveRequest = 0;
let transportRevision = 0;
let pausing = false;
let heldAutoNext = null;
// Keep track identities, never decoded audio buffers. A replacement track is not a resume target.
let pausedDecks = [];

function autoNextHeld(deck) {
  return Boolean(deck.slip.hand) || (heldAutoNext?.deck === deck && heldAutoNext.track === deck.track);
}

function pauseStandby() {
  liveRequest++;
  clearInterval(ytDuckAnim);
  state.ytLive.loading = false;
  state.ytLive.ducked = false;
  ytLiveAudio.pause();
  ytLiveAudio.volume = state.ytLive.volume;
  $("ytLiveVideo")?.pause();
  syncYtLiveUI();
}

function stopAuxiliaryAudio() {
  if (isYoutubeWebOpen()) requestWeb("pause");
  if (state.previewTrackId || previewAudio.hasAttribute("src")) stopPreview();
  pauseStandby();
  stopPerformance();
}

// Mouse, controller, keyboard and remote must all cancel a queued handoff.
// A separately playing deck stays available to the DJ.
function manualTransport(deck, stop = false) {
  if (!deck) return;
  resumeVideo="";
  if(videoDeck?.owns(deck.id)){transportRevision++;return stop ? videoDeck.cue() : videoDeck.toggle();}
  transportRevision++;
  if (!stop && !deck.isPlaying) {
    if (!hasDeckAudio(deck)) {
      if (performancePads.groups.size > 0 || performancePads.drumrollActive) {
        performancePads.stop();
        engine.stopSamplers();
        showHwHud("샘플 효과음 정지", true);
        markDirty();
      }
      return;
    }
    heldAutoNext = null;
    pausedDecks = [];
    if (state.previewTrackId && state.previewTrackId === deck.track?.id) stopPreview();
    deck.play(true);
    syncQuickSlotPlayingState();
    return;
  }
  if (stop && !deck.isPlaying && (performancePads.groups.size > 0 || performancePads.drumrollActive)) {
    performancePads.stop();
    engine.stopSamplers();
    showHwHud("샘플 효과음 정지", true);
  }
  pausing = true;
  try {
    if (engine.autoMixActive) {
      // Pausing the incoming song must not requeue it at the next tick or at EOF.
      const from = engine.transitionFrom;
      if (from && from !== deck && from.isPlaying) heldAutoNext = { deck: from, track: from.track };
      engine.cancelAutoTransition();
    }
    if (state.isAndroid && deck.track) state.deckAlreadyPlayed[deck.id] = true;
    if (stop) deck.stop(true);
    else deck.pause();
    pausedDecks = stop ? [] : [{ deck, track: deck.track }];
    if (!engine.deckA.isPlaying && !engine.deckB.isPlaying && !ytInlineState.playing) stopAuxiliaryAudio();
    else if (state.previewTrackId && state.previewTrackId===deck.track?.id) stopPreview();
    syncQuickSlotPlayingState();
    syncVdjVideosFrame();
    markDirty();
  } finally { pausing = false; }
}

function runDeckSync(deckId) {
  const id = deckId === "B" ? "B" : "A";
  const deck = engine.getDeck(id);
  const other = id === "A" ? engine.deckB : engine.deckA;
  const res = deck?.toggleSync
    ? deck.toggleSync(other, true)
    : (deck?.syncTo(other, true) ? "on" : "fail");
  midi.notifySoftwarePitchChanged(id);
  if (res === "off") {
    const base = (deck?.baseBpm || 120).toFixed(1);
    showHwHud(`Deck ${id} SYNC 해제 -> 원래 속도 (${base} BPM)`, true);
    showToast(`Deck ${id} SYNC 해제 · 원래 속도 (${base} BPM)`);
    consoleHud?.flashControl?.(`SYNC ${id}`, "OFF (원속)", 0, "#94a3b8");
  } else if (res === "on") {
    const effBpm = deck.getEffectiveBpm().toFixed(1);
    const pct = (deck.pitch || 0) * (deck.pitchRange || 0.08) * 100;
    const sign = pct >= 0 ? "+" : "";
    showHwHud(`${id} -> ${other.id} SYNC ON (${effBpm} BPM / ${sign}${pct.toFixed(1)}%)`, true);
    showToast(`${id} -> ${other.id} SYNC ON (${effBpm} BPM · ${sign}${pct.toFixed(1)}%)`);
    consoleHud?.flashControl?.(`SYNC ${id}`, `${effBpm} BPM`, 1, id === "B" ? "#38bdf8" : "#ff536d");
  } else {
    const selfLoaded = hasDeckAudio(deck);
    const otherLoaded = hasDeckAudio(other);
    const msg = !selfLoaded
      ? "현재 덱에 곡을 먼저 올려주세요"
      : !otherLoaded
        ? "반대편 덱에 곡을 먼저 올려주세요 (SYNC는 옆 덱 속도에 맞춤)"
        : `${id} SYNC 불가 (양쪽 덱에 곡을 올려주세요)`;
    showHwHud(msg, true);
    showToast(msg);
  }
  syncStudioControlsFromEngine();
  if (state.viewMode !== "studio" || state.isAndroid) {
    syncMobileUIFromState(engine.getSnapshot());
  }
  pushHostState(true);
  markDirty();
  return res;
}

function pauseEverything() {
  transportRevision++;
  pausing = true;
  try {
    if (ytInlineState.open) {
      if(ytInlineState.playing) resumeVideo=ytInlineState.videoId;
      videoDeck.pause();
    }
    const playing = [engine.deckA, engine.deckB].filter(d => d.isPlaying && !d._cuePreviewing);
    if (playing.length) pausedDecks = playing.map(deck => ({ deck, track: deck.track }));
    engine.cancelAutoTransition();
    engine.deckA.pause();
    engine.deckB.pause();
    stopAuxiliaryAudio();
    syncVdjVideosFrame();
    showHwHud("전체 일시정지", true);
    markDirty();
  } finally { pausing = false; }
}

function toggleStudioPlayback() {
  const decks = [engine.deckA, engine.deckB];
  if (ytInlineState.playing || beatMachine.isPlaying || beatMachine.buildupActive || performancePads.drumrollActive || decks.some(d => d.isPlaying || d.slip.hand || d.slip.cut || d.buildUpActive) ||
      engine.autoMixActive || !previewAudio.paused || !ytLiveAudio.paused || state.ytLive.loading ||
      performancePads.groups.size || performancePads.pending.size || engine._samplerVoices?.size) {
    pauseEverything();
    return;
  }
  if (state.activeDockTab === "tabYouTubeWeb" && isYoutubeWebOpen()) {
    youtubeTransport();
    return;
  }
  const resume = pausedDecks.filter(({deck,track}) => !videoDeck?.owns(deck.id) && deck.buffer && deck.track===track);
  if(ytInlineState.open && (resumeVideo===ytInlineState.videoId || !resume.length)){
    resumeVideo=""; videoDeck.play();
    if(!resume.length)return;
  }
  if (!resume.length) {
    const target = engine.getDeck(state.browseTargetDeck);
    const loaded = target?.buffer ? target : decks.find(d => d.buffer);
    if (!loaded) return showHwHud("먼저 덱에 곡을 불러오세요", true);
    return manualTransport(loaded);
  }
  transportRevision++;
  pausedDecks = [];
  heldAutoNext = null;
  // Quantized launch can shift the second deck relative to the first.
  for (const { deck } of resume) deck.play(false);
  showHwHud("재생 재개 · " + resume.map(({ deck }) => deck.id).join(" + "), true);
}

function setYtLiveVolume(v, updateSliders = true) {
  const clamped = Math.max(0, Math.min(1, Number(v) || 0));
  state.ytLive.volume = clamped;
  if (!state.ytLive.ducked) ytLiveAudio.volume = clamped;
  if (updateSliders) {
    if ($("ytLiveVol")) $("ytLiveVol").value = String(clamped);
    if ($("miniYtVol")) $("miniYtVol").value = String(clamped);
  }
}

function duckYoutubeLive(shouldDuck) {
  if (!state.ytLive.autoDuck || !state.ytLive.active) return;
  if (shouldDuck && !ytLiveAudio.paused && !state.ytLive.ducked) {
    state.ytLive.ducked = true;
    clearInterval(ytDuckAnim);
    const startVol = ytLiveAudio.volume;
    const startTs = performance.now();
    ytDuckAnim = setInterval(() => {
      const p = Math.min(1, (performance.now() - startTs) / 1100);
      ytLiveAudio.volume = Math.max(0, startVol * (1 - p));
      if (p >= 1) {
        clearInterval(ytDuckAnim);
        ytLiveAudio.pause();
        const vEl = $("ytLiveVideo");
        if (vEl) vEl.pause();
        ytLiveAudio.volume = state.ytLive.volume;
        state.ytLive.ducked = false;
        syncYtLiveUI();
        showToast("DJ 덱 재생 -> 유튜브 대기 음악 자동 페이드아웃");
      }
    }, 45);
  }
}

function syncYtLiveUI() {
  const playing = !ytLiveAudio.paused && Boolean(state.ytLive.stream);
  const loaded = Boolean(state.ytLive.stream);
  const title = state.ytLive.stream?.title || "아래 검색 결과에서 [▶ 바로재생]을 누르면 다운로드 대기 없이 즉시 재생됩니다";
  if ($("ytLiveDot")) $("ytLiveDot").classList.toggle("playing", playing);
  if ($("ytLiveTitle")) $("ytLiveTitle").textContent = state.ytLive.loading ? "유튜브 실시간 스트림 연결 중 (~1.5초)..." : title;
  if ($("btnYtPlayPause")) $("btnYtPlayPause").textContent = playing ? "|| 일시정지" : "▶ 재생";
  if ($("btnMiniYtPlay")) {
    $("btnMiniYtPlay").hidden = !loaded;
    $("btnMiniYtPlay").textContent = playing ? "||" : "▶";
  }
  if ($("btnMiniYtNext")) $("btnMiniYtNext").hidden = !loaded;
  if ($("miniYtStrip")) $("miniYtStrip").hidden = !loaded;
  if ($("miniYtTitle")) $("miniYtTitle").textContent = loaded ? `YT: ${title}` : "유튜브 대기 중";
  if ($("miniVdjLabel")) $("miniVdjLabel").textContent = playing ? "유튜브 LIVE" : "미니 영상";
  if ($("btnYtAutoDuck")) $("btnYtAutoDuck").classList.toggle("active", state.ytLive.autoDuck);
  if ($("btnYtAutoNext")) $("btnYtAutoNext").classList.toggle("active", state.isAndroid ? state.autoNext.enabled : state.ytLive.autoNext);

  const ytVid = $("ytLiveVideo");
  const showYtLayer = loaded && Boolean(state.ytLive.stream?.videoUrl) && (!engine.deckA.isPlaying && !engine.deckB.isPlaying || playing);
  if (ytVid) ytVid.hidden = !showYtLayer;
  if ($("vdjEmptyMaster")) {
    $("vdjEmptyMaster").hidden = Boolean(state.deckVideoUrl.A || state.deckVideoUrl.B || showYtLayer);
  }
}

async function playYoutubeLive(item) {
  if (!item) return;
  const cleanUrl = item.webpageUrl || item.url || "";
  if (!/^https?:\/\//i.test(cleanUrl)) {
    showToast("올바른 유튜브 링크를 입력하세요.");
    return;
  }
  stopPreview();
  const ticket = ++liveRequest;
  state.ytLive.loading = true;
  state.ytLive.currentItem = item;
  state.ytLive.active = true;
  syncYtLiveUI();
  showToast(`유튜브 바로재생 연결 중: ${item.title || cleanUrl}`);

  try {
    let st = null;
    if (state.ytLive.preloadedStream && state.ytLive.preloadedUrl === cleanUrl) {
      st = state.ytLive.preloadedStream;
      state.ytLive.preloadedUrl = "";
      state.ytLive.preloadedStream = null;
    } else {
      const res = await fetch("/api/online/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: cleanUrl,
          title: item.title || "",
          artist: item.artist || "",
          thumbnail: item.thumbnail || "",
        }),
      });
      const data = await res.json();
      if (ticket!==liveRequest) return;
      if (!res.ok || !data.stream) throw new Error(data.error || "스트림 연결 실패");
      st = data.stream;
    }
    state.ytLive.stream = st;
    state.ytLive.loading = false;
    state.ytLive.ducked = false;

    ytLiveAudio.pause();
    ytLiveAudio.src = st.audioUrl;
    ytLiveAudio.playbackRate = state.ytLive.speed;
    ytLiveAudio.volume = state.ytLive.volume;
    ytLiveAudio.load();

    const ytVid = $("ytLiveVideo");
    if (ytVid) {
      if (st.videoUrl) {
        ytVid.src = st.videoUrl;
        ytVid.muted = true;
        ytVid.playbackRate = state.ytLive.speed;
        ytVid.load();
        ytVid.hidden = false;
        if (!state.vdjVisible) setVdjVisible(true);
      } else {
        ytVid.pause();
        ytVid.removeAttribute("src");
        ytVid.hidden = true;
      }
    }

    // Sync to popout Standby Screen if open
    if (state.vjPopoutWin && !state.vjPopoutWin.closed) {
      const pv = state.vjPopoutWin.document.getElementById("popVideoYt");
      if (pv) {
        if (st.videoUrl) { pv.src = st.videoUrl; pv.muted = true; pv.load(); pv.style.display = "block"; }
        else { pv.pause(); pv.removeAttribute("src"); pv.style.display = "none"; }
      }
    }

    await ytLiveAudio.play();
    if (ticket!==liveRequest) return;
    if (ytVid && st.videoUrl) ytVid.play().catch(() => {});
    syncYtLiveUI();
    markDirty();
    showToast(`[YT 바로재생] ${st.title}`);
  } catch (err) {
    if (ticket!==liveRequest) return;
    state.ytLive.loading = false;
    syncYtLiveUI();
    showToast(`유튜브 바로재생 실패: ${err.message}`);
  }
}

function toggleYoutubeLivePlay() {
  if (state.ytLive.loading || !ytLiveAudio.paused) { pauseStandby(); markDirty(); return; }
  if (!state.ytLive.stream) {
    const pick = state.onlineResults[state.onlineSelectedIndex] || state.onlineResults[0];
    if (pick) playYoutubeLive(pick);
    else showToast("먼저 유튜브에서 노래를 검색하거나 URL을 입력하세요.");
    return;
  }
  const ytVid = $("ytLiveVideo");
  if (ytLiveAudio.paused) {
    ytLiveAudio.volume = state.ytLive.volume;
    ytLiveAudio.play().catch(() => {});
    if (ytVid && state.ytLive.stream.videoUrl) ytVid.play().catch(() => {});
  } else {
    ytLiveAudio.pause();
    if (ytVid) ytVid.pause();
  }
  syncYtLiveUI();
  markDirty();
}

function stepYoutubeLiveQueue(delta) {
  const pool = state.onlineResults.length ? state.onlineResults : state.cachedOnline;
  if (!pool.length) { showToast("유튜브 목록에 다음 곡이 없습니다."); return; }
  const curUrl = state.ytLive.stream?.webpageUrl || state.ytLive.currentItem?.webpageUrl;
  const idx = pool.findIndex((x) => (x.webpageUrl || x.url) === curUrl);
  const nextIdx = idx < 0 ? 0 : (idx + delta + pool.length) % pool.length;
  state.onlineSelectedIndex = nextIdx;
  qsa("#onlineResultsList .online-item").forEach((r, i) => r.classList.toggle("selected", i === nextIdx));
  playYoutubeLive(pool[nextIdx]);
}

ytLiveAudio.addEventListener("timeupdate", () => {
  const dur = Number.isFinite(ytLiveAudio.duration) && ytLiveAudio.duration > 0 ? ytLiveAudio.duration : (state.ytLive.stream?.duration || 0);
  const cur = ytLiveAudio.currentTime || 0;
  const seek = $("ytLiveSeek");
  if (seek && dur > 0 && document.activeElement !== seek) {
    seek.value = String(Math.min(1000, Math.round((cur / dur) * 1000)));
  }
  if ($("ytLiveTime")) $("ytLiveTime").textContent = `${fmtTime(cur)} / ${fmtTime(dur)}`;
  const ytVid = $("ytLiveVideo");
  if (ytVid && !ytVid.hidden && ytVid.src) {
    if (!ytLiveAudio.paused && ytVid.paused && ytVid.readyState >= 2) ytVid.play().catch(() => {});
    if (Number.isFinite(ytVid.duration) && Math.abs(ytVid.currentTime - cur) > 0.22) {
      try { ytVid.currentTime = Math.min(cur, Math.max(0, ytVid.duration - 0.1)); } catch {}
    }
  }
  if (state.vjPopoutWin && !state.vjPopoutWin.closed) syncVdjVideosFrame();
  // Seamless Next-Track Preload: pre-resolve next YouTube stream when <= 25s remain
  if (state.ytLive.autoNext && !ytLiveAudio.paused && dur > 35 && (dur - cur) <= 25 && (dur - cur) > 2 && state.onlineResults.length > 1) {
    const curUrl = state.ytLive.stream?.webpageUrl || state.ytLive.currentItem?.webpageUrl;
    const idx = state.onlineResults.findIndex((x) => (x.webpageUrl || x.url) === curUrl);
    if (idx >= 0) {
      const nextItem = state.onlineResults[(idx + 1) % state.onlineResults.length];
      const nextUrl = nextItem?.webpageUrl || nextItem?.url || "";
      if (nextUrl && state.ytLive.preloadedUrl !== nextUrl && state.ytLive.preloadingUrl !== nextUrl) {
        state.ytLive.preloadingUrl = nextUrl;
        fetch("/api/online/resolve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: nextUrl,
            title: nextItem.title || "",
            artist: nextItem.artist || "",
            thumbnail: nextItem.thumbnail || "",
          }),
        })
          .then((r) => r.json())
          .then((data) => {
            if (data?.stream) {
              state.ytLive.preloadedUrl = nextUrl;
              state.ytLive.preloadedStream = data.stream;
            }
          })
          .catch(() => {})
          .finally(() => {
            if (state.ytLive.preloadingUrl === nextUrl) state.ytLive.preloadingUrl = "";
          });
      }
    }
  }
});

ytLiveAudio.addEventListener("ended", () => {
  syncYtLiveUI();
  if (state.ytLive.autoNext && state.onlineResults.length > 1) {
    stepYoutubeLiveQueue(1);
  }
});

// ==================== UI SCALE, SMART A/B TARGET & VDJ VIDEO ====================
function applyUiScale(scale, save = false) {
  const clamped = Math.max(0.85, Math.min(1.3, Math.round(Number(scale) * 20) / 20 || 1));
  const changed = state.uiScale !== clamped || document.documentElement.style.getPropertyValue("--ui-scale") !== String(clamped);
  state.uiScale = clamped;
  if (changed) document.documentElement.style.setProperty("--ui-scale", String(clamped));
  const pct = `${Math.round(clamped * 100)}%`;
  if ($("uiScaleLabel")) $("uiScaleLabel").textContent = pct;
  if ($("selUiScale")) {
    const opts = Array.from($("selUiScale").options).map((o) => Number(o.value));
    const nearest = opts.reduce((a, b) => (Math.abs(b - clamped) < Math.abs(a - clamped) ? b : a), 1);
    $("selUiScale").value = String(nearest);
  }
  if (save) saveSettingsToServer({ uiScale: clamped });
  if (changed) {
    invalidateLibMetrics();
    requestAnimationFrame(() => {
      measureLibRowHeight(true);
      if (state.viewMode === "studio") renderStudioLibrary();
    });
  }
}

let targetFlashTimer = null;
function setBrowseTargetDeck(deckId, announce = false) {
  const next = deckId === "B" ? "B" : "A";
  state.browseTargetDeck = next;
  document.body.dataset.browseTarget = next;

  [$("btnBrowseTarget"), $("btnBrowseTargetOnline")].forEach((btn) => {
    if (!btn) return;
    btn.textContent = btn.id === "btnBrowseTarget" ? `대상: ${next}` : `노브 대상: DECK ${next}`;
    btn.classList.toggle("target-a", next === "A");
    btn.classList.toggle("target-b", next === "B");
  });

  $("deckPanelA")?.classList.remove("target-highlight-a");
  $("deckPanelB")?.classList.remove("target-highlight-b");
  const panel = next === "A" ? $("deckPanelA") : $("deckPanelB");
  panel?.classList.add(next === "A" ? "target-highlight-a" : "target-highlight-b");
  clearTimeout(targetFlashTimer);
  targetFlashTimer = setTimeout(() => {
    $("deckPanelA")?.classList.remove("target-highlight-a");
    $("deckPanelB")?.classList.remove("target-highlight-b");
  }, 650);

  if (announce) {
    showHwHud(`노브 대상 -> DECK ${next}`);
    showToast(`선곡 노브 대상 전환 -> DECK ${next} (${next === "A" ? "빨강" : "파랑"})`);
  }
}

function setVdjVisible(visible) {
  state.vdjVisible = Boolean(visible);
  document.body.classList.toggle("show-vdj", state.vdjVisible);
  $("btnToggleVdj")?.classList.toggle("active", state.vdjVisible);
  markDirty();
}

function setDeckVideoSource(deckId, url, isObjectUrl = false) {
  if (state.deckObjectUrl[deckId]) {
    try { URL.revokeObjectURL(state.deckObjectUrl[deckId]); } catch {}
    state.deckObjectUrl[deckId] = null;
  }
  if (isObjectUrl && url) state.deckObjectUrl[deckId] = url;
  state.deckVideoUrl[deckId] = url || "";

  const vMix = $(`videoMix${deckId}`);
  if (vMix) {
    if (url) {
      if (vMix.src !== url) vMix.src = url;
      vMix.muted = true;
      vMix.load();
      vMix.style.display = "block";
    } else {
      vMix.pause();
      vMix.removeAttribute("src");
      vMix.load();
      vMix.style.display = "none";
    }
  }
  if ($("vdjEmptyMaster")) $("vdjEmptyMaster").hidden = Boolean(state.deckVideoUrl.A || state.deckVideoUrl.B);

  // Sync popout VJ window if open (using cached refs)
  if (state.vjPopoutWin && !state.vjPopoutWin.closed) {
    const pv = state.vjPopoutRefs?.[deckId === "A" ? "popVideoA" : "popVideoB"] || state.vjPopoutWin.document.getElementById(`popVideo${deckId}`);
    if (pv) {
      if (url) { pv.src = url; pv.muted = true; pv.load(); pv.style.display = "block"; }
      else { pv.pause(); pv.removeAttribute("src"); pv.style.display = "none"; }
    }
  }

  if (url && !state.vdjVisible) setVdjVisible(true);
}

function syncOneVideoElement(videoEl, deck) {
  if (!videoEl || !videoEl.src) return;
  const targetRate = Math.max(0.25, Math.min(2.5, deck.getPlaybackRate()));
  if (Math.abs(videoEl.playbackRate - targetRate) > 0.015) {
    try { videoEl.playbackRate = targetRate; } catch {}
  }
  const deckTime = deck.getCurrentTime();
  if (deck.isPlaying && !deck.slip.hand) {
    if (videoEl.paused && videoEl.readyState >= 2) {
      videoEl.play().catch(() => {});
    }
    if (Number.isFinite(videoEl.duration) && Math.abs(videoEl.currentTime - deckTime) > 0.16) {
      try { videoEl.currentTime = Math.min(deckTime, Math.max(0, videoEl.duration - 0.05)); } catch {}
    }
  } else {
    if (!videoEl.paused) videoEl.pause();
    if (videoEl.readyState >= 1 && Number.isFinite(videoEl.duration) && Math.abs(videoEl.currentTime - deckTime) > 0.1) {
      try { videoEl.currentTime = Math.min(deckTime, Math.max(0, videoEl.duration - 0.05)); } catch {}
    }
  }
}

function setStyleDiff(el, prop, val) {
  if (el && el.style[prop] !== val) el.style[prop] = val;
}

function applyVideoCrossfadeStyles(elA, elB, xf, fx, hasA, hasB) {
  if (!elA || !elB) return;
  let opA = hasA ? 1 - xf : 0;
  let opB = hasB ? xf : 0;
  if (hasA && !hasB) { opA = xf > 0.94 ? 0.25 : 1; opB = 0; }
  if (!hasA && hasB) { opA = 0; opB = xf < 0.06 ? 0.25 : 1; }

  if (fx === "wipe" && hasA && hasB) {
    setStyleDiff(elA, "clipPath", "");
    setStyleDiff(elA, "transform", "");
    setStyleDiff(elB, "transform", "");
    setStyleDiff(elA, "opacity", "1");
    setStyleDiff(elB, "opacity", "1");
    const pct = Math.max(0, Math.min(100, (1 - xf) * 100));
    setStyleDiff(elB, "clipPath", `inset(0 0 0 ${pct.toFixed(1)}%)`);
  } else if (fx === "zoom" && hasA && hasB) {
    setStyleDiff(elA, "clipPath", "");
    setStyleDiff(elB, "clipPath", "");
    setStyleDiff(elA, "opacity", opA.toFixed(3));
    setStyleDiff(elB, "opacity", opB.toFixed(3));
    setStyleDiff(elA, "transform", `scale(${(1 + xf * 0.16).toFixed(3)})`);
    setStyleDiff(elB, "transform", `scale(${(1.16 - xf * 0.16).toFixed(3)})`);
  } else {
    setStyleDiff(elA, "clipPath", "");
    setStyleDiff(elB, "clipPath", "");
    setStyleDiff(elA, "transform", "");
    setStyleDiff(elB, "transform", "");
    setStyleDiff(elA, "opacity", opA.toFixed(3));
    setStyleDiff(elB, "opacity", opB.toFixed(3));
  }
}

function cacheVjPopoutRefs(w) {
  if (!w || w.closed) { state.vjPopoutRefs = null; return null; }
  const d = w.document;
  state.vjPopoutRefs = {
    popVideoA: d.getElementById("popVideoA"),
    popVideoB: d.getElementById("popVideoB"),
    popVideoYt: d.getElementById("popVideoYt"),
    popNowTitle: d.getElementById("popNowTitle"),
    popNowSub: d.getElementById("popNowSub"),
    popNextLine: d.getElementById("popNextLine"),
    popAudioBg: d.getElementById("popAudioBg"),
  };
  return state.vjPopoutRefs;
}

function syncVdjVideosFrame() {
  const popOpen = Boolean(state.vjPopoutWin && !state.vjPopoutWin.closed);
  if (!popOpen && state.vjPopoutRefs) state.vjPopoutRefs = null;
  const hasA = Boolean(state.deckVideoUrl.A);
  const hasB = Boolean(state.deckVideoUrl.B);

  if (state.vdjVisible && (hasA || hasB)) {
    if (hasA) syncOneVideoElement($("videoMixA"), engine.deckA);
    if (hasB) syncOneVideoElement($("videoMixB"), engine.deckB);
    applyVideoCrossfadeStyles($("videoMixA"), $("videoMixB"), engine.crossfader, state.vdjFx, hasA, hasB);
  }

  if (popOpen) {
    const refs = state.vjPopoutRefs || cacheVjPopoutRefs(state.vjPopoutWin);
    if (!refs) return;
    const pA = refs.popVideoA;
    const pB = refs.popVideoB;
    const pYt = refs.popVideoYt;
    const ytPlaying = !ytLiveAudio.paused && Boolean(state.ytLive.stream);
    const anyDeckPlaying = engine.deckA.isPlaying || engine.deckB.isPlaying;
    const useYtLive = ytPlaying && !anyDeckPlaying;

    if (pYt) {
      if (useYtLive && state.ytLive.stream?.videoUrl) {
        if (pYt.src !== state.ytLive.stream.videoUrl) { pYt.src = state.ytLive.stream.videoUrl; pYt.load(); }
        setStyleDiff(pYt, "display", "block");
        setStyleDiff(pYt, "opacity", "1");
        if (pYt.paused && pYt.readyState >= 2) pYt.play().catch(() => {});
        if (Math.abs(pYt.currentTime - ytLiveAudio.currentTime) > 0.25) {
          try { pYt.currentTime = ytLiveAudio.currentTime; } catch {}
        }
      } else {
        setStyleDiff(pYt, "opacity", "0");
        if (!pYt.paused) pYt.pause();
      }
    }

    if (hasA) syncOneVideoElement(pA, engine.deckA);
    if (hasB) syncOneVideoElement(pB, engine.deckB);
    applyVideoCrossfadeStyles(pA, pB, engine.crossfader, state.vdjFx, hasA && !useYtLive, hasB && !useYtLive);

    const quizState = eventModes?.quiz?.getState?.();
    const spoilerBlocked = Boolean(quizState?.active && !quizState?.revealed);
    const activeDeck = engine.crossfader <= 0.5 ? (engine.deckA.buffer ? engine.deckA : engine.deckB) : (engine.deckB.buffer ? engine.deckB : engine.deckA);
    const hasActiveVid = !spoilerBlocked && (useYtLive ? Boolean(state.ytLive.stream?.videoUrl) : (activeDeck.id === "A" ? hasA : hasB));
    let titleTxt, subTxt;
    if (spoilerBlocked) {
      titleTxt = `Q.${String(quizState.round || 1).padStart(2, "0")} 이 노래는?`;
      subTxt = "노래맞추기 진행 중 · 정답을 맞춰 보세요!";
    } else if (useYtLive) {
      titleTxt = state.ytLive.stream.title || "YouTube Live";
      subTxt = `${state.ytLive.stream.artist || "YouTube"}  |  LIVE BGM`;
    } else {
      titleTxt = activeDeck.buffer ? activeDeck.track?.title || "NOW PLAYING" : "아이디어팩토리 믹싱 스튜디오 — 대기 중";
      subTxt = activeDeck.buffer ? `${activeDeck.track?.artist || "DJ MIX"}  |  ${activeDeck.getEffectiveBpm().toFixed(1)} BPM${activeDeck.musicalKey ? "  |  " + activeDeck.musicalKey.label : ""}` : "잠시 후 음악이 시작됩니다";
    }
    setTextDiff(refs.popNowTitle, titleTxt);
    setTextDiff(refs.popNowSub, subTxt);
    const nextTxt = spoilerBlocked ? "" : ($("nextTrackBadge")?.textContent || "");
    setTextDiff(refs.popNextLine, nextTxt && !nextTxt.includes("없음") ? nextTxt : "");
    setStyleDiff(refs.popAudioBg, "opacity", hasActiveVid ? "0" : "1");
  }
}

function openVdjPopout() {
  if (state.vjPopoutWin && !state.vjPopoutWin.closed) {
    state.vjPopoutWin.focus();
    return;
  }
  const w = window.open("about:blank", "HerculesVJScreen", "width=1024,height=600");
  if (!w) { showToast("대기화면 팝아웃 창이 차단되었습니다."); return; }
  const guestUrl = state.serverInfo?.guestUrl || `${location.origin}/?mode=guest`;
  const qrSvg = state.serverInfo?.guestQrSvg || "";
  const showBrandCredit = eventModes?.standbyVj?.getShowBrandCredit?.() ?? true;
  w.document.open();
  w.document.write(buildStandbyPopoutHtml({ guestUrl, qrSvg, showBrandCredit }));
  w.document.close();
  state.vjPopoutWin = w;
  cacheVjPopoutRefs(w);
  if (state.deckVideoUrl.A) { const v = state.vjPopoutRefs?.popVideoA; if (v) { v.src = state.deckVideoUrl.A; v.load(); } }
  if (state.deckVideoUrl.B) { const v = state.vjPopoutRefs?.popVideoB; if (v) { v.src = state.deckVideoUrl.B; v.load(); } }
  syncVdjVideosFrame();
  eventModes?.standbyVj?.syncAllToPopout();
  pushPartyStateToServer();
  markDirty();
  showToast("대기화면 LIVE VJ 2.0 팝아웃 창이 열렸습니다 (더블클릭: 전체화면)");
}

// ==================== UTILITIES ====================
function deckClock(deck, remaining) {
  const hand = deck.slip.hand;
  if (!hand) return "-" + fmtTime(Math.max(0,remaining));
  if (!hand.willSeek) return "원위치";
  const diff=hand.target-hand.start;
  return (diff < 0 ? "−" : "+") + Math.abs(diff).toFixed(Math.abs(diff)<100 ? 1 : 0) + "초";
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function showToast(msg) {
  const host = $("toastHost");
  if (!host) return;
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => el.remove(), 2500);
}

let rafId = 0;
function ensureAnimationLoop() {
  if (!rafId) rafId = requestAnimationFrame(animationFrameLoop);
}

function markDirty(deckId = null) {
  state.needsDraw = true;
  if (deckId === "A" || deckId === "B") state.deckDirty[deckId] = true;
  else { state.deckDirty.A = true; state.deckDirty.B = true; }
  ensureAnimationLoop();
}

function getEffectiveState() {
  if (state.viewMode === "remote" && state.remoteHostState) return state.remoteHostState;
  return engine.getSnapshot();
}

function updateClock() {
  const el = $("topClock");
  if (!el) return;
  const now = new Date();
  const h = String(now.getHours()).padStart(2, "0");
  const m = String(now.getMinutes()).padStart(2, "0");
  el.textContent = `${h}:${m}`;
}

// ==================== DJUCED-STYLE SVG ROTARY KNOBS ====================
const knobMap = new Map();

function polarToCartesian(cx, cy, r, deg) {
  const rad = ((deg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(cx, cy, r, startAngle, endAngle) {
  const a1 = Math.min(startAngle, endAngle);
  const a2 = Math.max(startAngle, endAngle);
  if (Math.abs(a2 - a1) < 1) return "";
  const start = polarToCartesian(cx, cy, r, a2);
  const end = polarToCartesian(cx, cy, r, a1);
  const largeArc = a2 - a1 <= 180 ? "0" : "1";
  return `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
}

function buildKnobSvg(color) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 56 56");

  // Ultra-light 5-node crisp studio rotary knob (zero radialGradient/110-tick overhead!)
  const centerTick = document.createElementNS(ns, "line");
  centerTick.setAttribute("x1", "28");
  centerTick.setAttribute("y1", "1.5");
  centerTick.setAttribute("x2", "28");
  centerTick.setAttribute("y2", "4.8");
  centerTick.setAttribute("stroke", "#94a3b8");
  centerTick.setAttribute("stroke-width", "1.8");
  centerTick.setAttribute("stroke-linecap", "round");
  svg.appendChild(centerTick);

  const bgArc = document.createElementNS(ns, "path");
  bgArc.setAttribute("d", describeArc(28, 28, 21.5, -135, 135));
  bgArc.setAttribute("fill", "none");
  bgArc.setAttribute("stroke", "#3e495a");
  bgArc.setAttribute("stroke-width", "4");
  bgArc.setAttribute("stroke-linecap", "round");
  svg.appendChild(bgArc);

  const valArc = document.createElementNS(ns, "path");
  valArc.setAttribute("fill", "none");
  valArc.setAttribute("stroke", color);
  valArc.setAttribute("stroke-width", "4");
  valArc.setAttribute("stroke-linecap", "round");
  svg.appendChild(valArc);

  const body = document.createElementNS(ns, "circle");
  body.setAttribute("cx", "28");
  body.setAttribute("cy", "28");
  body.setAttribute("r", "16.5");
  body.setAttribute("fill", "#171e2d");
  body.setAttribute("stroke", "#0a0f16");
  body.setAttribute("stroke-width", "1.6");
  svg.appendChild(body);

  const needle = document.createElementNS(ns, "line");
  needle.setAttribute("x1", "28");
  needle.setAttribute("y1", "23");
  needle.setAttribute("x2", "28");
  needle.setAttribute("y2", "13.5");
  needle.setAttribute("stroke", "#ffffff");
  needle.setAttribute("stroke-width", "3.6");
  needle.setAttribute("stroke-linecap", "round");
  svg.appendChild(needle);

  return { svg, valArc, needle };
}

function initRotaryKnobs() {
  qsa(".rotary-knob").forEach((el) => {
    const key = el.dataset.knob; // "A:gain" | "A:high" | "A:mid" | "A:low" | "A:filter"
    const color = el.dataset.color || "#38bdf8";
    const { svg, valArc, needle } = buildKnobSvg(color);
    el.innerHTML = "";
    el.appendChild(svg);

    let currentVal = 0;
    let painted = false;

    const setVisual = (v) => {
      const clamped = Math.max(-1, Math.min(1, Number(v) || 0));
      if (painted && Math.abs(clamped - currentVal) < 0.003) return;
      painted = true;
      currentVal = clamped;
      const deg = currentVal * 135;
      needle.setAttribute("transform", `rotate(${deg.toFixed(1)} 28 28)`);
      valArc.setAttribute("d", describeArc(28, 28, 21.5, 0, deg));
      el.setAttribute("aria-valuenow", currentVal.toFixed(2));
    };

    const applyToEngine = (v) => {
      const [deckId, param] = key.split(":");
      const deck = engine.getDeck(deckId);
      if (param === "filter") deck.setFilter(v);
      else if (param === "gain") deck.setGain(1.0 + v * 0.75);
      else deck.setEQ(param, v);
      setVisual(v);
    };

    let dragging = false;
    let startY = 0;
    let startVal = 0;

    el.addEventListener("pointerdown", (e) => {
      dragging = true;
      startY = e.clientY;
      startVal = currentVal;
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      let next = Math.max(-1, Math.min(1, startVal + (startY - e.clientY) / 68));
      if (Math.abs(next) < 0.04) next = 0;
      applyToEngine(next);
    });
    const endDrag = () => { dragging = false; };
    el.addEventListener("pointerup", endDrag);
    el.addEventListener("pointercancel", endDrag);

    el.addEventListener("dblclick", () => applyToEngine(0));
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      let next = Math.max(-1, Math.min(1, currentVal + (e.deltaY < 0 ? 0.08 : -0.08)));
      if (Math.abs(next) < 0.04) next = 0;
      applyToEngine(next);
    }, { passive: false });

    setVisual(0);
    knobMap.set(key, { el, setVisual });
  });
}

// ==================== VIEW MODE & WS SYNC ====================
function syncAndroidViewport(rawDpW, rawDpH) {
  if (!state.isAndroid) return;
  let dpW = Number(rawDpW) || 0;
  let dpH = Number(rawDpH) || 0;
  if ((!dpW || !dpH) && window.herculesAndroid?.getViewportDp) {
    try {
      const info = JSON.parse(window.herculesAndroid.getViewportDp());
      dpW = Number(info?.w) || 0;
      dpH = Number(info?.h) || 0;
    } catch {}
  }
  if (!dpW || !dpH) {
    dpW = window.innerWidth || 915;
    dpH = window.innerHeight || 412;
  }
  const landscape = dpW >= dpH;
  document.body.classList.toggle("android-landscape", landscape);
  document.body.classList.toggle("android-portrait", !landscape);
  const vp = document.querySelector('meta[name="viewport"]');
  if (vp) {
    if (landscape && state.viewMode === "studio") {
      // 1080px Pro Studio target on Galaxy S21 Ultra 20:9 landscape (~486px CSS height: big touch targets + 4-5 track rows!)
      const targetW = Math.max(1080, Math.round(dpW));
      const scale = Math.min(1, Math.max(0.5, +(dpW / targetW).toFixed(4)));
      vp.setAttribute(
        "content",
        `width=${targetW}, initial-scale=${scale}, minimum-scale=${scale}, maximum-scale=1.5, viewport-fit=cover`
      );
    } else {
      // Portrait or Big-Button ("큰버튼") mode: crisp native 1:1 device-width scale
      vp.setAttribute(
        "content",
        "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover"
      );
    }
  }
  invalidateLibMetrics();
  requestAnimationFrame(() => {
    measureLibRowHeight(true);
    markDirty();
  });
}
window.__syncAndroidViewport = syncAndroidViewport;

function detectInitialViewMode() {
  const params = new URLSearchParams(location.search);
  const isAndroidApp = params.get("android") === "1" || Boolean(window.herculesAndroid?.isAndroid?.());
  if (isAndroidApp) {
    state.isAndroid = true;
    state.isDesktop = true;
    document.body.classList.add("android-app");
    syncAndroidViewport();
  } else if (params.get("desktop") === "1" || window.herculesDesktop?.isDesktop) {
    state.isDesktop = true;
    document.body.classList.add("desktop-app");
  }
  const forced = params.get("mode");
  if (forced === "remote" || forced === "solo" || forced === "studio") return forced;
  if (state.isAndroid) return "studio";
  const isTouchPhone = window.matchMedia("(max-width: 780px) and (pointer: coarse)").matches;
  return isTouchPhone ? "remote" : "studio";
}

function toggleDeckTips(open = $("deckTips").hidden) {
  const panel = $("deckTips");
  panel.hidden = !open;
  $("btnDeckTips").setAttribute("aria-expanded",String(open));
  panel.querySelector(".current-tip")?.classList.remove("current-tip");
  if (open) panel.scrollTop = 0;
  else if (panel.contains(document.activeElement)) $("btnDeckTips").focus({preventScroll:true});
}
function highlightTip(topic) {
  const panel = $("deckTips");
  if (panel.hidden) return;
  panel.querySelector(".current-tip")?.classList.remove("current-tip");
  panel.querySelector('[data-tip="' + topic + '"]')?.classList.add("current-tip");
}
function setViewMode(mode) {
  if (mode !== "studio") toggleDeckTips(false);
  if (mode!=="studio" && state.activeDockTab==="tabYouTubeWeb") showStudioTab("tabLocal");
  state.viewMode = mode;
  invalidateLibMetrics();
  document.body.dataset.view = mode;
  qsa(".mode-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  applyRenderFps(state.studioFps);

  const hint = $("mModeHint");
  const uploadLabel = $("mUploadLabel");
  if (mode === "remote") {
    if (hint) hint.textContent = "PC 원격 제어 모드: 폴더/유튜브 곡을 탭하면 PC 덱에 즉시 로드됩니다.";
    if (uploadLabel) uploadLabel.firstChild.textContent = "PC 업로드 ";
  } else if (mode === "solo") {
    if (hint) {
      hint.textContent = state.isAndroid
        ? "폰 단독 모드: 폴더나 검색에서 곡을 골라 [A 로드] / [B 로드]로 바로 올리세요."
        : "폰 단독 믹싱 모드: 핸드폰 내 음원이나 유튜브 곡을 폰에서 직접 믹싱합니다.";
    }
    if (uploadLabel) uploadLabel.firstChild.textContent = "폰 음원 ";
  }

  if (state.isAndroid) syncAndroidViewport();
  sendWsHello();
  renderMobileFolderBar();
  renderMobileQuickSlots();
  applyLibraryFilter();
  markDirty();
}

function connectWebSocket() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  state.ws = ws;

  ws.addEventListener("open", () => {
    state.wsConnected = true;
    $("wsDot")?.classList.add("ok");
    midi.attachBridge((obj) => {
      if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(obj));
    });
    sendWsHello();
  });

  ws.addEventListener("close", () => {
    state.wsConnected = false;
    $("wsDot")?.classList.remove("ok");
    setTimeout(connectWebSocket, 2200);
  });

  ws.addEventListener("message", (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }

    if (msg.type === "clients") {
      state.remoteCount = (Number(msg.remotes) || 0) + (Number(msg.huds) || 0);
      if ($("phoneStatusText")) $("phoneStatusText").textContent = `폰 (${state.remoteCount})`;
      if ($("phoneClientStatus")) {
        $("phoneClientStatus").textContent = `연결된 기기: PC ${msg.hosts || 0} / 원격 ${msg.remotes || 0} / OLED HUD ${msg.huds || 0} / 관객 ${msg.guests || 0}`;
      }
      return;
    }
    if (msg.type === "guest_requests") {
      updateGuestRequestsUI(Array.isArray(msg.items) ? msg.items : []);
      return;
    }
    if (msg.type === "library_updated") { fetchLibrary(false); return; }
    if (msg.type === "quick_tracks_updated") { loadQuickTracks(); return; }
    if (msg.type === "online_cache_updated") { fetchCachedOnline(); return; }
    if (msg.type === "online_progress") {
      const pill = $("onlineProgressPill");
      const mStatus = $("mOnlineStatus");
      if (pill) {
        pill.hidden = msg.percent >= 100;
        pill.textContent = `[Deck ${msg.deck || "?"}] ${msg.status}`;
      }
      if (mStatus && msg.percent < 100) mStatus.textContent = `[Deck ${msg.deck || "?"}] ${msg.status}`;
      return;
    }
    if (msg.type === "config_updated" && msg.settings) {
      state.settings = msg.settings;
      midi.applySettings(msg.settings);
      eventModes?.loadFromSettings?.(msg.settings);
      syncSettingsDialogs();
      return;
    }
    if (msg.type === "midi_status") { midi.handleBridgeStatus(msg); return; }
    if (msg.type === "midi_in") { midi.handleBridgeMidi(msg.s, msg.d1, msg.d2); return; }
    if (msg.type === "state" && state.viewMode === "remote") {
      state.remoteHostState = msg.state;
      syncMobileUIFromState(msg.state);
      return;
    }
    if (msg.type === "cmd" && state.viewMode === "studio") {
      executeCommandOnLocalEngine(msg.cmd, msg.payload || {});
    }
  });
}

function sendWsHello() {
  if (!state.ws || state.ws.readyState !== 1) return;
  const role = (state.isAndroid || state.viewMode === "studio") ? "host" : "remote";
  state.ws.send(JSON.stringify({ type: "hello", role }));
}

function sendRemoteCmd(cmd, payload = {}) {
  if (state.viewMode === "remote" && !state.isAndroid) {
    if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify({ type: "cmd", cmd, payload }));
    else showToast("PC 서버와 연결이 끊어져 있습니다.");
  } else {
    executeCommandOnLocalEngine(cmd, payload);
  }
}

let lastStatePushTs = 0;
function pushHostState(force = false) {
  if (state.viewMode !== "studio") return;
  if (state.remoteCount === 0) return;
  if (!state.ws || state.ws.readyState !== 1) return;
  const now = performance.now();
  if (!force && now - lastStatePushTs < 140) return;
  lastStatePushTs = now;
  const snap = engine.getSnapshot();
  snap.selectedIndex = state.selectedIndex;
  snap.midiConnected = state.midiConnected;
  state.ws.send(JSON.stringify({ type: "state", state: snap }));
  state.ws.send(JSON.stringify({
    type: "hud_state",
    state: snap,
    padMode: consoleHud?.mirror?.padMode || { A: "CUE", B: "CUE" },
    magicMode: midi.magicMode,
    remixMode: remixBank,
    beat: getBeatSnapshotWithPulse(),
    shift: Boolean(midi.shiftA || midi.shiftB),
    shiftActive: Boolean(midi.shiftA || midi.shiftB || state.shiftGuidePinned),
    shiftKeyHit: state.lastShiftKeyHit && Date.now() - state.lastShiftKeyHit.ts < 1200 ? state.lastShiftKeyHit : null,
    quickSlots: getQuickSlotsHudSummary(),
    leftSamplerQuickSongs: state.leftSamplerQuickSongs,
  }));
}

function getBeatSnapshotWithPulse(nowMs = performance.now()) {
  const st = beatMachine.getState();
  return {
    ...st,
    kickPulse: (st.playing || st.buildupActive) ? beatMachine.getKickPulse(nowMs) : 0,
  };
}

function clearBeatStepHighlight() {
  if (lastBeatStepIdx >= 0 && lastBeatStepIdx < beatStepEls.length) {
    beatStepEls[lastBeatStepIdx].classList.remove("is-now");
  }
  lastBeatStepIdx = -1;
}

function syncBeatMachineUI(st = beatMachine.getState()) {
  const syncBtn = $("btnBeatSync");
  if (syncBtn) {
    syncBtn.classList.toggle("active", st.syncMode === "auto");
    const prefix = st.syncMode === "free" ? "FREE" : st.syncedDeck ? `SYNC ${st.syncedDeck}` : "AUTO";
    setTextDiff(syncBtn, `${prefix} ${Number(st.bpm || 90).toFixed(1)}`);
  }
  const ratioBtn = $("btnBeatRatio");
  if (ratioBtn) {
    const rSet = st.tempoRatioSetting ?? "auto";
    setTextDiff(ratioBtn, rSet === "auto" ? `${st.tempoRatio || 1}x` : `${rSet}x*`);
  }
  const brkBtn = $("btnBeatBreak");
  if (brkBtn) {
    brkBtn.classList.toggle("active", Boolean(st.breakActive));
    brkBtn.setAttribute("aria-pressed", String(Boolean(st.breakActive)));
  }
  const intBtn = $("btnBeatIntensity");
  if (intBtn) {
    const isHook = st.intensity !== "verse";
    intBtn.classList.toggle("active", isHook);
    intBtn.setAttribute("aria-pressed", String(isHook));
    setTextDiff(intBtn, isHook ? "훅" : "벌스");
  }
  const easyBtn = $("btnBeatEasyMix");
  if (easyBtn) {
    easyBtn.classList.toggle("active", Boolean(st.easyMix));
    easyBtn.setAttribute("aria-pressed", String(Boolean(st.easyMix)));
  }
  const fillBtn = $("btnBeatAutoFill");
  if (fillBtn) {
    fillBtn.classList.toggle("active", Boolean(st.autoFill));
    fillBtn.setAttribute("aria-pressed", String(Boolean(st.autoFill)));
  }
  syncBeatLevel(st.volume ?? engine.beatVolume);
  if (!st.playing && !st.buildupActive) clearBeatStepHighlight();

  const showBeat = isBeatMode() && !panelShifted();
  qsa("[data-beat-pad]").forEach((btn, i) => {
    if (i < 7) {
      const pat = BEAT_PATTERNS[i];
      btn.classList.toggle("beat-on", showBeat && Boolean(st.playing && st.patternIndex === i));
      btn.classList.toggle("beat-pending", showBeat && Boolean(st.pendingPatternId && pat && st.pendingPatternId === pat.id));
    } else {
      btn.classList.toggle("buildup-on", showBeat && Boolean(st.buildupActive));
    }
  });

  // Update Standby TV beat pill cleanly only when active or transitioning to stopped
  const beatPayload = getBeatSnapshotWithPulse();
  const sig = beatPayload.playing || beatPayload.buildupActive
    ? `${beatPayload.playing}|${beatPayload.patternId}|${beatPayload.bpm}|${beatPayload.breakActive}|${beatPayload.buildupActive}|${beatPayload.intensity}`
    : "stopped";
  if (sig !== lastStandbyBeatSig) {
    lastStandbyBeatSig = sig;
    eventModes?.standbyVj?.setBeatState?.(beatPayload);
  }
  state.controlsDirty = true;
  markDirty();
}

function getPartyOverlayState() {
  if (typeof eventModes?.getPartyState === "function") return eventModes.getPartyState();
  return {
    roulette: eventModes?.roulette?.getState?.() || null,
    scoreboard: eventModes?.scoreboard?.getState?.() || null,
    timeBomb: eventModes?.timeBomb?.getState?.() || null,
  };
}

function pushPartyStateToServer() {
  const party = getPartyOverlayState();
  try {
    state.vjPopoutWin?.__vjApi?.setPartyOverlay?.(party);
  } catch {}
  if (state.viewMode === "studio" && state.ws && state.ws.readyState === 1) {
    state.ws.send(JSON.stringify({ type: "party_state", state: party }));
  }
}

function runProTransition(style, preferredFromDeckId = null) {
  const fromId = preferredFromDeckId
    || (engine.deckA.isPlaying && !engine.deckB.isPlaying ? "A"
      : engine.deckB.isPlaying && !engine.deckA.isPlaying ? "B"
      : (engine.crossfader <= 0.5 ? "A" : "B"));
  const toId = fromId === "A" ? "B" : "A";
  const toDeck = engine.getDeck(toId);
  if (!toDeck.buffer) {
    showToast(`반대쪽 덱 ${toId}에 다음 곡을 먼저 불러오세요.`);
    return false;
  }
  const labels = { echoDrop: "에코드롭 전환", filterSweep: "필터교체 전환", backspinHorn: "백스핀+에어혼 전환" };
  let ok = false;
  if (typeof engine.triggerProTransition === "function") {
    ok = engine.triggerProTransition(style, fromId, {
      onHorn: () => {
        engine.ensureContext();
        performancePads.triggerBankPad(0, fromId, "basic");
      },
    });
  }
  if (ok) {
    const col = style === "backspinHorn" ? "#fbbf24" : style === "filterSweep" ? "#c084fc" : "#38bdf8";
    lastEdgeDropTs = performance.now();
    consoleHud?.fxBurst?.trigger?.("transition", { color: col, label: labels[style] || "전환!" });
    eventModes?.standbyVj?.triggerCelebration?.("transition", labels[style] || "전환!");
    showHwHud(`${fromId}->${toId} · ${labels[style] || style}`, true);
    showToast(`[프로 전환] ${fromId} -> ${toId} ${labels[style] || style}`);
    markDirty();
  }
  return Boolean(ok);
}

function handleLiveLoopAction(clear = false) {
  if (clear) {
    engine.clearLiveLoop?.(0);
    showHwHud("라이브 루프 비움", true);
    showToast("라이브 루프 슬롯을 비웠습니다.");
    markDirty();
    return;
  }
  const loops = engine.getLiveLoopState?.() || [];
  const slot0 = loops[0];
  if (slot0?.loaded) {
    const playing = engine.toggleLiveLoop?.(0);
    showHwHud(playing ? "라이브 루프 재생 ON" : "라이브 루프 일시정지", true);
    markDirty();
    return;
  }
  const deckId = getPrimaryActiveDeckId();
  const ok = engine.captureLiveLoop?.(deckId, 0, 4);
  if (ok) {
    consoleHud?.fxBurst?.trigger?.("hit", { color: "#38bdf8", label: "4박 루프!" });
    showHwHud(`덱 ${deckId} · 4박 루프 캡처 ON`, true);
    showToast(`덱 ${deckId} 4박 라이브 루프 캡처 완료! (다시 클릭: 정지 / 우클릭: 비우기)`);
  } else {
    showToast(`덱 ${deckId}에 곡을 불러온 뒤 루프캡처를 눌러 주세요.`);
  }
  markDirty();
}

const lastKickCss = { A: 0, B: 0 };

function applyVisualFxMode(mode, save = false) {
  const valid = mode === "off" || mode === "full" ? mode : "lite";
  state.visualFx = valid;
  document.body.classList.toggle("vfx-off", valid === "off");
  document.body.classList.toggle("vfx-lite", valid === "lite");
  document.body.classList.toggle("vfx-full", valid === "full");
  const btn = $("btnVisualFx");
  if (btn) {
    btn.dataset.vfx = valid;
    const labels = { off: "비주얼: 끔", lite: "비주얼: 라이트", full: "비주얼: 풀" };
    btn.textContent = labels[valid];
  }
  consoleHud?.fxBurst?.setMode?.(valid);
  if (valid === "off") {
    for (const id of ["A", "B"]) {
      lastKickCss[id] = 0;
      $(`deckPanel${id}`)?.style.setProperty("--kick", "0");
    }
  }
  if (save) saveSettingsToServer({ visualFx: valid });
}

function triggerCelebrationAction(sourceEl = null) {
  lastEdgeDropTs = performance.now();
  engine.ensureContext();
  performancePads.triggerBankPad(2, getPrimaryActiveDeckId(), "basic");
  consoleHud?.fxBurst?.trigger?.("celebrate", { color: "#fbbf24", label: "축포!" });
  eventModes?.standbyVj?.triggerCelebration?.("celebrate", "축포!");
  if (sourceEl) consoleHud?.fxBurst?.rippleAt?.(sourceEl, "#fbbf24");
  showHwHud("축포 발사!", true);
  markDirty();
}

function cycleSoundboardBank(delta = 1) {
  const banks = ["basic", "ceremony", "variety", "custom"];
  const cur = banks.indexOf(state.soundboardBank);
  const next = banks[((cur < 0 ? 0 : cur) + (delta >= 0 ? 1 : -1) + banks.length) % banks.length];
  setSoundboardBank(next, true);
  const names = { basic: "기본", ceremony: "시상·건배", variety: "예능·개그", custom: "내 효과음" };
  showHwHud(`사운드보드: ${names[next] || next}`, true);
}

function syncScratchGateUI() {
  const lbl = scratchGateNames[state.scratchGateMode] || "OFF";
  if ($("padScratchGate")) {
    $("padScratchGate").textContent = `게이트: ${lbl}`;
    $("padScratchGate").classList.toggle("active", state.scratchGateMode > 0);
  }
}

function cycleScratchGateAction() {
  state.scratchGateMode = (state.scratchGateMode + 1) % 4;
  engine.deckA.setScratchGate(state.scratchGateMode);
  engine.deckB.setScratchGate(state.scratchGateMode);
  const lbl = scratchGateNames[state.scratchGateMode];
  syncScratchGateUI();
  showHwHud(`스크래치 게이트: ${lbl}`, true);
  showToast(`트랜스포머 스크래치 게이트: ${lbl}`);
}

function toggleTalkover(force) {
  const next = force === undefined ? !engine.talkoverActive : Boolean(force);
  engine.setTalkover(next, -14);
  state.talkoverActive = Boolean(engine.talkoverActive);
  showHwHud(state.talkoverActive ? "TALKOVER (-14dB) ON" : "TALKOVER OFF", true);
  consoleHud?.flashControl("MC TALKOVER", state.talkoverActive ? "-14 dB ON" : "OFF", state.talkoverActive ? 0.25 : 1, "#f59e0b");
  markDirty();
}

function triggerSmoothFadeOut(deckIdOrAll = "all") {
  if(ytInlineState.open && (deckIdOrAll==="all"||videoDeck.owns(deckIdOrAll)))videoDeck.fade();
  engine.smoothFadeOut(deckIdOrAll, 2.5);
  showHwHud(deckIdOrAll === "all" ? "2.5초 부드러운 종료 시작" : `덱 ${deckIdOrAll} 부드러운 종료`, true);
  consoleHud?.flashControl("SMOOTH FADEOUT", "2.5s", 0.35, "#a855f7");
  markDirty();
}

function toggleStemMashupAction() {
  const active = engine.toggleStemMashup();
  state.stemMashupActive = Boolean(active);
  if (active) {
    lastEdgeDropTs = performance.now();
    consoleHud?.fxBurst?.trigger?.("transition", { color: "#c084fc", label: "매시업 ON!" });
  }
  showHwHud(active ? "STEM 매시업 ON (A 보컬 + B 반주)" : "STEM 매시업 OFF", true);
  showToast(active ? "원클릭 스템 매시업 ON (Deck A 보컬 + Deck B 반주)" : "스템 매시업 해제 (FULL 복귀)");
  markDirty();
}

// ==================== ENGINE COMMANDS ====================
async function executeCommandOnLocalEngine(cmd, p = {}) {
  const deck = p.deck ? engine.getDeck(p.deck) : null;
  switch (cmd) {
    case "loadTrackId": {
      const track =
        state.tracks.find((t) => t.id === p.trackId) ||
        (state.dirListing.tracks || []).find((t) => t.id === p.trackId) ||
        state.cachedOnline.find((t) => t.id === p.trackId) ||
        (p.track ? p.track : null);
      if (track && deck) await loadServerTrackToDeck(track, p.deck);
      break;
    }
    case "loadOnlineItem":
      if (p.item && p.deck) await loadOnlineTrackToDeck(p.item, p.deck);
      break;
    case "togglePlayback": toggleStudioPlayback(); break;
    case "playPause": manualTransport(deck); break;
    case "stop": manualTransport(deck,true); break;
    case "cuePress":
    case "cue":
      if(videoDeck?.owns(p.deck))return videoDeck.cue();
      deck?.cuePress();
      if (cmd === "cue") setTimeout(() => deck?.cueRelease(), 60);
      break;
    case "cueRelease": deck?.cueRelease(); break;
    case "sync": {
      if (!deck) break;
      runDeckSync(p.deck);
      break;
    }
    case "tapBpm": deck?.tapBpm(); break;
    case "seekRatio": if(videoDeck?.owns(p.deck)) return videoDeck.seek(ytInlineState.duration*Number(p.ratio || 0)); deck?.seekRatio(Number(p.ratio || 0)); break;
    case "volume": deck?.setVolume(Number(p.value)); break;
    case "eq": deck?.setEQ(p.band, Number(p.value)); break;
    case "eqKill": deck?.toggleEQKill(p.band); break;
    case "filter": deck?.setFilter(Number(p.value)); break;
    case "pitch": deck?.setPitch(Number(p.value)); break;
    case "pitchReset": {
      if (!deck) break;
      if (typeof deck.disableSync === "function") deck.disableSync(true);
      else deck.setPitch(0);
      midi.notifySoftwarePitchChanged(p.deck);
      syncStudioControlsFromEngine();
      if (state.viewMode !== "studio" || state.isAndroid) {
        syncMobileUIFromState(engine.getSnapshot());
      }
      break;
    }
    case "crossfader": engine.setCrossfader(Number(p.value)); break;
    case "hotCue": if(videoDeck?.owns(p.deck)) return videoDeck.hotCue(Number(p.index),Boolean(p.clear)); deck?.triggerHotCue(Number(p.index), Boolean(p.clear)); break;
    case "autoLoop": deck?.setAutoLoop(Number(p.beats)); break;
    case "exitLoop": deck?.exitLoop(); break;
    case "toggleFx": deck?.toggleFX(p.fx); break;
    case "fxXY":
      if (deck) { deck.setFilter(Number(p.x)); deck.setFXWet(Number(p.y)); }
      break;
    case "sampler": playFun(Number(p.slot || 0), p.deck || null); break;
    case "instantSfx": {
      engine.ensureContext();
      performancePads.triggerBankPad(Number(p.index || 0), p.deck || getPrimaryActiveDeckId(), p.bank || "basic");
      break;
    }
    case "triggerQuickSlot": await triggerQuickSlot(Number(p.slot || 0), { standby: Boolean(p.standby) }); break;
    case "autoTransition": engine.triggerAutoTransition(p.direction || null); break;
    case "autoNextNow": {
      heldAutoNext = null;
      await advanceToNextTrack(getPrimaryActiveDeckId(), state.autoNext.mode || "mix");
      break;
    }
    case "bassSwap": engine.swapBassEQ(); break;
    case "autoSweepEQ": {
      const targetDecks = p.deck === "AB" ? [engine.deckA, engine.deckB]
        : p.deck === "A" ? [engine.deckA]
        : p.deck === "B" ? [engine.deckB]
        : (engine.deckA.isPlaying && engine.deckB.isPlaying ? [engine.deckA, engine.deckB]
          : [engine.getDeck(getPrimaryActiveDeckId())]);
      const mode = p.mode || "allDown";
      const dur = Number(p.durationSec) || (mode === "restore" ? 1.5 : 4.0);
      targetDecks.forEach((d) => d?.autoSweepEQ?.(mode, dur));
      markDirty();
      break;
    }
    case "eqResetNow": {
      const targetDecks = p.deck === "AB" ? [engine.deckA, engine.deckB]
        : p.deck === "A" ? [engine.deckA]
        : p.deck === "B" ? [engine.deckB]
        : [engine.deckA, engine.deckB];
      targetDecks.forEach((d) => { d?.cancelEqSweep?.(); d?.resetEQ?.(); d?.setFilter?.(0); });
      markDirty();
      break;
    }
    case "browseMove": moveLibrarySelection(Number(p.delta || 0)); break;
    case "toggleTalkover":
    case "talkoverToggle": toggleTalkover(); break;
    case "stopAllFx": stopAllFX(); break;
    case "talkoverSet": toggleTalkover(Boolean(p.active)); break;
    case "smoothFadeOut": triggerSmoothFadeOut(p.deck || "all"); break;
    case "stemMashup": toggleStemMashupAction(); break;
    case "echoFreeze": deck?.triggerEchoFreeze(); break;
    case "halftime": deck?.setHalftime(Boolean(p.active)); break;
    case "tonePlay": deck?.triggerTonePlay(Number(p.step || 0)); break;
    case "scratchGate": deck?.setScratchGate(Number(p.mode || 0)); break;
    case "trueSlip": setTrueSlipMode(Boolean(p.enabled)); break;
    case "beatJump": deck?.beatJump(Number(p.beats || 4)); break;
    case "jumpHighlight": deck?.jumpToHighlight?.(); break;
    case "captureLiveLoop": handleLiveLoopAction(Boolean(p.clear)); break;
    case "proTransition": runProTransition(p.style || "echoDrop", p.deck || null); break;
    case "loadLockToggle": setLoadLock(!state.loadLock, true); break;
    case "battle_toggle": {
      const running = Boolean(eventModes?.danceBattle?.getState?.()?.active);
      if (running) eventModes?.danceBattle?.stop?.();
      else await eventModes?.danceBattle?.start?.(30);
      break;
    }
    case "drumrollStart": performancePads.startDrumrollHold(getPrimaryActiveDeckId()); break;
    case "drumrollRelease":
      lastEdgeDropTs = performance.now();
      performancePads.releaseDrumrollFanfare(getPrimaryActiveDeckId());
      consoleHud?.fxBurst?.trigger?.("celebrate", { color: "#f472b6", label: "팡파레!" });
      eventModes?.standbyVj?.triggerCelebration?.("celebrate", "팡파레!");
      break;
    case "celebrate": triggerCelebrationAction(); break;
    case "pfl": if (deck) toggleDeckPfl(deck); break;
    case "toggleMagic": triggerMagicAction(); break;
    default:
      if (eventModes?.handleRemoteCommand) await eventModes.handleRemoteCommand(cmd, p);
      break;
  }
  markDirty();
  pushHostState(true);
}

// ==================== LIVE SAFETY: LOAD LOCK GUARD ====================
let loadLockFlashTimers = { A: 0, B: 0 };
function guardLoadLock(deckId, { bypassLock = false, isAuto = false } = {}) {
  if (isAuto || bypassLock || !state.loadLock) return true;
  const deck = engine.getDeck(deckId);
  if ((!deck || !deck.isPlaying || deck._cuePreviewing) && !(videoDeck?.owns(deckId) && ytInlineState.playing)) return true;
  const now = Date.now();
  if (now - (state.loadLockConfirm[deckId] || 0) < 1600) {
    state.loadLockConfirm[deckId] = 0;
    return true;
  }
  state.loadLockConfirm[deckId] = now;
  const panel = $("deckPanel" + deckId);
  if (panel) {
    panel.classList.add("load-lock-flash");
    clearTimeout(loadLockFlashTimers[deckId]);
    loadLockFlashTimers[deckId] = setTimeout(() => panel.classList.remove("load-lock-flash"), 750);
  }
  showHwHud(`안전 잠금 차단 -> 덱 ${deckId} 재생 중 (한 번 더 누르면 교체)`, true);
  showToast(`[안전 잠금] 덱 ${deckId} 재생 중입니다. 1.5초 내 한 번 더 누르거나 SHIFT+LOAD로 강제 교체하세요.`);
  return false;
}

function setLoadLock(enabled, save = true) {
  state.loadLock = Boolean(enabled);
  const btn = $("btnLoadLock");
  if (btn) {
    btn.classList.toggle("active", state.loadLock);
    btn.setAttribute("aria-pressed", String(state.loadLock));
    btn.textContent = state.loadLock ? "안전 잠금 ON" : "안전 잠금";
  }
  if ($("chkLoadLock")) $("chkLoadLock").checked = state.loadLock;
  if (save) saveSettingsToServer({ loadLock: state.loadLock });
}

// ==================== TRACK LOADING ====================
// Local files, downloads and cached tracks all compete for the same deck.
// Stop older transfers immediately and ignore stale, non-cancellable decodes.
const pendingDeckLoads = new Map();
function beginDeckLoad(deckId, replaceIf = null, options = {}) {
  const deck = engine.getDeck(deckId);
  // Automatic queue requests have a stricter predicate than a deliberate LOAD.
  if (replaceIf && (!replaceIf() || ytInlineState.open)) return null;
  if (!replaceIf && !guardLoadLock(deckId, options)) return null;
  const outgoing = deck.track, revision = transportRevision;
  const videoFrom = videoDeck?.owns(deckId) ? ytInlineState.videoId : null;
  const live = !replaceIf && deck.isPlaying && !deck._cuePreviewing;
  pendingDeckLoads.get(deckId)?.abort();
  const controller = new AbortController();
  pendingDeckLoads.set(deckId, controller);
  const panel = $("deckPanel" + deckId);
  panel?.setAttribute("aria-busy", "true");
  const current = () => pendingDeckLoads.get(deckId) === controller;
  return {
    signal: controller.signal, current,
    canDrop: () => current() && (replaceIf ? (!ytInlineState.open && replaceIf()) :
      deck.track === outgoing && (!deck.isPlaying || (live && !deck._cuePreviewing))),
    onCommit(track) {
      if (replaceIf) return false;
      // Check at the end of decoding, so a PAUSE during loading always wins.
      const resume = live && (deck.isPlaying || (controller.ended && revision === transportRevision));
      if (engine.autoMixActive) engine.cancelAutoTransition();
      if (state.previewTrackId && state.previewTrackId === track.id) stopPreview();
      pausedDecks = pausedDecks.filter(p => p.deck !== deck);
      if (heldAutoNext?.deck === deck) heldAutoNext = null;
      if(videoFrom && videoDeck.owns(deckId) && videoFrom===ytInlineState.videoId){
        const wasPlaying=ytInlineState.playing;
        videoDeck.close();
        return wasPlaying && revision===transportRevision;
      }
      return Boolean(resume);
    },
    finish() {
      if (!current()) return;
      pendingDeckLoads.delete(deckId);
      panel?.removeAttribute("aria-busy");
    },
  };
}

async function loadServerTrackToDeck(track, deckId, request = beginDeckLoad(deckId)) {
  if (!request?.canDrop()) { request?.finish(); return false; }
  try {
    showToast(`Deck ${deckId} 로딩 중: ${track.title}`);
    const res = await fetch(track.url, { signal: request.signal });
    if (!res.ok) throw new Error("스트림 로드 실패");
    const buf = await res.arrayBuffer();
    if (!request.canDrop()) return false;
    const savedCues = state.cuesDb[track.id] || null;
    const loaded = await engine.getDeck(deckId).loadArrayBuffer(buf, track, savedCues, request.canDrop, request.onCommit, request.signal);
    if (!loaded || !request.current()) return false;
    state.deckAlreadyPlayed[deckId] = false;
    state.deckPlaySec[deckId] = 0;
    invalidateZoomTiles(deckId);
    deckLoadAnimTs[deckId] = performance.now();
    buildOverviewCache(deckId);
    const loadedDeck = engine.getDeck(deckId);
    const keyLabel = loadedDeck.musicalKey ? loadedDeck.musicalKey.label : "";

    // Attach synced video if track is MP4/WebM MV!
    setDeckVideoSource(deckId, track.hasVideo ? track.url : "", false);

    if (track.id && !String(track.id).startsWith("local_")) {
      fetch("/api/track-meta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: track.id, bpm: loadedDeck.baseBpm, key: keyLabel, duration: loadedDeck.duration }),
      }).catch(() => {});
      track.bpm = Math.round(loadedDeck.baseBpm * 10) / 10;
      track.key = keyLabel;
      track.duration = Math.round(loadedDeck.duration);
      track.durationText = fmtTime(track.duration);
      if (state.viewMode === "studio") {
        // Keep scroll, selection and any in-progress drag stable.
        for (const row of qsa("#libraryTbody tr[data-idx]")) {
          if (state.studioRows[Number(row.dataset.idx)]?.id !== track.id) continue;
          row.cells[3].textContent = track.bpm.toFixed(1);
          row.cells[4].textContent = track.key || "-";
          row.cells[5].textContent = track.durationText;
        }
      } else renderMobileLibrary();
    }
    showToast(`Deck ${deckId} ${loadedDeck.isPlaying ? "교체 재생" : "준비 완료"} (${loadedDeck.baseBpm.toFixed(1)} BPM${keyLabel ? " · " + keyLabel : ""}${track.hasVideo ? " · MV" : ""})`);
    syncStudioControlsFromEngine();
    markDirty();
    pushHostState(true);
    return true;
  } catch (err) {
    if (request.current()) showToast(`Deck ${deckId} 로드 오류: ${err.message}`);
    return false;
  } finally {
    request.finish();
  }
}

let onlineProgressOwner = null;
async function loadOnlineTrackToDeck(item, deckId, request = null) {
  if(state.isAndroid) {
    request?.finish();
    return videoDeck.open(item,deckId,false);
  }
  request ??= beginDeckLoad(deckId);
  if (!request) return false;
  onlineProgressOwner = request;
  const pill = $("onlineProgressPill");
  const mStatus = $("mOnlineStatus");
  const withVideo = state.youtubeWithVideo && item.source !== "soundcloud";
  try {
    if (pill) { pill.hidden = false; pill.textContent = `[Deck ${deckId}] 유튜브 ${withVideo ? "영상+음원" : "오디오"} 수신 중...`; }
    if (mStatus) mStatus.textContent = `[Deck ${deckId}] 유튜브 준비 중: ${item.title}`;
    showToast(`Deck ${deckId} 유튜브 로드: ${item.title || item.webpageUrl}`);

    const res = await fetch("/api/online/load", {
      signal: request.signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: item.webpageUrl || item.url,
        title: item.title || "",
        artist: item.artist || "",
        thumbnail: item.thumbnail || "",
        source: item.source || "youtube",
        deck: deckId,
        withVideo,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.track) throw new Error(data.error || "유튜브 스트림 추출 실패");
    if (!request.canDrop()) return false;
    const loaded = await loadServerTrackToDeck(data.track, deckId, request);
    if (loaded) fetchCachedOnline();
    return loaded;
  } catch (err) {
    if (!request.current()) return false;
    showToast(`온라인 로드 실패: ${err.message}`);
    if (mStatus) mStatus.textContent = `오류: ${err.message}`;
    return false;
  } finally {
    request.finish();
    if (onlineProgressOwner === request) {
      if (pill) pill.hidden = true;
      onlineProgressOwner = null;
    }
  }
}

async function loadLocalFileToDeck(file, deckId) {
  const request = beginDeckLoad(deckId);
  if (!request) return false;
  try {
    showToast(`Deck ${deckId} 디코딩 중: ${file.name}`);
    const isVid = /^video\//i.test(file.type) || /\.(mp4|mov|webm|m4v)$/i.test(file.name);
    const buf = await file.arrayBuffer();
    if (!request.canDrop()) return false;
    const base = file.name.replace(/\.[^.]+$/, "");
    const meta = {
      id: `local_${file.name}_${file.size}`,
      name: file.name,
      title: base,
      artist: isVid ? "로컬 영상 MV" : "로컬 파일",
      folder: "로컬",
      source: "local",
      hasVideo: isVid,
      thumbnail: "",
      ext: (file.name.split(".").pop() || "AUDIO").toUpperCase(),
    };
    const savedCues = state.cuesDb[meta.id] || null;
    const loaded = await engine.getDeck(deckId).loadArrayBuffer(buf, meta, savedCues, request.canDrop, request.onCommit, request.signal);
    if (!loaded || !request.current()) return false;
    state.deckAlreadyPlayed[deckId] = false;
    state.deckPlaySec[deckId] = 0;
    invalidateZoomTiles(deckId);
    deckLoadAnimTs[deckId] = performance.now();
    buildOverviewCache(deckId);
    if (isVid) {
      const objUrl = URL.createObjectURL(file);
      setDeckVideoSource(deckId, objUrl, true);
    } else {
      setDeckVideoSource(deckId, "", false);
    }
    const d = engine.getDeck(deckId);
    showToast(`Deck ${deckId} ${d.isPlaying ? "교체 재생" : "완료"} (${d.baseBpm.toFixed(1)} BPM${d.musicalKey ? " · " + d.musicalKey.label : ""})`);
    syncStudioControlsFromEngine();
    markDirty();
    pushHostState(true);
    return true;
  } catch (err) {
    if (request.current()) showToast(`디코딩 실패: ${err.message}`);
    return false;
  } finally {
    request.finish();
  }
}

async function uploadFilesToServer(files) {
  let uploaded = 0;
  for (const file of files) {
    try {
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(file.name) },
        body: file,
      });
      if (res.ok) uploaded += 1;
    } catch {}
  }
  if (uploaded > 0) {
    showToast(`${uploaded}개 음원이 추가되었습니다.`);
    await fetchLibrary(false);
  }
}

// ==================== ONLINE SEARCH & PLAYLIST BULK IMPORT ====================
function isYoutubePlaylistUrl(raw) {
  const s = (raw || "").trim();
  return /^https?:\/\//i.test(s) && /(?:youtube\.com|youtu\.be)/i.test(s) && (/[?&]list=[a-zA-Z0-9_-]+/i.test(s) || /\/playlist/i.test(s));
}

async function importYoutubePlaylist(rawUrl) {
  const url = (rawUrl || "").trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    showToast("유튜브 재생목록 링크(list=...)를 먼저 입력창에 붙여넣어 주세요.");
    return;
  }
  const listEl = $("onlineResultsList");
  if (listEl) listEl.innerHTML = `<div class="empty-msg">유튜브 재생목록을 불러오는 중입니다 (최대 40곡)...</div>`;
  try {
    const playlistQuery=state.isAndroid ? "list="+encodeURIComponent(new URL(url).searchParams.get("list") || "") : "url="+encodeURIComponent(url);
    const res = await fetch("/api/online/playlist?"+playlistQuery);
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "재생목록 불러오기 실패");
    state.onlineResults = Array.isArray(data.items) ? data.items : [];
    state.onlineSelectedIndex = 0;
    state.ytLive.preloadedUrl = "";
    state.ytLive.preloadedStream = null;
    renderOnlineResults();
    renderMobileOnlineResults();
    showToast(`재생목록 불러오기 완료: ${data.title || "YouTube"} (${state.onlineResults.length}곡)`);
  } catch (err) {
    const msg = `재생목록 오류: ${err.message}`;
    if (listEl) listEl.innerHTML = `<div class="empty-msg">${msg}</div>`;
    showToast(msg);
  }
}

const ytInlineState = {
  open: false,
  target: "mobile", // "mobile" | "studio"
  videoId: "",
  title: "",
  playing: false,
  currentTime: 0,
  duration: 0,
};

function extractYoutubeVideoId(item) {
  if (!item) return "";
  if (typeof item === "string") {
    const s = item.trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
    const m = s.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : "";
  }
  if (item.videoId && /^[A-Za-z0-9_-]{11}$/.test(String(item.videoId))) return String(item.videoId);
  if (item.id && /^yt_[A-Za-z0-9_-]{11}$/.test(String(item.id))) return String(item.id).slice(3);
  const urlStr = String(item.url || item.webpageUrl || "");
  const m = urlStr.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : "";
}

function pausePlayingDecksForExternalYouTube() {
  engine.cancelAutoTransition();
  let pausedAny = false;
  for (const d of [engine.deckA, engine.deckB]) {
    if (d.isPlaying) {
      d.pause();
      pausedAny = true;
    }
  }
  if (state.previewTrackId) stopPreview();
  if (pausedAny) {
    syncQuickSlotPlayingState();
    syncStudioControlsFromEngine();
    if (state.viewMode !== "studio" || state.isAndroid) {
      syncMobileUIFromState(engine.getSnapshot());
    }
    markDirty();
  }
}

function closeAndroidYoutubeInline(){videoDeck?.close();}
function openAndroidYoutubeInline(item){return videoDeck?.open(item,null,true);}
function connectVideoButtons(row,item) {
  const anchor = row.querySelector(".m-yt-play-btn");
  for (const id of ["A","B"]) {
    const b = document.createElement("button");
    b.className="lv-load lv-"+id;
    b.type="button"; b.textContent=id+" 로드";
    b.onclick=ev=>{ev.stopPropagation();videoDeck?.open(item,id,false);};
    anchor.before(b);
  }
}

function openMyYouTube(query, videoId=""){
  // Do not transfer playback or launch a watch page over a playing deck.
  if (ytInlineState.open && (ytInlineState.playing || ytInlineState.intent==="play")) {
    showToast("유튜브 덱 재생 중에는 앱 내 검색을 이용해 주세요. 미니 창은 영상이 멈춘 뒤 열 수 있습니다.");
    return;
  }
  const text=String(query??"").trim();
  const live=!!(engine.deckA.isPlaying || engine.deckB.isPlaying || state.previewTrackId ||
    beatMachine?.isPlaying || performancePads?.groups?.size || performancePads?.groups?.length || engine.isRecording);
  try {
    if (window.herculesAndroid?.openYouTubeMini(text,live?"":videoId,live)) return;
  } catch {}
  showToast("내 유튜브를 열 수 없습니다. Chrome을 확인해 주세요.");
}

function openAndroidYoutubeApp(videoId = "", query = "") {
  pausePlayingDecksForExternalYouTube();
  if (ytInlineState.open) closeAndroidYoutubeInline();
  const vid = extractYoutubeVideoId(videoId);
  const q = String(query || "").trim();
  if (typeof window.herculesAndroid?.openYouTubeApp === "function") {
    try {
      const ok = window.herculesAndroid.openYouTubeApp(vid, q);
      if (ok === false) showToast("유튜브 앱을 열 수 없습니다. 설치 여부를 확인해 주세요.");
      else showToast(vid ? "유튜브 프리미엄 앱으로 전환합니다." : q ? `유튜브 앱 검색: ${q}` : "유튜브 앱을 엽니다.");
      return;
    } catch {}
  }
  const url = vid
    ? `https://www.youtube.com/watch?v=${vid}`
    : q
      ? `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`
      : "https://m.youtube.com";
  window.open(url, "_blank", "noopener");
}

function openAndroidYoutubeMusicApp(query = "") {
  pausePlayingDecksForExternalYouTube();
  if (ytInlineState.open) closeAndroidYoutubeInline();
  const q = String(query || "").trim();
  if (typeof window.herculesAndroid?.openYouTubeMusicApp === "function") {
    try {
      const ok = window.herculesAndroid.openYouTubeMusicApp(q);
      if (ok === false) showToast("유튜브 뮤직 앱을 열 수 없습니다. 설치 여부를 확인해 주세요.");
      else showToast(q ? `유튜브 뮤직 검색: ${q}` : "유튜브 뮤직 앱을 엽니다.");
      return;
    } catch {}
  }
  const url = q ? `https://music.youtube.com/search?q=${encodeURIComponent(q)}` : "https://music.youtube.com";
  window.open(url, "_blank", "noopener");
}

async function runOnlineSearch(query, source = "youtube", isMobile = false) {
  const q = (query || "").trim();
  if (!q) return;
  const listEl = isMobile ? $("mOnlineList") : $("onlineResultsList");
  const statusEl = $("mOnlineStatus");
  if (listEl) listEl.innerHTML = `<div class="empty-msg">검색 중입니다...</div>`;
  if (isMobile && statusEl) statusEl.textContent = `"${q}" 검색 중...`;
  try {
    const res = await fetch(`/api/online/search?q=${encodeURIComponent(q)}&source=${encodeURIComponent(source)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "검색 실패");
    state.onlineResults = data.items || [];
    renderOnlineResults();
    renderMobileOnlineResults();
    if (data.offline || (data.error && !state.onlineResults.length)) {
      const errMsg = data.error || "인터넷 연결을 확인해 주세요.";
      if (listEl) listEl.innerHTML = `<div class="empty-msg">${errMsg}</div>`;
      if (isMobile && statusEl) statusEl.textContent = errMsg;
    } else if (isMobile && statusEl) {
      statusEl.textContent = `${state.onlineResults.length}건 검색됨`;
    }
  } catch (err) {
    const msg = `검색 오류: ${err.message}`;
    if (listEl) listEl.innerHTML = `<div class="empty-msg">${msg}</div>`;
    if (isMobile && statusEl) statusEl.textContent = msg;
  }
}

function renderOnlineResults() {
  const list = $("onlineResultsList");
  if (!list) return;
  if (!state.onlineResults.length) { list.innerHTML = `<div class="empty-msg">검색 결과가 없습니다.</div>`; return; }
  if (state.onlineSelectedIndex >= state.onlineResults.length) state.onlineSelectedIndex = 0;
  const frag = document.createDocumentFragment();
  state.onlineResults.forEach((item, idx) => {
    const row = document.createElement("div");
    row.className = "online-item" + (idx === state.onlineSelectedIndex ? " selected" : "");
    if (state.isAndroid) {
      row.innerHTML = `
        <img class="online-thumb" src="" alt="" loading="lazy">
        <div class="online-meta"><div class="online-title"></div><div class="online-sub"></div></div>
        <div class="row-load-btns">
          <button type="button" class="hdr-mini-btn m-yt-play-btn btn-yt-inline-row">앱내 재생</button>
          <button type="button" class="hdr-mini-btn m-yt-ext-btn btn-yt-ext-row">미니 창</button>
        </div>
      `;
    } else {
      row.innerHTML = `
        <img class="online-thumb" src="" alt="" loading="lazy">
        <div class="online-meta"><div class="online-title"></div><div class="online-sub"></div></div>
        <div class="row-load-btns">
          <button type="button" class="hdr-mini-btn yt-play-now-btn btn-yt-live-row" title="다운로드 대기 없이 1.5초 만에 즉시 재생">▶ 바로재생</button>
          <button type="button" class="load-a-btn">A</button>
          <button type="button" class="load-b-btn">B</button>
        </div>
      `;
    }
    const img = qs(".online-thumb", row);
    if (item.thumbnail) img.src = item.thumbnail; else img.hidden = true;
    qs(".online-title", row).textContent = item.title;
    qs(".online-sub", row).textContent = `${item.artist || "YouTube"}${item.durationText ? " | " + item.durationText : ""}${item.source === "youtube" ? " | YouTube" : ""}${item.cached ? " | [보관됨]" : ""}`;
    row.addEventListener("click", () => {
      state.onlineSelectedIndex = idx;
      qsa("#onlineResultsList .online-item").forEach((r, i) => r.classList.toggle("selected", i === idx));
    });
    if (state.isAndroid) {
      connectVideoButtons(row,item);
      qs(".btn-yt-inline-row", row).addEventListener("click", (e) => { e.stopPropagation(); openAndroidYoutubeInline(item, "studio"); });
      qs(".btn-yt-ext-row", row).addEventListener("click", (e) => {
        e.stopPropagation();
        openMyYouTube(item.title, extractYoutubeVideoId(item));
      });
    } else {
      row.addEventListener("dblclick", () => playYoutubeLive(item));
      qs(".btn-yt-live-row", row).addEventListener("click", (e) => { e.stopPropagation(); playYoutubeLive(item); });
      qs(".load-a-btn", row).addEventListener("click", (e) => { e.stopPropagation(); loadOnlineTrackToDeck(item, "A"); });
      qs(".load-b-btn", row).addEventListener("click", (e) => { e.stopPropagation(); loadOnlineTrackToDeck(item, "B"); });
    }
    frag.appendChild(row);
  });
  list.innerHTML = "";
  list.appendChild(frag);
}

function renderMobileOnlineResults() {
  const list = $("mOnlineList");
  if (!list) return;
  const items = state.onlineResults.length ? state.onlineResults : state.cachedOnline;
  if (!items.length) {
    list.innerHTML = `<div class="empty-msg">${state.isAndroid ? "위 검색창이나 [TJ 노래방] 칩을 눌러 유튜브를 검색하세요." : "위 검색창에 유튜브 노래 제목이나 링크를 입력하세요."}</div>`;
    return;
  }
  const frag = document.createDocumentFragment();
  items.forEach((item) => {
    const row = document.createElement("div");
    row.className = "m-track-item" + (state.isAndroid ? " m-yt-row" : "");
    if (state.isAndroid) {
      row.innerHTML = `
        <img class="m-yt-thumb" src="" alt="" loading="lazy">
        <div class="m-track-info"><div class="m-track-title"></div><div class="m-track-sub"></div></div>
        <div class="m-track-actions m-yt-actions">
          <button type="button" class="m-btn m-yt-play-btn">앱내 재생</button>
          <button type="button" class="m-btn m-yt-ext-btn">미니 창</button>
        </div>
      `;
      connectVideoButtons(row,item);
      const thumb = qs(".m-yt-thumb", row);
      if (item.thumbnail) thumb.src = item.thumbnail; else thumb.hidden = true;
      qs(".m-track-title", row).textContent = item.title || "";
      qs(".m-track-sub", row).textContent = `${item.artist || "YouTube"}${item.durationText ? " · " + item.durationText : ""}`;
      qs(".m-yt-play-btn", row).addEventListener("click", (e) => {
        e.stopPropagation();
        openAndroidYoutubeInline(item, "mobile");
      });
      qs(".m-yt-ext-btn", row).addEventListener("click", (e) => {
        e.stopPropagation();
        openMyYouTube(item.title, extractYoutubeVideoId(item));
      });
    } else {
      row.innerHTML = `
        <div class="m-track-info"><div class="m-track-title"></div><div class="m-track-sub"></div></div>
        <div class="m-track-actions">
          <button type="button" class="m-load-btn load-a-btn">A</button>
          <button type="button" class="m-load-btn load-b-btn">B</button>
        </div>
      `;
      qs(".m-track-title", row).textContent = item.title;
      qs(".m-track-sub", row).textContent = `${item.artist || "YouTube"} ${item.durationText ? "| " + item.durationText : ""}`;
      qs(".load-a-btn", row).addEventListener("click", () => {
        if (state.viewMode === "remote") sendRemoteCmd("loadOnlineItem", { item, deck: "A" });
        else loadOnlineTrackToDeck(item, "A");
      });
      qs(".load-b-btn", row).addEventListener("click", () => {
        if (state.viewMode === "remote") sendRemoteCmd("loadOnlineItem", { item, deck: "B" });
        else loadOnlineTrackToDeck(item, "B");
      });
    }
    frag.appendChild(row);
  });
  list.innerHTML = "";
  list.appendChild(frag);
}

async function fetchCachedOnline() {
  try {
    const res = await fetch("/api/online/cached");
    const data = await res.json();
    state.cachedOnline = data.items || [];
    if ($("cachedCount")) $("cachedCount").textContent = `(${state.cachedOnline.length})`;
    renderCachedOnlineList();
    if (!state.onlineResults.length) renderMobileOnlineResults();
  } catch {}
}

function renderCachedOnlineList() {
  const list = $("cachedOnlineList");
  if (!list) return;
  if (!state.cachedOnline.length) { list.innerHTML = `<div class="empty-msg">아직 보관된 유튜브 트랙이 없습니다.</div>`; return; }
  if (state.cachedSelectedIndex >= state.cachedOnline.length) state.cachedSelectedIndex = 0;
  const frag = document.createDocumentFragment();
  state.cachedOnline.forEach((item, idx) => {
    const row = document.createElement("div");
    row.className = "online-item" + (idx === state.cachedSelectedIndex ? " selected" : "");
    row.innerHTML = `
      <img class="online-thumb" src="" alt="" loading="lazy">
      <div class="online-meta"><div class="online-title"></div><div class="online-sub"></div></div>
      <div class="row-load-btns">
        <button type="button" class="load-a-btn">A</button>
        <button type="button" class="load-b-btn">B</button>
        <button type="button" class="tiny-btn btn-del-cache">삭제</button>
      </div>
    `;
    const img = qs(".online-thumb", row);
    if (item.thumbnail) img.src = item.thumbnail; else img.hidden = true;
    qs(".online-title", row).textContent = item.title;
    qs(".online-sub", row).textContent = `${item.artist || "YouTube"} | ${item.hasVideo ? "MV 영상+음원 (" + (item.ext || "MP4") + ")" : item.ext || "AUDIO"} | 즉시 로드`;
    row.addEventListener("click", () => {
      state.cachedSelectedIndex = idx;
      qsa("#cachedOnlineList .online-item").forEach((r, i) => r.classList.toggle("selected", i === idx));
    });
    enableTrackDrag(row, item);
    row.addEventListener("dblclick", () => loadServerTrackToDeck(item, state.browseTargetDeck));
    qs(".load-a-btn", row).addEventListener("click", (e) => { e.stopPropagation(); loadServerTrackToDeck(item, "A"); });
    qs(".load-b-btn", row).addEventListener("click", (e) => { e.stopPropagation(); loadServerTrackToDeck(item, "B"); });
    qs(".btn-del-cache", row).addEventListener("click", async (e) => {
      e.stopPropagation();
      await fetch(`/api/online/cached/${item.id}`, { method: "DELETE" });
      fetchCachedOnline();
    });
    frag.appendChild(row);
  });
  list.innerHTML = "";
  list.appendChild(frag);
}

// ==================== INSTANT HIGHLIGHT PREVIEW PLAYER ====================
const previewAudio = new Audio();
let previewNode = null;
let previewDirectGain = null;
previewAudio.volume = 0.85;
let previewObjectUrl = null;
let previewAutoSeekDone = false;

previewAudio.addEventListener("loadedmetadata", () => {
  if (!previewAutoSeekDone && Number.isFinite(previewAudio.duration) && previewAudio.duration > 20) {
    previewAutoSeekDone = true;
    previewAudio.currentTime = Math.min(previewAudio.duration * 0.28, previewAudio.duration - 10);
  }
});

previewAudio.addEventListener("timeupdate", () => {
  if (!state.previewTrackId) return;
  const seek = $("previewSeek");
  const tm = $("previewTime");
  if (Number.isFinite(previewAudio.duration) && previewAudio.duration > 0) {
    if (seek && document.activeElement !== seek) seek.value = String((previewAudio.currentTime / previewAudio.duration) * 100);
    if (tm) tm.textContent = `${fmtTime(previewAudio.currentTime)} / ${fmtTime(previewAudio.duration)}`;
  }
});

previewAudio.addEventListener("ended", () => stopPreview());

function stopPreview() {
  previewAudio.pause();
  if (previewAudio.hasAttribute("src")) {
    previewAudio.removeAttribute("src");
    previewAudio.load();
  }
  if ($("previewTitle")) $("previewTitle").textContent = "곡 옆 [▶] / V로 미리듣기";
  if (previewObjectUrl) { URL.revokeObjectURL(previewObjectUrl); previewObjectUrl = null; }
  state.previewTrackId = null;
  if ($("btnPreviewToggle")) { $("btnPreviewToggle").classList.remove("playing"); $("btnPreviewToggle").textContent = "미리듣기"; }
  if ($("previewSeek")) $("previewSeek").value = "0";
  if ($("previewTime")) $("previewTime").textContent = "00:00";
  updatePreviewButtonsUI();
}

function togglePreviewTrack(track) {
  if (!track) return;
  if (state.previewTrackId === track.id && !previewAudio.paused) { stopPreview(); return; }
  stopPreview();
  if (monitorPending) {
    showToast("헤드폰 출력을 확인한 뒤 미리듣기를 눌러 주세요.");
    return;
  }
  if (engine.monitorMode !== "off" || Boolean(engine.ctx?.sinkId) || previewNode) {
    try {
      const ctx = engine.ensureContext();
      previewNode ||= ctx.createMediaElementSource(previewAudio);
      previewNode.disconnect();
      if (engine.monitorMode !== "off") {
        previewNode.connect(engine.previewMonitorBus || engine.pflBus);
      } else {
        if (!previewDirectGain) {
          previewDirectGain = ctx.createGain();
          previewDirectGain.gain.value = 1;
          previewDirectGain.connect(ctx.destination);
        }
        previewNode.connect(previewDirectGain);
      }
    } catch {
      showToast("미리듣기 출력을 연결할 수 없습니다.");
      return;
    }
  }
  previewAutoSeekDone = false;
  state.previewTrackId = track.id;
  if (track.file) { previewObjectUrl = URL.createObjectURL(track.file); previewAudio.src = previewObjectUrl; }
  else if (track.url) previewAudio.src = track.url;
  else return;

  previewAudio.play().catch((err) => {
    if (err.name !== "AbortError" && state.previewTrackId === track.id) {
      stopPreview();
      showToast(`미리듣기 오류: ${err.message}`);
    }
  });
  if ($("previewTitle")) $("previewTitle").textContent = `${track.title}${track.artist ? " - " + track.artist : ""}`;
  if ($("btnPreviewToggle")) { $("btnPreviewToggle").classList.add("playing"); $("btnPreviewToggle").textContent = "정지"; }
  updatePreviewButtonsUI();
}

function updatePreviewButtonsUI() {
  qsa(".row-preview-btn[data-preview-id]").forEach((btn) => {
    const isPlaying = btn.dataset.previewId === state.previewTrackId && !previewAudio.paused;
    btn.classList.toggle("playing", isPlaying);
    btn.textContent = isPlaying ? "■" : "▶";
  });
}

// ==================== PC FOLDER EXPLORER & LIBRARY ====================
async function fetchFolderRoots() {
  try {
    const res = await fetch("/api/fs/roots");
    if (!res.ok) return;
    state.folderRoots = await res.json();
    renderFolderSidebar();
    renderMobileFolderBar();
    if (state.folderMode === "all" || state.folderMode === "drives") {
      applyLibraryFilter();
    }
  } catch {}
}

let lastFolderCursor = null;
function syncBrowseFocusUI() {
  const inFolders = state.browseFocus === "folders";
  document.body.dataset.browseFocus = state.browseFocus;
  if ($("folderFocusTag")) $("folderFocusTag").hidden = !inFolders;
  if ($("btnBrowseFocus")) {
    $("btnBrowseFocus").textContent = inFolders ? "노브 ◀ 폴더" : "노브 ▶ 목록";
    $("btnBrowseFocus").classList.toggle("in-folders", inFolders);
  }
  if ($("btnToggleFocusMode")) {
    $("btnToggleFocusMode").textContent = inFolders ? "곡목록" : "탐색기";
  }
  const cursor = inFolders ? state.folderNavItems[state.folderCursorIndex]?.el : null;
  if (lastFolderCursor !== cursor) {
    lastFolderCursor?.classList.remove("knob-cursor");
    cursor?.classList.add("knob-cursor");
    lastFolderCursor = cursor;
  }
  cursor?.scrollIntoView({ block: "nearest", behavior: "instant" });
}

// The remote site runs in an isolated native view. No guest web code, account
// details, page content or URLs pass through the local DJ server.
const youtubeHost = window.herculesDesktop;
let webPanelState = {open:false}, webFrame=0, webRevision=0, autoExpanded=false;
function isYoutubeWebOpen() {
  return state.activeDockTab==="tabYouTubeWeb" && webPanelState.open;
}
function youtubeTransport() { requestWeb("toggle"); }
function webBounds() {
  const {x,y,width,height}=$("youtubeViewport").getBoundingClientRect();
  return state.activeDockTab==="tabYouTubeWeb" && width>0 && height>0 ? {x,y,width,height} : null;
}
function renderWebState(info) {
  if (!info || state.activeDockTab!=="tabYouTubeWeb") return;
  webPanelState=info;
  $("webBack").disabled=!info.canBack;
  $("webForward").disabled=!info.canForward;
  $("webToggle").disabled=!info.open || info.account;
  $("webToggle").textContent=info.playing?"Ⅱ 멈춤":"▶ 재생";
  $("webReload").disabled=!info.open;
  $("webInfo").textContent=info.error || (info.account ? "Google 로그인 · 차단되면 내 브라우저 이용" :
    info.loading ? "유튜브 연결 중…" : info.playing ? "웹에서 재생 중 · 덱과 별도" : "웹 재생 · 로그인과 덱은 별도");
  $("webInfo").title=$("webInfo").textContent;
  $("webInfo").classList.toggle("web-error",!!info.error);
  $("webEmpty").hidden=!!info.open;
  $("webMessage").textContent=info.error || "유튜브를 다시 열 수 있습니다.";
}
async function requestWeb(command, payload) {
  if (!youtubeHost?.youtube) return;
  const token=webRevision;
  try {
    const info=await youtubeHost.youtube(command,payload);
    if(token===webRevision && command!=="bounds" && command!=="close") renderWebState(info);
  } catch {
    if(token===webRevision && command!=="close") renderWebState({open:false,error:"유튜브 화면을 열 수 없습니다. 프로그램을 다시 실행해 주세요."});
  }
}
function syncWebBounds() {
  if (state.activeDockTab!=="tabYouTubeWeb" || webFrame) return;
  webFrame=requestAnimationFrame(()=>{
    webFrame=0;
    if (state.activeDockTab==="tabYouTubeWeb") requestWeb("bounds",webBounds());
  });
}
function showStudioTab(id) {
  const web=id==="tabYouTubeWeb";
  if (web && !youtubeHost?.youtube) id="tabOnline";
  const previous=state.activeDockTab;
  state.activeDockTab=id;
  if (previous==="tabYouTubeWeb" && id!==previous) {
    webRevision++;
    requestWeb("close");
    webPanelState={open:false};
    if (autoExpanded && state.browserExpanded) $("btnTopExpandBrowser").click();
    autoExpanded=false;
  }
  qsa("[data-dock-tab]").forEach(b=>b.classList.toggle("active",b.dataset.dockTab===id));
  qsa(".browser-panel").forEach(p=>p.classList.toggle("active",p.id===id));
  if (id!=="tabLocal") setBrowseFocus("tracks",false);
  if (id!=="tabYouTubeWeb") return;
  if (previous!==id) {
    autoExpanded=!state.browserExpanded;
    if (autoExpanded) $("btnTopExpandBrowser").click();
    if(state.previewTrackId) stopPreview();
    if(state.ytLive.loading || !ytLiveAudio.paused) pauseStandby();
  }
  if (previous!==id || !webPanelState.open) {
    webRevision++;
    renderWebState({open:false,loading:true});
    requestWeb("open",webBounds());
  }
  syncWebBounds();
}
function wireYoutubeWeb() {
  if (!youtubeHost?.youtube) return;
  $("btnYouTubeWeb").hidden=false;
  const legacy=qs('[data-dock-tab="tabOnline"]');
  legacy.textContent="덱 검색";
  legacy.title="기존 유튜브 · SoundCloud 검색과 덱 로드";
  youtubeHost.onYoutubeState?.(renderWebState);
  const host=$("youtubeViewport");
  new ResizeObserver(syncWebBounds).observe(host);
  window.addEventListener("resize",syncWebBounds);
  window.addEventListener("scroll",syncWebBounds,true);
  $("webClose").addEventListener("click",()=>showStudioTab("tabLocal"));
  $("webOpen").addEventListener("click",()=>requestWeb("open",webBounds()));
  qsa("[data-youtube-command]").forEach(b=>b.addEventListener("click",()=>{
    const command=b.dataset.youtubeCommand;
    if (command==="home" && !webPanelState.open) return requestWeb("open",webBounds());
    if (command==="external" && webPanelState.playing) {
      requestWeb("external").then(()=>requestWeb("pause"));
      return;
    }
    requestWeb(command);
  }));
}

function setBrowseFocus(focus, announce = false) {
  const next = focus === "folders" ? "folders" : "tracks";
  if (state.browseFocus !== next) midi.browseFilter.resetMotion();
  state.browseFocus = next;
  if (next === "folders") {
    // Switch dock tab to PC Folders so user sees folders + tracks simultaneously
    if (state.activeDockTab !== "tabLocal") {
      showStudioTab("tabLocal");
    }
    // The same path can appear under both Recent and Pinned.
    const activeIdx = activeSidebarIndex();
    if (activeIdx >= 0) state.folderCursorIndex = activeIdx;
    else state.folderCursorIndex = Math.max(0, Math.min(state.folderNavItems.length - 1, state.folderCursorIndex));
  }
  syncBrowseFocusUI();
  if (next === "tracks" && state.activeDockTab === "tabLocal") selectStudioRow(state.selectedIndex, true);
  if (announce) {
    showHwHud(next === "folders" ? "노브 제어 -> 탐색기 (FOLDERS)" : "노브 제어 -> 노래 목록 (TRACKS)");
    showToast(next === "folders" ? "왼쪽 폴더 · 누르면 오른쪽 목록으로 이동" : "오른쪽 목록 · 길게 누르면 상위 폴더로 이동");
  }
}

function activeSidebarIndex() {
  const nav = state.folderNavItems;
  const held = state.folderCursorIndex;
  if (nav[held]?.el.classList.contains("active")) return held;
  return nav.findIndex(item => item.el.classList.contains("active"));
}

function recordRecentFolder(dirPath) {
  if (!dirPath) return;
  const norm = dirPath.trim();
  if (state.recentFolders[0]?.toLowerCase() === norm.toLowerCase()) return;
  const next = [norm, ...state.recentFolders.filter((p) => p.toLowerCase() !== norm.toLowerCase())].slice(0, 5);
  state.recentFolders = next;
  saveSettingsToServer({ recentFolders: next });
}

function normTrackKey(p) {
  return String(p || "").trim().toLowerCase().replace(/\//g, "\\");
}

function isTrackFavorited(t) {
  if (!t || t.isFolder) return false;
  if (t.fullPath && state.favoritePathSet.has(normTrackKey(t.fullPath))) return true;
  if (t.id && state.favoriteIdSet.has(String(t.id))) return true;
  return false;
}

function applyQuickTracksPayload(data) {
  if (!data || !data.ok) return;
  if (Array.isArray(data.slots)) {
    state.quickSlots = Array.from({ length: 8 }, (_, i) => {
      const s = data.slots[i];
      return s ? { slot: i, label: s.label || "", path: s.path || "", startSec: Number(s.startSec) || 0, missing: Boolean(s.missing), track: s.track || null } : { slot: i, label: "", path: "", startSec: 0, missing: false, track: null };
    });
  }
  if (Array.isArray(data.toastSlots) && data.toastSlots.length) {
    state.toastSlots = Array.from({ length: 8 }, (_, i) => {
      const s = data.toastSlots[i];
      return s ? { slot: i, label: s.label || "", path: s.path || "", startSec: Number(s.startSec) || 0, missing: Boolean(s.missing), track: s.track || null } : { slot: i, label: "", path: "", startSec: 0, missing: false, track: null };
    });
  } else if (Array.isArray(data.slots)) {
    state.toastSlots = state.quickSlots.map((s) => ({ ...s }));
  }
  if (Array.isArray(data.favorites)) {
    state.favoriteTracks = data.favorites;
    state.favoritePathSet = new Set();
    state.favoriteIdSet = new Set();
    for (const f of data.favorites) {
      if (f?.path) state.favoritePathSet.add(normTrackKey(f.path));
      if (f?.track?.fullPath) state.favoritePathSet.add(normTrackKey(f.track.fullPath));
      if (f?.track?.id) state.favoriteIdSet.add(String(f.track.id));
    }
  }
  renderQuickTrackBar();
  renderSamplerDeckC();
  if ($("dlgQuickSongs")?.open) renderQuickSongsManager();
  if ($("dlgToastSongs")?.open) renderToastSongsDialog();
  if (guideRows.A?.mode === "SAMPLER") updateGuide("A");
  consoleHud?.updateFromState(engine.getSnapshot(), buildConsoleHudExtra());
  pushHostState(true);
  renderFolderSidebar();
  renderMobileFolderBar();
  if (state.folderMode === "favorites") {
    renderFolderBreadcrumbs();
    applyLibraryFilter();
  } else if (state.viewMode === "studio") {
    renderStudioLibrary();
  }
}

async function loadQuickTracks() {
  try {
    const res = await fetch("/api/quick-tracks");
    if (!res.ok) return;
    const data = await res.json();
    applyQuickTracksPayload(data);
  } catch {}
}

async function mutateQuickTracks(body) {
  try {
    const res = await fetch("/api/quick-tracks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "저장 실패");
    applyQuickTracksPayload(data);
    return data;
  } catch (err) {
    showToast(`퀵송/즐겨찾기 저장 실패: ${err.message}`);
    return null;
  }
}

function isQuickSlotPlaying(slotIdx) {
  const tid = state.quickSlots[slotIdx]?.track?.id || null;
  if (!tid) return false;
  return Boolean((engine.deckA.isPlaying && engine.deckA.track?.id === tid) || (engine.deckB.isPlaying && engine.deckB.track?.id === tid));
}

function getQuickSlotsHudSummary() {
  return state.quickSlots.map((s, i) => {
    const hasTrack = Boolean(s && s.track && !s.missing);
    return {
      label: hasTrack ? (s.label || s.track.title || s.track.name || `퀵송 ${i + 1}`) : "",
      playing: hasTrack ? isQuickSlotPlaying(i) : false,
      empty: !hasTrack,
    };
  });
}

function buildConsoleHudExtra() {
  return {
    magicMode: midi.magicMode,
    remixMode: remixBank,
    beat: getBeatSnapshotWithPulse(),
    shift: Boolean(midi.shiftA || midi.shiftB),
    quickSlots: getQuickSlotsHudSummary(),
    leftSamplerQuickSongs: state.leftSamplerQuickSongs,
  };
}

function syncQuickDeckTargetUI() {
  const mode = state.quickDeckTarget === "B" || state.quickDeckTarget === "auto" ? state.quickDeckTarget : "A";
  const btn = $("btnQuickDeckTarget");
  if (btn) {
    btn.textContent = mode === "A" ? "A고정" : mode === "B" ? "B고정" : "교대";
    btn.dataset.target = mode;
    btn.title = mode === "A"
      ? "퀵송 재생 덱: A고정 (클릭 시 B고정 -> 교대 순환 · 왼쪽 PLAY/PAUSE로 즉시 정지)"
      : mode === "B"
        ? "퀵송 재생 덱: B고정 (클릭 시 교대 -> A고정 순환 · 오른쪽 PLAY/PAUSE로 즉시 정지)"
        : "퀵송 재생 덱: A/B 교대 (클릭 시 A고정 -> B고정 순환)";
  }
  qsa("#dlgQuickSongs [data-quick-target]").forEach((b) => {
    const active = b.dataset.quickTarget === mode;
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", String(active));
  });
}

function setQuickDeckTarget(mode, save = true) {
  const valid = mode === "B" || mode === "auto" ? mode : "A";
  state.quickDeckTarget = valid;
  syncQuickDeckTargetUI();
  if (save) saveSettingsToServer({ quickDeckTarget: valid });
}

function setLeftSamplerQuickSongs(enabled, save = true) {
  const next = Boolean(enabled);
  const changed = state.leftSamplerQuickSongs !== next;
  state.leftSamplerQuickSongs = next;
  if ($("chkLeftSamplerQuickSongs")) $("chkLeftSamplerQuickSongs").checked = next;
  if ($("chkQuickMgrLeftPads")) $("chkQuickMgrLeftPads").checked = next;
  midi.applySettings({ leftSamplerQuickSongs: next });
  if (save) saveSettingsToServer({ leftSamplerQuickSongs: next });
  if (changed) {
    renderSamplerDeckC();
    if (guideRows.A?.mode === "SAMPLER") updateGuide("A");
    consoleHud?.updateFromState(engine.getSnapshot(), buildConsoleHudExtra());
    pushHostState(true);
  }
}

function syncQuickSlotPlayingState() {
  state.liveSongs?.refresh();
  const idA = engine.deckA.isPlaying ? engine.deckA.track?.id : null;
  const idB = engine.deckB.isPlaying ? engine.deckB.track?.id : null;
  for (let i = 0; i < 8; i++) {
    const btn = $(`quickSlot${i}`);
    if (!btn) continue;
    const tid = state.quickSlots[i]?.track?.id || null;
    const playing = Boolean(tid && (tid === idA || tid === idB));
    btn.classList.toggle("is-playing", playing);
  }
  if (state.leftSamplerQuickSongs) {
    qsa("#samplerGridA [data-quick-pad]").forEach((b) => {
      const idx = Number(b.dataset.quickPad);
      const tid = state.quickSlots[idx]?.track?.id || null;
      b.classList.toggle("is-playing", Boolean(tid && (tid === idA || tid === idB)));
    });
  }
  if ($("dlgQuickSongs")?.open) {
    const activeList = state.quickConfigTab === "toast" ? state.toastSlots : state.quickSlots;
    qsa("#quickMgrList .qm-row").forEach((row) => {
      const idx = Number(row.dataset.qmSlot);
      const tid = activeList[idx]?.track?.id || null;
      const playing = Boolean(tid && (tid === idA || tid === idB));
      row.classList.toggle("is-playing", playing);
      const testBtn = qs('[data-qm-act="test"]', row);
      if (testBtn) testBtn.textContent = playing ? "정지" : "테스트";
    });
  }
  qsa("#mQuickSlots .m-quick-slot").forEach((btn) => {
    const idx = Number(btn.dataset.mQuickSlot);
    const tid = state.quickSlots[idx]?.track?.id || null;
    btn.classList.toggle("is-playing", Boolean(tid && (tid === idA || tid === idB)));
  });
  if ($("dlgToastSongs")?.open) {
    qsa("#toastQuickGrid [data-toast-slot]").forEach((btn) => {
      const idx = Number(btn.dataset.toastSlot);
      const tid = state.toastSlots[idx]?.track?.id || null;
      const playing = Boolean(tid && (tid === idA || tid === idB));
      btn.classList.toggle("is-playing", playing);
      const stEl = qs(".ts-state", btn);
      if (stEl) stEl.textContent = playing ? "재생 중" : "";
    });
    qsa("#toastAllList [data-toast-track-id]").forEach((row) => {
      const tid = row.dataset.toastTrackId || "";
      const playing = Boolean(tid && (tid === idA || tid === idB));
      row.classList.toggle("is-playing", playing);
      const playBtn = qs('[data-toast-act="play"]', row);
      if (playBtn) playBtn.textContent = playing ? "정지" : "바로재생";
    });
  }
  if (guideRows.A?.mode === "SAMPLER") updateGuide("A", true);
}

function collectToastAndFavoriteTracks() {
  const slotByTrackId = new Map();
  const slotByBase = new Map();
  (state.toastSlots || []).forEach((s, idx) => {
    if (!s || !s.track || s.missing) return;
    if (s.track.id) slotByTrackId.set(s.track.id, idx + 1);
    const base = String(s.track.name || s.path || "").split(/[\\/]/).pop().toLowerCase();
    if (base) slotByBase.set(base, idx + 1);
  });

  const out = [];
  const seen = new Set();
  const addEntry = (track, labelOverride = "", sourceTag = "") => {
    if (!track || !track.url) return;
    const base = String(track.name || track.fullPath || track.title || "").split(/[\\/]/).pop().toLowerCase();
    const key = track.id || base;
    if (!key || seen.has(key)) return;
    seen.add(key);
    const slotNum = (track.id && slotByTrackId.get(track.id)) || (base && slotByBase.get(base)) || 0;
    out.push({
      track,
      label: labelOverride || track.title || track.name || "이름 없음",
      slotNum,
      sourceTag,
    });
  };

  (state.toastSlots || []).forEach((s) => {
    if (s && s.track && !s.missing) {
      addEntry(s.track, s.label || s.track.title, "건배사");
    }
  });
  (state.tracks || []).forEach((t) => {
    const folderStr = `${t.folder || ""} ${t.fullPath || ""} ${t.name || ""}`;
    if (/건배/.test(folderStr)) {
      addEntry(t, t.title || t.name, "건배음악");
    }
  });
  (state.favoriteTracks || []).forEach((fav) => {
    if (fav && fav.track && !fav.missing) {
      addEntry(fav.track, fav.label || fav.track.title, "즐겨찾기");
    }
  });
  return out;
}

async function playToastTrackNow(track) {
  if (!track || !track.url) return false;
  for (const id of ["A", "B"]) {
    const d = engine.getDeck(id);
    if (d.isPlaying && d.track?.id === track.id) {
      d.pause();
      showHwHud(`건배사 정지 · ${track.title || track.name}`, true);
      syncQuickSlotPlayingState();
      markDirty(id);
      return true;
    }
  }
  const targetId = "A";
  const targetDeck = engine.getDeck(targetId);
  const otherDeck = engine.getDeck("B");
  const alreadyLoaded = hasDeckAudio(targetDeck) && targetDeck.track?.id === track.id;
  if (!alreadyLoaded) {
    const req = beginDeckLoad(targetId, null, { bypassLock: true });
    if (!req) return false;
    const loaded = await loadServerTrackToDeck(track, targetId, state.isAndroid ? deferQuickStart(req) : req);
    if (!loaded || !hasDeckAudio(targetDeck)) return false;
  }
  if (state.isAndroid) calibrateQuickSong(targetDeck,track,state.quickLevel);
  clearTimeout(quickPauseTimer);
  if(videoDeck?.owns(targetId)) videoDeck.close();
  const otherWasPlaying = otherDeck.isPlaying;
  const otherTrackRef = otherDeck.track;
  targetDeck.seek(targetDeck.beatOffset || 0);
  targetDeck.play(false);
  if (typeof engine.glideCrossfaderTo === "function") engine.glideCrossfaderTo(0, 0.35);
  else engine.setCrossfader(0);
  if (otherWasPlaying) {
    quickPauseTimer = setTimeout(() => {
      quickPauseTimer = 0;
      if (otherDeck.isPlaying && otherDeck.track === otherTrackRef && targetDeck.isPlaying) {
        otherDeck.pause();
        syncQuickSlotPlayingState();
        markDirty("B");
      }
    }, 365);
  }
  const label = track.title || track.name || "건배음악";
  showHwHud(`바로재생 -> Deck A · ${label}`, true);
  syncQuickSlotPlayingState();
  markDirty();
  return true;
}

function renderToastSongsDialog() {
  const grid = $("toastQuickGrid");
  const listEl = $("toastAllList");
  if (!grid || !listEl) return;

  const idA = engine.deckA.isPlaying ? engine.deckA.track?.id : null;
  const idB = engine.deckB.isPlaying ? engine.deckB.track?.id : null;

  grid.innerHTML = "";
  for (let i = 0; i < 8; i++) {
    const s = state.toastSlots[i] || { slot: i, label: "", path: "", startSec: 0, missing: false, track: null };
    const hasTrack = Boolean(s.track && !s.missing);
    const label = hasTrack ? (s.label || s.track.title || s.track.name || `건배사 ${i + 1}`) : "빈 슬롯";
    const playing = Boolean(hasTrack && s.track?.id && (s.track.id === idA || s.track.id === idB));
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast-quick-btn" + (hasTrack ? "" : " is-empty") + (playing ? " is-playing" : "");
    btn.dataset.toastSlot = String(i);
    btn.innerHTML = `<span class="ts-num">${i + 1}</span><span class="ts-lbl"></span><span class="ts-state">${playing ? "재생 중" : ""}</span>`;
    qs(".ts-lbl", btn).textContent = label;
    btn.addEventListener("click", () => {
      triggerToastSlot(i, { toggleIfPlaying: true });
    });
    grid.appendChild(btn);
  }

  const allItems = collectToastAndFavoriteTracks();
  const q = ($("toastFilterInput")?.value || "").trim().toLowerCase();
  const filtered = q
    ? allItems.filter((it) =>
        it.label.toLowerCase().includes(q) ||
        String(it.track.title || "").toLowerCase().includes(q) ||
        String(it.track.artist || "").toLowerCase().includes(q) ||
        String(it.track.folder || "").toLowerCase().includes(q)
      )
    : allItems;
  if ($("toastAllCount")) $("toastAllCount").textContent = String(filtered.length);

  listEl.innerHTML = "";
  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-msg">표시할 건배음악·즐겨찾기 곡이 없습니다.</div>`;
    return;
  }
  const frag = document.createDocumentFragment();
  filtered.forEach((it) => {
    const t = it.track;
    const playing = Boolean(t.id && (t.id === idA || t.id === idB));
    const row = document.createElement("div");
    row.className = "toast-song-row" + (playing ? " is-playing" : "");
    row.dataset.toastTrackId = t.id || "";
    const metaBits = [
      t.durationText && t.durationText !== "--:--" ? t.durationText : "",
      t.bpm > 0 ? `${Math.round(t.bpm)} BPM` : "",
      t.folder || it.sourceTag || "",
    ].filter(Boolean);
    row.innerHTML = `
      <div class="toast-song-info">
        <div class="toast-song-title-line">
          ${it.slotNum ? `<span class="toast-slot-tag">건배 ${it.slotNum}</span>` : ""}
          <span class="toast-song-title"></span>
        </div>
        <div class="toast-song-meta"></div>
      </div>
      <div class="toast-song-actions">
        <button type="button" class="toast-act-play" data-toast-act="play">${playing ? "정지" : "바로재생"}</button>
        <button type="button" class="toast-act-deck load-a-btn" data-toast-act="loadA">A</button>
        <button type="button" class="toast-act-deck load-b-btn" data-toast-act="loadB">B</button>
      </div>
    `;
    qs(".toast-song-title", row).textContent = it.label;
    qs(".toast-song-meta", row).textContent = metaBits.join(" · ");
    qs('[data-toast-act="play"]', row).addEventListener("click", () => {
      playToastTrackNow(t);
    });
    qs('[data-toast-act="loadA"]', row).addEventListener("click", () => {
      loadServerTrackToDeck(t, "A", beginDeckLoad("A", null, { bypassLock: true }));
    });
    qs('[data-toast-act="loadB"]', row).addEventListener("click", () => {
      loadServerTrackToDeck(t, "B", beginDeckLoad("B", null, { bypassLock: true }));
    });
    frag.appendChild(row);
  });
  listEl.appendChild(frag);
}

function openToastSongsDialog() {
  const dlg = $("dlgToastSongs");
  if (!dlg) return;
  if ($("toastFilterInput")) $("toastFilterInput").value = "";
  renderToastSongsDialog();
  if (!dlg.open) dlg.showModal();
}

function toggleToastSongsDialog() {
  const dlg = $("dlgToastSongs");
  if (!dlg) return;
  if (dlg.open) dlg.close();
  else openToastSongsDialog();
}

function renderMobileQuickSlots() {
  const box = $("mQuickSlots");
  if (!box) return;
  box.innerHTML = "";
  for (let i = 0; i < 8; i++) {
    const s = state.quickSlots[i] || { slot: i, label: "", path: "", startSec: 0, missing: false, track: null };
    const hasTrack = Boolean(s.track && !s.missing);
    const label = hasTrack ? (s.label || s.track.title || s.track.name || `퀵송 ${i + 1}`) : "빈 슬롯";
    const playing = hasTrack && isQuickSlotPlaying(i);
    const b = document.createElement("button");
    b.type = "button";
    b.className = `m-quick-slot${hasTrack ? "" : " is-empty"}${playing ? " is-playing" : ""}`;
    b.dataset.mQuickSlot = String(i);
    b.innerHTML = `<b>${i + 1}</b><span></span>`;
    b.lastElementChild.textContent = label;
    b.title = hasTrack ? `[퀵송 ${i + 1}] ${label} 즉시 재생` : `[퀵송 ${i + 1}] 빈 슬롯`;
    b.addEventListener("click", () => {
      if (state.isAndroid || state.viewMode === "solo") triggerQuickSlot(i);
      else sendRemoteCmd("triggerQuickSlot", { slot: i });
    });
    box.appendChild(b);
  }
}

function setQuickConfigTab(tab = "quick") {
  state.quickConfigTab = tab === "toast" ? "toast" : "quick";
  renderQuickSongsManager();
}

function renderQuickSongsManager() {
  const box = $("quickMgrList");
  if (!box) return;
  const isToast = state.quickConfigTab === "toast";
  const slotList = isToast ? state.toastSlots : state.quickSlots;
  const setAction = isToast ? "setToastSlot" : "setSlot";
  const clearAction = isToast ? "clearToastSlot" : "clearSlot";
  const bankLabel = isToast ? "건배사" : "퀵송";
  const idA = engine.deckA.isPlaying ? engine.deckA.track?.id : null;
  const idB = engine.deckB.isPlaying ? engine.deckB.track?.id : null;

  if ($("dlgQuickSongsTitle")) {
    $("dlgQuickSongsTitle").textContent = isToast ? "건배사 1~8 자유 설정" : "메인 퀵송 1~8 설정 (예능·효과음)";
  }
  qsa("#dlgQuickSongs [data-quick-cfg-tab]").forEach((btn) => {
    const active = btn.dataset.quickCfgTab === state.quickConfigTab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  if ($("chkQuickMgrLeftPads")) $("chkQuickMgrLeftPads").checked = state.leftSamplerQuickSongs !== false;
  syncQuickDeckTargetUI();
  box.innerHTML = "";
  for (let i = 0; i < 8; i++) {
    const s = slotList[i] || { slot: i, label: "", path: "", startSec: 0, missing: false, track: null };
    const hasTrack = Boolean(s.track && !s.missing);
    const playing = Boolean(hasTrack && s.track?.id && (s.track.id === idA || s.track.id === idB));
    const curLabel = s.label || (hasTrack ? (s.track.title || s.track.name || "") : "");
    const songTitle = hasTrack ? (s.track.title || s.track.name || "") : s.missing ? "파일 없음 (재배정 필요)" : "비어 있음";

    const row = document.createElement("div");
    row.className = `qm-row${hasTrack ? "" : " is-empty"}${playing ? " is-playing" : ""}`;
    row.dataset.qmSlot = String(i);

    const num = document.createElement("span");
    num.className = "qm-num";
    num.textContent = String(i + 1);

    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "dj-search-input qm-label-input";
    inp.maxLength = 28;
    inp.value = curLabel;
    inp.placeholder = `${bankLabel} ${i + 1} 이름`;
    inp.setAttribute("aria-label", `${bankLabel} ${i + 1}번 표시 이름`);

    const saveLabel = async () => {
      const val = inp.value.trim().slice(0, 28);
      if (val === curLabel) return;
      const res = await mutateQuickTracks({ action: setAction, slot: i, label: val });
      if (res) showToast(`${bankLabel} ${i + 1}번 이름 저장: ${val || "(기본)"}`);
    };
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); saveLabel(); }
    });
    inp.addEventListener("blur", () => { saveLabel(); });

    const info = document.createElement("div");
    info.className = "qm-track-info";
    const tSpan = document.createElement("span");
    tSpan.className = "qm-track-title";
    tSpan.textContent = songTitle;
    tSpan.title = songTitle;
    const cueSpan = document.createElement("span");
    cueSpan.className = "qm-cue-pill";
    cueSpan.textContent = `@${fmtTime(s.startSec || 0)}`;
    cueSpan.hidden = !hasTrack;
    info.append(tSpan, cueSpan);

    const acts = document.createElement("div");
    acts.className = "qm-actions";

    const mkBtn = (label, actName, cls = "tiny-btn") => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls;
      b.dataset.qmAct = actName;
      b.textContent = label;
      return b;
    };

    const bSave = mkBtn("이름저장", "saveLabel");
    bSave.addEventListener("click", async () => {
      const val = inp.value.trim().slice(0, 28);
      const res = await mutateQuickTracks({ action: setAction, slot: i, label: val });
      if (res) showToast(`${bankLabel} ${i + 1}번 이름 저장: ${val || "(기본)"}`);
    });

    const bAssign = mkBtn("선택곡 넣기", "assignSelected", "tiny-btn qm-assign-btn");
    bAssign.addEventListener("click", async () => {
      const sel = state.studioRows[state.selectedIndex];
      if (!sel || sel.isFolder) {
        showToast("먼저 목록에서 노래를 선택한 뒤 눌러주세요.");
        return;
      }
      const nextLabel = (sel.title || sel.name || "").slice(0, 28);
      const res = await mutateQuickTracks({
        action: setAction,
        slot: i,
        trackId: sel.id,
        path: sel.fullPath || "",
        label: nextLabel,
        startSec: 0,
      });
      if (res) showToast(`${bankLabel} ${i + 1}번 배정 완료: ${nextLabel}`);
    });

    const bCue = mkBtn("덱위치->시작점", "captureCue");
    bCue.addEventListener("click", async () => {
      const curSlot = slotList[i];
      if (!curSlot || !curSlot.path) {
        showToast("먼저 이 슬롯에 곡을 배정해 주세요.");
        return;
      }
      const matchDeck = ["A", "B"].map((id) => engine.getDeck(id)).find((d) => hasDeckAudio(d) && d.track?.id === curSlot.track?.id)
        || [engine.deckA, engine.deckB].find((d) => d.isPlaying && hasDeckAudio(d))
        || [engine.deckA, engine.deckB].find((d) => hasDeckAudio(d));
      if (!hasDeckAudio(matchDeck)) {
        showToast("먼저 덱에 곡을 올려 원하는 위치에 맞춰 주세요.");
        return;
      }
      const sec = Math.max(0, Math.round(matchDeck.getCurrentTime() * 100) / 100);
      const res = await mutateQuickTracks({ action: setAction, slot: i, startSec: sec });
      if (res) showToast(`${bankLabel} ${i + 1}번 시작점 저장: ${fmtTime(sec)}`);
    });

    const bTest = mkBtn(playing ? "정지" : "테스트", "test", "tiny-btn qm-test-btn");
    bTest.addEventListener("click", () => {
      if (isToast) triggerToastSlot(i);
      else triggerQuickSlot(i);
    });

    const bClear = mkBtn("비우기", "clear", "tiny-btn quick-clear-btn");
    bClear.addEventListener("click", async () => {
      const res = await mutateQuickTracks({ action: clearAction, slot: i });
      if (res) showToast(`${bankLabel} ${i + 1}번 비움`);
    });

    acts.append(bSave, bAssign, bCue, bTest, bClear);
    row.append(num, inp, info, acts);
    box.appendChild(row);
  }
}

function openQuickSongsManager(tab = "quick") {
  const dlg = $("dlgQuickSongs");
  if (!dlg) return;
  state.quickConfigTab = tab === "toast" ? "toast" : "quick";
  renderQuickSongsManager();
  if (!dlg.open) dlg.showModal();
}

function openQuickAssignRowPopover(track, anchorEl) {
  const pop = $("quickAssignRowPop");
  const grid = $("quickAssignGrid");
  if (!pop || !grid || !track) return;
  state.assigningQuickTrack = track;
  const tTitle = track.title || track.name || "";
  if ($("quickAssignRowTitle")) {
    $("quickAssignRowTitle").textContent = `퀵송 배정: ${tTitle}`;
    $("quickAssignRowTitle").title = tTitle;
  }
  grid.innerHTML = "";
  for (let i = 0; i < 8; i++) {
    const s = state.quickSlots[i] || { slot: i, label: "", track: null, missing: false };
    const hasTrack = Boolean(s.track && !s.missing);
    const curName = hasTrack ? (s.label || s.track.title || s.track.name || "") : "빈 슬롯";
    const sameTrack = Boolean(hasTrack && s.track?.id && s.track.id === track.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `quick-assign-slot-btn${hasTrack ? "" : " is-empty"}${sameTrack ? " is-same" : ""}`;
    btn.dataset.assignSlot = String(i);
    btn.innerHTML = `<b>${i + 1}</b><span></span>`;
    btn.lastElementChild.textContent = curName;
    btn.title = `${i + 1}번 슬롯에 [${tTitle}] 배정 (현재: ${curName})`;
    btn.addEventListener("click", async () => {
      const targetTrack = state.assigningQuickTrack;
      if (!targetTrack) return;
      const nextLabel = (targetTrack.title || targetTrack.name || "").slice(0, 28);
      const res = await mutateQuickTracks({
        action: "setSlot",
        slot: i,
        trackId: targetTrack.id,
        path: targetTrack.fullPath || "",
        label: nextLabel,
        startSec: 0,
      });
      try { pop.hidePopover(); } catch {}
      if (res) showToast(`퀵송 ${i + 1}번 배정 완료: ${nextLabel}`);
    });
    grid.appendChild(btn);
  }
  try { pop.showPopover(); } catch {}
  const box = anchorEl?.getBoundingClientRect();
  if (box) {
    const pw = pop.offsetWidth || 308;
    const ph = pop.offsetHeight || 132;
    pop.style.left = Math.max(6, Math.min(window.innerWidth - pw - 6, box.right - pw)) + "px";
    const preferTop = box.top - ph - 6;
    pop.style.top = (preferTop >= 6 ? preferTop : Math.max(6, Math.min(window.innerHeight - ph - 6, box.bottom + 6))) + "px";
  }
}

function renderQuickTrackBar() {
  for (let i = 0; i < 8; i++) {
    const btn = $(`quickSlot${i}`);
    if (!btn) continue;
    const s = state.quickSlots[i] || { slot: i, label: "", path: "", startSec: 0, missing: false, track: null };
    const lblEl = qs(".qs-label", btn);
    const cueEl = qs(".qs-cue", btn);
    const hasTrack = Boolean(s.track && !s.missing);
    const labelText = hasTrack ? (s.label || s.track.title || s.track.name || `슬롯 ${i + 1}`) : s.missing ? "파일 없음" : "빈 슬롯";
    btn.classList.toggle("is-empty", !hasTrack);
    if (lblEl) lblEl.textContent = labelText;
    if (cueEl) {
      const hasCue = hasTrack && s.startSec > 0;
      cueEl.hidden = !hasCue;
      cueEl.textContent = hasCue ? `@${fmtTime(s.startSec)}` : "";
    }
    btn.title = hasTrack
      ? `[${i + 1}] ${labelText}${s.startSec > 0 ? ` (시작점 ${fmtTime(s.startSec)})` : ""} · 클릭/키 ${i + 1}·Alt+${i + 1}·F${i + 2}: 즉시 재생 · Shift: 반대 덱 대기 · 우클릭: 이름/시작점 편집`
      : `[${i + 1}] 빈 슬롯 · 목록에서 곡을 드래그하거나 우클릭해 등록하세요`;
  }
  renderMobileQuickSlots();
  syncQuickSlotPlayingState();
}

let quickPauseTimer = 0;
async function triggerToastSlot(slotIdx, opts = {}) {
  return triggerQuickSlot(slotIdx, { ...opts, bank: "toast" });
}
function deferQuickStart(req) {
  // The slot handler applies trim and cue before starting playback.
  return {...req, onCommit(track){req.onCommit(track); return false;}};
}
function visibleQuickBank() {
  return state.isAndroid && $("csQuick")?.getAttribute("aria-expanded")==="true" ? $("quickTrackBar")?.dataset.bank : null;
}
async function triggerQuickSlot(slotIdx, { standby = false, toggleIfPlaying = true, bank, fromPanel = !bank && !!visibleQuickBank() } = {}) {
  bank = bank || visibleQuickBank() || "quick";
  if (slotIdx < 0 || slotIdx > 7) return false;
  const isToast = bank === "toast";
  const slotArr = isToast ? state.toastSlots : state.quickSlots;
  const bankLabel = isToast ? "건배사" : "퀵송";
  const s = slotArr[slotIdx];
  if (!s || !s.track || s.missing) {
    showToast(`${bankLabel} ${slotIdx + 1}번이 비어 있습니다. 설정에서 곡을 배정해 주세요.`);
    return false;
  }
  const slotBtn = isToast ? (fromPanel ? $("csToastSlots")?.children[slotIdx] : qs(`#toastQuickGrid [data-toast-slot="${slotIdx}"]`)) : $(`quickSlot${slotIdx}`);
  if (slotBtn) consoleHud?.fxBurst?.rippleAt?.(slotBtn, isToast ? "#f59e0b" : "#38bdf8");

  const startPos = s.startSec > 0 ? s.startSec : null;
  const label = s.label || s.track.title || `${bankLabel} ${slotIdx + 1}`;

  // If already playing this track on Deck A or B (and not standby), toggle pause cleanly!
  if (!standby && toggleIfPlaying) {
    for (const id of ["A", "B"]) {
      const d = engine.getDeck(id);
      if (d.isPlaying && d.track?.id === s.track.id) {
        d.pause();
        showHwHud(`${bankLabel} ${slotIdx + 1} · 정지`, true);
        syncQuickSlotPlayingState();
        markDirty(id);
        return true;
      }
    }
  }

  const deckMode = isToast && !fromPanel ? "A" : (state.quickDeckTarget === "B" || state.quickDeckTarget === "auto" ? state.quickDeckTarget : "A");
  let targetId;
  if (standby) {
    if (deckMode === "A" || deckMode === "B") {
      targetId = deckMode;
    } else {
      targetId = engine.deckA.isPlaying && !engine.deckB.isPlaying ? "B"
        : engine.deckB.isPlaying && !engine.deckA.isPlaying ? "A"
        : (getPrimaryActiveDeckId() === "A" ? "B" : "A");
    }
  } else if (deckMode === "A" || deckMode === "B") {
    targetId = deckMode;
  } else {
    // Alternating auto mode: reuse already-loaded paused deck with this track, else opposite deck.
    const pausedMatch = ["A", "B"].find((id) => {
      const d = engine.getDeck(id);
      return !d.isPlaying && hasDeckAudio(d) && d.track?.id === s.track.id;
    });
    if (pausedMatch) {
      targetId = pausedMatch;
    } else if (engine.deckA.isPlaying && !engine.deckB.isPlaying) {
      targetId = "B";
    } else if (engine.deckB.isPlaying && !engine.deckA.isPlaying) {
      targetId = "A";
    } else if (!engine.deckA.isPlaying && !engine.deckB.isPlaying) {
      targetId = engine.crossfader <= 0.5 ? "A" : "B";
    } else {
      targetId = getPrimaryActiveDeckId() === "A" ? "B" : "A";
    }
  }

  const targetDeck = engine.getDeck(targetId);
  const otherId = targetId === "A" ? "B" : "A";
  const otherDeck = engine.getDeck(otherId);
  const alreadyLoaded = hasDeckAudio(targetDeck) && targetDeck.track?.id === s.track.id;

  if (!alreadyLoaded) {
    const req = beginDeckLoad(targetId, null, { bypassLock: true });
    if (!req) return false;
    const loaded = await loadServerTrackToDeck(s.track, targetId, state.isAndroid ? deferQuickStart(req) : req);
    if (!loaded || !hasDeckAudio(targetDeck)) return false;
  }

  if(state.isAndroid) calibrateQuickSong(targetDeck,s.track,state.quickLevel);
  const seekTo = startPos !== null ? Math.min(startPos, Math.max(0, targetDeck.duration - 0.1)) : (targetDeck.beatOffset || 0);
  if (standby) {
    if (targetDeck.isPlaying) targetDeck.pause();
    targetDeck.seek(seekTo);
    showHwHud(`${bankLabel} ${slotIdx + 1} 대기 -> Deck ${targetId} · ${label}`, true);
    showToast(`[${bankLabel} 대기] Deck ${targetId} <- ${label}`);
    markDirty(targetId);
    return true;
  }

  clearTimeout(quickPauseTimer);
  if(videoDeck?.owns(targetId)) videoDeck.close();
  const otherWasPlaying = otherDeck.isPlaying;
  const otherTrackRef = otherDeck.track;
  targetDeck.seek(seekTo);
  targetDeck.play(false);
  const targetXf = targetId === "B" ? 1 : 0;
  if (typeof engine.glideCrossfaderTo === "function") {
    engine.glideCrossfaderTo(targetXf, 0.35);
  } else {
    engine.setCrossfader(targetXf);
  }
  if (otherWasPlaying) {
    quickPauseTimer = setTimeout(() => {
      quickPauseTimer = 0;
      if (otherDeck.isPlaying && otherDeck.track === otherTrackRef && targetDeck.isPlaying) {
        otherDeck.pause();
        syncQuickSlotPlayingState();
        markDirty(otherId);
      }
    }, 365);
  }
  consoleHud?.flashControl?.(`${bankLabel} ${slotIdx + 1}`, label, 1, isToast ? "#f59e0b" : "#38bdf8");
  showHwHud(`${bankLabel} ${slotIdx + 1} -> Deck ${targetId} · ${label}`, true);
  syncQuickSlotPlayingState();
  markDirty();
  return true;
}

let currentFolderRequest = null;
function folderUpPath() {
  if (state.folderMode === "dir") return state.dirListing.parent || "__DRIVES__";
  if (state.folderMode === "drives" || state.folderMode === "favorites") return "";
  return null;
}

function goUpFolder() {
  if (currentFolderRequest) {
    currentFolderRequest.controller.abort();
    currentFolderRequest = null;
    $("libraryListWrap")?.removeAttribute("aria-busy");
    showHwHud("폴더 열기 취소");
    return;
  }
  const parent = folderUpPath();
  if (parent === null) {
    setBrowseFocus("folders", false);
    showHwHud("왼쪽 폴더 · 최상위");
    return;
  }
  return openPcFolder(parent, { fromKnob: true, goingUp: true });
}

// Opening a folder always transfers the encoder to the right pane, even when
// this folder contains both child directories and music. Never load a track here.
async function openPcFolder(dirPath, { fromKnob = false, goingUp = false, fromSidebar = false } = {}) {
  currentFolderRequest?.controller.abort();
  const request = { controller: new AbortController(), steps: 0 };
  const { signal } = request.controller;
  currentFolderRequest = request;
  midi.browseFilter.resetMotion();
  const prevDir = state.currentDir;
  const prevMode = state.folderMode;
  const mode = !dirPath ? "all" : dirPath === "__DRIVES__" ? "drives" : dirPath === "__FAVORITES__" ? "favorites" : "dir";
  const wrap = $("libraryListWrap");
  wrap?.setAttribute("aria-busy", "true");
  try {
    let data = { dir: "", parent: null, breadcrumbs: [], subfolders: [], tracks: [] };
    if (mode === "dir") {
      const res = await fetch('/api/fs/browse?dir=' + encodeURIComponent(dirPath), { signal });
      data = await res.json();
      if (signal.aborted || currentFolderRequest !== request) return;
      if (!res.ok || !data.dir) throw new Error(data.error || "폴더를 열 수 없습니다.");
    }
    const same = prevMode === mode && prevDir.toLowerCase() === data.dir.toLowerCase();
    const previousSelection = same && !fromSidebar ? state.studioRows[state.selectedIndex] : null;
    // Explicitly opening a recent folder is not Back, even if it is the parent.
    if (!same || fromSidebar) {
      const search = $(state.viewMode === "studio" ? "libSearch" : "mSearchInput");
      if (search) search.value = "";
    }
    state.folderMode = mode;
    state.currentDir = data.dir;
    state.dirListing = data;
    state.selectedIndex = 0;
    if (data.tracks?.length && !same) recordRecentFolder(data.dir);
    if (state.viewMode === "studio" && state.activeDockTab === "tabLocal") state.browseFocus = "tracks";
    renderFolderSidebar();
    if (state.viewMode === "studio" && state.activeDockTab === "tabLocal") {
      const current = state.folderNavItems[activeSidebarIndex()]?.el;
      if (current) current.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
    renderFolderBreadcrumbs();
    renderMobileFolderBar();
    applyLibraryFilter();
    if (state.viewMode !== "studio" || state.activeDockTab !== "tabLocal") return;
    const rows = state.studioRows;
    let index = -1;
    if (goingUp && prevMode === "dir") {
      // At a drive root match the drive itself before recent folders/pins with the same path.
      index = rows.findIndex(r => r.isFolder && !r.isParentUp && (mode !== "drives" || r.kind === "drive") &&
        r.path.toLowerCase() === prevDir.toLowerCase());
    } else if (goingUp && prevMode === "drives" && mode === "all") {
      index = rows.findIndex(r => r.path === "__DRIVES__");
    } else if (previousSelection) {
      index = rows.findIndex(r => previousSelection.isFolder ? r.isFolder && r.path === previousSelection.path :
        !r.isFolder && r.id === previousSelection.id);
    }
    if (index < 0 && rows[0]?.folderStart) index = 0;
    if (index < 0 && (mode === "dir" || fromKnob)) index = rows.findIndex(r => !r.isFolder);
    if (index < 0) index = rows.findIndex(r => !r.isParentUp);
    if (wrap && !previousSelection) wrap.scrollTop = 0;
    selectStudioRow(Math.max(0, index) + request.steps, true);
    if (fromKnob) showHwHud("오른쪽 목록 · " + (rows[state.selectedIndex]?.title || rows[state.selectedIndex]?.name || "비어 있음"), true);
  } catch (err) {
    if (!signal.aborted) showToast("폴더를 열지 못했습니다. " + err.message);
  } finally {
    if (currentFolderRequest === request) {
      currentFolderRequest = null;
      wrap?.removeAttribute("aria-busy");
    }
  }
}

function renderFolderBreadcrumbs() {
  const bar = $("folderBreadcrumbs");
  const upBtn = $("btnFolderUp");
  const pinBtn = $("btnPinCurrentFolder");
  if (!bar) return;

  if (state.folderMode === "drives") {
    bar.innerHTML = `<span style="font-weight:800;">내 PC 드라이브 / 폴더</span>`;
    if (upBtn) upBtn.disabled = false;
    if (pinBtn) pinBtn.hidden = true;
    return;
  }

  if (state.folderMode === "favorites") {
    const favCount = (state.favoriteTracks || []).filter((f) => f.track && !f.missing).length;
    bar.innerHTML = `<span style="font-weight:800;color:#fde68a;">즐겨찾기 노래 (${favCount}곡)</span>`;
    if (upBtn) upBtn.disabled = false;
    if (pinBtn) pinBtn.hidden = true;
    return;
  }

  if (state.folderMode !== "dir" || !state.dirListing.dir) {
    bar.innerHTML = `<span style="font-weight:800;">전체 음악 (${state.tracks.length}곡)</span>`;
    if (upBtn) upBtn.disabled = true;
    if (pinBtn) pinBtn.hidden = true;
    return;
  }
  if (upBtn) upBtn.disabled = false;
  if (pinBtn) pinBtn.hidden = false;

  bar.innerHTML = "";
  (state.dirListing.breadcrumbs || []).forEach((c, idx) => {
    if (idx > 0) {
      const sep = document.createElement("span");
      sep.className = "crumb-sep";
      sep.textContent = ">";
      bar.appendChild(sep);
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "crumb-btn";
    btn.textContent = c.name;
    btn.addEventListener("click", () => openPcFolder(c.path));
    bar.appendChild(btn);
  });
}

function renderFolderSidebar() {
  const recentEl = $("folderRecentList");
  const recentLbl = $("recentFoldersLbl");
  const pinnedEl = $("folderPinnedList");
  const subEl = $("folderSubList");
  const driveEl = $("folderDriveList");
  if (!pinnedEl || !subEl || !driveEl) return;

  const q = ($("folderFilterInput")?.value || "").trim().toLowerCase();
  const matchQ = (name, fullPath = "") => !q || name.toLowerCase().includes(q) || fullPath.toLowerCase().includes(q);
  const nav = [];

  // 1. Recent Music Folders (super quick 1-click return!)
  if (recentEl && recentLbl) {
    recentEl.innerHTML = "";
    const recFiltered = (state.recentFolders || []).filter((p) => matchQ(p.split(/[\\/]/).pop() || p, p));
    // Anchor the current path even for empty and folders-only directories.
    // This temporary entry never changes the user's recent history.
    const here = state.currentDir;
    const samePath = path => path.toLowerCase() === here.toLowerCase();
    const floating = state.folderMode === "dir" && here && matchQ(here) &&
      !recFiltered.some(samePath) && ![...(state.folderRoots.pinned || []), ...(state.folderRoots.drives || [])]
        .some(r=>samePath(r.path) && matchQ(r.name,r.path));
    if (floating) recFiltered.unshift(here);
    recentLbl.hidden = recFiltered.length === 0;
    recFiltered.forEach((p) => {
      const label = p.split(/[\\/]/).filter(Boolean).pop() || p;
      const active = state.folderMode === "dir" && state.currentDir.toLowerCase() === p.toLowerCase();
      const b = document.createElement("button");
      b.type = "button";
      b.className = "folder-item" + (active ? " active" : "");
      b.title = p;
      b.innerHTML = `<span class="folder-item-name"></span><span class="folder-count-badge">최근</span>`;
      qs(".folder-item-name", b).textContent = label;
      if (floating && active) qs(".folder-count-badge", b).textContent="현재";
      b.addEventListener("click", () => openPcFolder(p, { fromSidebar: true }));
      recentEl.appendChild(b);
      nav.push({ el: b, path: p, kind: "recent", name: label });
    });
  }

  // 2. Pinned & Library
  pinnedEl.innerHTML = "";
  const favCount = (state.favoriteTracks || []).filter((f) => f.track && !f.missing).length;
  if (matchQ("즐겨찾기 노래")) {
    const favBtn = document.createElement("button");
    favBtn.type = "button";
    favBtn.className = "folder-item fav-folder-item" + (state.folderMode === "favorites" ? " active" : "");
    favBtn.innerHTML = `<span class="folder-item-name">즐겨찾기 노래</span><span class="folder-count-badge ${favCount > 0 ? "has-audio" : ""}">${favCount}</span>`;
    favBtn.addEventListener("click", () => openPcFolder("__FAVORITES__", { fromSidebar: true }));
    pinnedEl.appendChild(favBtn);
    nav.push({ el: favBtn, path: "__FAVORITES__", kind: "favorites", name: "즐겨찾기 노래" });
  }
  if (matchQ("전체 스캔 음악")) {
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "folder-item" + (state.folderMode === "all" ? " active" : "");
    allBtn.innerHTML = `<span class="folder-item-name">전체 스캔 음악</span><span class="folder-count-badge has-audio">${state.tracks.length}</span>`;
    allBtn.addEventListener("click", () => openPcFolder("", { fromSidebar: true }));
    pinnedEl.appendChild(allBtn);
    nav.push({ el: allBtn, path: "", kind: "all", name: "전체 스캔 음악" });
  }

  (state.folderRoots.pinned || []).forEach((f) => {
    if (!matchQ(f.name, f.path)) return;
    const active = state.folderMode === "dir" && state.currentDir.toLowerCase() === f.path.toLowerCase();
    const b = document.createElement("button");
    b.type = "button";
    b.className = "folder-item" + (active ? " active" : "");
    b.title = f.path;
    b.innerHTML = `<span class="folder-item-name"></span><span class="folder-count-badge ${f.audioCount > 0 ? "has-audio" : ""}">${f.audioCount}</span>`;
    qs(".folder-item-name", b).textContent = f.name;
    b.addEventListener("click", () => openPcFolder(f.path, { fromSidebar: true }));
    pinnedEl.appendChild(b);
    nav.push({ el: b, path: f.path, kind: "pinned", name: f.name });
  });

  // 3. Current Folder Subfolders (use [상위] button or breadcrumbs to go up)
  subEl.innerHTML = "";
  const subs = (state.dirListing.subfolders || []).filter((sf) => matchQ(sf.name, sf.path));
  if (state.folderMode !== "dir") {
    subEl.innerHTML = `<div style="padding:4px 8px;font-size:0.74rem;color:#64748b;">폴더나 드라이브 선택 시 하위 폴더 표시</div>`;
  } else if (!subs.length) {
    subEl.innerHTML = `<div style="padding:4px 8px;font-size:0.74rem;color:#64748b;">하위 폴더 없음</div>`;
  } else {
    subs.forEach((sf) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "folder-item";
      b.title = sf.path;
      const badge = sf.audioCount > 0 ? `${sf.audioCount}곡` : sf.dirCount > 0 ? `${sf.dirCount}` : "";
      b.innerHTML = `<span class="folder-item-name"></span>${badge ? `<span class="folder-count-badge ${sf.audioCount > 0 ? "has-audio" : ""}">${badge}</span>` : ""}`;
      qs(".folder-item-name", b).textContent = sf.name;
      b.addEventListener("click", () => openPcFolder(sf.path, { fromSidebar: true }));
      subEl.appendChild(b);
      nav.push({ el: b, path: sf.path, kind: "sub", name: sf.name });
    });
  }

  // 4. PC Drives (Explorer)
  driveEl.innerHTML = "";
  (state.folderRoots.drives || []).forEach((d) => {
    if (!matchQ(d.name, d.path)) return;
    const active = state.folderMode === "dir" && state.currentDir.toLowerCase() === d.path.toLowerCase();
    const b = document.createElement("button");
    b.type = "button";
    b.className = "folder-item" + (active ? " active" : "");
    b.innerHTML = `<span class="folder-item-name"></span>`;
    qs(".folder-item-name", b).textContent = d.name;
    b.addEventListener("click", () => openPcFolder(d.path, { fromSidebar: true }));
    driveEl.appendChild(b);
    nav.push({ el: b, path: d.path, kind: "drive", name: d.name });
  });

  const old = state.folderNavItems[state.folderCursorIndex];
  const kept = old ? nav.findIndex(item => item.kind === old.kind && item.path === old.path) : -1;
  state.folderNavItems = nav;
  state.folderCursorIndex = kept;
  const active = activeSidebarIndex();
  state.folderCursorIndex = kept >= 0 && (state.browseFocus === "folders" || active < 0) ? kept : Math.max(0, active);
  syncBrowseFocusUI();
}

function renderMobileFolderBar() {
  const bar = $("mFolderBar");
  const subBar = $("mFolderSubbar");
  if (!bar) return;
  if (state.viewMode === "solo" && !state.isAndroid) { bar.innerHTML = ""; if (subBar) subBar.hidden = true; return; }

  bar.innerHTML = "";
  const addChip = (label, active, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "m-folder-chip" + (active ? " active" : "");
    b.textContent = label;
    b.addEventListener("click", onClick);
    bar.appendChild(b);
  };
  const favCount = (state.favoriteTracks || []).filter((f) => f.track && !f.missing).length;
  addChip(`즐겨찾기 (${favCount})`, state.folderMode === "favorites", () => openPcFolder("__FAVORITES__"));
  addChip(`전체 (${state.tracks.length})`, state.folderMode === "all", () => openPcFolder(""));
  (state.folderRoots.pinned || []).forEach((f) => {
    const active = state.folderMode === "dir" && state.currentDir.toLowerCase() === f.path.toLowerCase();
    addChip(`${f.name} (${f.audioCount})`, active, () => openPcFolder(f.path));
  });
  (state.folderRoots.drives || []).forEach((d) => {
    const active = state.folderMode === "dir" && state.currentDir.toLowerCase() === d.path.toLowerCase();
    addChip(d.name, active, () => openPcFolder(d.path));
  });

  if (subBar) {
    if (state.folderMode !== "dir") { subBar.hidden = true; subBar.innerHTML = ""; }
    else {
      subBar.hidden = false;
      subBar.innerHTML = "";
      if (state.dirListing.parent) {
        const up = document.createElement("button");
        up.type = "button";
        up.className = "m-folder-chip";
        up.textContent = "<- 상위";
        up.addEventListener("click", () => openPcFolder(state.dirListing.parent));
        subBar.appendChild(up);
      }
      (state.dirListing.subfolders || []).slice(0, 40).forEach((sf) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "m-folder-chip";
        b.textContent = sf.audioCount > 0 ? `[${sf.name} · ${sf.audioCount}곡]` : `[${sf.name}]`;
        b.addEventListener("click", () => openPcFolder(sf.path));
        subBar.appendChild(b);
      });
    }
  }
}

async function fetchLibrary(rescan = false) {
  try {
    const res = await fetch(`/api/library${rescan ? "?rescan=1" : ""}`);
    const data = await res.json();
    state.tracks = data.tracks || [];
    applyLibraryFilter();
    renderFolderList(data.folders || []);
    renderFolderSidebar();
    renderFolderBreadcrumbs();
    renderMobileFolderBar();
    if (state.settings?.quizFolder) {
      eventModes?.quiz?.setFolder?.(state.settings.quizFolder, { save: false, notifyUser: false });
    }
    eventModes?.quiz?.refreshFolders?.();
    syncMobileQuizCard();
  } catch {}
}

function applyLibraryFilter() {
  const q = (state.viewMode === "studio" ? $("libSearch")?.value : $("mSearchInput")?.value || "").trim().toLowerCase();
  const moodTag = state.viewMode === "studio" ? (state.activeMoodTag || "") : "";
  const isStandaloneSolo = state.viewMode === "solo" && !state.isAndroid;
  const sourceList = isStandaloneSolo
    ? state.soloTracks
    : state.folderMode === "favorites"
      ? (state.favoriteTracks || []).map((f) => f.track).filter(Boolean)
      : state.folderMode === "dir"
        ? (state.dirListing.tracks || [])
        : state.isAndroid && state.soloTracks.length
          ? [...state.soloTracks, ...state.tracks]
          : state.tracks;

  let filtered = sourceList;
  if (moodTag) {
    filtered = filtered.filter((t) => Array.isArray(t.tags) && t.tags.includes(moodTag));
  }
  if (q) {
    const qTag = q.startsWith("#") ? q.slice(1) : q;
    filtered = filtered.filter(
      (t) =>
        (t.title || "").toLowerCase().includes(q) ||
        (t.artist || "").toLowerCase().includes(q) ||
        (t.album || "").toLowerCase().includes(q) ||
        (t.genre || "").toLowerCase().includes(q) ||
        (t.name || "").toLowerCase().includes(q) ||
        (t.folder || "").toLowerCase().includes(q) ||
        (Array.isArray(t.tags) && t.tags.some((tg) => tg.toLowerCase().includes(qTag)))
    );
  }
  state.filteredTracks = filtered;

  // The current directory heading and a genuine parent shortcut are distinct.
  const rows = [];
  if (!isStandaloneSolo) {
    const parent = folderUpPath();
    if (parent !== null && !q && !(state.isAndroid && state.folderMode === "favorites")) {
      // Rest on the opened directory itself. A turn chooses the first child.
      const folderStart = state.folderMode === "dir" && state.dirListing.subfolders?.length > 0;
      const folderName = state.dirListing.breadcrumbs?.at(-1)?.name || state.currentDir;
      rows.push({ isFolder: true, isParentUp: true, kind: "up", path: parent, folderStart,
        name: folderStart ? folderName : parent === "" ? "전체 음악으로" : parent === "__DRIVES__" ? "드라이브 목록으로" : "상위 폴더로",
        subLabel: folderStart ? "누르면 첫 항목 · 길게 누르면 상위" : "누르면 왼쪽 · 길게 누르면 상위", audioCount: 0, dirCount: 0 });
    }
    if (state.folderMode === "dir") {
      const subs = (state.dirListing.subfolders || []).filter((sf) => !q || sf.name.toLowerCase().includes(q));
      subs.forEach((sf) => {
        rows.push({
          isFolder: true,
          isParentUp: false,
          name: sf.name,
          path: sf.path,
          audioCount: sf.audioCount || 0,
          dirCount: sf.dirCount || 0,
          kind: "dir",
        });
      });
    } else if (state.folderMode === "drives") {
      (state.recentFolders || []).forEach((p) => {
        const label = p.split(/[\\/]/).filter(Boolean).pop() || p;
        if (q && !label.toLowerCase().includes(q) && !p.toLowerCase().includes(q)) return;
        rows.push({
          isFolder: true,
          isParentUp: false,
          name: `[최근] ${label}`,
          subLabel: p,
          path: p,
          audioCount: 0,
          dirCount: 0,
          kind: "recent",
        });
      });
      (state.folderRoots.pinned || []).forEach((f) => {
        if (q && !f.name.toLowerCase().includes(q) && !f.path.toLowerCase().includes(q)) return;
        rows.push({
          isFolder: true,
          isParentUp: false,
          name: f.name,
          subLabel: f.path,
          path: f.path,
          audioCount: f.audioCount || 0,
          dirCount: 0,
          kind: "pinned",
        });
      });
      (state.folderRoots.drives || []).forEach((d) => {
        if (q && !d.name.toLowerCase().includes(q) && !d.path.toLowerCase().includes(q)) return;
        rows.push({
          isFolder: true,
          isParentUp: false,
          name: d.name,
          subLabel: d.path,
          path: d.path,
          audioCount: 0,
          dirCount: 0,
          kind: "drive",
        });
      });
    } else if (state.folderMode === "all" && !q && !state.isAndroid) {
      rows.push({
        isFolder: true,
        isParentUp: false,
        name: "내 PC 드라이브 / 폴더 열기",
        subLabel: (state.folderRoots.drives || []).map((d) => d.path).join("  ") || "C:\\  D:\\",
        path: "__DRIVES__",
        audioCount: 0,
        dirCount: (state.folderRoots.drives || []).length,
        kind: "drive",
      });
      (state.recentFolders || []).slice(0, 3).forEach((p) => {
        const label = p.split(/[\\/]/).filter(Boolean).pop() || p;
        rows.push({
          isFolder: true,
          isParentUp: false,
          name: `[최근 폴더] ${label}`,
          subLabel: p,
          path: p,
          audioCount: 0,
          dirCount: 0,
          kind: "recent",
        });
      });
    }
  }
  if (state.folderMode !== "drives") {
    state.filteredTracks.forEach((t) => rows.push(t));
  }
  state.studioRows = rows;

  if (state.selectedIndex >= state.studioRows.length) state.selectedIndex = Math.max(0, state.studioRows.length - 1);
  if (state.viewMode === "studio") {
    if (!state.selectedIndex) $("libraryListWrap").scrollTop = 0;
    renderStudioLibrary();
    if ($("mTrackList")?.childElementCount) $("mTrackList").replaceChildren();
  } else {
    $("libraryTbody")?.replaceChildren();
    renderMobileLibrary();
  }
}

function moveFolderSelection(delta) {
  if (!state.folderNavItems.length) return;
  state.folderCursorIndex = Math.max(0, Math.min(state.folderNavItems.length - 1, state.folderCursorIndex + delta));
  syncBrowseFocusUI();
}

function enterCurrentFolderList() {
  if (currentFolderRequest) return;
  const first = state.studioRows.findIndex(row => !row.isParentUp);
  if (first < 0) return;
  if (state.browseFocus !== "tracks") setBrowseFocus("tracks", false);
  selectStudioRow(first, true);
  const row = state.studioRows[first];
  showHwHud("오른쪽 목록 · " + (row.title || row.name), true);
}

function handleBrowsePushAction(isLong = false) {
  if (state.activeDockTab==="tabYouTubeWeb") return setBrowseFocus("folders",true);
  if (state.activeDockTab !== "tabLocal") {
    if (isLong) setBrowseFocus("folders", true);
    else loadCurrentSelectionToDeck(state.browseTargetDeck, true);
    return;
  }
  if (isLong) return goUpFolder();
  // Ignore double taps during a folder read. Turns are queued by moveLibrarySelection.
  if (currentFolderRequest) return;
  if (state.browseFocus !== "folders") {
    const row = state.studioRows[state.selectedIndex];
    if (row?.folderStart) return enterCurrentFolderList();
    if (row?.isFolder && !row.isParentUp) return openPcFolder(row.path, { fromKnob: true });
    setBrowseFocus("folders", false);
    showHwHud("왼쪽 폴더 · " + (state.folderNavItems[state.folderCursorIndex]?.name || "폴더 선택"), true);
    return;
  }
  if (state.browseFocus === "folders") {
    const item = state.folderNavItems[state.folderCursorIndex];
    const current = item && ((item.kind === "all" && state.folderMode === "all") ||
      (state.folderMode === "dir" && item.path.toLowerCase() === state.currentDir.toLowerCase()));
    if (!item || (current && !$("libSearch")?.value)) {
      if (current && state.studioRows[0]?.folderStart) state.selectedIndex = 0;
      setBrowseFocus("tracks", false);
      showHwHud("오른쪽 목록 · " + (item?.name || "현재 폴더"), true);
      return;
    }
    return openPcFolder(item.path, { fromKnob: true, fromSidebar: true });
  }

}

function selectStudioRow(nextIdx, scroll = false) {
  const tbody = $("libraryTbody");
  if (!tbody || !state.studioRows.length) return;
  if (!scroll && state.browseFocus !== "tracks") {
    state.browseFocus = "tracks";
    syncBrowseFocusUI();
  }
  const clamped = Math.max(0, Math.min(state.studioRows.length - 1, nextIdx));
  const prev = tbody.querySelector("tr.selected");
  if (prev) prev.classList.remove("selected");
  state.selectedIndex = clamped;
  const wrap = $("libraryListWrap");
  if (scroll && wrap && libWrapHeight > 0) {
    const top = clamped * libRowHeight;
    const bottom = top + libRowHeight + libHeadHeight + 1;
    if (top < wrap.scrollTop) wrap.scrollTop = top;
    else if (bottom > wrap.scrollTop + libWrapHeight) wrap.scrollTop = bottom - libWrapHeight;
    refreshLibraryWindow();
  }
  tbody.querySelector(`[data-idx="${clamped}"]`)?.classList.add("selected");
}

function moveLibrarySelection(delta) {
  if (state.activeDockTab==="tabYouTubeWeb") return;
  if (state.activeDockTab === "tabLocal" && currentFolderRequest) {
    // Apply turns to the incoming directory only. Never queue a push or a load.
    currentFolderRequest.steps += delta;
    return;
  }
  if (state.activeDockTab === "tabLocal" && state.browseFocus === "folders") {
    moveFolderSelection(delta);
    return;
  }
  if (state.activeDockTab === "tabOnline") {
    if (!state.onlineResults.length) return;
    const list = $("onlineResultsList");
    list?.children[state.onlineSelectedIndex]?.classList.remove("selected");
    state.onlineSelectedIndex = Math.max(0, Math.min(state.onlineResults.length - 1, state.onlineSelectedIndex + delta));
    const cur = list?.children[state.onlineSelectedIndex];
    if (cur) { cur.classList.add("selected"); cur.scrollIntoView({ block: "nearest", behavior: "auto" }); }
    return;
  }
  if (state.activeDockTab === "tabCached") {
    if (!state.cachedOnline.length) return;
    const list = $("cachedOnlineList");
    list?.children[state.cachedSelectedIndex]?.classList.remove("selected");
    state.cachedSelectedIndex = Math.max(0, Math.min(state.cachedOnline.length - 1, state.cachedSelectedIndex + delta));
    const cur = list?.children[state.cachedSelectedIndex];
    if (cur) { cur.classList.add("selected"); cur.scrollIntoView({ block: "nearest", behavior: "auto" }); }
    return;
  }
  selectStudioRow(state.selectedIndex + delta, true);
}

function loadCurrentSelectionToDeck(deckId, autoFlipAfter = false, bypassLock = false) {
  if (state.activeDockTab==="tabYouTubeWeb") return showHwHud("곡을 덱에 올리려면 폴더 또는 덱 검색을 선택하세요.",true);
  if (state.activeDockTab === "tabLocal" && currentFolderRequest) return;
  const target = deckId === "B" ? "B" : "A";
  const req = () => beginDeckLoad(target, null, { bypassLock });
  if (state.activeDockTab === "tabOnline") {
    const item = state.onlineResults[state.onlineSelectedIndex];
    if (!item) { showToast("선택된 유튜브 곡이 없습니다."); return; }
    if (state.isAndroid) videoDeck.open(item,target,false);
    else loadOnlineTrackToDeck(item, target, req());
  } else if (state.activeDockTab === "tabCached") {
    const item = state.cachedOnline[state.cachedSelectedIndex];
    if (!item) { showToast("선택된 보관함 곡이 없습니다."); return; }
    loadServerTrackToDeck(item, target, req());
  } else {
    const sel = state.studioRows[state.selectedIndex];
    if (!sel) { showToast("선택된 항목이 없습니다."); return; }
    if (sel.folderStart) return enterCurrentFolderList();
    if (sel.isFolder) {
      openPcFolder(sel.path, { goingUp: sel.isParentUp });
      showHwHud(sel.isParentUp ? `상위 폴더로 이동` : `폴더 열기: ${sel.name}`);
      return;
    }
    loadServerTrackToDeck(sel, target, req());
  }
  if (autoFlipAfter && state.autoSwitchDeckOnLoad) {
    setBrowseTargetDeck(target === "A" ? "B" : "A", false);
  }
}

// The track stays in this window. Never fetch a URL or a path supplied by a drop.
const TRACK_DRAG = "application/x-ideafactory-track";
let draggingSong = null;
let highlightedDrop = null;
function enableTrackDrag(row, track) {
  if (!track?.url) return;
  row.draggable = true;
  row.title = "곡을 A 또는 B 덱이나 LOAD 버튼으로 끌어 놓으세요.";
  const cover = row.querySelector("img");
  if (cover) cover.draggable = false;
  row.addEventListener("dragstart", (event) => {
    if (!event.dataTransfer) return;
    draggingSong = { row, track };
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(TRACK_DRAG, String(track.id));
    row.classList.add("drag-source");
    document.body.classList.add("track-dragging");
    showHwHud("A 또는 B 덱에 놓으세요", true);
  });
}

function clearTrackDrag() {
  draggingSong?.row.classList.remove("drag-source");
  draggingSong = null;
  highlightedDrop?.classList.remove("drag-over", "drop-replace");
  highlightedDrop = null;
  document.body.classList.remove("track-dragging");
}

function wireTrackDrops() {
  const selector = "#deckPanelA, #deckPanelB, #btnLoadSelectedA, #btnLoadSelectedB, .row-load-btns .load-a-btn, .row-load-btns .load-b-btn, .quick-slot-btn";
  const handle = (event) => {
    const dt = event.dataTransfer;
    if (!dt) return;
    const target = state.viewMode === "studio" ? event.target.closest?.(selector) : null;
    const files = dt.types.includes("Files");
    const internal = draggingSong && dt.types.includes(TRACK_DRAG);
    const drop = event.type === "drop";
    // Preserve text dropping in the search field. Files must never navigate Electron.
    if (!target && !files && !internal && event.target.closest?.("input, textarea, [contenteditable=true]")) return;
    event.preventDefault();
    if (target !== highlightedDrop) {
      highlightedDrop?.classList.remove("drag-over", "drop-replace");
      highlightedDrop = target;
    }
    if (!target) {
      if (drop) {
        clearTrackDrag();
        if (state.viewMode === "studio") showToast("곡을 A/B 덱이나 퀵송 슬롯 1~8에 놓으세요.");
      } else dt.dropEffect = "none";
      return;
    }
    if (target.matches(".quick-slot-btn")) {
      const slotIdx = Number(target.dataset.quickSlot);
      if (!drop) {
        const allowed = Boolean(internal);
        target.classList.toggle("drag-over", allowed);
        dt.dropEffect = allowed ? "copy" : "none";
        return;
      }
      const track = internal && dt.getData(TRACK_DRAG) === String(draggingSong.track.id) ? draggingSong.track : null;
      clearTrackDrag();
      if (!track) return showToast("라이브러리 목록에서 곡을 끌어 놓아 등록하세요.");
      mutateQuickTracks({
        action: "setSlot",
        slot: slotIdx,
        trackId: track.id,
        path: track.fullPath || "",
        label: (track.title || track.name || "").slice(0, 28),
        startSec: 0,
      }).then((ok) => {
        if (ok) showToast(`퀵송 ${slotIdx + 1}번 등록: ${track.title || track.name}`);
      });
      return;
    }
    const id = target.matches("#deckPanelA, #btnLoadSelectedA, .load-a-btn") ? "A" : "B";
    const playing = engine.getDeck(id).isPlaying;
    if (!drop) {
      const allowed = Boolean(files || internal);
      if (files || internal) document.body.classList.add("track-dragging");
      if (playing && allowed && !target.classList.contains("drop-replace"))
        showHwHud("덱 " + id + " · 여기에 놓으면 새 곡으로 교체 재생", true);
      target.classList.toggle("drag-over", allowed);
      target.classList.toggle("drop-replace", playing && allowed);
      dt.dropEffect = allowed ? "copy" : "none";
      return;
    }
    const track = internal && dt.getData(TRACK_DRAG) === String(draggingSong.track.id) ? draggingSong.track : null;
    clearTrackDrag();
    if (track) return loadServerTrackToDeck(track, id);
    if (dt.files.length > 1) return showToast("덱에는 한 번에 한 곡씩 놓으세요.");
    const file = dt.files[0];
    if (!file?.size || dt.items[0]?.webkitGetAsEntry?.()?.isDirectory ||
        !/\.(mp3|wav|m4a|aac|ogg|flac|webm|opus|mp4|mov|m4v)$/i.test(file.name)) {
      return showToast("목록의 곡이나 탐색기의 음악·영상 파일을 놓으세요.");
    }
    loadLocalFileToDeck(file, id);
  };
  document.addEventListener("dragenter", handle);
  document.addEventListener("dragover", handle);
  document.addEventListener("drop", handle);
  document.addEventListener("dragend", clearTrackDrag);
  document.addEventListener("dragleave", (event) => {
    if (event.relatedTarget) return;
    highlightedDrop?.classList.remove("drag-over", "drop-replace");
    highlightedDrop = null;
    document.body.classList.remove("track-dragging");
  });
}

// ==================== HARMONIC/BPM SMART MATCH & ROW-RECYCLED VIRTUAL TABLE ====================
function parseCamelot(raw) {
  if (!raw) return null;
  const m = String(raw).match(/(\d{1,2})([AB])/i);
  if (!m) return null;
  const num = Number(m[1]);
  const letter = m[2].toUpperCase();
  if (num < 1 || num > 12) return null;
  return { num, letter };
}

function isCamelotCompatible(a, b) {
  if (!a || !b) return true;
  if (a.num === b.num) return true; // Same key or relative major/minor (A <-> B)
  if (a.letter !== b.letter) return false;
  const diff = (a.num - b.num + 12) % 12;
  return diff === 1 || diff === 11;
}

function getMasterMatchRef() {
  const primaryId = getPrimaryActiveDeckId();
  const deck = engine.getDeck(primaryId);
  if (!deck?.buffer) return null;
  const bpm = deck.getEffectiveBpm ? deck.getEffectiveBpm() : deck.baseBpm;
  const keyLabel = deck.getEffectiveKey ? deck.getEffectiveKey()?.label : deck.musicalKey?.label;
  return { bpm: bpm > 0 ? bpm : 0, camelot: parseCamelot(keyLabel), trackId: deck.track?.id || "" };
}

function isTrackSmartMatch(track, ref) {
  if (!ref || !track || track.isFolder || track.id === ref.trackId) return false;
  const tb = Number(track.bpm) || 0;
  if (!tb || !ref.bpm) return false;
  const ratios = [tb / ref.bpm, (tb * 2) / ref.bpm, (tb * 0.5) / ref.bpm];
  const bpmOk = ratios.some((r) => Math.abs(r - 1) <= 0.06);
  if (!bpmOk) return false;
  const tc = parseCamelot(track.key);
  if (ref.camelot && tc) return isCamelotCompatible(ref.camelot, tc);
  return true;
}

function showLoadedDecks(row, track) {
  const id = track?.id;
  row.classList.toggle("loaded-a", !!id && id === engine.deckA.track?.id);
  row.classList.toggle("loaded-b", !!id && id === engine.deckB.track?.id);
}

let libRowHeight = 30;
let libHeadHeight = 25;
let libWrapHeight = 300;
const LIB_OVERSCAN = 10;
let libStart = 0;
let libEnd = 0;
let libPool = [];
let libTopSpacer = null;
let libBottomSpacer = null;
let libEmptyRow = null;
let libDelegationWired = false;
let cachedLibVisibleCols = 0;
let libRowHeightMeasured = false;

function invalidateLibMetrics() {
  cachedLibVisibleCols = 0;
  libRowHeightMeasured = false;
}

function measureLibRowHeight(force = false) {
  if (libRowHeightMeasured && !force) return;
  const isAndroid = state.isAndroid || document.body.classList.contains("android-app");
  const firstRow = $("libraryTbody")?.querySelector("tr[data-idx]:not([hidden])");
  if (firstRow) {
    const h = Math.round(firstRow.getBoundingClientRect().height);
    if (h >= 22 && h <= 64) {
      libRowHeight = h;
      libRowHeightMeasured = true;
    } else if (isAndroid) {
      libRowHeight = 30;
      libRowHeightMeasured = true;
    }
  } else if (isAndroid) {
    libRowHeight = 30;
    libRowHeightMeasured = true;
  }
  const wrap = $("libraryListWrap");
  if (wrap) {
    const ch = wrap.clientHeight;
    if (ch > 0) libWrapHeight = ch;
    const th = wrap.querySelector("thead")?.getBoundingClientRect().height;
    if (th > 0) libHeadHeight = Math.round(th);
  }
}

function createPooledLibraryRow() {
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><button type="button" class="row-preview-btn" title="미리듣기">▶</button></td>
    <td>
      <div class="track-cell-main">
        <img class="track-cover-mini" src="" alt="" loading="lazy" hidden>
        <span class="track-cover-badge">AUD</span>
        <div class="track-text-stack">
          <span class="track-title-line"></span>
          <span class="row-tag-pill harmonic-match-badge" hidden>MATCH</span>
          <span class="row-tag-pill played-badge" hidden>재생됨</span>
          <span class="row-tag-pill mc-memo-chip" hidden></span>
          <span class="row-mood-tags" hidden></span>
          <span class="track-sub-line" hidden></span>
        </div>
      </div>
    </td>
    <td class="mono-cell"></td>
    <td class="mono-cell"></td>
    <td class="mono-cell"></td>
    <td class="mono-cell"></td>
    <td class="mono-cell"></td>
    <td>
      <div class="row-load-btns">
        ${state.isAndroid ? '<button type="button" class="cs-row-menu" aria-label="곡 메뉴">⋯</button>' : ''}
        <button type="button" class="row-quick-btn" title="퀵송 1~8 슬롯에 바로 배정">퀵</button>
        <button type="button" class="row-fav-btn" title="즐겨찾기 추가/해제">즐겨</button>
        <button type="button" class="load-a-btn">${state.isAndroid ? "A 로드" : "A"}</button>
        <button type="button" class="load-b-btn">${state.isAndroid ? "B 로드" : "B"}</button>
      </div>
      <button type="button" class="hdr-mini-btn folder-open-btn" hidden>열기</button>
    </td>
  `;
  const img = qs(".track-cover-mini", tr);
  const badge = qs(".track-cover-badge", tr);
  img.draggable = false;
  img.addEventListener("error", () => {
    img.hidden = true;
    badge.hidden = false;
  });
  return {
    tr,
    previewBtn: qs(".row-preview-btn", tr),
    coverImg: img,
    coverBadge: badge,
    titleLine: qs(".track-title-line", tr),
    matchTag: qs(".harmonic-match-badge", tr),
    playedTag: qs(".played-badge", tr),
    memoTag: qs(".mc-memo-chip", tr),
    moodTagsEl: qs(".row-mood-tags", tr),
    moodSig: "",
    subLine: qs(".track-sub-line", tr),
    artistCell: tr.children[2],
    bpmCell: tr.children[3],
    keyCell: tr.children[4],
    durCell: tr.children[5],
    fmtCell: tr.children[6],
    loadWrap: qs(".row-load-btns", tr),
    favBtn: qs(".row-fav-btn", tr),
    folderOpenBtn: qs(".folder-open-btn", tr),
    coverSrc: "",
  };
}

function wireLibraryDelegation() {
  if (libDelegationWired) return;
  const tbody = $("libraryTbody");
  if (!tbody) return;
  libDelegationWired = true;

  tbody.addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-idx]");
    if (!tr) return;
    const idx = Number(tr.dataset.idx);
    const t = state.studioRows[idx];
    if (!t) return;

    if (t.isFolder) {
      if (e.target.closest(".folder-enter-mini, .folder-open-btn")) {
        e.stopPropagation();
        if (t.folderStart) return enterCurrentFolderList();
        return openPcFolder(t.path, { goingUp: t.isParentUp });
      }
      selectStudioRow(idx, false);
      return;
    }

    if (e.target.closest(".row-preview-btn")) {
      e.stopPropagation();
      return togglePreviewTrack(t);
    }
    if (e.target.closest(".row-quick-btn")) {
      e.stopPropagation();
      openQuickAssignRowPopover(t, e.target.closest(".row-quick-btn"));
      return;
    }
    if (e.target.closest(".row-fav-btn")) {
      e.stopPropagation();
      mutateQuickTracks({
        action: "toggleFavorite",
        trackId: t.id,
        path: t.fullPath || "",
        label: t.title || t.name || "",
      }).then((res) => {
        if (res) showToast(res.favorited ? `즐겨찾기 추가: ${t.title}` : `즐겨찾기 해제: ${t.title}`);
      });
      return;
    }
    if (e.target.closest(".load-a-btn")) {
      e.stopPropagation();
      return loadServerTrackToDeck(t, "A", beginDeckLoad("A", null, { bypassLock: e.shiftKey }));
    }
    if (e.target.closest(".load-b-btn")) {
      e.stopPropagation();
      return loadServerTrackToDeck(t, "B", beginDeckLoad("B", null, { bypassLock: e.shiftKey }));
    }
    selectStudioRow(idx, false);
  });

  tbody.addEventListener("dblclick", (e) => {
    const tr = e.target.closest("tr[data-idx]");
    if (!tr) return;
    const idx = Number(tr.dataset.idx);
    const t = state.studioRows[idx];
    if (!t) return;
    if (t.isFolder) {
      if (t.folderStart) return enterCurrentFolderList();
      return openPcFolder(t.path, { goingUp: t.isParentUp });
    }
    selectStudioRow(idx, false);
    loadCurrentSelectionToDeck(state.browseTargetDeck, true);
  });

  tbody.addEventListener("dragstart", (e) => {
    const tr = e.target.closest("tr[data-idx]");
    if (!tr || !e.dataTransfer) return;
    const t = state.studioRows[Number(tr.dataset.idx)];
    if (!t || t.isFolder || !t.url) { e.preventDefault(); return; }
    draggingSong = { row: tr, track: t };
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData(TRACK_DRAG, String(t.id));
    tr.classList.add("drag-source");
    document.body.classList.add("track-dragging");
    showHwHud("A 또는 B 덱에 놓으세요", true);
  });
}

function patchPooledRow(slot, t, idx, matchRef) {
  const tr = slot.tr;
  tr.hidden = false;
  tr.dataset.idx = String(idx);
  tr.setAttribute("aria-rowindex", String(idx + 2));

  if (t.isFolder) {
    tr.draggable = false;
    tr.title = "";
    delete tr.dataset.sleeve;
    tr.className = "folder-list-row" + (t.isParentUp ? " parent-up-row" : "") + (idx === state.selectedIndex ? " selected" : "");
    const hasMusic = t.audioCount > 0;
    const badgeCls = t.folderStart ? "is-current" : t.isParentUp ? "is-up" : t.kind === "drive" ? "is-drive" : hasMusic ? "is-dir-music" : "is-dir";
    const badgeTxt = t.folderStart ? "DIR" : t.isParentUp ? "UP" : t.kind === "drive" ? "PC" : "DIR";
    const metaSummary = t.isParentUp
      ? (t.folderStart ? "현재 폴더" : "길게 눌러 이동")
      : t.kind === "drive"
        ? t.dirCount > 0 ? `드라이브 ${t.dirCount}개` : "로컬 드라이브"
        : [t.audioCount > 0 ? `음원 ${t.audioCount}곡` : "", t.dirCount > 0 ? `하위 ${t.dirCount}폴더` : ""].filter(Boolean).join(" · ") || "폴더";

    slot.previewBtn.className = "row-preview-btn folder-enter-mini";
    delete slot.previewBtn.dataset.previewId;
    slot.previewBtn.textContent = t.folderStart ? "↓" : t.isParentUp ? "↑" : ">";
    slot.previewBtn.title = t.isParentUp ? (t.folderStart ? "폴더 안 첫 항목으로 이동" : "상위로 이동") : "폴더 열기";

    slot.coverImg.hidden = true;
    slot.coverBadge.hidden = false;
    slot.coverBadge.className = `track-cover-badge ${badgeCls}`;
    slot.coverBadge.textContent = badgeTxt;

    slot.titleLine.className = "track-title-line folder-title-line";
    slot.titleLine.textContent = t.name;
    slot.titleLine.title = t.name || "";
    slot.matchTag.hidden = true;
    slot.playedTag.hidden = true;
    slot.memoTag.hidden = true;
    if (t.subLabel) {
      slot.subLine.hidden = false;
      slot.subLine.textContent = t.subLabel;
    } else {
      slot.subLine.hidden = true;
    }
    slot.artistCell.textContent = metaSummary;
    slot.bpmCell.textContent = "-";
    slot.keyCell.textContent = "-";
    slot.durCell.textContent = "-";
    slot.fmtCell.textContent = t.kind === "drive" ? "DRIVE" : "FOLDER";
    slot.loadWrap.hidden = true;
    slot.folderOpenBtn.hidden = false;
    slot.folderOpenBtn.textContent = t.folderStart ? "첫 항목 ↓" : t.isParentUp ? "상위 ↑" : "열기 ›";
    return;
  }

  tr.draggable = Boolean(t.url);
  tr.title = t.url ? "곡을 A 또는 B 덱이나 LOAD 버튼으로 끌어 놓으세요." : "";
  const isPlayed = state.playedTrackIds.has(t.id);
  const isMatch = state.harmonicHighlight && isTrackSmartMatch(t, matchRef);
  let cls = idx === state.selectedIndex ? "selected" : "";
  if (t.id && t.id === engine.deckA.track?.id) cls += (cls ? " " : "") + "loaded-a";
  if (t.id && t.id === engine.deckB.track?.id) cls += (cls ? " " : "") + "loaded-b";
  if (isPlayed) cls += (cls ? " " : "") + "is-played";
  if (isMatch) cls += (cls ? " " : "") + "harmonic-match";
  tr.className = cls;

  const name = t.name || t.title || "";
  tr.dataset.sleeve = String((name.length + (name.charCodeAt(0) || 0) + (name.charCodeAt(3) || 0)) % 6);

  const isPrevPlaying = state.previewTrackId === t.id && !previewAudio.paused;
  slot.previewBtn.className = "row-preview-btn" + (isPrevPlaying ? " playing" : "");
  slot.previewBtn.dataset.previewId = t.id || "";
  slot.previewBtn.textContent = isPrevPlaying ? "■" : "▶";
  slot.previewBtn.title = "미리듣기";

  if (t.coverUrl) {
    slot.coverBadge.hidden = true;
    slot.coverImg.hidden = false;
    if (slot.coverSrc !== t.coverUrl) {
      slot.coverSrc = t.coverUrl;
      slot.coverImg.src = t.coverUrl;
    }
  } else {
    slot.coverImg.hidden = true;
    slot.coverBadge.hidden = false;
    slot.coverBadge.className = `track-cover-badge${t.hasVideo ? " is-video" : ""}`;
    slot.coverBadge.textContent = t.hasVideo ? "MV" : t.ext || "AUD";
  }

  slot.titleLine.className = "track-title-line";
  slot.titleLine.textContent = t.title;
  slot.titleLine.title = t.title || t.name || "";
  slot.matchTag.hidden = !isMatch;
  slot.playedTag.hidden = !isPlayed;
  if (t.note) {
    slot.memoTag.hidden = false;
    slot.memoTag.textContent = t.note;
    slot.memoTag.title = t.note;
  } else {
    slot.memoTag.hidden = true;
  }
  const tagsArr = Array.isArray(t.tags) ? t.tags : [];
  const moodSig = tagsArr.slice(0, 3).join("|");
  if (slot.moodTagsEl) {
    if (moodSig !== slot.moodSig) {
      slot.moodSig = moodSig;
      slot.moodTagsEl.innerHTML = "";
      tagsArr.slice(0, 3).forEach((tg) => {
        const sp = document.createElement("span");
        sp.className = "row-tag-pill row-mood-pill";
        sp.textContent = `#${tg}`;
        slot.moodTagsEl.appendChild(sp);
      });
    }
    slot.moodTagsEl.hidden = !tagsArr.length;
  }
  const subFile = t.name && !t.name.toLowerCase().startsWith((t.title || "").toLowerCase()) ? t.name : "";
  if (subFile) {
    slot.subLine.hidden = false;
    slot.subLine.textContent = subFile;
  } else {
    slot.subLine.hidden = true;
  }

  slot.artistCell.textContent = t.artist || "-";
  slot.bpmCell.textContent = t.bpm > 0 ? t.bpm.toFixed(1) : "-";
  slot.keyCell.textContent = t.key || "-";
  slot.durCell.textContent = t.durationText || "--:--";
  slot.fmtCell.textContent = `${t.hasVideo ? "MV " : ""}${t.ext || ""}${t.sizeText ? " · " + t.sizeText : ""}`;
  if (slot.favBtn) {
    const fav = isTrackFavorited(t);
    slot.favBtn.classList.toggle("is-fav", fav);
    slot.favBtn.setAttribute("aria-pressed", String(fav));
  }
  slot.loadWrap.hidden = false;
  slot.folderOpenBtn.hidden = true;
}

function getLibVisibleColCount(tbody) {
  if (cachedLibVisibleCols > 0) return cachedLibVisibleCols;
  const ths = tbody?.closest("table")?.querySelectorAll("thead th");
  if (ths && ths.length) {
    let n = 0;
    for (const th of ths) {
      if (getComputedStyle(th).display !== "none") n++;
    }
    if (n > 0) {
      cachedLibVisibleCols = n;
      return n;
    }
  }
  return state.isAndroid ? 5 : 8;
}

function ensureLibPoolDom(tbody, needed) {
  wireLibraryDelegation();
  const colSpan = getLibVisibleColCount(tbody);
  if (!libTopSpacer) {
    libTopSpacer = document.createElement("tr");
    libTopSpacer.className = "lib-spacer";
    libTopSpacer.setAttribute("aria-hidden", "true");
    libTopSpacer.insertCell().colSpan = colSpan;
    libBottomSpacer = document.createElement("tr");
    libBottomSpacer.className = "lib-spacer";
    libBottomSpacer.setAttribute("aria-hidden", "true");
    libBottomSpacer.insertCell().colSpan = colSpan;
    libEmptyRow = document.createElement("tr");
    const c = libEmptyRow.insertCell();
    c.colSpan = colSpan;
    c.className = "empty-msg";
  } else {
    if (libTopSpacer.firstChild.colSpan !== colSpan) libTopSpacer.firstChild.colSpan = colSpan;
    if (libBottomSpacer.firstChild.colSpan !== colSpan) libBottomSpacer.firstChild.colSpan = colSpan;
    if (libEmptyRow.firstChild.colSpan !== colSpan) libEmptyRow.firstChild.colSpan = colSpan;
  }
  if (tbody.firstChild !== libTopSpacer) {
    tbody.replaceChildren(libTopSpacer, libEmptyRow, ...libPool.map((p) => p.tr), libBottomSpacer);
  }
  while (libPool.length < needed) {
    const slot = createPooledLibraryRow();
    libPool.push(slot);
    tbody.insertBefore(slot.tr, libBottomSpacer);
  }
}

function refreshLibraryWindow() {
  if (state.viewMode !== "studio" || state.studioRows.length <= 45) return;
  const wrap = $("libraryListWrap");
  if (!wrap) return;
  const top = Math.floor(wrap.scrollTop / libRowHeight);
  const bottom = top + Math.ceil((libWrapHeight || wrap.clientHeight || 300) / libRowHeight) + 1;
  if ((top < libStart + 4 && libStart > 0) || (bottom > libEnd - 4 && libEnd < state.studioRows.length)) {
    renderStudioLibrary();
  }
}

function renderStudioLibrary() {
  const tbody = $("libraryTbody");
  if (!tbody || state.viewMode !== "studio") return;
  const total = state.studioRows.length;
  if (!total) {
    libStart = libEnd = 0;
    ensureLibPoolDom(tbody, 0);
    libTopSpacer.hidden = true;
    libBottomSpacer.hidden = true;
    libEmptyRow.hidden = false;
    libEmptyRow.firstChild.textContent =
      state.folderMode === "dir"
        ? "이 폴더는 비어 있습니다. 왼쪽에서 다른 폴더나 드라이브를 선택하세요."
        : "스캔된 음원이 없습니다. 왼쪽 PC 드라이브에서 폴더를 열거나 좌측 [유튜브] 버튼을 눌러 검색하세요.";
    for (let i = 0; i < libPool.length; i++) libPool[i].tr.hidden = true;
    tbody.closest("table")?.setAttribute("aria-rowcount", "1");
    return;
  }

  const wrap = $("libraryListWrap");
  const viewH = libWrapHeight || wrap?.clientHeight || 320;
  const visible = Math.max(10, Math.ceil(viewH / libRowHeight) + 1);
  const virtual = total > 45;
  const scrollTop = wrap ? wrap.scrollTop : 0;
  const top = Math.min(Math.max(0, total - visible), Math.floor(scrollTop / libRowHeight));
  libStart = virtual ? Math.max(0, top - LIB_OVERSCAN) : 0;
  libEnd = virtual ? Math.min(total, top + visible + LIB_OVERSCAN) : total;
  const count = libEnd - libStart;

  ensureLibPoolDom(tbody, count);
  tbody.style.setProperty("--lib-row-height", libRowHeight + "px");
  libEmptyRow.hidden = true;

  libTopSpacer.hidden = libStart === 0;
  if (libStart > 0) libTopSpacer.firstChild.style.height = (libStart * libRowHeight) + "px";

  const matchRef = state.harmonicHighlight ? getMasterMatchRef() : null;
  for (let i = 0; i < count; i++) {
    const idx = libStart + i;
    patchPooledRow(libPool[i], state.studioRows[idx], idx, matchRef);
  }
  for (let i = count; i < libPool.length; i++) {
    libPool[i].tr.hidden = true;
    delete libPool[i].tr.dataset.idx;
  }

  const tail = total - libEnd;
  libBottomSpacer.hidden = tail <= 0;
  if (tail > 0) libBottomSpacer.firstChild.style.height = (tail * libRowHeight) + "px";
  tbody.closest("table")?.setAttribute("aria-rowcount", String(total + 1));
}

function loadMobileTrackToDeck(track, deckId) {
  if (!track) return;
  const id = deckId === "B" ? "B" : "A";
  state.selectedMobileTrack = track;
  if (state.isAndroid || state.viewMode === "solo") {
    let p;
    if (track.file) {
      p = loadLocalFileToDeck(track.file, id);
    } else {
      const req = beginDeckLoad(id, null, { bypassLock: false });
      if (!req) return;
      p = loadServerTrackToDeck(track, id, req);
    }
    Promise.resolve(p).then((ok) => {
      if (ok !== false) {
        showToast(`Deck ${id} 로드 완료: ${track.title || track.name || ""}`);
        renderMobileLibrary();
      }
    });
  } else {
    sendRemoteCmd("loadTrackId", { deck: id, trackId: track.id, track });
    showToast(`PC Deck ${id} 로드 요청: ${track.title || track.name || ""}`);
  }
}

function renderMobileLibrary() {
  const list = $("mTrackList");
  if (!list) return;
  const items = state.filteredTracks;
  if (!items.length) {
    list.innerHTML = `<div class="m-mode-hint">${state.viewMode === "solo" && !state.isAndroid ? "상단 [폰 음원]으로 파일을 열거나 하단 [유튜브] 탭을 이용하세요." : "이 폴더에 음원이 없습니다. 위 드라이브/폴더 칩을 선택하세요."}</div>`;
    return;
  }
  const idA = engine.deckA.track?.id || null;
  const idB = engine.deckB.track?.id || null;
  const frag = document.createDocumentFragment();
  items.slice(0, 140).forEach((t) => {
    const isPrevPlaying = state.previewTrackId === t.id && !previewAudio.paused;
    const row = document.createElement("div");
    row.className = "m-track-item"
      + (state.selectedMobileTrack?.id === t.id ? " is-selected" : "")
      + (idA && t.id === idA ? " loaded-a" : "")
      + (idB && t.id === idB ? " loaded-b" : "");
    const metaBits = [t.artist || t.folder || "로컬", t.durationText && t.durationText !== "--:--" ? t.durationText : "", t.bpm > 0 ? `${t.bpm} BPM` : "", t.ext || ""].filter(Boolean);
    row.innerHTML = `
      ${t.coverUrl ? `<img class="track-cover-mini" src="${t.coverUrl}" alt="" loading="lazy">` : `<span class="track-cover-badge">${t.ext || "AUD"}</span>`}
      <div class="m-track-info"><div class="m-track-title"></div><div class="m-track-sub"></div></div>
      <div class="m-track-actions">
        <button type="button" class="m-load-btn row-preview-btn ${isPrevPlaying ? "playing" : ""}" data-preview-id="${t.id}">${isPrevPlaying ? "■" : "▶"}</button>
        <button type="button" class="m-load-btn load-a-btn">A 로드</button>
        <button type="button" class="m-load-btn load-b-btn">B 로드</button>
      </div>
    `;
    qs(".m-track-title", row).textContent = t.title;
    qs(".m-track-sub", row).textContent = metaBits.join(" · ");
    row.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      state.selectedMobileTrack = t;
      qsa("#mTrackList .m-track-item.is-selected").forEach((el) => el.classList.remove("is-selected"));
      row.classList.add("is-selected");
    });
    qs(".row-preview-btn", row).addEventListener("click", (e) => { e.stopPropagation(); togglePreviewTrack(t); });
    qs(".load-a-btn", row).addEventListener("click", (e) => { e.stopPropagation(); loadMobileTrackToDeck(t, "A"); });
    qs(".load-b-btn", row).addEventListener("click", (e) => { e.stopPropagation(); loadMobileTrackToDeck(t, "B"); });
    frag.appendChild(row);
  });
  list.innerHTML = "";
  list.appendChild(frag);
}

// ==================== MIDI HANDLERS ====================
const midiFxNames = { echo: "핑퐁 에코", reverb: "홀 리버브", flanger: "제트", gate: "더블 컷",
  hpfSweep: "저음 컷", lpfDive: "고음 컷", roll: "가속 롤", brake: "브레이크", allOff: "전체 취소" };
const midiPadHints = { CUE: "핫큐 · SHIFT 삭제", FX: "7 가속 롤 · 8 전체 취소", SAMPLER: "효과음", LOOP: "1/16~8박 반복" };

function resolveShiftTargetDeck(deckArg, preferredDeck = "A") {
  const hasTrack = (d) => Boolean(d && (d.buffer || d.mix));
  if (deckArg === "A" || deckArg === "B") {
    const primary = engine.getDeck(deckArg);
    const otherId = deckArg === "A" ? "B" : "A";
    const other = engine.getDeck(otherId);
    if (primary.isPlaying) return deckArg;
    if (other.isPlaying) return otherId;
    if (hasTrack(primary)) return deckArg;
    if (hasTrack(other)) return otherId;
    return deckArg;
  }
  if (engine.deckA.isPlaying || engine.deckB.isPlaying) {
    return getPrimaryActiveDeckId();
  }
  const pref = preferredDeck === "B" ? "B" : "A";
  const alt = pref === "A" ? "B" : "A";
  if (hasTrack(engine.getDeck(pref))) return pref;
  if (hasTrack(engine.getDeck(alt))) return alt;
  return pref;
}

function handleMidiAction(act) {
  switch (act.type) {
    case "browseMove": {
      if (midi.shiftA || midi.shiftB) consoleHud?.flashControl("조그 선곡 모드", act.delta > 0 ? "다음 항목" : "이전 항목", 0.5, "#22d3ee");
      return moveLibrarySelection(act.delta);
    }
    case "browsePush": return handleBrowsePushAction(false);
    case "browsePushLong": return handleBrowsePushAction(true);
    case "toggleBrowseFocus":
      setBrowseFocus(state.browseFocus === "folders" ? "tracks" : "folders", true);
      break;
    case "folderUp": {
      if (state.activeDockTab !== "tabLocal") setBrowseFocus("folders", true);
      else goUpFolder();
      break;
    }
    case "toggleBrowseTarget":
      setBrowseTargetDeck(state.browseTargetDeck === "A" ? "B" : "A", true);
      break;
    case "loadSelected":
      if (state.browseFocus === "folders") {
        handleBrowsePushAction(false);
      } else {
        // A named hardware LOAD key always keeps the chosen deck selected.
        const bypassLock = Boolean(act.force || midi.shiftA || midi.shiftB);
        setBrowseTargetDeck(act.deck, false);
        showHwHud((bypassLock ? "강제 LOAD -> 덱 " : "LOAD -> 덱 ") + act.deck, true);
        loadCurrentSelectionToDeck(act.deck, false, bypassLock);
      }
      break;
    case "smoothFadeOut": {
      if (act.deck && act.deck !== "all") {
        const targetId = act.deck === "active" ? resolveShiftTargetDeck("active", act.preferredDeck) : act.deck;
        triggerSmoothFadeOut(targetId);
      } else {
        triggerSmoothFadeOut("all");
      }
      break;
    }
    case "toggleAutoDj":
      state.autoNext.enabled = !state.autoNext.enabled;
      syncAutoNextSettingsUI();
      saveSettingsToServer({ autoNext: state.autoNext });
      showHwHud(state.autoNext.enabled ? "자동넘김 ON" : "자동넘김 OFF", true);
      break;
    case "toggleTalkover": toggleTalkover(); break;
    case "setTalkover": toggleTalkover(Boolean(act.active)); break;
    case "toggleLoadLock":
      setLoadLock(!state.loadLock, true);
      showHwHud(state.loadLock ? "안전 잠금 ON" : "안전 잠금 OFF", true);
      break;
    case "toggleStemMashup": toggleStemMashupAction(); break;
    case "stemMode": {
      const targetId = resolveShiftTargetDeck(act.deck, act.preferredDeck);
      const d = engine.getDeck(targetId);
      d.setStemMode(act.mode || "full");
      const sMap = { full: "원곡", vocal: "보컬만", inst: "노래방", bass: "베이스" };
      showHwHud(`${targetId} · 파트: ${sMap[act.mode] || act.mode}`, true);
      break;
    }
    case "echoFreeze": {
      const targetId = resolveShiftTargetDeck(act.deck, act.preferredDeck);
      const ok = engine.getDeck(targetId).triggerEchoFreeze();
      showHwHud(ok ? `${targetId} · 에코종료` : "재생 중인 곡이 없습니다", true);
      break;
    }
    case "backspin": {
      const targetId = resolveShiftTargetDeck(act.deck, act.preferredDeck);
      const ok = engine.getDeck(targetId).triggerBackspin();
      if (ok) {
        lastEdgeDropTs = performance.now();
        consoleHud?.fxBurst?.trigger?.("drop", { color: "#f59e0b", label: "백스핀!" });
        showHwHud(`${targetId} · 백스핀`, true);
      } else {
        showHwHud("재생 중인 곡이 없습니다", true);
      }
      break;
    }
    case "halftime": {
      if (act.active) {
        const targetId = resolveShiftTargetDeck(act.deck, act.preferredDeck);
        state._shiftHalftimeDeck = targetId;
        engine.getDeck(targetId).setHalftime(true);
        showHwHud(`${targetId} · 슬로모 ON`, true);
      } else {
        const targetId = state._shiftHalftimeDeck;
        state._shiftHalftimeDeck = null;
        if (targetId) {
          engine.getDeck(targetId).setHalftime(false);
          showHwHud(`${targetId} · 슬로모 OFF`, true);
        } else {
          engine.deckA.setHalftime(false);
          engine.deckB.setHalftime(false);
          showHwHud("슬로모 OFF", true);
        }
      }
      break;
    }
    case "drumrollHold":
      if (act.active) {
        performancePads.startDrumrollHold(getPrimaryActiveDeckId());
        showHwHud("두구두구 드럼롤 홀드...", true);
      } else {
        lastEdgeDropTs = performance.now();
        performancePads.releaseDrumrollFanfare(getPrimaryActiveDeckId());
        consoleHud?.fxBurst?.trigger?.("celebrate", { color: "#f472b6", label: "팡파레!" });
        eventModes?.standbyVj?.triggerCelebration?.("celebrate", "팡파레!");
        showHwHud("팡파레 + 함성 폭발!", true);
      }
      break;
    case "quizRandom":
      if (!eventModes?.quiz?.getState?.()?.active) eventModes?.quiz?.toggle?.(true);
      state._toggleEventDrawer?.(true, "evPaneQuiz");
      eventModes?.quiz?.pickRandom?.();
      state._syncQuizToggleBtn?.();
      showHwHud("노래맞추기 · 랜덤 출제", true);
      break;
    case "quizSnippet":
      eventModes?.quiz?.playSnippet?.(Number(act.seconds || 3));
      showHwHud(`노래맞추기 · ${act.seconds || 3}초 듣기`, true);
      break;
    case "quizDing":
      eventModes?.quiz?.playDingDong?.();
      showHwHud("노래맞추기 · 딩동댕!", true);
      break;
    case "quizBuzz":
      eventModes?.quiz?.playBuzzer?.();
      showHwHud("노래맞추기 · 땡!", true);
      break;
    case "quizReveal":
      eventModes?.quiz?.revealAnswer?.();
      consoleHud?.fxBurst?.trigger?.("celebrate", { color: "#fbbf24", label: "정답 공개!" });
      showHwHud("노래맞추기 · 정답 공개", true);
      break;
    case "toggleRoulette": {
      const on = eventModes?.roulette?.toggle?.();
      if (on) state._toggleEventDrawer?.(true, "evPaneRoulette");
      showHwHud(on ? "조그 룰렛 ON (조그로 돌리기)" : "조그 룰렛 OFF", true);
      break;
    }
    case "jumpHighlight": {
      const targetId = resolveShiftTargetDeck(act.deck, act.preferredDeck);
      const d = engine.getDeck(targetId);
      if (d?.jumpToHighlight?.()) {
        showHwHud(`${targetId} · 하이라이트 (${fmtTime(d.getHighlightTime?.() || d.getCurrentTime())})`, true);
      } else {
        showHwHud("재생할 곡이 없습니다", true);
      }
      break;
    }
    case "seekStart": {
      const targetId = resolveShiftTargetDeck(act.deck, act.preferredDeck);
      if(videoDeck?.owns(targetId))return videoDeck.seek(0);
      engine.getDeck(targetId)?.seek?.(0);
      showHwHud(`${targetId} · 처음으로 (00:00)`, true);
      break;
    }
    case "proTransition":
      runProTransition(act.style || "echoDrop", act.deck || null);
      break;
    case "captureLiveLoop":
      handleLiveLoopAction(false);
      break;
    case "cycleScratchGate":
      cycleScratchGateAction();
      break;
    case "toggleDanceBattle": {
      const running = Boolean(eventModes?.danceBattle?.getState?.()?.active);
      if (running) {
        eventModes?.danceBattle?.stop?.();
        showHwHud("댄스배틀 종료", true);
      } else {
        state._toggleEventDrawer?.(true, "evPaneBattle");
        eventModes?.danceBattle?.start?.(30);
        showHwHud("30초 댄스배틀 시작", true);
      }
      break;
    }
    case "toggleTimeBomb": {
      const on = eventModes?.timeBomb?.toggle?.();
      if (on) state._toggleEventDrawer?.(true, "evPaneParty");
      showHwHud(on ? "시한폭탄 타이머 시작" : "시한폭탄 중지", true);
      break;
    }
    case "toggleScoreboard": {
      const on = eventModes?.scoreboard?.toggleTvOverlay?.();
      if (on) state._toggleEventDrawer?.(true, "evPaneParty");
      showHwHud(on ? "팀 점수판 TV 표시 ON" : "팀 점수판 TV 표시 OFF", true);
      break;
    }
    case "loopEncTurn": {
      const d = engine.getDeck(act.deck);
      if (!hasDeckAudio(d)) break;
      const step = act.delta > 0 ? 1 : -1;
      if (d.loopActive) {
        d.halveOrDoubleLoop(step > 0 ? 2 : 0.5);
        showHwHud(`${act.deck} · 루프 길이 ${d.loopBeats}박`, true);
      } else {
        const target = Math.max(0, Math.min(Math.max(0, d.duration - 0.01), d.getCurrentTime() + step * 10));
        d.seek(target);
        showHwHud(`${act.deck} · ${step > 0 ? "+10초" : "-10초"} (${fmtTime(target)})`, true);
      }
      break;
    }
    case "jumpSection": {
      const d = engine.getDeck(act.deck);
      const ok = d?.jumpToSection?.(act.delta > 0 ? 1 : -1);
      if (ok) {
        const cur = d.getCurrentTime();
        const secs = d.getStructureMap?.() || [];
        const hit = secs.find((s) => cur >= s.startSec - 0.25 && cur < s.endSec) || secs[0];
        showHwHud(`${act.deck} · 구간 점프 -> ${hit?.label || fmtTime(cur)} (${fmtTime(cur)})`, true);
      }
      break;
    }
    case "shiftSamplerEnc": {
      const step = act.delta > 0 ? 1 : -1;
      const sbActive = Boolean(eventModes?.scoreboard?.isTvVisible?.())
        || (!$("eventDrawer")?.hidden && $("evPaneParty")?.classList.contains("active"));
      if (sbActive && eventModes?.scoreboard?.addScore) {
        const teamIdx = act.deck === "B" ? 1 : 0;
        eventModes.scoreboard.addScore(teamIdx, step * 10);
        showHwHud(`${teamIdx === 0 ? "A팀" : "B팀"} 점수 ${step > 0 ? "+10" : "-10"}`, true);
      } else {
        cycleSoundboardBank(step);
      }
      break;
    }
    case "beatJump": {
      engine.getDeck(act.deck).beatJump(Number(act.beats || 4));
      showHwHud(`${act.deck} · ${act.beats > 0 ? "+" : ""}${act.beats}박 퀵스킵`, true);
      break;
    }
    case "playPause": manualTransport(engine.getDeck(act.deck)); break;
    case "stop": manualTransport(engine.getDeck(act.deck),true); break;
    case "cuePress": if(videoDeck?.owns(act.deck))return videoDeck.cue(); highlightTip("cue"); engine.getDeck(act.deck).cuePress(); break;
    case "cueRelease": engine.getDeck(act.deck).cueRelease(); break;
    case "sync": {
      highlightTip("sync");
      runDeckSync(act.deck);
      break;
    }
    case "setDownbeat":
      engine.getDeck(act.deck).setDownbeatHere();
      showToast(`Deck ${act.deck} 현재 위치를 1박자 그리드로 설정`);
      break;
    case "togglePfl": toggleDeckPfl(engine.getDeck(act.deck)); break;
    case "toggleScratch": toggleScratchMode(); break;
    case "toggleRecord": {
      stopAllFX();
      break;
    }
    case "toggleMagic": if (midi.shiftA || midi.shiftB) toggleRemix(); else triggerMagicAction(); break;
    case "padMode": {
      if (act.mode === "CUE" && !midi.magicMode) highlightTip("hot");
      showGuide(act.deck, act.mode);
      const hint = midi.magicMode
        ? (remixBank ? "MAGIC 리믹스" : funBank ? "MAGIC 효과음" : "MAGIC 라이브 비트")
        : (act.mode === "SAMPLER" && act.deck === "A" && state.leftSamplerQuickSongs ? "퀵송 1~8" : midiPadHints[act.mode]);
      showHwHud(act.deck + " · " + act.mode + " · " + hint, true);
      return;
    }
    case "performancePad": playPerformance(act.slot, act.deck, padShift); break;
    case "performancePadRelease": releasePerformance(act.slot, act.deck, false); break;
    case "performanceFun": playFun(act.slot, act.deck); break;
    case "triggerQuickSlot": triggerQuickSlot(act.slot, { standby: Boolean(act.standby) }); break;
    case "performanceShift": playPerformance(act.slot, act.deck, true); break;
    case "performanceShiftRelease": releasePerformance(act.slot, act.deck, true); break;
    case "cycleMonitorMode": toggleConsoleMonitor(); break;
    case "crossfader": engine.setCrossfader(act.value); break;
    case "volume": engine.getDeck(act.deck).setVolume(act.value); break;
    case "eq": engine.getDeck(act.deck).setEQ(act.band, act.value); break;
    case "pitch": engine.getDeck(act.deck).setPitch(act.value); break;
    case "jogTouch":
      if (eventModes?.roulette?.isActive?.()) {
        eventModes.roulette.brakeByJogTouch?.(act.pressed);
        consoleHud?.flashControl("조그 = 추첨 룰렛", act.pressed ? "브레이크" : "자유 회전", 0.5, "#fbbf24");
        break;
      }
      if(videoDeck?.owns(act.deck))break;
      engine.getDeck(act.deck).jogTouch(act.pressed, engine.scratchMode);
      break;
    case "jogTurn":
      if (eventModes?.roulette?.isActive?.()) {
        eventModes.roulette.spinByJog?.(act.delta);
        consoleHud?.flashControl("조그 = 추첨 룰렛", act.delta > 0 ? "스핀 >>" : "<< 스핀", 0.72, "#fbbf24");
        break;
      }
      if(videoDeck?.owns(act.deck))break;
      engine.getDeck(act.deck).jogTurn(act.delta, act.isScratch && engine.scratchMode, act.sensitivity);
      break;
    case "hotCue": {
      if(videoDeck?.owns(act.deck))return videoDeck.hotCue(act.index,act.clear);
      highlightTip("hot");
      const d = engine.getDeck(act.deck);
      const action = !hasDeckAudio(d) ? "곡 없음" : act.clear ? "삭제" : d.hotCues[act.index] === null ? "저장" : "이동";
      d.triggerHotCue(act.index, act.clear);
      showHwHud(act.deck + " · CUE " + (act.index + 1) + " · " + action, true);
      break;
    }
    case "stopAllFx": stopAllFX(); break;
    case "toggleFx":
    case "setFx": {
      const d = engine.getDeck(act.deck);
      if (!hasDeckAudio(d) && (act.type === "toggleFx" || act.active)) {
        const now = Date.now();
        if (now - lastEmptyFxTipTs > 4000) {
          lastEmptyFxTipTs = now;
          showToast("현재 콘솔 [FX] 모드입니다 · 퀵송/효과음은 콘솔 [SAMPLER] 버튼을 눌러주세요");
        }
      }
      if (act.type === "toggleFx") d.toggleFX(act.fx);
      else d.setFX(act.fx, act.active);
      updateGuide(act.deck);
      showHwHud(act.deck + " · FX " + midiFxNames[act.fx] + (d.fx[act.fx] ? " ON" : " OFF"), true);
      break;
    }
    case "fxWetDelta": {
      const d = engine.getDeck(act.deck);
      d.setFXWet(d.fx.wet + act.delta);
      showHwHud(act.deck+" · FX WET "+Math.round(d.fx.wet*100)+"%",true); break;
    }
    case "fxParamDelta": {
      const d = engine.getDeck(act.deck);
      d.setFXParam(d.fx.param + act.delta);
      showHwHud(act.deck+" · "+fxTimeLabel(d),true); break;
    }
    case "filterDelta": { const d = engine.getDeck(act.deck); d.setFilter(d.filter + act.delta); break; }
    case "gainDelta": { const d = engine.getDeck(act.deck); d.setGain(d.gain + act.delta); break; }
    case "samplerVolDelta": {
      const beatActive = beatMachine.isPlaying || beatMachine.buildupActive || (midi.magicMode && isBeatMode());
      if (beatActive) {
        adjustBeatLevel(engine.beatVolume + act.delta);
        const pct = Math.round(engine.beatVolume * 100);
        consoleHud?.flashControl?.("비트 볼륨", `${pct}%`, Math.min(1, engine.beatVolume / 2.0), "#ec4899");
        showHwHud(`비트 볼륨 ${pct}%`, true);
      } else {
        adjustPadLevel(engine.samplerVolume + act.delta);
        const pct = Math.round(engine.samplerVolume * 100);
        consoleHud?.flashControl?.("효과음 볼륨", `${pct}%`, Math.min(1, engine.samplerVolume / 2.5), "#22d3ee");
        showHwHud(`효과음 볼륨 ${pct}%`, true);
      }
      break;
    }
    case "autoLoop": {
      const d = engine.getDeck(act.deck);
      d.setAutoLoop(act.beats);
      const beats = d.loopBeats < 1 ? "1/" + (1 / d.loopBeats) : d.loopBeats;
      showHwHud(act.deck + " · LOOP · " + (!hasDeckAudio(d) ? "곡 없음" : d.loopActive ? beats + "박" : "OFF"), true);
      break;
    }
    case "loopIn": engine.getDeck(act.deck).setLoopIn(); break;
    case "loopOut": engine.getDeck(act.deck).setLoopOut(); break;
    case "loopResize": engine.getDeck(act.deck).halveOrDoubleLoop(act.factor); break;
    case "exitLoop": engine.getDeck(act.deck).exitLoop(); break;
    case "sampler":
      if (engine.customSamples[act.slot]) {
        engine.triggerSampler(act.slot);
        showHwHud(act.deck + " · 지정 샘플 " + (act.slot + 1), true);
      } else playFun(act.slot, act.deck);
      break;
    case "midiLearned":
      updateGuide("A"); updateGuide("B");
      showToast(`MIDI 학습 완료: ${act.controlName} -> ${act.actionId}`);
      if ($("midiLearnHint")) $("midiLearnHint").textContent = `학습 완료: ${act.controlName} (${act.key})`;
      saveSettingsToServer({ customMappings: midi.customMappings });
      renderLearnList();
      break;
    default: break;
  }
  state.controlsDirty = true;
  markDirty(act.deck || null);
}

function updateMidiStatusUI(info) {
  if (!info.connected) { hideGuide("A"); hideGuide("B"); }
  if (state.midiConnected && !info.connected) {
    engine.deckA.slip.clearRemix(); engine.deckB.slip.clearRemix();
    if (midi.magicMode) renderPanelLabels();
    for (const d of [engine.deckA,engine.deckB]) if (d.isTouchingJog || d.slip.hand) d.jogTouch(false,false);
  }
  state.midiConnected = Boolean(info.connected);
  const dot = $("midiDot");
  const badge = $("btnOpenMidi");
  const devLbl = $("ctrlDeviceLabel");
  const outLamp = $("midiOutLamp");
  const isBusy = !info.connected && info.reason === "busy_other_app";

  if (dot) {
    dot.classList.toggle("ok", state.midiConnected);
    dot.classList.toggle("warn", !state.midiConnected);
  }
  if (badge) {
    badge.classList.toggle("connected", state.midiConnected);
    badge.classList.toggle("disconnected", !state.midiConnected && !isBusy);
    badge.classList.toggle("busy", isBusy);
  }
  if (outLamp) {
    outLamp.classList.toggle("lit-out", state.midiConnected && Boolean(info.hasOutput));
  }
  if ($("midiStatusText")) {
    $("midiStatusText").textContent = state.midiConnected ? "연결됨" : isBusy ? "포트 점유" : "미연결";
  }
  if (devLbl) {
    if (state.midiConnected) {
      devLbl.textContent = `${info.deviceName || "Hercules Universal DJ"}${info.hasOutput ? " (LED 양방향)" : ""}`;
    } else if (isBusy) {
      devLbl.textContent = "DJUCED 40 등 다른 프로그램 종료 필요";
    } else if (state.isAndroid) {
      devLbl.textContent = "BT/USB 콘솔 미연결 — 탭하여 연결";
    } else {
      devLbl.textContent = "USB 콘솔 미감지 — 케이블 연결 시 자동 인식";
    }
  }
  if ($("dlgMidiStatus")) $("dlgMidiStatus").textContent = info.message || "";
  if (info.connected) {
    markDirty();
    // Wait strictly AFTER server's B0 7F 7F fader dump (~40ms) so hardware NEVER wipes our LEDs!
    if (info.justConnected) {
      setTimeout(() => {
        if (!state.midiConnected) return;
        midi.playWelcomeLightSweep(() => midi.syncLedsFromState(engine.getSnapshot(), true));
      }, 280);
    } else {
      setTimeout(() => {
        if (state.midiConnected) midi.syncLedsFromState(engine.getSnapshot(), true);
      }, 260);
    }
  }
}

function updateFilterStatsUI(st) {
  if ($("statRawTicks")) $("statRawTicks").textContent = String(st.rawTicks);
  if ($("statBlockedBounces")) $("statBlockedBounces").textContent = String(st.blockedBounces);
  if ($("statClampedSpikes")) $("statClampedSpikes").textContent = String(st.clampedSpikes);
  if ($("statCleanSteps")) $("statCleanSteps").textContent = String(st.cleanSteps);
  const blockedTotal = st.blockedBounces + st.blockedDebounce;
  if ($("browseFilterPill")) {
    $("browseFilterPill").textContent = midi.encoderConfig.disableBrowseKnob
      ? "노브끔"
      : `노브보정 ${midi.encoderConfig.enabled ? "ON" : "OFF"} (${blockedTotal})`;
  }
}

function appendMidiLog(ev) {
  if (!$("dlgMidi")?.open) return; // Zero string/array GC when MIDI diag modal is closed!
  const line = `[${(ev.ts / 1000).toFixed(2)}s] ${ev.rawHex}  ${ev.controlName} (val=${ev.d2})`;
  state.midiLogLines.unshift(line);
  if (state.midiLogLines.length > 50) state.midiLogLines.length = 50;
  const box = $("midiLogBox");
  if (box) box.textContent = state.midiLogLines.join("\n");
}

// ==================== HOT CUES, SAMPLER C/D & VU INIT ====================
function initStaticDecksUI() {
  // 8-segment vertical VU columns
  ["vuSegsA", "vuSegsB"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.innerHTML = "";
    for (let i = 0; i < 8; i++) {
      const seg = document.createElement("div");
      seg.className = "vu-seg";
      el.appendChild(seg);
    }
  });

  // DJUCED Hot Cue numbered buttons 1..8
  ["A", "B"].forEach((deckId) => {
    const box = $(`hotCues${deckId}`);
    if (box) {
      box.innerHTML = "";
      for (let i = 0; i < 8; i++) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "hc-dot";
        b.dataset.hc = `${deckId}:${i}`;
        b.innerHTML = `<span class="hc-num">${i + 1}</span><span class="hc-time"></span>`;
        b.title = `Hot Cue ${i + 1} · 클릭: 현재 위치 저장 / 우클릭·Shift: 삭제`;
        b.addEventListener("click", (e) => {
          if(videoDeck?.owns(deckId))return videoDeck.hotCue(i,e.shiftKey);
          engine.getDeck(deckId).triggerHotCue(i, e.shiftKey);
          consoleHud?.fxBurst?.rippleAt?.(b, "#fbbf24");
          syncStudioControlsFromEngine();
        });
        b.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          if(videoDeck?.owns(deckId))return videoDeck.hotCue(i,true);
          engine.getDeck(deckId).triggerHotCue(i, true);
          syncStudioControlsFromEngine();
        });
        box.appendChild(b);
      }
    }

    // Colorful DJUCED C/D Sampler Horizontal Bars (Deck A/C = Quick Songs when leftSamplerQuickSongs=true; Deck B/D = Sound Effects)
    if (deckId === "A") {
      renderSamplerDeckC();
    } else {
      const sampBox = $(`samplerGrid${deckId}`);
      if (sampBox) {
        sampBox.innerHTML = "";
        funLabels.forEach((lbl, idx) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = `samp-bar-btn c${idx % 4}`;
          b.textContent = `${idx + 1}. ${lbl}`;
          b.dataset.clip = idx;
          b.title = sampleNames[idx] + " · SHIFT + 클릭은 지정 샘플 우선";
          bindPadHit(b, event => {
            consoleHud?.fxBurst?.rippleAt?.(b, "#38bdf8");
            return event.shiftKey && engine.customSamples[idx] ? engine.triggerSampler(idx) : playFun(idx, deckId);
          });
          sampBox.appendChild(b);
        });
      }
    }
  });

  // Mobile pads (instant pointerdown trigger via bindPadHit)
  const hc = $("mHotCueGrid"), lp = $("mLoopGrid"), sp = $("mSamplerGrid");
  if (hc) {
    hc.innerHTML = "";
    for (let i = 0; i < 4; i++) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "m-pad-btn"; b.textContent = `CUE ${i + 1}`;
      bindPadHit(b, () => sendRemoteCmd("hotCue", { deck: state.mobileFxDeck, index: i }));
      hc.appendChild(b);
    }
  }
  if (lp) {
    lp.innerHTML = "";
    [0.5, 1, 2, 4].forEach((beats, idx) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "m-pad-btn"; b.textContent = `LOOP ${["1/2", "1B", "2B", "4B"][idx]}`;
      bindPadHit(b, () => sendRemoteCmd("autoLoop", { deck: state.mobileFxDeck, beats }));
      lp.appendChild(b);
    });
  }
  if (sp) {
    sp.innerHTML = "";
    for (let i = 0; i < SAMPLER_LABELS.length; i++) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "m-pad-btn"; b.textContent = SAMPLER_LABELS[i];
      bindPadHit(b, () => sendRemoteCmd("sampler", { slot: i }));
      sp.appendChild(b);
    }
  }
}

// ==================== CACHED HOT DOM REFERENCES (ZERO PER-FRAME QUERIES!) ====================
const hotDom = { ready: false, decks: {} };

function initHotDomCache() {
  hotDom.xfader = $("xfaderSlider");
  hotDom.xfaderCurve = $("xfaderCurve");
  hotDom.masterVol = $("masterVolSlider");
  hotDom.btnQuantize = $("btnQuantize");
  hotDom.btnScratch = $("btnScratchMode");
  hotDom.btnAutoMix = $("btnAutoMix");
  hotDom.btnAutoDj = $("btnAutoDj");
  hotDom.selAutoMixStyle = $("selAutoMixStyle");
  hotDom.btnEco = $("btnEcoMode");
  hotDom.btnSplitCue = $("btnSplitCueQuick");
  hotDom.masterBpm = $("masterBpmReadout");
  hotDom.bmLockBadge = $("bmLockBadge");
  hotDom.bmHintText = $("bmHintText");
  hotDom.bmBpmDiff = $("bmBpmDiff");
  hotDom.bmNeedle = $("bmNeedle");
  hotDom.bmHarmonicBadge = $("bmHarmonicBadge");

  ["A", "B"].forEach((id) => {
    hotDom.decks[id] = {
      panel: $(`deckPanel${id}`),
      idleArt: $(`idleArt${id}`),
      wfZoom: $(`wfZoom${id}`),
      wfOver: $(`wfOver${id}`),
      jogCanvas: $(`jogCanvas${id}`),
      wfTitle: $(`wfTitle${id}`),
      wfArtist: $(`wfArtist${id}`),
      wfRemain: $(`wfRemain${id}`),
      wfElapsed: $(`wfElapsed${id}`),
      deckKey: $(`deckKey${id}`),
      deckVidBadge: $(`deckVidBadge${id}`),
      wfThumb: $(`wfThumb${id}`),
      wfBpm: $(`wfBpm${id}`),
      jogPitch: $(`jogPitch${id}`),
      btnRange: $(`btnRange${id}`),
      btnKeyLock: $(`btnKeyLock${id}`),
      tuneVal: $(`tuneVal${id}`),
      btnBuildUp: $(`btnBuildUp${id}`),
      pitchSlider: $(`pitchSlider${id}`),
      volSlider: $(`volSlider${id}`),
      fxWet: $(`fxWet${id}`),
      btnPlay: $(`btnPlay${id}`),
      btnCue: $(`btnCue${id}`),
      btnPfl: $(`btnPfl${id}`),
      btnSync: $(`btnSync${id}`),
      vuSegs: $(`vuSegs${id}`)?.children || [],
      beatLeds: $(`beatLeds${id}`)?.children || [],
      stemBtns: qsa(`[data-stem^="${id}:"]`).map((el) => ({ el, mode: el.dataset.stem.split(":")[1] })),
      killBtns: ["high", "mid", "low"].map((band) => ({ band, el: qs(`[data-kill="${id}:${band}"]`) })),
      fxToggleBtns: ["gate", "echo", "reverb", "flanger"].map((fx) => ({ fx, el: qs(`[data-fx-toggle="${id}:${fx}"]`) })),
      fxHoldBtns: ["roll", "brake"].map((fx) => ({ fx, el: qs(`[data-fx-hold="${id}:${fx}"]`) })),
      loopBtns: qsa(`[data-loop^="${id}:"]`).map((el) => ({ el, beats: Number(el.dataset.loop.split(":")[1]) })),
      hcBtns: qsa(`#hotCues${id} .hc-dot`).map((el) => ({ el, timeEl: qs(".hc-time", el) })),
      btnHighlight: qs(`[data-highlight="${id}"]`),
      btnDeckFade: qs(`[data-deck-fade="${id}"]`),
      btnEchoFreeze: qs(`[data-echo-freeze="${id}"]`),
      btnSlowmo: qs(`[data-slowmo="${id}"]`),
      btnAdvDeck: $(`btnAdvDeck${id}`),
    };
  });
  hotDom.ready = true;
}

const vuThresholds = [0.03, 0.1, 0.2, 0.34, 0.5, 0.66, 0.8, 0.93];
const lastVuBars = { A: -1, B: -1 };

function updateVuSegmentsFast(deckId, level) {
  const children = hotDom.decks[deckId]?.vuSegs;
  if (!children || !children.length) return;
  let litCount = 0;
  for (let i = 0; i < 8; i++) if (level >= vuThresholds[i]) litCount = i + 1;
  if (litCount === lastVuBars[deckId]) return;
  lastVuBars[deckId] = litCount;
  for (let i = 0; i < 8; i++) {
    const cls = i < litCount ? (i >= 6 ? "vu-seg on-hi" : i >= 4 ? "vu-seg on-mid" : "vu-seg on-low") : "vu-seg";
    if (children[i].className !== cls) children[i].className = cls;
  }
}

function setTextDiff(el, val) {
  if (el && el.textContent !== val) el.textContent = val;
}

function setValDiff(el, val) {
  if (el && document.activeElement !== el && el.value !== val) el.value = val;
}

// ==================== STUDIO STATE SYNC (ZERO-QUERY DIFFED) ====================
function syncStudioControlsFromEngine() {
  if (!hotDom.ready) initHotDomCache();
  const s = videoDeck ? videoDeck.snapshot(engine.getSnapshot()) : engine.getSnapshot();
  // A focused range still has to follow the physical fader and the mix engine.
  if (hotDom.xfader && Math.abs(hotDom.xfader.valueAsNumber - s.crossfader) > .00251)
    hotDom.xfader.value = String(s.crossfader);
  if (hotDom.xfaderCurve && hotDom.xfaderCurve.value !== s.crossfaderCurve) hotDom.xfaderCurve.value = s.crossfaderCurve;
  setValDiff(hotDom.masterVol, String(s.masterVolume));
  hotDom.btnQuantize?.classList.toggle("active", s.quantize);
  hotDom.btnScratch?.classList.toggle("active", s.scratchMode);
  hotDom.btnAutoMix?.classList.toggle("active", midi.magicMode);
  document.body.classList.toggle("scratch-enabled", s.scratchMode);
  hotDom.btnScratch?.setAttribute("aria-pressed",String(s.scratchMode));
  syncPadLevel(s.samplerVolume);
  hotDom.btnAutoDj?.classList.toggle("active", s.autoDjEnabled);
  if (hotDom.selAutoMixStyle && hotDom.selAutoMixStyle.value !== (s.autoMixStyle || "smooth")) hotDom.selAutoMixStyle.value = s.autoMixStyle || "smooth";
  hotDom.btnEco?.classList.toggle("active", state.ecoMode);
  hotDom.btnSplitCue?.classList.toggle("active", s.monitorMode !== "off");
  if (monitorSeen !== s.monitorMode) syncMonitorUI();

  // Sync Stage B MC / Live / Creative toggles
  state.talkoverActive = Boolean(s.talkoverActive);
  const talkBtn = $("btnTalkover");
  if (talkBtn) {
    talkBtn.classList.toggle("active", state.talkoverActive);
    talkBtn.setAttribute("aria-pressed", String(state.talkoverActive));
    setTextDiff(talkBtn, state.talkoverActive ? "TALKOVER -14dB" : "MC 멘트");
  }
  state.stemMashupActive = Boolean(s.stemMashupActive);
  const mashBtn = $("btnStemMashup");
  if (mashBtn) {
    mashBtn.classList.toggle("active", state.stemMashupActive);
    mashBtn.setAttribute("aria-pressed", String(state.stemMashupActive));
  }
  const tsBtn = $("padTrueSlip");
  if (tsBtn) {
    const on = Boolean(s.trueSlipMode);
    tsBtn.classList.toggle("active", on);
    tsBtn.setAttribute("aria-pressed", String(on));
  }
  const loopCapBtn = $("btnLiveLoopCapture");
  if (loopCapBtn) {
    const lp0 = Array.isArray(s.liveLoops) ? s.liveLoops[0] : null;
    const loaded = Boolean(lp0?.loaded);
    const playing = Boolean(lp0?.playing);
    loopCapBtn.classList.toggle("loaded", loaded);
    loopCapBtn.classList.toggle("active", playing);
    loopCapBtn.setAttribute("aria-pressed", String(playing));
    setTextDiff(loopCapBtn, playing ? "루프 재생중" : loaded ? "루프 대기" : "루프캡처");
  }
  consoleHud?.updateFromState(s, buildConsoleHudExtra());

  const masterBpm = s.deckA.isPlaying ? s.deckA.bpm : s.deckB.isPlaying ? s.deckB.bpm : s.deckA.loaded ? s.deckA.bpm : s.deckB.bpm;
  setTextDiff(hotDom.masterBpm, masterBpm.toFixed(1));

  ["A", "B"].forEach((id) => {
    const d = id === "A" ? s.deckA : s.deckB;
    const h = hotDom.decks[id];
    const displayTitle = d.loaded ? d.title : `선곡 후 LOAD ${id}`;
    setTextDiff(h.wfTitle, displayTitle);
    if (h.wfTitle.title !== displayTitle) h.wfTitle.title = displayTitle || "";
    const phase = d.scratchHeld ? "scratch" : d.isPlaying ? "playing" : d.loaded ? "ready" : "idle";
    if (h.transport !== phase) {
      h.transport = phase;
      $("deckPanel"+id).dataset.transport = phase;
    }
    if (h.idleArt && h.idleArt.hidden !== d.loaded) h.idleArt.hidden = d.loaded;
    setTextDiff(h.wfArtist, d.loaded ? (d.artist || `Deck ${id}`) : "파일을 끌어 놓으세요");
    setTextDiff(h.deckKey, d.effectiveKey || "--");
    if (h.deckVidBadge) h.deckVidBadge.hidden = !d.hasVideo;
    if (h.wfThumb) {
      const art=d.thumbnail || engine.getDeck(id).track?.coverUrl;
      if (art && d.loaded) {
        if (h.wfThumb.dataset.src !== art) {
          h.wfThumb.onload = h.wfThumb.onerror = () => markDirty(id);
          h.wfThumb.dataset.src = art;
          h.wfThumb.src = art;
        }
        h.wfThumb.hidden = false;
      } else if (!h.wfThumb.hidden) {
        h.wfThumb.hidden = true;
      }
    }
    setTextDiff(h.wfBpm, videoDeck?.owns(id) ? "YT" : d.bpm.toFixed(1));
    const pct = d.pitch * d.pitchRange * 100;
    setTextDiff(h.jogPitch, `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`);
    setTextDiff(h.btnRange, `+-${Math.round(d.pitchRange * 100)}%`);

    h.btnKeyLock?.classList.toggle("active", Boolean(d.keyLock));
    const t = d.tuneSemitones || 0;
    setTextDiff(h.tuneVal, `${t > 0 ? "+" : ""}${t}키`);
    h.btnBuildUp?.classList.toggle("active", Boolean(d.buildUpActive));
    h.btnEchoFreeze?.classList.toggle("active", Boolean(d.echoFreezeActive));
    h.btnDeckFade?.classList.toggle("active", Boolean(d.fadeOutActive));
    h.btnSlowmo?.classList.toggle("active", Boolean(d.halftimeActive));
    h.btnAdvDeck?.classList.toggle("has-active", Boolean(d.loopActive && d.loopBeats > 0 && d.loopBeats <= 0.25));
    if (h.btnHighlight) {
      const hl = Number(d.highlightSec) || 0;
      h.btnHighlight.classList.toggle("ready", Boolean(d.loaded && hl > 0));
      const hlTip = !d.loaded
        ? "곡을 불러오면 하이라이트(후렴구)로 즉시 이동합니다"
        : d.hotCues[0] !== null
          ? `하이라이트 점프 -> CUE 1 (${fmtTime(hl)})`
          : `자동 감지 하이라이트 점프 (${fmtTime(hl)})`;
      if (h.btnHighlight.title !== hlTip) h.btnHighlight.title = hlTip;
    }

    const stemCur = d.stemMode || "full";
    for (let i = 0; i < h.stemBtns.length; i++) {
      h.stemBtns[i].el.classList.toggle("active", stemCur === h.stemBtns[i].mode);
    }

    setValDiff(h.pitchSlider, String(d.pitch));
    setValDiff(h.volSlider, String(d.volume));
    setValDiff(h.fxWet, String(d.fx.wet));
    h.updateFX?.();
    if (guideRows[id]?.mode === "FX") updateGuide(id,true);

    knobMap.get(`${id}:gain`)?.setVisual((d.gain - 1.0) / 0.75);
    knobMap.get(`${id}:high`)?.setVisual(d.eq.high);
    knobMap.get(`${id}:mid`)?.setVisual(d.eq.mid);
    knobMap.get(`${id}:low`)?.setVisual(d.eq.low);
    knobMap.get(`${id}:filter`)?.setVisual(d.filter);

    if (h.btnPlay) {
      h.btnPlay.classList.toggle("active", d.isPlaying);
      h.btnPlay.classList.toggle("scratch-held", d.scratchHeld);
      setTextDiff(h.btnPlay, d.isPlaying ? "Ⅱ" : "▶");
      const action = "Deck " + id + (d.isPlaying ? " 일시정지" : " 재생");
      if (h.btnPlay.title !== action) {
        h.btnPlay.title = action;
        h.btnPlay.setAttribute("aria-label",action);
      }
    }
    h.btnCue?.classList.toggle("active", d.loaded && !d.isPlaying);
    h.btnPfl?.classList.toggle("active", d.pfl);
    if (h.btnSync) {
      const syncOn = Boolean(d.syncActive);
      h.btnSync.classList.toggle("active", syncOn);
      h.btnSync.setAttribute("aria-pressed", String(syncOn));
      setTextDiff(h.btnSync, syncOn ? "SYNC 해제" : "SYNC");
    }

    for (let i = 0; i < h.killBtns.length; i++) {
      h.killBtns[i].el?.classList.toggle("active", d.eqKill[h.killBtns[i].band]);
    }
    for (let i = 0; i < h.fxToggleBtns.length; i++) {
      h.fxToggleBtns[i].el?.classList.toggle("active", Boolean(d.fx[h.fxToggleBtns[i].fx]));
    }
    for (let i = 0; i < h.fxHoldBtns.length; i++) {
      h.fxHoldBtns[i].el?.classList.toggle("active", Boolean(d.fx[h.fxHoldBtns[i].fx]));
    }
    for (let i = 0; i < h.loopBtns.length; i++) {
      h.loopBtns[i].el.classList.toggle("active", d.loopActive && d.loopBeats === h.loopBtns[i].beats);
    }
    for (let i = 0; i < h.hcBtns.length; i++) {
      const { el, timeEl } = h.hcBtns[i];
      const ct = d.hotCues[i];
      const lit = ct !== null;
      el.classList.toggle("lit", lit);
      const tStr = lit ? fmtTime(ct) : "";
      setTextDiff(timeEl, tStr);
      const tip = lit
        ? `Hot Cue ${i + 1} (${tStr}) · 클릭: 점프 / 우클릭·Shift: 삭제`
        : `Hot Cue ${i + 1} · 클릭: 현재 위치 저장 / 우클릭·Shift: 삭제`;
      if (el.title !== tip) el.title = tip;
    }
  });

  updateBeatmatchHudFast();
  syncQuickSlotPlayingState();
  if ($("dlgMobileFxEq")?.open) syncMobileFxEqDialog(s);
  if (state.viewMode === "solo") syncMobileUIFromState(s);
}

const lastBmCache = { ready: null, beatA: -1, beatB: -1, needle: "", badge: "", diff: "", hint: "", harm: "" };

function updateBeatmatchHudFast() {
  if (!hotDom.ready) return;
  const aLoaded = Boolean(engine.deckA.buffer || engine.deckA.mix);
  const bLoaded = Boolean(engine.deckB.buffer || engine.deckB.mix);
  const beatA = aLoaded ? engine.deckA.getBeatInfo().beatInBar : 0;
  const beatB = bLoaded ? engine.deckB.getBeatInfo().beatInBar : 0;

  if (beatA !== lastBmCache.beatA) {
    lastBmCache.beatA = beatA;
    const leds = hotDom.decks.A.beatLeds;
    for (let i = 0; i < leds.length; i++) leds[i].classList.toggle("active", beatA === i + 1);
  }
  if (beatB !== lastBmCache.beatB) {
    lastBmCache.beatB = beatB;
    const leds = hotDom.decks.B.beatLeds;
    for (let i = 0; i < leds.length; i++) leds[i].classList.toggle("active", beatB === i + 1);
  }

  if (!aLoaded || !bLoaded) {
    if (lastBmCache.ready !== false) {
      lastBmCache.ready = false;
      setTextDiff(hotDom.bmLockBadge, "MASTER");
      if (hotDom.bmLockBadge) hotDom.bmLockBadge.className = "m-tag master-tag";
      setTextDiff(hotDom.bmHintText, "양쪽 덱에 곡을 불러오면 비트매칭 가이드가 활성화됩니다");
      setTextDiff(hotDom.bmBpmDiff, "0.0");
      if (hotDom.bmNeedle) hotDom.bmNeedle.style.transform = "translate3d(0px, 0, 0)";
      if (hotDom.bmHarmonicBadge) hotDom.bmHarmonicBadge.hidden = true;
    }
    return;
  }

  const bm = engine.getBeatmatchGuide();
  lastBmCache.ready = true;
  const badgeTxt = bm.locked ? "LOCKED" : bm.bpmMatched ? "BPM OK" : "SYNC";
  if (badgeTxt !== lastBmCache.badge) {
    lastBmCache.badge = badgeTxt;
    setTextDiff(hotDom.bmLockBadge, badgeTxt);
    if (hotDom.bmLockBadge) hotDom.bmLockBadge.className = "m-tag master-tag" + (bm.locked ? " locked" : "");
  }
  const harmKey = bm.harmonic?.ready ? (bm.harmonic.match ? "M" : "D") + bm.harmonic.badge : "";
  if (harmKey !== lastBmCache.harm && hotDom.bmHarmonicBadge) {
    lastBmCache.harm = harmKey;
    if (bm.harmonic?.ready) {
      hotDom.bmHarmonicBadge.hidden = false;
      hotDom.bmHarmonicBadge.textContent = bm.harmonic.match ? "KEY OK" : "KEY DIFF";
      hotDom.bmHarmonicBadge.className = "m-tag harm-tag" + (bm.harmonic.match ? " match" : "");
      hotDom.bmHarmonicBadge.title = bm.harmonic.badge;
    } else {
      hotDom.bmHarmonicBadge.hidden = true;
    }
  }
  if (bm.hint !== lastBmCache.hint) {
    lastBmCache.hint = bm.hint;
    setTextDiff(hotDom.bmHintText, bm.hint);
  }
  const diffTxt = `${bm.bpmDiff >= 0 ? "+" : ""}${bm.bpmDiff.toFixed(1)}`;
  if (diffTxt !== lastBmCache.diff) {
    lastBmCache.diff = diffTxt;
    setTextDiff(hotDom.bmBpmDiff, diffTxt);
  }
  const offsetPx = Math.round(Math.max(-0.5, Math.min(0.5, bm.phaseDiff)) * bmTrackWidth * 0.88 * 10) / 10;
  const needleKey = `${offsetPx}_${bm.locked ? 1 : 0}`;
  if (needleKey !== lastBmCache.needle && hotDom.bmNeedle) {
    lastBmCache.needle = needleKey;
    hotDom.bmNeedle.style.transform = `translate3d(${offsetPx}px, 0, 0)`;
    hotDom.bmNeedle.style.background = bm.locked ? "#22d37a" : "#f59e0b";
  }
}

function syncMobileUIFromState(s) {
  if (!s) return;
  if(videoDeck)s=videoDeck.snapshot(s);
  ["A", "B"].forEach((id) => {
    const d = id === "A" ? s.deckA : s.deckB;
    if ($(`mTitle${id}`)) $(`mTitle${id}`).textContent = d.title || "트랙 없음";
    const bpmEl = $(`mBpm${id}`);
    if (bpmEl) {
      const deltaRatio = (d.pitch || 0) * (d.pitchRange || 0.08);
      const changed = Math.abs(deltaRatio) >= 0.005;
      const pctInt = Math.round(deltaRatio * 100);
      const bpmText = changed
        ? `${(d.bpm || 120).toFixed(1)} (${pctInt >= 0 ? "+" : ""}${pctInt}%)`
        : `${(d.bpm || 120).toFixed(1)}`;
      setTextDiff(bpmEl, bpmText);
      bpmEl.classList.toggle("pitch-changed", changed || Boolean(d.syncActive));
    }
    const syncBtn = $(`mSync${id}`);
    if (syncBtn) {
      const syncOn = Boolean(d.syncActive);
      syncBtn.classList.toggle("active", syncOn);
      syncBtn.setAttribute("aria-pressed", String(syncOn));
      setTextDiff(syncBtn, syncOn ? "SYNC 해제" : "SYNC");
    }
    const pct = d.duration > 0 ? Math.min(100, (d.currentTime / d.duration) * 100) : 0;
    if ($(`mProg${id}`)) $(`mProg${id}`).style.width = `${pct}%`;
    if ($(`mPlay${id}`)) {
      $(`mPlay${id}`).classList.toggle("playing", d.isPlaying);
      $(`mPlay${id}`).textContent = d.isPlaying ? "PAUSE" : "PLAY";
    }
    if ($(`mVol${id}`) && document.activeElement !== $(`mVol${id}`)) $(`mVol${id}`).value = String(d.volume);
    if ($(`mHigh${id}`) && document.activeElement !== $(`mHigh${id}`)) $(`mHigh${id}`).value = String(d.eq.high);
    if ($(`mMid${id}`) && document.activeElement !== $(`mMid${id}`)) $(`mMid${id}`).value = String(d.eq.mid);
    if ($(`mLow${id}`) && document.activeElement !== $(`mLow${id}`)) $(`mLow${id}`).value = String(d.eq.low);
    if ($(`mFilter${id}`) && document.activeElement !== $(`mFilter${id}`)) $(`mFilter${id}`).value = String(d.filter);
  });
  if ($("mXfader") && document.activeElement !== $("mXfader")) $("mXfader").value = String(s.crossfader);
  const bmStrip = $("mBmStrip");
  if (bmStrip && s.beatmatch) {
    bmStrip.textContent = s.beatmatch.ready ? `[${s.beatmatch.locked ? "LOCKED" : "GUIDE"}] ${s.beatmatch.hint}` : "비트매칭 대기 중";
    bmStrip.classList.toggle("locked", Boolean(s.beatmatch.locked));
  }
  const fxDeck = state.mobileFxDeck === "B" ? s.deckB : s.deckA;
  qsa(".m-fx-btn").forEach((b) => b.classList.toggle("active", Boolean(fxDeck.fx?.[b.dataset.mFx])));
  if ($("mMcTalkover")) $("mMcTalkover").setAttribute("aria-pressed", String(Boolean(s.talkoverActive)));
  const activeSweep = s.deckA?.eqSweepMode || s.deckB?.eqSweepMode || null;
  qsa("#mEqAutoBar [data-m-eq-sweep]").forEach((b) => {
    b.classList.toggle("active", Boolean(activeSweep && activeSweep === b.dataset.mEqSweep));
  });
  if ($("dlgMobileFxEq")?.open) syncMobileFxEqDialog(s);
}

const mobileFxEqState = {
  target: "A", // "A" | "B" | "AB"
  sweepSec: 4,
};

function getFxEqTargetDecks(target = mobileFxEqState.target) {
  if (target === "AB") return [engine.deckA, engine.deckB];
  if (target === "B") return [engine.deckB];
  return [engine.deckA];
}

function fmtEqDbBadge(val, killed = false) {
  if (killed) return "CUT";
  const db = Math.round((Number(val) || 0) * 12);
  return `${db > 0 ? "+" : ""}${db}dB`;
}

function runAutoSweepEQAction(mode = "allDown", targetOverride = null, secOverride = null) {
  const modeNames = {
    allDown: "전체 EQ 자동내림",
    lowDown: "로우 자동내림",
    highMidDown: "하이·미드 자동내림",
    restore: "EQ 부드럽게 원위치",
  };
  const dur = Number(secOverride) || (mode === "restore" ? 1.5 : mobileFxEqState.sweepSec || 4);
  if (state.viewMode === "remote" && !state.isAndroid) {
    sendRemoteCmd("autoSweepEQ", { deck: targetOverride || "", mode, durationSec: dur });
    showToast(`${modeNames[mode] || mode} (${dur}초)`);
    return;
  }
  const decks = targetOverride
    ? getFxEqTargetDecks(targetOverride)
    : (engine.deckA.isPlaying && engine.deckB.isPlaying ? [engine.deckA, engine.deckB]
      : [engine.getDeck(getPrimaryActiveDeckId())]);
  decks.forEach((d) => {
    if (typeof d?.autoSweepEQ === "function") {
      d.autoSweepEQ(mode, dur);
    } else if (d) {
      if (mode === "restore") { d.resetEQ?.(); d.setFilter?.(0); }
      else if (mode === "lowDown") d.setEQ?.("low", -1);
      else { d.setEQ?.("high", -1); d.setEQ?.("mid", -1); d.setEQ?.("low", -1); }
    }
  });
  const tag = decks.length === 2 ? "A+B" : `Deck ${decks[0]?.id || "A"}`;
  showHwHud(`${tag} · ${modeNames[mode] || mode}`, true);
  showToast(`${tag} ${modeNames[mode] || mode} (${dur}초)`);
  markDirty();
  if ($("dlgMobileFxEq")?.open) syncMobileFxEqDialog(engine.getSnapshot());
}

function syncMobileFxEqDialog(snap = null) {
  const dlg = $("dlgMobileFxEq");
  if (!dlg || !dlg.open) return;
  const s = snap || engine.getSnapshot();
  const target = mobileFxEqState.target;
  const dA = s.deckA;
  const dB = s.deckB;
  const d = target === "B" ? dB : dA;
  const list = target === "AB" ? [dA, dB] : [d];

  qsa("#dlgMobileFxEq [data-fxeq-deck]").forEach((btn) => {
    const on = btn.dataset.fxeqDeck === target;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", String(on));
  });
  qsa("#dlgMobileFxEq [data-eq-sweep-sec]").forEach((btn) => {
    const on = Number(btn.dataset.eqSweepSec) === mobileFxEqState.sweepSec;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", String(on));
  });
  if ($("dlgFxEqTargetStatus")) {
    $("dlgFxEqTargetStatus").textContent = target === "AB" ? "DECK A + B 동시 적용" : `DECK ${target} 적용`;
  }

  qsa("#dlgMobileFxEq [data-dlg-fx-toggle]").forEach((btn) => {
    const fx = btn.dataset.dlgFxToggle;
    const active = list.some((dk) => Boolean(dk.fx?.[fx]));
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  $("btnDlgFxBuildUp")?.classList.toggle("active", list.some((dk) => Boolean(dk.buildUpActive)));
  $("btnDlgFxRoll")?.classList.toggle("active", list.some((dk) => Boolean(dk.fx?.roll)));
  $("btnDlgFxBrake")?.classList.toggle("active", list.some((dk) => Boolean(dk.fx?.brake)));
  $("btnDlgFxEchoFreeze")?.classList.toggle("active", list.some((dk) => Boolean(dk.echoFreezeActive)));

  const wet = Number(d.fx?.wet ?? 0.48);
  const wetPct = Math.round(wet * 100);
  const wetRng = $("rngDlgFxWet");
  if (wetRng && document.activeElement !== wetRng) wetRng.value = String(wet);
  if ($("valDlgFxWet")) $("valDlgFxWet").textContent = `${wetPct}%`;
  qsa("#dlgMobileFxEq [data-dlg-wet-preset]").forEach((btn) => {
    const p = Math.round(Number(btn.dataset.dlgWetPreset) * 100);
    btn.classList.toggle("active", Math.abs(wetPct - p) <= 3);
  });

  const sweeping = list.some((dk) => Boolean(dk.eqSweepMode));
  const eqPairs = [
    ["high", "rngDlgEqHigh", "valDlgEqHigh"],
    ["mid", "rngDlgEqMid", "valDlgEqMid"],
    ["low", "rngDlgEqLow", "valDlgEqLow"],
  ];
  for (const [band, rngId, valId] of eqPairs) {
    const val = Number(d.eq?.[band] ?? 0);
    const killed = list.some((dk) => Boolean(dk.eqKill?.[band]));
    const rng = $(rngId);
    if (rng && (sweeping || document.activeElement !== rng)) rng.value = String(val);
    if ($(valId)) $(valId).textContent = fmtEqDbBadge(val, killed);
    const kBtn = qs(`#dlgMobileFxEq [data-dlg-eq-kill="${band}"]`);
    if (kBtn) {
      kBtn.classList.toggle("active", killed);
      kBtn.setAttribute("aria-pressed", String(killed));
    }
  }
  const flt = Number(d.filter ?? 0);
  const fltRng = $("rngDlgEqFilter");
  if (fltRng && (sweeping || document.activeElement !== fltRng)) fltRng.value = String(flt);
  if ($("valDlgEqFilter")) {
    const fp = Math.round(flt * 100);
    $("valDlgEqFilter").textContent = fp === 0 ? "0%" : (fp < 0 ? `LPF ${Math.abs(fp)}%` : `HPF ${fp}%`);
  }

  const activeSweep = list.map((dk) => dk.eqSweepMode).find(Boolean) || null;
  qsa("#dlgMobileFxEq [data-eq-sweep]").forEach((btn) => {
    const on = Boolean(activeSweep && btn.dataset.eqSweep === activeSweep);
    btn.classList.toggle("active", on);
  });
}

function openMobileFxEqDialog(deckTarget = null) {
  const dlg = $("dlgMobileFxEq");
  if (!dlg) return;
  if (deckTarget === "A" || deckTarget === "B" || deckTarget === "AB") {
    mobileFxEqState.target = deckTarget;
  } else {
    mobileFxEqState.target = getPrimaryActiveDeckId();
  }
  if (!dlg.open) dlg.showModal();
  syncMobileFxEqDialog(engine.getSnapshot());
}

function syncMobileQuizCard() {
  const sel = $("mQuizFolderSel");
  const peek = $("mQuizAnswerPeek");
  if (!sel && !peek) return;
  const quiz = eventModes?.quiz;
  if (!quiz) return;
  if (sel && typeof quiz.getFolderOptions === "function") {
    const opts = quiz.getFolderOptions() || [];
    const cur = quiz.getFolder?.() || "";
    const sig = opts.map((o) => `${o.path}:${o.count}`).join("|") + "::" + cur;
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.innerHTML = "";
      if (!opts.length) {
        const op = document.createElement("option");
        op.value = "";
        op.textContent = "출제 폴더 없음";
        sel.appendChild(op);
      } else {
        opts.forEach((o) => {
          const op = document.createElement("option");
          op.value = o.path;
          op.textContent = `${o.displayName || o.name || o.label || o.path} (${o.count}곡)`;
          if (o.path === cur) op.selected = true;
          sel.appendChild(op);
        });
      }
    }
    if (cur && sel.value !== cur) sel.value = cur;
  }
  if (peek && typeof quiz.getState === "function") {
    const qsObj = quiz.getState();
    if (qsObj?.active && qsObj.currentTrack) {
      const tr = qsObj.currentTrack;
      const ans = tr.artist ? `${tr.title} - ${tr.artist}` : (tr.title || tr.name || "");
      peek.textContent = `[DJ전용] ${ans}`;
      peek.classList.add("has-answer");
    } else {
      const curFolder = quiz.getFolder?.() || "";
      const fName = curFolder ? curFolder.split(/[\\/]/).filter(Boolean).pop() : "";
      peek.textContent = fName ? `폴더: ${fName} (지정 폴더 전용)` : "지정 폴더 내에서만 랜덤 출제";
      peek.classList.remove("has-answer");
    }
  }
}

// Zero-Reflow Cached Canvas Metrics (updated ONLY on resize, NEVER inside rAF!)
const canvasMetrics = new WeakMap();
let canvasResizeObserver = null;
let bmTrackWidth = 100;
const deckLoadAnimTs = { A: 0, B: 0 };
const prevJogPos = { A: 0, B: 0 };
const jogVelocity = { A: 0, B: 0 };

function invalidateZoomTiles(deckId = null) {
  if (deckId === "A" || deckId === "B") state.zoomTileCache[deckId].clear();
  else {
    state.zoomTileCache.A.clear();
    state.zoomTileCache.B.clear();
  }
}

function measureCanvas(canvas, fallbackW, fallbackH) {
  const isJog = canvas.id.startsWith("jogCanvas");
  const dpr = isJog ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const cw = Math.max(24, Math.round(canvas.clientWidth || fallbackW));
  const ch = Math.max(14, Math.round(canvas.clientHeight || fallbackH));
  const tw = Math.round(cw * dpr);
  const th = Math.round(ch * dpr);
  if (canvas.width !== tw || canvas.height !== th) {
    canvas.width = tw;
    canvas.height = th;
  }
  const ctx = canvas.getContext("2d", { alpha: isJog });
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const m = { ctx, w: cw, h: ch, dpr };
  if (canvas.id.startsWith("wfZoom")) {
    const side = canvas.id.endsWith("A") ? "A" : "B";
    const left = side === "A";
    const accent = left ? "#ff546f" : "#30d7fa";
    const light = left ? "#ffe0bb" : "#c4fff6";
    const wash = (edge, middle, center) => {
      const g = ctx.createLinearGradient(0, 0, 0, ch);
      g.addColorStop(0, edge); g.addColorStop(0.28, middle);
      g.addColorStop(0.5, center);
      g.addColorStop(0.72, middle); g.addColorStop(1, edge);
      return g;
    };
    m.horizon = wash("#090e17", "#0c121c", left ? "#281823" : "#0d2535");
    m.peakColors = left ? ["#ff6981", "#b42a60", "#742356"] : ["#7bddff", "#2a70d8", "#283c8b"];
    m.bandColors = left ? ["#ff396a", "#ff5971", "#ffac75"] : ["#4389ff", "#20bcfa", "#68f1ee"];
    m.light = light;
    m.accent = accent;
    // Pre-render beat-pulse radial glow sprite ONCE on resize (ZERO per-frame createRadialGradient!)
    const radius = Math.max(25, Math.min(92, (ch / 2) * 1.62));
    const glow = document.createElement("canvas");
    glow.width = Math.ceil(radius * 2);
    glow.height = ch;
    const gc = glow.getContext("2d");
    const aura = gc.createRadialGradient(radius, ch / 2, 0, radius, ch / 2, radius);
    aura.addColorStop(0, light);
    aura.addColorStop(0.46, accent);
    aura.addColorStop(1, accent + "00");
    gc.fillStyle = aura;
    gc.fillRect(0, 0, glow.width, glow.height);
    m.glowSprite = glow;
    m.glowRadius = radius;
    invalidateZoomTiles(side);
  }
  canvasMetrics.set(canvas, m);
  return m;
}

function initCanvasObservers() {
  const ids = ["wfZoomA", "wfZoomB", "wfOverA", "wfOverB", "jogCanvasA", "jogCanvasB", "beatAlignStrip"];
  if (typeof ResizeObserver !== "undefined") {
    canvasResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const c = entry.target;
        const r = entry.contentRect;
        if (c.id === "bmPhaseTrack") {
          if (r.width > 10) bmTrackWidth = r.width;
          continue;
        }
        if (r.width >= 24 && r.height >= 14) {
          measureCanvas(c, r.width, r.height);
          if (c.id === "wfOverA" && engine.deckA.buffer) buildOverviewCache("A");
          if (c.id === "wfOverB" && engine.deckB.buffer) buildOverviewCache("B");
        }
      }
      markDirty();
    });
    ids.forEach((id) => {
      const el = $(id);
      if (el) canvasResizeObserver.observe(el);
    });
    const bmTrack = $("bmPhaseTrack");
    if (bmTrack) {
      bmTrackWidth = bmTrack.clientWidth || 100;
      canvasResizeObserver.observe(bmTrack);
    }
  }
}

function ensureCanvasSize(canvas, fallbackW, fallbackH) {
  const cached = canvasMetrics.get(canvas);
  if (cached) return cached;
  return measureCanvas(canvas, fallbackW, fallbackH);
}

// ==================== PRO 3-BAND RGB OFFSCREEN TILE CACHE RENDERER ====================
function buildOverviewCache(deckId) {
  const deck = engine.getDeck(deckId);
  const targetCanvas = $(`wfOver${deckId}`);
  if (!targetCanvas || !deck.peaks) { state.overviewCache[deckId] = null; return; }
  const cw = Math.max(200, Math.round(targetCanvas.clientWidth || 720));
  const ch = Math.max(16, Math.round(targetCanvas.clientHeight || 20));
  const off = document.createElement("canvas");
  off.width = cw;
  off.height = ch;
  const ctx = off.getContext("2d");
  const w = off.width, h = off.height;
  ctx.fillStyle = "#06080f";
  ctx.fillRect(0, 0, w, h);

  const numBuckets = deck.peaks.length / 3;
  for (let px = 0; px < w; px += 2) {
    let bi = Math.min(numBuckets - 1, Math.floor((px / w) * numBuckets));
    const end = Math.min(numBuckets, Math.ceil(((px + 2) / w) * numBuckets));
    for (let i = bi + 1; i < end; i++) {
      if (deck.peaks[i * 3] > deck.peaks[bi * 3]) bi = i;
    }
    const amp = deck.peaks[bi * 3];
    const lowR = deck.peaks[bi * 3 + 1];
    const hiR = deck.peaks[bi * 3 + 2];
    const barH = Math.max(1.5, amp * (h - 2));
    ctx.fillStyle = deckId === "A"
      ? (hiR>.36 ? "#ffbd9d" : lowR>.42 ? "#e54c70" : "#ff7c81")
      : (hiR>.36 ? "#a6f2ee" : lowR>.42 ? "#458ae7" : "#34bfdb");
    ctx.fillRect(px, (h - barH) / 2, 1.6, barH);
  }
  state.overviewCache[deckId] = off;
}

const lastOverviewPx = { A: -999, B: -999 };
const lastOverviewHl = { A: -1, B: -1 };
const lastOverviewStruct = { A: "", B: "" };
const STRUCT_COLORS = {
  intro: "rgba(56, 189, 248, 0.85)",
  verse: "rgba(52, 211, 153, 0.82)",
  chorus: "rgba(251, 191, 36, 0.94)",
  outro: "rgba(148, 163, 184, 0.72)",
};

function drawWaveformOverviewFast(canvas, deck, force = false) {
  if (!canvas) return;
  const { ctx, w, h } = ensureCanvasSize(canvas, 720, 20);
  const x = deck.duration > 0 ? Math.round((deck.getCurrentTime() / deck.duration) * w) : -1;
  const autoHl = deck.duration > 0 && typeof deck.getAutoHighlightTime === "function" ? deck.getAutoHighlightTime() : 0;
  const hlPx = autoHl > 0 && deck.duration > 0 ? Math.round((autoHl / deck.duration) * w) : -1;
  const sections = deck.duration > 0 && typeof deck.getStructureMap === "function" ? deck.getStructureMap() : [];
  const structSig = sections.length ? `${sections.length}:${Math.round(sections[0].endSec)}:${Math.round(sections[sections.length - 1].startSec)}` : "";
  if (!force && x === lastOverviewPx[deck.id] && hlPx === lastOverviewHl[deck.id] && structSig === lastOverviewStruct[deck.id]) return;
  lastOverviewPx[deck.id] = x;
  lastOverviewHl[deck.id] = hlPx;
  lastOverviewStruct[deck.id] = structSig;

  const cached = state.overviewCache[deck.id];
  if (cached) ctx.drawImage(cached, 0, 0, w, h);
  else { ctx.fillStyle = "#06080f"; ctx.fillRect(0, 0, w, h); }
  if (!deck.duration) return;

  // Bottom 4px Song Structure Color Map (intro=blue, verse=emerald, chorus=gold, outro=slate)
  if (sections.length) {
    const barY = h - 4;
    for (let i = 0; i < sections.length; i++) {
      const seg = sections[i];
      const sx = Math.max(0, Math.floor((seg.startSec / deck.duration) * w));
      const ex = Math.min(w, Math.ceil((seg.endSec / deck.duration) * w));
      if (ex <= sx) continue;
      ctx.fillStyle = STRUCT_COLORS[seg.type] || STRUCT_COLORS.verse;
      ctx.fillRect(sx, barY, Math.max(1, ex - sx - 1), 4);
    }
  }

  ctx.fillStyle = deck.id === "A" ? "rgba(255, 51, 85, 0.22)" : "rgba(34, 153, 255, 0.22)";
  ctx.fillRect(0, 0, x, h);
  if (hlPx > 0 && hlPx < w) {
    ctx.fillStyle = "rgba(251, 191, 36, 0.55)";
    ctx.fillRect(hlPx - 0.5, 4, 1.5, h - 4);
    ctx.fillStyle = "#fbbf24";
    ctx.beginPath();
    ctx.moveTo(hlPx, 0.5);
    ctx.lineTo(hlPx + 3.5, 4);
    ctx.lineTo(hlPx, 7.5);
    ctx.lineTo(hlPx - 3.5, 4);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#0b0e14";
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
  deck.hotCues.forEach((ct) => {
    if (ct === null) return;
    ctx.fillStyle = "#facc15";
    ctx.fillRect((ct / deck.duration) * w, 0, 2.5, h);
  });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x - 1, 0, 2.5, h);
}

const ZOOM_TILE_SEC = 10;
const ZOOM_TILE_MAX = 14;

function getZoomTile(deck, tileIdx, pps, h, m) {
  const cache = state.zoomTileCache[deck.id];
  const step = state.ecoMode ? Math.max(2, Math.ceil(m.w / 360)) : m.w > 1250 ? 3 : 2;
  const tileW = Math.max(64, Math.ceil(ZOOM_TILE_SEC * pps));
  const key = `${tileIdx}_${tileW}_${h}_${step}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const off = document.createElement("canvas");
  off.width = tileW;
  off.height = h;
  const c = off.getContext("2d");
  const y = h / 2;
  const wave = deck.peaks;
  const count = wave.length / 3;
  const hz = count / deck.duration;
  const tileStart = tileIdx * ZOOM_TILE_SEC;
  const stride = step / pps;

  const makeGrad = (cols) => {
    const g = c.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, cols[0]); g.addColorStop(0.28, cols[1]);
    g.addColorStop(0.5, cols[2]);
    g.addColorStop(0.72, cols[1]); g.addColorStop(1, cols[0]);
    return g;
  };
  const peakG = makeGrad(m.peakColors);
  const bandG = makeGrad(m.bandColors);
  const nCols = Math.ceil(tileW / step);
  const heights = new Float32Array(nCols);
  const inners = new Float32Array(nCols);
  const brights = new Float32Array(nCols);

  for (let ci = 0; ci < nCols; ci++) {
    const t0 = tileStart + ci * stride;
    if (t0 >= deck.duration) break;
    const lo = Math.min(count - 1, Math.floor(t0 * hz));
    const hi = Math.min(count, Math.max(lo + 1, Math.floor((t0 + stride) * hz)));
    let top = lo, sum = 0;
    for (let j = lo; j < hi; j++) {
      sum += wave[3 * j];
      if (wave[3 * j] > wave[3 * top]) top = j;
    }
    const amp = wave[3 * top] * 0.58 + (sum / (hi - lo)) * 0.42;
    if (amp < 0.0005) continue;
    const bass = wave[3 * top + 1], treble = wave[3 * top + 2];
    const hh = Math.max(0.8, y * amp * 0.8);
    heights[ci] = hh;
    inners[ci] = hh * (0.53 + 0.38 * bass);
    brights[ci] = hh * (0.11 + 0.46 * treble);
  }

  c.fillStyle = peakG;
  for (let ci = 0; ci < nCols; ci++) {
    const hh = heights[ci];
    if (hh > 0) c.fillRect(ci * step, y - hh, step, hh * 2);
  }
  c.fillStyle = bandG;
  const bw = Math.max(1, step - 0.32);
  for (let ci = 0; ci < nCols; ci++) {
    const hh = inners[ci];
    if (hh > 0) c.fillRect(ci * step, y - hh, bw, hh * 2);
  }
  c.fillStyle = m.light;
  const cw = Math.max(1, step - 0.35);
  for (let ci = 0; ci < nCols; ci++) {
    const hh = brights[ci];
    if (hh > 0) c.fillRect(ci * step, y - hh, cw, hh * 2);
  }

  if (cache.size >= ZOOM_TILE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, off);
  return off;
}

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
function drawWaveformZoom(canvas, deck) {
  if (!canvas) return;
  const m = ensureCanvasSize(canvas, 720, 100);
  const { ctx, w, h, horizon, accent, light, glowSprite, glowRadius } = m;
  const y = h / 2, center = Math.floor(w / 2), a = deck.id === "A";
  ctx.fillStyle = horizon;
  ctx.fillRect(0, 0, w, h);
  const wave = deck.peaks;
  if (!wave || !deck.duration) return;

  const cur = deck.slip.hand?.pos ?? deck.getCurrentTime();
  const span = 9.5, start = cur - span / 2, pps = w / span;
  const beat = 60 / Math.max(50, deck.baseBpm);
  const phase = (cur - deck.beatOffset) / beat;
  const count = wave.length / 3, hz = count / deck.duration;
  const at = Math.min(count - 1, Math.max(0, Math.floor(cur * hz))) * 3;
  const now = engine.ctx?.currentTime ?? 0;
  const since = now - Math.max(deck.slip.cut?.at ?? -10, deck.slip.lastRemixHit(now), performancePads.lastHit(deck.id, now));
  const hit = !reduceMotion.matches && deck.isPlaying && since >= 0 && since < 0.35 ? 1 - since / 0.35 : 0;
  const beatPower = !reduceMotion.matches && deck.isPlaying && !deck.slip.hand
    ? Math.max(0, 1 - (phase - Math.floor(phase)) / 0.43) * Math.min(1, (wave[at] || 0) * 1.4) : 0;
  const pulse = Math.max(hit, beatPower);

  // Centerline + beatgrid
  ctx.fillStyle = "#465568";
  ctx.fillRect(0, Math.floor(y), w, 1);
  for (let n = Math.ceil((start - deck.beatOffset) / beat); n < phase + span / beat / 2; n++) {
    const x = Math.round((n * beat + deck.beatOffset - start) * pps);
    const major = n % 4 === 0;
    ctx.fillStyle = major ? (a ? "#5e3044" : "#1b4961") : "#839ccb24";
    ctx.fillRect(x, 0, 1, h);
    ctx.fillStyle = major ? accent : "#495769";
    ctx.fillRect(x - (major ? 2 : 0), 0, major ? 5 : 1, major ? 3 : 4);
    if (major) ctx.fillRect(x - 2, h - 3, 5, 3);
  }

  // Active loop highlight
  if (deck.loopActive && deck.loopEnd > deck.loopStart) {
    const x1 = (deck.loopStart - start) * pps, x2 = (deck.loopEnd - start) * pps;
    ctx.fillStyle = "#ae63f43b";
    ctx.fillRect(x1, 0, x2 - x1, h);
    ctx.fillStyle = "#bf9dff";
    ctx.fillRect(x1, 0, 2, h); ctx.fillRect(x2 - 2, 0, 2, h);
  }

  // Blit cached 10s offscreen waveform tiles (ZERO per-frame Path2D or peak rescan!)
  const firstTile = Math.max(0, Math.floor(start / ZOOM_TILE_SEC));
  const lastTile = Math.min(Math.floor(deck.duration / ZOOM_TILE_SEC), Math.floor((start + span) / ZOOM_TILE_SEC));
  for (let ti = firstTile; ti <= lastTile; ti++) {
    const tile = getZoomTile(deck, ti, pps, h, m);
    const dx = Math.round((ti * ZOOM_TILE_SEC - start) * pps);
    ctx.drawImage(tile, dx, 0);
  }

  // Visual Upgrade (c): Remix/Loop 2-Beat Neon Slice Bracket Overlay
  const remixCut = deck.slip?.cut?.remix ? deck.slip.cut : null;
  const phrase = deck.slip?.phrase;
  if (remixCut || phrase) {
    const sliceDur = beat * 2;
    const sliceStart = phrase?.at ?? Math.max(0, cur - sliceDur);
    const x1 = Math.round((sliceStart - start) * pps);
    const sw = Math.max(12, Math.round(sliceDur * pps));
    if (x1 + sw > 0 && x1 < w) {
      const neon = remixCut ? (remixCut.slot === 6 ? "#38ef7d" : "#22d3ee") : "#a855f7";
      ctx.fillStyle = remixCut ? "rgba(34, 211, 238, 0.14)" : "rgba(168, 85, 247, 0.08)";
      ctx.fillRect(x1, 2, sw, h - 4);
      ctx.strokeStyle = neon;
      ctx.lineWidth = remixCut ? 1.6 : 1;
      ctx.strokeRect(x1 + 0.5, 2.5, sw - 1, h - 5);
      if (remixCut && (remixCut.slot === 2 || remixCut.slot === 6)) {
        // Accelerated roll slice dividers
        ctx.fillStyle = neon;
        for (let k = 1; k < 4; k++) ctx.fillRect(x1 + Math.round((sw * k) / 4), 2, 1, h - 4);
      } else if (remixCut && remixCut.slot === 3) {
        // Reverse indicator chevron
        ctx.fillStyle = "#fde047";
        ctx.fillRect(x1 + 4, 5, Math.max(8, sw - 8), 2);
      }
    }
  }

  // Played dark veil
  ctx.fillStyle = "#03071655";
  ctx.fillRect(0, 0, center, h);

  // Beat pulse via cached offscreen glow sprite (ZERO per-frame createRadialGradient!)
  if (pulse > 0.015 && glowSprite) {
    ctx.globalAlpha = pulse * 0.53;
    ctx.drawImage(glowSprite, center - glowRadius, 0);
    if (h >= 48 && hit > 0.05) {
      ctx.strokeStyle = light;
      ctx.lineWidth = 1.6;
      ctx.globalAlpha = hit * 0.85;
      ctx.beginPath();
      for (let k = 0; k < 10; k++) {
        const angle = (k + 0.5) * Math.PI / 5, dx = Math.cos(angle), dy = Math.sin(angle) * 0.61;
        const r = glowRadius * (0.32 + 0.62 * (1 - hit));
        ctx.moveTo(center + dx * r, y + dy * r);
        ctx.lineTo(center + dx * (r + 9), y + dy * (r + 9));
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // Hot Cue markers (only when any cue is visible in window)
  let cueFontSet = false;
  for (let i = 0; i < deck.hotCues.length; i++) {
    const ct = deck.hotCues[i];
    if (ct === null) continue;
    const x = Math.round((ct - start) * pps);
    if (x < -14 || x > w) continue;
    if (!cueFontSet) { ctx.font = '800 10px "Segoe UI",sans-serif'; cueFontSet = true; }
    ctx.fillStyle = "#ffce65"; ctx.fillRect(x, 0, 1, h); ctx.fillRect(x, 0, 13, 13);
    ctx.fillStyle = "#070a11"; ctx.fillText(String(i + 1), x + 3, 10);
  }

  // Sparse 2-second time ruler on tall waveforms
  if (h > 78) {
    ctx.font = '600 9px "Segoe UI",sans-serif';
    ctx.fillStyle = "#9bb0ca";
    const spacing = 2;
    for (let sec = Math.ceil(Math.max(0, start) / spacing) * spacing; sec <= Math.min(deck.duration, start + span); sec += spacing) {
      const x = Math.round((sec - start) * pps);
      if (x < 18 || x > w - 18 || Math.abs(x - center) < 20) continue;
      ctx.fillText(fmtTime(sec), x - 12, h - 5);
    }
  }

  // Playhead
  ctx.fillStyle = accent + "68"; ctx.fillRect(center - 3, 0, 7, h);
  ctx.fillStyle = deck.slip.hand ? "#ffe485" : "#f5faff";
  ctx.fillRect(center, 0, 1.5, h);
  ctx.beginPath();
  for (const edge of [0, h]) {
    ctx.moveTo(center - 5, edge); ctx.lineTo(center + 6, edge); ctx.lineTo(center + 0.5, edge === 0 ? 6 : h - 6);
  }
  ctx.fill();
}

// Visual Upgrade (a): Dual-Deck 18px Stacked Parallel Beat-Align Waveform Strip
function drawBeatAlignStrip(canvas) {
  if (!canvas || state.browserExpanded) return;
  const { ctx, w, h } = ensureCanvasSize(canvas, 240, 18);
  const mid = Math.floor(h / 2);
  ctx.fillStyle = "#060910";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "rgba(148,163,184,0.22)";
  ctx.fillRect(0, mid, w, 1);

  const span = 5.0; // +/- 2.5 seconds around playhead
  const pps = w / span;
  const drawHalf = (deck, isTop) => {
    const wave = deck.peaks;
    if (!wave || !deck.duration) return;
    const cur = deck.slip.hand?.pos ?? deck.getCurrentTime();
    const start = cur - span / 2;
    const count = wave.length / 3;
    const hz = count / deck.duration;
    ctx.fillStyle = isTop ? "#ff546f" : "#30d7fa";
    for (let px = 0; px < w; px += 2) {
      const t = start + px / pps;
      if (t < 0 || t >= deck.duration) continue;
      const bi = Math.min(count - 1, Math.floor(t * hz));
      const amp = wave[bi * 3];
      if (amp < 0.04) continue;
      const bh = Math.max(1, Math.round(amp * (mid - 1)));
      if (isTop) ctx.fillRect(px, mid - bh, 1.6, bh);
      else ctx.fillRect(px, mid + 1, 1.6, bh);
    }
    // Major beat ticks
    const beat = 60 / Math.max(50, deck.baseBpm);
    ctx.fillStyle = isTop ? "#ffd2da" : "#c7f4ff";
    const firstN = Math.ceil((start - deck.beatOffset) / beat);
    const lastN = Math.floor((start + span - deck.beatOffset) / beat);
    for (let n = firstN; n <= lastN; n++) {
      const x = Math.round((n * beat + deck.beatOffset - start) * pps);
      ctx.fillRect(x, isTop ? 0 : h - 3, 1, 3);
    }
  };
  drawHalf(engine.deckA, true);
  drawHalf(engine.deckB, false);
  const cx = Math.floor(w / 2);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(cx, 0, 1.5, h);
}

// Visual Upgrade (d): Dynamic Sleeve Aura (1-time 1x1 accent extraction per track!)
const tintSampleCanvas = document.createElement("canvas");
tintSampleCanvas.width = tintSampleCanvas.height = 1;
const tintSampleCtx = tintSampleCanvas.getContext("2d", { willReadFrequently: true });

function applyDynamicSleeveAura(side, imgOrNull) {
  const panel = $("deckPanel" + side);
  if (!panel) return;
  if (!imgOrNull) {
    panel.style.removeProperty("--deck-tint");
    return;
  }
  try {
    tintSampleCtx.clearRect(0, 0, 1, 1);
    tintSampleCtx.drawImage(imgOrNull, 0, 0, 1, 1);
    const [r, g, b] = tintSampleCtx.getImageData(0, 0, 1, 1).data;
    // Boost saturation gently while keeping contrast dark & readable
    const max = Math.max(r, g, b, 1);
    const boost = max < 110 ? 110 / max : 1;
    const rr = Math.min(255, Math.round(r * boost));
    const gg = Math.min(255, Math.round(g * boost));
    const bb = Math.min(255, Math.round(b * boost));
    panel.style.setProperty("--deck-tint", `rgba(${rr}, ${gg}, ${bb}, 0.28)`);
  } catch {
    panel.style.removeProperty("--deck-tint");
  }
}

// Only two small textures are retained. Full-size cover art is sampled once.
const recordCache = new WeakMap();
function recordLabel(img, side, accent) {
  const ready = img && !img.hidden && img.complete && img.naturalWidth>0;
  const key = ready ? img.currentSrc : "";
  let cached = recordCache.get(img);
  if (cached?.key===key) return cached.canvas;
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=112;
  const c=canvas.getContext("2d");
  c.translate(56,56);
  const disk = (r,fill)=>{
    c.beginPath(); c.arc(0,0,r,0,2*Math.PI);
    c.fillStyle=fill; c.fill();
  };
  const sheen=c.createConicGradient(-1.75,0,0);
  for (const [p,col] of [[0,"#080a10"],[.1,"#262f40"],[.145,"#8794a9"],[.19,"#293447"],[.32,"#080910"],[.51,"#111827"],[.65,"#505c75"],[.75,"#17202d"],[1,"#080a10"]]) sheen.addColorStop(p,col);
  disk(55,sheen);
  for (let r=51;r>26;r-=3) {
    c.beginPath(); c.arc(0,0,r,0,2*Math.PI);
    c.lineWidth=1.6; c.strokeStyle="#0104149e"; c.stroke();
  }
  const label=ready ? 37 : 30;
  disk(label+2,"#060b11");
  c.save();
  c.beginPath(); c.arc(0,0,label,0,2*Math.PI); c.clip();
  if (ready) {
    const size=Math.min(img.naturalWidth,img.naturalHeight);
    c.drawImage(img,(img.naturalWidth-size)*.5,(img.naturalHeight-size)*.5,size,size,-label,-label,2*label,2*label);
    applyDynamicSleeveAura(side, img);
  } else {
    const gradient=c.createLinearGradient(-22,-25,22,22);
    gradient.addColorStop(0,side==="A"?"#ffb991":"#9efff3");
    gradient.addColorStop(.52,accent);
    gradient.addColorStop(1,side==="A"?"#ae0354":"#0753c4");
    disk(label,gradient);
    c.rotate(-.56);
    c.fillStyle="#180e2d8c"; c.fillRect(-30,7,60,7); c.fillRect(-30,17,60,3);
    c.fillStyle="#fff9"; c.fillRect(-9,-21,18,3);
    applyDynamicSleeveAura(side, null);
  }
  c.restore();
  disk(7,"#fff9"); disk(4,"#09111b");
  c.fillStyle="#ffffff"; c.fillRect(-2.6,-53,5.2,13);
  recordCache.set(img,{key,canvas});
  return canvas;
}

// Visual Upgrade (b): Vinyl Scratch Trail & Tonearm Needle-Drop Glow
function drawMiniJog(canvas, deck, accent) {
  if (!canvas) return;
  const {ctx,w,h}=ensureCanvasSize(canvas,56,56);
  const r=Math.min(w,h)*.384, tau=Math.PI*2;
  const pos=deck.slip.hand?.pos ?? deck.getCurrentTime();
  const deltaPos = pos - (prevJogPos[deck.id] || 0);
  prevJogPos[deck.id] = pos;
  jogVelocity[deck.id] = jogVelocity[deck.id] * 0.72 + deltaPos * 0.28;
  const running=deck.isPlaying && !!deck.buffer;
  const beat=(pos-deck.beatOffset)*deck.baseBpm/60;
  const now=engine.ctx?.currentTime ?? 0;
  const elapsed=now-Math.max(deck.slip.lastRemixHit(now),performancePads.lastHit(deck.id,now));
  const impact=Math.max(0,1-elapsed/.205);
  const pulse=reduceMotion.matches?0:Math.max(impact,running?Math.max(0,1-(beat-Math.floor(beat))/.45):0);
  const color=deck.slip.hand?"#ffce6a":accent;
  ctx.clearRect(0,0,w,h);
  ctx.save(); ctx.translate(w/2,h/2);
  const ring=(radius,alpha,weight,from=0,to=tau,ink=color)=>{
    ctx.beginPath();ctx.arc(0,0,radius,from,to);
    ctx.globalAlpha=alpha;ctx.strokeStyle=ink;ctx.lineWidth=weight;ctx.stroke();
  };
  if (pulse>.01) {
    const p=1-pulse;
    ring(r*(1.04+.25*p),pulse*.55,1);
    ctx.strokeStyle=color; ctx.globalAlpha=pulse;
    ctx.lineWidth=1.6; ctx.lineCap="round";
    ctx.beginPath();
    for(let i=0;i<12;i++){
      const a=tau*i/12 + (Math.floor(beat)%2)*.21, x=Math.cos(a), y=Math.sin(a);
      const start=r+1.4+1.5*p, length=r*((i%2?.14:.22)+.04*impact);
      ctx.moveTo(x*start,y*start); ctx.lineTo(x*(start+length),y*(start+length));
    }
    ctx.stroke();
    ctx.fillStyle=deck.id==="A"?"#ffd8a4":"#c6fff3";
    for(let i=0;i<6;i++){
      const a=tau*(i+.14)/6+.26*p, d=r*(1.13+.16*p);
      ctx.beginPath();ctx.arc(d*Math.cos(a),d*Math.sin(a),.78+.6*impact,0,tau);ctx.fill();
    }
  }
  ctx.globalAlpha=1;
  ctx.save();
  // Source time stays still at pause and moves backwards under a scratch.
  const rot = reduceMotion.matches ? 0 : pos*tau/2.7;
  if (rot) ctx.rotate(rot);
  const texture=recordLabel(hotDom.decks[deck.id].wfThumb,deck.id,accent);
  ctx.drawImage(texture,-r,-r,r*2,r*2);
  ctx.restore();

  // Velocity-scaled vinyl scratch trail arc (scratching or backspin)
  const vel = jogVelocity[deck.id];
  if (!reduceMotion.matches && (deck.slip.hand || Math.abs(vel) > 0.08)) {
    const headA = rot - Math.PI / 2;
    const sweep = Math.max(-1.8, Math.min(1.8, vel * 9));
    if (Math.abs(sweep) > 0.06) {
      ring(r + 2.2, Math.min(0.95, Math.abs(sweep) * 0.7), 2.2, sweep > 0 ? headA - sweep : headA, sweep > 0 ? headA : headA - sweep, "#ffcf66");
    }
  }

  // Tonearm needle-drop micro animation on track load (450ms)
  const loadAge = performance.now() - (deckLoadAnimTs[deck.id] || 0);
  if (!reduceMotion.matches && deck.buffer && loadAge >= 0 && loadAge < 480) {
    const t = 1 - Math.pow(1 - loadAge / 480, 3);
    const armAngle = -0.35 + t * 0.52;
    ctx.save();
    ctx.globalAlpha = 1 - Math.max(0, (loadAge - 320) / 160);
    ctx.strokeStyle = "#fde68a";
    ctx.lineWidth = 1.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(r * 0.92, -r * 0.85);
    ctx.lineTo(Math.cos(armAngle) * r * 0.72, Math.sin(armAngle) * r * 0.72);
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(Math.cos(armAngle) * r * 0.72, Math.sin(armAngle) * r * 0.72, 2.2, 0, tau);
    ctx.fill();
    ctx.restore();
  }

  ctx.globalAlpha = 1;
  ring(r,.9,1,0,tau,"#465570");
  ring(r,.27+.44*pulse,1.2);
  if(deck.duration) ring(r,1,1.65,-Math.PI/2,-Math.PI/2+tau*pos/deck.duration);
  ctx.restore();
}

let lastFrameTs = 0;
let padsMoving = false;
let lastLedSyncTs = 0;
let lastAutoDjCheckTs = 0;

// ==================== AUTO-NEXT ENGINE, MAGIC & MONITOR EARPHONE UI ====================
function getActivePlaylistPool() {
  if(state.isAndroid && state.activeDockTab==="tabOnline")return {kind:"online",items:[]};
  if (state.activeDockTab === "tabYouTubeWeb") return {kind:"local",items:[]};
  if (state.activeDockTab === "tabCached") return { kind: "cached", items: state.cachedOnline };
  if (state.activeDockTab === "tabOnline") return { kind: "online", items: state.onlineResults };
  // Includes the unloaded part of the virtual table. An empty directory/search stays empty.
  return { kind: "local", items: state.studioRows };
}

function pickNextTrackForDeck(currentTrackId) {
  const { kind, items } = getActivePlaylistPool();
  if (!items.length) return null;
  const playable = t => !t.isFolder && !t.isParentUp;
  if (state.autoNext.order === "shuffle") {
    const candidates = items.filter(t => playable(t) && t.id !== currentTrackId);
    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    if (chosen) return { kind, track: chosen };
  }
  const curIdx = !currentTrackId ? -1 : items[state.selectedIndex]?.id === currentTrackId
    ? state.selectedIndex : items.findIndex(t => t.id === currentTrackId);
  for (let i = curIdx + 1; i < items.length; i++) {
    if (playable(items[i])) return { kind, track: items[i] };
  }
  const first = state.autoNext.loopList && items.find(playable);
  return first ? { kind, track: first } : null;
}

function followPlayingRow(picked) {
  const { kind, items } = getActivePlaylistPool();
  if (kind !== picked.kind) return;
  const index = items.findIndex(t => t.id === picked.track.id && !t.isFolder);
  if (index < 0) return;
  if (kind === "local") {
    selectStudioRow(index, true);
    return;
  }
  const cached = kind === "cached";
  const list = $(cached ? "cachedOnlineList" : "onlineResultsList");
  if (cached) state.cachedSelectedIndex = index;
  else state.onlineSelectedIndex = index;
  list?.querySelector(".selected")?.classList.remove("selected");
  const row = list?.children[index];
  row?.classList.add("selected");
  row?.scrollIntoView({ block: "nearest", behavior: "auto" });
}

function getPrimaryActiveDeckId() {
  const pA = engine.deckA.isPlaying;
  const pB = engine.deckB.isPlaying;
  if (pA && !pB) return "A";
  if (pB && !pA) return "B";
  if (Boolean(engine.deckA.buffer) !== Boolean(engine.deckB.buffer)) return engine.deckA.buffer ? "A" : "B";
  return engine.crossfader <= 0.5 ? "A" : "B";
}

function hasDeckAudio(d) {
  return Boolean(d && (d.buffer || d.mix));
}

function isIdleDeckFreshQueued(idleDeck, activeDeck, picked) {
  if (!idleDeck || !hasDeckAudio(idleDeck) || idleDeck.isPlaying) return false;
  if (!picked || idleDeck.track?.id !== picked.track.id) return false;
  if (state.deckAlreadyPlayed[idleDeck.id]) return false;
  if (activeDeck?.track?.id && idleDeck.track?.id === activeDeck.track.id) return false;
  return idleDeck.getCurrentTime() < 5 && idleDeck.duration > 1;
}

function updateNextTrackPreview() {
  const badge = $("nextTrackBadge");
  const btn = $("btnAutoDj");
  const mixBtn = $("btnMixerAutoNext");
  const on = Boolean(state.autoNext.enabled);
  const videoHint=ytInlineState.open ? videoNext?.sync() : "";
  const modeLabel = state.autoNext.mode === "instant" ? "끝나면 교대" : `${state.autoNext.leadSec || 12}초전 믹싱`;
  if (btn) {
    btn.classList.toggle("active", on);
    btn.textContent = videoHint || (on ? `자동넘김 ON (${modeLabel})` : "자동넘김 OFF");
  }
  if (mixBtn) {
    mixBtn.classList.toggle("active", on);
    mixBtn.textContent = on ? "자동넘김 ON" : "자동넘김 OFF";
  }
  if (!badge) return;
  if (videoHint) {
    badge.textContent=on ? videoHint+" · 곡 종료 시" : "YouTube";
    badge.classList.toggle("armed",on);
    badge.classList.remove("countdown");
    return;
  }
  const activeId = getPrimaryActiveDeckId();
  const activeDeck = engine.getDeck(activeId);
  const idleDeck = engine.getDeck(activeId === "A" ? "B" : "A");

  let nextLabel = "NEXT: 대기 목록 없음";
  const picked = pickNextTrackForDeck(activeDeck.track?.id);
  if (picked && state.autoNext.mode === "instant") {
    nextLabel = `NEXT [Deck ${idleDeck.id}]: ${state.autoNext.order === "shuffle" ? "랜덤" : picked.track.title}`;
  } else if (isIdleDeckFreshQueued(idleDeck, activeDeck, picked)) {
    nextLabel = `NEXT [Deck ${idleDeck.id}]: ${idleDeck.track?.title || ""}`;
  } else if (picked) {
    nextLabel = state.autoNext.order === "shuffle" ? `NEXT (랜덤): ${picked.track.title}` : `NEXT: ${picked.track.title}`;
  }

  let countdownMode = false;
  if (on && picked && activeDeck.isPlaying && activeDeck.duration > 2) {
    const rem = Math.max(0, activeDeck.duration - activeDeck.getCurrentTime());
    const effectiveLead =
      state.autoNext.mode === "instant"
        ? Math.min(1.5, Math.max(0.6, activeDeck.duration * 0.16))
        : Math.min(Number(state.autoNext.leadSec) || 12, Math.max(1.8, activeDeck.duration * 0.28));
    const secToGo = Math.max(0, Math.ceil(rem - effectiveLead));
    if (engine.autoMixActive) {
      nextLabel = `[${activeId}->${idleDeck.id} 전환 중] ${nextLabel.replace(/^NEXT[^:]*:\s*/, "")}`;
      countdownMode = true;
    } else if (secToGo <= 30) {
      nextLabel = `[${secToGo}초 후 ${idleDeck.id}로] ${nextLabel.replace(/^NEXT[^:]*:\s*/, "")}`;
      countdownMode = true;
    }
  }

  badge.textContent = nextLabel;
  badge.classList.toggle("armed", on && !countdownMode);
  badge.classList.toggle("countdown", on && countdownMode);
}

function syncAutoNextSettingsUI() {
  const an = state.autoNext;
  engine.setAutoDj(an.enabled);
  if (state.isAndroid) $("btnYtAutoNext")?.classList.toggle("active", an.enabled);
  if ($("chkAutoNextEnabled")) $("chkAutoNextEnabled").checked = Boolean(an.enabled);
  if ($("selAutoNextMode")) $("selAutoNextMode").value = an.mode || "mix";
  if ($("rngAutoNextLead")) $("rngAutoNextLead").value = String(an.leadSec || 12);
  if ($("valAutoNextLead")) $("valAutoNextLead").textContent = String(an.leadSec || 12);
  if ($("selAutoNextOrder")) $("selAutoNextOrder").value = an.order || "sequential";
  if ($("chkAutoNextLoop")) $("chkAutoNextLoop").checked = an.loopList !== false;

  if ($("selMixerAutoNextMode")) $("selMixerAutoNextMode").value = an.mode || "mix";
  if ($("btnMixerAutoNextOrder")) {
    const isShuf = an.order === "shuffle";
    $("btnMixerAutoNextOrder").textContent = isShuf ? "랜덤" : "순차";
    $("btnMixerAutoNextOrder").classList.toggle("active", isShuf);
  }
  const topSel = $("selTopAutoNextRule");
  if (topSel) {
    if (an.mode === "instant") {
      topSel.value = "instant:0";
    } else {
      const lead = Number(an.leadSec) || 12;
      const choices = [5, 10, 12, 18];
      const closest = choices.reduce((a, b) => (Math.abs(b - lead) < Math.abs(a - lead) ? b : a), 12);
      topSel.value = `mix:${closest}`;
    }
  }
  updateNextTrackPreview();
}

let monitorRequest = 0, monitorPending = false;
let monitorSeen = "off", consoleAudioId = "", activeOutputSinkId = "";
const HERCULES_AUDIO_OUT_RE = /06f8:b11a|hercules.*universal\s*dj|djherculesmix/i;
const HERCULES_AUDIO_IN_RE = /06f8:b11a|hercules|djherculesmix/i;

function extractParenAdapter(label) {
  if (!label) return "";
  const cleaned = String(label).replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, "").trim();
  const m = cleaned.match(/\(([^()]{3,})\)\s*$/);
  return m ? m[1].trim().toLowerCase() : "";
}

async function enumerateAudioDevicesSafe(allowPrompt = false) {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  let devices = await navigator.mediaDevices.enumerateDevices();
  if (!allowPrompt) return devices;
  const outs = devices.filter((d) => d.kind === "audiooutput");
  const hasNamedExplicit = outs.some(
    (d) => d.deviceId && !["default", "communications"].includes(d.deviceId) && Boolean(d.label)
  );
  if (!hasNamedExplicit && navigator.mediaDevices.getUserMedia) {
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      // Denied or no capture device; fall back to whatever enumerateDevices provides.
    } finally {
      if (stream) {
        try { stream.getTracks().forEach((t) => t.stop()); } catch {}
      }
    }
    devices = await navigator.mediaDevices.enumerateDevices();
  }
  return devices;
}

function findHerculesAudioOutputs(devices) {
  const list = Array.isArray(devices) ? devices : [];
  const outs = list.filter(
    (d) => d.kind === "audiooutput" && d.deviceId && !["default", "communications"].includes(d.deviceId)
  );
  if (!outs.length) return [];

  const direct = outs.filter((d) => HERCULES_AUDIO_OUT_RE.test(d.label || ""));
  if (direct.length) return direct;

  const hercInputs = list.filter((d) => d.kind === "audioinput" && HERCULES_AUDIO_IN_RE.test(d.label || ""));
  if (!hercInputs.length) return [];

  const groupIds = new Set(hercInputs.map((d) => d.groupId).filter(Boolean));
  const byGroup = outs.filter((d) => d.groupId && groupIds.has(d.groupId));
  if (byGroup.length) return byGroup;

  const adapters = new Set(hercInputs.map((d) => extractParenAdapter(d.label)).filter(Boolean));
  if (!adapters.size) return [];
  return outs.filter((d) => {
    const ad = extractParenAdapter(d.label);
    return ad && adapters.has(ad);
  });
}

function syncAuxiliaryAudioSink(sinkId) {
  const target = !sinkId || sinkId === "default" ? "" : String(sinkId);
  if (typeof ytLiveAudio?.setSinkId === "function") {
    ytLiveAudio.setSinkId(target).catch(() => {});
  }
}

let lastEmptyFxTipTs = 0;
let autoAudioModeRestored = false;
let autoAudioModeTimer = 0;
function manualRouting() {
  monitorRequest++;
  monitorPending = false;
  consoleAudioId = "";
  autoAudioModeRestored = true;
  clearTimeout(autoAudioModeTimer);
  autoAudioModeTimer = 0;
  if (state.previewTrackId) stopPreview();
}
async function restoreComputerOutput({ persist = true } = {}) {
  manualRouting();
  const revision = monitorRequest;
  await engine.setMonitorMode("off");
  if (revision !== monitorRequest) return;
  const ok = await engine.setOutputDevice("default");
  if (revision !== monitorRequest) return;
  if (ok) {
    activeOutputSinkId = "";
    syncAuxiliaryAudioSink("");
    if (persist) {
      if (state.settings) state.settings.preferredAudioMode = "pc";
      saveSettingsToServer({ preferredAudioMode: "pc" });
    }
  }
  syncMonitorUI();
  refreshAudioOutputs(false);
  showToast(ok ? "마스터 · Windows 기본 스피커" : "기본 스피커를 열지 못했습니다. 출력 장치를 선택하세요.");
}
// This is the only path that selects a USB master on behalf of the user.
// Changing PFL, starting the program or connecting a controller never calls it unless user explicitly saved preferredAudioMode="hercules4ch".
async function routeConsoleAudio({ silent = false, persist = true } = {}) {
  manualRouting();
  const request = monitorRequest;
  const current = () => request === monitorRequest;
  const original = engine.ctx?.sinkId || "default";
  monitorPending = true;
  try {
    const devices = await enumerateAudioDevicesSafe(!silent);
    if (!current()) return false;
    const matches = findHerculesAudioOutputs(devices);
    if (matches.length !== 1) {
      if (!silent) showToast("허큘리스 본체를 하나만 연결한 뒤 다시 선택하세요.");
      return false;
    }
    const id = matches[0].deviceId;
    const ok = await engine.setOutputDevice(id);
    if (!current()) return false;
    const ready = ok && await engine.setMonitorMode("multichannel");
    if (!current()) return false;
    if (!ready) {
      await engine.setOutputDevice(original);
      syncAuxiliaryAudioSink(original);
      if (current() && !silent) showToast("본체 4채널을 열 수 없어 이전 스피커로 돌아갑니다.");
      return false;
    }
    consoleAudioId = id;
    activeOutputSinkId = id;
    syncAuxiliaryAudioSink(id);
    if (persist) {
      if (state.settings) state.settings.preferredAudioMode = "hercules4ch";
      saveSettingsToServer({ preferredAudioMode: "hercules4ch" });
    }
    showToast(silent ? "허큘리스 본체 4CH 출력 자동 복원 (후면 1·2 / 헤드폰 3·4)" : "허큘리스 후면 1·2 마스터 / 헤드폰 3·4 PFL");
    return true;
  } catch {
    if (current()) {
      await engine.setOutputDevice(original);
      syncAuxiliaryAudioSink(original);
      if (current() && !silent) showToast("허큘리스 출력 연결 실패 · 스피커 설정을 확인하세요.");
    }
    return false;
  } finally {
    if (current()) {
      monitorPending = false;
      syncMonitorUI();
      refreshAudioOutputs(false);
    }
  }
}
function isHerculesDefault(devices,device) {
  const def=devices.find(d=>d.kind==="audiooutput" && d.deviceId==="default");
  return !def || !def.label || (def.groupId && def.groupId===device.groupId) ||
    (device.label && def.label.includes(device.label)) || HERCULES_AUDIO_OUT_RE.test(def.label);
}
function saveAudioChoice(value) {
  if (state.settings) state.settings.preferredAudioMode=value;
  saveSettingsToServer({preferredAudioMode:value});
}
async function routePcHeadphones({silent=false,persist=true}={}) {
  manualRouting();
  const req=monitorRequest;
  const current=()=>req===monitorRequest;
  monitorPending=true;
  try {
    const devs=await enumerateAudioDevicesSafe(!silent);
    if (!current()) return false;
    const candidates=findHerculesAudioOutputs(devs);
    if (candidates.length!==1) {
      if (!silent) showToast("허큘리스 본체 연결을 확인해 주세요.");
      return false;
    }
    const device=candidates[0];
    if (isHerculesDefault(devs,device)) {
      showToast("Windows 기본 출력을 PC 스피커로 지정한 뒤 다시 눌러 주세요.");
      return false;
    }
    const ok=await engine.setOutputDevice("default");
    if (!current()) return false;
    if (!ok) throw new Error("No PC output");
    activeOutputSinkId="";
    syncAuxiliaryAudioSink("");
    const opened=await engine.setMonitorMode("pcHercules",device.deviceId);
    if (!current()) return false;
    if (!opened) throw new Error("No headphone output");
    if (persist) saveAudioChoice("pcHercules");
    if (!silent) showToast("PC 스피커 + 본체 헤드폰 · PFL A/B로 선택");
    return true;
  } catch {
    if (current()) showToast("본체 헤드폰 3·4채널을 열 수 없습니다. 출력 장치를 확인해 주세요.");
    return false;
  } finally {
    if (current()) {monitorPending=false;syncMonitorUI();refreshAudioOutputs(false);}
  }
}
async function outputDevicesChanged() {
  if (engine.monitorMode === "pcHercules") {
    const revision=monitorRequest;
    const id=engine.monitorDeviceId;
    const devices=await enumerateAudioDevicesSafe(false).catch(()=>[]);
    const unit=findHerculesAudioOutputs(devices).find(d=>d.deviceId===id);
    if (revision!==monitorRequest || engine.monitorMode!=="pcHercules") return;
    if (!unit || isHerculesDefault(devices,unit)) {
      manualRouting();
      await engine.setMonitorMode("off");
      syncMonitorUI();
      showToast("오디오 장치 변경 · 헤드폰 미리듣기 중지");
    }
  }
  const trackedId = consoleAudioId || activeOutputSinkId || (engine.ctx?.sinkId || "");
  if (trackedId && trackedId !== "default") {
    const devices = await enumerateAudioDevicesSafe(false).catch(() => null);
    const currentTracked = consoleAudioId || activeOutputSinkId || (engine.ctx?.sinkId || "");
    if (devices && trackedId === currentTracked && !devices.some((d) => d.kind === "audiooutput" && d.deviceId === trackedId)) {
      await restoreComputerOutput({ persist: false });
      showToast("본체 연결이 끊겨 PC 기본 출력으로 복귀했습니다.");
    }
  }
  if ($("dlgSettings")?.open) refreshAudioOutputs(false);
}
function toggleConsoleMonitor() {
  // A monitor shortcut must not silently replace the audience's speakers.
  if (monitorPending) return;
  if (engine.monitorMode === "off") {
    if (!$("dlgSettings")?.open) $("btnQuickMonitor")?.click();
    return;
  }
  manualRouting();
  if (engine.monitorMode==="pcHercules") saveAudioChoice("pc");
  engine.setMonitorMode("off").then(syncMonitorUI);
  showToast("헤드폰 모니터 꺼짐 · 마스터 스피커 유지");
}
function toggleDeckPfl(deck) {
  deck.setPfl(!deck.pfl);
  if (deck.pfl && engine.monitorMode === "off" && !monitorPending)
    showToast("PFL 대기 · 스피커는 유지됩니다. 출력 설정에서 헤드폰 방식을 선택하세요.");
}
function syncMonitorUI() {
  const mode = engine.monitorMode || "off";
  if (monitorSeen !== mode && state.previewTrackId) stopPreview();
  monitorSeen = mode;
  const btn = $("btnQuickMonitor");
  if (btn) {
    const labels = {
      off: engine.ctx?.sinkId ? "출력: 지정 장치" : "출력: PC 기본",
      pcHercules: "PC + 본체 헤드폰",
      separate: "이어폰: 분리 출력",
      multichannel: "이어폰: 본체 4CH",
      split: "이어폰: 스플릿",
    };
    btn.textContent = labels[mode] || labels.off;
    btn.classList.toggle("active", mode !== "off");
  }
  const pcHp=$("btnPcHeadphones");
  if (pcHp) {
    pcHp.classList.toggle("active",mode==="pcHercules");
    pcHp.setAttribute("aria-pressed",String(mode==="pcHercules"));
  }
  const h4Btn = $("btnQuickHercules4ch");
  if (h4Btn) {
    const is4ch = mode === "multichannel";
    h4Btn.textContent = is4ch ? "본체 4CH ON" : "본체 4CH";
    h4Btn.classList.toggle("active", is4ch);
    h4Btn.setAttribute("aria-pressed", String(is4ch));
  }
  if ($("selMonitorMode")) $("selMonitorMode").value = mode;
  if ($("rngHeadphoneVol")) $("rngHeadphoneVol").value = String(engine.headphoneVolume);
  if ($("valHeadphoneVol")) $("valHeadphoneVol").textContent = `${Math.round(engine.headphoneVolume * 100)}%`;
  if ($("rngCueMix")) $("rngCueMix").value = String(engine.cueMix);
  if ($("valCueMix")) {
    const mst = Math.round(engine.cueMix * 100);
    $("valCueMix").textContent = `PFL ${100 - mst}% / 마스터 ${mst}%`;
  }
}

async function preloadNextTrackOnDeck(idleId, picked, activeDeck) {
  if (!picked || state.autoDjLoading || pendingDeckLoads.has(idleId) || engine.autoMixActive) return false;
  const idleDeck = engine.getDeck(idleId);
  if (!idleDeck || idleDeck.isPlaying) return false;
  const fromTrack = activeDeck?.track;
  state.autoDjLoading = true;
  try {
    const load = picked.kind === "online" ? loadOnlineTrackToDeck : loadServerTrackToDeck;
    const request = beginDeckLoad(idleId, () => !idleDeck.isPlaying && activeDeck?.track === fromTrack && !engine.autoMixActive);
    if (!request) return false;
    const ok = await load(picked.track, idleId, request);
    if (ok) updateNextTrackPreview();
    return Boolean(ok);
  } finally {
    state.autoDjLoading = false;
  }
}

async function advanceToNextTrack(fromDeckId, modeOverride = null) {
  if(ytInlineState.open)return showToast("YouTube 덱은 믹서 페이더로 직접 전환해 주세요.");
  const idleId = fromDeckId === "A" ? "B" : "A";
  const atEnd = modeOverride === "instant" && hasDeckAudio(engine.getDeck(fromDeckId));
  const busy = atEnd ? pendingDeckLoads.has(idleId) : pendingDeckLoads.size;
  if (state.autoDjLoading || busy || engine.autoMixActive) return;
  const revision = transportRevision;
  const activeDeck = engine.getDeck(fromDeckId);
  const idleDeck = engine.getDeck(idleId);
  const mode = modeOverride || state.autoNext.mode || "mix";
  if (idleDeck.isPlaying) return;
  const pool = getActivePlaylistPool(), fromTrack = activeDeck.track;
  const { enabled, order, loopList } = state.autoNext;
  const originalMode = state.autoNext.mode;
  const validRun = () => !activeDeck.slip.hand && revision === transportRevision && originalMode === state.autoNext.mode &&
    enabled === state.autoNext.enabled && state.autoNext.order === order && state.autoNext.loopList === loopList &&
    getActivePlaylistPool().items === pool.items && !engine.autoMixActive;
  const stillCurrent = () => validRun() && activeDeck.track === fromTrack;

  // Only start on the same deck when BOTH decks are completely empty (first song).
  const firstSong = !hasDeckAudio(engine.deckA) && !hasDeckAudio(engine.deckB);
  if (firstSong) {
    const id = engine.crossfader <= 0.5 ? "A" : "B";
    const dest = engine.getDeck(id), other = engine.getDeck(id === "A" ? "B" : "A");
    const next = pickNextTrackForDeck(null);
    if (!next) {
      showToast("재생할 다음 노래가 없습니다.");
      return;
    }
    const allowed = () => validRun() && !other.isPlaying && !dest.isPlaying;
    state.autoDjLoading = true;
    try {
      const load = next.kind === "online" ? loadOnlineTrackToDeck : loadServerTrackToDeck;
      const request = beginDeckLoad(id, allowed);
      if (!request || !await load(next.track, id, request)) return;
      if (!validRun() || other.isPlaying || dest.isPlaying || !hasDeckAudio(dest)) return;
      dest.seek(dest.beatOffset || 0);
      dest.play(false);
      if (dest.isPlaying) followPlayingRow(next);
      updateNextTrackPreview();
    } finally {
      state.autoDjLoading = false;
    }
    return;
  }

  // Always alternate cleanly to the OPPOSITE deck (A -> B -> A -> B) for both "instant" and "mix"!
  const picked = pickNextTrackForDeck(activeDeck.track?.id);
  if (!picked) {
    if (!state.autoNext.enabled) showToast("재생할 다음 노래가 없습니다.");
    return;
  }
  const idleHasReadyOther = isIdleDeckFreshQueued(idleDeck, activeDeck, picked);

  state.autoDjLoading = true;
  try {
    if (!idleHasReadyOther) {
      showToast(`[자동넘김 ${fromDeckId}->${idleId}] ${picked.track.title}`);
      const load = picked.kind === "online" ? loadOnlineTrackToDeck : loadServerTrackToDeck;
      const request = beginDeckLoad(idleId, () => stillCurrent() && !idleDeck.isPlaying);
      if (!request || !await load(picked.track, idleId, request)) return;
    }

    if (!stillCurrent() || !hasDeckAudio(idleDeck) || idleDeck.isPlaying || idleDeck.track?.id !== picked.track.id) return;
    state.deckAlreadyPlayed[fromDeckId] = true;
    if (activeDeck.isPlaying) {
      if (mode === "instant") {
        engine.triggerAutoTransition(idleId === "B" ? "toB" : "toA", {
          durationSec: 1.5,
          style: "gentle",
          skipBeatSync: true,
        });
      } else {
        engine.triggerAutoTransition(idleId === "B" ? "toB" : "toA");
      }
    } else {
      // Track already reached EOF (trackEnded) or was stopped: launch opposite deck and glide crossfader smoothly!
      idleDeck.seek(idleDeck.beatOffset || 0);
      idleDeck.play(false);
      if (typeof engine.glideCrossfaderTo === "function") {
        engine.glideCrossfaderTo(idleId === "B" ? 1 : 0, 0.45);
      } else {
        engine.setCrossfader(idleId === "B" ? 1 : 0);
      }
    }
    if (idleDeck.isPlaying) followPlayingRow(picked);
    updateNextTrackPreview();
  } finally {
    state.autoDjLoading = false;
  }
}

const padLabels = [...BEAT_PATTERNS.map((p) => p.short), "빌드업"];
const padNames = [...BEAT_PATTERNS.map((p) => `${p.name} · ${p.hint}`), "빌드업 -> 드롭 (누르는 동안 가속 롤, 떼면 드롭!)"];
const shiftLabels = ["BABY", "DOUBLE", "CHIRP", "FLARE", "ROLL", "ECHO", "REVERSE", "WIKI"];
const shiftNames = ["한 번 긁기", "두 번 긁기", "짧게 끊어 긁기", "2박 스크래치", "1박 반복", "에코", "1박 역재생", "휘끼휘끼"];
const beatShiftLabels = ["끊기", "벌스/훅", "간단믹스", "자동필인", "BPM -", "BPM +", "1박 필인", "비트정지"];
const beatShiftNames = ["비트 끊기 (홀드)", "벌스 <-> 훅 전환", "간단믹스 (저음 자동컷)", "4마디 자동 필인", "BPM -5 / 배속 하향", "BPM +5 / 배속 상향", "1박 드럼 필인 + 드롭", "라이브 비트 정지"];
let padShift = false, funBank = false, remixBank = false;
function isBeatMode() {
  return !funBank && !remixBank && !state.tonePlayMode;
}
const remixLabels = ["한마디","두 번","연타","역재생","높게","낮게","클럽 믹스","전체 취소"];
const remixNames = ["방금 들린 두 박자를 새로 잡아 반복", "첫 박자 두 번", "점점 빠르게 연타", "거꾸로 재생", "음정을 올리며 연타", "음정을 내리며 연타", "필터 · 연타 · 에코 · 4박 뒤 드롭", "양쪽 덱 효과 취소 · 저장 구간 지우기"];
let activeRemixPad = null;
function updateRemixPanel() {
  const visible = remixBank && !panelShifted();
  let btn = null, cut = null;
  if (visible) {
    const a = engine.deckA.slip.cut, b = engine.deckB.slip.cut;
    const id = a?.remix && (!b?.remix || a.at >= b.at) ? "A" : b?.remix ? "B" : getPrimaryActiveDeckId();
    const deck = engine.getDeck(id);
    cut = deck.slip.cut;
    const status = cut?.remix ? remixLabels[cut.slot] : !deck.isPlaying ? "재생 대기" : deck.slip.phrase ? "저장됨" : "준비";
    const panel = $("magicPanel");
    if (panel.dataset.side !== id) panel.dataset.side = id;
    setTextDiff($("remixReadout"), id + " · " + status);
    if (cut?.remix) btn = $("beatPad"+cut.slot);
  }
  if (btn !== activeRemixPad) {
    activeRemixPad?.classList.remove("mix-running");
    activeRemixPad?.style.removeProperty("--progress");
    activeRemixPad = btn;
    btn?.classList.add("mix-running");
  }
  if (btn) {
    const nowCtx = engine.ctx?.currentTime ?? 0;
    const percent = Math.max(0, Math.min(100, Math.round(100*(nowCtx-cut.at)/(cut.end-cut.at)))) + "%";
    if (btn.style.getPropertyValue("--progress") !== percent) btn.style.setProperty("--progress",percent);
  }
}
function playRemix(slot, side) {
  if (slot === 7) {
    stopAllFX();
    flashPad($("beatPad7"));
    updateRemixPanel();
    return;
  }
  const id = side || getPrimaryActiveDeckId();
  const d = engine.getDeck(id);
  if (!d.isPlaying || !d.buffer || d.slip.hand) return showToast("덱 " + id + "에서 곡을 재생한 뒤 눌러 주세요.");
  if (!d.slip.remix(slot, slot === 6 ? performancePads.clubDrop() : null)) return showToast("음악을 불러오고 있어요. 한 박자 뒤에 다시 눌러 주세요.");
  flashPad($("beatPad"+slot));
  showHwHud(id+" · "+remixNames[slot],true);
  if (!engine.samplerVolume) showToast("효과음 볼륨이 0%입니다.");
  updateRemixPanel();
  markDirty(id);
}
const funLabels = SAMPLER_LABELS;
const sampleNames = [...LIVE_CLIPS.map(c => c.name + " · " + c.hint + (c.toggle ? " · 다시 누르면 정지" : "")), "서브 드롭 · 4박"];
const pulseTimers = new WeakMap();
function flashPad(btn) {
  if (!btn) return;
  clearTimeout(pulseTimers.get(btn));
  btn.classList.add("hit");
  pulseTimers.set(btn, setTimeout(()=>btn.classList.remove("hit"), 175));
}
// Show a held hardware SHIFT without latching it on the opposite deck.
function panelShifted() {
  return padShift || (midi.magicMode && (midi.shiftA || midi.shiftB));
}
function setPanelShift(enabled) {
  padShift = enabled;
  renderPanelLabels();
}
const tonePlayLabels = ["-2st", "0st", "+2st", "+4st", "+5st", "+7st", "+9st", "+12st"];
const scratchGateNames = ["OFF", "1/16", "1/32", "3연음"];

function renderSamplerDeckC() {
  const sampBox = $("samplerGridA");
  if (!sampBox) return;
  const titleEl = $("samplerTitleA");
  const hintEl = $("samplerHintA");
  sampBox.innerHTML = "";
  if (state.leftSamplerQuickSongs) {
    if (titleEl) titleEl.textContent = "QUICK SONG A (왼쪽 패드 1~8)";
    if (hintEl) hintEl.textContent = "클릭: 즉시재생 · Shift: 대기 · 콘솔 왼쪽 SAMPLER";
    for (let idx = 0; idx < 8; idx++) {
      const s = state.quickSlots[idx] || { slot: idx, label: "", path: "", startSec: 0, missing: false, track: null };
      const hasTrack = Boolean(s.track && !s.missing);
      const label = hasTrack ? (s.label || s.track.title || s.track.name || `퀵송 ${idx + 1}`) : s.missing ? "파일 없음" : "빈 슬롯";
      const b = document.createElement("button");
      b.type = "button";
      b.className = `samp-bar-btn c${idx % 4} is-quick-pad${hasTrack ? "" : " is-empty"}${hasTrack && isQuickSlotPlaying(idx) ? " is-playing" : ""}`;
      b.dataset.quickPad = String(idx);
      b.textContent = `${idx + 1}. ${label}`;
      b.title = hasTrack
        ? `[퀵송 ${idx + 1}] ${label}${s.startSec > 0 ? ` (@${fmtTime(s.startSec)})` : ""} · 클릭: 즉시 재생 · Shift+클릭: 반대 덱 대기`
        : `[퀵송 ${idx + 1}] 빈 슬롯 · 하단 퀵송 바에 곡을 드래그하거나 우클릭해 등록하세요`;
      bindPadHit(b, (event) => {
        consoleHud?.fxBurst?.rippleAt?.(b, "#38bdf8");
        triggerQuickSlot(idx, { standby: Boolean(event.shiftKey) });
      });
      sampBox.appendChild(b);
    }
    return;
  }
  if (titleEl) titleEl.textContent = "SAMPLER PAD A (왼쪽 효과음 1~8)";
  if (hintEl) hintEl.textContent = "클릭 또는 콘솔 왼쪽 SAMPLER 패드";
  const padsInfo = performancePads.getSoundboardPads(state.soundboardBank || "basic");
  for (let idx = 0; idx < 8; idx++) {
    const p = padsInfo[idx];
    const lbl = p?.name || funLabels[idx] || `샘플 ${idx + 1}`;
    const b = document.createElement("button");
    b.type = "button";
    b.className = `samp-bar-btn c${idx % 4}${performancePads.isClipPlaying(idx) ? " clip-on" : ""}`;
    b.textContent = `${idx + 1}. ${lbl}`;
    b.dataset.clip = String(idx);
    b.title = (p ? `${p.name} · ${p.hint}` : sampleNames[idx]) + " · SHIFT + 클릭은 지정 샘플 우선";
    bindPadHit(b, (event) => {
      consoleHud?.fxBurst?.rippleAt?.(b, "#38bdf8");
      return event.shiftKey && engine.customSamples[idx] ? engine.triggerSampler(idx) : playFun(idx, "A");
    });
    sampBox.appendChild(b);
  }
}

function setSoundboardBank(bank, save = true) {
  const valid = ["basic", "ceremony", "variety", "custom"].includes(bank) ? bank : "basic";
  state.soundboardBank = valid;
  performancePads.setSoundboardBank(valid);
  qsa("#soundBankTabs .sb-tab").forEach((b) => b.classList.toggle("active", b.dataset.sbBank === valid));
  // Sync Sampler C/D deck bar labels (keep Deck A/C on Quick Songs when enabled)
  const padsInfo = performancePads.getSoundboardPads(valid);
  const targetDecks = state.leftSamplerQuickSongs ? ["B"] : ["A", "B"];
  targetDecks.forEach((id) => {
    const btns = qsa(`#samplerGrid${id} .samp-bar-btn`);
    btns.forEach((b, idx) => {
      const p = padsInfo[idx];
      if (!p) return;
      b.textContent = `${idx + 1}. ${p.name}`;
      b.title = `${p.name} · ${p.hint}`;
    });
  });
  renderPanelLabels();
  if (save) saveSettingsToServer({ soundboardBank: valid });
}

function setTrueSlipMode(enabled, save = true) {
  state.trueSlipMode = Boolean(enabled);
  engine.setTrueSlipMode(state.trueSlipMode);
  if ($("chkTrueSlip")) $("chkTrueSlip").checked = state.trueSlipMode;
  const btn = $("padTrueSlip");
  if (btn) {
    btn.classList.toggle("active", state.trueSlipMode);
    btn.setAttribute("aria-pressed", String(state.trueSlipMode));
  }
  if (save) saveSettingsToServer({ trueSlipMode: state.trueSlipMode });
}

function renderPanelLabels() {
  const enabled = panelShifted();
  $("padShift").setAttribute("aria-pressed", String(enabled));
  $("padBank").setAttribute("aria-pressed", String(funBank));
  $("padBank").textContent = funBank ? "비트" : "효과음";
  const fun = funBank && !enabled && !state.tonePlayMode;
  const remix = remixBank && !enabled && !state.tonePlayMode;
  const tone = state.tonePlayMode && !enabled;
  const beatMode = isBeatMode();
  $("padRemix").setAttribute("aria-pressed", String(remixBank));
  $("padTonePlay")?.setAttribute("aria-pressed", String(state.tonePlayMode));
  $("padTonePlay")?.classList.toggle("active", state.tonePlayMode);
  $("magicPanel").classList.toggle("remixing", remix);
  $("remixReadout").hidden = !remix;
  if ($("beatControlRow")) $("beatControlRow").hidden = !beatMode;
  if ($("magicSubrow")) $("magicSubrow").hidden = beatMode || remix;
  updateRemixPanel();
  $("btnQuickFx").setAttribute("aria-pressed", String(midi.magicMode && fun));
  const bankPads = performancePads.getSoundboardPads(state.soundboardBank);
  const st = beatMachine.getState();
  qsa("[data-beat-pad]").forEach((btn, i) => {
    const bp = bankPads[i];
    btn.classList.toggle("clip-on", fun && Boolean(bp?.playing || performancePads.isClipPlaying(i)));
    const showBeat = beatMode && !enabled;
    if (i < 7) {
      const pat = BEAT_PATTERNS[i];
      btn.classList.toggle("beat-on", showBeat && Boolean(st.playing && st.patternIndex === i));
      btn.classList.toggle("beat-pending", showBeat && Boolean(st.pendingPatternId && pat && st.pendingPatternId === pat.id));
      btn.classList.remove("buildup-on");
    } else {
      btn.classList.remove("beat-on", "beat-pending");
      btn.classList.toggle("buildup-on", showBeat && Boolean(st.buildupActive));
    }
    const label = enabled
      ? (beatMode ? beatShiftLabels[i] : shiftLabels[i])
      : tone
        ? tonePlayLabels[i]
        : remix
          ? remixLabels[i]
          : fun
            ? (bp?.name || funLabels[i])
            : padLabels[i];
    const hint = enabled
      ? (beatMode ? beatShiftNames[i] : shiftNames[i])
      : tone
        ? `Hot Cue 1 피치 연주 (${tonePlayLabels[i]})`
        : remix
          ? remixNames[i]
          : fun
            ? `${bp?.name || funLabels[i]} · ${bp?.hint || ""}${state.soundboardBank === "custom" ? " (파일 드래그로 교체)" : ""}`
            : padNames[i];
    btn.lastElementChild.textContent = label;
    const shiftHint = beatMode ? beatShiftNames[i] : shiftNames[i];
    btn.title = hint + "  ·  SHIFT + " + (i + 1) + "  " + shiftHint;
  });
}
const fxEn = ["ECHO","REVERB","FLANGER","GATE","HPF","LPF","ROLL","전체 취소"];
// The separate BRAKE strip control remains available outside the pads.
const deckEffects = [...FULL_FX_PADS.slice(0, 7), "brake"];
// Controller readout only. Listening never selects a software bank or plays a note.
const guideRows = {};
const guideModes = ["FX", "CUE", "SAMPLER", "LOOP"];
const guideCustom = {browse_prev:"이전 곡",browse_next:"다음 곡",load_a:"LOAD A",load_b:"LOAD B",
  play_a:"A 재생",play_b:"B 재생",sync_a:"SYNC A",sync_b:"SYNC B",automix:"MAGIC",browse_encoder:"노브 전용"};
function initPadGuide() {
  for (const id of ["A","B"]) {
    const row = $("padGuide"+id);
    const pads = [];
    for (let n = 0; n < 8; n++) {
      const cell = document.createElement("div");
      cell.dataset.guidePad = String(n+1);
      cell.innerHTML = "<b>"+(n+1)+"</b><span></span><small></small>";
      row.insertBefore(cell,row.lastElementChild);
      pads.push({cell, label:cell.children[1], tag:cell.children[2]});
    }
    guideRows[id] = {row, pads, mode:"", held:new Set(), shift:false, badge:qs("strong",row), info:qs("em",row)};
    row.lastElementChild.onclick = () => hideGuide(id);
  }
}
function hideGuide(id) {
  const g = guideRows[id];
  if (!g || !g.mode) return;
  g.mode = "";
  g.row.hidden = true;
  g.held.clear();
  g.shift = false;
  for (const {cell} of g.pads) {
    clearTimeout(pulseTimers.get(cell));
    cell.classList.remove("is-on","is-down","hit");
  }
  const other = guideRows[id === "A" ? "B" : "A"];
  if (other?.mode) $("padGuide").dataset.last = id === "A" ? "B" : "A";
  else $("padGuide").hidden = true;
}
function showGuide(id, mode) {
  const g = guideRows[id];
  if (!g) return;
  if (mode !== "FX" && mode !== "SAMPLER") { hideGuide(id); return; }
  if (g.mode !== mode) {
    hideGuide(id);
    g.mode = mode;
    if (mode === "SAMPLER") performancePads.warmClips();
    g.row.dataset.mode = mode;
    g.row.hidden = false;
    g.badge.textContent = mode;
  }
  const panel = $("padGuide");
  if (panel.dataset.last !== id) panel.dataset.last = id;
  if (panel.hidden) panel.hidden = false;
  updateGuide(id);
}
function updateGuide(id, changedOnly=false) {
  const g = guideRows[id];
  if (!g?.mode) return;
  const fx = g.mode === "FX", d = engine.getDeck(id);
  const shift = (id === "A" ? midi.shiftA : midi.shiftB) || g.shift;
  const quickMode = !fx && id === "A" && !shift && state.leftSamplerQuickSongs;
  // The faders can send many state updates per frame. Skip unchanged FX / Quick-Song readouts.
  let flags = fx ? Math.round(d.fx.wet * 100) << 8 : (quickMode ? 0x100000 : 0);
  if (fx) for (let i=0; i<8; i++) if (d.fx[FULL_FX_PADS[i]]) flags |= 1 << i;
  else if (quickMode) for (let i=0; i<8; i++) if (isQuickSlotPlaying(i)) flags |= 1 << i;
  if (changedOnly && g.flags === flags) return;
  g.flags = flags;
  setTextDiff(g.info, shift ? "SHIFT" : fx ? "WET " + Math.round(d.fx.wet*100)+"%" : quickMode ? "퀵송 1~8" : "샘플");
  for (let i=0; i<8; i++) {
    const p = g.pads[i], name = FULL_FX_PADS[i];
    const note = (fx ? 1 : 33) + (shift ? 8 : 0) + i;
    const key = (id==="A"?"90:":"91:") + note.toString(16).toUpperCase().padStart(2,"0");
    const custom = !midi.magicMode && guideCustom[midi.customMappings[key]];
    if (quickMode) {
      const qsSlot = state.quickSlots[i];
      const hasTrack = Boolean(qsSlot && qsSlot.track && !qsSlot.missing);
      const playing = !custom && hasTrack && isQuickSlotPlaying(i);
      const label = custom || (hasTrack ? (qsSlot.label || qsSlot.track.title || qsSlot.track.name || `퀵송 ${i + 1}`) : qsSlot?.missing ? "파일 없음" : "빈 슬롯");
      const hint = custom ? "학습" : playing ? "■ 정지" : hasTrack ? (qsSlot.startSec > 0 ? "@" + fmtTime(qsSlot.startSec) : "즉시재생") : "미등록";
      setTextDiff(p.label, label);
      setTextDiff(p.tag, hint);
      p.cell.classList.toggle("is-on", Boolean(playing));
      const title = (i + 1) + " · " + (custom || (hasTrack
        ? `${label}${qsSlot.startSec > 0 ? ` (@${fmtTime(qsSlot.startSec)})` : ""} · 콘솔 왼쪽 SAMPLER ${i + 1} 즉시 재생`
        : "빈 퀵송 슬롯 · 퀵송 바에 곡을 드래그해 등록하세요"));
      if (p.cell.title !== title) p.cell.title = title;
      continue;
    }
    const own = !fx && shift && engine.customSamples[i];
    const on = !custom && (fx ? d.fx[name] : !own && performancePads.isClipPlaying(i));
    const label = custom || (own ? "지정 샘플" : fx ? midiFxNames[name] : SAMPLER_LABELS[i]);
    const hint = custom ? "학습" : fx && name === "allOff" ? "A+B" : fx ? (on ? "ON" : shift || i>=6 ? "홀드" : fxEn[i]) :
      own ? "SHIFT" : on ? (LIVE_CLIPS[i]?.toggle ? "■ 정지" : "재생") : sampleNames[i].split(" · ")[1];
    setTextDiff(p.label,label);
    setTextDiff(p.tag,hint);
    p.cell.classList.toggle("is-on",Boolean(on));
    const action = name === "allOff" ? "양쪽 덱 FX와 효과음 끄기" : shift || i===6 ? "누르는 동안 적용" : "누를 때마다 켜기 / 끄기";
    const title = (i+1)+" · "+(custom || (fx ? label+" · "+action : own ? label : sampleNames[i]));
    if (p.cell.title !== title) p.cell.title = title;
  }
}
function guideKey(id, note, pressed) {
  if (note >= 0x21 && note <= 0x30 && (((note - 1) & 8) || midi.shiftA || midi.shiftB)) {
    if (!pressed) {
      const g = guideRows[id];
      if (g?.held.delete(note)) {
        const slot = (note - 1) & 7;
        g.pads[slot]?.cell.classList.toggle("is-down", g.held.has(note) || g.held.has(((note - 1) ^ 8) + 1));
      }
    }
    return;
  }
  const g = guideRows[id];
  if (!g) return;
  const mode = guideModes[(note-1)>>4], slot = (note-1)&7;
  if (pressed) {
    if (mode) {
      consoleHud?.setPadMode?.(id, mode);
      consoleHud?.updateFromState?.(engine.getSnapshot(), buildConsoleHudExtra());
    }
    showGuide(id,mode);
    if (!g.mode) return;
    g.held.add(note);
    flashPad(g.pads[slot].cell);
  } else if (!g.held.delete(note)) return;
  g.pads[slot].cell.classList.toggle("is-down",g.held.has(note) || g.held.has(((note-1)^8)+1));
  let shifted = false;
  for (const n of g.held) if ((n-1)&8) { shifted=true; break; }
  if (g.shift !== shifted) { g.shift = shifted; updateGuide(id); }
}
const echoSteps = ["1/4","1/2","3/4","1"];
function fxStep(d) { return Math.min(3, Math.floor(d.fx.param * 4)); }
function fxTimeLabel(d) {
  const n = fxStep(d);
  return "에코 " + echoSteps[n] + " · 게이트 " + ["1/4","1/2","1","2"][n] + " · 플랜저 " + (2<<n) + "박 · 리버브 1/" + (64>>n) + "박";
}
const releaseDeckXY = new WeakMap();
function clearDeckFX(d) {
  if (d.slip.cut?.remix) d.slip.endCut();
  releaseDeckXY.get(d)?.();
  if (d.buildUpActive) d.setBuildUp(false, false);
  d.cancelBackspin();
  for (const name of deckEffects) if (d.fx[name]) d.setFX(name, false);
}
const effectResetters = new Set();
function registerEffectResetter(fn) {
  if (typeof fn === "function") effectResetters.add(fn);
}
state.registerEffectResetter = registerEffectResetter;

function stopAllFX() {
  midi.forgetHeldFx();
  stopPerformance();
  clearDeckFX(engine.deckA);
  clearDeckFX(engine.deckB);
  engine.clearAllEffects?.();
  state._shiftHalftimeDeck = null;
  state.tonePlayMode = false;
  state.scratchGateMode = 0;
  setTrueSlipMode(false, false);
  state.talkoverActive = false;
  state.stemMashupActive = false;
  padShift = false;
  if (midi.magicMode || remixBank || funBank) {
    setMagicPanel(false, false, false, true);
  }
  if (eventModes?.roulette?.isActive?.()) {
    eventModes.roulette.toggle(false);
  }
  const bombSt = eventModes?.timeBomb?.getState?.();
  if (bombSt?.active || bombSt?.exploded) {
    eventModes.timeBomb.stop?.();
  }
  if (eventModes?.danceBattle?.getState?.()?.active) {
    eventModes.danceBattle.stop?.();
  }
  for (const fn of effectResetters) {
    try { fn(); } catch {}
  }
  syncScratchGateUI();
  syncStudioControlsFromEngine();
  syncBeatMachineUI();
  renderPanelLabels();
  updateGuide("A");
  updateGuide("B");
  consoleHud?.flashControl?.("모든 효과 종료", "초기화", 0, "#ef4444");
  showHwHud("모든 효과 종료 (음악 유지)", true);
  pushHostState(true);
  markDirty();
}
function holdPress(btn, start, stop) {
  let held = false;
  const down = () => {
    if (!held) held = start() !== false;
  };
  const up = () => {
    if (held) { held = false; stop(); }
  };
  btn.addEventListener("pointerdown", e => {
    if (e.button || held) return;
    try { btn.setPointerCapture(e.pointerId); } catch {}
    down();
  });
  for (const name of ["pointerup","pointercancel","lostpointercapture","blur"]) btn.addEventListener(name, up);
  btn.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); if (!e.repeat) down(); }
  });
  btn.addEventListener("keyup", e => { if (e.key === "Enter") up(); });
  window.addEventListener("blur", up);
}
function bindHoldFX(btn, d, name) {
  holdPress(btn, () => {
    if (d.fx[name]) return false;
    d.setFX(name, true);
  }, () => d.setFX(name, false));
}

function bindDeckXY(panel, d) {
  const pad = qs(".fx-xy", panel), readout = qs(".fx-xy-info", panel);
  const hint = "누르고 움직이기 · 놓으면 복귀";
  let pointer = null, bounds = null, frame = 0, x = .5, y = 0;
  const heldKeys = new Set();
  const limit = n => Math.max(0, Math.min(1, n));
  const draw = () => {
    frame = 0;
    // A small neutral strip makes clean echo-only and filter-only moves easy.
    const raw = x * 2 - 1;
    const filter = Math.sign(raw) * Math.max(0, (Math.abs(raw) - .1) / .9);
    const echo = Math.max(0, (y - .07) / .93);
    d.setTouchFX(filter, echo);
    pad.style.setProperty("--xy-x", (x * 100).toFixed(1) + "%");
    pad.style.setProperty("--xy-y", ((1-y) * 100).toFixed(1) + "%");
    const label = filter ? (filter < 0 ? "LPF " : "HPF ") + Math.round(Math.abs(filter)*100) + "%" : "원음";
    setTextDiff(readout, label + " · 에코 " + Math.round(echo*100) + "%");
  };
  const release = () => {
    if (pointer === null && !heldKeys.size && !pad.classList.contains("is-held")) return;
    const id = pointer;
    pointer = null;
    heldKeys.clear();
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    x = .5; y = 0;
    d.setTouchFX(null);
    pad.classList.remove("is-held");
    readout.textContent = hint;
    if (id !== null && pad.hasPointerCapture(id)) pad.releasePointerCapture(id);
  };
  const track = e => {
    x = limit((e.clientX - bounds.left) / bounds.width);
    y = 1 - limit((e.clientY - bounds.top) / bounds.height);
  };
  pad.addEventListener("pointerdown", e => {
    if (e.button !== 0 || pointer !== null || heldKeys.size) return;
    e.preventDefault();
    try { pad.setPointerCapture(e.pointerId); } catch { return; }
    pointer = e.pointerId;
    bounds = pad.getBoundingClientRect();
    pad.classList.add("is-held");
    track(e); draw();
  });
  pad.addEventListener("pointermove", e => {
    if (pointer !== e.pointerId) return;
    if (e.pointerType === "mouse" && !e.buttons) { release(); return; }
    track(e);
    if (!frame) frame = requestAnimationFrame(draw);
  });
  for (const event of ["pointerup","pointercancel","lostpointercapture"]) {
    pad.addEventListener(event, e => { if (pointer === e.pointerId) release(); });
  }
  pad.addEventListener("keydown", e => {
    if (!e.key.startsWith("Arrow") || pointer !== null || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    heldKeys.add(e.key);
    pad.classList.add("is-held");
    x = limit(x + (e.key === "ArrowRight" ? .08 : e.key === "ArrowLeft" ? -.08 : 0));
    y = limit(y + (e.key === "ArrowUp" ? .14 : e.key === "ArrowDown" ? -.14 : 0));
    draw();
  });
  pad.addEventListener("keyup", e => { if (heldKeys.delete(e.key) && !heldKeys.size) release(); });
  pad.addEventListener("blur", release);
  panel.addEventListener("beforetoggle", e => { if (e.newState === "closed") release(); });
  window.addEventListener("blur", release);
  window.addEventListener("resize", release);
  document.addEventListener("visibilitychange", () => { if (document.hidden) release(); });
  engine.on("deckLoaded", ({ deckId }) => { if (deckId === d.id) release(); });
  releaseDeckXY.set(d, release);
  readout.textContent = hint;
}

function buildDeckFX(id) {
  const d = engine.getDeck(id), badge = $("fxMenu"+id);
  const panel = document.createElement("section");
  panel.id = "deckFxPanel"+id;
  panel.className = "deck-fx-menu";
  panel.popover = "auto";
  panel.dataset.side = id;
  panel.setAttribute("aria-label", "덱 "+id+" FX");
  panel.innerHTML = `<header><strong>DECK ${id}　/　FX</strong><span></span>
    <button type="button" class="fx-reset">덱 FX 끄기</button>
    <button type="button" class="fx-dismiss" aria-label="닫기">×</button></header>
    <div class="fx-grid">${FULL_FX_PADS.map((fx,n)=>`<button type="button" title="${midiFxNames[fx]}${n===7 ? " · A+B 양쪽 FX와 효과음 끄기" : n===6 ? " · 누르는 동안" : ""}"><b>${n+1}</b> ${midiFxNames[fx]}</button>`).join("")}</div>
    <div class="fx-rate"><b>박자</b>${echoSteps.map(v=>`<button type="button">${v}</button>`).join("")}</div>
    <p></p>
    <label>WET<input type="range" min="0" max="1" step=".01" aria-label="덱 ${id} FX 강도"><output></output></label>
    <div class="fx-xy-title"><strong>XY 터치패드</strong><span class="fx-xy-info"></span></div>
    <div class="fx-xy" tabindex="0" role="group" aria-label="덱 ${id} 터치패드. 좌우로 필터, 위로 에코. 누르고 끌거나 방향키를 사용하고 놓으면 복귀합니다.">
      <span>에코 ↑</span><span>← 저음</span><span>고음 →</span><span>원음</span><i></i>
    </div>`;
  document.body.appendChild(panel);
  bindDeckXY(panel, d);
  badge.popoverTargetElement = panel;
  const pads = qsa(".fx-grid button",panel), speeds = qsa(".fx-rate button", panel);
  const bpm = qs("header span",panel), wet = qs("input",panel), percent = qs("output",panel), times = qs("p",panel);
  const update = () => {
    badge.classList.toggle("has-fx",deckEffects.some(k=>d.fx[k]));
    if (!panel.matches(":popover-open")) return;
    const step = fxStep(d);
    pads.forEach((b,i)=>{ if (i<7) b.setAttribute("aria-pressed", String(Boolean(d.fx[FULL_FX_PADS[i]]))); });
    speeds.forEach((b,i)=>b.setAttribute("aria-pressed", String(step === i)));
    setValDiff(wet, String(d.fx.wet));
    setTextDiff(percent, Math.round(d.fx.wet*100)+"%");
    setTextDiff(bpm, (d.getEffectiveBpm() || 120).toFixed(1)+" BPM");
    setTextDiff(times,fxTimeLabel(d));
  };
  qs(".fx-reset",panel).onclick = ()=>clearDeckFX(d);
  qs(".fx-dismiss",panel).onclick = ()=>panel.hidePopover();
  wet.oninput = ()=>d.setFXWet(Number(wet.value));
  pads.forEach((b,n)=>{
    if (n===7) b.onclick = stopAllFX;
    else if (n===6) bindHoldFX(b,d,FULL_FX_PADS[n]);
    else b.onclick = ()=>d.toggleFX(FULL_FX_PADS[n]);
  });
  speeds.forEach((b,n)=>b.onclick=()=>d.setFXParam((n+.5)/4));
  const place = () => {
    const box = badge.getBoundingClientRect();
    panel.style.left = Math.max(6,Math.min(window.innerWidth-panel.offsetWidth-6, box.left))+"px";
    panel.style.top = Math.max(6,Math.min(window.innerHeight-panel.offsetHeight-6,box.bottom+5))+"px";
  };
  panel.addEventListener("toggle",()=>{if(panel.matches(":popover-open")) { place(); update(); }});
  window.addEventListener("resize",()=>{if(panel.matches(":popover-open")) place();});
  hotDom.decks[id].updateFX = update;
}

function wireDeckAdvPopover(id) {
  const btn = $("btnAdvDeck" + id);
  const panel = $("advDeckPop" + id);
  if (!btn || !panel) return;
  btn.popoverTargetElement = panel;
  qs(".adv-dismiss", panel)?.addEventListener("click", () => panel.hidePopover());
  const place = () => {
    const box = btn.getBoundingClientRect();
    const pw = panel.offsetWidth || 276;
    const ph = panel.offsetHeight || 176;
    const left = Math.max(6, Math.min(window.innerWidth - pw - 6, id === "B" ? box.right - pw : box.left));
    const preferTop = box.top - ph - 6;
    const top = preferTop >= 6 ? preferTop : Math.max(6, Math.min(window.innerHeight - ph - 6, box.bottom + 6));
    panel.style.left = left + "px";
    panel.style.top = top + "px";
  };
  panel.addEventListener("toggle", () => {
    const open = panel.matches(":popover-open");
    btn.classList.toggle("active", open);
    btn.setAttribute("aria-expanded", String(open));
    if (open) place();
  });
  window.addEventListener("resize", () => {
    if (panel.matches(":popover-open")) place();
  });
}
function stopPerformance() {
  beatMachine.stop();
  performancePads.stop();
  engine.stopSamplers();
  for (const d of [engine.deckA, engine.deckB]) {
    d.slip.endCut();
    d.slip.clearRemix();
  }
}
engine.on("clipChange", () => {
  for (const id of ["A","B"]) if (guideRows[id]?.mode === "SAMPLER") updateGuide(id);
  qsa("[data-clip], [data-beat-pad]").forEach(btn => {
    const visible = btn.hasAttribute("data-clip") || (funBank && !panelShifted());
    btn.classList.toggle("clip-on", visible && performancePads.isClipPlaying(Number(btn.dataset.clip ?? btn.dataset.beatPad)));
  });
  markDirty();
});
// Physical switches sound on press. Mouse, pen and touch follow the same
// timing, while keyboard and assistive clicks have no preceding pointerdown.
function bindPadHit(button, hit) {
  button.addEventListener("pointerdown", e => { if (e.button === 0) hit(e); });
  button.addEventListener("click", e => { if (!e.detail) hit(e); });
}
function playQuickCut() {
  const id = getPrimaryActiveDeckId();
  if (!performancePads.burst(false, id)) return;
  flashPad($("padHorn"));
  lastEdgeDropTs = performance.now();
  consoleHud?.fxBurst?.trigger?.("drop", { color: "#ffd166", label: "스크래치 컷!" });
  consoleHud?.fxBurst?.rippleAt?.($("padHorn"), "#ffd166");
  showHwHud(id + " · 스크래치 컷 · 1박",true);
  markDirty();
}
function playFun(slot, side) {
  if (slot < 0 || slot > 7) return false;
  const id = side && engine.getDeck(side).isPlaying ? side : getPrimaryActiveDeckId();
  const bank = state.soundboardBank;
  const stopping = bank === "basic" && Boolean(LIVE_CLIPS[slot]?.toggle) && performancePads.isClipPlaying(slot);

  // Fire audio FIRST on the zero-microtask synchronous fast path before any DOM/HUD work!
  let res;
  try {
    res = performancePads.triggerBankPad(slot, id);
  } catch {
    showToast("효과음을 재생하지 못했습니다. " + funLabels[slot]);
    return false;
  }

  const finish = (ok) => {
    const padMeta = performancePads.getSoundboardPads(bank)[slot];
    if (!ok) {
      if (stopping) showHwHud((padMeta?.name || funLabels[slot]) + " · 정지", true);
      else if (bank === "custom" && !padMeta?.bound) showToast(`내 효과음 패드 ${slot + 1}번에 MP3/WAV 파일을 드래그해 배정하세요.`);
      return false;
    }
    if ((slot === 7 && (bank === "basic" || bank === "ceremony")) || (bank === "basic" && (slot === 0 || slot === 1 || slot === 2))) {
      lastEdgeDropTs = performance.now();
    }
    if (slot === 7 && (bank === "basic" || bank === "ceremony")) {
      flashPad($("padBass"));
      consoleHud?.fxBurst?.trigger?.("drop", { color: "#38bdf8", label: "DROP!" });
      consoleHud?.fxBurst?.rippleAt?.($("padBass"), "#38bdf8");
      eventModes?.standbyVj?.triggerCelebration?.("drop", "DROP!");
    } else if (bank === "basic" && slot === 0) {
      consoleHud?.fxBurst?.trigger?.("drop", { color: "#fb923c", label: "에어혼!" });
      eventModes?.standbyVj?.triggerCelebration?.("drop", "에어혼!");
    } else if (bank === "basic" && slot === 1) {
      consoleHud?.fxBurst?.trigger?.("celebrate", { color: "#facc15", label: "박수갈채!" });
      eventModes?.standbyVj?.triggerCelebration?.("celebrate", "박수갈채!");
    } else if (bank === "basic" && slot === 2) {
      consoleHud?.fxBurst?.trigger?.("celebrate", { color: "#34d399", label: "함성!" });
      eventModes?.standbyVj?.triggerCelebration?.("celebrate", "함성!");
    } else {
      consoleHud?.fxBurst?.trigger?.("hit", { color: "#67e8f9" });
    }
    if (funBank && !panelShifted()) flashPad($("beatPad" + slot));
    else if (slot < 7) flashPad($("padBank"));
    showHwHud(id + " · " + (padMeta?.name || sampleNames[slot]), true);
    markDirty();
    return true;
  };

  if (typeof res === "boolean") return finish(res);
  return Promise.resolve(res)
    .then(finish)
    .catch(() => {
      showToast("효과음을 재생하지 못했습니다. " + funLabels[slot]);
      return false;
    });
}
function stepBeatRatio(delta) {
  const order = [0.5, 1, 2];
  const st = beatMachine.getState();
  const cur = order.indexOf(Number(st.tempoRatio) || 1);
  const next = order[Math.max(0, Math.min(order.length - 1, (cur < 0 ? 1 : cur) + (delta >= 0 ? 1 : -1)))];
  beatMachine.setTempoRatio(next);
  showHwHud(`비트 배속 ${next}x (${beatMachine.getState().bpm.toFixed(1)} BPM)`, true);
}

function playBeatShift(slot, side) {
  const st = beatMachine.getState();
  if (slot === 0) {
    beatMachine.setBreak(true);
    showHwHud("LIVE BEAT · 비트 끊기 (BREAK)", true);
    flashPad($("beatPad0"));
    return;
  }
  if (slot === 1) {
    const next = beatMachine.toggleIntensity();
    saveSettingsToServer({ beatIntensity: next });
    showHwHud(`LIVE BEAT · ${next === "hook" ? "훅 (풀 사운드)" : "벌스 (랩 구간)"}`, true);
    flashPad($("beatPad1"));
    return;
  }
  if (slot === 2) {
    const on = beatMachine.toggleEasyMix();
    showHwHud(on ? "간단믹스 ON (곡 저음 자동컷)" : "간단믹스 OFF (저음 복원)", true);
    flashPad($("beatPad2"));
    return;
  }
  if (slot === 3) {
    const next = !st.autoFill;
    beatMachine.setAutoFill(next);
    saveSettingsToServer({ beatAutoFill: next });
    showHwHud(`자동필인 ${next ? "ON" : "OFF"}`, true);
    flashPad($("beatPad3"));
    return;
  }
  if (slot === 4 || slot === 5) {
    const dir = slot === 5 ? 1 : -1;
    if (st.syncMode === "auto" && st.syncedDeck) {
      stepBeatRatio(dir);
    } else {
      beatMachine.nudgeManualBpm(dir * 5);
      showHwHud(`비트 BPM ${beatMachine.getState().bpm.toFixed(1)}`, true);
    }
    flashPad($("beatPad" + slot));
    return;
  }
  if (slot === 6) {
    beatMachine.triggerOneBarFill();
    lastEdgeDropTs = performance.now();
    consoleHud?.fxBurst?.trigger?.("drop", { color: "#978bff", label: "1박 필인!" });
    showHwHud("LIVE BEAT · 1박 필인 + 드롭", true);
    flashPad($("beatPad6"));
    markDirty();
    return;
  }
  if (slot === 7) {
    beatMachine.stop();
    showHwHud("라이브 비트 정지", true);
    flashPad($("beatPad7"));
  }
}

function releasePerformance(slot, side, shifted = false) {
  if (slot < 0 || slot > 7) return;
  if (shifted) {
    if (slot === 0 && beatMachine.getState().breakActive) {
      beatMachine.setBreak(false);
      lastEdgeDropTs = performance.now();
      consoleHud?.fxBurst?.trigger?.("drop", { color: "#22d3ee", label: "DROP!" });
      eventModes?.standbyVj?.triggerCelebration?.("drop", "DROP!");
      showHwHud("LIVE BEAT · 비트 복귀!", true);
      markDirty();
    }
    return;
  }
  if (slot === 7 && beatMachine.buildupActive) {
    beatMachine.releaseBuildup();
    markDirty();
  }
}

function playPerformance(slot, side, shifted=false) {
  if (!midi.magicMode || slot<0 || slot>7) return;
  if (state.tonePlayMode && !shifted) {
    const id = side || getPrimaryActiveDeckId();
    const ok = engine.getDeck(id).triggerTonePlay(slot);
    if (!ok) { showToast(`덱 ${id}에 곡을 로드하고 Hot Cue 1을 설정해 주세요.`); return; }
    flashPad($("beatPad" + slot));
    showHwHud(`${id} · 톤플레이 ${tonePlayLabels[slot]}`, true);
    markDirty(id);
    return;
  }
  if (remixBank && !shifted) return playRemix(slot,side);
  if (funBank && !shifted) return playFun(slot,side);
  if (isBeatMode()) {
    if (shifted) {
      playBeatShift(slot, side);
      return;
    }
    if (slot === 7) {
      beatMachine.startBuildup();
      flashPad($("beatPad7"));
      showHwHud("LIVE BEAT · 빌드업 롤... (떼면 드롭!)", true);
      markDirty();
      return;
    }
    const pat = BEAT_PATTERNS[slot];
    if (!pat) return;
    beatMachine.selectPattern(slot, { toggle: true });
    const st = beatMachine.getState();
    flashPad($("beatPad" + slot));
    const status = !st.playing ? "정지" : st.pendingPatternId === pat.id ? `${pat.short} 예약 (다음 박)` : `${pat.name} · ${st.bpm.toFixed(1)} BPM`;
    showHwHud("LIVE BEAT · " + status, true);
    markDirty();
    return;
  }
  const id = side && engine.getDeck(side).isPlaying ? side : getPrimaryActiveDeckId();
  const deck = engine.getDeck(id);
  const name = shiftNames[slot];
  let ok;
  if (slot === 7) ok = performancePads.scratch(id);
  else if (slot < 4) ok = deck.slip.scratchPhrase(slot);
  else ok = deck.slip.punch(["roll", "echo", "reverse"][slot-4]);
  if (!ok) {
    if (slot < 7) showHwHud("재생 중인 곡에서 사용하세요",true);
    return;
  }
  flashPad($("beatPad" + slot));
  if (slot === 7) flashPad($("padWiki"));
  if (slot === 1) flashPad($("padDouble"));
  showHwHud(id + "  ·  " + name, true);
  markDirty();
}
function triggerMagicAction() {
  setMagicPanel(!midi.magicMode, false);
}
function toggleRemix() {
  setMagicPanel(!remixBank, false, !remixBank);
}
function setMagicPanel(open, effects, remix = false, silent = false) {
  if (remixBank && !(open && remix)) {
    engine.deckA.slip.clearRemix();
    engine.deckB.slip.clearRemix();
  }
  remixBank = open && remix;
  if (remixBank) { hideGuide("A"); hideGuide("B"); }
  midi.setMagicMode(open);
  updateGuide("A"); updateGuide("B");
  $("magicPanel").hidden = !midi.magicMode;
  $("btnAutoMix").setAttribute("aria-pressed", String(midi.magicMode));
  $("btnAutoMix").classList.toggle("active", midi.magicMode);
  funBank = open && effects;
  setPanelShift(false);
  if (midi.magicMode && !remixBank) performancePads.warmClips();
  if (!midi.magicMode) stopPerformance();
  else syncBeatMachineUI();
  if (!silent) {
    showHwHud(remixBank ? "리믹스 · CUE / LOOP 패드 1-8 · 8 전체 취소" : funBank ? "효과음 1-8 · Esc 정지" : midi.magicMode ? "라이브 비트 1-7 · 8 빌드업->드롭 · SHIFT 1-8 제어" : "비트 머신 OFF · 기본 패드", true);
  }
  markDirty();
}
function toggleScratchMode() {
  engine.scratchMode = !engine.scratchMode;
  if (!engine.scratchMode) for (const d of [engine.deckA,engine.deckB]) d.jogTouch(false,false);
  syncStudioControlsFromEngine();
  showHwHud(engine.scratchMode ? "짧게 원위치 · 길게 앞뒤 이동" : "SCRATCH OFF · 템포 조절", true);
}

async function checkAutoDjRoutine() {
  if (ytInlineState.open) {
    videoNext.sync();
    return;
  }
  if (!state.autoNext.enabled) return;
  updateNextTrackPreview();
  if (engine.autoMixActive || state.autoDjLoading || pendingDeckLoads.size) return;
  const activeId = getPrimaryActiveDeckId();
  const activeDeck = engine.getDeck(activeId);

  if (!activeDeck.isPlaying || activeDeck.duration <= 2 || autoNextHeld(activeDeck)) return;
  const cur = activeDeck.getCurrentTime();
  if (cur > Math.max(8, activeDeck.duration * 0.4)) {
    state.deckAlreadyPlayed[activeId] = true;
  }
  const remaining = activeDeck.duration - cur;

  if (state.autoNext.mode === "instant") {
    const idleId = activeId === "A" ? "B" : "A";
    const idleDeck = engine.getDeck(idleId);
    // 1. Silently preload next track on the opposite deck when <= 12s remain
    if (remaining <= 12 && remaining > 2.2 && !idleDeck.isPlaying && !pendingDeckLoads.has(idleId)) {
      const picked = pickNextTrackForDeck(activeDeck.track?.id);
      if (picked && !isIdleDeckFreshQueued(idleDeck, activeDeck, picked)) {
        await preloadNextTrackOnDeck(idleId, picked, activeDeck);
      }
      return;
    }
    // 2. Smooth natural A <-> B handoff near end of track
    const endLead = Math.min(1.6, Math.max(0.6, activeDeck.duration * 0.16));
    if (remaining <= endLead && remaining >= 0.2) {
      await advanceToNextTrack(activeId, "instant");
    }
    return;
  }

  // Timed "mix" mode: scale lead time automatically for short clips too
  const effectiveLead = Math.min(Number(state.autoNext.leadSec) || 12, Math.max(1.8, activeDeck.duration * 0.28));
  if (remaining > effectiveLead || remaining < 0.45) return;

  await advanceToNextTrack(activeId, "mix");
}

const lastDomText = { remA: "", elA: "", remB: "", elB: "" };
let lastPlayTrackCheckTs = 0;

function updateDeckEndingPulse(deckId, deck, rem) {
  let next = "";
  if (deck.isPlaying && deck.duration > 20) {
    if (rem <= 15) next = "red";
    else if (rem <= 30) next = "amber";
  }
  if (state.deckEndingState[deckId] === next) return;
  state.deckEndingState[deckId] = next;
  const panel = $("deckPanel" + deckId);
  if (!panel) return;
  panel.classList.toggle("ending-soon-amber", next === "amber");
  panel.classList.toggle("ending-soon-red", next === "red");
}

function trackPlayedHistory(ts) {
  if (ts - lastPlayTrackCheckTs < 1000) return;
  const dtSec = lastPlayTrackCheckTs ? Math.min(2, (ts - lastPlayTrackCheckTs) / 1000) : 1;
  lastPlayTrackCheckTs = ts;
  let added = false;
  for (const id of ["A", "B"]) {
    const deck = engine.getDeck(id);
    if (!deck.isPlaying || !deck.track?.id) continue;
    state.deckPlaySec[id] = (state.deckPlaySec[id] || 0) + dtSec;
    if (state.deckPlaySec[id] >= 10 && !state.playedTrackIds.has(deck.track.id)) {
      state.playedTrackIds.add(deck.track.id);
      added = true;
      if ($("btnResetPlayed")) $("btnResetPlayed").hidden = false;
      if (!String(deck.track.id).startsWith("local_")) {
        fetch("/api/track-meta", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: deck.track.id, playedCount: (deck.track.playedCount || 0) + 1 }),
        }).catch(() => {});
      }
      fetch("/api/setlist/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: deck.track.id,
          title: deck.track.title || deck.track.name || "Untitled",
          artist: deck.track.artist || "",
          bpm: Math.round(deck.getEffectiveBpm() * 10) / 10,
          key: deck.getEffectiveKey()?.label || deck.track.key || "",
          deck: id,
        }),
      }).catch(() => {});
    }
  }
  if (added && state.viewMode === "studio") renderStudioLibrary();
}

function applyRenderFps(value, save = false) {
  state.studioFps = [20, 30, 60].includes(Number(value)) ? Number(value) : 60;
  state.targetFps = state.viewMode === "studio" ? state.studioFps : 20;
  state.ecoMode = state.targetFps === 20;
  invalidateZoomTiles();
  if ($("selRenderFps")) $("selRenderFps").value = String(state.studioFps);
  const eco = $("btnEcoMode");
  if (eco) {
    eco.classList.toggle("active", state.ecoMode);
    eco.textContent = state.ecoMode ? "ECO 20" : `${state.targetFps} FPS`;
    eco.title = `화면 갱신 ${state.targetFps} FPS · 클릭 시 60 FPS <-> 20 FPS 초절전 전환`;
  }
  if (save) saveSettingsToServer({ renderFps: state.studioFps });
  markDirty();
}

function animationFrameLoop(ts) {
  rafId = 0;
  if (document.hidden) return; // Zero canvas/DOM burn when minimized/hidden!

  const playA = engine.deckA.isPlaying;
  const playB = engine.deckB.isPlaying;
  const anyPlaying = playA || playB;
  const beatActive = Boolean(beatMachine.isPlaying || beatMachine.buildupActive);
  const padsLive = performancePads.groups.size > 0 && !reduceMotion.matches;
  const paintPadHits = padsLive || padsMoving;
  padsMoving = padsLive;
  const tonearmAnimating =
    (ts - (deckLoadAnimTs.A || 0) < 500) || (ts - (deckLoadAnimTs.B || 0) < 500);
  const activeInteraction =
    Boolean(engine.deckA.slip.hand || engine.deckB.slip.hand ||
            engine.deckA.slip.cut || engine.deckB.slip.cut ||
            engine.deckA.buildUpActive || engine.deckB.buildUpActive ||
            engine.autoMixActive || tonearmAnimating || beatActive);

  // Stop rAF completely when truly idle -> 0% idle CPU!
  if (!anyPlaying && !state.needsDraw && !state.controlsDirty && !paintPadHits && !activeInteraction) {
    return;
  }

  // Re-arm next frame immediately so it continues cleanly while active
  rafId = requestAnimationFrame(animationFrameLoop);

  // True 60 FPS: NEVER throttle at >=60 FPS (fixes 60Hz -> 30 FPS cadence stutter!).
  if (state.targetFps < 60) {
    const frameInterval = 1000 / Math.max(15, state.targetFps);
    if (ts - lastFrameTs + 0.5 < frameInterval) return;
    lastFrameTs = ts - lastFrameTs > 2 * frameInterval ? ts : lastFrameTs + frameInterval;
  } else {
    lastFrameTs = ts;
  }

  state.needsDraw = false;

  // Auto-duck Live YouTube standby music smoothly when DJ Deck A or B starts playing!
  if (anyPlaying && !ytLiveAudio.paused) {
    duckYoutubeLive(true);
  }
  if (anyPlaying) trackPlayedHistory(ts);

  if (state.viewMode === "studio") {
    if (!hotDom.ready) initHotDomCache();

    let flushedControls = false;
    if (state.controlsDirty) {
      state.controlsDirty = false;
      flushedControls = true;
      syncStudioControlsFromEngine();
      updateNextTrackPreview();
    }

    if (remixBank && !panelShifted()) updateRemixPanel();
    const curA = videoDeck?.owns("A") ? ytInlineState.currentTime : engine.deckA.getCurrentTime();
    const durA = videoDeck?.owns("A") ? ytInlineState.duration : engine.deckA.duration;
    const curB = videoDeck?.owns("B") ? ytInlineState.currentTime : engine.deckB.getCurrentTime();
    const durB = videoDeck?.owns("B") ? ytInlineState.duration : engine.deckB.duration;

    const remA = durA - curA;
    const remB = durB - curB;
    updateDeckEndingPulse("A", engine.deckA, remA);
    updateDeckEndingPulse("B", engine.deckB, remB);

    const remATxt = deckClock(engine.deckA, remA);
    const elATxt = fmtTime(curA);
    const remBTxt = deckClock(engine.deckB, remB);
    const elBTxt = fmtTime(curB);
    if (remATxt !== lastDomText.remA && hotDom.decks.A.wfRemain) { lastDomText.remA = remATxt; hotDom.decks.A.wfRemain.textContent = remATxt; }
    if (elATxt !== lastDomText.elA && hotDom.decks.A.wfElapsed) { lastDomText.elA = elATxt; hotDom.decks.A.wfElapsed.textContent = elATxt; }
    if (remBTxt !== lastDomText.remB && hotDom.decks.B.wfRemain) { lastDomText.remB = remBTxt; hotDom.decks.B.wfRemain.textContent = remBTxt; }
    if (elBTxt !== lastDomText.elB && hotDom.decks.B.wfElapsed) { lastDomText.elB = elBTxt; hotDom.decks.B.wfElapsed.textContent = elBTxt; }

    const vuA = (playA || engine.deckA.slip.hand) ? engine.deckA.getVuLevel() : 0;
    const vuB = (playB || engine.deckB.slip.hand) ? engine.deckB.getVuLevel() : 0;
    updateVuSegmentsFast("A", vuA);
    updateVuSegmentsFast("B", vuB);
    let kickA = 0, kickB = 0;
    if (state.visualFx !== "off") {
      kickA = playA ? (typeof engine.deckA.getKickPulse === "function" ? engine.deckA.getKickPulse() : Math.min(1, vuA * 1.15)) : 0;
      kickB = playB ? (typeof engine.deckB.getKickPulse === "function" ? engine.deckB.getKickPulse() : Math.min(1, vuB * 1.15)) : 0;
      if (Math.abs(kickA - lastKickCss.A) >= 0.04 || (kickA === 0 && lastKickCss.A !== 0)) {
        lastKickCss.A = kickA;
        hotDom.decks.A.panel?.style.setProperty("--kick", kickA.toFixed(2));
      }
      if (Math.abs(kickB - lastKickCss.B) >= 0.04 || (kickB === 0 && lastKickCss.B !== 0)) {
        lastKickCss.B = kickB;
        hotDom.decks.B.panel?.style.setProperty("--kick", kickB.toFixed(2));
      }
    }
    const beatKick = beatActive ? beatMachine.getKickPulse(ts) : 0;
    if (consoleHud) {
      const dropPulse = Math.max(0, 1 - (ts - lastEdgeDropTs) / 380);
      const kickBoost = state.visualFx === "off" ? 0 : Math.max(kickA, kickB, beatKick) * (state.visualFx === "full" ? 0.55 : 0.25);
      consoleHud.updateEdgeGlow(Math.max(vuA, beatKick * 0.65), Math.max(vuB, beatKick * 0.65), Math.max(dropPulse, kickBoost));
    }
    if (anyPlaying) updateBeatmatchHudFast();

    const drawA = playA || state.deckDirty.A || Boolean(engine.deckA.slip.hand) || (ts - (deckLoadAnimTs.A || 0) < 500);
    const drawB = playB || state.deckDirty.B || Boolean(engine.deckB.slip.hand) || (ts - (deckLoadAnimTs.B || 0) < 500);

    if (drawA) {
      const wasDirty = state.deckDirty.A;
      state.deckDirty.A = false;
      if (!state.browserExpanded || engine.deckA.buffer) {
        drawWaveformZoom(hotDom.decks.A.wfZoom, engine.deckA);
        if (!state.browserExpanded) drawWaveformOverviewFast(hotDom.decks.A.wfOver, engine.deckA, wasDirty);
      }
      drawMiniJog(hotDom.decks.A.jogCanvas, engine.deckA, "#ff516d");
    } else if (paintPadHits) drawMiniJog(hotDom.decks.A.jogCanvas, engine.deckA, "#ff516d");

    if (drawB) {
      const wasDirty = state.deckDirty.B;
      state.deckDirty.B = false;
      if (!state.browserExpanded || engine.deckB.buffer) {
        drawWaveformZoom(hotDom.decks.B.wfZoom, engine.deckB);
        if (!state.browserExpanded) drawWaveformOverviewFast(hotDom.decks.B.wfOver, engine.deckB, wasDirty);
      }
      drawMiniJog(hotDom.decks.B.jogCanvas, engine.deckB, "#30dcfb");
    } else if (paintPadHits) drawMiniJog(hotDom.decks.B.jogCanvas, engine.deckB, "#30dcfb");

    if ((drawA || drawB) && !state.browserExpanded) {
      drawBeatAlignStrip($("beatAlignStrip"));
    }

    if (state.vdjVisible || (state.vjPopoutWin && !state.vjPopoutWin.closed)) {
      syncVdjVideosFrame();
      if (state.vjPopoutWin && !state.vjPopoutWin.closed && ts - lastVjSpecTs >= 50) {
        lastVjSpecTs = ts;
        const bins = engine.getMasterSpectrum(vjSpectrumBuf);
        const leadDeck = playA ? engine.deckA : engine.deckB;
        const beatPhase = leadDeck.buffer ? ((leadDeck.getCurrentTime() - leadDeck.beatOffset) * leadDeck.baseBpm / 60) % 1 : 0;
        const beatInfo = beatActive ? getBeatSnapshotWithPulse(ts) : null;
        eventModes?.standbyVj?.updateSpectrum(bins, vuA, vuB, beatPhase, beatInfo);
      }
    }

    if (ts - lastAutoDjCheckTs > 750) {
      lastAutoDjCheckTs = ts;
      checkAutoDjRoutine();
    }

    if (state.midiConnected && state.ledOutputEnabled && (flushedControls || ts - lastLedSyncTs > 110)) {
      lastLedSyncTs = ts;
      midi.syncLedsFromState(engine.getSnapshot());
    }
    if (anyPlaying && state.remoteCount > 0) pushHostState(false);
  } else if (state.viewMode === "solo") {
    state.controlsDirty = false;
    syncMobileUIFromState(engine.getSnapshot());
  }
}

// ==================== SETTINGS & PERSISTENCE ====================
let padLevelTimer = 0;
let shownPadLevel;
function syncPadLevel(level) {
  const percent = Math.round(level * 100);
  if (percent === shownPadLevel) return;
  shownPadLevel = percent;
  for (const slider of [$("quickPadLevel"), $("padLevel"), $("rngDlgSfxVol")]) {
    if (!slider) continue;
    if (Math.abs(slider.valueAsNumber - percent / 100) > 0.001) slider.value = String(percent / 100);
    slider.setAttribute("aria-valuetext", percent + "%");
    slider.style.setProperty("--fill", Math.min(100, percent / 2.5) + "%");
  }
  if ($("padLevelText")) $("padLevelText").textContent = percent + "%";
  if ($("dlgSfxVolBadge")) $("dlgSfxVolBadge").textContent = percent + "%";
  if ($("btnAndroidSfxPopup")) $("btnAndroidSfxPopup").textContent = `효과음 ${percent}%`;
  if ($("btnMobSfxPopup")) $("btnMobSfxPopup").textContent = `볼륨 ${percent}%`;
  qsa("#dlgAndroidSfx [data-sfx-vol-preset]").forEach((btn) => {
    const presetPct = Math.round(Number(btn.dataset.sfxVolPreset) * 100);
    const active = Math.abs(percent - presetPct) <= 3;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}
function setAndroidSfxTab(tab = "core") {
  const isExtra = tab === "extra";
  if ($("dlgAndroidSfxGrid")) $("dlgAndroidSfxGrid").hidden = isExtra;
  if ($("dlgAndroidSfxExtraGrid")) $("dlgAndroidSfxExtraGrid").hidden = !isExtra;
  if ($("dlgAndroidSfxCustomTip")) $("dlgAndroidSfxCustomTip").hidden = !isExtra;
  if ($("btnDlgSfxTabCore")) {
    $("btnDlgSfxTabCore").classList.toggle("active", !isExtra);
    $("btnDlgSfxTabCore").setAttribute("aria-selected", String(!isExtra));
  }
  if ($("btnDlgSfxTabExtra")) {
    $("btnDlgSfxTabExtra").classList.toggle("active", isExtra);
    $("btnDlgSfxTabExtra").setAttribute("aria-selected", String(isExtra));
  }
}

function openBrandLink(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    if (typeof window.studioDesktop?.openExternalUrl === "function") {
      Promise.resolve(window.studioDesktop.openExternalUrl(url)).catch(() => {
        window.open(url, "_blank", "noopener,noreferrer");
      });
      return true;
    }
    if (typeof window.herculesDesktop?.openExternalUrl === "function") {
      Promise.resolve(window.herculesDesktop.openExternalUrl(url)).catch(() => {
        window.open(url, "_blank", "noopener,noreferrer");
      });
      return true;
    }
    if (typeof window.herculesAndroid?.openExternalUrl === "function") {
      window.herculesAndroid.openExternalUrl(url);
      return true;
    }
  } catch {}
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}

function openAndroidSfxDialog() {
  const dlg = $("dlgAndroidSfx");
  if (!dlg) return;
  if (dlg.open) {
    dlg.close();
    return;
  }
  shownPadLevel = undefined;
  syncPadLevel(engine.samplerVolume);
  const studio = state.isAndroid && state.viewMode === "studio";
  // Native light dismiss runs before a repeated tap reaches the trigger.
  dlg.setAttribute("closedby", studio ? "closerequest" : "any");
  if (studio) dlg.show();
  else dlg.showModal();
}
function savePadLevel() {
  if (!padLevelTimer) return;
  clearTimeout(padLevelTimer);
  padLevelTimer = 0;
  saveSettingsToServer({ samplerVolume: engine.samplerVolume });
}
function adjustPadLevel(level) {
  if (!Number.isFinite(level)) return;
  engine.setSamplerVolume(Math.round(level * 100) / 100);
  syncPadLevel(engine.samplerVolume);
  clearTimeout(padLevelTimer);
  padLevelTimer = setTimeout(savePadLevel, 250);
}

let beatLevelTimer = 0;
let shownBeatLevel;
function syncBeatLevel(level) {
  const percent = Math.round(Math.max(0, Math.min(2, Number(level) || 0)) * 100);
  if (percent === shownBeatLevel) return;
  shownBeatLevel = percent;
  const slider = $("beatLevel");
  if (slider) {
    if (slider.valueAsNumber !== percent / 100) slider.value = String(percent / 100);
    slider.setAttribute("aria-valuetext", percent + "%");
  }
  if ($("beatLevelText")) $("beatLevelText").textContent = percent + "%";
}
function saveBeatLevel() {
  if (!beatLevelTimer) return;
  clearTimeout(beatLevelTimer);
  beatLevelTimer = 0;
  saveSettingsToServer({ beatVolume: engine.beatVolume });
}
function adjustBeatLevel(level) {
  if (!Number.isFinite(level)) return;
  const clamped = Math.max(0, Math.min(2, Math.round(level * 100) / 100));
  beatMachine.setVolume(clamped);
  syncBeatLevel(engine.beatVolume);
  clearTimeout(beatLevelTimer);
  beatLevelTimer = setTimeout(saveBeatLevel, 250);
}

async function loadConfigAndInfo() {
  try {
    const [cfgRes, infoRes] = await Promise.all([fetch("/api/config"), fetch("/api/info")]);
    const cfg = await cfgRes.json();
    state.settings = cfg.settings;
    applyRenderFps(state.settings.renderFps);
    state.liveSongs?.setLevel(state.settings.quickSongVolume);
    if (!padLevelTimer && Number.isFinite(state.settings.samplerVolume)) {
      engine.setSamplerVolume(state.settings.samplerVolume);
      syncPadLevel(engine.samplerVolume);
    }
    if (!beatLevelTimer && Number.isFinite(state.settings.beatVolume)) {
      beatMachine.setVolume(state.settings.beatVolume);
      syncBeatLevel(engine.beatVolume);
    }
    if (state.settings.beatAutoFill !== undefined) beatMachine.setAutoFill(Boolean(state.settings.beatAutoFill));
    if (state.settings.beatSyncMode === "auto" || state.settings.beatSyncMode === "free") beatMachine.setSyncMode(state.settings.beatSyncMode);
    if (state.settings.beatIntensity === "verse" || state.settings.beatIntensity === "hook") beatMachine.setIntensity(state.settings.beatIntensity);
    state.cuesDb = cfg.cues || {};
    midi.applySettings(state.settings);
    if (state.settings.crossfaderCurve) engine.setCrossfaderCurve(state.settings.crossfaderCurve);
    if (state.settings.quantize !== undefined) engine.quantize = Boolean(state.settings.quantize);
    if (state.settings.uiScale) applyUiScale(state.settings.uiScale, false);
    if (state.settings.autoSwitchDeckOnLoad !== undefined) {
      state.autoSwitchDeckOnLoad = Boolean(state.settings.autoSwitchDeckOnLoad);
      $("btnAutoAlternate")?.classList.toggle("active", state.autoSwitchDeckOnLoad);
    }
    if (Array.isArray(state.settings.recentFolders)) {
      state.recentFolders = state.settings.recentFolders.slice(0, 5);
    }
    syncBrowseFocusUI();
    if (state.settings.youtubeWithVideo !== undefined) {
      state.youtubeWithVideo = Boolean(state.settings.youtubeWithVideo);
      if ($("chkYoutubeVideo")) $("chkYoutubeVideo").checked = state.youtubeWithVideo;
    }
    if (state.settings.autoMixStyle) engine.setAutoMixStyle(state.settings.autoMixStyle);
    if (state.settings.autoNext) {
      state.autoNext = { ...state.autoNext, ...state.settings.autoNext };
      syncAutoNextSettingsUI();
    }
    if (state.settings.pitchRange) {
      engine.deckA.setPitchRange(state.settings.pitchRange);
      engine.deckB.setPitchRange(state.settings.pitchRange);
    }
    // Restore V37 Pro settings
    setLoadLock(Boolean(state.settings.loadLock), false);
    setTrueSlipMode(Boolean(state.settings.trueSlipMode), false);
    state.ledOutputEnabled = Boolean(state.settings.ledOutputEnabled);
    state.cueDialControlsSampler = state.settings.cueDialControlsSampler !== false;
    state.leftSamplerQuickSongs = state.settings.leftSamplerQuickSongs !== false;
    setQuickDeckTarget(state.settings.quickDeckTarget || "A", false);
    state.hardwareProfile = state.settings.hardwareProfile === "mc" ? "mc" : "dj";
    state.edgeGlow = state.settings.edgeGlow !== false;
    state.bigTouchHud = state.settings.bigTouchHud !== false;
    state.harmonicHighlight = Boolean(state.settings.harmonicHighlight);
    if ($("btnHarmonicMatch")) {
      $("btnHarmonicMatch").classList.toggle("active", state.harmonicHighlight);
      $("btnHarmonicMatch").setAttribute("aria-pressed", String(state.harmonicHighlight));
    }
    if ($("chkEdgeGlow")) $("chkEdgeGlow").checked = state.edgeGlow;
    if ($("chkBigTouchHud")) $("chkBigTouchHud").checked = state.bigTouchHud;
    consoleHud?.setEdgeGlowEnabled(state.edgeGlow);
    consoleHud?.setBigTouchEnabled(state.bigTouchHud);
    if (state.settings.customPads && typeof state.settings.customPads === "object") {
      for (const [slotKey, entry] of Object.entries(state.settings.customPads)) {
        const sIdx = Number(slotKey);
        if (sIdx >= 0 && sIdx <= 7 && entry?.url) {
          performancePads.registerCustomPad(sIdx, entry.url, entry.label || `패드 ${sIdx + 1}`);
        }
      }
    }
    if (state.settings.soundboardBank) setSoundboardBank(state.settings.soundboardBank, false);
    renderSamplerDeckC();
    if (guideRows.A?.mode === "SAMPLER") updateGuide("A");
    consoleHud?.updateFromState(engine.getSnapshot(), buildConsoleHudExtra());
    applyVisualFxMode(state.settings.visualFx || "lite", false);
    if (eventModes?.loadFromSettings) {
      eventModes.loadFromSettings(state.settings);
      if ($("cuesheetHost")) eventModes.cuesheet?.render?.($("cuesheetHost"));
    } else if (eventModes?.cuesheet && Array.isArray(state.settings.cuesheets)) {
      eventModes.cuesheet.loadFromSettings(state.settings);
      if ($("cuesheetHost")) eventModes.cuesheet.render($("cuesheetHost"));
    }
    syncSettingsDialogs();
    if (state.settings?.quizFolder) {
      eventModes?.quiz?.setFolder?.(state.settings.quizFolder, { save: false, notifyUser: false });
    }
    eventModes?.quiz?.refreshFolders?.();
    syncMobileQuizCard();
    if (state.isDesktop && !state.isAndroid && !autoAudioModeRestored && state.settings.preferredAudioMode==="pcHercules") {
      autoAudioModeRestored=true;
      clearTimeout(autoAudioModeTimer);
      autoAudioModeTimer=setTimeout(()=>{
        autoAudioModeTimer=0;
        if (!monitorPending && engine.monitorMode==="off" && state.settings?.preferredAudioMode==="pcHercules") {
          routePcHeadphones({silent:true,persist:false});
        }
      },650);
    }
    if (!state.isAndroid && !autoAudioModeRestored && state.settings.preferredAudioMode === "hercules4ch") {
      autoAudioModeRestored = true;
      clearTimeout(autoAudioModeTimer);
      autoAudioModeTimer = setTimeout(() => {
        autoAudioModeTimer = 0;
        if (!monitorPending && engine.monitorMode !== "multichannel" && state.settings?.preferredAudioMode === "hercules4ch") {
          routeConsoleAudio({ silent: true, persist: false });
        }
      }, 650);
    }
    const info = await infoRes.json();
    state.serverInfo = info;
    renderPhoneInfo(info);
  } catch {}
}

async function saveSettingsToServer(patch) {
  try {
    await fetch("/api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ settings: patch }) });
  } catch {}
}

async function saveTrackCues(deckId) {
  const deck = engine.getDeck(deckId);
  if (!deck.track) return;
  state.cuesDb[deck.track.id] = [...deck.hotCues];
  try {
    await fetch("/api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cues: { [deck.track.id]: deck.hotCues } }) });
  } catch {}
}

function syncSettingsDialogs() {
  const ef = midi.encoderConfig;
  if ($("chkEncFilter")) $("chkEncFilter").checked = ef.enabled;
  if ($("chkSoftTakeover")) $("chkSoftTakeover").checked = midi.softTakeover;
  if ($("chkInvertPitch")) $("chkInvertPitch").checked = midi.invertPitch;
  if ($("chkSwapLoadButtons")) $("chkSwapLoadButtons").checked = midi.swapLoadButtons;
  if ($("chkDisableBrowse")) $("chkDisableBrowse").checked = ef.disableBrowseKnob;
  if ($("chkInvertBrowse")) $("chkInvertBrowse").checked = ef.invertBrowseDirection;
  if ($("rngDebounce")) $("rngDebounce").value = String(ef.debounceMs);
  if ($("valDebounce")) $("valDebounce").textContent = String(ef.debounceMs);
  if ($("rngRevLock")) $("rngRevLock").value = String(ef.reverseLockMs);
  if ($("valRevLock")) $("valRevLock").textContent = String(ef.reverseLockMs);
  if ($("rngRevTicks")) $("rngRevTicks").value = String(ef.reverseConfirmTicks);
  if ($("valRevTicks")) $("valRevTicks").textContent = String(ef.reverseConfirmTicks);
  if ($("selRemapBrowse")) $("selRemapBrowse").value = ef.remapBrowseTo || "none";
  if ($("chkLedOutput")) $("chkLedOutput").checked = Boolean(state.ledOutputEnabled);
  if ($("chkCueDialSampler")) $("chkCueDialSampler").checked = state.cueDialControlsSampler !== false;
  if ($("chkLeftSamplerQuickSongs")) $("chkLeftSamplerQuickSongs").checked = state.leftSamplerQuickSongs !== false;
  if ($("chkQuickMgrLeftPads")) $("chkQuickMgrLeftPads").checked = state.leftSamplerQuickSongs !== false;
  syncQuickDeckTargetUI();
  if ($("selHardwareProfile")) $("selHardwareProfile").value = state.hardwareProfile || "dj";
  updateFilterStatsUI(midi.browseFilter.stats);
  renderLearnList();
}

function renderLearnList() {
  const box = $("midiLearnList");
  if (!box) return;
  box.innerHTML = "";
  const reverseMap = {};
  for (const [k, v] of Object.entries(midi.customMappings)) reverseMap[v] = k;
  LEARN_ACTIONS.forEach((act) => {
    const row = document.createElement("div");
    row.className = "learn-row";
    const bound = reverseMap[act.id] || "기본값";
    row.innerHTML = `
      <div><div>${act.label}</div><code>${bound}</code></div>
      <div style="display:flex;gap:4px;">
        <button type="button" class="hdr-mini-btn btn-learn">학습</button>
        ${reverseMap[act.id] ? '<button type="button" class="hdr-mini-btn btn-clear">해제</button>' : ""}
      </div>
    `;
    qs(".btn-learn", row).addEventListener("click", () => {
      midi.startLearn(act.id);
      if ($("midiLearnHint")) $("midiLearnHint").textContent = `[학습 대기] "${act.label}"에 할당할 버튼/노브를 조작하세요...`;
      showToast(`"${act.label}" MIDI 입력 대기 중...`);
    });
    qs(".btn-clear", row)?.addEventListener("click", () => {
      delete midi.customMappings[reverseMap[act.id]];
      updateGuide("A"); updateGuide("B");
      saveSettingsToServer({ customMappings: midi.customMappings });
      renderLearnList();
    });
    box.appendChild(row);
  });
}

function renderPhoneInfo(info) {
  if (!info) return;
  if ($("qrBox") && info.qrSvg) $("qrBox").innerHTML = info.qrSvg;
  const list = $("phoneUrlList");
  if (!list) return;
  list.innerHTML = "";
  const tabs = document.createElement("div");
  tabs.className = "phone-qr-tabs";
  const modes = [
    { key: "remote", label: "폰 원격 (/?mode=remote)", qr: info.qrSvg },
    { key: "hud", label: "콘솔 OLED (/?mode=hud)", qr: info.qrSvg },
    { key: "guest", label: "관객 QR 신청곡 (/?mode=guest)", qr: info.guestQrSvg || info.qrSvg },
  ];
  let activeMode = "remote";
  const renderRows = () => {
    qsa(".url-chip", list).forEach((el) => el.remove());
    const modeObj = modes.find((m) => m.key === activeMode) || modes[0];
    if ($("qrBox") && modeObj.qr) $("qrBox").innerHTML = modeObj.qr;
    (info.urls || []).forEach((u) => {
      const targetUrl = `${u.url}/?mode=${activeMode}`;
      const row = document.createElement("div");
      row.className = "url-chip";
      row.innerHTML = `<div><div style="font-size:0.7rem;color:#9aa4b6;">${u.iface}</div><code>${targetUrl}</code></div><button type="button" class="hdr-mini-btn">복사</button>`;
      qs("button", row).addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(targetUrl); showToast("접속 주소 복사 완료"); } catch { showToast(targetUrl); }
      });
      list.appendChild(row);
    });
  };
  modes.forEach((m) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "hdr-mini-btn" + (m.key === activeMode ? " active" : "");
    b.textContent = m.label;
    b.addEventListener("click", () => {
      activeMode = m.key;
      qsa("button", tabs).forEach((x) => x.classList.toggle("active", x === b));
      renderRows();
    });
    tabs.appendChild(b);
  });
  list.appendChild(tabs);
  renderRows();
}

function updateGuestRequestsUI(items) {
  state.guestRequests = items || [];
  const pending = state.guestRequests.filter((x) => x.status !== "approved").length;
  const total = state.guestRequests.length;
  if ($("guestReqCount")) $("guestReqCount").textContent = String(total);
  const dot = $("topGuestDot");
  if (dot) {
    dot.hidden = pending === 0;
    dot.textContent = String(pending);
  }
  if (eventModes?.standbyVj?.guestQueue) {
    eventModes.standbyVj.guestQueue.setRequests(state.guestRequests);
    renderGuestQueueHost();
  }
}

function renderFolderList(folders) {
  const ul = $("folderList");
  if (!ul) return;
  ul.innerHTML = "";
  folders.forEach((f) => {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = f;
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "hdr-mini-btn"; btn.textContent = "삭제";
    btn.addEventListener("click", async () => {
      const res = await fetch("/api/folders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "remove", path: f }) });
      if (res.ok) { fetchLibrary(false); fetchFolderRoots(); }
    });
    li.append(span, btn);
    ul.appendChild(li);
  });
}

async function pickFolderNative() {
  try {
    if (window.herculesDesktop?.pickFolder) {
      const picked = await window.herculesDesktop.pickFolder();
      if (!picked) return;
      const res = await fetch("/api/folders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "add", path: picked }) });
      const data = await res.json();
      if (res.ok) { showToast(`폴더 추가 완료 (총 ${data.count}곡)`); fetchLibrary(false); fetchFolderRoots(); }
      return;
    }
    const res = await fetch("/api/folders/pick", { method: "POST" });
    const data = await res.json();
    if (!res.ok) { $("dlgSettings")?.showModal(); return; }
    if (!data.canceled) { showToast(`폴더 추가 완료 (총 ${data.count}곡)`); fetchLibrary(false); fetchFolderRoots(); }
  } catch {
    $("dlgSettings")?.showModal();
  }
}

async function refreshAudioOutputs(allowPrompt = false) {
  const sel = $("selAudioOutput");
  const mon = $("selMonitorOutput");
  if ((!sel && !mon) || !navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devs = await enumerateAudioDevicesSafe(Boolean(allowPrompt));
    const outs = devs.filter(
      (d) => d.kind === "audiooutput" && d.deviceId && !["default", "communications"].includes(d.deviceId)
    );
    const herculesIds = new Set(findHerculesAudioOutputs(devs).map((d) => d.deviceId));
    const fmtLabel = (d, fallbackPrefix) => {
      const base = d.label || `${fallbackPrefix} (${d.deviceId.slice(0, 8)})`;
      return herculesIds.has(d.deviceId) && !base.includes("[Hercules 4CH]")
        ? `${base} [Hercules 4CH]`
        : base;
    };
    if (sel) {
      const prev = engine.ctx?.sinkId || "default";
      sel.innerHTML = `<option value="default">시스템 기본 출력 장치</option>`;
      outs.forEach((d) => {
        const opt = document.createElement("option");
        opt.value = d.deviceId;
        opt.textContent = fmtLabel(d, "오디오 출력");
        sel.appendChild(opt);
      });
      if (prev) sel.value = prev;
    }
    if (mon) {
      const prevM = engine.monitorMode === "separate" ? engine.monitorDeviceId : mon.value;
      mon.innerHTML = `<option value="">이어폰/헤드폰 장치를 선택하세요</option>`;
      outs.forEach((d) => {
        const opt = document.createElement("option");
        opt.value = d.deviceId;
        opt.textContent = fmtLabel(d, "모니터 장치");
        mon.appendChild(opt);
      });
      if (prevM) mon.value = prevM;
    }
  } catch {}
}

function installDialogClosedByFallback() {
  if ("closedBy" in HTMLDialogElement.prototype) return;
  const outside = (e, d) => { const r = d.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressed = false;
    dialog.addEventListener("pointerdown", (e) => { pressed = outside(e, dialog); });
    dialog.addEventListener("pointerup", (e) => { if (pressed && outside(e, dialog)) dialog.close(); });
  }
}

// ==================== EVENT WIRING ====================
function wireAllEvents() {
  const libraryWrap = $("libraryListWrap");
  libraryWrap?.addEventListener("scroll", refreshLibraryWindow, {passive:true});
  if (libraryWrap && typeof ResizeObserver !== "undefined") {
    let previousHeight = 0;
    let previousWidth = 0;
    new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      const height = rect ? Math.round(rect.height) : libraryWrap.clientHeight;
      const width = rect ? Math.round(rect.width) : libraryWrap.clientWidth;
      if (!height) return;
      const widthChanged = previousWidth > 0 && width !== previousWidth;
      previousWidth = width;
      if (widthChanged) invalidateLibMetrics();
      // Keep a visible selection in view when the hardware guide opens.
      // Respect a user who has scrolled away from the selection.
      if (height < previousHeight && state.browseFocus === "tracks") {
        const top = state.selectedIndex * libRowHeight - libraryWrap.scrollTop;
        const bottom = top + libRowHeight + libHeadHeight + 1;
        if (top >= 0 && bottom <= previousHeight + 1 && bottom > height)
          libraryWrap.scrollTop += bottom - height;
      }
      previousHeight = height;
      libWrapHeight = height;
      if (widthChanged || !libRowHeightMeasured) measureLibRowHeight(widthChanged);
      refreshLibraryWindow();
    }).observe(libraryWrap);
  }
  window.addEventListener("resize", invalidateLibMetrics, { passive: true });
  // Keep the user's manual choice independent for a laptop and a larger monitor.
  const compactScreen = matchMedia("(max-width: 1150px), (max-height: 720px)");
  const consoleButton = $("btnConsoleView");
  function setConsoleView(enabled) {
    state.consoleView = enabled;
    // Keep deck FX reachable even when the compact layout hides the strip.
    for (const id of ["A","B"]) {
      const badge = $("fxMenu"+id);
      const row = enabled ? $("btnSync"+id).parentElement : $("fxWet"+id).closest(".fx-strip");
      if (row !== badge.parentElement) {
        if (enabled && id === "B") row.append(badge);
        else row.prepend(badge);
      }
    }
    document.body.classList.toggle("console-view", enabled);
    invalidateLibMetrics();
    consoleButton.textContent = enabled ? "전체 조작" : "간편 화면";
    consoleButton.classList.toggle("active", enabled);
    consoleButton.setAttribute("aria-pressed", String(enabled));
    requestAnimationFrame(() => {
      measureLibRowHeight(true);
      if (state.viewMode === "studio") renderStudioLibrary();
    });
    markDirty();
  }
  const screenKey = () => compactScreen.matches ? "compactDecksSmall" : "compactDecksLarge";
  function fitDecks() {
    let saved = null;
    try { saved = localStorage.getItem(screenKey()); } catch {}
    setConsoleView(saved === null ? compactScreen.matches : saved === "1");
  }
  function toggleConsoleView() {
    setConsoleView(!state.consoleView);
    try { localStorage.setItem(screenKey(), state.consoleView ? "1" : "0"); } catch {}
  }
  fitDecks();
  compactScreen.addEventListener("change", fitDecks);
  consoleButton.addEventListener("click", toggleConsoleView);
  qsa(".mode-btn").forEach((b) => b.addEventListener("click", () => setViewMode(b.dataset.mode)));

  $("btnToggleSampler")?.addEventListener("click", () => {
    const on = document.body.classList.toggle("show-sampler");
    $("btnToggleSampler").classList.toggle("active", on);
  });

  $("btnToggleVdj")?.addEventListener("click", () => setVdjVisible(!state.vdjVisible));
  const toggleBrowserExpand = () => {
    const on = document.body.classList.toggle("browser-expanded");
    state.browserExpanded = on;
    [$("btnExpandBrowser"), $("btnTopExpandBrowser")].forEach((b) => {
      if (!b) return;
      b.classList.toggle("active", on);
      b.textContent = on ? "덱 복원" : "목록 크게";
    });
    if (!on) {
      lastOverviewPx.A = -999;
      lastOverviewPx.B = -999;
      lastOverviewHl.A = -1;
      lastOverviewHl.B = -1;
      lastOverviewStruct.A = "";
      lastOverviewStruct.B = "";
      ["wfZoomA", "wfZoomB", "wfOverA", "wfOverB", "jogCanvasA", "jogCanvasB", "beatAlignStrip"].forEach((id) => {
        const el = $(id);
        if (el) canvasMetrics.delete(el);
      });
      invalidateZoomTiles();
      if (engine.deckA.buffer) buildOverviewCache("A");
      if (engine.deckB.buffer) buildOverviewCache("B");
    }
    markDirty();
  };
  $("btnExpandBrowser")?.addEventListener("click", toggleBrowserExpand);
  $("btnTopExpandBrowser")?.addEventListener("click", toggleBrowserExpand);
  $("btnTopStandby")?.addEventListener("click", openVdjPopout);
  $("btnVdjClose")?.addEventListener("click", () => setVdjVisible(false));
  $("btnVdjPopout")?.addEventListener("click", openVdjPopout);
  $("btnVdjFullscreen")?.addEventListener("click", () => {
    const vp = $("vdjMixViewport");
    if (!vp) return;
    if (!document.fullscreenElement) vp.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  });
  $("selVdjFx")?.addEventListener("change", (e) => {
    state.vdjFx = e.target.value;
    syncVdjVideosFrame();
  });

  // High-DPI UI Scale Controls (A- / A+ / Settings dropdown)
  $("btnZoomOut")?.addEventListener("click", () => applyUiScale(state.uiScale - 0.05, true));
  $("btnZoomIn")?.addEventListener("click", () => applyUiScale(state.uiScale + 0.05, true));
  $("selUiScale")?.addEventListener("change", (e) => applyUiScale(Number(e.target.value), true));

  // BROWSE focus, folder filter and deck target
  const flipFocus = () => setBrowseFocus(state.browseFocus === "folders" ? "tracks" : "folders", true);
  $("btnBrowseFocus")?.addEventListener("click", flipFocus);
  $("btnToggleFocusMode")?.addEventListener("click", flipFocus);
  $("folderFilterInput")?.addEventListener("input", () => renderFolderSidebar());

  const flipTarget = () => setBrowseTargetDeck(state.browseTargetDeck === "A" ? "B" : "A", true);
  $("btnBrowseTarget")?.addEventListener("click", flipTarget);
  $("btnBrowseTargetOnline")?.addEventListener("click", flipTarget);
  $("btnAutoAlternate")?.addEventListener("click", () => {
    state.autoSwitchDeckOnLoad = !state.autoSwitchDeckOnLoad;
    $("btnAutoAlternate").classList.toggle("active", state.autoSwitchDeckOnLoad);
    saveSettingsToServer({ autoSwitchDeckOnLoad: state.autoSwitchDeckOnLoad });
    showToast(`노브 로드 시 A/B 자동 교대: ${state.autoSwitchDeckOnLoad ? "ON" : "OFF"}`);
  });

  // YouTube Video Include Checkbox
  $("chkYoutubeVideo")?.addEventListener("change", (e) => {
    state.youtubeWithVideo = e.target.checked;
    saveSettingsToServer({ youtubeWithVideo: state.youtubeWithVideo });
    showToast(state.youtubeWithVideo ? "유튜브 480p 영상(MP4) 동시 재생 ON" : "유튜브 오디오 전용 모드 ON");
  });

  // Auto-Next (설정 연동) & Auto Mix Style & Quick Controller Reconnect & Monitor Earphone
  const pushAutoNextSettings = () => {
    state.autoNext = {
      enabled: Boolean($("chkAutoNextEnabled")?.checked),
      mode: $("selAutoNextMode")?.value || "mix",
      leadSec: Number($("rngAutoNextLead")?.value || 12),
      order: $("selAutoNextOrder")?.value || "sequential",
      loopList: Boolean($("chkAutoNextLoop")?.checked),
    };
    syncAutoNextSettingsUI();
    saveSettingsToServer({ autoNext: state.autoNext });
  };
  ["chkAutoNextEnabled", "selAutoNextMode", "rngAutoNextLead", "selAutoNextOrder", "chkAutoNextLoop"].forEach((id) => {
    $(id)?.addEventListener("input", pushAutoNextSettings);
    $(id)?.addEventListener("change", pushAutoNextSettings);
  });

  const toggleAutoNextEnabled = () => {
    heldAutoNext = null;
    transportRevision++;
    state.autoNext.enabled = !state.autoNext.enabled;
    syncAutoNextSettingsUI();
    saveSettingsToServer({ autoNext: state.autoNext });
    if (state.autoNext.enabled && ytInlineState.open) return showToast("자동넘김 ON · 반대 덱 준비곡 우선, 없으면 유튜브 다음 곡");
    showToast(
      state.autoNext.enabled
        ? `자동넘김 ON (${state.autoNext.mode === "instant" ? "끝나면 바로 다음곡" : `종료 ${state.autoNext.leadSec}초 전 자동 믹싱`})`
        : "자동넘김 OFF"
    );
  };
  $("btnAutoDj")?.addEventListener("click", toggleAutoNextEnabled);
  $("btnMixerAutoNext")?.addEventListener("click", toggleAutoNextEnabled);

  $("selMixerAutoNextMode")?.addEventListener("change", (e) => {
    state.autoNext.mode = e.target.value === "instant" ? "instant" : "mix";
    syncAutoNextSettingsUI();
    saveSettingsToServer({ autoNext: state.autoNext });
    showToast(state.autoNext.mode === "instant" ? "자동넘김 방식: 끝나면 바로 다음곡" : `자동넘김 방식: ${state.autoNext.leadSec}초 전 자동 믹싱`);
  });

  $("btnMixerAutoNextOrder")?.addEventListener("click", () => {
    state.autoNext.order = state.autoNext.order === "shuffle" ? "sequential" : "shuffle";
    syncAutoNextSettingsUI();
    saveSettingsToServer({ autoNext: state.autoNext });
    showToast(state.autoNext.order === "shuffle" ? "자동넘김 순서: 랜덤(셔플)" : "자동넘김 순서: 목록 순차");
  });

  $("selTopAutoNextRule")?.addEventListener("change", (e) => {
    const [m, secStr] = String(e.target.value || "mix:12").split(":");
    state.autoNext.mode = m === "instant" ? "instant" : "mix";
    if (m === "mix" && Number(secStr) > 0) state.autoNext.leadSec = Number(secStr);
    syncAutoNextSettingsUI();
    saveSettingsToServer({ autoNext: state.autoNext });
    showToast(
      state.autoNext.mode === "instant"
        ? "자동넘김 시점: 곡이 끝나면 바로 넘김"
        : `자동넘김 시점: 종료 ${state.autoNext.leadSec}초 전 자동 믹싱`
    );
  });

  $("btnTriggerNextNow")?.addEventListener("click", () => {
    heldAutoNext = null;
    const activeId = getPrimaryActiveDeckId();
    advanceToNextTrack(activeId, state.autoNext.mode || "mix");
  });
  $("btnQuickReconnectMidi")?.addEventListener("click", () => {
    if (window.herculesAndroid?.openBluetoothPicker) {
      window.herculesAndroid.openBluetoothPicker();
      return;
    }
    showToast("Hercules USB 콘솔을 다시 검색합니다...");
    midi.connect({ preferBridge: state.isDesktop });
  });
  $("btnQuickMonitor")?.addEventListener("click", () => {
    refreshAudioOutputs();
    syncMonitorUI();
    $("dlgSettings")?.showModal();
    $("selAudioOutput")?.scrollIntoView({block:"center"});
  });

  $("btnPcAudio")?.addEventListener("click",restoreComputerOutput);
  $("btnHerculesAudio")?.addEventListener("click",routeConsoleAudio);
  $("btnPcHeadphones")?.addEventListener("click",()=>routePcHeadphones());
  if (!(new URLSearchParams(location.search).get("desktop")==="1" || window.herculesDesktop?.isDesktop) || window.herculesAndroid) {
    $("btnPcHeadphones")?.remove();
    document.querySelector('#selMonitorMode option[value="pcHercules"]')?.remove();
  }
  const applyMonitorFromSettings = async () => {
    const mode = $("selMonitorMode")?.value || "off";
    const devId = $("selMonitorOutput")?.value || "";
    if (mode==="pcHercules") return routePcHeadphones();
    if (mode === "multichannel") {
      const curSink = engine.ctx?.sinkId || "";
      const curMaxCh = engine.ctx?.destination?.maxChannelCount || 0;
      if (curSink && curSink !== "default" && curMaxCh >= 4) {
        manualRouting();
        const ok = await engine.setMonitorMode("multichannel");
        if (ok) activeOutputSinkId = curSink;
        syncMonitorUI();
        showToast(ok ? "선택한 4채널 출력(Ch 1-2 마스터 / Ch 3-4 헤드폰) ON" : "선택한 스피커가 4채널을 지원하지 않습니다.");
        return;
      }
      return routeConsoleAudio();
    }
    if (mode === "separate" && !devId) {
      showToast("아래 [모니터 이어폰/헤드폰 장치]를 먼저 선택해 주세요.");
      return;
    }
    manualRouting();
    if (state.settings?.preferredAudioMode==="pcHercules") saveAudioChoice("pc");
    const ok = await engine.setMonitorMode(mode, devId);
    syncMonitorUI();
    if (!ok) {
      showToast(mode === "multichannel" ? "선택한 스피커가 4채널을 지원하지 않습니다. 허큘리스 본체 출력을 선택하세요." : "기본 장치 대신 서로 다른 스피커와 헤드폰 장치를 직접 선택하세요.");
    } else {
      const names = { off: "표준 스테레오", separate: "별도 이어폰 분리 출력 ON", multichannel: "Hercules 4채널(Ch3-4) 이어폰 ON", split: "스플릿 모노 프리뷰 ON" };
      showToast(`모니터 이어폰: ${names[engine.monitorMode] || "설정 완료"}`);
    }
  };
  $("selMonitorMode")?.addEventListener("change", applyMonitorFromSettings);
  $("selMonitorOutput")?.addEventListener("change", async () => {
    if ($("selMonitorOutput")?.value && $("selMonitorMode")?.value === "off") {
      $("selMonitorMode").value = "separate";
    }
    await applyMonitorFromSettings();
  });
  $("rngHeadphoneVol")?.addEventListener("input", (e) => {
    engine.setHeadphoneVolume(Number(e.target.value));
    syncMonitorUI();
  });
  $("rngCueMix")?.addEventListener("input", (e) => {
    engine.setCueMix(Number(e.target.value));
    syncMonitorUI();
  });

  $("selAutoMixStyle")?.addEventListener("change", (e) => {
    engine.setAutoMixStyle(e.target.value);
    saveSettingsToServer({ autoMixStyle: e.target.value });
    showToast(`자동 믹싱 스타일: ${e.target.options[e.target.selectedIndex].text}`);
  });

  // Creative Stems, Key Lock, Real-Time Tune, Key Sync, Build Up, Backspin
  qsa("[data-stem]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [deckId, mode] = btn.dataset.stem.split(":");
      engine.getDeck(deckId).setStemMode(mode);
      const cur = engine.getDeck(deckId).stemMode;
      showToast(`Deck ${deckId} STEM: ${cur.toUpperCase()}`);
    });
  });
  qsa("[data-keylock]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const deckId = btn.dataset.keylock;
      const d = engine.getDeck(deckId);
      d.setKeyLock(!d.keyLock);
      showToast(`Deck ${deckId} KEY LOCK: ${d.keyLock ? "ON (원곡 음정 유지)" : "OFF"}`);
    });
  });
  qsa("[data-tune]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [deckId, delta] = btn.dataset.tune.split(":");
      const d = engine.getDeck(deckId);
      d.setTune(d.tuneSemitones + Number(delta));
      showToast(`Deck ${deckId} 튠: ${d.tuneSemitones > 0 ? "+" : ""}${d.tuneSemitones} 반음`);
    });
  });
  qsa("[data-tune-reset]").forEach((el) => {
    el.addEventListener("click", () => {
      const deckId = el.dataset.tuneReset;
      engine.getDeck(deckId).setTune(0);
      showToast(`Deck ${deckId} 키 초기화 (0키)`);
    });
  });
  qsa("[data-keysync]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const deckId = btn.dataset.keysync;
      const d = engine.getDeck(deckId);
      const other = deckId === "A" ? engine.deckB : engine.deckA;
      const ok = d.syncKeyTo(other);
      showToast(ok ? `Deck ${deckId} 키맞춤 완료 (${d.tuneSemitones > 0 ? "+" : ""}${d.tuneSemitones}키)` : "양쪽 덱에 곡을 먼저 불러오세요");
    });
  });
  qsa("[data-buildup]").forEach((btn) => {
    const deckId = btn.dataset.buildup;
    const deck = engine.getDeck(deckId);
    holdPress(btn, () => deck.setBuildUp(true), () => {
      if (deck.buildUpActive) deck.setBuildUp(false);
    });
  });
  qsa("[data-backspin]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.backspin;
      const ok = engine.getDeck(id).triggerBackspin();
      if (ok) {
        lastEdgeDropTs = performance.now();
        consoleHud?.fxBurst?.trigger?.("drop", { color: "#f59e0b", label: "백스핀!" });
        consoleHud?.fxBurst?.rippleAt?.(btn, "#f59e0b");
        showToast(`Deck ${id} 백스핀!`);
      } else {
        showToast(`Deck ${id}가 재생 중일 때 백스핀을 사용할 수 있습니다.`);
      }
    });
  });

  // Left Source Rail tabs
  wireYoutubeWeb();
  qsa("[data-dock-tab]").forEach((btn) => {
    btn.addEventListener("click", () => showStudioTab(btn.dataset.dockTab));
  });
  $("btnRailAddFolder")?.addEventListener("click", pickFolderNative);

  // Topbar & Mixer Master controls
  $("masterVolSlider")?.addEventListener("input", (e) => engine.setMasterVolume(Number(e.target.value)));
  $("btnQuantize")?.addEventListener("click", () => {
    engine.quantize = !engine.quantize;
    saveSettingsToServer({ quantize: engine.quantize });
    syncStudioControlsFromEngine();
    showToast(`QUANTIZE: ${engine.quantize ? "ON" : "OFF"}`);
  });
  $("btnScratchMode")?.addEventListener("click", toggleScratchMode);
  $("btnAutoMix")?.addEventListener("click", triggerMagicAction);
  $("btnQuickFx").addEventListener("click", () => setMagicPanel(!(midi.magicMode && funBank && !panelShifted()), true));
  $("btnTalkover")?.addEventListener("click", () => toggleTalkover());
  $("btnSmoothFade")?.addEventListener("click", () => triggerSmoothFadeOut("all"));
  $("btnStemMashup")?.addEventListener("click", () => toggleStemMashupAction());
  qsa("[data-echo-freeze]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.echoFreeze;
      const ok = engine.getDeck(id).triggerEchoFreeze();
      if (ok) {
        consoleHud?.fxBurst?.rippleAt?.(btn, "#22d3ee");
        showHwHud(`${id} · 에코종료`, true);
      } else {
        showToast(`Deck ${id}에 곡을 불러온 뒤 에코종료를 사용해 주세요.`);
      }
      markDirty(id);
    });
  });
  qsa("[data-deck-start]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.deckStart;
      if(videoDeck?.owns(id))return videoDeck.seek(0);
      const deck = engine.getDeck(id);
      if (!deck.buffer) { showToast(`덱 ${id}에 곡을 먼저 불러오세요.`); return; }
      deck.seek(0);
      showHwHud(`${id} · 처음으로 (00:00)`, true);
      markDirty(id);
    });
  });
  qsa("[data-sec-jump]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const [id, secStr] = btn.dataset.secJump.split(":");
      if(videoDeck?.owns(id))return videoDeck.seek(ytInlineState.currentTime+Number(secStr)*(e.shiftKey ? 3 : 1));
      const deck = engine.getDeck(id);
      if (!deck.buffer) { showToast(`덱 ${id}에 곡을 먼저 불러오세요.`); return; }
      const delta = Number(secStr) * (e.shiftKey ? 3 : 1);
      const target = Math.max(0, Math.min(Math.max(0, deck.duration - 0.01), deck.getCurrentTime() + delta));
      deck.seek(target);
      showHwHud(`${id} · ${delta > 0 ? "+" : ""}${delta}초 (${fmtTime(target)})`, true);
      markDirty(id);
    });
  });
  qsa("[data-highlight]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.highlight;
      const deck = engine.getDeck(id);
      if (!deck.buffer) { showToast(`덱 ${id}에 곡을 먼저 불러오세요.`); return; }
      const ok = typeof deck.jumpToHighlight === "function" ? deck.jumpToHighlight() : false;
      if (!ok) return;
      const target = typeof deck.getHighlightTime === "function" ? deck.getHighlightTime() : deck.getCurrentTime();
      const viaCue = deck.hotCues?.[0] !== null;
      consoleHud?.fxBurst?.rippleAt?.(btn, "#fbbf24");
      showHwHud(`${id} · 하이라이트 ${fmtTime(target)}${viaCue ? " (CUE 1)" : " (자동)"}`, true);
      showToast(`덱 ${id} 하이라이트(${fmtTime(target)})로 이동`);
      markDirty(id);
    });
  });
  qsa("[data-deck-fade]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.deckFade;
      if(videoDeck?.owns(id))return videoDeck.fade();
      const deck = engine.getDeck(id);
      if (!deck.buffer || !deck.isPlaying) {
        showToast(`덱 ${id}가 재생 중일 때 페이드 종료를 사용할 수 있습니다.`);
        return;
      }
      triggerSmoothFadeOut(id);
    });
  });
  qsa("[data-slowmo]").forEach((btn) => {
    const id = btn.dataset.slowmo;
    const deck = engine.getDeck(id);
    holdPress(btn, () => {
      if (!deck.buffer) return;
      btn.classList.add("active");
      deck.setHalftime(true);
      showHwHud(`${id} · 슬로모 (0.5x)`, true);
      markDirty(id);
    }, () => {
      btn.classList.remove("active");
      deck.setHalftime(false);
      markDirty(id);
    });
  });

  // 4-Bank Soundboard, Drumroll Hold->Fanfare, Halftime, TonePlay, ScratchGate, TrueSlip
  qsa("#soundBankTabs .sb-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      setSoundboardBank(btn.dataset.sbBank, true);
      if (!funBank) { state.tonePlayMode = false; setMagicPanel(true, true); }
      showToast(`사운드보드 뱅크: ${btn.textContent}`);
    });
  });
  const drumBtn = $("padDrumroll");
  if (drumBtn) {
    holdPress(drumBtn, () => {
      drumBtn.classList.add("active");
      performancePads.startDrumrollHold(getPrimaryActiveDeckId());
      showHwHud("두구두구 드럼롤 홀드...", true);
    }, () => {
      drumBtn.classList.remove("active");
      lastEdgeDropTs = performance.now();
      performancePads.releaseDrumrollFanfare(getPrimaryActiveDeckId());
      consoleHud?.fxBurst?.trigger?.("celebrate", { color: "#f472b6", label: "팡파레!" });
      eventModes?.standbyVj?.triggerCelebration?.("celebrate", "팡파레!");
      consoleHud?.fxBurst?.rippleAt?.(drumBtn, "#f472b6");
      showHwHud("팡파레 + 함성 폭발!", true);
      markDirty();
    });
  }
  const halfBtn = $("padHalftime");
  if (halfBtn) {
    holdPress(halfBtn, () => {
      const id = getPrimaryActiveDeckId();
      halfBtn.classList.add("active");
      engine.getDeck(id).setHalftime(true);
      showHwHud(`${id} · 하프타임 (0.5x 슬로모션)`, true);
    }, () => {
      halfBtn.classList.remove("active");
      engine.deckA.setHalftime(false);
      engine.deckB.setHalftime(false);
      markDirty();
    });
  }
  $("padTonePlay")?.addEventListener("click", () => {
    state.tonePlayMode = !state.tonePlayMode;
    if (state.tonePlayMode) { funBank = false; remixBank = false; }
    renderPanelLabels();
    showToast(state.tonePlayMode ? "톤플레이 ON: Hot Cue 1을 패드 1~8 음계로 연주" : "톤플레이 OFF");
  });
  $("padScratchGate")?.addEventListener("click", () => {
    cycleScratchGateAction();
  });
  $("padTrueSlip")?.addEventListener("click", () => {
    setTrueSlipMode(!state.trueSlipMode, true);
    showToast(state.trueSlipMode ? "True Beat-Slip ON (스크래치 후 박자 위치 복귀)" : "True Beat-Slip OFF (시작점 복귀)");
  });
  $("chkTrueSlip")?.addEventListener("change", (e) => setTrueSlipMode(e.target.checked, true));
  $("chkEdgeGlow")?.addEventListener("change", (e) => {
    state.edgeGlow = e.target.checked;
    consoleHud?.setEdgeGlowEnabled(state.edgeGlow);
    saveSettingsToServer({ edgeGlow: state.edgeGlow });
  });
  $("chkBigTouchHud")?.addEventListener("change", (e) => {
    state.bigTouchHud = e.target.checked;
    consoleHud?.setBigTouchEnabled(state.bigTouchHud);
    saveSettingsToServer({ bigTouchHud: state.bigTouchHud });
  });

  // Custom Soundboard Pad Drag-and-Drop (in "custom" bank)
  qsa("[data-beat-pad]").forEach((btn, slot) => {
    btn.addEventListener("dragover", (e) => {
      if (state.soundboardBank !== "custom") return;
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        btn.classList.add("hit");
      }
    });
    btn.addEventListener("dragleave", () => btn.classList.remove("hit"));
    btn.addEventListener("drop", async (e) => {
      if (state.soundboardBank !== "custom") return;
      e.preventDefault();
      e.stopPropagation();
      btn.classList.remove("hit");
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      try {
        const res = await fetch("/api/upload", {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(file.name) },
          body: file,
        });
        const data = await res.json();
        if (!res.ok || !data.track?.url) throw new Error(data.error || "업로드 실패");
        const label = file.name.replace(/\.[^.]+$/, "").slice(0, 12);
        performancePads.registerCustomPad(slot, data.track.url, label);
        const curCustom = { ...(state.settings?.customPads || {}) };
        curCustom[slot] = { url: data.track.url, label };
        if (state.settings) state.settings.customPads = curCustom;
        saveSettingsToServer({ customPads: curCustom });
        setSoundboardBank("custom", false);
        showToast(`내 효과음 패드 ${slot + 1}번 등록 완료: ${label}`);
      } catch (err) {
        showToast(`패드 등록 실패: ${err.message}`);
      }
    });
  });

  // Collapsible Event Drawer & Console Mirror HUD toggles
  const toggleEventDrawer = (force, tabId = null) => {
    const drawer = $("eventDrawer");
    if (!drawer) return;
    const open = force === undefined ? drawer.hidden : Boolean(force);
    drawer.hidden = !open;
    $("btnEventTools")?.setAttribute("aria-expanded", String(open));
    $("btnEventTools")?.classList.toggle("active", open);
    if (open && tabId) {
      qsa(".ev-tab").forEach((t) => {
        const active = t.dataset.evTab === tabId;
        t.classList.toggle("active", active);
        t.setAttribute("aria-selected", String(active));
      });
      qsa(".ev-pane").forEach((p) => p.classList.toggle("active", p.id === tabId));
    }
    if (open) {
      renderGuestQueueHost();
      if ($("cuesheetHost")) eventModes?.cuesheet?.render($("cuesheetHost"));
    }
    markDirty();
  };
  $("btnEventTools")?.addEventListener("click", () => toggleEventDrawer());
  $("btnCloseEventDrawer")?.addEventListener("click", () => toggleEventDrawer(false));
  qsa(".ev-tab").forEach((tab) => {
    tab.addEventListener("click", () => toggleEventDrawer(true, tab.dataset.evTab));
  });
  const syncQuizToggleBtn = () => {
    const active = Boolean(eventModes?.quiz?.getState?.()?.active);
    const btn = $("btnQuizToggle");
    if (btn) {
      btn.setAttribute("aria-pressed", String(active));
      btn.classList.toggle("active", active);
      btn.textContent = active ? "노래맞추기 종료" : "노래맞추기 시작";
    }
    if ($("quizPaneHint")) $("quizPaneHint").hidden = active;
  };
  state._syncQuizToggleBtn = syncQuizToggleBtn;
  $("btnQuizToggle")?.addEventListener("click", () => {
    eventModes?.quiz?.toggle();
    syncQuizToggleBtn();
  });
  const addSelectedToCuesheet = () => {
    const sel = state.studioRows[state.selectedIndex];
    if (!sel || sel.isFolder) { showToast("먼저 목록에서 노래를 선택해 주세요."); return; }
    eventModes?.cuesheet?.addTrack(sel, sel.note || "", true);
    if ($("cuesheetHost")) eventModes?.cuesheet?.render($("cuesheetHost"));
    showToast(`큐시트에 추가됨: ${sel.title}`);
  };
  $("btnAddCuesheet")?.addEventListener("click", addSelectedToCuesheet);
  const toggleConsoleHudDrawer = (force) => {
    if (!consoleHud) return;
    const open = consoleHud.toggleMirror(force);
    $("btnConsoleHud")?.setAttribute("aria-expanded", String(Boolean(open)));
    $("btnConsoleHud")?.classList.toggle("active", Boolean(open));
  };
  $("btnConsoleHud")?.addEventListener("click", () => toggleConsoleHudDrawer());
  $("btnShiftGuide")?.addEventListener("click", () => {
    const pinned = consoleHud?.shiftGuide?.togglePinned?.();
    state.shiftGuidePinned = Boolean(pinned);
    const btn = $("btnShiftGuide");
    btn?.classList.toggle("active", state.shiftGuidePinned);
    btn?.setAttribute("aria-pressed", String(state.shiftGuidePinned));
    pushHostState(true);
  });
  const liveLoopBtn = $("btnLiveLoopCapture");
  if (liveLoopBtn) {
    liveLoopBtn.addEventListener("click", (e) => {
      consoleHud?.fxBurst?.rippleAt?.(liveLoopBtn, "#38bdf8");
      handleLiveLoopAction(e.shiftKey);
    });
    liveLoopBtn.addEventListener("contextmenu", (e) => { e.preventDefault(); handleLiveLoopAction(true); });
  }
  qsa("[data-pro-trans]").forEach((btn) => {
    btn.addEventListener("click", () => {
      consoleHud?.fxBurst?.rippleAt?.(btn, "#38bdf8");
      runProTransition(btn.dataset.proTrans);
    });
  });
  $("btnCelebrationBurst")?.addEventListener("click", (e) => triggerCelebrationAction(e.currentTarget));
  $("btnVisualFx")?.addEventListener("click", () => {
    const order = ["lite", "full", "off"];
    const next = order[(order.indexOf(state.visualFx) + 1) % order.length];
    applyVisualFxMode(next, true);
    const msgs = { lite: "비주얼 효과: 라이트 (저사양 노트북 최적화)", full: "비주얼 효과: 풀 (강력한 비트·축포 연출)", off: "비주얼 효과: 끔 (최소 리소스)" };
    showToast(msgs[next]);
  });
  state._toggleEventDrawer = toggleEventDrawer;
  state._toggleConsoleHud = toggleConsoleHudDrawer;
  $("padShift").addEventListener("click", () => setPanelShift(!panelShifted()));
  $("padBank").addEventListener("click", () => setMagicPanel(true, !funBank));
  $("padRemix").addEventListener("click", () => setMagicPanel(true, false, !remixBank));
  bindPadHit($("padHorn"), playQuickCut);
  bindPadHit($("padBass"), ()=>playFun(7));
  $("padStop")?.addEventListener("click", stopAllFX);
  $("btnMixerStopAllFx")?.addEventListener("click", stopAllFX);
  bindPadHit($("padWiki"), () => {
    const id = getPrimaryActiveDeckId();
    if (performancePads.scratch(id)) {
      flashPad($("padWiki"));
      showHwHud(id + " · 휘끼휘끼", true);
      markDirty();
    }
  });
  bindPadHit($("padDouble"), () => {
    const id = getPrimaryActiveDeckId();
    if (engine.getDeck(id).slip.scratchPhrase(1)) {
      flashPad($("padDouble"));
      showHwHud(id + " · 두 번 긁기", true);
      markDirty();
    } else showHwHud("재생 중인 곡에서 사용하세요", true);
  });
  for (const slider of [$("quickPadLevel"), $("padLevel")]) {
    slider.addEventListener("input", e => adjustPadLevel(e.target.valueAsNumber));
    slider.addEventListener("change", savePadLevel);
  }
  const beatVolSlider = $("beatLevel");
  if (beatVolSlider) {
    beatVolSlider.addEventListener("input", (e) => adjustBeatLevel(e.target.valueAsNumber));
    beatVolSlider.addEventListener("change", saveBeatLevel);
  }
  window.addEventListener("pagehide", () => { savePadLevel(); saveBeatLevel(); });

  // Live Beat Machine control strip buttons
  beatStepEls = qsa("#beatStepStrip .beat-step");
  $("btnBeatSync")?.addEventListener("click", () => {
    const next = beatMachine.getState().syncMode === "auto" ? "free" : "auto";
    beatMachine.setSyncMode(next);
    saveSettingsToServer({ beatSyncMode: next });
    showHwHud(next === "auto" ? "비트 BPM: 덱 자동 동기화" : "비트 BPM: 자유 템포 (프리스타일)", true);
  });
  $("btnBeatBpmDown")?.addEventListener("click", (e) => {
    const st = beatMachine.getState();
    if (st.syncMode === "auto" && st.syncedDeck) {
      beatMachine.setSyncMode("free");
      saveSettingsToServer({ beatSyncMode: "free" });
    }
    beatMachine.nudgeManualBpm(e.shiftKey ? -5 : -1);
    showHwHud(`비트 BPM ${beatMachine.getState().bpm.toFixed(1)}`, true);
  });
  $("btnBeatBpmUp")?.addEventListener("click", (e) => {
    const st = beatMachine.getState();
    if (st.syncMode === "auto" && st.syncedDeck) {
      beatMachine.setSyncMode("free");
      saveSettingsToServer({ beatSyncMode: "free" });
    }
    beatMachine.nudgeManualBpm(e.shiftKey ? 5 : 1);
    showHwHud(`비트 BPM ${beatMachine.getState().bpm.toFixed(1)}`, true);
  });
  $("btnBeatRatio")?.addEventListener("click", () => {
    const order = ["auto", 0.5, 1, 2];
    const cur = beatMachine.getState().tempoRatioSetting ?? "auto";
    const next = order[(order.indexOf(cur) + 1) % order.length];
    beatMachine.setTempoRatio(next);
    showHwHud(`비트 배속: ${next === "auto" ? "AUTO" : next + "x"} (${beatMachine.getState().bpm.toFixed(1)} BPM)`, true);
  });
  const breakBtn = $("btnBeatBreak");
  if (breakBtn) {
    holdPress(breakBtn, () => {
      beatMachine.setBreak(true);
      consoleHud?.fxBurst?.rippleAt?.(breakBtn, "#22d3ee");
      showHwHud("LIVE BEAT · 비트 끊기 (BREAK)", true);
    }, () => {
      if (!beatMachine.getState().breakActive) return;
      beatMachine.setBreak(false);
      lastEdgeDropTs = performance.now();
      consoleHud?.fxBurst?.trigger?.("drop", { color: "#22d3ee", label: "DROP!" });
      eventModes?.standbyVj?.triggerCelebration?.("drop", "DROP!");
      showHwHud("LIVE BEAT · 비트 복귀!", true);
      markDirty();
    });
  }
  $("btnBeatIntensity")?.addEventListener("click", () => {
    const next = beatMachine.toggleIntensity();
    saveSettingsToServer({ beatIntensity: next });
    showHwHud(`LIVE BEAT · ${next === "hook" ? "훅 (풀 사운드)" : "벌스 (랩 구간)"}`, true);
  });
  $("btnBeatEasyMix")?.addEventListener("click", () => {
    const on = beatMachine.toggleEasyMix();
    showHwHud(on ? "간단믹스 ON (곡 저음 자동컷)" : "간단믹스 OFF (저음 복원)", true);
  });
  $("btnBeatAutoFill")?.addEventListener("click", () => {
    const next = !beatMachine.getState().autoFill;
    beatMachine.setAutoFill(next);
    saveSettingsToServer({ beatAutoFill: next });
    showHwHud(`자동필인 ${next ? "ON" : "OFF"}`, true);
  });
  $("btnBeatStop")?.addEventListener("click", () => {
    beatMachine.stop();
    showHwHud("라이브 비트 정지", true);
  });

  // Pads 1..8 with hold-release support for Pad 8 Build-up -> Drop and SHIFT+1 Break
  qsa("[data-beat-pad]").forEach((btn, i) => {
    let heldPid = null;
    let heldShifted = false;
    const onRelease = (e) => {
      if (heldPid === null || (e && e.type !== "blur" && e.pointerId !== heldPid)) return;
      const wasShifted = heldShifted;
      heldPid = null;
      heldShifted = false;
      releasePerformance(i, null, wasShifted);
    };
    btn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const shifted = panelShifted() || e.shiftKey;
      consoleHud?.fxBurst?.rippleAt?.(btn, getComputedStyle(btn).getPropertyValue("--pad") || "#38bdf8");
      if (isBeatMode() && ((!shifted && i === 7) || (shifted && i === 0))) {
        heldPid = e.pointerId;
        heldShifted = shifted;
        try { btn.setPointerCapture(e.pointerId); } catch {}
      }
      playPerformance(i, null, shifted);
    });
    btn.addEventListener("pointerup", onRelease);
    btn.addEventListener("pointercancel", onRelease);
    btn.addEventListener("lostpointercapture", onRelease);
    window.addEventListener("blur", onRelease);
    btn.addEventListener("click", (e) => {
      if (!e.detail) playPerformance(i, null, panelShifted() || e.shiftKey);
    });
  });
  $("btnPauseAll")?.addEventListener("click", pauseEverything);
  $("btnEcoMode")?.addEventListener("click", () => {
    applyRenderFps(state.ecoMode ? 60 : 20, true);
    showToast(state.ecoMode ? "저사양 ECO 모드 ON" : "고성능 60 FPS ON");
  });
  $("btnSplitCueQuick")?.addEventListener("click", toggleConsoleMonitor);
  $("btnFullscreen")?.addEventListener("click", async () => {
    if (window.herculesDesktop?.toggleFullscreen) await window.herculesDesktop.toggleFullscreen();
    else if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  });

  // FX Strip buttons & Dry/Wet
  qsa("[data-fx-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [deckId, fx] = btn.dataset.fxToggle.split(":");
      engine.getDeck(deckId).toggleFX(fx);
      syncStudioControlsFromEngine();
    });
  });
  qsa("[data-fx-hold]").forEach((btn) => {
    const [deckId, fx] = btn.dataset.fxHold.split(":");
    bindHoldFX(btn,engine.getDeck(deckId),fx);
  });
  for (const id of ["A","B"]) {
    buildDeckFX(id);
    wireDeckAdvPopover(id);
  }
  $("fxWetA")?.addEventListener("input", (e) => engine.deckA.setFXWet(Number(e.target.value)));
  $("fxWetB")?.addEventListener("input", (e) => engine.deckB.setFXWet(Number(e.target.value)));

  // Horizontal Loop controls
  qsa("[data-loop]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [deckId, beats] = btn.dataset.loop.split(":");
      engine.getDeck(deckId).setAutoLoop(Number(beats));
      syncStudioControlsFromEngine();
    });
  });
  qsa("[data-loop-io]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [deckId, kind] = btn.dataset.loopIo.split(":");
      if (kind === "in") engine.getDeck(deckId).setLoopIn();
      else engine.getDeck(deckId).setLoopOut();
      syncStudioControlsFromEngine();
    });
  });

  // Dialogs
  $("btnOpenMidi")?.addEventListener("click", () => {
    if (window.herculesAndroid?.openBluetoothPicker && !state.midiConnected) {
      window.herculesAndroid.openBluetoothPicker();
      return;
    }
    if ($("midiLogBox")) $("midiLogBox").textContent = state.midiLogLines.join("\n") || "MIDI 신호 대기 중...";
    $("dlgMidi")?.showModal();
  });
  $("btnOpenPhone")?.addEventListener("click", () => { loadConfigAndInfo(); $("dlgPhone")?.showModal(); });
  $("btnDeckTips").addEventListener("click", () => toggleDeckTips());
  $("btnCloseTips").addEventListener("click", () => toggleDeckTips(false));
  for (const id of ["A","B"]) {
    $("btnSync"+id).addEventListener("pointerenter", () => highlightTip("sync"));
    $("btnCue"+id).addEventListener("pointerenter", () => highlightTip("cue"));
    $("hotCues"+id).addEventListener("pointerenter", () => highlightTip("hot"));
  }
  $("padShift").addEventListener("pointerenter", () => highlightTip("shift"));
  $("btnOpenSettings")?.addEventListener("click", () => { refreshAudioOutputs(); $("dlgSettings")?.showModal(); });
  $("btnReconnectMidi")?.addEventListener("click", () => {
    if (window.herculesAndroid?.openBluetoothPicker) {
      $("dlgMidi")?.close?.();
      window.herculesAndroid.openBluetoothPicker();
      return;
    }
    midi.connect({ preferBridge: state.isDesktop });
  });
  $("btnResetMidiStats")?.addEventListener("click", () => {
    midi.browseFilter.reset();
    state.midiLogLines = [];
    if ($("midiLogBox")) $("midiLogBox").textContent = "초기화됨.";
    updateFilterStatsUI(midi.browseFilter.stats);
  });

  const pushEncoderSettings = () => {
    const next = {
      enabled: $("chkEncFilter").checked,
      disableBrowseKnob: $("chkDisableBrowse").checked,
      invertBrowseDirection: $("chkInvertBrowse").checked,
      debounceMs: Number($("rngDebounce").value),
      reverseLockMs: Number($("rngRevLock").value),
      reverseConfirmTicks: Number($("rngRevTicks").value),
      clampStep: 1,
      remapBrowseTo: $("selRemapBrowse").value,
    };
    const softTakeover = $("chkSoftTakeover").checked;
    const invertPitch = Boolean($("chkInvertPitch")?.checked);
    const swapLoadButtons = $("chkSwapLoadButtons").checked;
    const ledOutputEnabled = Boolean($("chkLedOutput")?.checked);
    const cueDialControlsSampler = $("chkCueDialSampler") ? Boolean($("chkCueDialSampler").checked) : true;
    const leftSamplerQuickSongs = $("chkLeftSamplerQuickSongs") ? Boolean($("chkLeftSamplerQuickSongs").checked) : true;
    const prevLeftQuick = state.leftSamplerQuickSongs;
    const hardwareProfile = $("selHardwareProfile")?.value === "mc" ? "mc" : "dj";
    state.ledOutputEnabled = ledOutputEnabled;
    state.cueDialControlsSampler = cueDialControlsSampler;
    state.leftSamplerQuickSongs = leftSamplerQuickSongs;
    if ($("chkQuickMgrLeftPads")) $("chkQuickMgrLeftPads").checked = leftSamplerQuickSongs;
    state.hardwareProfile = hardwareProfile;
    $("valDebounce").textContent = String(next.debounceMs);
    $("valRevLock").textContent = String(next.reverseLockMs);
    $("valRevTicks").textContent = String(next.reverseConfirmTicks);
    midi.applySettings({ encoderFilter: next, softTakeover, invertPitch, swapLoadButtons, ledOutputEnabled, cueDialControlsSampler, leftSamplerQuickSongs, hardwareProfile });
    updateFilterStatsUI(midi.browseFilter.stats);
    saveSettingsToServer({ encoderFilter: next, softTakeover, invertPitch, swapLoadButtons, ledOutputEnabled, cueDialControlsSampler, leftSamplerQuickSongs, hardwareProfile });
    if (prevLeftQuick !== leftSamplerQuickSongs) {
      renderSamplerDeckC();
      if (guideRows.A?.mode === "SAMPLER") updateGuide("A");
      consoleHud?.updateFromState(engine.getSnapshot(), buildConsoleHudExtra());
      pushHostState(true);
    }
  };
  ["chkEncFilter", "chkSoftTakeover", "chkInvertPitch", "chkSwapLoadButtons", "chkDisableBrowse", "chkInvertBrowse", "chkLedOutput", "chkCueDialSampler", "chkLeftSamplerQuickSongs", "selHardwareProfile", "rngDebounce", "rngRevLock", "rngRevTicks", "selRemapBrowse"].forEach((id) => {
    $(id)?.addEventListener("input", pushEncoderSettings);
    $(id)?.addEventListener("change", pushEncoderSettings);
  });

  // Convenience buttons
  qsa("[data-eq-reset]").forEach((b) => b.addEventListener("click", () => {
    engine.getDeck(b.dataset.eqReset).resetEQAndFilter();
    showToast(`Deck ${b.dataset.eqReset} EQ 및 필터 초기화`);
  }));
  $("btnFadeToA")?.addEventListener("click", () => engine.triggerAutoTransition("toA"));
  $("btnFadeToB")?.addEventListener("click", () => engine.triggerAutoTransition("toB"));
  $("btnBassSwap")?.addEventListener("click", () => { engine.swapBassEQ(); showToast("Deck A <-> B 저음(Bass) 교체"); });
  $("mBtnBassSwap")?.addEventListener("click", () => sendRemoteCmd("bassSwap"));
  $("chkAutoGain")?.addEventListener("change", (e) => { engine.autoGain = e.target.checked; });
  $("chkSplitCue")?.addEventListener("change", (e) => engine.setSplitMonoCue(e.target.checked));
  $("selAudioOutput")?.addEventListener("change", async (e) => {
    manualRouting();
    const nextSink = e.target.value;
    const ok = await engine.setOutputDevice(nextSink);
    if (ok) {
      if (state.settings?.preferredAudioMode==="pcHercules" && engine.monitorMode!=="pcHercules") saveAudioChoice("pc");
      activeOutputSinkId = (!nextSink || nextSink === "default") ? "" : nextSink;
      syncAuxiliaryAudioSink(activeOutputSinkId);
    }
    syncMonitorUI();
    refreshAudioOutputs(false);
    showToast(ok ? "메인 출력 변경 완료 · 헤드폰 출력 방식을 선택하세요." : "출력 장치 변경이 제한됩니다.");
  });
  $("btnRefreshAudioDevices")?.addEventListener("click", () => refreshAudioOutputs(true));
  $("selRenderFps")?.addEventListener("change", (e) => {
    applyRenderFps(e.target.value, true);
  });

  // Folders & Online
  $("btnDlgPickFolder")?.addEventListener("click", pickFolderNative);
  $("btnAddFolder")?.addEventListener("click", async () => {
    const input = $("inputAddFolder");
    const folderPath = (input?.value || "").trim();
    if (!folderPath) return;
    const res = await fetch("/api/folders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "add", path: folderPath }) });
    const data = await res.json();
    if (!res.ok) return showToast(data.error || "폴더 추가 실패");
    input.value = "";
    showToast(`폴더 추가 완료 (${data.count}곡)`);
    fetchLibrary(false);
    fetchFolderRoots();
  });

  $("onlineSearchForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = ($("onlineSearchInput")?.value || "").trim();
    if (isYoutubePlaylistUrl(val)) importYoutubePlaylist(val);
    else runOnlineSearch(val, $("onlineSourceSel")?.value, false);
  });
  $("btnImportPlaylist")?.addEventListener("click", () => {
    importYoutubePlaylist($("onlineSearchInput")?.value || "");
  });
  $("btnDirectLivePlay")?.addEventListener("click", () => {
    const val = ($("onlineSearchInput")?.value || "").trim();
    if (/^https?:\/\//i.test(val)) {
      playYoutubeLive({ webpageUrl: val, title: val, source: "youtube" });
    } else if (state.onlineResults[state.onlineSelectedIndex]) {
      playYoutubeLive(state.onlineResults[state.onlineSelectedIndex]);
    } else {
      showToast("유튜브 URL을 붙여넣거나 먼저 검색해 주세요.");
    }
  });
  $("btnYtPlayPause")?.addEventListener("click", toggleYoutubeLivePlay);
  $("btnMiniYtPlay")?.addEventListener("click", toggleYoutubeLivePlay);
  $("btnYtPrev")?.addEventListener("click", () => stepYoutubeLiveQueue(-1));
  $("btnYtNext")?.addEventListener("click", () => stepYoutubeLiveQueue(1));
  $("btnMiniYtNext")?.addEventListener("click", () => stepYoutubeLiveQueue(1));
  $("btnYtBack15")?.addEventListener("click", () => {
    if (state.ytLive.stream) ytLiveAudio.currentTime = Math.max(0, (ytLiveAudio.currentTime || 0) - 15);
  });
  $("btnYtFwd15")?.addEventListener("click", () => {
    const dur = Number.isFinite(ytLiveAudio.duration) ? ytLiveAudio.duration : (state.ytLive.stream?.duration || 0);
    if (state.ytLive.stream && dur > 0) ytLiveAudio.currentTime = Math.min(dur - 1, (ytLiveAudio.currentTime || 0) + 15);
  });
  $("ytLiveSeek")?.addEventListener("input", (e) => {
    const dur = Number.isFinite(ytLiveAudio.duration) && ytLiveAudio.duration > 0 ? ytLiveAudio.duration : (state.ytLive.stream?.duration || 0);
    if (dur > 0) {
      const targetSec = (Number(e.target.value) / 1000) * dur;
      ytLiveAudio.currentTime = targetSec;
      const ytVid = $("ytLiveVideo");
      if (ytVid && ytVid.src) try { ytVid.currentTime = targetSec; } catch {}
    }
  });
  $("ytLiveVol")?.addEventListener("input", (e) => setYtLiveVolume(Number(e.target.value), true));
  $("miniYtVol")?.addEventListener("input", (e) => setYtLiveVolume(Number(e.target.value), true));
  $("selYtSpeed")?.addEventListener("change", (e) => {
    const sp = Number(e.target.value) || 1;
    state.ytLive.speed = sp;
    ytLiveAudio.playbackRate = sp;
    const ytVid = $("ytLiveVideo");
    if (ytVid) ytVid.playbackRate = sp;
    showToast(`유튜브 재생 속도: ${sp}x`);
  });
  $("btnYtAutoDuck")?.addEventListener("click", () => {
    state.ytLive.autoDuck = !state.ytLive.autoDuck;
    syncYtLiveUI();
    showToast(state.ytLive.autoDuck ? "DJ 덱 재생 시 유튜브 자동 페이드아웃 ON" : "유튜브 자동 페이드아웃 OFF");
  });
  $("btnYtAutoNext")?.addEventListener("click", () => {
    if (state.isAndroid) return toggleAutoNextEnabled();
    state.ytLive.autoNext = !state.ytLive.autoNext;
    syncYtLiveUI();
    showToast(state.ytLive.autoNext ? "유튜브 연속 재생 ON" : "유튜브 연속 재생 OFF");
  });
  $("btnYtStandby")?.addEventListener("click", openVdjPopout);
  $("btnYtToA")?.addEventListener("click", () => {
    const item = state.ytLive.currentItem || state.onlineResults[state.onlineSelectedIndex];
    if (item) loadOnlineTrackToDeck(item, "A");
    else showToast("전송할 유튜브 곡이 없습니다.");
  });
  $("btnYtToB")?.addEventListener("click", () => {
    const item = state.ytLive.currentItem || state.onlineResults[state.onlineSelectedIndex];
    if (item) loadOnlineTrackToDeck(item, "B");
    else showToast("전송할 유튜브 곡이 없습니다.");
  });
  $("btnDirectUrlA")?.addEventListener("click", () => {
    const val = ($("onlineSearchInput")?.value || "").trim();
    if (!/^https?:\/\//i.test(val)) return showToast("유튜브/사운드클라우드 URL을 입력하세요.");
    loadOnlineTrackToDeck({ webpageUrl: val, source: $("onlineSourceSel")?.value || "youtube" }, "A");
  });
  $("btnDirectUrlB")?.addEventListener("click", () => {
    const val = ($("onlineSearchInput")?.value || "").trim();
    if (!/^https?:\/\//i.test(val)) return showToast("유튜브/사운드클라우드 URL을 입력하세요.");
    loadOnlineTrackToDeck({ webpageUrl: val, source: $("onlineSourceSel")?.value || "youtube" }, "B");
  });
  const applyYtChipQuery = (inputId, chip, isMobile) => {
    const cur = ($(inputId)?.value || "").trim();
    let nextQ = chip;
    if ((chip === "TJ 노래방" || chip === "금영 노래방") && cur && !/노래방\s*$/.test(cur)) {
      const base = cur.replace(/\s*(TJ|금영)\s*노래방\s*$/i, "").trim();
      if (base) nextQ = `${base} ${chip}`;
    }
    if ($(inputId)) $(inputId).value = nextQ;
    runOnlineSearch(nextQ, "youtube", isMobile);
  };
  $("mOnlineSearchForm")?.addEventListener("submit", (e) => { e.preventDefault(); runOnlineSearch($("mOnlineInput")?.value, "youtube", true); });
  $("mBtnOpenYtApp")?.addEventListener("click", () => {
    openMyYouTube($("mOnlineInput")?.value);
  });
  $("btnStudioOpenYtApp")?.addEventListener("click", () => {
    openMyYouTube($("onlineSearchInput")?.value);
  });
  $("btnAndroidQuickYt")?.addEventListener("click", () => {
    if(state.viewMode==="studio") showStudioTab("tabOnline");
    else document.querySelector('[data-m-tab="mPanelYoutube"]')?.click();
  });
  $("btnAndroidQuickYtMusic")?.addEventListener("click", () => {
    openAndroidYoutubeMusicApp("");
  });
  $("btnAndroidSfxPopup")?.addEventListener("click", openAndroidSfxDialog);
  $("btnMobSfxPopup")?.addEventListener("click", openAndroidSfxDialog);
  $("btnOpenToastPopup")?.addEventListener("click", toggleToastSongsDialog);
  $("btnAndroidToastPopup")?.addEventListener("click", openToastSongsDialog);
  $("btnMobToastPopup")?.addEventListener("click", openToastSongsDialog);
  $("btnCloseToastPopup")?.addEventListener("click", () => $("dlgToastSongs")?.close());
  $("btnCloseToastFooter")?.addEventListener("click", () => $("dlgToastSongs")?.close());
  $("btnToastEditSlots")?.addEventListener("click", () => {
    $("dlgToastSongs")?.close();
    openQuickSongsManager("toast");
  });
  $("toastFilterInput")?.addEventListener("input", renderToastSongsDialog);
  $("btnToastStopFx")?.addEventListener("click", () => stopAllFX());
  $("btnQuickHercules4ch")?.addEventListener("click", () => {
    if (monitorPending) return;
    if (engine.monitorMode === "multichannel") restoreComputerOutput({ persist: true });
    else routeConsoleAudio({ silent: false, persist: true });
  });

  // Mobile Big-Finger FX & EQ + Auto Pull-Down Popup (#dlgMobileFxEq) & Mixer Auto-EQ Bar
  $("mBtnOpenFxEqFromMixer")?.addEventListener("click", () => openMobileFxEqDialog());
  $("mBtnOpenFxEqFromFx")?.addEventListener("click", () => openMobileFxEqDialog(state.mobileFxDeck || "A"));
  $("btnCloseMobileFxEq")?.addEventListener("click", () => $("dlgMobileFxEq")?.close());
  $("btnCloseMobileFxEqFooter")?.addEventListener("click", () => $("dlgMobileFxEq")?.close());
  qsa("#dlgMobileFxEq [data-fxeq-deck]").forEach((btn) => {
    btn.addEventListener("click", () => {
      mobileFxEqState.target = btn.dataset.fxeqDeck || "A";
      syncMobileFxEqDialog(engine.getSnapshot());
    });
  });
  qsa("#dlgMobileFxEq [data-eq-sweep-sec]").forEach((btn) => {
    btn.addEventListener("click", () => {
      mobileFxEqState.sweepSec = Number(btn.dataset.eqSweepSec) || 4;
      syncMobileFxEqDialog(engine.getSnapshot());
    });
  });
  qsa("#dlgMobileFxEq [data-dlg-fx-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const fx = btn.dataset.dlgFxToggle;
      if (!fx) return;
      const decks = getFxEqTargetDecks();
      const anyOn = decks.some((dk) => Boolean(dk.fx?.[fx]));
      decks.forEach((dk) => dk.setFX(fx, !anyOn));
      syncMobileFxEqDialog(engine.getSnapshot());
    });
  });
  if ($("btnDlgFxBuildUp")) {
    holdPress(
      $("btnDlgFxBuildUp"),
      () => { getFxEqTargetDecks().forEach((dk) => dk.setBuildUp(true)); syncMobileFxEqDialog(); },
      () => { getFxEqTargetDecks().forEach((dk) => { if (dk.buildUpActive) dk.setBuildUp(false); }); syncMobileFxEqDialog(); }
    );
  }
  if ($("btnDlgFxRoll")) {
    holdPress(
      $("btnDlgFxRoll"),
      () => { getFxEqTargetDecks().forEach((dk) => dk.setFX("roll", true)); syncMobileFxEqDialog(); },
      () => { getFxEqTargetDecks().forEach((dk) => dk.setFX("roll", false)); syncMobileFxEqDialog(); }
    );
  }
  if ($("btnDlgFxBrake")) {
    holdPress(
      $("btnDlgFxBrake"),
      () => { getFxEqTargetDecks().forEach((dk) => dk.setFX("brake", true)); syncMobileFxEqDialog(); },
      () => { getFxEqTargetDecks().forEach((dk) => dk.setFX("brake", false)); syncMobileFxEqDialog(); }
    );
  }
  $("btnDlgFxEchoFreeze")?.addEventListener("click", () => {
    const okAny = getFxEqTargetDecks().some((dk) => dk.triggerEchoFreeze());
    if (okAny) showHwHud(`${mobileFxEqState.target} · 에코종료`, true);
    else showToast("곡을 불러온 뒤 에코종료를 사용해 주세요.");
    syncMobileFxEqDialog(engine.getSnapshot());
  });
  $("rngDlgFxWet")?.addEventListener("input", (e) => {
    const val = Number(e.target.value);
    getFxEqTargetDecks().forEach((dk) => dk.setFXWet(val));
    if ($("valDlgFxWet")) $("valDlgFxWet").textContent = `${Math.round(val * 100)}%`;
  });
  qsa("#dlgMobileFxEq [data-dlg-wet-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = Number(btn.dataset.dlgWetPreset);
      if (!Number.isFinite(val)) return;
      getFxEqTargetDecks().forEach((dk) => dk.setFXWet(val));
      syncMobileFxEqDialog(engine.getSnapshot());
    });
  });
  [
    ["rngDlgEqHigh", "high", "valDlgEqHigh"],
    ["rngDlgEqMid", "mid", "valDlgEqMid"],
    ["rngDlgEqLow", "low", "valDlgEqLow"],
  ].forEach(([rngId, band, valId]) => {
    $(rngId)?.addEventListener("input", (e) => {
      const val = Number(e.target.value);
      getFxEqTargetDecks().forEach((dk) => dk.setEQ(band, val));
      if ($(valId)) $(valId).textContent = fmtEqDbBadge(val, false);
    });
  });
  qsa("#dlgMobileFxEq [data-dlg-eq-kill]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const band = btn.dataset.dlgEqKill;
      if (!band) return;
      getFxEqTargetDecks().forEach((dk) => dk.toggleEQKill(band));
      syncMobileFxEqDialog(engine.getSnapshot());
    });
  });
  $("rngDlgEqFilter")?.addEventListener("input", (e) => {
    const val = Number(e.target.value);
    getFxEqTargetDecks().forEach((dk) => { dk.cancelEqSweep?.(); dk.setFilter(val); });
    if ($("valDlgEqFilter")) {
      const fp = Math.round(val * 100);
      $("valDlgEqFilter").textContent = fp === 0 ? "0%" : (fp < 0 ? `LPF ${Math.abs(fp)}%` : `HPF ${fp}%`);
    }
  });
  $("btnDlgFltReset")?.addEventListener("click", () => {
    getFxEqTargetDecks().forEach((dk) => { dk.cancelEqSweep?.(); dk.setFilter(0); });
    syncMobileFxEqDialog(engine.getSnapshot());
  });
  qsa("#dlgMobileFxEq [data-eq-sweep]").forEach((btn) => {
    btn.addEventListener("click", () => {
      runAutoSweepEQAction(btn.dataset.eqSweep || "allDown", mobileFxEqState.target);
    });
  });
  $("btnDlgEqResetNow")?.addEventListener("click", () => {
    getFxEqTargetDecks().forEach((dk) => { dk.cancelEqSweep?.(); dk.resetEQ(); dk.setFilter(0); });
    showToast(`${mobileFxEqState.target === "AB" ? "A+B" : "Deck " + mobileFxEqState.target} EQ 즉시 0 복구`);
    syncMobileFxEqDialog(engine.getSnapshot());
  });
  $("btnDlgBassSwap")?.addEventListener("click", () => {
    engine.swapBassEQ();
    showToast("Deck A <-> B 저음(Bass) 교체");
    syncMobileFxEqDialog(engine.getSnapshot());
  });
  $("btnDlgFxEqStopAll")?.addEventListener("click", () => {
    stopAllFX();
    syncMobileFxEqDialog(engine.getSnapshot());
  });
  qsa("#mEqAutoBar [data-m-eq-sweep]").forEach((btn) => {
    btn.addEventListener("click", () => {
      runAutoSweepEQAction(btn.dataset.mEqSweep || "allDown", null);
    });
  });
  $("mBtnEqResetNow")?.addEventListener("click", () => {
    if (state.viewMode === "remote" && !state.isAndroid) {
      sendRemoteCmd("eqResetNow", { deck: "AB" });
    } else {
      [engine.deckA, engine.deckB].forEach((dk) => { dk.cancelEqSweep?.(); dk.resetEQ(); dk.setFilter(0); });
    }
    showToast("A+B EQ 즉시 0 복구");
  });
  $("mQuizFolderSel")?.addEventListener("change", (e) => {
    const val = e.target.value || "";
    eventModes?.quiz?.setFolder?.(val, { save: true, notifyUser: true });
    syncMobileQuizCard();
  });
  $("btnCloseAndroidSfx")?.addEventListener("click", () => $("dlgAndroidSfx")?.close());
  $("btnCloseAndroidSfxFooter")?.addEventListener("click", () => $("dlgAndroidSfx")?.close());
  $("btnDlgSfxTabCore")?.addEventListener("click", () => setAndroidSfxTab("core"));
  $("btnDlgSfxTabExtra")?.addEventListener("click", () => setAndroidSfxTab("extra"));
  $("dlgAndroidSfx")?.addEventListener("close", savePadLevel);
  $("btnBrandAbout")?.addEventListener("click", () => {
    const dlg = $("dlgBrandAbout");
    if (!dlg) return;
    if (dlg.open) dlg.close();
    else dlg.showModal();
  });
  $("btnCloseBrandAbout")?.addEventListener("click", () => $("dlgBrandAbout")?.close());
  qsa("[data-brand-url]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const url = btn.dataset.brandUrl || "";
      if (url) openBrandLink(url);
    });
  });
  $("rngDlgSfxVol")?.addEventListener("input", (e) => {
    adjustPadLevel(e.target.valueAsNumber);
  });
  $("btnDlgSfxVolDown")?.addEventListener("click", () => {
    adjustPadLevel(Math.max(0, Math.round((engine.samplerVolume - 0.15) * 100) / 100));
  });
  $("btnDlgSfxVolUp")?.addEventListener("click", () => {
    adjustPadLevel(Math.min(2.5, Math.round((engine.samplerVolume + 0.15) * 100) / 100));
  });
  qsa("#dlgAndroidSfx [data-sfx-vol-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = Number(btn.dataset.sfxVolPreset);
      if (Number.isFinite(val)) adjustPadLevel(val);
    });
  });
  $("btnDlgSfxStopAll")?.addEventListener("click", () => {
    stopAllFX();
  });
  qsa("#mYtQuickChips [data-yt-chip]").forEach((btn) => {
    btn.addEventListener("click", () => applyYtChipQuery("mOnlineInput", btn.dataset.ytChip || "", true));
  });
  qsa("#studioYtQuickChips [data-studio-yt-chip]").forEach((btn) => {
    btn.addEventListener("click", () => applyYtChipQuery("onlineSearchInput", btn.dataset.studioYtChip || "", false));
  });
  // Deck A & B
  ["A", "B"].forEach((id) => {
    const deck = engine.getDeck(id);
    $(`btnPlay${id}`)?.addEventListener("click", () => manualTransport(deck));
    $(`btnCue${id}`)?.addEventListener("pointerdown", () => deck.cuePress());
    $(`btnCue${id}`)?.addEventListener("pointerup", () => deck.cueRelease());
    $(`btnCue${id}`)?.addEventListener("pointerleave", () => deck.cueRelease());
    $(`pitchSlider${id}`)?.addEventListener("input", (e) => { deck.setPitch(Number(e.target.value)); midi.notifySoftwarePitchChanged(id); });
    $(`volSlider${id}`)?.addEventListener("input", (e) => deck.setVolume(Number(e.target.value)));
    $(`wfOver${id}`)?.addEventListener("pointerdown", (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      deck.seekRatio((e.clientX - r.left) / r.width);
      markDirty();
    });

    const wave = $("wfZoom"+id);
    if (wave) {
      let pointer = null, lastX;
      wave.addEventListener("pointerdown",e=>{
        if (pointer!==null || e.button!==0 || !deck.buffer || !engine.scratchMode) return;
        wave.setPointerCapture(e.pointerId);
        pointer=e.pointerId;
        lastX=e.clientX;
        deck.jogTouch(true,true);
      });
      wave.addEventListener("pointermove",e=>{
        if (pointer!==e.pointerId || !engine.scratchMode) return;
        const dx=lastX-e.clientX;
        lastX=e.clientX;
        if(dx) deck.jogTurn(dx*.83,true,1);
      });
      const releaseWave=e=>{
        if(pointer===null || (e.type!=="blur" && pointer!==e.pointerId)) return;
        pointer=null;
        deck.jogTouch(false,false);
      };
      for(const type of ["pointerup","pointercancel","lostpointercapture"]) wave.addEventListener(type,releaseWave);
      window.addEventListener("blur",releaseWave);
    }
    const jogEl = qs(`[data-jog="${id}"]`);
    if (jogEl) {
      let jogPointer = null, lastAngle = 0;
      const calcAngle = (ev) => { const r = jogEl.getBoundingClientRect(); return Math.atan2(ev.clientY - (r.top + r.height / 2), ev.clientX - (r.left + r.width / 2)); };
      jogEl.addEventListener("pointerdown", (e) => {
        if (jogPointer !== null || e.button !== 0 || !deck.buffer) return;
        jogEl.setPointerCapture(e.pointerId);
        jogPointer = e.pointerId;
        lastAngle = calcAngle(e);
        deck.jogTouch(true, engine.scratchMode);
      });
      jogEl.addEventListener("pointermove", (e) => {
        if (jogPointer !== e.pointerId) return;
        const a = calcAngle(e);
        let diff = a - lastAngle;
        if (diff > Math.PI) diff -= Math.PI * 2;
        if (diff < -Math.PI) diff += Math.PI * 2;
        lastAngle = a;
        deck.jogTurn(diff * (engine.scratchMode ? 512/(2*Math.PI) : 26), engine.scratchMode, 1.0);
        markDirty();
      });
      const rel = e => {
        if (jogPointer === null || (e.type !== "blur" && e.pointerId !== jogPointer)) return;
        jogPointer = null;
        deck.jogTouch(false, engine.scratchMode);
      };
      window.addEventListener("blur",rel);
      jogEl.addEventListener("pointerup", rel);
      jogEl.addEventListener("pointercancel", rel);
      jogEl.addEventListener("lostpointercapture", rel);
    }

    qs(`[data-deck-file="${id}"]`)?.addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (f) loadLocalFileToDeck(f, id);
      e.target.value = "";
    });

  });
  wireTrackDrops();

  qsa("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const act = btn.dataset.action, deckId = btn.dataset.deck, deck = engine.getDeck(deckId);
      if (act === "tapBpm") deck.tapBpm();
      else if (act === "setDownbeat") { deck.setDownbeatHere(); showToast(`Deck ${deckId} 1박자 그리드 설정`); }
      else if (act === "sync") { runDeckSync(deckId); return; }
      else if (act === "pitchReset") {
        if (typeof deck.disableSync === "function") deck.disableSync(true);
        else deck.setPitch(0);
        midi.notifySoftwarePitchChanged(deckId);
      }
      else if (act === "pitchRange") deck.setPitchRange(deck.pitchRange === 0.08 ? 0.16 : deck.pitchRange === 0.16 ? 0.5 : 0.08);
      else if (act === "pfl") toggleDeckPfl(deck);
      syncStudioControlsFromEngine();
      markDirty();
    });
  });

  qsa("[data-jump]").forEach((b) => b.addEventListener("click", () => { const [id, bt] = b.dataset.jump.split(":"); engine.getDeck(id).beatJump(Number(bt)); markDirty(); }));
  qsa("[data-nudge]").forEach((b) => b.addEventListener("click", () => { const [id, d] = b.dataset.nudge.split(":"); engine.getDeck(id).nudgePhase(Number(d)); markDirty(); }));
  qsa("[data-kill]").forEach((b) => b.addEventListener("click", () => { const [id, band] = b.dataset.kill.split(":"); engine.getDeck(id).toggleEQKill(band); syncStudioControlsFromEngine(); }));
  qsa("[data-filter-reset]").forEach((b) => b.addEventListener("click", () => { engine.getDeck(b.dataset.filterReset).setFilter(0); syncStudioControlsFromEngine(); }));

  $("xfaderSlider")?.addEventListener("input", (e) => engine.setCrossfader(Number(e.target.value)));
  $("xfaderCurve")?.addEventListener("change", (e) => { engine.setCrossfaderCurve(e.target.value); saveSettingsToServer({ crossfaderCurve: e.target.value }); });

  // Folder Explorer & Preview
  $("btnFolderUp")?.addEventListener("click", goUpFolder);
  $("btnPinCurrentFolder")?.addEventListener("click", async () => {
    if (!state.currentDir) return;
    const res = await fetch("/api/folders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "add", path: state.currentDir }) });
    if (res.ok) { showToast(`즐겨찾기 고정됨: ${state.currentDir}`); await Promise.all([fetchLibrary(false), fetchFolderRoots()]); }
  });
  $("btnPreviewToggle")?.addEventListener("click", () => {
    if (state.previewTrackId && !previewAudio.paused) stopPreview();
    else {
      const sel = state.studioRows[state.selectedIndex];
      if (sel && !sel.isFolder) togglePreviewTrack(sel);
    }
  });
  $("previewSeek")?.addEventListener("input", (e) => {
    if (Number.isFinite(previewAudio.duration) && previewAudio.duration > 0) previewAudio.currentTime = (Number(e.target.value) / 100) * previewAudio.duration;
  });

  $("libSearch")?.addEventListener("input", applyLibraryFilter);
  $("btnRescanLib")?.addEventListener("click", () => {
    fetchLibrary(true);
    fetchFolderRoots();
    if (state.folderMode === "dir" && state.currentDir) openPcFolder(state.currentDir);
  });
  $("btnLoadSelectedA")?.addEventListener("click", () => loadCurrentSelectionToDeck("A", false));
  $("btnLoadSelectedB")?.addEventListener("click", () => loadCurrentSelectionToDeck("B", false));
  $("btnDeckLoadA")?.addEventListener("click", () => loadCurrentSelectionToDeck("A", false));
  $("btnDeckLoadB")?.addEventListener("click", () => loadCurrentSelectionToDeck("B", false));
  qsa("[data-m-load-deck]").forEach((btn) => btn.addEventListener("click", () => {
    const deckId = btn.dataset.mLoadDeck === "B" ? "B" : "A";
    const pick = state.selectedMobileTrack || state.filteredTracks[0] || state.tracks[0];
    if (!pick) {
      qsa(".m-nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.mTab === "mPanelBrowse"));
      qsa(".m-tab-panel").forEach((p) => p.classList.toggle("active", p.id === "mPanelBrowse"));
      showToast("목록에서 곡을 먼저 선택해 주세요.");
      return;
    }
    loadMobileTrackToDeck(pick, deckId);
  }));
  $("libUploadInput")?.addEventListener("change", (e) => { if (e.target.files?.length) uploadFilesToServer(Array.from(e.target.files)); e.target.value = ""; });

  // Mobile Controls
  qsa(".m-nav-btn").forEach((btn) => btn.addEventListener("click", () => {
    qsa(".m-nav-btn").forEach((b) => b.classList.toggle("active", b === btn));
    qsa(".m-tab-panel").forEach((p) => p.classList.toggle("active", p.id === btn.dataset.mTab));
  }));
  $("mSearchInput")?.addEventListener("input", applyLibraryFilter);
  $("mFileInput")?.addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    if (state.viewMode === "solo") {
      files.forEach((f) => state.soloTracks.unshift({ id: `solo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, name: f.name, title: f.name.replace(/\.[^.]+$/, ""), artist: "내 핸드폰 음원", ext: (f.name.split(".").pop() || "AUDIO").toUpperCase(), file: f }));
      applyLibraryFilter();
      showToast(`${files.length}곡 추가됨`);
    } else uploadFilesToServer(files);
  });
  qsa("[data-m-cmd]").forEach((btn) => btn.addEventListener("click", () => {
    const payload = { deck: btn.dataset.deck };
    if (btn.dataset.mSec) payload.seconds = Number(btn.dataset.mSec);
    if (btn.dataset.mTeam !== undefined) payload.team = Number(btn.dataset.mTeam);
    if (btn.dataset.mDelta !== undefined) payload.delta = Number(btn.dataset.mDelta);
    sendRemoteCmd(btn.dataset.mCmd, payload);
  }));
  const pulseSfxBtn = (btn) => {
    btn.classList.remove("firing");
    void btn.offsetWidth;
    btn.classList.add("firing");
    clearTimeout(btn._sfxTimer);
    btn._sfxTimer = setTimeout(() => btn.classList.remove("firing"), 220);
  };
  qsa("#mInstantSfxBar [data-m-sfx-bank], #studioAndroidSfxBar [data-m-sfx-bank], #dlgAndroidSfx [data-m-sfx-bank], #dlgToastSongs [data-m-sfx-bank]").forEach((btn) => {
    const fire = (e) => {
      if (e.type === "pointerdown") {
        if (e.button && e.button !== 0) return;
        e.preventDefault();
      } else if (e.detail) {
        return;
      }
      const bank = btn.dataset.mSfxBank || "basic";
      const index = Number(btn.dataset.mSfxIdx || 0);
      pulseSfxBtn(btn);
      if (state.viewMode === "remote" && !state.isAndroid) {
        sendRemoteCmd("instantSfx", { bank, index });
      } else {
        engine.ensureContext();
        if (!Number.isFinite(engine.samplerVolume)) {
          adjustPadLevel(1.25);
          showToast("효과음 볼륨 자동 복구 (125%)");
        }
        performancePads.triggerBankPad(index, getPrimaryActiveDeckId(), bank);
        showHwHud(`효과음 · ${btn.textContent}`, true);
        consoleHud?.flashControl?.("효과음", btn.textContent, 1, "#f59e0b");
        markDirty();
      }
    };
    btn.addEventListener("pointerdown", fire);
    btn.addEventListener("click", fire);
  });
  qsa("#mInstantSfxBar [data-m-sfx-stop]").forEach((btn) => {
    const stopFire = (e) => {
      if (e.type === "pointerdown") {
        if (e.button && e.button !== 0) return;
        e.preventDefault();
      } else if (e.detail) {
        return;
      }
      pulseSfxBtn(btn);
      if (state.viewMode === "remote" && !state.isAndroid) {
        sendRemoteCmd("stopAllFx");
      } else {
        stopAllFX();
      }
    };
    btn.addEventListener("pointerdown", stopFire);
    btn.addEventListener("click", stopFire);
  });
  qsa("[data-m-seek]").forEach((bar) => bar.addEventListener("pointerdown", (e) => {
    const r = bar.getBoundingClientRect();
    sendRemoteCmd("seekRatio", { deck: bar.dataset.mSeek, ratio: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) });
  }));
  $("mBtnAutoMix")?.addEventListener("click", () => sendRemoteCmd("autoTransition"));
  $("mXfader")?.addEventListener("input", (e) => sendRemoteCmd("crossfader", { value: Number(e.target.value) }));
  ["A", "B"].forEach((id) => {
    $(`mBpm${id}`)?.addEventListener("click", () => {
      sendRemoteCmd("pitchReset", { deck: id });
      showToast(`Deck ${id} 원래 속도로 복귀`);
    });
    $(`mVol${id}`)?.addEventListener("input", (e) => sendRemoteCmd("volume", { deck: id, value: Number(e.target.value) }));
    $(`mHigh${id}`)?.addEventListener("input", (e) => sendRemoteCmd("eq", { deck: id, band: "high", value: Number(e.target.value) }));
    $(`mMid${id}`)?.addEventListener("input", (e) => sendRemoteCmd("eq", { deck: id, band: "mid", value: Number(e.target.value) }));
    $(`mLow${id}`)?.addEventListener("input", (e) => sendRemoteCmd("eq", { deck: id, band: "low", value: Number(e.target.value) }));
    $(`mFilter${id}`)?.addEventListener("input", (e) => sendRemoteCmd("filter", { deck: id, value: Number(e.target.value) }));
  });
  qsa("[data-m-fx-deck]").forEach((b) => b.addEventListener("click", () => {
    state.mobileFxDeck = b.dataset.mFxDeck;
    qsa("[data-m-fx-deck]").forEach((x) => x.classList.toggle("active", x === b));
    syncMobileUIFromState(getEffectiveState());
  }));
  qsa(".m-fx-btn").forEach((b) => b.addEventListener("click", () => sendRemoteCmd("toggleFx", { deck: state.mobileFxDeck, fx: b.dataset.mFx })));

  const xyPad = $("xyFxPad");
  if (xyPad) {
    let active = false;
    const setXyVisual = (nx, ny) => {
      $("xyDot").style.left = `${nx * 100}%`;
      $("xyDot").style.top = `${ny * 100}%`;
      $("xyLineY").style.left = `${nx * 100}%`;
      $("xyLineX").style.top = `${ny * 100}%`;
    };
    const handleXY = (e) => {
      const r = xyPad.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      const ny = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
      setXyVisual(nx, ny);
      sendRemoteCmd("fxXY", { deck: state.mobileFxDeck, x: (nx - 0.5) * 2, y: 1 - ny });
    };
    const releaseXY = (e) => {
      if (!active) return;
      active = false;
      if (e?.pointerId !== undefined) {
        try { if (xyPad.hasPointerCapture?.(e.pointerId)) xyPad.releasePointerCapture(e.pointerId); } catch {}
      }
      if (!state.mobileXyLatch) {
        setXyVisual(0.5, 1);
        sendRemoteCmd("fxXY", { deck: state.mobileFxDeck, x: 0, y: 0 });
      }
    };
    xyPad.addEventListener("pointerdown", (e) => {
      active = true;
      try { xyPad.setPointerCapture(e.pointerId); } catch {}
      handleXY(e);
    });
    xyPad.addEventListener("pointermove", (e) => { if (active) handleXY(e); });
    xyPad.addEventListener("pointerup", releaseXY);
    xyPad.addEventListener("pointercancel", releaseXY);

    $("mBtnXyLatch")?.addEventListener("click", () => {
      state.mobileXyLatch = !state.mobileXyLatch;
      const b = $("mBtnXyLatch");
      b.setAttribute("aria-pressed", String(state.mobileXyLatch));
      b.textContent = state.mobileXyLatch ? "고정 ON" : "고정 OFF";
      if (!state.mobileXyLatch) {
        setXyVisual(0.5, 1);
        sendRemoteCmd("fxXY", { deck: state.mobileFxDeck, x: 0, y: 0 });
      }
    });

    // Gyro Tilt FX Swing (20Hz throttled DeviceOrientation -> Filter & FX Wet)
    let lastGyroTs = 0;
    const onGyro = (ev) => {
      if (!state.mobileGyroFx) return;
      const now = performance.now();
      if (now - lastGyroTs < 50) return;
      lastGyroTs = now;
      const gamma = Number(ev.gamma) || 0; // left/right tilt -45..45
      const beta = Number(ev.beta) || 0;   // raise phone 15..75
      const x = Math.max(-1, Math.min(1, gamma / 42));
      const y = Math.max(0, Math.min(1, (beta - 20) / 52));
      setXyVisual((x + 1) / 2, 1 - y);
      sendRemoteCmd("fxXY", { deck: state.mobileFxDeck, x, y });
    };
    $("mBtnGyroFx")?.addEventListener("click", async () => {
      const next = !state.mobileGyroFx;
      if (next && typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
        try {
          const perm = await DeviceOrientationEvent.requestPermission();
          if (perm !== "granted") { showToast("기울기 센서 권한이 필요합니다."); return; }
        } catch { showToast("기울기 센서를 사용할 수 없습니다."); return; }
      }
      state.mobileGyroFx = next;
      const b = $("mBtnGyroFx");
      b?.setAttribute("aria-pressed", String(next));
      if (next) {
        window.addEventListener("deviceorientation", onGyro);
        showToast("기울기 FX ON: 좌우 기울기=필터, 들어올림=FX WET");
      } else {
        window.removeEventListener("deviceorientation", onGyro);
        setXyVisual(0.5, 1);
        sendRemoteCmd("fxXY", { deck: state.mobileFxDeck, x: 0, y: 0 });
        showToast("기울기 FX OFF (원음 복귀)");
      }
    });
  }

  // Mobile One-Hand MC Tab
  $("mMcPlayPause")?.addEventListener("click", () => sendRemoteCmd("togglePlayback"));
  $("mMcTalkover")?.addEventListener("click", () => sendRemoteCmd("talkoverToggle"));
  $("mMcSmoothFade")?.addEventListener("click", () => sendRemoteCmd("smoothFadeOut"));
  $("mMcNextMix")?.addEventListener("click", () => sendRemoteCmd("autoNextNow"));
  $("mMcAirhorn")?.addEventListener("click", () => sendRemoteCmd("instantSfx", { bank: "basic", index: 0 }));
  const mDrum = $("mMcDrumroll");
  if (mDrum) {
    let drumHeld = false;
    const startDrum = (e) => {
      if (drumHeld) return;
      drumHeld = true;
      try { mDrum.setPointerCapture(e.pointerId); } catch {}
      sendRemoteCmd("drumrollStart");
    };
    const endDrum = () => {
      if (!drumHeld) return;
      drumHeld = false;
      sendRemoteCmd("drumrollRelease");
    };
    mDrum.addEventListener("pointerdown", startDrum);
    mDrum.addEventListener("pointerup", endDrum);
    mDrum.addEventListener("pointercancel", endDrum);
  }

  // Stage A Live Safety & Harmonic Match UI Controls
  $("btnLoadLock")?.addEventListener("click", () => {
    setLoadLock(!state.loadLock, true);
    showToast(state.loadLock ? "안전 잠금 ON (재생 중 덱 실수 로드 차단)" : "안전 잠금 OFF");
  });
  $("chkLoadLock")?.addEventListener("change", (e) => setLoadLock(e.target.checked, true));
  $("btnHarmonicMatch")?.addEventListener("click", () => {
    state.harmonicHighlight = !state.harmonicHighlight;
    const b = $("btnHarmonicMatch");
    b?.classList.toggle("active", state.harmonicHighlight);
    b?.setAttribute("aria-pressed", String(state.harmonicHighlight));
    saveSettingsToServer({ harmonicHighlight: state.harmonicHighlight });
    renderStudioLibrary();
    showToast(state.harmonicHighlight ? "어울리는 곡 강조 ON (BPM +-6% & Camelot 키)" : "어울리는 곡 강조 OFF");
  });
  $("btnResetPlayed")?.addEventListener("click", () => {
    state.playedTrackIds.clear();
    state.deckPlaySec.A = 0;
    state.deckPlaySec.B = 0;
    $("btnResetPlayed").hidden = true;
    renderStudioLibrary();
    showToast("재생 이력 표시를 초기화했습니다.");
  });

  // Quick-Song Hotkey Slots (1..8) Click, Right-Click Editor Popover & Controls
  const quickMenu = $("quickSlotMenu");
  const openQuickSlotMenu = (slotIdx, anchorEl) => {
    if (!quickMenu) return;
    state.editingQuickSlot = slotIdx;
    const s = state.quickSlots[slotIdx] || { slot: slotIdx, label: "", path: "", startSec: 0, track: null };
    if ($("quickSlotMenuTitle")) $("quickSlotMenuTitle").textContent = `퀵송 ${slotIdx + 1}번 편집`;
    if ($("quickSlotLabelInput")) $("quickSlotLabelInput").value = s.label || s.track?.title || "";
    if ($("quickSlotTrackInfo")) {
      const tName = s.track && !s.missing ? (s.track.title || s.track.name) : s.missing ? "파일 없음" : "없음";
      $("quickSlotTrackInfo").textContent = `배정된 곡: ${tName} · 시작점 ${fmtTime(s.startSec || 0)}`;
    }
    try { quickMenu.showPopover(); } catch {}
    const box = (anchorEl || $(`quickSlot${slotIdx}`) || $("btnQuickBarToggle"))?.getBoundingClientRect();
    if (box) {
      const pw = quickMenu.offsetWidth || 312;
      const ph = quickMenu.offsetHeight || 164;
      quickMenu.style.left = Math.max(6, Math.min(window.innerWidth - pw - 6, box.left)) + "px";
      const preferTop = box.top - ph - 6;
      quickMenu.style.top = (preferTop >= 6 ? preferTop : Math.max(6, Math.min(window.innerHeight - ph - 6, box.bottom + 6))) + "px";
    }
    $("quickSlotLabelInput")?.focus();
  };
  for (let i = 0; i < 8; i++) {
    const btn = $(`quickSlot${i}`);
    if (!btn) continue;
    btn.addEventListener("click", (e) => triggerQuickSlot(i, { standby: e.shiftKey }));
    btn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openQuickSlotMenu(i, btn);
    });
  }
  $("btnQuickBarToggle")?.addEventListener("click", () => {
    openQuickSongsManager("quick");
  });
  $("btnOpenQuickManager")?.addEventListener("click", () => {
    openQuickSongsManager(state.isAndroid ? $("quickTrackBar")?.dataset.bank : "quick");
  });
  qsa("#dlgQuickSongs [data-quick-cfg-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setQuickConfigTab(btn.dataset.quickCfgTab || "quick");
    });
  });
  $("btnQuickDeckTarget")?.addEventListener("click", () => {
    const next = state.quickDeckTarget === "A" ? "B" : state.quickDeckTarget === "B" ? "auto" : "A";
    setQuickDeckTarget(next, true);
    const desc = next === "A" ? "A덱 고정 (왼쪽 PLAY/PAUSE 정지)" : next === "B" ? "B덱 고정 (오른쪽 PLAY/PAUSE 정지)" : "A/B 자동 교대";
    showToast(`퀵송 재생 덱: ${desc}`);
    showHwHud(`퀵송 덱 -> ${desc}`, true);
  });
  $("chkQuickMgrLeftPads")?.addEventListener("change", (e) => {
    setLeftSamplerQuickSongs(Boolean(e.target.checked), true);
  });
  qsa("#dlgQuickSongs [data-quick-target]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setQuickDeckTarget(btn.dataset.quickTarget, true);
    });
  });
  $("btnCloseQuickAssignPop")?.addEventListener("click", () => {
    try { $("quickAssignRowPop")?.hidePopover(); } catch {}
  });
  $("btnCloseQuickSlotMenu")?.addEventListener("click", () => { try { quickMenu?.hidePopover(); } catch {} });
  const saveQuickSlotLabel = async () => {
    const slot = state.editingQuickSlot || 0;
    const label = ($("quickSlotLabelInput")?.value || "").trim().slice(0, 28);
    const res = await mutateQuickTracks({ action: "setSlot", slot, label });
    if (res) {
      showToast(`퀵송 ${slot + 1}번 이름 저장: ${label || "(기본)"}`);
      try { quickMenu?.hidePopover(); } catch {}
    }
  };
  $("btnSaveQuickSlotLabel")?.addEventListener("click", saveQuickSlotLabel);
  $("quickSlotLabelInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); saveQuickSlotLabel(); }
  });
  $("btnQuickAssignSelected")?.addEventListener("click", async () => {
    const sel = state.studioRows[state.selectedIndex];
    if (!sel || sel.isFolder) { showToast("먼저 목록에서 노래를 선택해 주세요."); return; }
    const slot = state.editingQuickSlot || 0;
    const res = await mutateQuickTracks({
      action: "setSlot",
      slot,
      trackId: sel.id,
      path: sel.fullPath || "",
      label: (sel.title || sel.name || "").slice(0, 28),
      startSec: 0,
    });
    if (res) {
      showToast(`퀵송 ${slot + 1}번 배정 완료: ${sel.title || sel.name}`);
      try { quickMenu?.hidePopover(); } catch {}
    }
  });
  $("btnQuickCaptureCue")?.addEventListener("click", async () => {
    const slot = state.editingQuickSlot || 0;
    const curSlot = state.quickSlots[slot];
    if (!curSlot || !curSlot.path) { showToast("먼저 이 슬롯에 곡을 배정해 주세요."); return; }
    const matchDeck = ["A", "B"].map((id) => engine.getDeck(id)).find((d) => hasDeckAudio(d) && d.track?.id === curSlot.track?.id)
      || engine.getDeck(getPrimaryActiveDeckId());
    if (!hasDeckAudio(matchDeck)) { showToast("먼저 덱에 곡을 불러와 원하는 위치에 맞춰 주세요."); return; }
    const sec = Math.max(0, Math.round(matchDeck.getCurrentTime() * 100) / 100);
    const res = await mutateQuickTracks({ action: "setSlot", slot, startSec: sec });
    if (res) {
      showToast(`퀵송 ${slot + 1}번 시작점 저장: ${fmtTime(sec)}`);
      try { quickMenu?.hidePopover(); } catch {}
    }
  });
  $("btnQuickResetCue")?.addEventListener("click", async () => {
    const slot = state.editingQuickSlot || 0;
    const res = await mutateQuickTracks({ action: "setSlot", slot, startSec: 0 });
    if (res) {
      showToast(`퀵송 ${slot + 1}번 시작점 00:00 초기화`);
      try { quickMenu?.hidePopover(); } catch {}
    }
  });
  $("btnQuickClearSlot")?.addEventListener("click", async () => {
    const slot = state.editingQuickSlot || 0;
    const res = await mutateQuickTracks({ action: "clearSlot", slot });
    if (res) {
      showToast(`퀵송 ${slot + 1}번 비움`);
      try { quickMenu?.hidePopover(); } catch {}
    }
  });

  // Mood Tag Quick Filter, Track Tag Popover & Setlist History Dialog
  qsa("#moodTagChips .mood-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.activeMoodTag = chip.dataset.moodTag || "";
      qsa("#moodTagChips .mood-chip").forEach((c) => c.classList.toggle("active", c === chip));
      applyLibraryFilter();
    });
  });

  const tagPop = $("trackTagPopover");
  const tagBtn = $("btnTrackTagPop");
  if (tagPop && tagBtn) {
    tagBtn.popoverTargetElement = tagPop;
    let editingTrack = null;
    const syncTagButtons = () => {
      const tags = Array.isArray(editingTrack?.tags) ? editingTrack.tags : [];
      qsa("#trackTagPresetGrid [data-edit-tag]").forEach((b) => {
        b.classList.toggle("active", tags.includes(b.dataset.editTag));
      });
    };
    const saveEditingTrackTags = async (nextTags) => {
      if (!editingTrack || !editingTrack.id) return;
      const clean = [...new Set(nextTags.map((x) => String(x || "").replace(/^#/, "").trim()).filter(Boolean))].slice(0, 8);
      editingTrack.tags = clean;
      for (const list of [state.tracks, state.dirListing.tracks || []]) {
        const hit = list.find((t) => t.id === editingTrack.id);
        if (hit) hit.tags = [...clean];
      }
      syncTagButtons();
      applyLibraryFilter();
      try {
        await fetch("/api/track-meta", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: editingTrack.id, tags: clean }),
        });
      } catch {}
    };
    const placeTagPop = () => {
      const box = tagBtn.getBoundingClientRect();
      const pw = tagPop.offsetWidth || 296;
      const ph = tagPop.offsetHeight || 168;
      tagPop.style.left = Math.max(6, Math.min(window.innerWidth - pw - 6, box.right - pw)) + "px";
      const preferTop = box.top - ph - 6;
      tagPop.style.top = (preferTop >= 6 ? preferTop : Math.max(6, Math.min(window.innerHeight - ph - 6, box.bottom + 6))) + "px";
    };
    tagPop.addEventListener("toggle", () => {
      if (!tagPop.matches(":popover-open")) return;
      const sel = state.studioRows[state.selectedIndex];
      if (!sel || sel.isFolder) {
        tagPop.hidePopover();
        showToast("먼저 목록에서 노래를 선택해 주세요.");
        return;
      }
      editingTrack = sel;
      if ($("trackTagTitle")) $("trackTagTitle").textContent = `태그: ${sel.title || sel.name || "선택 곡"}`;
      syncTagButtons();
      placeTagPop();
    });
    $("btnCloseTrackTagPop")?.addEventListener("click", () => tagPop.hidePopover());
    qsa("#trackTagPresetGrid [data-edit-tag]").forEach((b) => {
      b.addEventListener("click", () => {
        if (!editingTrack) return;
        const tg = b.dataset.editTag;
        const cur = Array.isArray(editingTrack.tags) ? [...editingTrack.tags] : [];
        const idx = cur.indexOf(tg);
        if (idx >= 0) cur.splice(idx, 1); else cur.push(tg);
        saveEditingTrackTags(cur);
      });
    });
    $("btnAddCustomTrackTag")?.addEventListener("click", () => {
      if (!editingTrack) return;
      const inp = $("inputCustomTrackTag");
      const val = (inp?.value || "").replace(/^#/, "").trim();
      if (!val) return;
      const cur = Array.isArray(editingTrack.tags) ? [...editingTrack.tags] : [];
      if (!cur.includes(val)) cur.push(val);
      inp.value = "";
      saveEditingTrackTags(cur);
      showToast(`#${val} 태그 추가됨`);
    });
    window.addEventListener("resize", () => { if (tagPop.matches(":popover-open")) placeTagPop(); });
  }

  const renderSetlistTable = (dateStr) => {
    const sel = $("selSetlistDate");
    const tbody = $("setlistTbody");
    const sum = $("setlistSummaryText");
    const sessions = state.setlistSessions || [];
    if (sel) {
      sel.innerHTML = "";
      if (!sessions.length) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "기록 없음";
        sel.appendChild(opt);
      } else {
        sessions.forEach((s) => {
          const opt = document.createElement("option");
          opt.value = s.date;
          opt.textContent = `${s.date} (${(s.items || []).length}곡)`;
          sel.appendChild(opt);
        });
        sel.value = dateStr && sessions.some((s) => s.date === dateStr) ? dateStr : sessions[0].date;
      }
    }
    const curSession = sessions.find((s) => s.date === sel?.value) || null;
    const items = curSession?.items || [];
    if (sum) {
      sum.textContent = curSession
        ? `${curSession.date} · 총 ${items.length}곡 기록됨`
        : "10초 이상 재생된 곡이 날짜별로 자동 기록됩니다.";
    }
    if (!tbody) return;
    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="empty-msg">아직 기록된 곡이 없습니다.</td></tr>`;
      return;
    }
    const frag = document.createDocumentFragment();
    items.forEach((it) => {
      const tr = document.createElement("tr");
      const timeStr = it.offsetLabel || (it.playedAt ? new Date(it.playedAt).toTimeString().slice(0, 8) : "--:--:--");
      tr.innerHTML = `
        <td class="mono-cell"></td>
        <td><div class="track-title-line"></div><div class="track-sub-line"></div></td>
        <td class="mono-cell"></td>
        <td class="mono-cell"></td>
        <td class="mono-cell"></td>
      `;
      tr.children[0].textContent = timeStr;
      qs(".track-title-line", tr).textContent = it.title || "Untitled";
      qs(".track-sub-line", tr).textContent = it.artist || "";
      tr.children[2].textContent = it.bpm ? String(it.bpm) : "-";
      tr.children[3].textContent = it.key || "-";
      tr.children[4].textContent = it.deck || "-";
      frag.appendChild(tr);
    });
    tbody.innerHTML = "";
    tbody.appendChild(frag);
  };

  const openSetlistDialog = async () => {
    try {
      const res = await fetch("/api/setlist");
      const data = await res.json();
      state.setlistSessions = Array.isArray(data.sessions) ? data.sessions : [];
    } catch {
      state.setlistSessions = [];
    }
    renderSetlistTable();
    $("dlgSetlist")?.showModal();
  };
  $("btnOpenSetlist")?.addEventListener("click", openSetlistDialog);
  $("btnEventSetlist")?.addEventListener("click", openSetlistDialog);
  $("selSetlistDate")?.addEventListener("change", (e) => renderSetlistTable(e.target.value));
  $("btnSetlistExportTxt")?.addEventListener("click", () => {
    const date = $("selSetlistDate")?.value;
    if (!date) { showToast("내보낼 셋리스트가 없습니다."); return; }
    const a = document.createElement("a");
    a.href = `/api/setlist/export?date=${encodeURIComponent(date)}`;
    a.download = `setlist-${date}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast(`셋리스트 저장: setlist-${date}.txt`);
  });
  $("btnSetlistToCuesheet")?.addEventListener("click", () => {
    const date = $("selSetlistDate")?.value;
    const session = (state.setlistSessions || []).find((s) => s.date === date);
    if (!session || !session.items?.length) { showToast("복원할 곡이 없습니다."); return; }
    let added = 0;
    session.items.forEach((it) => {
      const track = state.tracks.find((t) => t.id === it.id)
        || { id: it.id || `set_${Date.now()}_${added}`, title: it.title, artist: it.artist || "", bpm: it.bpm || 0, key: it.key || "" };
      eventModes?.cuesheet?.addTrack?.(track, `[${it.offsetLabel || date}]`, false);
      added++;
    });
    if ($("cuesheetHost")) eventModes?.cuesheet?.render?.($("cuesheetHost"));
    $("dlgSetlist")?.close();
    state._toggleEventDrawer?.(true, "evPaneCuesheet");
    showToast(`${date} 셋리스트 ${added}곡을 큐시트로 복원했습니다.`);
  });
  $("btnSetlistDeleteDate")?.addEventListener("click", async () => {
    const date = $("selSetlistDate")?.value;
    if (!date) return;
    try {
      const res = await fetch(`/api/setlist/${encodeURIComponent(date)}`, { method: "DELETE" });
      const data = await res.json();
      state.setlistSessions = Array.isArray(data.sessions) ? data.sessions : [];
      renderSetlistTable();
      showToast(`${date} 셋리스트 기록을 삭제했습니다.`);
    } catch {
      showToast("셋리스트 삭제에 실패했습니다.");
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) markDirty();
  });

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || e.target?.isContentEditable ||
        e.target?.matches?.("input:not([type=range]), textarea, select")) return;
    const code = e.code || (e.key === " " ? "Space" : /^[a-z]$/i.test(e.key) ? "Key" + e.key.toUpperCase() : e.key);
    const toastDlg = $("dlgToastSongs");
    if (toastDlg?.open) {
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (code === "KeyG" || code === "Backquote") {
          e.preventDefault();
          if (!e.repeat) toastDlg.close();
          return;
        }
        if (/^(Numpad|Digit)[1-8]$/.test(code)) {
          e.preventDefault();
          if (!e.repeat) triggerToastSlot(Number(code.slice(-1)) - 1, { standby: e.shiftKey, toggleIfPlaying: true });
          return;
        }
      }
      return;
    }
    if (state.viewMode !== "studio" || e.ctrlKey || e.metaKey || document.querySelector("dialog[open]")) return;
    if (!e.altKey && (code === "KeyG" || code === "Backquote") && state.activeDockTab !== "tabYouTubeWeb") {
      e.preventDefault();
      if (!e.repeat) toggleToastSongsDialog();
      return;
    }
    // Quick-Song global hotkeys ALWAYS work in Studio (even when MAGIC is ON!): Alt+1..8 and F2..F9
    if (e.altKey && /^(Numpad|Digit)[1-8]$/.test(code)) {
      e.preventDefault();
      if (!e.repeat) triggerQuickSlot(Number(code.slice(-1)) - 1, { standby: e.shiftKey });
      return;
    }
    if (e.altKey) return;
    if (/^F([2-9])$/.test(code)) {
      e.preventDefault();
      if (!e.repeat) triggerQuickSlot(Number(code.slice(1)) - 2, { standby: e.shiftKey });
      return;
    }
    if (e.key === "Enter" && e.target?.closest?.(".deck-fx-menu, .fx-strip, .fx-unit-badge")) return;
    if (code === "Space") {
      e.preventDefault();
      if (!e.repeat) toggleStudioPlayback();
      return;
    }
    if (e.target?.matches?.("input[type=range]") && (e.key.startsWith("Arrow") || e.key === "Tab")) return;
    if (e.repeat && !e.key.startsWith("Arrow")) {
      if (e.key === "Enter" || e.key === "Backspace") e.preventDefault();
      return;
    }
    if (code === "F1" || (code === "Escape" && !$("deckTips").hidden)) {
      e.preventDefault(); toggleDeckTips(); return;
    }
    if (code === "KeyR" && state.activeDockTab !== "tabYouTubeWeb") {
      e.preventDefault(); toggleRemix(); return;
    }
    if (code === "KeyQ" || code === "KeyP") return manualTransport(code === "KeyQ" ? engine.deckA : engine.deckB);
    if (code === "KeyV") {
      if (state.activeDockTab === "tabLocal") $("btnPreviewToggle")?.click();
      return;
    }
    if (["KeyZ", "KeyX", "KeyN", "KeyM", "Minus", "Equal", "NumpadSubtract", "NumpadAdd"].includes(code)) {
      e.preventDefault();
      const deck = ["KeyZ", "KeyX"].includes(code) ? engine.deckA :
        ["KeyN", "KeyM"].includes(code) ? engine.deckB : null;
      const step = ["KeyZ", "KeyN", "Minus", "NumpadSubtract"].includes(code) ? -.05 : .05;
      if (deck) deck.setVolume(deck.volume + step);
      else engine.setMasterVolume(engine.masterVolume + step);
      showHwHud((deck ? "덱 " + deck.id : "마스터") + " 음량 " +
        Math.round((deck ? deck.volume : engine.masterVolume) * 100) + "%", true);
      return;
    }
    if (e.key === "Escape") {
      if (!e.repeat) stopAllFX();
      return;
    }
    if (/^(Numpad|Digit)[09]$/.test(e.code)) {
      e.preventDefault();
      if (!e.repeat) e.code.endsWith("9") ? playQuickCut() : playFun(7);
      return;
    }
    if (/^(Numpad|Digit)[1-8]$/.test(code)) {
      if (midi.magicMode) {
        e.preventDefault();
        if (!e.repeat) playPerformance(Number(code.slice(-1)) - 1, null, panelShifted() || e.shiftKey);
        return;
      }
      if (state.activeDockTab !== "tabYouTubeWeb") {
        e.preventDefault();
        if (!e.repeat) triggerQuickSlot(Number(code.slice(-1)) - 1, { standby: e.shiftKey });
        return;
      }
    }
    if (state.activeDockTab === "tabYouTubeWeb" &&
        (["ArrowUp", "ArrowDown", "Enter", "Backspace", "Tab", "1", "2"].includes(e.key) || code === "KeyF")) return;
    if (e.key === "ArrowUp") { e.preventDefault(); moveLibrarySelection(-1); }
    else if (e.key === "ArrowDown") { e.preventDefault(); moveLibrarySelection(1); }
    else if (e.key === "Enter") { e.preventDefault(); if (!e.repeat) handleBrowsePushAction(false); }
    else if (e.key === "Backspace") {
      if (state.activeDockTab === "tabLocal" && (folderUpPath() !== null || currentFolderRequest)) {
        e.preventDefault();
        goUpFolder();
      }
    }
    else if (e.key === "Tab") { e.preventDefault(); setBrowseFocus(state.browseFocus === "folders" ? "tracks" : "folders", true); }
    else if (code === "KeyF") { setBrowseFocus(state.browseFocus === "folders" ? "tracks" : "folders", true); }
    else if (code === "KeyB") { toggleBrowserExpand(); }
    else if (code === "KeyC") { toggleConsoleView(); }
    else if (code === "KeyT") { e.preventDefault(); toggleTalkover(); }
    else if (code === "KeyE") { e.preventDefault(); state._toggleEventDrawer?.(); }
    else if (code === "KeyH") { e.preventDefault(); state._toggleConsoleHud?.(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); engine.setCrossfader(engine.crossfader - 0.08); }
    else if (e.key === "ArrowRight") { e.preventDefault(); engine.setCrossfader(engine.crossfader + 0.08); }
    else if (code === "KeyA") { if(videoDeck?.owns("A")) return videoDeck.cue(); engine.deckA.cuePress(); setTimeout(() => engine.deckA.cueRelease(), 60); }
    else if (code === "KeyL") { if(videoDeck?.owns("B")) return videoDeck.cue(); engine.deckB.cuePress(); setTimeout(() => engine.deckB.cueRelease(), 60); }
    else if (code === "KeyS") { runDeckSync("A"); }
    else if (code === "KeyK") { runDeckSync("B"); }
  });
  window.addEventListener("keyup", (e) => {
    if (!midi.magicMode) return;
    if (/^(Numpad|Digit)8$/.test(e.code) && beatMachine.buildupActive) {
      releasePerformance(7, null, false);
    } else if (/^(Numpad|Digit)1$/.test(e.code) && beatMachine.getState().breakActive) {
      releasePerformance(0, null, true);
    }
  });

  window.addEventListener("resize", () => {
    ["wfZoomA", "wfZoomB", "wfOverA", "wfOverB", "jogCanvasA", "jogCanvasB", "beatAlignStrip"].forEach((id) => {
      const el = $(id);
      if (el) canvasMetrics.delete(el);
    });
    invalidateZoomTiles();
    invalidateLibMetrics();
    if ($("bmPhaseTrack")) bmTrackWidth = $("bmPhaseTrack").clientWidth || bmTrackWidth;
    measureLibRowHeight(true);
    if (engine.deckA.buffer) buildOverviewCache("A");
    if (engine.deckB.buffer) buildOverviewCache("B");
    markDirty();
  });

  // Coalesce high-frequency MIDI/engine updates into 1 clean rAF sync (eliminates MIDI fader stutter!)
  engine.on("stateChanged", () => {
    if (remixBank) {
      engine.deckA.slip.syncRemixLevel();
      engine.deckB.slip.syncRemixLevel();
    }
    if (state.viewMode === "solo") {
      syncMobileUIFromState(engine.getSnapshot());
    }
    state.controlsDirty = true;
    markDirty();
    if (state.remoteCount > 0) pushHostState(false);
  });
  engine.on("buildDrop", id => playFun(7, id));
  engine.on("liveLoopChanged", () => {
    state.controlsDirty = true;
    markDirty();
  });
  engine.on("mixPeaks", ({deckId}) => {
    invalidateZoomTiles(deckId);
    buildOverviewCache(deckId);
    if (deckId) { lastOverviewHl[deckId] = -1; lastOverviewStruct[deckId] = ""; }
    state.controlsDirty = true;
    markDirty(deckId);
  });
  engine.on("mixError", () => showToast("MP3를 재생할 수 없습니다. 파일을 확인하세요."));
  engine.on("deckLoaded", ({ deckId } = {}) => {
    if (deckId) {
      if (state.isAndroid) state.deckAlreadyPlayed[deckId]=false;
      engine.getDeck(deckId).slip.clearRemix();
      invalidateZoomTiles(deckId);
      lastOverviewPx[deckId] = -999;
      lastOverviewHl[deckId] = -1;
      lastOverviewStruct[deckId] = "";
      deckLoadAnimTs[deckId] = performance.now();
    }
    if (state.viewMode === "studio") renderStudioLibrary();
    state.controlsDirty = true;
    markDirty(deckId);
    pushVjStateToServer();
    if (state.remoteCount > 0) pushHostState(true);
  });
  engine.on("cuesChanged", ({ deckId }) => {
    saveTrackCues(deckId);
    state.controlsDirty = true;
    markDirty(deckId);
  });
  engine.on("autoTransitionDone", ({ fromDeckId } = {}) => {
    if (fromDeckId) state.deckAlreadyPlayed[fromDeckId] = true;
    state.controlsDirty = true;
    markDirty();
  });
  engine.on("trackEnded", ({ deckId }) => {
    if (pausing) return;
    if (deckId) state.deckAlreadyPlayed[deckId] = true;
    const loading = pendingDeckLoads.get(deckId);
    if (loading) loading.ended = true;
    if (ytInlineState.open) {
      if (!autoNextHeld(engine.getDeck(deckId))) videoNext.localEnded(deckId);
      return;
    }
    if (!state.autoNext.enabled || engine.autoMixActive || state.autoDjLoading || autoNextHeld(engine.getDeck(deckId))) return;
    const otherDeck = engine.getDeck(deckId === "A" ? "B" : "A");
    if (!otherDeck.isPlaying) {
      advanceToNextTrack(deckId, "instant");
    }
  });
}

function pushVjStateToServer() {
  if (state.viewMode !== "studio" || !state.ws || state.ws.readyState !== 1) return;
  const activeDeck = engine.crossfader <= 0.5
    ? (engine.deckA.buffer ? engine.deckA : engine.deckB)
    : (engine.deckB.buffer ? engine.deckB : engine.deckA);
  const vj = eventModes?.standbyVj?.getVjState?.() || {};
  const quiz = eventModes?.quiz?.getState?.();
  const nowPlaying = activeDeck?.buffer
    ? { title: activeDeck.track?.title || "", artist: activeDeck.track?.artist || "" }
    : null;
  state.ws.send(JSON.stringify({
    type: "vj_state",
    state: {
      ...vj,
      quiz: quiz ? { active: quiz.active, round: quiz.round, revealed: quiz.revealed } : vj.quiz,
      nowPlaying,
    },
  }));
}

function renderGuestQueueHost() {
  const host = $("guestQueueHost");
  if (!host || !eventModes?.guestQueue) return;
  eventModes.guestQueue.renderQueue(host, {
    onSearchYoutube: (song) => {
      showStudioTab("tabOnline");
      if ($("onlineSearchInput")) $("onlineSearchInput").value = song;
      runOnlineSearch(song, "youtube", false);
      showToast(`유튜브 검색: ${song}`);
    },
    onBroadcastCheer: (item) => {
      eventModes.standbyVj.broadcastCheer(item, 14000);
      showToast(`대기화면 응원 송출: ${item.name || "관객"}`);
    },
    onDelete: async (id) => {
      await eventModes.guestQueue.deleteRequest(id);
      updateGuestRequestsUI(eventModes.guestQueue.getRequests());
    },
  });
}

function initProModules() {
  const handleShiftTileClick = (keyId) => {
    const activeDeck = resolveShiftTargetDeck("active");
    const map = {
      shift_a_1: { type: "seekStart", deck: "active" },
      shift_a_2: { type: "jumpHighlight", deck: "active" },
      shift_a_3: { type: "smoothFadeOut", deck: "active" },
      shift_a_4: { type: "toggleAutoDj" },
      shift_a_5: { type: "echoFreeze", deck: "active" },
      shift_a_6: { type: "backspin", deck: "active" },
      shift_a_7: { type: "halftime", deck: "active", active: !engine.getDeck(activeDeck).halftimeActive },
      shift_a_8: { type: "stopAllFx" },
      shift_b_1: { type: "drumrollHold", deck: "B", active: false },
      shift_b_2: { type: "quizRandom" },
      shift_b_3: { type: "quizSnippet", seconds: 1 },
      shift_b_4: { type: "quizSnippet", seconds: 3 },
      shift_b_5: { type: "quizDing" },
      shift_b_6: { type: "quizBuzz" },
      shift_b_7: { type: "quizReveal" },
      shift_b_8: { type: "toggleRoulette" },
      shift_play: { type: "smoothFadeOut", deck: activeDeck },
      shift_cue: { type: "jumpHighlight", deck: activeDeck },
      shift_sync: { type: "proTransition", style: "echoDrop", deck: activeDeck },
      shift_pfl_a: { type: "toggleTalkover" },
      shift_pfl_b: { type: "toggleLoadLock" },
      rec_stop_fx: { type: "stopAllFx" },
      rec_talkover: { type: "stopAllFx" },
      shift_rec: { type: "captureLiveLoop" },
      shift_scratch: { type: "cycleScratchGate" },
      shift_loop_party: { type: "toggleScoreboard" },
      shift_samp_enc: { type: "shiftSamplerEnc", deck: "A", delta: 1 },
    };
    if (keyId === "magic_beat_pads" || keyId === "magic_beat_shift") {
      consoleHud?.shiftGuide?.flashShiftKey?.(keyId);
      setMagicPanel(true, false, false);
      if (keyId === "magic_beat_shift") setPanelShift(true);
      return;
    }
    const act = map[keyId];
    if (act) {
      consoleHud?.shiftGuide?.flashShiftKey?.(keyId);
      handleMidiAction(act);
    }
  };

  consoleHud = createConsoleHud({
    engine,
    onCmd: (cmd, payload) => executeCommandOnLocalEngine(cmd, payload),
    onShiftTileClick: handleShiftTileClick,
  });
  consoleHud.fxBurst?.setMode?.(state.visualFx || "lite");
  consoleHud.ghostPitch.mountPitchGuides($("pitchBoxA"), $("pitchBoxB"));
  consoleHud.shiftGuide?.el?.querySelector?.(".sg-close-btn")?.addEventListener("click", () => {
    state.shiftGuidePinned = Boolean(consoleHud.shiftGuide?.isPinned?.());
    $("btnShiftGuide")?.classList.toggle("active", state.shiftGuidePinned);
    $("btnShiftGuide")?.setAttribute("aria-pressed", String(state.shiftGuidePinned));
    pushHostState(true);
  });

  eventModes = createEventModes({
    engine,
    playQuizHit(index){
      engine.ensureContext();
      performancePads.triggerBankPad(index,getPrimaryActiveDeckId(),"variety");
    },
    getTracks: () => (state.folderMode === "dir" && state.dirListing.tracks?.length ? state.dirListing.tracks : state.tracks),
    getAllTracks: () => state.tracks,
    getCurrentBrowseDir: () => (state.folderMode === "dir" ? (state.dirListing?.dir || state.currentDir || "") : ""),
    getQuizFolder: () => state.settings?.quizFolder || "",
    onQuizFolderChange: (folderPath) => {
      if (state.settings) state.settings.quizFolder = folderPath;
      saveSettingsToServer({ quizFolder: folderPath });
      syncMobileQuizCard();
    },
    getSelectedTrack: () => {
      const sel = state.studioRows[state.selectedIndex];
      return sel && !sel.isFolder ? sel : null;
    },
    loadTrackToDeck: (track, deckId) => loadServerTrackToDeck(track, deckId, beginDeckLoad(deckId, null, { bypassLock: true })),
    playDeck: (deckId) => { const d = engine.getDeck(deckId); if (d?.buffer && !d.isPlaying) d.play(false); markDirty(deckId); },
    pauseDeck: (deckId) => { const d = engine.getDeck(deckId); if (d?.isPlaying) d.pause(); markDirty(deckId); },
    triggerBackspin: (deckId) => engine.getDeck(deckId)?.triggerBackspin(),
    triggerEchoFreeze: (deckId) => engine.getDeck(deckId)?.triggerEchoFreeze(),
    playSfx: (name) => {
      engine.ensureContext();
      const id = getPrimaryActiveDeckId();
      if (name === "airhorn") performancePads.triggerBankPad(0, id, "basic");
      else if (name === "crowd") performancePads.triggerBankPad(2, id, "basic");
      else if (name === "boom") performancePads.triggerBankPad(3, id, "basic");
    },
    sendWs: (msg) => {
      if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(msg));
    },
    showToast,
    getSettings: () => state.settings,
    saveSettings: (patch) => saveSettingsToServer(patch),
    getServerInfo: () => state.serverInfo,
    getVjPopoutWin: () => state.vjPopoutWin,
    openVjPopout: openVdjPopout,
    onUiChange: () => {
      if ($("cuesheetHost")) eventModes?.cuesheet?.render($("cuesheetHost"));
      state._syncQuizToggleBtn?.();
      syncMobileQuizCard();
      syncVdjVideosFrame();
      pushVjStateToServer();
      pushPartyStateToServer();
      markDirty();
    },
  });

  if ($("quizBarHost")) eventModes.quiz.mountQuizBar($("quizBarHost"));
  if ($("rouletteHost")) eventModes.roulette?.mountRoulettePanel?.($("rouletteHost"));
  if ($("scoreboardHost")) eventModes.scoreboard?.mountScoreboardPanel?.($("scoreboardHost"));
  if ($("timeBombHost")) eventModes.timeBomb?.mountBombPanel?.($("timeBombHost"));
  if ($("battleBarHost")) eventModes.danceBattle.mountBattleBar($("battleBarHost"));
  if ($("vjControlsHost")) eventModes.standbyVj.mountVjControls($("vjControlsHost"));
  if ($("cuesheetHost")) eventModes.cuesheet.render($("cuesheetHost"));
  renderGuestQueueHost();
}

// ==================== BOOT ====================
async function boot() {
  const urlMode = new URLSearchParams(location.search).get("mode");
  if (urlMode === "hud") {
    mountStandaloneHudMode();
    return;
  }
  if (urlMode === "guest") {
    mountGuestMode();
    return;
  }

  installDialogClosedByFallback();
  initRotaryKnobs();
  initStaticDecksUI();
  initPadGuide();
  initHotDomCache();
  initCanvasObservers();
  initProModules();
  wireAllEvents();
  syncYtLiveUI();
  updateClock();
  setInterval(updateClock, 15000);

  setViewMode(detectInitialViewMode());
  if (state.isAndroid) {
    performancePads.warmClips(true);
    installBeatPanel({beatMachine, engine, state});
    $("dlgAndroidSfxTitle").textContent="효과음";
    for (const el of qsa("#liveBeatOpen,.mode-btn,#btnAndroidToastPopup")) {
      el.addEventListener("click",()=>{if($("dlgAndroidSfx").open)$("dlgAndroidSfx").close();});
    }
    videoNext = createVideoNext({
      engine,state,v:ytInlineState,player:()=>videoDeck,extract:extractYoutubeVideoId,toast:showToast,
      ready:()=>!pausing && !state.autoDjLoading && !pendingDeckLoads.size,
      revision:()=>transportRevision,
      follow:track=>{ if(track?.id) followPlayingRow({kind:"local",track}); }
    });
    videoDeck = createVideoDeck({
      next:videoNext,
      engine, video:ytInlineState, extract:extractYoutubeVideoId,
      changed(){state.controlsDirty=true; markDirty(); if(state.viewMode==="solo") syncMobileUIFromState(engine.getSnapshot());},
      toast:showToast,guard:guardLoadLock,
      prepare(id){
        transportRevision++;
        pendingDeckLoads.get(id)?.abort();
        engine.cancelAutoTransition();
        const d=engine.getDeck(id);
        d.cueRelease();d.pause();
        pausedDecks=pausedDecks.filter(r=>r.deck!==d);
        resumeVideo="";
        if(state.previewTrackId)stopPreview();
      }
    });
    // Only the selected side is prepared. An existing YouTube deck cannot
    // be silently displaced while playing: this mixer uses a single iframe.
    window.loadMiniDeck = (side,videoId,listId="")=>{
      if (!["A","B"].includes(side) || typeof videoId!=="string" || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return false;
      if (!videoDeck || engine.autoMixActive) return false;
      if (ytInlineState.open && ytInlineState.deck!==side &&
          (ytInlineState.playing || ytInlineState.intent==="play")) return false;
      const known=state.onlineResults?.find(item=>extractYoutubeVideoId(item)===videoId);
      return videoDeck.open({videoId,listId,title:known?.title || "YouTube · "+videoId},side,false);
    };
    if ($("btnQuickReconnectMidi")) {
      $("btnQuickReconnectMidi").textContent = "BT/USB 연결";
      $("btnQuickReconnectMidi").title = "블루투스 / USB 허큘리스 콘솔 검색 및 연결";
    }
    if ($("btnReconnectMidi")) {
      $("btnReconnectMidi").textContent = "블루투스 / USB 콘솔 연결";
    }
    $("btnFullscreen")?.remove();
    if ($("ctrlDeviceLabel") && !state.midiConnected) {
      $("ctrlDeviceLabel").textContent = "BT/USB 콘솔 미연결 — 탭하여 연결";
    }
    const studioModeBtn = qs('.mode-btn[data-mode="studio"]');
    const soloModeBtn = qs('.mode-btn[data-mode="solo"]');
    if (studioModeBtn) studioModeBtn.textContent = "스튜디오";
    if (soloModeBtn) soloModeBtn.textContent = "큰버튼";
    const mNavBrowse = qs('.m-nav-btn[data-m-tab="mPanelBrowse"]');
    const mNavMc = qs('.m-nav-btn[data-m-tab="mPanelMc"]');
    if (mNavBrowse) mNavBrowse.textContent = "음악 폴더";
    if (mNavMc) mNavMc.textContent = "MC 버튼";
    for(const id of ["mBtnOpenYtApp","btnStudioOpenYtApp"]) {
      const button=$(id);
      if(!button)continue;
      button.textContent="내 유튜브";
      button.title="Chrome 계정으로 미니 창 열기 · 브라우저 영상 재생 시 덱 소리가 멈출 수 있습니다.";
    }
    if ($("mBtnOpenYtApp")) $("mBtnOpenYtApp").hidden = false;
    if ($("mYtQuickChips")) $("mYtQuickChips").hidden = false;
    if ($("btnStudioOpenYtApp")) $("btnStudioOpenYtApp").hidden = false;
    if ($("studioYtQuickChips")) $("studioYtQuickChips").hidden = false;
    if ($("btnAndroidQuickYt")) $("btnAndroidQuickYt").hidden = false;
    if ($("btnAndroidQuickYtMusic")) $("btnAndroidQuickYtMusic").hidden = false;
    if ($("btnAndroidSfxPopup")) $("btnAndroidSfxPopup").hidden = false;
    if ($("btnMobSfxPopup")) $("btnMobSfxPopup").hidden = false;
    if ($("btnAndroidToastPopup")) $("btnAndroidToastPopup").hidden = false;
    installCompactStudio({state,engine,selectStudioRow,openQuickAssignRowPopover,isTrackFavorited,triggerQuickSlot,saveSettingsToServer});
    if ($("btnMobToastPopup")) $("btnMobToastPopup").hidden = false;
    for (const side of ["A", "B"]) {
      const fxBtn = $("fxMenu" + side);
      if (fxBtn) {
        fxBtn.popoverTargetElement = null;
        fxBtn.removeAttribute("popovertarget");
        fxBtn.addEventListener("click", (e) => {
          e.preventDefault();
          openMobileFxEqDialog(side);
        });
      }
    }
    shownPadLevel = undefined;
    syncPadLevel(engine.samplerVolume);
    if ($("mOnlineStatus")) {
      $("mOnlineStatus").textContent = "내 유튜브에서 영상을 고르고 A 로드 또는 B 로드를 누르세요.";
    }
    qsa("#libraryTbody .load-a-btn").forEach((b) => { b.textContent = "A 로드"; });
    qsa("#libraryTbody .load-b-btn").forEach((b) => { b.textContent = "B 로드"; });
    window.addEventListener("orientationchange", () => setTimeout(() => { invalidateLibMetrics(); syncAndroidViewport(); }, 120));
  }
  applyVisualFxMode(state.visualFx || "lite", false);
  const wakeAudioNow = () => {
    engine.ensureContext();
    performancePads._prepareBus?.();
    performancePads.warmClips(true);
  };
  window.addEventListener("pointerdown", wakeAudioNow, { once: true, capture: true });
  window.addEventListener("keydown", wakeAudioNow, { once: true, capture: true });
  if (state.isDesktop) navigator.mediaDevices?.addEventListener?.("devicechange", outputDevicesChanged);
  setBrowseTargetDeck("A", false);
  syncAutoNextSettingsUI();
  syncQuickDeckTargetUI();
  syncMonitorUI();
  syncBeatMachineUI();
  syncStudioControlsFromEngine();

  // Critical first-paint path only: do not stall initial render on drive/folder enumeration or cached online list.
  await Promise.all([loadConfigAndInfo(), fetchLibrary(false), loadQuickTracks()]);
  renderFolderSidebar();
  updateNextTrackPreview();
  renderFolderBreadcrumbs();
  connectWebSocket();
  markDirty();

  // Non-blocking background explorer & guest requests after first interactive render.
  fetchFolderRoots().catch(() => {});
  fetchCachedOnline().catch(() => {});
  eventModes?.guestQueue?.fetchRequests().then((items) => updateGuestRequestsUI(items)).catch(() => {});

  // Defer AudioContext creation (~310ms) + SFX MP3 decoding & 12-cue DSP (~435ms) 500ms past first paint.
  const startDeferredPadWarm = () => {
    if (state.isAndroid || (state.isDesktop && state.viewMode === "studio")) {
      engine.ensureContext();
      performancePads._prepareBus?.();
    }
    performancePads.warmClips(true);
  };
  setTimeout(() => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => startDeferredPadWarm(), { timeout: 400 });
    } else {
      startDeferredPadWarm();
    }
  }, 500);

  if (state.viewMode === "studio") {
    setTimeout(() => {
      if (!midi._bridgeConnected && !state.isDesktop) midi.connect();
    }, 1000);
  }
  if ("serviceWorker" in navigator) {
    if (state.isDesktop) {
      navigator.serviceWorker.getRegistrations?.().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
    } else {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }

  // Background 1s auto-next check solely when window is minimized/hidden
  setInterval(() => {
    if (document.hidden && state.autoNext.enabled) checkAutoDjRoutine();
  }, 1000);

  // Lightweight 420ms LED heartbeat ONLY when user explicitly enables hardware LED output!
  setInterval(() => {
    if (!document.hidden && state.viewMode === "studio" && state.midiConnected && state.ledOutputEnabled && !engine.deckA.isPlaying && !engine.deckB.isPlaying) {
      midi.syncLedsFromState(engine.getSnapshot());
    }
  }, 420);
  markDirty();
}

boot();
