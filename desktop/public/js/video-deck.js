// Android's embedded YouTube player owns a single mixer channel.
// Keep the iframe outside the search panels: moving a loaded iframe reloads it.
export function createVideoDeck({engine, video:v, extract, changed, toast, guard, prepare, next}) {
  const $ = key => document.getElementById(key);
  const origin = "https://www.youtube.com";
  const owns = id => v.open && v.deck === id;
  const now = () => performance.now();
  let retry, timeout, fadeTimer, seekPending = null, generation = 0;
  const card = document.createElement("section");
  card.id="liveVideo"; card.hidden=true;
  card.innerHTML='<div class="lv-screen"></div><div class="lv-tools"><strong id="lvStatus"></strong><button type="button" id="lvToggle">재생</button><button type="button" id="lvCue">CUE</button><button type="button" id="lvAuto" aria-label="자동넘김" aria-pressed="false">자동 OFF</button><button type="button" id="lvExit">닫기</button></div>';
  document.body.append(card);
  const strip = document.createElement("div");
  strip.className="lv-strip";
  strip.innerHTML='<button type="button" data-jump="-10">−10초</button><input id="lvSeek" type="range" min="0" step="0.1" value="0" aria-label="유튜브 재생 위치"><button type="button" data-jump="10">+10초</button><button type="button" id="lvStart">처음</button>';
  const seekBar=strip.querySelector("#lvSeek");
  const screen=card.querySelector(".lv-screen");
  let frame, held=false;
  let hotCues=Array(8).fill(null);
  function post(message) {
    if(v.open && frame?.contentWindow) frame.contentWindow.postMessage(JSON.stringify(message),origin);
  }
  const cmd = (func,...args) => post({event:"command",func,args,id:generation,channel:"widget"});
  function handshake(){
    if (!v.open || v.ready) return;
    post({event:"listening",id:generation,channel:"widget"});
    for (const k of ["onReady","onError","onStateChange","onAutoplayBlocked"]) cmd("addEventListener",k);
  }
  function volume(force=false) {
    if(!v.open || !v.ready) return;
    const d=engine.getDeck(v.deck), x=Math.max(0,Math.min(1,(engine.crossfader-.025)/.95));
    const a=v.deck==="A";
    const k=engine.crossfaderCurve==="linear" ? (a?1-x:x) :
      engine.crossfaderCurve==="cut" ? Math.min(1,(a?1-x:x)/.08) :
      a?Math.cos(x*Math.PI/2):Math.sin(x*Math.PI/2);
    const talk=engine.talkoverActive ? 10**(engine.talkoverDb/20) : 1;
    const level=Math.min(100,Math.max(0,Math.round(100*k*d.volume*engine.masterVolume*talk*v.fade)));
    if(force || level!==v.level){v.level=level;cmd("setVolume",level);}
    const text=v.deck+" · "+(v.error || (v.playing && level===0 ? "무음" : level+"%"));
    if ($("lvStatus").textContent !== text) $("lvStatus").textContent=text;
  }
  function refresh(){
    if(v.open){
      $("lvToggle").textContent=v.playing ? "일시정지" : "재생";
      $("lvStatus").textContent=v.deck+" · "+(v.error || (v.ready ? (v.playing && !v.level ? "무음" : v.level+"%") : "연결 중"));
      seekBar.disabled=!(v.duration>0);
      seekBar.max=v.duration||1;
      if(!held) seekBar.value=v.currentTime;
    }
    changed();
  }
  function stopFade(){
    clearInterval(fadeTimer);
    fadeTimer=null; v.fade=1;
  }
  function pause(){
    if(!v.open) return;
    stopFade();
    v.playing=false; v.intent="pause"; v.intentTime=now();
    next.paused();
    cmd("pauseVideo"); refresh();
  }
  function play(){
    if(!v.open) return;
    if(v.error) {open({videoId:v.videoId,title:v.title},v.deck,true);return;}
    next.cancel();
    stopFade(); v.playing=true; v.intent="play";v.intentTime=now();
    if(v.ready){volume(true);cmd("playVideo");}
    refresh();
  }
  function toggle(){if(v.playing)pause();else play();}
  function seek(time){
    if(!v.open) return;
    next.cancel();
    const t=Math.max(0,Math.min(v.duration||Infinity,time));
    v.currentTime=t;
    if(!v.ready)seekPending=t;
    else {
      cmd("seekTo",t,true);
      if(!v.playing)pause();
    }
    refresh();
  }
  function cue(){ pause(); seek(v.cue||0); }
  function hotCue(index,clear=false){
    if(!v.open || !Number.isInteger(index)||index<0||index>7)return;
    if(clear)hotCues[index]=null;
    else if(hotCues[index]==null)hotCues[index]=v.currentTime;
    else seek(hotCues[index]);
    toast("YouTube "+v.deck+" · CUE "+(index+1)+(clear?" 삭제":" · "+Math.floor(hotCues[index])+"초"));
    refresh();
  }
  function setCue(){v.cue=v.currentTime; toast("YouTube CUE 저장 · "+Math.floor(v.cue)+"초");}
  function fade(){
    if(!v.playing)return;
    stopFade(); const start=now();
    fadeTimer=setInterval(()=>{
      v.fade=Math.max(0,1-(now()-start)/2500);
      volume();
      if(v.fade<=0)pause();
    },45);
  }
  function clearTimers(){clearTimeout(timeout);clearInterval(retry);stopFade();}
  function close(){
    if(!v.open)return;
    next.reset();
    clearTimers();
    cmd("pauseVideo");frame.remove();frame=null;card.hidden=true;
    $("deckPanel"+v.deck)?.classList.remove("lv-owner");
    strip.remove();delete document.body.dataset.videoDeck;
    Object.assign(v,{open:false,playing:false,videoId:"",title:"",deck:null,currentTime:0,duration:0,ready:false,intent:null,error:""});
    seekPending=null; held=false;refresh();
  }
  function fail(code){
    clearTimers();cmd("pauseVideo");v.playing=false;v.ready=false;
    v.intent="pause";v.error="오류";refresh();
    next.failed(code);
    toast(code===101||code===150?"영상 소유자가 앱 내 재생을 제한했습니다. 다른 영상을 선택하세요.":
      code===153?"YouTube에서 앱의 재생 출처를 확인하지 못했습니다.":"YouTube 연결 실패 · 재생으로 다시 시도하세요 ("+code+")");
  }
  function open(item,id,autoplay=false,continuation=null){
    const vid=extract(item);
    if(!vid){toast("재생할 YouTube 영상 링크를 확인해 주세요.");return false;}
    const side=id==="A"||id==="B"?id:v.open?v.deck:
      engine.deckA.isPlaying ? "B":engine.deckB.isPlaying ? "A":engine.crossfader>.5?"B":"A";
    if(!guard(side) || (v.open && v.playing && v.deck!==side && !guard(v.deck)))return false;
    close(); prepare(side);
    generation++;hotCues=Array(8).fill(null);
    Object.assign(v,{open:true,deck:side,videoId:vid,title:item.title||"YouTube",playing:autoplay,
      intent:autoplay?"play":"pause",intentTime:now(),currentTime:0,duration:Number(item.duration)||0,cue:0,level:-1,fade:1,error:"",ready:false});
    document.body.dataset.videoDeck=side;
    const panel=$("deckPanel"+side);
    panel.classList.add("lv-owner");panel.querySelector(".deck-waveform-area").append(strip);
    frame=document.createElement("iframe");
    frame.title="YouTube "+side;frame.allow="autoplay; encrypted-media; picture-in-picture; fullscreen";
    frame.allowFullscreen=true;frame.referrerPolicy="strict-origin-when-cross-origin";
    frame.addEventListener("load",handshake);
    frame.src=origin+"/embed/"+vid+"?playsinline=1&autoplay=0&enablejsapi=1&rel=0&origin="+encodeURIComponent(location.origin);
    card.hidden=false; screen.replaceChildren(frame);
    retry=setInterval(handshake,450);
    timeout=setTimeout(()=>{if(!v.ready)fail("연결 시간 초과")},16000);
    next.opened(item,continuation);
    refresh();return true;
  }
  window.addEventListener("message",event=>{
    if(!v.open || v.error || event.origin!==origin || event.source!==frame?.contentWindow)return;
    let m=event.data;
    if(typeof m==="string"){try{m=JSON.parse(m);}catch{return;}}
    if(!m || typeof m!=="object")return;
    if(m.event==="onError"){fail(Number(m.info));return;}
    if(m.event==="onAutoplayBlocked"){pause();toast("유튜브 영상의 재생 버튼을 눌러주세요.");return;}
    const data=m.event==="infoDelivery"||m.event==="initialDelivery"?m.info:null;
    if(data?.videoData?.video_id && data.videoData.video_id!==v.videoId)return;
    if (data?.videoData?.video_id === v.videoId && typeof data.videoData.title==="string"
        && data.videoData.title.trim() && v.title!==data.videoData.title.trim()) {
      v.title=data.videoData.title.trim();
      changed();
    }
    if(!v.ready && (m.event==="onReady"||m.event==="initialDelivery"||Number.isFinite(data?.playerState))){
      v.ready=true;clearInterval(retry);clearTimeout(timeout);v.intentTime=now();
      volume(true);
      if(seekPending!==null){cmd("seekTo",seekPending,true);seekPending=null;}
      cmd(v.playing?"playVideo":"pauseVideo");
      refresh();
    }
    if(!v.ready)return;
    const st=m.event==="onStateChange"?m.info:data?.playerState;
    if(st===1||st===2||st===0){
      if(st===1 && v.intent==="pause" && now()-v.intentTime<1200)cmd("pauseVideo");
      else if(!(st!==1 && v.intent==="play" && now()-v.intentTime<1200)){
        const wasPlaying=v.playing;
        v.playing=st===1;v.intent=null;
        if(st===1)next.started();
        else if(st===0)next.ended();
        else if(wasPlaying)next.paused(false);
        if(v.playing && !fadeTimer)volume();
        if(!v.playing)stopFade();
      }
    }
    if(Number.isFinite(data?.currentTime))v.currentTime=data.currentTime;
    if(data?.duration>0 && Number.isFinite(data.duration))v.duration=data.duration;
    if(Number.isFinite(data?.volume)&&Math.abs(v.level-data.volume)>1 && !fadeTimer)volume(true);
    if(Number.isFinite(st)||Number.isFinite(data?.currentTime))refresh();
  });
  function snapshot(s){
    if(!v.open)return s;
    const key="deck"+v.deck;
    return {...s,[key]:{...s[key],hotCues,loaded:true,title:"YT · "+v.title,artist:"YouTube",isPlaying:v.playing,
      currentTime:v.currentTime,duration:v.duration,bpm:0,hasVideo:false,thumbnail:null,syncActive:false}};
  }
  engine.on("stateChanged",()=>{if(!v.open)return;
    // A local cue, quick song or controller hot cue must never start behind the video.
    if(engine.getDeck(v.deck).isPlaying)close();else volume();
  });
  engine.on("talkoverChanged",()=>volume());
  engine.on("deckLoaded",({deckId})=>{if(owns(deckId))close();});
  $("lvAuto").onclick=()=>$("btnAutoDj").click();
  $("lvToggle").onclick=toggle;
  $("lvExit").onclick=close;
  $("lvCue").onclick=cue;
  strip.querySelector("#lvStart").onclick=()=>seek(0);
  seekBar.oninput=e=>{held=true;};
  seekBar.onchange=e=>{held=false;seek(e.target.valueAsNumber);};
  seekBar.onpointercancel=()=>{held=false;};
  strip.querySelectorAll("[data-jump]").forEach(b=>b.onclick=()=>seek(v.currentTime+Number(b.dataset.jump)));
  for(const id of ["A","B"]) {
    const cueBtn=$("btnCue"+id);
    cueBtn.addEventListener("pointerdown",e=>{
      if(!owns(id))return;
      e.preventDefault(); e.stopImmediatePropagation();
      if(v.playing)cue();else setCue();
    },true);
    for(const type of ["pointerup","pointerleave"])cueBtn.addEventListener(type,e=>{if(owns(id))e.stopImmediatePropagation()},true);
  }
  document.addEventListener("visibilitychange",()=>{if(document.hidden && v.open)pause();});
  return {open,close,owns,snapshot,cue,hotCue,seek,pause,play,toggle,fade};
}