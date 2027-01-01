const { app, BrowserWindow, WebContentsView, dialog, ipcMain, screen, session, shell } = require("electron");
const path = require("path");
const fs = require("fs");

function resolvePackagedDataDir() {
  try {
    const exeDir = path.dirname(app.getPath("exe"));
    const portableDir = path.join(exeDir, "data");
    if (fs.existsSync(portableDir) && fs.statSync(portableDir).isDirectory()) {
      const probe = path.join(portableDir, `.write-probe-${process.pid}`);
      fs.writeFileSync(probe, "ok", "utf8");
      fs.unlinkSync(probe);
      return portableDir;
    }
  } catch {
    // Non-writable EXE directory (e.g. Program Files) -> fall back to user Documents
  }
  return path.join(app.getPath("documents"), "IdeaFactoryMixingStudio");
}

if (app.isPackaged && !process.env.HERCULES_DATA_DIR) {
  process.env.HERCULES_DATA_DIR = resolvePackagedDataDir();
}

const PORT = Number(process.env.PORT || 3377);
const STUDIO_ORIGIN = "http://127.0.0.1:" + PORT;
let mainWindow = null;
let djServer = null;

// Keep single instance so double-clicking shortcut focuses existing studio window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

// Enable low-latency Web Audio, GPU rasterization & smooth background playback inside Electron
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("disable-renderer-backgrounding");

const YT_HOME = "https://www.youtube.com/";
const YT_HOSTS = new Set(["www.youtube.com", "youtube.com", "m.youtube.com", "music.youtube.com", "consent.youtube.com"]);
const YT_CLOSED = Object.freeze({ open: false, loading: false, playing: false, canBack: false,
  canForward: false, error: "", account: false });
let youtubeSession;
let youtubePanel = null;
let folderDialogOpen = false;

function isStudio(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" && parsed.origin === STUDIO_ORIGIN && !parsed.username && !parsed.password;
  } catch { return false; }
}

function isAllowedExternalUrl(rawUrl) {
  try {
    if (typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 512) return null;
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (host === "www.idea-factory.co.kr" || host === "idea-factory.co.kr" || host === "pf.kakao.com") {
      return parsed.toString();
    }
    if (host === "github.com" && /^\/ideafactory86(?:\/|$)/i.test(parsed.pathname)) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function handleStudio(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    const frame = event.senderFrame;
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ||
        !frame || frame !== mainWindow.webContents.mainFrame || frame.origin !== STUDIO_ORIGIN ||
        !isStudio(frame.url)) throw new Error("잘못된 앱 요청입니다.");
    return handler(...args);
  });
}

// Parse locally. No guest page URLs, titles, cookies or account details cross the IPC boundary.
function guestPage(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    if (url.hostname === "accounts.google.com") return { account: true };
    if (!YT_HOSTS.has(url.hostname)) return null;
    let id = "";
    if (url.pathname === "/watch") {
      id = url.searchParams.get("v") || "";
    } else {
      const m = /^\/(?:shorts|live)\/([A-Za-z0-9_-]{11})(?:\/|$)/.exec(url.pathname);
      if (m) id = m[1];
    }
    return { account: false, video: /^[A-Za-z0-9_-]{11}$/.test(id) ? id : "" };
  } catch { return null; }
}

function getYoutubeSession() {
  if (youtubeSession) return youtubeSession;
  const isolated = session.fromPartition("persist:studio-youtube-v1");
  isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);
  isolated.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  isolated.on("will-download", event => event.preventDefault());
  // The remote page must not use the local studio's HTTP or WebSocket endpoints.
  isolated.webRequest.onBeforeRequest({ urls: ["http://*/*", "ws://*/*"] }, (_request, callback) => {
    callback({ cancel: true });
  });
  youtubeSession = isolated;
  return isolated;
}

function publishYoutube(state) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed() &&
      !mainWindow.webContents.isCrashed?.() && isStudio(mainWindow.webContents.getURL())) {
    mainWindow.webContents.send("youtube-state", state);
  }
  return state;
}

