const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { WebSocketServer } = require("ws");
const QRCode = require("qrcode");
const { extractAudioMeta } = require("./lib/audio-meta");

const DEFAULT_PORT = Number(process.env.PORT || 3377);
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const DATA_DIR = process.env.HERCULES_DATA_DIR || ROOT_DIR;
const CONFIG_DIR = path.join(DATA_DIR, "config");
const MUSIC_DIR = path.join(DATA_DIR, "music");
const TRACKS_DIR = path.join(DATA_DIR, "tracks");
const ONLINE_CACHE_DIR = path.join(DATA_DIR, "cache", "online");
const SETTINGS_FILE = path.join(CONFIG_DIR, "settings.json");
const CUES_FILE = path.join(CONFIG_DIR, "cues.json");
const TRACK_META_FILE = path.join(CONFIG_DIR, "track-meta.json");
const SETLIST_HISTORY_FILE = path.join(CONFIG_DIR, "setlist-history.json");
const QUICK_TRACKS_FILE = path.join(CONFIG_DIR, "quick-tracks.json");
const ONLINE_INDEX_FILE = path.join(ONLINE_CACHE_DIR, "index.json");

const QUICK_SLOT_COUNT = 8;
const QUICK_FAVORITES_MAX = 200;
const QUICK_SEED_SLOTS = [];
const TOAST_SEED_SLOTS = [];
const QUICK_SEED_FAVORITES = [];

const VIDEO_EXTS = new Set([".mp4", ".mov", ".m4v"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".webm", ".opus", ".mp4", ".mov", ".m4v"]);
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".webm": "video/webm",
  ".opus": "audio/opus",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
};

fs.mkdirSync(CONFIG_DIR, { recursive: true });
fs.mkdirSync(MUSIC_DIR, { recursive: true });
fs.mkdirSync(TRACKS_DIR, { recursive: true });
fs.mkdirSync(ONLINE_CACHE_DIR, { recursive: true });

let _portableMusicRootsCache = { ts: 0, roots: [] };

function isExistingDir(p) {
  if (!p || typeof p !== "string") return false;
  try {
    return fs.existsSync(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isExistingFile(p) {
  if (!p || typeof p !== "string") return false;
  try {
    return fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function discoverPortableMusicRoots(extraFolders = [], forceRefresh = false) {
  const now = Date.now();
  const hasExtra = Array.isArray(extraFolders) && extraFolders.length > 0;
  if (!forceRefresh && !hasExtra && now - _portableMusicRootsCache.ts < 60000 && _portableMusicRootsCache.roots.length > 0) {
    return _portableMusicRootsCache.roots.slice();
  }
  const home = os.homedir();
  const candidates = [
    MUSIC_DIR,
    path.join(DATA_DIR, "..", "music"),
    path.join(ROOT_DIR, "music"),
    TRACKS_DIR,
  ];
  if (hasExtra) {
    for (const f of extraFolders) {
      if (typeof f !== "string" || !f.trim()) continue;
      const trimmed = f.trim();
      if (/(?:^|[\\/])(?:music|tracks)$/i.test(trimmed)) {
        candidates.push(trimmed);
      } else {
        candidates.push(path.join(trimmed, "music"));
      }
    }
  }
  candidates.push(path.join(home, "Music"));

  const found = [];
  const seen = new Set();
  for (const cand of candidates) {
    try {
      if (!isExistingDir(cand)) continue;
      const resolved = path.resolve(cand);
      const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
      if (!seen.has(key)) {
        seen.add(key);
        found.push(resolved);
      }
    } catch {
      // skip inaccessible path
    }
  }
  if (!hasExtra || found.length > 0) {
    _portableMusicRootsCache = { ts: now, roots: found.slice() };
  }
  return found;
}

function remapPortablePath(savedPath, libraryTracks = [], options = {}) {
  const raw = typeof savedPath === "string" ? savedPath.trim() : "";
  if (!raw) return "";
  if (!options.ignoreOriginal) {
    try {
      const direct = path.resolve(raw);
      if (isExistingFile(direct)) return direct;
    } catch {
      // continue to portable remap
    }
  }
  const roots = Array.isArray(options.roots)
    ? options.roots
    : discoverPortableMusicRoots(options.extraFolders || []);
  const m = raw.match(/(?:^|[\\/])(?:music|tracks)[\\/](.+)$/i);
  if (m && m[1]) {
    const segs = m[1].split(/[\\/]+/).filter(Boolean);
    if (segs.length > 0) {
      for (const root of roots) {
        try {
          const cand = path.resolve(path.join(root, ...segs));
          if (isExistingFile(cand)) return cand;
        } catch {
          // continue
        }
      }
    }
  }
  const targetBase = path.basename(raw.replace(/\\/g, "/")).toLowerCase();
  if (targetBase && Array.isArray(libraryTracks) && libraryTracks.length > 0) {
    for (const tr of libraryTracks) {
      const fp = tr && tr.fullPath;
      if (!fp) continue;
      if (path.basename(fp).toLowerCase() === targetBase && isExistingFile(fp)) {
        return path.resolve(fp);
      }
    }
  }
  return "";
}

function defaultMusicFolders() {
  const home = os.homedir();
  const candidates = [
    MUSIC_DIR,
    path.join(DATA_DIR, "..", "music"),
    TRACKS_DIR,
    path.join(home, "Music"),
    path.join(home, "Downloads"),
    path.join(home, "Desktop"),
  ];
  const out = [];
  const seen = new Set();
  for (const p of candidates) {
    if (!isExistingDir(p)) continue;
    const resolved = path.resolve(p);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(resolved);
    }
  }
  return out;
}

const DEFAULT_SETTINGS = {
  musicFolders: defaultMusicFolders(),
  crossfaderCurve: "smooth",
  pitchRange: 0.08,
  quantize: true,
  keyLock: false,
  softTakeover: true,
  easyBeatmatchHud: true,
  encoderFilter: {
    enabled: true,
    debounceMs: 65,
    reverseLockMs: 220,
    reverseConfirmTicks: 3,
    clampStep: 1,
    disableBrowseKnob: false,
    invertBrowseDirection: false,
    remapBrowseTo: "none",
  },
  uiScale: 1.0,
  autoSwitchDeckOnLoad: true,
  browsePushMode: "load", // 'load' (폴더면 진입, 곡이면 A/B 로드, 길게=좌측 드라이브) | 'djuced' (폴더면 진입, 곡이면 좌측 탐색기)
  recentFolders: [],
  youtubeWithVideo: true,
  autoMixStyle: "smooth",
  autoNext: {
    enabled: false,
    mode: "mix", // 'mix' (끝나기 전 자동 믹싱 전환) | 'instant' (끝난 직후 바로 재생)
    leadSec: 12,
    order: "sequential", // 'sequential' | 'shuffle'
    loopList: true,
  },
  jogFilter: {
    enabled: true,
    sensitivity: 1.0,
    scratchSensitivity: 1.0,
    invertDirection: false,
  },
  customMappings: {},
  loadLock: false,
  trueSlipMode: false,
  ledOutputEnabled: false,
  hardwareProfile: "dj",
  edgeGlow: true,
  bigTouchHud: true,
  harmonicHighlight: false,
  renderFps: 60,
  cuesheets: [],
  customPads: {},
  soundboardBank: "basic",
  rouletteRange: { min: 1, max: 50 },
  rouletteNames: [],
  scoreboard: [
    { name: "A팀", score: 0 },
    { name: "B팀", score: 0 },
  ],
  visualFx: "lite",
  samplerVolume: 1.25,
  cueDialControlsSampler: true,
  beatVolume: 1.0,
  beatAutoFill: true,
  beatSyncMode: "auto",
  beatIntensity: "hook",
  leftSamplerQuickSongs: true,
  quickDeckTarget: "A",
  preferredAudioMode: "pc",
  quizFolder: "",
};

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return structuredClone(fallback);
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(fallback) ? (Array.isArray(parsed) ? parsed : structuredClone(fallback)) : { ...structuredClone(fallback), ...parsed };
  } catch {
    return structuredClone(fallback);
  }
}

function writeJsonSafe(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
}

function findExecutable(names, extraCandidates = [], fallback = names[0]) {
  for (const cand of extraCandidates) {
    try {
      if (cand && fs.existsSync(cand)) return cand;
    } catch {
      // ignore inaccessible candidate
    }
  }
  const pathEnv = (process.env.PATH || "").split(path.delimiter);
  for (const dir of pathEnv) {
    if (!dir) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        if (fs.existsSync(full)) return full;
      } catch {
        // ignore
      }
    }
  }
  return fallback;
}

const LOCAL_APP_DATA = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
const PROGRAM_FILES = process.env.ProgramFiles || "C:\\Program Files";

const YT_DLP_BIN = findExecutable(["yt-dlp.exe", "yt-dlp"], [
  path.join(LOCAL_APP_DATA, "Programs", "Python", "Python310", "Scripts", "yt-dlp.exe"),
  path.join(LOCAL_APP_DATA, "Programs", "Python", "Python311", "Scripts", "yt-dlp.exe"),
  path.join(LOCAL_APP_DATA, "Programs", "Python", "Python312", "Scripts", "yt-dlp.exe"),
  path.join(LOCAL_APP_DATA, "Programs", "Python", "Python313", "Scripts", "yt-dlp.exe"),
]);

