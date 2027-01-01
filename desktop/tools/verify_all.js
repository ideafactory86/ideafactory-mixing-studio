const { createDJServer } = require("../server");
const WebSocket = require("ws");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

function runHeadlessChrome(chromePath, url) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      chromePath,
      ["--headless=new", "--disable-gpu", "--dump-dom", "--virtual-time-budget=3000", url],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
    );
    let stdout = "";
    let stderr = "";
    const t = setTimeout(() => {
      try { proc.kill(); } catch {}
      resolve({ stdout, stderr });
    }, 15000);
    proc.stdout.on("data", (d) => (stdout += d.toString("utf8")));
    proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));
    proc.on("error", (e) => { clearTimeout(t); reject(e); });
    proc.on("close", () => { clearTimeout(t); resolve({ stdout, stderr }); });
  });
}

async function main() {
  const srv = createDJServer({ port: 3378, isDesktopApp: true, enableMidiBridge: false });
  await srv.start();
  try {
    // 1. Core HTTP endpoints + Folder Explorer APIs
    const eps = [
      "/",
      "/api/info",
      "/api/library",
      "/api/fs/roots",
      "/api/fs/browse",
      "/api/config",
      "/api/online/cached",
      "/css/style.css",
      "/js/app.js",
      "/js/audio-engine.js",
      "/js/midi-engine.js",
    ];
    for (const ep of eps) {
      const r = await fetch("http://127.0.0.1:3378" + ep);
      if (!r.ok) throw new Error("HTTP fail: " + ep + " -> " + r.status);
    }
    const roots = await (await fetch("http://127.0.0.1:3378/api/fs/roots")).json();
    const lib = await (await fetch("http://127.0.0.1:3378/api/library")).json();
    console.log("[PASS] 1. HTTP & PC Folder APIs OK:", {
      pinnedFolders: roots.pinned?.length || 0,
      drives: (roots.drives || []).map((d) => d.path),
      sampleTrack: lib.tracks?.[0]
        ? { title: lib.tracks[0].title, dur: lib.tracks[0].durationText, size: lib.tracks[0].sizeText, ext: lib.tracks[0].ext }
        : "(none)",
    });

    // 2. Real Live YouTube Search via yt-dlp
    const ytRes = await fetch("http://127.0.0.1:3378/api/online/search?q=daft+punk+one+more+time&source=youtube");
    const ytData = await ytRes.json();
    console.log("[PASS] 2. Live YouTube Search:", {
      status: ytRes.status,
      count: ytData.items?.length || 0,
      firstTitle: ytData.items?.[0]?.title || "(none)",
      duration: ytData.items?.[0]?.durationText,
    });
    if (!ytRes.ok || !(ytData.items?.length > 0)) {
      throw new Error("YouTube search failed: " + JSON.stringify(ytData));
    }

    // 3. WebSocket Host <-> Remote Relay
    const h = new WebSocket("ws://127.0.0.1:3378/ws");
    const r = new WebSocket("ws://127.0.0.1:3378/ws");
    let gotState = false;
    let gotCmd = false;
    await Promise.all([
      new Promise((ok) => h.once("open", ok)),
      new Promise((ok) => r.once("open", ok)),
    ]);
    h.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === "cmd" && m.cmd === "loadOnlineItem") gotCmd = true;
    });
    r.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === "state" && m.state.beatmatch?.locked) gotState = true;
    });
    h.send(JSON.stringify({ type: "hello", role: "host" }));
    r.send(JSON.stringify({ type: "hello", role: "remote" }));
    await new Promise((ok) => setTimeout(ok, 100));
    h.send(JSON.stringify({ type: "state", state: { beatmatch: { locked: true } } }));
    r.send(JSON.stringify({ type: "cmd", cmd: "loadOnlineItem", payload: { deck: "A", item: ytData.items[0] } }));
    await new Promise((ok) => setTimeout(ok, 180));
    h.close();
    r.close();
    console.log("[PASS] 3. WebSocket Host<->Remote E2E:", { gotState, gotCmd });
    if (!gotState || !gotCmd) throw new Error("WS relay failed");

    // 4. Headless Chrome DOM & Zero JS Error check (Desktop & Mobile)
    const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    for (const [label, url] of [
      ["Desktop Studio", "http://127.0.0.1:3378/?desktop=1"],
      ["Mobile Remote", "http://127.0.0.1:3378/?mode=remote"],
    ]) {
      const res = await runHeadlessChrome(chrome, url);
      const dom = res.stdout || "";
      const errLines = (res.stderr || "")
        .split(/\r?\n/)
        .filter((l) => /Uncaught|SyntaxError|ReferenceError|TypeError/.test(l));
      const report = {
        domLen: dom.length,
        hasRotaryKnobsSvg: dom.includes('viewBox="0 0 56 56"'),
        hasBeatmatchHud: dom.includes("beatmatchHud"),
        hasFolderSidebar: dom.includes("folderSidebar") && dom.includes("folderDriveList"),
        hasPreviewStrip: dom.includes("previewStrip"),
        hasOnlineSearch: dom.includes("onlineSearchInput"),
        jsErrors: errLines.length,
      };
      console.log(`[PASS] 4. Headless ${label}:`, report);
      if (errLines.length > 0) throw new Error(label + " JS Errors: " + errLines.join(" | "));
      if (!report.hasRotaryKnobsSvg || !report.hasBeatmatchHud || !report.hasFolderSidebar || !report.hasPreviewStrip || !report.hasOnlineSearch) {
        throw new Error(label + " missing expected UI elements");
      }
    }

    // 5. Emoji check across all source files
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;
    const root = path.resolve(__dirname, "..");
    const emojiHits = [];
    function walk(dir) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (["node_modules", "dist", "cache", "tracks"].includes(ent.name)) continue;
        if (ent.name === "track-meta.json" || ent.name === "cues.json") continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (/\.(js|html|css|json|bat|py|webmanifest)$/.test(ent.name)) {
          const txt = fs.readFileSync(full, "utf8");
          if (emojiRe.test(txt)) emojiHits.push(full);
        }
      }
    }
    walk(root);
    console.log("[PASS] 5. Emoji audit hits:", emojiHits);
    if (emojiHits.length > 0) throw new Error("Emoji detected in: " + emojiHits.join(", "));
  } finally {
    await srv.stop();
  }
}

main().catch((err) => {
  console.error("[FAIL]", err);
  process.exit(1);
});
