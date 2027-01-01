const { packager } = require("@electron/packager");
const fs = require("fs");
const path = require("path");

const QUICK_SLOT_COUNT = 8;

function makeBlankSlots() {
  const slots = [];
  for (let i = 0; i < QUICK_SLOT_COUNT; i++) {
    slots.push({ slot: i, label: "", path: "", startSec: 0 });
  }
  return slots;
}

function buildCleanStarterSettings() {
  return {
    musicFolders: [],
    crossfaderCurve: "smooth",
    pitchRange: 0.08,
    quantize: true,
    keyLock: false,
    softTakeover: true,
    easyBeatmatchHud: true,
    uiScale: 1.0,
    autoSwitchDeckOnLoad: true,
    browsePushMode: "load",
    recentFolders: [],
    youtubeWithVideo: true,
    autoMixStyle: "smooth",
    soundboardBank: "basic",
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
}

function populatePortableDataDir(_root, outAppDir) {
  const dataDir = path.join(outAppDir, "data");
  const dstConfigDir = path.join(dataDir, "config");
  fs.mkdirSync(dstConfigDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, "music"), { recursive: true });
  fs.mkdirSync(path.join(dataDir, "tracks"), { recursive: true });
  fs.mkdirSync(path.join(dataDir, "cache", "online"), { recursive: true });

  const starterFiles = {
    "settings.json": buildCleanStarterSettings(),
    "quick-tracks.json": {
      slots: makeBlankSlots(),
      toastSlots: makeBlankSlots(),
      favorites: [],
    },
    "cues.json": {},
    "track-meta.json": {},
    "setlist-history.json": [],
  };

  const written = [];
  for (const [name, content] of Object.entries(starterFiles)) {
    fs.writeFileSync(path.join(dstConfigDir, name), JSON.stringify(content, null, 2) + "\n", "utf8");
    written.push(name);
  }
  console.log(`[BUILD] Clean portable data/config initialized (${written.length}/${written.length}): ${written.join(", ")}`);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  console.log("[BUILD] Packaging IdeaFactory Mixing Studio (win32 x64)...");
  const appPaths = await packager({
    dir: root,
    name: "IdeaFactory Mixing Studio",
    platform: "win32",
    arch: "x64",
    out: path.join(root, "dist"),
    overwrite: true,
    asar: false,
    icon: path.join(root, "build", "icon.ico"),
    prune: true,
    ignore: [
      /^\/dist($|\/)/,
      /^\/tools($|\/)/,
      /^\/cache($|\/)/,
      /^\/tracks($|\/)/,
      /^\/config($|\/)/,
      /^\/data($|\/)/,
      /^\/music($|\/)/,
      /^\/start-dj\.bat$/,
    ],
  });
  if (Array.isArray(appPaths) && appPaths[0]) {
    populatePortableDataDir(root, appPaths[0]);
  }
  console.log("[BUILD] Success:", appPaths);
}

main().catch((err) => {
  console.error("[BUILD] Failed:", err);
  process.exit(1);
});