class YoutubePanel {
  constructor(win) {
    this.win = win;
    this.state = { ...YT_CLOSED, open: true, loading: true };
    this.view = new WebContentsView({ webPreferences: {
      session: getYoutubeSession(), nodeIntegration: false, nodeIntegrationInSubFrames: false,
      contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false,
      autoplayPolicy: "document-user-activation-required", disableDialogs: true,
      navigateOnDragDrop: false, devTools: false,
    } });
    this.wc = this.view.webContents;
    this.view.setVisible(false);
    this.visible = false;
    this.rect = null;
    this.mediaTimer = null;
    this.pending = "";
    this.softMuted = false;
    const wc = this.wc;
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("before-input-event", (_event, input) => {
      if (this.softMuted && !this.state.account && input && input.type === "keyDown") {
        this.softMuted = false;
        this.wc.setAudioMuted(false);
      }
    });
    const guard = event => {
      if (event.isMainFrame !== false && !guestPage(event.url)) {
        event.preventDefault();
        this.update({ error: "YouTube와 Google 계정 페이지만 열 수 있습니다." });
      }
    };
    wc.on("will-navigate", guard);
    wc.on("will-redirect", guard);
    wc.on("did-start-navigation", event => {
      if (!event.isMainFrame || event.isSameDocument) return;
      const page = guestPage(event.url);
      this.update({ loading: true, account: !!page?.account, error: "" });
    });
    wc.on("did-navigate", () => this.navigated());
    wc.on("did-navigate-in-page", (_event, _url, main) => { if (main) this.navigated(); });
    wc.on("did-stop-loading", () => this.update({ loading: false }));
    wc.on("did-fail-load", (_event, code, _description, _url, main) => {
      if (main && code !== -3) this.loadFailed();
    });
    wc.on("media-started-playing", () => this.mediaChanged(true));
    wc.on("media-paused", () => this.mediaChanged(false));
    wc.on("render-process-gone", () => this.close("YouTube 창이 종료되었습니다. 다시 열어 주세요."));
    wc.on("destroyed", () => this.close());
  }

  update(changes) {
    if (youtubePanel !== this || this.wc.isDestroyed()) return YT_CLOSED;
    const history = this.wc.navigationHistory;
    const next = { ...this.state, ...changes, canBack: history.canGoBack(), canForward: history.canGoForward() };
    if (!this.published || Object.keys(next).some(k => next[k] !== this.state[k])) {
      this.published = true;
      this.state = next;
      publishYoutube(next);
    }
    return this.state;
  }

  navigated() {
    if (youtubePanel !== this || this.wc.isDestroyed()) return;
    const page = guestPage(this.wc.getURL());
    if (!page) return this.close("이 페이지를 앱에서 열 수 없습니다.");
    if (page.account) {
      this.clearPending();
      this.softMuted = false;
      this.wc.setAudioMuted(true);
    } else if (this.pending !== "pause") {
      this.softMuted = false;
      this.wc.setAudioMuted(false);
    }
    this.update({ account: page.account, error: "", ...(page.account ? { playing: false } : {}) });
  }

  loadFailed() {
    return this.update({ loading: false, playing: false, error: "연결에 실패했습니다. 새로고침하거나 브라우저에서 열어 주세요." });
  }

  home() {
    this.update({ loading: true, error: "" });
    this.wc.loadURL(YT_HOME).catch(err => {
      if (err.code !== "ERR_ABORTED" && err.errno !== -3) this.loadFailed();
    });
  }

  layout() {
    if (youtubePanel !== this || this.win.isDestroyed() || this.wc.isDestroyed()) return;
    const r = this.rect;
    let bounds;
    if (r && !this.win.isMinimized() && !folderDialogOpen) {
      const [width, height] = this.win.getContentSize();
      const zoom = this.win.webContents.getZoomFactor();
      const x = Math.max(0, Math.ceil(r.x * zoom));
      const y = Math.max(this.win.isFullScreen() ? 0 : 36, Math.ceil(r.y * zoom));
      const right = Math.min(width, Math.floor((r.x + r.width) * zoom));
      const bottom = Math.min(height, Math.floor((r.y + r.height) * zoom));
      if (right > x && bottom > y) bounds = { x, y, width: right - x, height: bottom - y };
    }
    if (bounds) this.view.setBounds(bounds);
    if (this.visible !== !!bounds) {
      const returnFocus = !bounds && this.wc.isFocused();
      this.visible = !!bounds;
      this.view.setVisible(this.visible);
      if (returnFocus && !this.win.isMinimized()) this.win.webContents.focus();
    }
  }

  setRect(rect) {
    this.rect = rect && ["x", "y", "width", "height"].every(key =>
      Number.isFinite(rect[key]) && Math.abs(rect[key]) <= 100000) && rect.width > 0 && rect.height > 0
      ? rect : null;
    this.layout();
    return this.state;
  }