const FFMPEG_BIN = findExecutable(
  ["ffmpeg.exe", "ffmpeg"],
  [
    process.env.FFMPEG_PATH,
    path.join(ROOT_DIR, "bin", "ffmpeg.exe"),
    path.join(DATA_DIR, "bin", "ffmpeg.exe"),
    path.join(LOCAL_APP_DATA, "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
    path.join(os.homedir(), "scoop", "shims", "ffmpeg.exe"),
    "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe",
    path.join(PROGRAM_FILES, "ffmpeg", "bin", "ffmpeg.exe"),
    "C:\\ffmpeg\\bin\\ffmpeg.exe",
  ],
  ""
);

const PYTHON_BIN = findExecutable(["python.exe", "python"], [
  path.join(LOCAL_APP_DATA, "Programs", "Python", "Python310", "python.exe"),
  path.join(LOCAL_APP_DATA, "Programs", "Python", "Python311", "python.exe"),
  path.join(LOCAL_APP_DATA, "Programs", "Python", "Python312", "python.exe"),
  path.join(LOCAL_APP_DATA, "Programs", "Python", "Python313", "python.exe"),
]);

function isLoopbackAddress(addr) {
  const ip = String(addr || "").trim().toLowerCase();
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function normalizeClientIp(req) {
  const raw = String(req.socket?.remoteAddress || "").trim().toLowerCase();
  return raw.startsWith("::ffff:") ? raw.slice(7) : raw || "unknown";
}

function sanitizeSingleLine(value, maxLen) {
  return String(value || "")
    .replace(/[\x00-\x1F\x7F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function sanitizeTags(rawTags) {
  if (!Array.isArray(rawTags)) return null;
  const out = [];
  const seen = new Set();
  for (const item of rawTags) {
    const clean = sanitizeSingleLine(String(item || "").replace(/^#+/, ""), 20);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 8) break;
  }
  return out;
}

function formatLocalDate(ts) {
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function formatLocalTime(ts) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function formatOffsetLabel(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function isYoutubeUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return /(?:^|\.)(?:youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

const MIDI_BRIDGE_SCRIPT = path.join(ROOT_DIR, "lib", "winmm-midi-bridge.py");

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function hashId(str) {
  return crypto.createHash("sha1").update(String(str).toLowerCase()).digest("hex").slice(0, 14);
}

function parseTitleArtist(fileName) {
  const base = path.basename(fileName, path.extname(fileName));
  const sep = base.indexOf(" - ");
  if (sep > 0) {
    return {
      artist: base.slice(0, sep).trim(),
      title: base.slice(sep + 3).trim(),
    };
  }
  return { artist: "", title: base.trim() };
}

function createDJServer(options = {}) {
  const PORT = Number(options.port || DEFAULT_PORT);
  const onPickFolder = options.onPickFolder || null;

  let settings = readJsonSafe(SETTINGS_FILE, DEFAULT_SETTINGS);
  settings.encoderFilter = { ...DEFAULT_SETTINGS.encoderFilter, ...(settings.encoderFilter || {}) };
  settings.jogFilter = { ...DEFAULT_SETTINGS.jogFilter, ...(settings.jogFilter || {}) };
  settings.autoNext = { ...DEFAULT_SETTINGS.autoNext, ...(settings.autoNext || {}) };
  settings.rouletteRange = { ...DEFAULT_SETTINGS.rouletteRange, ...(settings.rouletteRange || {}) };
  if (!Array.isArray(settings.rouletteNames)) settings.rouletteNames = [];
  if (!Array.isArray(settings.scoreboard) || settings.scoreboard.length === 0) {
    settings.scoreboard = structuredClone(DEFAULT_SETTINGS.scoreboard);
  }
  if (!["off", "lite", "full"].includes(settings.visualFx)) {
    settings.visualFx = DEFAULT_SETTINGS.visualFx;
  }
  if (!Number.isFinite(Number(settings.samplerVolume))) {
    settings.samplerVolume = DEFAULT_SETTINGS.samplerVolume;
  } else {
    settings.samplerVolume = Math.max(0, Math.min(2.5, Math.round(Number(settings.samplerVolume) * 100) / 100));
  }
  if (typeof settings.cueDialControlsSampler !== "boolean") {
    settings.cueDialControlsSampler = DEFAULT_SETTINGS.cueDialControlsSampler;
  }
  if (!Number.isFinite(Number(settings.beatVolume))) {
    settings.beatVolume = DEFAULT_SETTINGS.beatVolume;
  } else {
    settings.beatVolume = Math.max(0, Math.min(2.0, Math.round(Number(settings.beatVolume) * 100) / 100));
  }
  if (typeof settings.beatAutoFill !== "boolean") {
    settings.beatAutoFill = DEFAULT_SETTINGS.beatAutoFill;
  }
  if (!["auto", "free"].includes(settings.beatSyncMode)) {
    settings.beatSyncMode = DEFAULT_SETTINGS.beatSyncMode;
  }
  if (!["verse", "hook"].includes(settings.beatIntensity)) {
    settings.beatIntensity = DEFAULT_SETTINGS.beatIntensity;
  }
  if (typeof settings.leftSamplerQuickSongs !== "boolean") {
    settings.leftSamplerQuickSongs = DEFAULT_SETTINGS.leftSamplerQuickSongs;
  }
  if (!["A", "B", "auto"].includes(settings.quickDeckTarget)) {
    settings.quickDeckTarget = DEFAULT_SETTINGS.quickDeckTarget;
  }
  if (!["pc", "hercules4ch", "pcHercules"].includes(settings.preferredAudioMode)) {
    settings.preferredAudioMode = DEFAULT_SETTINGS.preferredAudioMode;
  }
  if (!Array.isArray(settings.cuesheets)) settings.cuesheets = [];
  if (!settings.customPads || typeof settings.customPads !== "object" || Array.isArray(settings.customPads)) {
    settings.customPads = {};
  }
  if (!Array.isArray(settings.musicFolders) || settings.musicFolders.length === 0) {
    settings.musicFolders = defaultMusicFolders();
  } else {
    const liveMusicRoots = discoverPortableMusicRoots(settings.musicFolders, true);
    const normalizedFolders = [];
    const seenFolders = new Set();
    const pushLiveFolder = (p) => {
      if (!isExistingDir(p)) return;
      const resPath = path.resolve(p);
      const key = process.platform === "win32" ? resPath.toLowerCase() : resPath;
      if (!seenFolders.has(key)) {
        seenFolders.add(key);
        normalizedFolders.push(resPath);
      }
    };
    for (const f of settings.musicFolders) {
      if (typeof f !== "string" || !f.trim()) continue;
      if (isExistingDir(f)) {
        pushLiveFolder(f);
      } else if (/(?:^|[\\/])(?:IdeaFactoryMixingStudio|data)[\\/]music$/i.test(f.trim())) {
        pushLiveFolder(MUSIC_DIR);
      } else if (/(?:^|[\\/])(?:IdeaFactoryMixingStudio|data)[\\/]tracks$/i.test(f.trim())) {
        pushLiveFolder(TRACKS_DIR);
      } else if (/(?:^|[\\/])music$/i.test(f.trim()) && liveMusicRoots.length > 0) {
        pushLiveFolder(liveMusicRoots[0]);
      }
    }
    settings.musicFolders = normalizedFolders.length > 0 ? normalizedFolders : defaultMusicFolders();
  }
  if (Array.isArray(settings.recentFolders)) {
    const liveMusicRoots = discoverPortableMusicRoots(settings.musicFolders);
    const cleanedRecent = [];
    const seenRecent = new Set();
    for (const f of settings.recentFolders) {
      if (typeof f !== "string" || !f.trim()) continue;
      let target = "";
      if (isExistingDir(f)) {
        target = path.resolve(f);
      } else {
        const m = f.trim().match(/(?:^|[\\/])(?:music|tracks)(?:[\\/](.+))?$/i);
        if (m && liveMusicRoots.length > 0) {
          const segs = m[1] ? m[1].split(/[\\/]+/).filter(Boolean) : [];
          for (const root of liveMusicRoots) {
            const cand = segs.length > 0 ? path.resolve(path.join(root, ...segs)) : path.resolve(root);
            if (isExistingDir(cand)) {
              target = cand;
              break;
            }
          }
        }
      }
      if (!target) continue;
      const key = process.platform === "win32" ? target.toLowerCase() : target;
      if (!seenRecent.has(key)) {
        seenRecent.add(key);
        cleanedRecent.push(target);
      }
    }
    settings.recentFolders = cleanedRecent.slice(0, 12);
  } else {
    settings.recentFolders = [];
  }
  function sanitizeQuizFolder(raw, musicFolders) {
    const clean = typeof raw === "string" ? sanitizeSingleLine(raw, 500) : "";
    if (!clean) return "";
    if (isExistingDir(clean)) return path.resolve(clean);
    const m = clean.match(/(?:^|[\\/])(?:music|tracks)(?:[\\/](.+))?$/i);
    if (m) {
      const liveMusicRoots = discoverPortableMusicRoots(musicFolders || []);
      const segs = m[1] ? m[1].split(/[\\/]+/).filter(Boolean) : [];
      for (const root of liveMusicRoots) {
        const cand = segs.length > 0 ? path.resolve(path.join(root, ...segs)) : path.resolve(root);
        if (isExistingDir(cand)) return cand;
      }
    }
    return clean;
  }
  settings.quizFolder = sanitizeQuizFolder(settings.quizFolder, settings.musicFolders);
  writeJsonSafe(SETTINGS_FILE, settings);

  let cuesDb = readJsonSafe(CUES_FILE, {});
  let trackMetaCache = readJsonSafe(TRACK_META_FILE, {});
  let setlistSessions = readJsonSafe(SETLIST_HISTORY_FILE, []);
  if (!Array.isArray(setlistSessions)) setlistSessions = [];
  let setlistDirty = false;
  let setlistFlushTimer = null;
  let setlistFlushInFlight = false;
  let onlineIndex = readJsonSafe(ONLINE_INDEX_FILE, {});
  let metaDirty = false;
  let metaFlushTimer = null;
  let metaFlushInFlight = false;

  const SETLIST_MAX_SESSIONS = 30;
  const SETLIST_MAX_ITEMS = 300;
  const SETLIST_DEDUP_MS = 30000;

  function flushSetlistSync() {
    clearTimeout(setlistFlushTimer);
    setlistFlushTimer = null;
    if (!setlistDirty) return;
    setlistDirty = false;
    try {
      writeJsonSafe(SETLIST_HISTORY_FILE, setlistSessions);
    } catch {
      // ignore
    }
  }

  function flushSetlistSoon() {
    if (!setlistDirty || setlistFlushTimer) return;
    setlistFlushTimer = setTimeout(async () => {
      setlistFlushTimer = null;
      if (!setlistDirty || setlistFlushInFlight) return;
      setlistDirty = false;
      setlistFlushInFlight = true;
      try {
        await fs.promises.mkdir(path.dirname(SETLIST_HISTORY_FILE), { recursive: true });
        await fs.promises.writeFile(SETLIST_HISTORY_FILE, JSON.stringify(setlistSessions, null, 2), "utf8");
      } catch {
        // ignore
      } finally {
        setlistFlushInFlight = false;
        if (setlistDirty) flushSetlistSoon();
      }
    }, 150);
  }

  function logSetlistEntry(raw) {
    const id = sanitizeSingleLine(raw.id, 80);
    const title = sanitizeSingleLine(raw.title, 180) || id;
    if (!title) return { error: "트랙 제목 또는 ID가 필요합니다." };
    const artist = sanitizeSingleLine(raw.artist, 120);
    const bpmNum = Number(raw.bpm);
    const bpm = Number.isFinite(bpmNum) && bpmNum > 0 ? Math.round(bpmNum * 10) / 10 : 0;
    const key = sanitizeSingleLine(raw.key, 24);
    const deck = sanitizeSingleLine(raw.deck, 16);
    const tsNum = Number(raw.playedAt);
    const playedAt = Number.isFinite(tsNum) && tsNum > 0 ? Math.floor(tsNum) : Date.now();
    const date = formatLocalDate(playedAt);

    let session = setlistSessions.find((s) => s && s.date === date);
    if (!session) {
      session = { date, items: [] };
      setlistSessions.unshift(session);
      setlistSessions.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      if (setlistSessions.length > SETLIST_MAX_SESSIONS) {
        setlistSessions.length = SETLIST_MAX_SESSIONS;
      }
    }
    if (!Array.isArray(session.items)) session.items = [];

    // Deduplicate if same id (or title when id empty) was logged within 30s
    const dup = session.items.find((it) => {
      const sameTrack = id ? it.id === id : it.title === title;
      return sameTrack && Math.abs(playedAt - (Number(it.playedAt) || 0)) < SETLIST_DEDUP_MS;
    });
    if (dup) {
      return { ok: true, deduplicated: true, entry: dup, session };
    }

    const firstTs = session.items.length > 0 ? Number(session.items[0].playedAt) || playedAt : playedAt;
    const offsetSec = Math.max(0, Math.floor((playedAt - firstTs) / 1000));
    const entry = {
      id,
      title,
      artist,
      bpm,
      key,
      deck,
      playedAt,
      offsetLabel: formatOffsetLabel(offsetSec),
    };
    session.items.push(entry);
    if (session.items.length > SETLIST_MAX_ITEMS) {
      session.items.splice(0, session.items.length - SETLIST_MAX_ITEMS);
    }
    setlistDirty = true;
    flushSetlistSoon();
    return { ok: true, deduplicated: false, entry, session };
  }

  function formatSetlistExportText(session) {
    const dateStr = session?.date || formatLocalDate(Date.now());
    const items = Array.isArray(session?.items) ? session.items : [];
    const lines = [
      `# IdeaFactory Mixing Studio Setlist - ${dateStr} (${items.length} tracks)`,
      "",
    ];
    for (const it of items) {
      const timeTag = `[${formatLocalTime(Number(it.playedAt) || Date.now())}]`;
      const namePart = it.artist ? `${it.artist} - ${it.title}` : it.title || "Untitled";
      const bpmPart = it.bpm ? `${it.bpm} BPM` : "-- BPM";
      const keyPart = it.key || "--";
      lines.push(`${timeTag} ${namePart} (${bpmPart} / ${keyPart})`);
    }
    if (items.length === 0) {
      lines.push("(No played tracks recorded)");
    }
    lines.push("");
    return lines.join("\r\n");
  }

  function flushMetaCacheSync() {
    clearTimeout(metaFlushTimer);
    metaFlushTimer = null;
    if (!metaDirty) return;
    metaDirty = false;
    try {
      writeJsonSafe(TRACK_META_FILE, trackMetaCache);
    } catch {
      // ignore
    }
  }

  function flushMetaCacheSoon() {
    if (!metaDirty || metaFlushTimer) return;
    metaFlushTimer = setTimeout(async () => {
      metaFlushTimer = null;
      if (!metaDirty || metaFlushInFlight) return;
      metaDirty = false;
      metaFlushInFlight = true;
      try {
        await fs.promises.mkdir(path.dirname(TRACK_META_FILE), { recursive: true });
        await fs.promises.writeFile(TRACK_META_FILE, JSON.stringify(trackMetaCache, null, 2), "utf8");
      } catch {
        // ignore
      } finally {
        metaFlushInFlight = false;
        if (metaDirty) flushMetaCacheSoon();
      }
    }, 150);
  }

  // 256-entry LRU in-memory cover buffer cache (caches both hits & misses; async off-main-thread MP3 ID3v2 reader)
  const COVER_CACHE_MAX = 256;
  const COVER_CONCURRENCY = 4;
  const coverCache = new Map(); // id -> { sig, found, mime, data }
  const coverInFlight = new Map(); // key -> Promise<{ sig, found, mime, data }>
  let coverActiveCount = 0;
  const coverWaitQueue = [];

  function acquireCoverSlot() {
    if (coverActiveCount < COVER_CONCURRENCY) {
      coverActiveCount++;
      return Promise.resolve();
    }
    return new Promise((resolve) => coverWaitQueue.push(resolve));
  }

  function releaseCoverSlot() {
    coverActiveCount = Math.max(0, coverActiveCount - 1);
    const next = coverWaitQueue.shift();
    if (next) {
      coverActiveCount++;
      next();
    }
  }

  function findCoverImageSlice(buf, startOff) {
    if (!buf || startOff >= buf.length) return null;
    const maxScan = Math.min(buf.length, startOff + 96);
    for (let i = startOff; i + 4 <= maxScan; i++) {
      const b0 = buf[i], b1 = buf[i + 1], b2 = buf[i + 2], b3 = buf[i + 3];
      if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) {
        return { mime: "image/jpeg", data: Buffer.from(buf.subarray(i)) };
      }
      if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) {
        return { mime: "image/png", data: Buffer.from(buf.subarray(i)) };
      }
      if (b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38) {
        return { mime: "image/gif", data: Buffer.from(buf.subarray(i)) };
      }
      if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46 && i + 12 <= buf.length && buf.toString("latin1", i + 8, i + 12) === "WEBP") {
        return { mime: "image/webp", data: Buffer.from(buf.subarray(i)) };
      }
    }
    return null;
  }

  async function extractMp3CoverAsync(fullPath) {
    let fh = null;
    try {
      fh = await fs.promises.open(fullPath, "r");
      const hdr = Buffer.alloc(10);
      const r0 = await fh.read(hdr, 0, 10, 0);
      if (r0.bytesRead < 10) return { found: false, mime: "", data: null };
      if (hdr[0] !== 0x49 || hdr[1] !== 0x44 || hdr[2] !== 0x33) {
        return { found: false, mime: "", data: null };
      }
      const ver = hdr[3];
      const tagSize =
        ((hdr[6] & 0x7f) << 21) |
        ((hdr[7] & 0x7f) << 14) |
        ((hdr[8] & 0x7f) << 7) |
        (hdr[9] & 0x7f);
      if (tagSize <= 0 || tagSize > 6 * 1024 * 1024) {
        return { found: false, mime: "", data: null };
      }
      const tagBuf = Buffer.alloc(tagSize);
      const r1 = await fh.read(tagBuf, 0, tagSize, 10);
      const len = r1.bytesRead;
      let off = 0;
      // Skip ID3v2 extended header if flag bit 6 is set
      if ((hdr[5] & 0x40) !== 0 && len >= 4) {
        const extSize = ver === 4
          ? ((tagBuf[0] & 0x7f) << 21) | ((tagBuf[1] & 0x7f) << 14) | ((tagBuf[2] & 0x7f) << 7) | (tagBuf[3] & 0x7f)
          : tagBuf.readUInt32BE(0);
        off = ver === 4 ? extSize : extSize + 4;
      }
      while (off < len) {
        if (tagBuf[off] === 0) break;
        if (ver === 2) {
          if (off + 6 > len) break;
          const fid = tagBuf.toString("latin1", off, off + 3);
          const fsize = (tagBuf[off + 3] << 16) | (tagBuf[off + 4] << 8) | tagBuf[off + 5];
          off += 6;
          if (fsize <= 0 || off + fsize > len) break;
          if (fid === "PIC") {
            const img = findCoverImageSlice(tagBuf.subarray(off, off + fsize), 4);
            if (img) return { found: true, mime: img.mime, data: img.data };
          }
          off += fsize;
        } else {
          if (off + 10 > len) break;
          const fid = tagBuf.toString("latin1", off, off + 4);
          const fsize = ver === 4
            ? ((tagBuf[off + 4] & 0x7f) << 21) | ((tagBuf[off + 5] & 0x7f) << 14) | ((tagBuf[off + 6] & 0x7f) << 7) | (tagBuf[off + 7] & 0x7f)
            : tagBuf.readUInt32BE(off + 4);
          off += 10;
          if (fsize <= 0 || off + fsize > len) break;
          if (fid === "APIC") {
            const body = tagBuf.subarray(off, off + fsize);
            let p = 1;
            while (p < body.length && body[p] !== 0) p++;
            p += 2; // skip NUL + picture type byte
            const img = findCoverImageSlice(body, Math.min(p, body.length));
            if (img) return { found: true, mime: img.mime, data: img.data };
          }
          off += fsize;
        }
      }
      return { found: false, mime: "", data: null };
    } catch {
      return { found: false, mime: "", data: null };
    } finally {
      if (fh) {
        try { await fh.close(); } catch {}
      }
    }
  }

  function getCachedCover(id, sig) {
    const entry = coverCache.get(id);
    if (!entry || entry.sig !== sig) return null;
    coverCache.delete(id);
    coverCache.set(id, entry);
    return entry;
  }

  function putCachedCover(id, entry) {
    if (coverCache.has(id)) coverCache.delete(id);
    else if (coverCache.size >= COVER_CACHE_MAX) {
      const oldestKey = coverCache.keys().next().value;
      if (oldestKey !== undefined) coverCache.delete(oldestKey);
    }
    coverCache.set(id, entry);
  }

  function loadCoverAsync(id, fullPath, sig) {
    const cached = getCachedCover(id, sig);
    if (cached) return Promise.resolve(cached);
    const flightKey = `${id}_${sig}`;
    if (coverInFlight.has(flightKey)) return coverInFlight.get(flightKey);

    const task = (async () => {
      await acquireCoverSlot();
      try {
        const again = getCachedCover(id, sig);
        if (again) return again;
        const ext = path.extname(fullPath).toLowerCase();
        let entry;
        if (ext === ".mp3") {
          const res = await extractMp3CoverAsync(fullPath);
          entry = { sig, found: res.found, mime: res.mime, data: res.data };
        } else {
          // Yield to HTTP/MIDI/WS event loop before container tag read on non-MP3 files
          await new Promise((r) => setTimeout(r, 4));
          try {
            const meta = extractAudioMeta(fullPath, true);
            entry =
              meta && meta.cover && meta.cover.data
                ? { sig, found: true, mime: meta.cover.mime || "image/jpeg", data: meta.cover.data }
                : { sig, found: false, mime: "", data: null };
          } catch {
            entry = { sig, found: false, mime: "", data: null };
          }
        }
        putCachedCover(id, entry);
        return entry;
      } finally {
        releaseCoverSlot();
      }
    })();

    coverInFlight.set(flightKey, task);
    task.finally(() => coverInFlight.delete(flightKey));
    return task;
  }

  let trackMap = new Map();
  let trackByPath = new Map();
  let trackByBasename = new Map();
  let trackList = [];
  let cachedLibraryBuf = null;
  const activeDownloads = new Map();
  const qrSvgCache = new Map();
  const ffmpegAvailableCached = Boolean(FFMPEG_BIN && fs.existsSync(FFMPEG_BIN));

  const pendingMetaQueue = [];
  const pendingMetaSet = new Set();
  let enrichTimer = null;
  let enrichRunning = false;
  let enrichStopped = false;

  function invalidateLibraryCache() {
    cachedLibraryBuf = null;
  }

  function getPortableMetaKey(fullPath, size) {
    const raw = String(fullPath || "").trim();
    const m = raw.match(/(?:^|[\\/])(?:music|tracks)[\\/](.+)$/i);
    if (m && m[1]) {
      return "p:" + m[1].replace(/\\/g, "/").toLowerCase();
    }
    const base = path.basename(raw.replace(/\\/g, "/")).toLowerCase();
    return base ? `f:${base}|${Number(size) || 0}` : "";
  }

  function lookupCachedMeta(id, fullPath, size, sig) {
    const direct = trackMetaCache[id];
    const portableKey = getPortableMetaKey(fullPath, size);
    if (direct && direct.sig === sig) {
      // Lazily backfill portable secondary key for cross-PC migration without extra I/O
      if (portableKey && !trackMetaCache[portableKey]) {
        trackMetaCache[portableKey] = { ...direct, size };
        metaDirty = true;
      }
      return { hit: true, cached: direct, portableKey };
    }
    if (portableKey) {
      const alt = trackMetaCache[portableKey];
      if (alt && (alt.size === size || (typeof alt.sig === "string" && alt.sig.startsWith(`v2_${size}_`)))) {
        const promoted = { ...alt, sig, size };
        trackMetaCache[id] = promoted;
        metaDirty = true;
        return { hit: true, cached: promoted, portableKey };
      }
    }
    return { hit: false, cached: direct || (portableKey ? trackMetaCache[portableKey] : null) || null, portableKey };
  }

  function indexTrackInMemory(rec) {
    if (!rec || !rec.id) return;
    trackMap.set(rec.id, rec);
    if (rec.fullPath) {
      const pk = normQuickPathKey(rec.fullPath);
      trackByPath.set(pk, rec);
      const base = path.basename(rec.fullPath).toLowerCase();
      if (base && !trackByBasename.has(base)) {
        trackByBasename.set(base, rec);
      }
    }
  }

  function scheduleBackgroundMetaEnrich() {
    if (enrichStopped || enrichRunning || enrichTimer || pendingMetaQueue.length === 0) return;
    enrichTimer = setTimeout(() => {
      enrichTimer = null;
      runMetaEnrichChunk();
    }, 35);
  }

  async function runMetaEnrichChunk() {
    if (enrichStopped || enrichRunning) return;
    if (pendingMetaQueue.length === 0) return;
    enrichRunning = true;
    const CHUNK_SIZE = 4;
    let updatedAny = false;
    try {
      for (let i = 0; i < CHUNK_SIZE && pendingMetaQueue.length > 0 && !enrichStopped; i++) {
        const job = pendingMetaQueue.shift();
        if (!job) break;
        pendingMetaSet.delete(job.id);
        const existingCache = trackMetaCache[job.id];
        if (existingCache && existingCache.sig === job.sig) continue;
        try {
          const st = await fs.promises.stat(job.fullPath);
          if (!st || !st.isFile()) continue;
          const mtimeMs = Math.floor(st.mtimeMs);
          const sig = `v2_${st.size}_${mtimeMs}`;
          const prev = existingCache || {};
          const parsed = extractAudioMeta(job.fullPath, false);
          const fallback = parseTitleArtist(path.basename(job.fullPath));
          const nextCached = {
            sig,
            size: st.size,
            title: parsed.title || fallback.title,
            artist: parsed.artist || fallback.artist,
            album: parsed.album || "",
            genre: parsed.genre || "",
            bpm: parsed.bpm || (prev.bpm ? prev.bpm : 0),
            key: prev.key || "",
            duration: parsed.duration || (prev.duration ? prev.duration : 0),
            hasCover: Boolean(parsed.hasCover),
            note: prev.note || "",
            playedCount: Number(prev.playedCount) || 0,
            autoCue1: Boolean(prev.autoCue1),
            tags: Array.isArray(prev.tags) ? prev.tags : [],
          };
          trackMetaCache[job.id] = nextCached;
          if (job.portableKey) {
            trackMetaCache[job.portableKey] = { ...nextCached };
          }
          metaDirty = true;
          const tr = trackMap.get(job.id);
          if (tr) {
            tr.artist = nextCached.artist;
            tr.album = nextCached.album;
            tr.genre = nextCached.genre;
            tr.bpm = nextCached.bpm;
            tr.key = nextCached.key;
            tr.duration = nextCached.duration;
            tr.durationText = nextCached.duration > 0 ? formatDuration(nextCached.duration) : "--:--";
            tr.hasCover = nextCached.hasCover;
            tr.coverUrl = nextCached.hasCover ? `/api/cover/${job.id}` : "";
            tr.thumbnail = nextCached.hasCover ? `/api/cover/${job.id}` : "";
          }
          const pub = trackList.find((x) => x.id === job.id);
          if (pub) {
            pub.artist = nextCached.artist;
            pub.album = nextCached.album;
            pub.genre = nextCached.genre;
            pub.bpm = nextCached.bpm;
            pub.key = nextCached.key;
            pub.duration = nextCached.duration;
            pub.durationText = nextCached.duration > 0 ? formatDuration(nextCached.duration) : "--:--";
            pub.hasCover = nextCached.hasCover;
            pub.coverUrl = nextCached.hasCover ? `/api/cover/${job.id}` : "";
            pub.thumbnail = nextCached.hasCover ? `/api/cover/${job.id}` : "";
          }
          updatedAny = true;
        } catch {
          // skip unreadable or deleted file
        }
        if (i + 1 < CHUNK_SIZE && pendingMetaQueue.length > 0 && !enrichStopped) {
          await new Promise((r) => setImmediate(r));
        }
      }
      if (updatedAny) {
        invalidateLibraryCache();
        flushMetaCacheSoon();
      }
    } finally {
      enrichRunning = false;
      if (!enrichStopped && pendingMetaQueue.length > 0) {
        scheduleBackgroundMetaEnrich();
      } else if (!enrichStopped && metaDirty) {
        flushMetaCacheSoon();
      }
    }
  }

  function buildTrackRecord(fullPath, st, opts = {}) {
    const ext = path.extname(fullPath).toLowerCase();
    const name = path.basename(fullPath);
    const id = hashId(fullPath);
    const mtimeMs = Math.floor(st.mtimeMs);
    const sig = `v2_${st.size}_${mtimeMs}`;
    const lookup = lookupCachedMeta(id, fullPath, st.size, sig);
    let cached = lookup.cached;

    const existing = trackMap.get(id);
    if (
      existing &&
      existing.fullPath === fullPath &&
      existing.size === st.size &&
      existing.mtimeMs === mtimeMs &&
      lookup.hit &&
      cached
    ) {
      existing.bpm = cached.bpm || 0;
      existing.key = cached.key || "";
      existing.duration = cached.duration || 0;
      existing.durationText = existing.duration > 0 ? formatDuration(existing.duration) : "--:--";
      existing.note = cached.note || "";
      existing.playedCount = Number(cached.playedCount) || 0;
      existing.autoCue1 = Boolean(cached.autoCue1);
      existing.tags = Array.isArray(cached.tags) ? cached.tags : [];
      indexTrackInMemory(existing);
      return existing;
    }

    if (!lookup.hit) {
      const prev = cached || {};
      const fallback = parseTitleArtist(name);
      if (opts.deferMeta) {
        // ZERO sync audio file reads during startup: build instantly from filename and enrich in background
        cached = {
          sig: "",
          size: st.size,
          title: prev.title || fallback.title,
          artist: prev.artist || fallback.artist,
          album: prev.album || "",
          genre: prev.genre || "",
          bpm: prev.bpm || 0,
          key: prev.key || "",
          duration: prev.duration || 0,
          hasCover: Boolean(prev.hasCover),
          note: prev.note || "",
          playedCount: Number(prev.playedCount) || 0,
          autoCue1: Boolean(prev.autoCue1),
          tags: Array.isArray(prev.tags) ? prev.tags : [],
        };
        if (!pendingMetaSet.has(id)) {
          pendingMetaSet.add(id);
          pendingMetaQueue.push({
            id,
            fullPath,
            size: st.size,
            mtimeMs,
            sig,
            portableKey: lookup.portableKey,
          });
        }
      } else {
        const parsed = extractAudioMeta(fullPath, false);
        cached = {
          sig,
          size: st.size,
          title: parsed.title || fallback.title,
          artist: parsed.artist || fallback.artist,
          album: parsed.album || "",
          genre: parsed.genre || "",
          bpm: parsed.bpm || (prev.bpm ? prev.bpm : 0),
          key: prev.key || "",
          duration: parsed.duration || (prev.duration ? prev.duration : 0),
          hasCover: Boolean(parsed.hasCover),
          note: prev.note || "",
          playedCount: Number(prev.playedCount) || 0,
          autoCue1: Boolean(prev.autoCue1),
          tags: Array.isArray(prev.tags) ? prev.tags : [],
        };
        trackMetaCache[id] = cached;
        if (lookup.portableKey) {
          trackMetaCache[lookup.portableKey] = { ...cached };
        }
        metaDirty = true;
      }
    }

    const rec = {
      id,
      name,
      // Local tracks use the DJ's Windows filenames, including artist prefixes.
      // Keep embedded metadata in the cache, without changing the file or its tags.
      title: name.slice(0, name.length - ext.length) || name,
      artist: cached.artist,
      album: cached.album || "",
      genre: cached.genre || "",
      bpm: cached.bpm || 0,
      key: cached.key || "",
      duration: cached.duration || 0,
      durationText: cached.duration > 0 ? formatDuration(cached.duration) : "--:--",
      note: cached.note || "",
      playedCount: Number(cached.playedCount) || 0,
      autoCue1: Boolean(cached.autoCue1),
      tags: Array.isArray(cached.tags) ? cached.tags : [],
      hasCover: Boolean(cached.hasCover),
      hasVideo: VIDEO_EXTS.has(ext),
      coverUrl: cached.hasCover ? `/api/cover/${id}` : "",
      ext: ext.slice(1).toUpperCase(),
      folder: path.basename(path.dirname(fullPath)),
      folderPath: path.dirname(fullPath),
      fullPath,
      size: st.size,
      sizeText: st.size >= 1048576 ? `${(st.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(st.size / 1024))} KB`,
      mtimeMs,
      source: "local",
      thumbnail: cached.hasCover ? `/api/cover/${id}` : "",
      url: `/api/stream/${id}`,
    };
    indexTrackInMemory(rec);
    return rec;
  }

  let drivesCache = { ts: 0, drives: [] };
  let folderRootsCache = { ts: 0, data: null };

  function invalidateFolderRootsCache() {
    folderRootsCache = { ts: 0, data: null };
    dirCountCache.clear();
  }

  function getAvailableDrives(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && drivesCache.drives.length > 0 && now - drivesCache.ts < 60000) {
      return drivesCache.drives;
    }
    const drives = [];
    if (process.platform === "win32") {
      for (let code = 67; code <= 90; code++) {
        const letter = String.fromCharCode(code);
        const root = `${letter}:\\`;
        try {
          if (fs.existsSync(root)) {
            drives.push({ name: `${letter}: 드라이브`, path: root, kind: "drive" });
          }
        } catch {
          // skip inaccessible drive
        }
      }
    } else {
      drives.push({ name: "/", path: "/", kind: "drive" });
    }
    drivesCache = { ts: now, drives };
    return drives;
  }

  const dirCountCache = new Map(); // dirPath -> { audioCount, dirCount, ts }

  function countAudioQuick(dirPath) {
    const now = Date.now();
    const cached = dirCountCache.get(dirPath);
    if (cached && now - cached.ts < 60000) {
      return { audioCount: cached.audioCount, dirCount: cached.dirCount };
    }
    let audioCount = 0;
    let dirCount = 0;
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      const limit = Math.min(entries.length, 160);
      for (let i = 0; i < limit; i++) {
        const e = entries[i];
        if (e.name.startsWith(".") || e.name === "System Volume Information" || e.name === "$RECYCLE.BIN") continue;
        if (e.isDirectory()) dirCount += 1;
        else if (e.isFile() && AUDIO_EXTS.has(path.extname(e.name).toLowerCase())) audioCount += 1;
      }
    } catch {
      // ignore permission denied
    }
    if (dirCountCache.size > 400) dirCountCache.clear();
    dirCountCache.set(dirPath, { audioCount, dirCount, ts: now });
    return { audioCount, dirCount };
  }

  function getFolderRoots(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && folderRootsCache.data && now - folderRootsCache.ts < 60000) {
      return folderRootsCache.data;
    }
    const home = os.homedir();
    const pinned = [];
    const addPin = (label, p, kind = "pinned") => {
      try {
        if (p && fs.existsSync(p) && fs.statSync(p).isDirectory()) {
          const norm = path.resolve(p);
          if (!pinned.some((x) => x.path.toLowerCase() === norm.toLowerCase())) {
            const c = countAudioQuick(norm);
            pinned.push({ name: label, path: norm, kind, audioCount: c.audioCount, dirCount: c.dirCount });
          }
        }
      } catch {
        // skip
      }
    };
    addPin("휴대용 음악 폴더 (music)", MUSIC_DIR);
    addPin("내 음악 (Music)", path.join(home, "Music"));
    addPin("다운로드 (Downloads)", path.join(home, "Downloads"));
    addPin("바탕화면 (Desktop)", path.join(home, "Desktop"));
    addPin("DJ 트랙 폴더 (tracks)", TRACKS_DIR);
    for (const f of settings.musicFolders) {
      addPin(path.basename(f) || f, f, "favorite");
    }
    const data = { pinned, drives: getAvailableDrives(forceRefresh) };
    folderRootsCache = { ts: now, data };
    return data;
  }

  async function countAudioQuickAsync(dirPath) {
    const now = Date.now();
    const cached = dirCountCache.get(dirPath);
    if (cached && now - cached.ts < 60000) {
      return { audioCount: cached.audioCount, dirCount: cached.dirCount };
    }
    let audioCount = 0;
    let dirCount = 0;
    try {
      const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
      const limit = Math.min(entries.length, 160);
      for (let i = 0; i < limit; i++) {
        const e = entries[i];
        if (e.name.startsWith(".") || e.name === "System Volume Information" || e.name === "$RECYCLE.BIN") continue;
        if (e.isDirectory()) dirCount += 1;
        else if (e.isFile() && AUDIO_EXTS.has(path.extname(e.name).toLowerCase())) audioCount += 1;
      }
    } catch {
      // ignore permission denied
    }
    if (dirCountCache.size > 400) dirCountCache.clear();
    dirCountCache.set(dirPath, { audioCount, dirCount, ts: now });
    return { audioCount, dirCount };
  }

  async function browseDirectory(targetDir) {
    const resolved = path.resolve(targetDir);
    let dirStat;
    try {
      dirStat = await fs.promises.stat(resolved);
    } catch {
      dirStat = null;
    }
    if (!dirStat || !dirStat.isDirectory()) {
      throw new Error("존재하지 않거나 접근할 수 없는 폴더입니다.");
    }
    const entries = await fs.promises.readdir(resolved, { withFileTypes: true });
    const subfolders = [];
    const audioFiles = [];

    let countedDirs = 0;
    const dirCountTasks = [];
    for (const ent of entries) {
      if (ent.name.startsWith(".") || ent.name === "$RECYCLE.BIN" || ent.name === "System Volume Information") continue;
      const full = path.join(resolved, ent.name);
      if (ent.isDirectory()) {
        const idx = subfolders.length;
        subfolders.push({
          name: ent.name,
          path: full,
          audioCount: 0,
          dirCount: 0,
        });
        if (countedDirs < 18) {
          countedDirs += 1;
          dirCountTasks.push(
            countAudioQuickAsync(full).then((stats) => {
              subfolders[idx].audioCount = stats.audioCount;
              subfolders[idx].dirCount = stats.dirCount;
            })
          );
        }
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!AUDIO_EXTS.has(ext)) continue;
        audioFiles.push(full);
      }
    }

    if (dirCountTasks.length > 0) {
      await Promise.all(dirCountTasks);
    }

    const tracks = [];
    let uncachedExtracts = 0;
    const STAT_BATCH = 16;
    for (let i = 0; i < audioFiles.length; i += STAT_BATCH) {
      const slice = audioFiles.slice(i, i + STAT_BATCH);
      const stats = await Promise.all(
        slice.map((full) =>
          fs.promises.stat(full).then(
            (st) => ({ full, st }),
            () => null
          )
        )
      );
      for (const item of stats) {
        if (!item) continue;
        try {
          const id = hashId(item.full);
          const sig = `v2_${item.st.size}_${Math.floor(item.st.mtimeMs)}`;
          const needsDiskTag = !trackMetaCache[id] || trackMetaCache[id].sig !== sig;
          const rec = buildTrackRecord(item.full, item.st);
          const { fullPath: _fp, ...pub } = rec;
          tracks.push(pub);
          if (needsDiskTag) {
            uncachedExtracts += 1;
            if (uncachedExtracts % 4 === 0) {
              await new Promise((r) => setImmediate(r));
            }
          }
        } catch {
          // skip unreadable file
        }
      }
    }

    subfolders.sort((a, b) => (b.audioCount > 0 ? 1 : 0) - (a.audioCount > 0 ? 1 : 0) || a.name.localeCompare(b.name, "ko"));
    const byName = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });
    tracks.sort((a, b) => byName.compare(a.title, b.title));
    flushMetaCacheSoon();

    const parent = path.dirname(resolved);
    const parts = resolved.split(path.sep).filter(Boolean);
    const breadcrumbs = [];
    let acc = "";
    parts.forEach((seg, i) => {
      if (i === 0 && /^[A-Za-z]:$/.test(seg)) acc = seg + path.sep;
      else acc = acc ? path.join(acc, seg) : path.sep + seg;
      breadcrumbs.push({ name: seg, path: acc });
    });

    return {
      dir: resolved,
      parent: parent !== resolved ? parent : null,
      breadcrumbs,
      subfolders,
      tracks,
    };
  }

  function scanFolderRecursive(folderPath, depth, maxDepth, seenPaths, out, opts = {}) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(folderPath, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
      const full = path.join(folderPath, ent.name);
      if (ent.isDirectory()) {
        scanFolderRecursive(full, depth + 1, maxDepth, seenPaths, out, opts);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!AUDIO_EXTS.has(ext)) continue;
        const norm = path.resolve(full).toLowerCase();
        if (seenPaths.has(norm)) continue;
        seenPaths.add(norm);
        try {
          const st = fs.statSync(full);
          out.push(buildTrackRecord(full, st, opts));
        } catch {
          // skip unreadable
        }
      }
    }
  }

  function registerOnlineCacheTracks() {
    const cleaned = {};
    for (const [id, meta] of Object.entries(onlineIndex)) {
      if (!meta || !meta.filePath || !fs.existsSync(meta.filePath)) continue;
      cleaned[id] = meta;
      trackMap.set(id, {
        ...meta,
        fullPath: meta.filePath,
        url: `/api/stream/${id}`,
      });
    }
    onlineIndex = cleaned;
    writeJsonSafe(ONLINE_INDEX_FILE, onlineIndex);
  }

  function normQuickPathKey(p) {
    const resolved = path.resolve(String(p || "").trim());
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }

  function sanitizeQuickStartSec(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.round(n * 100) / 100;
  }

  function defaultQuickLabelFromPath(filePath) {
    if (!filePath) return "";
    const ext = path.extname(filePath);
    const base = path.basename(filePath, ext);
    return sanitizeSingleLine(base, 28);
  }

  function registerTrackFile(filePath) {
    if (typeof filePath !== "string" || !filePath.trim()) return null;
    try {
      const resolved = path.resolve(filePath.trim());
      const ext = path.extname(resolved).toLowerCase();
      if (!AUDIO_EXTS.has(ext) && !VIDEO_EXTS.has(ext)) return null;
      if (!fs.existsSync(resolved)) return null;
      const st = fs.statSync(resolved);
      if (!st.isFile()) return null;
      return buildTrackRecord(resolved, st);
    } catch {
      return null;
    }
  }

  function toPublicQuickTrack(rec) {
    if (!rec) return null;
    return {
      id: rec.id,
      name: rec.name,
      title: rec.title,
      artist: rec.artist || "",
      album: rec.album || "",
      genre: rec.genre || "",
      duration: rec.duration || 0,
      durationText: rec.durationText || "--:--",
      bpm: rec.bpm || 0,
      key: rec.key || "",
      note: rec.note || "",
      playedCount: Number(rec.playedCount) || 0,
      autoCue1: Boolean(rec.autoCue1),
      tags: Array.isArray(rec.tags) ? rec.tags : [],
      ext: rec.ext || "",
      folder: rec.folder || "",
      fullPath: rec.fullPath,
      url: rec.url,
      coverUrl: rec.coverUrl || "",
      thumbnail: rec.thumbnail || "",
      hasCover: Boolean(rec.hasCover),
      hasVideo: Boolean(rec.hasVideo),
      source: rec.source || "local",
    };
  }

  function resolveQuickTrackPath(rawPath, rawTrackId) {
    if (typeof rawPath === "string" && rawPath.trim()) {
      try {
        return path.resolve(rawPath.trim());
      } catch {
        return "";
      }
    }
    if (typeof rawTrackId === "string" && rawTrackId.trim()) {
      const rec = trackMap.get(rawTrackId.trim());
      if (rec && rec.fullPath) {
        try {
          return path.resolve(rec.fullPath);
        } catch {
          return "";
        }
      }
    }
    return "";
  }

  function normalizeQuickSlotsArray(rawSlots) {
    const out = [];
    const byIndex = new Map();
    if (Array.isArray(rawSlots)) {
      rawSlots.forEach((item, arrIdx) => {
        if (!item || typeof item !== "object") return;
        const idx = Number.isInteger(item.slot) && item.slot >= 0 && item.slot < QUICK_SLOT_COUNT ? item.slot : arrIdx;
        if (idx >= 0 && idx < QUICK_SLOT_COUNT && !byIndex.has(idx)) {
          byIndex.set(idx, item);
        }
      });
    }
    for (let i = 0; i < QUICK_SLOT_COUNT; i++) {
      const item = byIndex.get(i);
      const resolvedPath = item ? resolveQuickTrackPath(item.path, item.trackId) : "";
      if (!resolvedPath) {
        out.push({ slot: i, label: "", path: "", startSec: 0 });
      } else {
        out.push({
          slot: i,
          label: sanitizeSingleLine(item.label, 28) || defaultQuickLabelFromPath(resolvedPath),
          path: resolvedPath,
          startSec: sanitizeQuickStartSec(item.startSec),
        });
      }
    }
    return out;
  }

  function normalizeQuickFavoritesArray(rawFavs) {
    const out = [];
    const seen = new Set();
    if (!Array.isArray(rawFavs)) return out;
    for (const item of rawFavs) {
      if (!item || typeof item !== "object") continue;
      const resolvedPath = resolveQuickTrackPath(item.path, item.trackId);
      if (!resolvedPath) continue;
      const key = normQuickPathKey(resolvedPath);
      if (seen.has(key)) continue;
      seen.add(key);
      const ts = Number(item.addedAt);
      out.push({
        path: resolvedPath,
        label: sanitizeSingleLine(item.label, 28) || defaultQuickLabelFromPath(resolvedPath),
        addedAt: Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : Date.now(),
      });
      if (out.length >= QUICK_FAVORITES_MAX) break;
    }
    return out;
  }

  function buildSeededSlotList(seedList, liveMusicRoots) {
    const out = [];
    for (let i = 0; i < QUICK_SLOT_COUNT; i++) {
      const seed = seedList[i];
      const resolved = seed && seed.path
        ? remapPortablePath(seed.path, [], { roots: liveMusicRoots })
        : "";
      if (resolved) {
        const label = sanitizeSingleLine(seed.label, 28) || defaultQuickLabelFromPath(resolved);
        const startSec = sanitizeQuickStartSec(seed.startSec);
        out.push({ slot: i, label, path: resolved, startSec });
      } else {
        out.push({ slot: i, label: "", path: "", startSec: 0 });
      }
    }
    return out;
  }

  function loadOrSeedQuickTracks() {
    const liveMusicRoots = discoverPortableMusicRoots(settings.musicFolders);
    if (!fs.existsSync(QUICK_TRACKS_FILE)) {
      const slots = buildSeededSlotList(QUICK_SEED_SLOTS, liveMusicRoots);
      const toastSlots = buildSeededSlotList(TOAST_SEED_SLOTS, liveMusicRoots);
      const seeded = { slots, toastSlots, favorites: [] };
      try {
        writeJsonSafe(QUICK_TRACKS_FILE, seeded);
      } catch {
        // ignore write failure
      }
      return seeded;
    }
    const raw = readJsonSafe(QUICK_TRACKS_FILE, { slots: [], toastSlots: [], favorites: [] });
    const slots = normalizeQuickSlotsArray(raw.slots);
    const toastSlots = normalizeQuickSlotsArray(raw.toastSlots);
    const favorites = normalizeQuickFavoritesArray(raw.favorites);
    return { slots, toastSlots, favorites };
  }

  let quickTracksDb = loadOrSeedQuickTracks();

  function resolveQuickTrackFast(rawPath, liveMusicRoots) {
    if (typeof rawPath !== "string" || !rawPath.trim()) return null;
    // 1. O(1) in-memory exact path hit (0 syscalls)
    const directRec = trackByPath.get(normQuickPathKey(rawPath));
    if (directRec) return directRec;
    // 2. O(1) in-memory portable music/tracks tail remap (0 syscalls)
    const m = rawPath.trim().match(/(?:^|[\\/])(?:music|tracks)[\\/](.+)$/i);
    if (m && m[1] && Array.isArray(liveMusicRoots)) {
      const segs = m[1].split(/[\\/]+/).filter(Boolean);
      if (segs.length > 0) {
        for (const root of liveMusicRoots) {
          const hit = trackByPath.get(normQuickPathKey(path.join(root, ...segs)));
          if (hit) return hit;
        }
      }
    }
    // 3. O(1) in-memory basename fallback (0 syscalls)
    const base = path.basename(rawPath.trim().replace(/\\/g, "/")).toLowerCase();
    if (base) {
      const baseHit = trackByBasename.get(base);
      if (baseHit) return baseHit;
    }
    // 4. Slow disk fallback ONLY for files outside the scanned library
    const mappedPath = remapPortablePath(rawPath, Array.from(trackMap.values()), { roots: liveMusicRoots });
    return mappedPath ? registerTrackFile(mappedPath) : null;
  }

  function registerQuickTrackFiles() {
    const liveMusicRoots = discoverPortableMusicRoots(settings.musicFolders);
    for (const s of quickTracksDb.slots) {
      if (s && s.path) resolveQuickTrackFast(s.path, liveMusicRoots);
    }
    for (const s of quickTracksDb.toastSlots || []) {
      if (s && s.path) resolveQuickTrackFast(s.path, liveMusicRoots);
    }
    for (const f of quickTracksDb.favorites) {
      if (f && f.path) resolveQuickTrackFast(f.path, liveMusicRoots);
    }
    flushMetaCacheSoon();
  }

  function hydrateSlotList(slotEntries, liveMusicRoots) {
    const arr = Array.isArray(slotEntries) ? slotEntries : [];
    const out = [];
    for (let idx = 0; idx < QUICK_SLOT_COUNT; idx++) {
      const s = arr[idx];
      if (!s || !s.path) {
        out.push({ slot: idx, label: "", path: "", startSec: 0, missing: false, track: null });
        continue;
      }
      const rec = resolveQuickTrackFast(s.path, liveMusicRoots);
      if (rec) {
        out.push({
          slot: idx,
          label: s.label || sanitizeSingleLine(rec.title, 28),
          path: rec.fullPath,
          startSec: sanitizeQuickStartSec(s.startSec),
          missing: false,
          track: toPublicQuickTrack(rec),
        });
      } else {
        out.push({
          slot: idx,
          label: s.label || defaultQuickLabelFromPath(s.path),
          path: s.path,
          startSec: sanitizeQuickStartSec(s.startSec),
          missing: true,
          track: null,
        });
      }
    }
    return out;
  }

  function hydrateQuickTracks() {
    const liveMusicRoots = discoverPortableMusicRoots(settings.musicFolders);
    const slots = hydrateSlotList(quickTracksDb.slots, liveMusicRoots);
    const toastSlots = hydrateSlotList(quickTracksDb.toastSlots, liveMusicRoots);

    const favorites = quickTracksDb.favorites.map((fav) => {
      const rec = resolveQuickTrackFast(fav.path, liveMusicRoots);
      if (rec) {
        return {
          path: rec.fullPath,
          label: fav.label || sanitizeSingleLine(rec.title, 28),
          addedAt: fav.addedAt || 0,
          missing: false,
          track: toPublicQuickTrack(rec),
        };
      }
      return {
        path: fav.path,
        label: fav.label || defaultQuickLabelFromPath(fav.path),
        addedAt: fav.addedAt || 0,
        missing: true,
        track: null,
      };
    });

    flushMetaCacheSoon();
    return { slots, toastSlots, favorites };
  }

  function rebuildLibrary() {
    const seen = new Set();
    const list = [];
    const scanFolders = [];
    const seenScan = new Set();
    const home = os.homedir();
    const desktopNorm = path.resolve(path.join(home, "Desktop")).toLowerCase();
    const downloadsNorm = path.resolve(path.join(home, "Downloads")).toLowerCase();
    const addScanDir = (dir) => {
      if (!isExistingDir(dir)) return;
      const resDir = path.resolve(dir);
      const key = process.platform === "win32" ? resDir.toLowerCase() : resDir;
      if (!seenScan.has(key)) {
        seenScan.add(key);
        scanFolders.push(resDir);
      }
    };
    for (const folder of settings.musicFolders) {
      addScanDir(folder);
    }
    for (const musicRoot of discoverPortableMusicRoots(settings.musicFolders)) {
      addScanDir(musicRoot);
    }
    for (const folder of scanFolders) {
      try {
        const lower = folder.toLowerCase();
        const maxDepth = lower === desktopNorm || lower === downloadsNorm ? 1 : 4;
        scanFolderRecursive(folder, 0, maxDepth, seen, list, { deferMeta: true });
      } catch {
        // ignore invalid folder
      }
    }
    list.sort((a, b) => b.mtimeMs - a.mtimeMs);
    trackMap = new Map();
    trackByPath = new Map();
    trackByBasename = new Map();
    for (const item of list) {
      indexTrackInMemory(item);
    }
    trackList = list.map(({ fullPath, ...pub }) => pub);
    invalidateLibraryCache();
    flushMetaCacheSoon();
    registerOnlineCacheTracks();
    registerQuickTrackFiles();
    scheduleBackgroundMetaEnrich();
    return trackList;
  }

  async function scanFolderRecursiveAsync(folderPath, depth, maxDepth, seenPaths, collected) {
    if (depth > maxDepth || enrichStopped) return;
    let entries;
    try {
      entries = await fs.promises.readdir(folderPath, { withFileTypes: true });
    } catch {
      return;
    }
    const subDirs = [];
    for (const ent of entries) {
      if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
      const full = path.join(folderPath, ent.name);
      if (ent.isDirectory()) {
        subDirs.push(full);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!AUDIO_EXTS.has(ext)) continue;
        const norm = path.resolve(full).toLowerCase();
        if (seenPaths.has(norm)) continue;
        seenPaths.add(norm);
        collected.push(full);
      }
    }
    if (subDirs.length > 0 && depth < maxDepth && !enrichStopped) {
      await Promise.all(
        subDirs.map((sub) => scanFolderRecursiveAsync(sub, depth + 1, maxDepth, seenPaths, collected))
      );
    }
  }

  let initialLibraryPromise = null;

  async function rebuildLibraryAsync() {
    const seen = new Set();
    const filePaths = [];
    const scanFolders = [];
    const seenScan = new Set();
    const home = os.homedir();
    const desktopNorm = path.resolve(path.join(home, "Desktop")).toLowerCase();
    const downloadsNorm = path.resolve(path.join(home, "Downloads")).toLowerCase();
    const addScanDir = (dir) => {
      if (!isExistingDir(dir)) return;
      const resDir = path.resolve(dir);
      const key = process.platform === "win32" ? resDir.toLowerCase() : resDir;
      if (!seenScan.has(key)) {
        seenScan.add(key);
        scanFolders.push(resDir);
      }
    };
    for (const folder of settings.musicFolders) {
      addScanDir(folder);
    }
    for (const musicRoot of discoverPortableMusicRoots(settings.musicFolders)) {
      addScanDir(musicRoot);
    }
    await Promise.all(
      scanFolders.map((folder) => {
        const lower = folder.toLowerCase();
        const maxDepth = lower === desktopNorm || lower === downloadsNorm ? 1 : 4;
        return scanFolderRecursiveAsync(folder, 0, maxDepth, seen, filePaths);
      })
    );
    if (enrichStopped) return trackList;
    const list = [];
    const STAT_BATCH = 32;
    for (let i = 0; i < filePaths.length && !enrichStopped; i += STAT_BATCH) {
      const slice = filePaths.slice(i, i + STAT_BATCH);
      const results = await Promise.all(
        slice.map(async (full) => {
          try {
            const st = await fs.promises.stat(full);
            if (!st || !st.isFile()) return null;
            return buildTrackRecord(full, st, { deferMeta: true });
          } catch {
            return null;
          }
        })
      );
      for (const rec of results) {
        if (rec) list.push(rec);
      }
    }
    if (enrichStopped) return trackList;
    list.sort((a, b) => b.mtimeMs - a.mtimeMs);
    trackMap = new Map();
    trackByPath = new Map();
    trackByBasename = new Map();
    for (const item of list) {
      indexTrackInMemory(item);
    }
    trackList = list.map(({ fullPath, ...pub }) => pub);
    invalidateLibraryCache();
    flushMetaCacheSoon();
    registerOnlineCacheTracks();
    registerQuickTrackFiles();
    scheduleBackgroundMetaEnrich();
    return trackList;
  }

  async function ensureLibraryReady() {
    if (initialLibraryPromise) {
      await initialLibraryPromise;
    }
  }

  // Start async non-blocking library scan immediately so server.listen() & Electron window open in <20ms
  initialLibraryPromise = rebuildLibraryAsync()
    .catch(() => trackList)
    .finally(() => {
      initialLibraryPromise = null;
    });

  function getCachedOnlineTracks() {
    registerOnlineCacheTracks();
    return Object.values(onlineIndex)
      .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
      .map(({ filePath, ...pub }) => ({ ...pub, url: `/api/stream/${pub.id}` }));
  }

  let networkUrlsCache = { ts: 0, urls: [] };
  function getNetworkUrls(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && networkUrlsCache.urls.length > 0 && now - networkUrlsCache.ts < 15000) {
      return networkUrlsCache.urls;
    }
    const ifaces = os.networkInterfaces();
    const urls = [];
    for (const [name, addrs] of Object.entries(ifaces)) {
      if (!addrs) continue;
      if (/loopback|vethernet|wsl|bluetooth/i.test(name)) continue;
      for (const addr of addrs) {
        if (addr.family !== "IPv4" || addr.internal) continue;
        if (addr.address.startsWith("169.254.")) continue;
        const isTailscale = addr.address.startsWith("100.");
        urls.push({
          iface: name,
          ip: addr.address,
          url: `http://${addr.address}:${PORT}`,
          kind: isTailscale ? "tailscale" : "lan",
        });
      }
    }
    urls.sort((a, b) => (a.kind === "lan" ? -1 : 1) - (b.kind === "lan" ? -1 : 1));
    networkUrlsCache = { ts: now, urls };
    return urls;
  }

  function sendJson(res, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(body);
  }

  function readBodyBuffer(req, maxBytes = 120 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on("data", (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          reject(new Error("Payload too large"));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }

  function serveAudioStream(req, res, track) {
    let stat;
    try {
      stat = fs.statSync(track.fullPath);
    } catch {
      res.writeHead(404);
      res.end("File not found");
      return;
    }
    const fileSize = stat.size;
    const ext = path.extname(track.fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const range = req.headers.range;

    let stream;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) {
        res.writeHead(416, { "Content-Range": `bytes */${fileSize}` });
        res.end();
        return;
      }
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
      if (start >= fileSize || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${fileSize}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Content-Type": contentType,
        "Cache-Control": "no-cache",
      });
      stream = fs.createReadStream(track.fullPath, { start, end });
    } else {
      res.writeHead(200, {
        "Content-Length": fileSize,
        "Accept-Ranges": "bytes",
        "Content-Type": contentType,
        "Cache-Control": "no-cache",
      });
      stream = fs.createReadStream(track.fullPath);
    }

    const cleanup = () => {
      if (stream && !stream.destroyed) {
        try { stream.destroy(); } catch {}
      }
    };
    stream.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(err && err.code === "ENOENT" ? 404 : 500);
        res.end("Audio stream error");
      } else if (!res.writableEnded) {
        try { res.destroy(); } catch {}
      }
    });
    req.on("close", cleanup);
    res.on("close", cleanup);
    stream.pipe(res);
  }

  function serveStatic(req, res, urlPath) {
    let rel = urlPath === "/" ? "/index.html" : urlPath;
    rel = rel.split("?")[0];
    let safePath;
    try {
      safePath = path.normalize(decodeURIComponent(rel)).replace(/^(\.\.[/\\])+/, "");
    } catch {
      res.writeHead(400);
      res.end("Bad Request");
      return;
    }
    const fullPath = path.resolve(PUBLIC_DIR, "." + path.sep + safePath);
    if (!fullPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" || ext === ".js" || ext === ".css" ? "no-cache" : "public, max-age=3600",
    });
    const stream = fs.createReadStream(fullPath);
    const cleanup = () => {
      if (!stream.destroyed) {
        try { stream.destroy(); } catch {}
      }
    };
    stream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end("Static read error");
      } else if (!res.writableEnded) {
        try { res.destroy(); } catch {}
      }
    });
    req.on("close", cleanup);
    res.on("close", cleanup);
    stream.pipe(res);
  }

  // ==================== ONLINE (YOUTUBE / SOUNDCLOUD) ENGINE ====================
  function searchOnlineTracks(query, source = "youtube", limit = 12) {
    return new Promise((resolve, reject) => {
      const prefix = source === "soundcloud" ? `scsearch${limit}:` : `ytsearch${limit}:`;
      const isDirectUrl = /^https?:\/\//i.test(query.trim());
      const target = isDirectUrl ? query.trim() : `${prefix}${query.trim()}`;

      const args = [
        "--js-runtimes",
        "node",
        "--dump-json",
        "--flat-playlist",
        "--no-warnings",
        "--skip-download",
        "--encoding",
        "utf-8",
        target,
      ];

      const proc = spawn(YT_DLP_BIN, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        reject(new Error("온라인 검색 시간이 초과되었습니다."));
      }, 25000);

      proc.stdout.on("data", (d) => (stdout += d.toString("utf8")));
      proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));
      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(new Error(`yt-dlp 실행 실패: ${err.message}`));
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        const items = [];
        for (const line of stdout.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const j = JSON.parse(line);
            const url = j.webpage_url || j.url || (j.id && source !== "soundcloud" ? `https://www.youtube.com/watch?v=${j.id}` : "");
            if (!url) continue;
            const thumb =
              j.thumbnail ||
              (Array.isArray(j.thumbnails) && j.thumbnails.length > 0
                ? j.thumbnails[j.thumbnails.length - 1].url
                : j.id && /youtube|youtu\.be/i.test(url)
                  ? `https://i.ytimg.com/vi/${j.id}/hqdefault.jpg`
                  : "");
            const dur = Number(j.duration) || 0;
            items.push({
              id: `yt_${hashId(url)}`,
              videoId: j.id || "",
              title: j.title || "Untitled Online Track",
              artist: j.channel || j.uploader || (source === "soundcloud" ? "SoundCloud" : "YouTube"),
              duration: dur,
              durationText: dur > 0 ? formatDuration(dur) : "--:--",
              thumbnail: thumb,
              webpageUrl: url,
              source: /soundcloud/i.test(url) ? "soundcloud" : "youtube",
              cached: Boolean(onlineIndex[`yt_${hashId(url)}`]),
            });
          } catch {
            // ignore non-json lines
          }
        }
        if (items.length === 0 && code !== 0) {
          return reject(new Error(stderr.trim() || "검색 결과를 가져오지 못했습니다."));
        }
        resolve(items);
      });
    });
  }

  function fetchOnlinePlaylist(rawUrl) {
    const cleanUrl = String(rawUrl || "").trim();
    if (!isYoutubeUrl(cleanUrl)) {
      const err = new Error("올바른 유튜브 재생목록 링크가 아닙니다.");
      err.statusCode = 400;
      return Promise.reject(err);
    }
    return new Promise((resolve, reject) => {
      const args = [
        "--js-runtimes",
        "node",
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
        "--playlist-end",
        "40",
        "--encoding",
        "utf-8",
        cleanUrl,
      ];

      let proc;
      try {
        proc = spawn(YT_DLP_BIN, args, {
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (err) {
        return reject(new Error(`yt-dlp 실행 실패: ${err.message}`));
      }

      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        reject(new Error("유튜브 재생목록 불러오기 시간이 초과되었습니다."));
      }, 25000);

      proc.stdout.on("data", (d) => (stdout += d.toString("utf8")));
      proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));
      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(new Error(`yt-dlp 실행 실패: ${err.message}`));
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        const trimmed = stdout.trim();
        if (!trimmed) {
          return reject(new Error(stderr.trim().slice(0, 220) || "재생목록을 가져오지 못했습니다."));
        }
        let parsed = null;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          for (const line of trimmed.split(/\r?\n/).reverse()) {
            if (line.trim().startsWith("{")) {
              try {
                parsed = JSON.parse(line);
                break;
              } catch {
                // continue
              }
            }
          }
        }
        if (!parsed || typeof parsed !== "object") {
          return reject(new Error(stderr.trim().slice(0, 220) || "재생목록 응답을 해석하지 못했습니다."));
        }

        const rawEntries = Array.isArray(parsed.entries)
          ? parsed.entries
          : parsed.id
            ? [parsed]
            : [];
        const items = [];
        for (const e of rawEntries) {
          if (!e || typeof e !== "object") continue;
          if (e.title === "[Private video]" || e.title === "[Deleted video]") continue;
          const webpageUrl =
            (e.webpage_url && /^https?:\/\//i.test(e.webpage_url) ? e.webpage_url : "") ||
            (e.url && /^https?:\/\//i.test(e.url) ? e.url : "") ||
            (e.id ? `https://www.youtube.com/watch?v=${e.id}` : "");
          if (!webpageUrl) continue;
          const dur = Number(e.duration) || 0;
          const thumb =
            e.thumbnail ||
            (Array.isArray(e.thumbnails) && e.thumbnails.length > 0
              ? e.thumbnails[e.thumbnails.length - 1].url
              : e.id
                ? `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`
                : "");
          const id = `yt_${hashId(webpageUrl)}`;
          items.push({
            id,
            videoId: e.id || "",
            title: e.title || "Untitled Track",
            artist: e.channel || e.uploader || parsed.channel || parsed.uploader || "YouTube",
            duration: dur,
            durationText: dur > 0 ? formatDuration(dur) : "--:--",
            thumbnail: thumb,
            webpageUrl,
            source: "youtube",
            cached: Boolean(onlineIndex[id]),
          });
          if (items.length >= 40) break;
        }
        if (items.length === 0 && code !== 0) {
          return reject(new Error(stderr.trim().slice(0, 220) || "재생목록 트랙을 찾지 못했습니다."));
        }
        resolve({
          ok: true,
          title: parsed.title || "YouTube Playlist",
          count: items.length,
          items,
        });
      });
    });
  }

  // ==================== INSTANT LIVE YOUTUBE STREAM RESOLVER & RANGE PROXY ====================
  const liveStreamCache = new Map(); // cleanUrl -> { result, expiresAt }
  const liveProxyTokens = new Map(); // token -> { url, mime, expiresAt }

  function registerProxyToken(remoteUrl, fallbackMime = "video/mp4") {
    const now = Date.now();
    if (liveProxyTokens.size > 120) {
      for (const [k, v] of liveProxyTokens) {
        if (v.expiresAt < now) liveProxyTokens.delete(k);
      }
    }
    const token = crypto.randomBytes(10).toString("hex");
    liveProxyTokens.set(token, { url: remoteUrl, mime: fallbackMime, expiresAt: now + 45 * 60 * 1000 });
    return `/api/online/proxy/${token}`;
  }

  function resolveOnlineLiveStream({ url, title, artist, thumbnail }) {
    const cleanUrl = String(url || "").trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      return Promise.reject(new Error("올바른 http(s) 링크가 아닙니다."));
    }
    const cached = liveStreamCache.get(cleanUrl);
    if (cached && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.result);
    }
    return new Promise((resolve, reject) => {
      const args = [
        "--js-runtimes",
        "node",
        "--no-playlist",
        "--no-warnings",
        "--encoding",
        "utf-8",
        "-f",
        "bestvideo[height<=480][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[height<=480][ext=mp4]+bestaudio/best[height<=480]/bestaudio",
        "--print",
        "META::%(title)s\t%(channel)s\t%(duration)s\t%(id)s",
        "-g",
        cleanUrl,
      ];
      const proc = spawn(YT_DLP_BIN, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        try { proc.kill(); } catch {}
        reject(new Error("유튜브 스트림 연결 시간이 초과되었습니다."));
      }, 25000);
      proc.stdout.on("data", (d) => (stdout += d.toString("utf8")));
      proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));
      proc.on("error", (err) => { clearTimeout(timer); reject(new Error(`yt-dlp 실행 실패: ${err.message}`)); });
      proc.on("close", (code) => {
        clearTimeout(timer);
        const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        let metaTitle = title || "";
        let metaArtist = artist || "";
        let metaDur = 0;
        let metaId = "";
        const urls = [];
        for (const l of lines) {
          if (l.startsWith("META::")) {
            const parts = l.slice(6).split("\t");
            if (!metaTitle && parts[0] && parts[0] !== "NA") metaTitle = parts[0];
            if (!metaArtist && parts[1] && parts[1] !== "NA") metaArtist = parts[1];
            if (parts[2] && Number.isFinite(Number(parts[2]))) metaDur = Number(parts[2]);
            if (parts[3] && parts[3] !== "NA") metaId = parts[3];
          } else if (/^https?:\/\//i.test(l)) {
            urls.push(l);
          }
        }
        if (urls.length === 0) {
          return reject(new Error(stderr.trim().slice(0, 220) || "유튜브 실시간 스트림을 가져오지 못했습니다."));
        }
        let videoProxyUrl = "";
        let audioProxyUrl = "";
        if (urls.length >= 2) {
          videoProxyUrl = registerProxyToken(urls[0], "video/mp4");
          audioProxyUrl = registerProxyToken(urls[1], "audio/mp4");
        } else {
          const single = urls[0];
          const isAudioOnly = /mime=audio/i.test(single);
          const prox = registerProxyToken(single, isAudioOnly ? "audio/webm" : "video/mp4");
          audioProxyUrl = prox;
          videoProxyUrl = isAudioOnly ? "" : prox;
        }
        const finalThumb = thumbnail || (metaId ? `https://i.ytimg.com/vi/${metaId}/hqdefault.jpg` : "");
        const result = {
          id: `yt_${hashId(cleanUrl)}`,
          webpageUrl: cleanUrl,
          title: metaTitle || "YouTube Live Stream",
          artist: metaArtist || "YouTube",
          duration: metaDur,
          durationText: metaDur > 0 ? formatDuration(metaDur) : "--:--",
          thumbnail: finalThumb,
          videoUrl: videoProxyUrl,
          audioUrl: audioProxyUrl,
          muxed: videoProxyUrl === audioProxyUrl && Boolean(videoProxyUrl),
        };
        liveStreamCache.set(cleanUrl, { result, expiresAt: Date.now() + 30 * 60 * 1000 });
        resolve(result);
      });
    });
  }

  function proxyLiveStream(req, res, token) {
    const entry = liveProxyTokens.get(token);
    if (!entry || entry.expiresAt < Date.now()) {
      res.writeHead(404);
      res.end("Stream expired");
      return;
    }
    const headers = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
    };
    if (req.headers.range) headers.Range = req.headers.range;

    let activeUpReq = null;
    let activeUpRes = null;
    let clientClosed = false;

    const abortUpstream = () => {
      clientClosed = true;
      if (activeUpReq) {
        try { activeUpReq.destroy(); } catch {}
        activeUpReq = null;
      }
      if (activeUpRes) {
        try { activeUpRes.destroy(); } catch {}
        activeUpRes = null;
      }
    };
    req.on("close", abortUpstream);
    res.on("close", abortUpstream);

    function requestHop(urlStr, hopsLeft) {
      if (clientClosed) return;
      let targetUrl;
      try {
        targetUrl = new URL(urlStr);
      } catch {
        if (!res.headersSent) res.writeHead(502);
        res.end();
        return;
      }
      if (targetUrl.protocol !== "https:" && targetUrl.protocol !== "http:") {
        if (!res.headersSent) res.writeHead(502);
        res.end();
        return;
      }
      const client = targetUrl.protocol === "https:" ? https : http;
      const upReq = client.request(targetUrl, { method: "GET", headers }, (upRes) => {
        if (clientClosed) {
          upRes.resume();
          return;
        }
        const status = upRes.statusCode || 200;
        const loc = upRes.headers.location;
        if ((status === 301 || status === 302 || status === 303 || status === 307 || status === 308) && loc && hopsLeft > 0) {
          upRes.resume();
          let nextUrl;
          try {
            nextUrl = new URL(loc, targetUrl).toString();
          } catch {
            if (!res.headersSent) res.writeHead(502);
            res.end();
            return;
          }
          requestHop(nextUrl, hopsLeft - 1);
          return;
        }
        activeUpRes = upRes;
        const outHeaders = {
          "Content-Type": upRes.headers["content-type"] || entry.mime,
          "Accept-Ranges": upRes.headers["accept-ranges"] || "bytes",
          "Cache-Control": "no-store",
        };
        if (upRes.headers["content-length"]) outHeaders["Content-Length"] = upRes.headers["content-length"];
        if (upRes.headers["content-range"]) outHeaders["Content-Range"] = upRes.headers["content-range"];
        res.writeHead(status, outHeaders);
        upRes.on("error", () => {
          if (!res.writableEnded) {
            try { res.destroy(); } catch {}
          }
        });
        upRes.pipe(res);
      });
      activeUpReq = upReq;
      upReq.on("error", () => {
        if (clientClosed) return;
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      upReq.end();
    }

    requestHop(entry.url, 3);
  }

  function downloadOnlineTrack({ url, title, artist, thumbnail, source, deck, withVideo = true }) {
    const cleanUrl = String(url || "").trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      return Promise.reject(new Error("올바른 http(s) 링크가 아닙니다."));
    }
    const isSoundCloud = source === "soundcloud" || /soundcloud\.com/i.test(cleanUrl);
    const wantVideo = Boolean(withVideo) && !isSoundCloud;
    const id = `yt_${hashId(cleanUrl)}`;

    // Instant cache hit (only if video requirement is satisfied!)
    if (
      onlineIndex[id] &&
      onlineIndex[id].filePath &&
      fs.existsSync(onlineIndex[id].filePath) &&
      (!wantVideo || onlineIndex[id].hasVideo)
    ) {
      registerOnlineCacheTracks();
      const { filePath, ...pub } = onlineIndex[id];
      return Promise.resolve({ cached: true, track: { ...pub, url: `/api/stream/${id}` } });
    }

    const dlKey = `${id}_${wantVideo ? "v" : "a"}`;
    if (activeDownloads.has(dlKey)) {
      return activeDownloads.get(dlKey);
    }

    const promise = new Promise((resolve, reject) => {
      const filePrefix = wantVideo ? `${id}_vid` : id;
      try {
        for (const f of fs.readdirSync(ONLINE_CACHE_DIR)) {
          if (f.startsWith(`${filePrefix}.`)) fs.unlinkSync(path.join(ONLINE_CACHE_DIR, f));
        }
      } catch {
        // ignore
      }
      const outTemplate = path.join(ONLINE_CACHE_DIR, `${filePrefix}.%(ext)s`);
      const formatSpec = wantVideo
        ? "bestvideo[height<=480][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[height<=480][ext=mp4]+bestaudio[ext=m4a]/best[height<=480][ext=mp4]/bestaudio[ext=m4a]/bestaudio"
        : "bestaudio[ext=m4a][abr<=160]/bestaudio[ext=m4a]/bestaudio[ext=webm][abr<=160]/bestaudio[ext=webm]/bestaudio";

      const args = [
        "--js-runtimes",
        "node",
        "-f",
        formatSpec,
        "--no-playlist",
        "--no-warnings",
        "--newline",
        "--print-json",
        "--no-simulate",
        "-o",
        outTemplate,
        cleanUrl,
      ];
      if (wantVideo) {
        args.splice(4, 0, "--merge-output-format", "mp4");
      }
      if (FFMPEG_BIN && fs.existsSync(FFMPEG_BIN)) {
        args.unshift(path.dirname(FFMPEG_BIN));
        args.unshift("--ffmpeg-location");
      }

      broadcastJson({
        type: "online_progress",
        id,
        deck,
        percent: 5,
        status: wantVideo ? "유튜브 영상+음원 스트림 확인 중..." : "오디오 스트림 정보 확인 중...",
      });

      const proc = spawn(YT_DLP_BIN, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";

      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        reject(new Error("온라인 트랙 다운로드 시간이 초과되었습니다."));
      }, 120000);

      proc.stdout.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        stdout += text;
        const m = text.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
        if (m) {
          const pct = Math.min(94, Math.round(parseFloat(m[1])));
          broadcastJson({
            type: "online_progress",
            id,
            deck,
            percent: pct,
            status: wantVideo ? `유튜브 영상+음원 수신 중 (${pct}%)...` : `오디오 수신 중 (${pct}%)...`,
          });
        } else if (text.includes("[Merger]")) {
          broadcastJson({ type: "online_progress", id, deck, percent: 96, status: "영상·오디오 병합 중..." });
        }
      });

      proc.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });

      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(new Error(`yt-dlp 실행 실패: ${err.message}`));
      });

      proc.on("close", (code) => {
        clearTimeout(timer);
        const candidates = fs
          .readdirSync(ONLINE_CACHE_DIR)
          .filter((f) => f.startsWith(`${filePrefix}.`) && !f.endsWith(".part") && !f.endsWith(".ytdl"));

        if (code !== 0 || candidates.length === 0) {
          return reject(new Error(stderr.trim().slice(0, 260) || "스트림 다운로드에 실패했습니다."));
        }

        const fileName = candidates.find((f) => f.toLowerCase().endsWith(".mp4")) || candidates[0];
        const filePath = path.join(ONLINE_CACHE_DIR, fileName);
        const ext = path.extname(fileName).slice(1).toUpperCase();
        const actualHasVideo = wantVideo && (ext === "MP4" || ext === "WEBM" || ext === "MKV" || ext === "MOV");

        let infoJson = null;
        for (const line of stdout.split(/\r?\n/).reverse()) {
          if (line.trim().startsWith("{")) {
            try {
              infoJson = JSON.parse(line);
              break;
            } catch {
              // continue
            }
          }
        }

        const finalTitle = title || infoJson?.title || "Online Track";
        const finalArtist = artist || infoJson?.channel || infoJson?.uploader || "YouTube";
        const finalThumb =
          thumbnail ||
          infoJson?.thumbnail ||
          (infoJson?.id && /youtube|youtu\.be/i.test(cleanUrl)
            ? `https://i.ytimg.com/vi/${infoJson.id}/hqdefault.jpg`
            : "");

        if (onlineIndex[id] && onlineIndex[id].filePath && onlineIndex[id].filePath !== filePath) {
          try {
            if (fs.existsSync(onlineIndex[id].filePath)) fs.unlinkSync(onlineIndex[id].filePath);
          } catch {
            // ignore
          }
        }

        const meta = {
          id,
          name: fileName,
          title: finalTitle,
          artist: finalArtist,
          ext,
          hasVideo: actualHasVideo,
          folder: isSoundCloud ? "SoundCloud" : actualHasVideo ? "YouTube MV" : "YouTube",
          source: isSoundCloud ? "soundcloud" : "youtube",
          webpageUrl: cleanUrl,
          thumbnail: finalThumb,
          duration: Number(infoJson?.duration) || 0,
          durationText: Number(infoJson?.duration) > 0 ? formatDuration(Number(infoJson.duration)) : "--:--",
          filePath,
          addedAt: Date.now(),
        };

        onlineIndex[id] = meta;
        registerOnlineCacheTracks();
        broadcastJson({ type: "online_progress", id, deck, percent: 100, status: "디코딩 준비 완료" });
        broadcastJson({ type: "online_cache_updated", count: Object.keys(onlineIndex).length });

        const { filePath: _fp, ...pub } = meta;
        resolve({ cached: false, track: { ...pub, url: `/api/stream/${id}` } });
      });
    }).finally(() => {
      activeDownloads.delete(dlKey);
    });

    activeDownloads.set(dlKey, promise);
    return promise;
  }

  // ==================== NATIVE WINDOWS WINMM MIDI BRIDGE (AUTO HOT-PLUG RESPAWN) ====================
  let midiBridgeProc = null;
  let midiBridgeRespawnTimer = null;
  let midiBridgeStopped = false;
  let midiBridgeStatus = {
    connected: false,
    deviceName: "",
    hasOutput: false,
    reason: "checking",
    transport: "WinMM",
  };
  let midiStdoutBuf = "";

  function scheduleMidiBridgeRespawn(delayMs = 2500) {
    if (midiBridgeStopped || process.platform !== "win32" || options.enableMidiBridge === false) return;
    clearTimeout(midiBridgeRespawnTimer);
    midiBridgeRespawnTimer = setTimeout(() => {
      if (!midiBridgeStopped && !midiBridgeProc) startMidiBridge();
    }, delayMs);
  }

  function startMidiBridge() {
    if (midiBridgeStopped || process.platform !== "win32" || options.enableMidiBridge === false) return;
    if (!fs.existsSync(MIDI_BRIDGE_SCRIPT)) return;
    if (midiBridgeProc) return;
    clearTimeout(midiBridgeRespawnTimer);
    midiStdoutBuf = "";
    try {
      const proc = spawn(PYTHON_BIN, ["-u", MIDI_BRIDGE_SCRIPT], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
      midiBridgeProc = proc;
      proc.stdout.on("data", (chunk) => {
        midiStdoutBuf += chunk.toString("utf8");
        let nl;
        while ((nl = midiStdoutBuf.indexOf("\n")) >= 0) {
          const line = midiStdoutBuf.slice(0, nl).trim();
          midiStdoutBuf = midiStdoutBuf.slice(nl + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.type === "status") {
              const { type: _ignoredType, ...rest } = msg;
              midiBridgeStatus = rest;
              broadcastJson({ ...midiBridgeStatus, type: "midi_status" }, (c) => c.role === "host");
            } else if (msg.type === "midi_in") {
              broadcastJson(msg, (c) => c.role === "host");
            }
          } catch {
            // ignore partial line
          }
        }
      });
      proc.on("exit", () => {
        if (midiBridgeProc === proc) {
          midiBridgeProc = null;
          if (!midiBridgeStopped) {
            if (midiBridgeStatus.connected) {
              midiBridgeStatus = {
                connected: false,
                deviceName: "",
                hasOutput: false,
                reason: "unplugged",
                transport: "WinMM",
              };
              broadcastJson({ ...midiBridgeStatus, type: "midi_status" }, (c) => c.role === "host");
            }
            // Spawn a fresh process after 2.5s so Windows WinMM NEVER caches stale disconnected USB lists!
            scheduleMidiBridgeRespawn(2500);
          }
        }
      });
    } catch {
      midiBridgeProc = null;
      scheduleMidiBridgeRespawn(3500);
    }
  }

  let midiReconnectToken = 0;

  function forceReconnectMidiBridge() {
    if (midiBridgeStopped) return;
    clearTimeout(midiBridgeRespawnTimer);
    const token = ++midiReconnectToken;
    const old = midiBridgeProc;
    if (!old) {
      startMidiBridge();
      return;
    }
    midiBridgeProc = null;
    let launched = false;
    let killTimer = null;
    let failsafeTimer = null;

    const launchNext = () => {
      if (launched) return;
      launched = true;
      clearTimeout(killTimer);
      clearTimeout(failsafeTimer);
      if (midiBridgeStopped || token !== midiReconnectToken) return;
      midiBridgeRespawnTimer = setTimeout(() => {
        if (!midiBridgeStopped && token === midiReconnectToken && !midiBridgeProc) {
          startMidiBridge();
        }
      }, 60);
    };

    if (old.exitCode !== null || old.signalCode !== null) {
      launchNext();
      return;
    }
    old.once("exit", launchNext);
    try {
      if (old.stdin && !old.stdin.destroyed) {
        old.stdin.write(JSON.stringify({ type: "quit" }) + "\n");
      }
    } catch {
      // ignore
    }
    killTimer = setTimeout(() => {
      try {
        if (old.exitCode === null && !old.killed) old.kill();
      } catch {
        // ignore
      }
    }, 220);
    failsafeTimer = setTimeout(() => {
      try {
        if (old.exitCode === null && !old.killed) old.kill("SIGKILL");
      } catch {
        // ignore
      }
      launchNext();
    }, 450);
  }

  function sendToMidiBridge(obj) {
    if (!midiBridgeProc || !midiBridgeProc.stdin || midiBridgeProc.killed) return;
    try {
      midiBridgeProc.stdin.write(JSON.stringify(obj) + "\n");
    } catch {
      // ignore closed stdin
    }
  }

  function stopMidiBridge() {
    midiBridgeStopped = true;
    clearTimeout(midiBridgeRespawnTimer);
    if (!midiBridgeProc) return;
    try {
      sendToMidiBridge({ type: "quit" });
      const p = midiBridgeProc;
      setTimeout(() => {
        try { p.kill(); } catch {}
      }, 220);
    } catch {
      // ignore
    }
    midiBridgeProc = null;
  }

  // ==================== WEBSOCKET HUB & GUEST REQUEST BOARD ====================
  const ALLOWED_WS_ROLES = new Set(["host", "remote", "hud", "guest"]);
  const GUEST_REQUEST_MAX = 50;
  const GUEST_RATE_LIMIT_MS = 4000;
  let lastHostState = null;
  let lastHudState = null;
  let lastVjState = null;
  let lastPartyState = null;
  let guestRequests = [];
  const guestRateLimit = new Map(); // ip -> lastSubmitTs
  const clients = new Set();

  function countClientsByRole() {
    let hosts = 0;
    let remotes = 0;
    let huds = 0;
    let guests = 0;
    for (const c of clients) {
      if (c.readyState !== 1) continue;
      if (c.role === "host") hosts += 1;
      else if (c.role === "remote") remotes += 1;
      else if (c.role === "hud") huds += 1;
      else if (c.role === "guest") guests += 1;
    }
    return { hosts, remotes, huds, guests };
  }

  function broadcastJson(obj, filterFn) {
    const payload = JSON.stringify(obj);
    for (const ws of clients) {
      if (ws.readyState !== 1) continue;
      if (filterFn && !filterFn(ws)) continue;
      ws.send(payload);
    }
  }

  function broadcastClientCounts() {
    broadcastJson({ type: "clients", ...countClientsByRole() });
  }

  function broadcastGuestRequests() {
    broadcastJson(
      { type: "guest_requests", items: guestRequests },
      (c) => c.role === "host" || c.role === "remote"
    );
  }

  // ==================== HTTP ROUTER ====================
  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = parsedUrl.pathname;

    try {
      if (req.method === "GET" && pathname === "/api/info") {
        const urls = getNetworkUrls();
        const primaryUrl = urls[0] ? urls[0].url : `http://localhost:${PORT}`;
        const remoteUrl = primaryUrl + "/?mode=remote";
        const hudUrl = primaryUrl + "/?mode=hud";
        const guestUrl = primaryUrl + "/?mode=guest";
        const getQrSvgCached = async (targetUrl) => {
          if (qrSvgCache.has(targetUrl)) return qrSvgCache.get(targetUrl);
          try {
            const svg = await QRCode.toString(targetUrl, {
              type: "svg",
              margin: 1,
              color: { dark: "#090b10", light: "#ffffff" },
            });
            if (qrSvgCache.size >= 16) qrSvgCache.clear();
            qrSvgCache.set(targetUrl, svg);
            return svg;
          } catch {
            return "";
          }
        };
        const qrSvg = await getQrSvgCached(remoteUrl);
        const guestQrSvg = await getQrSvgCached(guestUrl);
        return sendJson(res, 200, {
          port: PORT,
          primaryUrl,
          remoteUrl,
          hudUrl,
          guestUrl,
          urls,
          qrSvg,
          guestQrSvg,
          tracksDir: TRACKS_DIR,
          onlineCacheDir: ONLINE_CACHE_DIR,
          musicFolders: settings.musicFolders,
          clients: countClientsByRole(),
          ytDlpAvailable: Boolean(YT_DLP_BIN),
          ffmpegAvailable: ffmpegAvailableCached,
          isDesktopApp: Boolean(options.isDesktopApp),
        });
      }

      if (req.method === "GET" && pathname === "/api/library") {
        const rescan = parsedUrl.searchParams.get("rescan") === "1";
        if (rescan) {
          invalidateFolderRootsCache();
          await rebuildLibraryAsync();
        } else {
          await ensureLibraryReady();
        }
        const q = (parsedUrl.searchParams.get("q") || "").trim().toLowerCase();
        const tag = sanitizeSingleLine(String(parsedUrl.searchParams.get("tag") || "").replace(/^#+/, ""), 24).toLowerCase();
        if (!q && !tag) {
          if (!cachedLibraryBuf) {
            cachedLibraryBuf = Buffer.from(
              JSON.stringify({ count: trackList.length, tracks: trackList, folders: settings.musicFolders }),
              "utf8"
            );
          }
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": cachedLibraryBuf.length,
            "Cache-Control": "no-store",
          });
          res.end(cachedLibraryBuf);
          return;
        }
        let items = trackList;
        if (tag) {
          items = items.filter(
            (t) => Array.isArray(t.tags) && t.tags.some((tg) => String(tg).toLowerCase() === tag)
          );
        }
        if (q) {
          items = items.filter(
            (t) =>
              t.title.toLowerCase().includes(q) ||
              t.artist.toLowerCase().includes(q) ||
              (t.album || "").toLowerCase().includes(q) ||
              (t.genre || "").toLowerCase().includes(q) ||
              (t.note || "").toLowerCase().includes(q) ||
              (Array.isArray(t.tags) && t.tags.some((tg) => String(tg).toLowerCase().includes(q))) ||
              t.name.toLowerCase().includes(q) ||
              t.folder.toLowerCase().includes(q)
          );
        }
        return sendJson(res, 200, { count: items.length, tracks: items, folders: settings.musicFolders });
      }

      if (req.method === "GET" && pathname === "/api/fs/roots") {
        const refresh = parsedUrl.searchParams.get("refresh") === "1";
        return sendJson(res, 200, getFolderRoots(refresh));
      }

      if (req.method === "GET" && pathname === "/api/fs/browse") {
        const dir = parsedUrl.searchParams.get("dir");
        if (!dir) {
          const roots = getFolderRoots();
          const first = roots.pinned[0]?.path || roots.drives[0]?.path || os.homedir();
          return sendJson(res, 200, await browseDirectory(first));
        }
        return sendJson(res, 200, await browseDirectory(dir));
      }

      if (req.method === "GET" && pathname.startsWith("/api/cover/")) {
        await ensureLibraryReady();
        const id = pathname.slice("/api/cover/".length);
        const track = trackMap.get(id);
        if (!track || !track.fullPath) {
          res.writeHead(404);
          res.end();
          return;
        }
        const sig = `${track.size || 0}_${track.mtimeMs || 0}`;
        // Fast-path <0.1ms 404 when metadata already confirmed this track has no embedded cover
        const metaSig = `v2_${track.size || 0}_${track.mtimeMs || 0}`;
        if (track.hasCover === false && trackMetaCache[id]?.sig === metaSig) {
          res.writeHead(404, { "Cache-Control": "public, max-age=300" });
          res.end();
          return;
        }
        const etag = `"cover-${id}-${sig}"`;
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, { ETag: etag, "Cache-Control": "public, max-age=86400" });
          res.end();
          return;
        }
        let cached = getCachedCover(id, sig);
        if (!cached) {
          try {
            await fs.promises.access(track.fullPath, fs.constants.R_OK);
          } catch {
            res.writeHead(404);
            res.end();
            return;
          }
          if (req.destroyed || res.destroyed) return;
          cached = await loadCoverAsync(id, track.fullPath, sig);
        }
        if (req.destroyed || res.destroyed) return;
        if (!cached || !cached.found || !cached.data) {
          res.writeHead(404, { "Cache-Control": "public, max-age=300" });
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": cached.mime || "image/jpeg",
          "Content-Length": cached.data.length,
          "Cache-Control": "public, max-age=86400",
          ETag: etag,
        });
        res.end(cached.data);
        return;
      }

      if (req.method === "POST" && pathname === "/api/track-meta") {
        await ensureLibraryReady();
        const raw = (await readBodyBuffer(req, 256 * 1024)).toString("utf8");
        const body = JSON.parse(raw || "{}");
        if (body.id) {
          const prev = trackMetaCache[body.id] || {};
          const parsedTags = sanitizeTags(body.tags);
          const nextMeta = {
            ...prev,
            bpm: body.bpm ? Math.round(Number(body.bpm) * 10) / 10 : prev.bpm || 0,
            key: typeof body.key === "string" && body.key ? body.key : prev.key || "",
            duration: body.duration ? Math.round(Number(body.duration)) : prev.duration || 0,
            note: typeof body.note === "string" ? sanitizeSingleLine(body.note, 140) : prev.note || "",
            playedCount:
              body.playedCount !== undefined && Number.isFinite(Number(body.playedCount))
                ? Math.max(0, Math.floor(Number(body.playedCount)))
                : body.incrementPlayed
                  ? (Number(prev.playedCount) || 0) + 1
                  : Number(prev.playedCount) || 0,
            autoCue1: typeof body.autoCue1 === "boolean" ? body.autoCue1 : Boolean(prev.autoCue1),
            tags: parsedTags !== null ? parsedTags : Array.isArray(prev.tags) ? prev.tags : [],
          };
          trackMetaCache[body.id] = nextMeta;
          const tr = trackMap.get(body.id);
          if (tr && tr.fullPath) {
            const pKey = getPortableMetaKey(tr.fullPath, tr.size);
            if (pKey) trackMetaCache[pKey] = { ...nextMeta, size: tr.size };
          }
          metaDirty = true;
          flushMetaCacheSoon();
          if (tr) {
            tr.bpm = nextMeta.bpm;
            tr.key = nextMeta.key;
            tr.duration = nextMeta.duration;
            tr.durationText = tr.duration > 0 ? formatDuration(tr.duration) : "--:--";
            tr.note = nextMeta.note;
            tr.playedCount = nextMeta.playedCount;
            tr.autoCue1 = nextMeta.autoCue1;
            tr.tags = nextMeta.tags;
          }
          const pubItem = trackList.find((x) => x.id === body.id);
          if (pubItem) {
            pubItem.bpm = nextMeta.bpm;
            pubItem.key = nextMeta.key;
            pubItem.duration = nextMeta.duration;
            pubItem.durationText = pubItem.duration > 0 ? formatDuration(pubItem.duration) : "--:--";
            pubItem.note = nextMeta.note;
            pubItem.playedCount = nextMeta.playedCount;
            pubItem.autoCue1 = nextMeta.autoCue1;
            pubItem.tags = nextMeta.tags;
          }
          invalidateLibraryCache();
        }
        return sendJson(res, 200, { ok: true, meta: body.id ? trackMetaCache[body.id] : null });
      }

      if (req.method === "GET" && pathname === "/api/quick-tracks") {
        await ensureLibraryReady();
        const hydrated = hydrateQuickTracks();
        return sendJson(res, 200, { ok: true, ...hydrated });
      }

      if (req.method === "POST" && pathname === "/api/quick-tracks") {
        await ensureLibraryReady();
        const raw = (await readBodyBuffer(req, 512 * 1024)).toString("utf8");
        let body;
        try {
          body = JSON.parse(raw || "{}");
        } catch {
          return sendJson(res, 400, { ok: false, error: "올바른 요청 형식이 아닙니다." });
        }

        let extra = {};
        if (body.action === "setSlot" || body.action === "setToastSlot") {
          const slotIdx = Number(body.slot);
          if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= QUICK_SLOT_COUNT) {
            return sendJson(res, 400, { ok: false, error: "슬롯 번호는 0~7 사이여야 합니다." });
          }
          if (!Array.isArray(quickTracksDb.toastSlots)) {
            quickTracksDb.toastSlots = normalizeQuickSlotsArray([]);
          }
          const targetArr = body.action === "setToastSlot" ? quickTracksDb.toastSlots : quickTracksDb.slots;
          const prev = targetArr[slotIdx] || { slot: slotIdx, label: "", path: "", startSec: 0 };
          const hasExplicitPath = body.path !== undefined || body.trackId !== undefined;
          const nextPath = hasExplicitPath ? resolveQuickTrackPath(body.path, body.trackId) : prev.path;
          if (!nextPath) {
            targetArr[slotIdx] = { slot: slotIdx, label: "", path: "", startSec: 0 };
          } else {
            const pathChanged = !prev.path || normQuickPathKey(prev.path) !== normQuickPathKey(nextPath);
            const nextLabel =
              typeof body.label === "string"
                ? sanitizeSingleLine(body.label, 28) || defaultQuickLabelFromPath(nextPath)
                : pathChanged
                  ? defaultQuickLabelFromPath(nextPath)
                  : prev.label || defaultQuickLabelFromPath(nextPath);
            const nextStartSec =
              body.startSec !== undefined
                ? sanitizeQuickStartSec(body.startSec)
                : pathChanged
                  ? 0
                  : sanitizeQuickStartSec(prev.startSec);
            targetArr[slotIdx] = {
              slot: slotIdx,
              label: nextLabel,
              path: nextPath,
              startSec: nextStartSec,
            };
          }
        } else if (body.action === "clearSlot" || body.action === "clearToastSlot") {
          const slotIdx = Number(body.slot);
          if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= QUICK_SLOT_COUNT) {
            return sendJson(res, 400, { ok: false, error: "슬롯 번호는 0~7 사이여야 합니다." });
          }
          if (!Array.isArray(quickTracksDb.toastSlots)) {
            quickTracksDb.toastSlots = normalizeQuickSlotsArray([]);
          }
          const targetArr = body.action === "clearToastSlot" ? quickTracksDb.toastSlots : quickTracksDb.slots;
          targetArr[slotIdx] = { slot: slotIdx, label: "", path: "", startSec: 0 };
        } else if (body.action === "toggleFavorite") {
          const targetPath = resolveQuickTrackPath(body.path, body.trackId);
          if (!targetPath) {
            return sendJson(res, 400, { ok: false, error: "유효한 트랙 경로 또는 ID가 필요합니다." });
          }
          const key = normQuickPathKey(targetPath);
          const idx = quickTracksDb.favorites.findIndex((f) => f && f.path && normQuickPathKey(f.path) === key);
          if (idx >= 0) {
            quickTracksDb.favorites.splice(idx, 1);
            extra = { favorited: false };
          } else {
            quickTracksDb.favorites.unshift({
              path: targetPath,
              label: sanitizeSingleLine(body.label, 28) || defaultQuickLabelFromPath(targetPath),
              addedAt: Date.now(),
            });
            if (quickTracksDb.favorites.length > QUICK_FAVORITES_MAX) {
              quickTracksDb.favorites.length = QUICK_FAVORITES_MAX;
            }
            extra = { favorited: true };
          }
        } else {
          if (Array.isArray(body.slots)) {
            quickTracksDb.slots = normalizeQuickSlotsArray(body.slots);
          }
          if (Array.isArray(body.toastSlots)) {
            quickTracksDb.toastSlots = normalizeQuickSlotsArray(body.toastSlots);
          }
          if (Array.isArray(body.favorites)) {
            quickTracksDb.favorites = normalizeQuickFavoritesArray(body.favorites);
          }
        }

        writeJsonSafe(QUICK_TRACKS_FILE, quickTracksDb);
        const hydrated = hydrateQuickTracks();
        broadcastJson({ type: "quick_tracks_updated" });
        return sendJson(res, 200, { ok: true, ...extra, ...hydrated });
      }

      if (req.method === "GET" && pathname === "/api/setlist") {
        return sendJson(res, 200, { sessions: setlistSessions });
      }

      if (req.method === "POST" && pathname === "/api/setlist/log") {
        const raw = (await readBodyBuffer(req, 64 * 1024)).toString("utf8");
        let body;
        try {
          body = JSON.parse(raw || "{}");
        } catch {
          return sendJson(res, 400, { ok: false, error: "올바른 요청 형식이 아닙니다." });
        }
        const result = logSetlistEntry(body);
        if (result.error) {
          return sendJson(res, 400, { ok: false, error: result.error });
        }
        return sendJson(res, 200, result);
      }

      if (req.method === "GET" && pathname === "/api/setlist/export") {
        const reqDate = sanitizeSingleLine(parsedUrl.searchParams.get("date") || "", 16);
        let session = null;
        if (reqDate) {
          session = setlistSessions.find((s) => s && s.date === reqDate) || null;
          if (!session) {
            return sendJson(res, 404, { ok: false, error: "해당 날짜의 셋리스트 기록이 없습니다." });
          }
        } else {
          const today = formatLocalDate(Date.now());
          session = setlistSessions.find((s) => s && s.date === today) || setlistSessions[0] || { date: today, items: [] };
        }
        const safeDate = String(session.date || formatLocalDate(Date.now())).replace(/[^0-9-]/g, "") || "setlist";
        const bodyText = formatSetlistExportText(session);
        res.writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": `attachment; filename="setlist-${safeDate}.txt"`,
          "Cache-Control": "no-store",
        });
        res.end(bodyText);
        return;
      }

      if (req.method === "DELETE" && (pathname === "/api/setlist" || pathname === "/api/setlist/")) {
        const today = formatLocalDate(Date.now());
        const todayIdx = setlistSessions.findIndex((s) => s && s.date === today);
        if (todayIdx >= 0) {
          setlistSessions.splice(todayIdx, 1);
        } else if (setlistSessions.length > 0) {
          setlistSessions.shift();
        }
        setlistDirty = true;
        flushSetlistSoon();
        return sendJson(res, 200, { ok: true, sessions: setlistSessions });
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/setlist/")) {
        let targetDate;
        try {
          targetDate = decodeURIComponent(pathname.slice("/api/setlist/".length)).trim();
        } catch {
          return sendJson(res, 400, { ok: false, error: "잘못된 날짜 형식입니다." });
        }
        setlistSessions = setlistSessions.filter((s) => s && s.date !== targetDate);
        setlistDirty = true;
        flushSetlistSoon();
        return sendJson(res, 200, { ok: true, sessions: setlistSessions });
      }

      if (req.method === "GET" && pathname === "/api/guest/requests") {
        return sendJson(res, 200, { items: guestRequests });
      }

      if (req.method === "POST" && pathname === "/api/guest/requests") {
        const clientIp = normalizeClientIp(req);
        const now = Date.now();
        const prevTs = guestRateLimit.get(clientIp) || 0;
        if (now - prevTs < GUEST_RATE_LIMIT_MS) {
          const retryAfterMs = GUEST_RATE_LIMIT_MS - (now - prevTs);
          return sendJson(res, 429, {
            error: "잠시 후 다시 보내주세요. (4초 간격)",
            retryAfterMs,
          });
        }
        const raw = (await readBodyBuffer(req, 32 * 1024)).toString("utf8");
        let body;
        try {
          body = JSON.parse(raw || "{}");
        } catch {
          return sendJson(res, 400, { error: "올바른 요청 형식이 아닙니다." });
        }
        const name = sanitizeSingleLine(body.name, 30) || "익명 관객";
        const song = sanitizeSingleLine(body.song, 100);
        const cheer = sanitizeSingleLine(body.cheer, 120);
        if (!song && !cheer) {
          return sendJson(res, 400, { error: "신청곡 또는 응원 메시지를 입력해 주세요." });
        }
        if (guestRateLimit.size > 500) {
          for (const [ip, ts] of guestRateLimit) {
            if (now - ts > GUEST_RATE_LIMIT_MS * 10) guestRateLimit.delete(ip);
          }
        }
        guestRateLimit.set(clientIp, now);
        const item = {
          id: `req_${now.toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
          name,
          song,
          cheer,
          ts: now,
          status: "pending",
        };
        guestRequests.unshift(item);
        if (guestRequests.length > GUEST_REQUEST_MAX) {
          guestRequests.length = GUEST_REQUEST_MAX;
        }
        broadcastGuestRequests();
        return sendJson(res, 200, { ok: true, item, items: guestRequests });
      }

      if (req.method === "PATCH" && pathname.startsWith("/api/guest/requests/")) {
        let id;
        try {
          id = decodeURIComponent(pathname.slice("/api/guest/requests/".length));
        } catch {
          return sendJson(res, 400, { error: "잘못된 요청 ID입니다." });
        }
        const raw = (await readBodyBuffer(req, 16 * 1024)).toString("utf8");
        let body = {};
        try {
          body = JSON.parse(raw || "{}");
        } catch {
          return sendJson(res, 400, { error: "올바른 요청 형식이 아닙니다." });
        }
        const target = guestRequests.find((x) => x.id === id);
        if (!target) {
          return sendJson(res, 404, { error: "요청 항목을 찾을 수 없습니다." });
        }
        if (body.status === "approved" || body.status === "pending") {
          target.status = body.status;
        }
        broadcastGuestRequests();
        return sendJson(res, 200, { ok: true, item: target, items: guestRequests });
      }

      if (req.method === "DELETE" && (pathname === "/api/guest/requests" || pathname === "/api/guest/requests/")) {
        guestRequests = [];
        broadcastGuestRequests();
        return sendJson(res, 200, { ok: true, items: guestRequests });
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/guest/requests/")) {
        let id;
        try {
          id = decodeURIComponent(pathname.slice("/api/guest/requests/".length));
        } catch {
          return sendJson(res, 400, { error: "잘못된 요청 ID입니다." });
        }
        const before = guestRequests.length;
        guestRequests = guestRequests.filter((x) => x.id !== id);
        broadcastGuestRequests();
        return sendJson(res, 200, { ok: true, removed: guestRequests.length < before, items: guestRequests });
      }

      if (req.method === "POST" && pathname === "/api/folders/pick") {
        if (!isLoopbackAddress(req.socket?.remoteAddress)) {
          return sendJson(res, 403, { error: "로컬 PC에서만 폴더 선택 대화상자를 열 수 있습니다." });
        }
        if (!onPickFolder) {
          return sendJson(res, 400, { error: "폴더 탐색기는 PC 데스크톱 프로그램에서 지원됩니다." });
        }
        const picked = await onPickFolder();
        if (!picked) return sendJson(res, 200, { canceled: true });
        if (!settings.musicFolders.some((f) => f.toLowerCase() === picked.toLowerCase())) {
          settings.musicFolders.push(picked);
          writeJsonSafe(SETTINGS_FILE, settings);
        }
        invalidateFolderRootsCache();
        const tracks = rebuildLibrary();
        broadcastJson({ type: "library_updated", count: tracks.length });
        return sendJson(res, 200, { canceled: false, path: picked, folders: settings.musicFolders, count: tracks.length });
      }

      if (req.method === "POST" && pathname === "/api/folders") {
        const raw = (await readBodyBuffer(req, 1024 * 1024)).toString("utf8");
        const body = JSON.parse(raw || "{}");
        if (body.action === "add" && typeof body.path === "string") {
          const target = path.resolve(body.path.trim());
          if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
            return sendJson(res, 400, { error: "유효한 폴더 경로가 아닙니다." });
          }
          if (!settings.musicFolders.some((f) => f.toLowerCase() === target.toLowerCase())) {
            settings.musicFolders.push(target);
            writeJsonSafe(SETTINGS_FILE, settings);
          }
        } else if (body.action === "remove" && typeof body.path === "string") {
          const target = body.path.trim().toLowerCase();
          settings.musicFolders = settings.musicFolders.filter((f) => f.toLowerCase() !== target);
          writeJsonSafe(SETTINGS_FILE, settings);
        }
        invalidateFolderRootsCache();
        const tracks = rebuildLibrary();
        broadcastJson({ type: "library_updated", count: tracks.length });
        return sendJson(res, 200, { folders: settings.musicFolders, count: tracks.length, tracks });
      }

      if (req.method === "GET" && pathname === "/api/online/search") {
        const q = (parsedUrl.searchParams.get("q") || "").trim();
        const source = parsedUrl.searchParams.get("source") || "youtube";
        if (!q) return sendJson(res, 200, { items: [] });
        const items = await searchOnlineTracks(q, source, 12);
        return sendJson(res, 200, { items });
      }

      if (req.method === "GET" && pathname === "/api/online/playlist") {
        const rawUrl = (parsedUrl.searchParams.get("url") || "").trim();
        if (!rawUrl || !isYoutubeUrl(rawUrl)) {
          return sendJson(res, 400, { ok: false, error: "올바른 유튜브 재생목록 링크를 입력해 주세요." });
        }
        try {
          const result = await fetchOnlinePlaylist(rawUrl);
          return sendJson(res, 200, result);
        } catch (err) {
          const code = err && err.statusCode === 400 ? 400 : 500;
          return sendJson(res, code, { ok: false, error: err.message || "재생목록을 불러오지 못했습니다." });
        }
      }

      if (req.method === "GET" && pathname === "/api/online/cached") {
        return sendJson(res, 200, { items: getCachedOnlineTracks() });
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/online/cached/")) {
        const id = pathname.slice("/api/online/cached/".length);
        const item = onlineIndex[id];
        if (item && item.filePath && fs.existsSync(item.filePath)) {
          try {
            fs.unlinkSync(item.filePath);
          } catch {
            // ignore
          }
        }
        delete onlineIndex[id];
        trackMap.delete(id);
        writeJsonSafe(ONLINE_INDEX_FILE, onlineIndex);
        broadcastJson({ type: "online_cache_updated", count: Object.keys(onlineIndex).length });
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === "POST" && pathname === "/api/online/resolve") {
        const raw = (await readBodyBuffer(req, 512 * 1024)).toString("utf8");
        const body = JSON.parse(raw || "{}");
        const stream = await resolveOnlineLiveStream(body);
        return sendJson(res, 200, { ok: true, stream });
      }

      if (req.method === "GET" && pathname.startsWith("/api/online/proxy/")) {
        const token = pathname.slice("/api/online/proxy/".length);
        return proxyLiveStream(req, res, token);
      }

      if (req.method === "POST" && pathname === "/api/online/load") {
        const raw = (await readBodyBuffer(req, 1024 * 1024)).toString("utf8");
        const body = JSON.parse(raw || "{}");
        const result = await downloadOnlineTrack(body);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (req.method === "POST" && pathname === "/api/upload") {
        const rawNameHeader = req.headers["x-filename"] || "uploaded-track.mp3";
        let decodedName;
        try {
          decodedName = decodeURIComponent(String(rawNameHeader));
        } catch {
          decodedName = String(rawNameHeader);
        }
        const baseName = path.basename(decodedName).replace(/[<>:"/\\|?*\x00-\x1F]/g, "_");
        const ext = path.extname(baseName).toLowerCase();
        if (!AUDIO_EXTS.has(ext)) {
          return sendJson(res, 400, { error: "지원하는 오디오 파일 형식(MP3, WAV, M4A, FLAC, OGG 등)이 아닙니다." });
        }
        const data = await readBodyBuffer(req, 120 * 1024 * 1024);
        const destPath = path.join(TRACKS_DIR, baseName);
        fs.writeFileSync(destPath, data);
        if (!settings.musicFolders.some((f) => path.resolve(f).toLowerCase() === TRACKS_DIR.toLowerCase())) {
          settings.musicFolders.unshift(TRACKS_DIR);
          writeJsonSafe(SETTINGS_FILE, settings);
        }
        const tracks = rebuildLibrary();
        const id = hashId(destPath);
        const track = tracks.find((t) => t.id === id);
        broadcastJson({ type: "library_updated", count: tracks.length });
        return sendJson(res, 200, { ok: true, track, count: tracks.length });
      }

      if (req.method === "GET" && pathname.startsWith("/api/stream/")) {
        await ensureLibraryReady();
        const id = pathname.slice("/api/stream/".length);
        const track = trackMap.get(id);
        if (!track) {
          res.writeHead(404);
          res.end("Track not found");
          return;
        }
        return serveAudioStream(req, res, track);
      }

      if (req.method === "GET" && pathname === "/api/config") {
        return sendJson(res, 200, { settings, cues: cuesDb });
      }

      if (req.method === "GET" && pathname === "/api/midi/status") {
        return sendJson(res, 200, midiBridgeStatus);
      }

      if (req.method === "POST" && pathname === "/api/config") {
        const raw = (await readBodyBuffer(req, 2 * 1024 * 1024)).toString("utf8");
        const body = JSON.parse(raw || "{}");
        if (body.settings) {
          settings = {
            ...settings,
            ...body.settings,
            encoderFilter: { ...settings.encoderFilter, ...(body.settings.encoderFilter || {}) },
            jogFilter: { ...settings.jogFilter, ...(body.settings.jogFilter || {}) },
            autoNext: { ...settings.autoNext, ...(body.settings.autoNext || {}) },
            // MIDI learn submits the full map, including {} after the last unlearn.
            customMappings: body.settings.customMappings && typeof body.settings.customMappings === "object"
              && !Array.isArray(body.settings.customMappings)
              ? { ...body.settings.customMappings } : settings.customMappings,
            cuesheets: Array.isArray(body.settings.cuesheets)
              ? body.settings.cuesheets.slice(0, 200)
              : settings.cuesheets,
            customPads: body.settings.customPads && typeof body.settings.customPads === "object"
              && !Array.isArray(body.settings.customPads)
              ? { ...body.settings.customPads } : settings.customPads,
            rouletteRange: body.settings.rouletteRange && typeof body.settings.rouletteRange === "object"
              && !Array.isArray(body.settings.rouletteRange)
              ? { ...settings.rouletteRange, ...body.settings.rouletteRange } : settings.rouletteRange,
            rouletteNames: Array.isArray(body.settings.rouletteNames)
              ? body.settings.rouletteNames.slice(0, 500).map((n) => sanitizeSingleLine(n, 40)).filter(Boolean)
              : settings.rouletteNames,
            scoreboard: Array.isArray(body.settings.scoreboard)
              ? body.settings.scoreboard.slice(0, 8).map((team, idx) => ({
                  name: sanitizeSingleLine(team?.name, 24) || `Team ${idx + 1}`,
                  score: Number.isFinite(Number(team?.score)) ? Math.round(Number(team.score)) : 0,
                }))
              : settings.scoreboard,
            visualFx: ["off", "lite", "full"].includes(body.settings.visualFx)
              ? body.settings.visualFx
              : settings.visualFx,
            samplerVolume:
              body.settings.samplerVolume !== undefined && Number.isFinite(Number(body.settings.samplerVolume))
                ? Math.max(0, Math.min(2.5, Math.round(Number(body.settings.samplerVolume) * 100) / 100))
                : settings.samplerVolume,
            cueDialControlsSampler:
              typeof body.settings.cueDialControlsSampler === "boolean"
                ? body.settings.cueDialControlsSampler
                : settings.cueDialControlsSampler,
            beatVolume:
              body.settings.beatVolume !== undefined && Number.isFinite(Number(body.settings.beatVolume))
                ? Math.max(0, Math.min(2.0, Math.round(Number(body.settings.beatVolume) * 100) / 100))
                : settings.beatVolume,
            beatAutoFill:
              typeof body.settings.beatAutoFill === "boolean"
                ? body.settings.beatAutoFill
                : settings.beatAutoFill,
            beatSyncMode: ["auto", "free"].includes(body.settings.beatSyncMode)
              ? body.settings.beatSyncMode
              : settings.beatSyncMode,
            beatIntensity: ["verse", "hook"].includes(body.settings.beatIntensity)
              ? body.settings.beatIntensity
              : settings.beatIntensity,
            leftSamplerQuickSongs:
              typeof body.settings.leftSamplerQuickSongs === "boolean"
                ? body.settings.leftSamplerQuickSongs
                : settings.leftSamplerQuickSongs,
            quickDeckTarget: ["A", "B", "auto"].includes(body.settings.quickDeckTarget)
              ? body.settings.quickDeckTarget
              : settings.quickDeckTarget,
            preferredAudioMode: ["pc", "hercules4ch", "pcHercules"].includes(body.settings.preferredAudioMode)
              ? body.settings.preferredAudioMode
              : settings.preferredAudioMode,
            quizFolder:
              typeof body.settings.quizFolder === "string"
                ? sanitizeQuizFolder(body.settings.quizFolder, settings.musicFolders)
                : settings.quizFolder,
          };
          writeJsonSafe(SETTINGS_FILE, settings);
          broadcastJson({ type: "config_updated", settings });
        }
        if (body.cues && typeof body.cues === "object") {
          cuesDb = { ...cuesDb, ...body.cues };
          writeJsonSafe(CUES_FILE, cuesDb);
        }
        return sendJson(res, 200, { ok: true, settings });
      }

      if (req.method === "GET") {
        return serveStatic(req, res, pathname);
      }

      res.writeHead(405);
      res.end("Method Not Allowed");
    } catch (err) {
      console.error("[HTTP Error]", err);
      sendJson(res, 500, { error: err.message || "Internal Server Error" });
    }
  });

  const wss = new WebSocketServer({ server, path: "/ws", perMessageDeflate: false });

  wss.on("connection", (ws, req) => {
    req?.socket?.setNoDelay?.(true);
    ws._socket?.setNoDelay?.(true);
    ws.role = "unknown";
    clients.add(ws);

    ws.on("message", (buf) => {
      let msg;
      try {
        msg = JSON.parse(buf.toString("utf8"));
      } catch {
        return;
      }

      if (msg.type === "hello") {
        ws.role = ALLOWED_WS_ROLES.has(msg.role) ? msg.role : "remote";
        broadcastClientCounts();
        if (ws.role === "host") {
          ws.send(JSON.stringify({ ...midiBridgeStatus, type: "midi_status" }));
          ws.send(JSON.stringify({ type: "guest_requests", items: guestRequests }));
          sendToMidiBridge({ type: "ping" });
          // Query physical fader positions ONCE (before frontend runs post-sync LED paint!)
          setTimeout(() => sendToMidiBridge({ type: "sync_controls" }), 40);
        } else if (ws.role === "remote") {
          if (lastHostState) {
            ws.send(JSON.stringify({ type: "state", state: lastHostState }));
          }
          if (lastVjState) {
            ws.send(JSON.stringify(lastVjState));
          }
          if (lastPartyState) {
            ws.send(JSON.stringify(lastPartyState));
          }
          ws.send(JSON.stringify({ type: "guest_requests", items: guestRequests }));
        } else if (ws.role === "hud") {
          if (lastHostState) {
            ws.send(JSON.stringify({ type: "state", state: lastHostState }));
          }
          if (lastHudState) {
            ws.send(JSON.stringify(lastHudState));
          }
          if (lastPartyState) {
            ws.send(JSON.stringify(lastPartyState));
          }
        } else if (ws.role === "guest") {
          if (lastVjState) {
            ws.send(JSON.stringify(lastVjState));
          }
          if (lastPartyState) {
            ws.send(JSON.stringify(lastPartyState));
          }
        }
        return;
      }

      if (msg.type === "midi_out" && ws.role === "host") {
        sendToMidiBridge({ type: "midi_out", msgs: msg.msgs || [] });
        return;
      }

      if (msg.type === "midi_reconnect" && ws.role === "host") {
        forceReconnectMidiBridge();
        return;
      }

      if (msg.type === "midi_sync_controls" && ws.role === "host") {
        sendToMidiBridge({ type: "sync_controls" });
        return;
      }

      if (msg.type === "state" && ws.role === "host") {
        lastHostState = msg.state;
        broadcastJson({ type: "state", state: msg.state }, (c) => c.role === "remote" || c.role === "hud");
        return;
      }

      if (msg.type === "hud_state" && ws.role === "host") {
        lastHudState = { ...msg, type: "hud_state" };
        broadcastJson(lastHudState, (c) => c.role === "hud");
        return;
      }

      if (msg.type === "vj_state" && ws.role === "host") {
        lastVjState = { ...msg, type: "vj_state" };
        broadcastJson(lastVjState, (c) => c.role === "remote" || c.role === "guest");
        return;
      }

      if (msg.type === "party_state" && ws.role === "host") {
        lastPartyState = { ...msg, type: "party_state" };
        broadcastJson(lastPartyState, (c) => c.role === "remote" || c.role === "hud" || c.role === "guest");
        return;
      }

      if (msg.type === "cmd" && (ws.role === "remote" || ws.role === "hud")) {
        broadcastJson(
          { type: "cmd", cmd: msg.cmd, payload: msg.payload || {}, from: ws.role },
          (c) => c.role === "host"
        );
        return;
      }
    });

    ws.on("close", () => {
      clients.delete(ws);
      broadcastClientCounts();
    });
  });

  return {
    server,
    wss,
    start() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(PORT, "0.0.0.0", () => {
          startMidiBridge();
          const urls = getNetworkUrls();
          console.log("==================================================");
          console.log("  아이디어팩토리 믹싱 스튜디오 Server Running");
          console.log(`  PC Local : http://localhost:${PORT}`);
          for (const u of urls) {
            console.log(`  Phone (${u.iface}): ${u.url}/?mode=remote`);
          }
          console.log(`  Indexed Tracks : ${trackList.length} | Online Cached : ${Object.keys(onlineIndex).length}`);
          console.log("==================================================");
          resolve({ port: PORT, urls });
        });
      });
    },
    stop() {
      enrichStopped = true;
      clearTimeout(enrichTimer);
      enrichTimer = null;
      pendingMetaQueue.length = 0;
      pendingMetaSet.clear();
      flushMetaCacheSync();
      flushSetlistSync();
      stopMidiBridge();
      for (const ws of clients) {
        try { ws.terminate(); } catch {}
      }
      clients.clear();
      return new Promise((resolve) => {
        wss.close(() => {
          server.close(() => resolve());
        });
      });
    },
  };
}

module.exports = { createDJServer, discoverPortableMusicRoots, remapPortablePath };

if (require.main === module) {
  createDJServer({ isDesktopApp: false }).start().catch((err) => {
    console.error("[Server Start Failed]", err);
    process.exit(1);
  });
}
