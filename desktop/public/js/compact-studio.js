// Android studio only. Keep existing action bindings and the studio/solo view switch.
export function installCompactStudio({state, engine, selectStudioRow, openQuickAssignRowPopover, isTrackFavorited,triggerQuickSlot,saveSettingsToServer}) {
  const byId = id=>document.getElementById(id);
  const body=document.body;
  if (!state.isAndroid || byId("compactStrip")) return;

  const strip = document.createElement("div");
  strip.id="compactStrip";
  strip.innerHTML = '<div class="cs-brand" role="button" tabindex="0" title="아이디어팩토리 믹싱 스튜디오 정보" aria-label="아이디어팩토리 믹싱 스튜디오 정보" style="cursor:pointer"><span class="if-mark"><img src="/icons/app-icon-128.png" alt=""></span><strong>아이디어팩토리 믹싱 스튜디오</strong><span id="csStatus"></span></div>'+
    '<div class="cs-main"><button id="csTools" type="button" aria-controls="csPanel" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18M3 12h18M3 19h18"/></svg>메뉴</button></div>';
  const brand = strip.querySelector(".cs-brand");
  const main = strip.querySelector(".cs-main");
  const menu = strip.querySelector("#csTools");
  const sfx=byId("btnAndroidSfxPopup"), beat=byId("liveBeatOpen"), cut=byId("liveBeatCut");
  const soundDialog=byId("dlgAndroidSfx"), beatPanel=byId("liveBeatSheet");
  const quick=byId("quickTrackBar");
  state.liveSongs=installLiveSongs({state,engine,triggerQuickSlot,saveSettingsToServer});
  const stop=byId("btnPauseAll");
  stop.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v16M16 4v16" stroke-width="4"/></svg>전체 멈춤';
  sfx.setAttribute("aria-controls","dlgAndroidSfx");
  const label = [...beat.childNodes].find(n=>n.nodeType===3 && n.textContent.trim());
  if(label)label.textContent="비트";
  cut.textContent="■ 비트 정지";
  const quickButton = document.createElement("button");
  quickButton.type="button";
  quickButton.id="csQuick";
  quickButton.textContent="퀵송";
  quickButton.setAttribute("aria-controls","csPanel");
  quickButton.setAttribute("aria-expanded","false");
  main.prepend(sfx,quickButton,byId("liveBeatDock"));
  main.append(stop);
  byId("topbar").append(strip);
  const panel=document.createElement("section");
  panel.id="csPanel"; panel.hidden=true;panel.setAttribute("aria-label","스튜디오 메뉴");
  panel.innerHTML='<div class="cs-head"><div class="cs-tabs"></div><button type="button" id="csClose" aria-label="메뉴 닫기">닫기 <span>×</span></button></div><div id="csActions"></div>';
  body.append(panel);
  const tabs=panel.querySelector(".cs-tabs"), grid=byId("csActions");
  const defs=[
    ["행사", [
      ["btnEventTools","행사 모드"],["btnAndroidToastPopup","건배사"],["btnTalkover","MC 멘트"],
      ["btnAutoDj","자동넘김"],["btnSmoothFade","페이드 종료"],["padStop","모든 효과 종료"]
    ]],
    ["퀵송",[]],
    ["선곡",[
      ["btnAndroidQuickYt","유튜브"],["btnAndroidQuickYtMusic","YT 뮤직"],["btnOpenSetlist","세트리스트"],
      ["btnTopExpandBrowser","목록 크게"],["btnRescanLib","음악 새로고침"],["btnLoadLock","재생 잠금"]
    ]],
    ["설정",[
      ["btnQuickReconnectMidi","BT / USB 연결"],["btnConsoleHud","콘솔 HUD"],["btnShiftGuide","SHIFT 안내"],
      ["btnConsoleView","전체 조작"],["btnScratchMode","스크래치"],
      ["csSolo","큰버튼 화면"],["btnOpenSettings","앱 설정"],["btnDeckTips","조작 도움말"]
    ]]
  ];
  const switches = new Set(["btnTalkover","btnAutoDj","btnScratchMode","btnLoadLock","btnShiftGuide"]);
  const cells = [];
  const makeButton = (text)=>{
    const b=document.createElement("button");
    b.type="button";b.textContent=text;
    return b;
  };
  function drawStatus(){
    const status=[state.midiConnected?"콘솔 연결":"폰 단독", engine.talkoverActive?"MC ON":"",state.autoNext.enabled?"자동 ON":""].filter(Boolean).join(" · ");
    const tag=byId("csStatus");
    if(tag.textContent!==status)tag.textContent=status;
    tag.classList.toggle("warn",!!(state.autoNext.enabled||engine.talkoverActive));
    sfx.setAttribute("aria-expanded",String(soundDialog.open));
  }
  function refreshPanel(){
    drawStatus();
    if(panel.hidden)return;
    for(const [id,b,title] of cells){
      const src=byId(id);
      if(switches.has(id)){
        const on=id==="btnAutoDj"?state.autoNext.enabled:id==="btnTalkover"?engine.talkoverActive:
          id==="btnScratchMode"?engine.scratchMode:id==="btnLoadLock"?state.loadLock:state.shiftGuidePinned;
        b.setAttribute("aria-pressed",String(!!on));
        b.lastChild.textContent=on?"ON":"OFF";
      } else if(id==="btnConsoleView"||id==="btnTopExpandBrowser"){
        b.textContent=src.textContent.trim()||title;
      } else if(id==="btnEventTools"||id==="btnConsoleHud"){
        b.textContent=title+(src.getAttribute("aria-expanded")==="true"?" 닫기":"");
      }
    }
  }
  function dismiss(){
    panel.hidden=true;menu.setAttribute("aria-expanded","false");
    quickButton.setAttribute("aria-expanded","false");
  }
  function closePads(){
    if(soundDialog.open)soundDialog.close();
    if(!beatPanel.hidden)byId("liveBeatClose").click();
  }
  function openTab(idx){
    if(idx===1)state.liveSongs.select("toast");
    panel.hidden=false;
    menu.setAttribute("aria-expanded",String(idx!==1));
    quickButton.setAttribute("aria-expanded",String(idx===1));
    for(let i=0;i<tabs.children.length;i++){
      tabs.children[i].setAttribute("aria-pressed",String(i===idx));
      grid.children[i].hidden=i!==idx;
    }
    refreshPanel();
  }
  for(const [idx,[title,commands]] of defs.entries()){
    const tab=makeButton(title);
    tab.addEventListener("click",()=>openTab(idx));
    tabs.append(tab);
    const section=document.createElement("div");
    section.className="cs-grid";
    if(idx===1){
      section.classList.add("cs-songs");
      section.append(quick);
    }
    for(const [id,name] of commands){
      const btn=makeButton(name);
      btn.dataset.link=id;
      if(switches.has(id))btn.append(document.createElement("small"));
      btn.addEventListener("click",()=>{
        const target=id==="csSolo"?document.querySelector('.mode-btn[data-mode="solo"]'):byId(id);
        if(!target)return;
        dismiss();
        target.click();
        refreshPanel();
      });
      section.append(btn);cells.push([id,btn,name]);
    }
    grid.append(section);
  }
  quick.addEventListener("click",e=>{
    if(e.target.closest("#btnOpenQuickManager,#btnOpenToastPopup,#btnQuickBarToggle"))dismiss();
  });
  function toggleTab(button,idx){
    if(button.getAttribute("aria-expanded")==="true")return dismiss();
    closePads();
    openTab(idx);
  }
  menu.addEventListener("click",()=>toggleTab(menu,0));
  quickButton.addEventListener("click",()=>toggleTab(quickButton,1));
  if(brand){
    const openBrand=()=>{dismiss();byId("btnBrandAbout")?.click();};
    brand.addEventListener("click",openBrand);
    brand.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openBrand();}});
  }
  byId("csClose").addEventListener("click",dismiss);
  // Only one lower panel can be open. Opening other controls does not stop the music.
  for(const button of [sfx,beat,stop])button.addEventListener("click",()=>{
    dismiss();
    if(button===stop)closePads();
    drawStatus();
  });
  // Preserve outside dismissal without treating the trigger as an outside tap.
  document.addEventListener("click",e=>{
    if(!e.isTrusted || !soundDialog.open || state.viewMode!=="studio")return;
    const path=e.composedPath();
    if(!path.includes(soundDialog) && !path.includes(sfx))soundDialog.close();
  },true);
  function closeSheet(){
    if(!panel.hidden){dismiss();return true;}
    if(soundDialog.open || !beatPanel.hidden){closePads();return true;}
    return false;
  }
  function topOverlay(){
    if (CSS.supports("selector(:popover-open)")) {
      const pop = document.querySelector("[popover]:popover-open");
      if(pop)return pop;
    }
    return document.querySelector("dialog:modal");
  }
  window.dismissStudioSheet=()=>{
    if(state.viewMode!=="studio")return false;
    const overlay=topOverlay();
    if(overlay){
      if(overlay.hasAttribute("popover"))overlay.hidePopover();
      else if(overlay.requestClose)overlay.requestClose();
      else if(overlay.dispatchEvent(new Event("cancel",{cancelable:true})))overlay.close();
      return true;
    }
    if(closeSheet())return true;
    if(!byId("eventDrawer")?.hidden && byId("btnCloseEventDrawer")){
      byId("btnCloseEventDrawer").click();
      return true;
    }
    return false;
  };
  document.addEventListener("keydown",e=>{
    if(e.key!=="Escape" || topOverlay())return;
    if(closeSheet()){e.preventDefault();e.stopImmediatePropagation();}
  },true);
  document.addEventListener("click",e=>{
    if(panel.hidden || panel.contains(e.target) || strip.contains(e.target))return;
    if(!e.target.closest(".upper-stage,dialog,[popover],#liveVideo"))dismiss();
  });
  // Reuse the original delegated favourite action. Anchor assignment to the visible row menu.
  const more=document.createElement("div");
  more.id="csRow";more.setAttribute("popover","auto");
  const song=document.createElement("strong");
  const assign=makeButton("퀵송에 배정"),fav=makeButton("즐겨찾기"),cue=makeButton("큐시트 추가");
  more.append(song,assign,fav,cue);body.append(more);
  let current=null;
  byId("libraryTbody").addEventListener("click",e=>{
    const anchor=e.target.closest(".cs-row-menu");
    if(!anchor)return;
    e.stopImmediatePropagation();
    const tr=anchor.closest("tr");
    const idx=Number(tr.dataset.idx),item=state.studioRows[idx];
    if(!item || item.isFolder)return;
    selectStudioRow(idx,false);
    current={item,tr,anchor,idx};song.textContent=item.title||item.name;
    fav.textContent=isTrackFavorited(item)?"즐겨찾기 해제":"즐겨찾기 추가";
    const r=anchor.getBoundingClientRect();
    if(!more.matches(":popover-open"))more.showPopover();
    more.style.top=Math.max(6,Math.min(r.y-more.offsetHeight-4,innerHeight-more.offsetHeight-6))+"px";
    more.style.left=Math.max(6,Math.min(r.right-more.offsetWidth,innerWidth-more.offsetWidth-6))+"px";
  },true);
  for(const b of [assign,fav,cue])b.addEventListener("click",()=>{
    more.hidePopover();
    const {item,tr,anchor,idx}=current;
    if(state.studioRows[idx]!==item||Number(tr.dataset.idx)!==idx)return;
    if(b===assign)openQuickAssignRowPopover(item,anchor);
    if(b===fav)tr.querySelector(".row-fav-btn").click();
    if(b===cue)byId("btnAddCuesheet").click();
  });
  const observer=new MutationObserver(drawStatus);
  for(const id of ["btnAutoDj","btnTalkover","btnOpenMidi","dlgAndroidSfx"]){
    observer.observe(byId(id),{attributes:true,attributeFilter:["class","aria-pressed","open"]});
  }
  body.classList.add("compact-studio");
  drawStatus();
}
// Android live controls. Reuse the stored slots, cue points and the existing deck loader.
function installLiveSongs({state,engine,triggerQuickSlot,saveSettingsToServer}){
  const bar = document.getElementById("quickTrackBar");
  const top = document.createElement("div");
  top.className = "cs-quick-controls";
  top.innerHTML = `
    <div class="cs-banks" role="group" aria-label="퀵송 종류">
      <button type="button" id="csCheers" data-bank="toast">건배곡</button>
      <button type="button" id="csFun" data-bank="quick">예능곡</button>
    </div>
    <label class="cs-q-volume" for="csQuickVolume">퀵송 음량
      <input type="range" min="0" max="150" step="1" value="100" id="csQuickVolume" aria-label="퀵송 음량">
      <output id="csQuickPct" for="csQuickVolume">100%</output>
    </label>`;
  bar.prepend(top);
  top.append(document.getElementById("btnQuickDeckTarget"), document.getElementById("btnOpenQuickManager"));
  const toastGrid=document.createElement("div");
  toastGrid.id="csToastSlots";
  toastGrid.setAttribute("role","group");
  toastGrid.setAttribute("aria-label","건배곡 1~8");
  const funGrid=document.getElementById("quickSlotsGrid");
  bar.append(toastGrid);
  const items=[];
  for(let i=0;i<8;i++){
    const b=document.createElement("button");
    b.type="button";
    b.className="cs-cheers-song";
    b.innerHTML='<b>'+(i+1)+'</b><span class="qs-label"></span>';
    b.addEventListener("click",e=>triggerQuickSlot(i,{bank:"toast",fromPanel:true,standby:e.shiftKey}));
    toastGrid.append(b);
    items.push(b);
  }
  function refresh(){
    const a=engine.deckA,b=engine.deckB;
    items.forEach((btn,i)=>{
      const s=state.toastSlots[i], id=s?.track?.id;
      const name = s?.missing ? "파일 없음" : s?.label || s?.track?.title || "빈 슬롯";
      if(btn.lastChild.textContent!==name)btn.lastChild.textContent=name;
      btn.title=name;
      btn.classList.toggle("is-empty",!id || !!s.missing);
      const playing = !!id && ((a.isPlaying&&a.track?.id===id)||(b.isPlaying&&b.track?.id===id));
      btn.classList.toggle("is-playing",playing);
      btn.setAttribute("aria-pressed",String(playing));
    });
  }
  function select(bank){
    bar.dataset.bank=bank;
    for(const b of top.querySelectorAll("[data-bank]"))b.setAttribute("aria-pressed",String(b.dataset.bank===bank));
    toastGrid.hidden=bank!=="toast";
    funGrid.hidden=bank!=="quick";
    refresh();
  }
  for(const b of top.querySelectorAll("[data-bank]"))b.addEventListener("click",()=>select(b.dataset.bank));
  const slider=top.querySelector("#csQuickVolume");
  const pct=top.querySelector("#csQuickPct");
  let edited=false, timer=0;
  function setLevel(level,manual=false){
    if(!Number.isFinite(level) || (edited&&!manual))return;
    const n=Math.round(Math.max(0,Math.min(1.5,level))*100);
    state.quickLevel=n/100;
    slider.value=String(n);
    pct.textContent=n+"%";
    slider.setAttribute("aria-valuetext",pct.textContent);
    for(const deck of [engine.deckA,engine.deckB])deck.setQuickVolume(state.quickLevel);
  }
  function flush(){
    if(!timer)return;
    clearTimeout(timer);timer=0;
    saveSettingsToServer({quickSongVolume:state.quickLevel});
  }
  slider.addEventListener("input",()=>{
    edited=true;
    setLevel(slider.valueAsNumber/100,true);
    clearTimeout(timer);
    timer=setTimeout(flush,280);
  });
  slider.addEventListener("change",flush);
  document.addEventListener("visibilitychange",()=>{if(document.hidden)flush();});
  setLevel(1);
  select("toast");
  return {select,refresh,setLevel};
}

// Optional per-track gain calibration table (kept empty in public edition; tracks use automatic deck gain).
const quickProfiles = [];
export function calibrateQuickSong(deck,track,level){
  const filename=String(track.name || "").normalize("NFC");
  const profile=quickProfiles.find(p=>p.size===Number(track.size)&&p.name.normalize("NFC")===filename);
  deck.setQuickSong(profile ?? null, level ?? 1);
}