  clearPending() {
    clearTimeout(this.mediaTimer);
    this.mediaTimer = null;
    this.pending = "";
  }

  pauseVideoInPage() {
    if (this.wc.isDestroyed()) return Promise.resolve(false);
    return this.wc.executeJavaScript(
      "(() => { let hit = false; for (const el of document.querySelectorAll('video,audio')) { if (!el.paused) { try { el.pause(); hit = true; } catch {} } } return hit; })()",
      true
    ).catch(() => false);
  }

  playVideoInPage() {
    if (this.wc.isDestroyed()) return Promise.resolve(false);
    return this.wc.executeJavaScript(
      "(() => { const v = document.querySelector('video'); if (!v) return false; try { v.muted = false; const p = v.play(); if (p && typeof p.catch === 'function') p.catch(() => {}); return true; } catch { return false; } })()",
      true
    ).catch(() => false);
  }

  mediaChanged(playing) {
    if (youtubePanel !== this || this.state.account) return;
    if (this.pending === (playing ? "play" : "pause")) {
      this.clearPending();
      this.softMuted = false;
      this.wc.setAudioMuted(false);
    } else if (playing && this.pending !== "pause") {
      this.softMuted = false;
      this.wc.setAudioMuted(false);
    }
    this.update({ playing, error: "" });
  }

  media(command) {
    const page = guestPage(this.wc.getURL());
    if (this.state.account || page?.account) return this.state;
    const playing = this.state.playing || this.wc.isCurrentlyAudible();
    const pause = command === "pause" || (command !== "play" && playing);
    if (pause && this.pending === "pause") return this.state;
    if (pause && !playing && !this.pending && !this.state.loading) {
      this.pauseVideoInPage();
      return this.state;
    }
    if (!pause && this.pending === "play") return this.state;

    if (pause) {
      // Keep the user's YouTube tab alive on pause (/watch, /shorts, /live, home preview, or buffering).
      this.clearPending();
      this.softMuted = true;
      this.wc.setAudioMuted(true);
      this.pending = "pause";
      this.mediaTimer = setTimeout(() => {
        if (youtubePanel !== this || this.wc.isDestroyed()) return;
        this.clearPending();
        this.softMuted = true;
        this.wc.setAudioMuted(true);
        this.update({ playing: false, error: "" });
      }, 600);
      this.pauseVideoInPage().then((pausedInDom) => {
        if (youtubePanel !== this || this.wc.isDestroyed() || this.pending !== "pause") return;
        if (!pausedInDom && page?.video && !this.state.loading && !this.wc.isLoadingMainFrame() && this.wc.isCurrentlyAudible()) {
          try {
            this.wc.sendInputEvent({ type: "keyDown", keyCode: "MediaPlayPause" });
            this.wc.sendInputEvent({ type: "keyUp", keyCode: "MediaPlayPause" });
          } catch {
            // keep safely muted without closing the view
          }
        }
      });
      return this.state;
    }

    this.clearPending();
    this.softMuted = false;
    this.wc.setAudioMuted(false);
    if (this.wc.isCurrentlyAudible()) {
      return this.update({ playing: true, error: "" });
    }
    this.pending = "play";
    this.mediaTimer = setTimeout(() => {
      if (youtubePanel !== this || this.wc.isDestroyed()) return;
      this.clearPending();
      this.update({ error: "YouTube 영상에서 재생 버튼을 눌러 주세요." });
    }, 1500);
    this.playVideoInPage().then((playedInDom) => {
      if (youtubePanel !== this || this.wc.isDestroyed() || this.pending !== "play") return;
      if (!playedInDom) {
        if (!page?.video || this.state.loading || this.wc.isLoadingMainFrame()) {
          this.clearPending();
          this.update({ error: "YouTube에서 영상을 먼저 선택해 주세요." });
          return;
        }
        try {
          this.wc.sendInputEvent({ type: "keyDown", keyCode: "MediaPlayPause" });
          this.wc.sendInputEvent({ type: "keyUp", keyCode: "MediaPlayPause" });
        } catch {
          this.clearPending();
          this.update({ error: "YouTube 영상에서 재생 버튼을 눌러 주세요." });
        }
      }
    });
    return this.state;
  }

