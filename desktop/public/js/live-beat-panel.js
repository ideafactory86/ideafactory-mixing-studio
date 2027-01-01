import { BEAT_PATTERNS } from "./beat-machine.js";

// A non-modal sheet on the library side of the mixer. Hiding it never stops a loop.
export function installBeatPanel({ beatMachine: beats, engine, state }) {
  const id = key => document.getElementById(key);
  const dock = id("statusDockBar");
  if (!state.isAndroid || !dock || id("liveBeatSheet")) return;
  const group = document.createElement("div");
  group.id = "liveBeatDock";
  group.innerHTML = `
    <button type="button" id="liveBeatOpen" aria-expanded="false" aria-controls="liveBeatSheet">
      <svg width="19" height="19" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M2 8v4m4-8v12m4-9v6m4-11v16m4-11v6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
      </svg>라이브 비트 <span id="liveBeatNow"></span>
    </button>
    <button type="button" id="liveBeatCut" aria-label="비트만 정지">■ 비트 정지</button>`;
  const old = id("studioAndroidSfxBar");
  if (old) old.replaceWith(group);
  else dock.insertBefore(group, dock.querySelector(".quick-fx"));
  const sheet = document.createElement("section");
  sheet.id = "liveBeatSheet";
  sheet.hidden = true;
  sheet.setAttribute("role", "region");
  sheet.setAttribute("aria-label", "라이브 비트");
  sheet.innerHTML = `
    <div class="lb-head">
      <strong>라이브 비트</strong>
      <span id="liveBeatInfo" aria-live="polite"></span>
      <label>비트 음량 <input id="liveBeatVol" type="range" min="0" max="2" step="0.01" aria-label="비트 음량">
        <output for="liveBeatVol" id="liveBeatLevel"></output></label>
      <button type="button" id="liveBeatClose">닫기 ×</button>
    </div>
    <div class="lb-pads">
      ${BEAT_PATTERNS.map((p,i) => `<button type="button" style="--tone:${p.color}" data-pattern="${i}" title="${p.hint}">
        <small>0${i+1}</small>${p.short}</button>`).join("")}
      <button type="button" id="liveBeatBuild" class="lb-hold">빌드업 <small>떼면 드롭</small></button>
    </div>
    <div class="lb-tools">
      <button type="button" id="liveBeatFill">필인 <small>1마디</small></button>
      <button type="button" id="liveBeatBreak" class="lb-hold">브레이크 <small>누르는 동안</small></button>
      <button type="button" id="liveBeatIntensity">강도</button>
      <button type="button" id="liveBeatStop">■ 비트만 정지</button>
    </div>`;
  document.body.append(sheet);
  document.body.classList.add("has-live-beat-panel");
  const trigger = id("liveBeatOpen"), slider = id("liveBeatVol");
  const pads = [...sheet.querySelectorAll("[data-pattern]")];
  const build = id("liveBeatBuild"), brk = id("liveBeatBreak");
  const pressed = (el, value) => el.setAttribute("aria-pressed", String(value));
  let timer, held;

  function sync(s = beats.getState()) {
    const active = s.playing || s.buildupActive;
    const name = s.buildupActive ? "빌드업" : s.breakActive ? "브레이크" : s.patternShort;
    const vol = Math.round(s.volume * 100) + "%";
    group.classList.toggle("lb-on", active);
    id("liveBeatNow").textContent = active ? name + " · " + vol : vol;
    id("liveBeatCut").disabled = !active;
    id("liveBeatLevel").textContent = vol;
    if (slider.valueAsNumber !== s.volume) slider.value = s.volume;
    slider.setAttribute("aria-valuetext",vol);
    for (const [i, btn] of pads.entries()) {
      pressed(btn, s.playing && s.patternIndex === i);
      btn.classList.toggle("lb-next", s.pendingPatternId === BEAT_PATTERNS[i].id);
    }
    pressed(build, s.buildupActive);
    pressed(brk, s.breakActive);
    brk.disabled = id("liveBeatFill").disabled = !s.playing;
    id("liveBeatIntensity").textContent = s.intensity === "hook" ? "강도 · 강하게" : "강도 · 가볍게";
    const status = id("liveBeatInfo");
    const label = active ? name + " · " + s.bpm + " BPM" : "패드를 눌러 시작";
    if (status.textContent !== label) status.textContent = label;
    if (active && !sheet.hidden && !timer) timer = setInterval(() => syncTempo(), 500);
    if ((!active || sheet.hidden) && timer) { clearInterval(timer); timer = null; }
  }
  let lastBpm;
  function syncTempo() {
    if (lastBpm !== beats.bpm) { lastBpm = beats.bpm; sync(); }
  }
  function release(drop) {
    if (!held) return;
    const { el } = held;
    held = null;
    if (el === brk) beats.setBreak(false);
    else if (beats.buildupActive) {
      if (drop) beats.releaseBuildup();
      else beats.stop(); // A cancelled touch must never fire a surprise drop.
    }
  }
  function show(open) {
    if (!open) release(false);
    sheet.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
    sync();
  }
  function hold(el, start) {
    el.addEventListener("pointerdown", e => {
      if (held || e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      held = { el, key:e.pointerId };
      start();
    });
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) {
      el.addEventListener(event, e => {
        if (held?.key === e.pointerId) release(event === "pointerup");
      });
    }
    el.addEventListener("keydown", e => {
      if (e.code !== "Space" && e.code !== "Enter") return;
      e.preventDefault();
      e.stopPropagation();
      if (!held && !e.repeat) { held = { el, key:e.code }; start(); }
    });
    el.addEventListener("keyup", e => { if (held?.key === e.code) release(true); });
    el.addEventListener("blur", () => { if (held?.el === el && typeof held.key === "string") release(false); });
    el.addEventListener("contextmenu", e => e.preventDefault());
  }
  hold(build, () => beats.startBuildup());
  hold(brk, () => beats.setBreak(true));
  window.addEventListener("blur", () => release(false));
  document.addEventListener("visibilitychange", () => { if (document.hidden) release(false); });
  trigger.addEventListener("click", () => show(sheet.hidden));
  id("liveBeatClose").addEventListener("click", () => show(false));
  document.querySelectorAll(".mode-btn, #btnAndroidSfxPopup, #btnAndroidToastPopup").forEach(btn =>
    btn.addEventListener("click", () => { if (!sheet.hidden) show(false); }));
  for (const [i, btn] of pads.entries()) btn.addEventListener("click", () => beats.selectPattern(i));
  for (const key of ["liveBeatCut", "liveBeatStop"]) {
    id(key).addEventListener("click", () => { held = null; beats.stop(); });
  }
  id("liveBeatFill").addEventListener("click", () => beats.triggerOneBarFill());
  id("liveBeatIntensity").addEventListener("click", () => beats.toggleIntensity());
  // Use the studio's existing level control so MIDI, UI and saved volume agree.
  for (const event of ["input", "change"]) slider.addEventListener(event, () => {
    const peer = id("beatLevel");
    if (!peer) return beats.setVolume(slider.valueAsNumber);
    peer.value = slider.value;
    peer.dispatchEvent(new Event(event));
  });
  engine.on("beatStateChanged", sync);
  sync();
}
