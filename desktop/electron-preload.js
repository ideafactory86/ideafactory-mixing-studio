const { contextBridge, ipcRenderer } = require("electron");

if (window.top === window && location.protocol === "http:" && location.hostname === "127.0.0.1") {
  let lastBounds = null;
  let lastHidden = false;

  function hasBlockingOverlay() {
    if (document.fullscreenElement) return true;
    if (document.querySelector('dialog[open], #deckTips:not([hidden]), [data-overlay-open="true"]')) {
      return true;
    }
    try {
      if (document.querySelector(":popover-open")) return true;
    } catch {
      // ignore if :popover-open selector is unavailable
    }
    return false;
  }

  const visibleBounds = () => (hasBlockingOverlay() ? null : lastBounds);

  function youtube(command, payload) {
    if (command === "open" || command === "bounds") {
      lastBounds = payload ? { x: payload.x, y: payload.y, width: payload.width, height: payload.height } : null;
      const vb = visibleBounds();
      lastHidden = !vb;
      return ipcRenderer.invoke("youtube-command", command, vb);
    }
    if (command === "close") {
      lastBounds = null;
      lastHidden = false;
    }
    return ipcRenderer.invoke("youtube-command", command);
  }

  // A native WebContentsView renders above the DOM, so hide it whenever any modal, popover, or overlay is active.
  const refreshVisibility = () => {
    if (!lastBounds) return;
    const vb = visibleBounds();
    const hidden = !vb;
    if (hidden === lastHidden) return;
    lastHidden = hidden;
    ipcRenderer.invoke("youtube-command", "bounds", vb).catch(() => {});
  };

  document.addEventListener("DOMContentLoaded", () => {
    const attrObserver = new MutationObserver(refreshVisibility);
    if (document.documentElement) {
      attrObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-overlay-open"],
      });
    }
    if (document.body) {
      attrObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ["open", "data-overlay-open"],
        subtree: true,
      });
    }
    const deckTips = document.getElementById("deckTips");
    if (deckTips) {
      attrObserver.observe(deckTips, {
        attributes: true,
        attributeFilter: ["hidden"],
      });
    }
    document.addEventListener("toggle", refreshVisibility, true);
    document.addEventListener("beforetoggle", () => queueMicrotask(refreshVisibility), true);
    document.addEventListener("fullscreenchange", refreshVisibility);
  }, { once: true });

  const openExternalUrl = (rawUrl) => ipcRenderer.invoke("open-external-url", rawUrl);

  contextBridge.exposeInMainWorld("studioDesktop", {
    isDesktop: true,
    openExternalUrl,
  });

  contextBridge.exposeInMainWorld("herculesDesktop", {
    isDesktop: true,
    toggleFullscreen: () => ipcRenderer.invoke("toggle-fullscreen"),
    pickFolder: () => ipcRenderer.invoke("pick-folder"),
    openFolder: (folderPath) => ipcRenderer.invoke("open-folder", folderPath),
    openExternalUrl,
    youtube,
    onYoutubeState(callback) {
      if (typeof callback !== "function") throw new TypeError("상태 수신 함수를 지정해 주세요.");
      const listener = (_event, state) => { callback(state); };
      ipcRenderer.on("youtube-state", listener);
      return () => { ipcRenderer.removeListener("youtube-state", listener); };
    },
  });
}