  close(error = "") {
    if (youtubePanel !== this) return YT_CLOSED;
    youtubePanel = null;
    this.clearPending();
    const live = !this.wc.isDestroyed();
    const returnFocus = live && this.wc.isFocused();
    if (live) this.wc.setAudioMuted(true);
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(this.view);
    if (live) this.wc.close({ waitForBeforeUnload: false });
    if (returnFocus && !this.win.isDestroyed() && !this.win.webContents.isDestroyed()) this.win.webContents.focus();
    return publishYoutube({ ...YT_CLOSED, error });
  }
}

async function youtubeCommand(command, payload) {
  if (command === "external") {
    const panel = youtubePanel;
    const video = panel && !panel.state.account && !panel.state.loading && guestPage(panel.wc.getURL())?.video;
    try { await shell.openExternal(video ? YT_HOME + "watch?v=" + video : YT_HOME); }
    catch { return panel?.update({ error: "브라우저를 열 수 없습니다." }) ?? YT_CLOSED; }
    return youtubePanel?.state ?? YT_CLOSED;
  }
  if (command === "open" && !youtubePanel) {
    try {
      const panel = new YoutubePanel(mainWindow);
      youtubePanel = panel;
      mainWindow.contentView.addChildView(panel.view);
      panel.setRect(payload);
      panel.home();
      return panel.state;
    } catch {
      const error = "YouTube를 열 수 없습니다. 브라우저에서 열어 주세요.";
      return youtubePanel?.close(error) ?? publishYoutube({ ...YT_CLOSED, error });
    }
  }
  const panel = youtubePanel;
  if (!panel || panel.wc.isDestroyed()) return YT_CLOSED;
  const history = panel.wc.navigationHistory;
  switch (command) {
    case "open": case "bounds": return panel.setRect(payload);
    case "close": return panel.close();
    case "back": if (history.canGoBack()) history.goBack(); break;
    case "forward": if (history.canGoForward()) history.goForward(); break;
    case "home": panel.home(); break;
    case "reload": panel.update({ error: "" }); panel.wc.reload(); break;
    case "toggle": case "pause": case "play": return panel.media(command);
    default: throw new Error("지원하지 않는 YouTube 동작입니다.");
  }
  return panel.state;
}

async function pickFolder() {
  if (folderDialogOpen) return null;
  folderDialogOpen = true;
  youtubePanel?.layout();
  try {
    const result = await dialog.showOpenDialog(mainWindow, { title: "음악 폴더 선택", properties: ["openDirectory"] });
    return result.canceled ? null : result.filePaths?.[0] || null;
  } finally {
    folderDialogOpen = false;
    youtubePanel?.layout();
  }
}

async function createMainWindow() {
  // Auto-grant Web MIDI & audio device permissions so Hercules Universal DJ connects immediately
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const allowed = new Set(["midi", "midiSysex", "media", "audioCapture", "speaker-selection", "clipboard-read", "clipboard-sanitized-write"]);
    const reqUrl = details?.requestingUrl || details?.securityOrigin || "";
    callback(wc === mainWindow?.webContents && !!details?.isMainFrame &&
      isStudio(reqUrl) && allowed.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const allowed = new Set(["midi", "midiSysex", "media", "audioCapture", "speaker-selection"]);
    const origin = requestingOrigin || details?.securityOrigin || wc?.getURL?.() || "";
    return !!wc && wc === mainWindow?.webContents && isStudio(origin) && allowed.has(permission);
  });

  const iconPath = path.join(__dirname, "build", "icon.ico");
  const wa = screen.getPrimaryDisplay().workAreaSize;
  // Electron already supplies logical pixels, excluding the taskbar.
  const initW = Math.min(wa.width, 1660, Math.max(1220, Math.round(wa.width * 0.92)));
  const initH = Math.min(wa.height, 960, Math.max(740, Math.round(wa.height * 0.90)));

  mainWindow = new BrowserWindow({
    width: initW,
    height: initH,
    minWidth: Math.min(800, wa.width),
    minHeight: Math.min(480, wa.height),
    show: false,
    backgroundColor: "#070a12",
    title: "아이디어팩토리 믹싱 스튜디오",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#0b0f18",
      symbolColor: "#e2e8f0",
      height: 36,
    },
    webPreferences: {
      preload: path.join(__dirname, "electron-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: "no-user-gesture-required",
      backgroundThrottling: false,
    },
  });

  const shouldMaximizeOnShow = wa.width <= 1366 || wa.height <= 760;
  let windowRevealed = false;
  const revealMainWindow = () => {
    if (windowRevealed || !mainWindow || mainWindow.isDestroyed()) return;
    windowRevealed = true;
    clearTimeout(revealTimer);
    if (shouldMaximizeOnShow) {
      mainWindow.maximize();
    }
    mainWindow.show();
    youtubePanel?.layout();
  };
  const revealTimer = setTimeout(revealMainWindow, 1800);
  mainWindow.once("ready-to-show", revealMainWindow);
  mainWindow.once("closed", () => clearTimeout(revealTimer));
  for (const event of ["resize", "maximize", "unmaximize", "minimize", "restore",
    "enter-full-screen", "leave-full-screen"]) mainWindow.on(event, () => youtubePanel?.layout());
  mainWindow.webContents.on("zoom-changed", () => setImmediate(() => youtubePanel?.layout()));
  const guardStudio = event => {
    if (event.isMainFrame !== false && !isStudio(event.url)) event.preventDefault();
  };
  mainWindow.webContents.on("will-navigate", guardStudio);
  mainWindow.webContents.on("will-redirect", guardStudio);
  mainWindow.webContents.on("did-start-navigation", event => {
    if (event.isMainFrame && !event.isSameDocument) youtubePanel?.close();
  });
  mainWindow.webContents.on("render-process-gone", () => youtubePanel?.close());
  const closeChildWindows = () => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win !== mainWindow && !win.isDestroyed()) {
        try { win.destroy(); } catch {}
      }
    }
  };
  mainWindow.on("close", () => {
    youtubePanel?.close();
    closeChildWindows();
  });
  mainWindow.on("closed", () => {
    youtubePanel?.close();
    mainWindow = null;
    closeChildWindows();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url === "about:blank") {
      const area = screen.getDisplayMatching(mainWindow.getBounds()).workAreaSize;
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: Math.min(960, area.width),
          height: Math.min(560, area.height),
          backgroundColor: "#000000",
          title: "아이디어팩토리 믹싱 스튜디오 - 대기화면 (LIVE VJ)",
          icon: fs.existsSync(iconPath) ? iconPath : undefined,
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            autoplayPolicy: "no-user-gesture-required",
            backgroundThrottling: false,
          },
        },
      };
    }
    return { action: "deny" };
  });

  await mainWindow.loadURL(STUDIO_ORIGIN + "/?desktop=1");
}

app.whenReady().then(async () => {
  if (!gotLock) return;
  const { createDJServer } = require("./server");
  djServer = createDJServer({
    port: PORT,
    isDesktopApp: true,
    onPickFolder: pickFolder,
  });

  // ws mirrors HTTP listen failures as error events before the start promise rejects.
  djServer.wss?.on("error", err => {
    if (err.code !== "EADDRINUSE") console.error("[DJ WebSocket]", err.code || "unknown");
  });
  try {
    await djServer.start();
  } catch (err) {
    const message = err.code === "EADDRINUSE"
      ? PORT + "번 포트를 사용 중입니다. 이전 DJ 프로그램이 열려 있다면 종료한 뒤 다시 실행해 주세요."
      : "로컬 서버 시작 실패: " + err.message;
    dialog.showErrorBox("아이디어팩토리 믹싱 스튜디오 오류", message);
    app.quit();
    return;
  }

  handleStudio("youtube-command", youtubeCommand);
  handleStudio("toggle-fullscreen", () => {
    if (!mainWindow) return false;
    const next = !mainWindow.isFullScreen();
    mainWindow.setFullScreen(next);
    return next;
  });

  handleStudio("pick-folder", pickFolder);
  handleStudio("open-folder", folderPath => {
    if (typeof folderPath === "string" && path.isAbsolute(folderPath) &&
        fs.statSync(folderPath, { throwIfNoEntry: false })?.isDirectory()) return shell.openPath(folderPath);
  });
  handleStudio("open-external-url", async rawUrl => {
    const safeUrl = isAllowedExternalUrl(rawUrl);
    if (!safeUrl) return false;
    try {
      await shell.openExternal(safeUrl);
      return true;
    } catch {
      return false;
    }
  });

  await createMainWindow();
});

app.on("window-all-closed", async () => {
  if (djServer) {
    try {
      await djServer.stop();
    } catch {
      // ignore
    }
  }
  app.quit();
});
