// One embedded player. The other channel may hold a genuine local track.
// Keep queue metadata only. Never open another iframe just to prepare a song.
export function createVideoNext({engine, state, v, player, extract, toast, ready, revision, follow}) {
  const other = () => engine.getDeck(v.deck === "A" ? "B" : "A");
  const enabled = () => !!state.autoNext.enabled;
  let session = null, ticket = 0;
  function cancel() { ticket++; }
  function reset() {
    cancel();
    session?.controller.abort();
    session = null;
  }
  function itemsOf(items) {
    const seen = new Set(), out = [];
    for (const item of items || []) {
      const videoId = extract(item);
      if (!videoId || seen.has(videoId)) continue;
      seen.add(videoId);
      out.push({videoId, title:String(item.title || "YouTube · "+videoId), duration:Number(item.duration)||0});
    }
    return out;
  }
  async function query(q, sessionSignal) {
    const ctl = new AbortController();
    const abort = () => ctl.abort();
    if (sessionSignal.aborted) return [];
    sessionSignal.addEventListener("abort",abort,{once:true});
    const timer = setTimeout(abort,8000);
    try {
      const res = await fetch("/api/online/"+q,{signal:ctl.signal});
      return res.ok ? itemsOf((await res.json()).items) : [];
    } catch { return []; }
    finally { clearTimeout(timer);sessionSignal.removeEventListener("abort",abort); }
  }
  function opened(item, continuation) {
    reset();
    const id = v.videoId;
    const items = continuation?.items || itemsOf(state.onlineResults);
    const inList = items.some(t=>t.videoId===id);
    session = {id, items:inList ? items : [], list:item.listId, controller:new AbortController(),
      blocked:continuation?.blocked || new Set(), attempts:continuation?.attempts || 0,
      automatic:!!continuation, started:false, ended:false, armed:false, waiting:null};
    selectRow();
    sync();
  }
  function selectRow() {
    const idx = state.onlineResults.findIndex(t=>extract(t)===v.videoId);
    if (idx<0) return;
    state.onlineSelectedIndex = idx;
    const parent = document.getElementById("onlineResultsList");
    const row = parent?.children[idx];
    if (!row?.classList.contains("online-item")) return;
    parent.querySelector(".selected")?.classList.remove("selected");
    row.classList.add("selected");
    if (parent.offsetWidth) row.scrollIntoView({block:"nearest"});
  }
  async function resolveQueue(s) {
    const signal = s.controller.signal;
    if (s.list && /^[A-Za-z0-9_-]{10,90}$/.test(s.list)) {
      const rows = await query("playlist?list="+s.list,signal);
      if (signal.aborted || s!==session) return;
      if (rows.length>1 && rows.some(t=>t.videoId===s.id)) s.items=rows;
    }
    if (signal.aborted || s.items.length>1 || s!==session || !enabled()) return;
    // A standalone Chrome link has no next index. Use the app's public
    // search (never a previous, unrelated results page or account history).
    let title = v.title;
    if (!title || title.includes(s.id) || title==="YouTube") {
      const [meta] = await query("search?q="+encodeURIComponent("https://www.youtube.com/watch?v="+s.id),signal);
      if (signal.aborted || s!==session || !enabled()) return;
      title = meta?.title || v.title;
    }
    if (!title || title.includes(s.id) || title==="YouTube") return;
    const term = title.replace(/https?:\/\/\S+/gi,"").replace(/[\[\(][^\]\)]{1,45}[\]\)]/g," ").replace(/\s+/g," ").trim().slice(0,80) || title.slice(0,80);
    const rows = await query("search?q="+encodeURIComponent(term),signal);
    if (signal.aborted || s!==session) return;
    s.items=[{videoId:s.id,title},...rows.filter(t=>t.videoId!==s.id)];
  }
  function prepared(d) {
    return !d.isPlaying && !d._cuePreviewing && !d.slip.hand && !!(d.buffer || d.mix) &&
      !state.deckAlreadyPlayed[d.id] && d.duration>0 && d.offset<d.duration-.1;
  }
  function available(s) {
    const i=s.items.findIndex(t=>t.videoId===s.id);
    if(i<0) return [];
    const shuffle=state.autoNext.order==="shuffle";
    const list=s.items.slice(i+1);
    if (shuffle || state.autoNext.loopList) list.push(...s.items.slice(0,i));
    return list.filter(t=>!s.blocked.has(t.videoId));
  }
  function sync() {
    const s=session;
    if (!s || !v.open) return;
    const d=other(), on=enabled();
    const b=document.getElementById("lvAuto");
    if (!on) {
      cancel();
      if (s.waiting && s.pending) {
        s.controller.abort();s.controller=new AbortController();s.waiting=null;s.pending=false;
      }
    } else if (!s.waiting && !v.error) {
      s.pending=true;
      const controller=s.controller;
      s.waiting=resolveQueue(s).finally(()=>{
        if (s===session && s.controller===controller) {s.pending=false;sync();}
      });
    }
    const toLocal = !d.isPlaying && prepared(d);
    const next = !on ? "자동 OFF" : toLocal ? "자동 → "+d.id :
      d.isPlaying && !v.playing && !s.ended ? (s.started || s.cancelled || v.error ? "자동 대기" : "자동 → YT") :
      available(s).length ? "자동 → YT" : s.pending ? "자동 준비" : "자동 끝";
    if (b && b.textContent!==next) {
      b.textContent=next;
      b.setAttribute("aria-pressed",String(on));
    }
    return next;
  }
  function started(){
    if (!session) return;
    session.armed=true;session.ended=false;session.cancelled=false;session.started=true;session.attempts=0;
  }
  function paused(explicit=true) {
    cancel();
    if (session) {
      session.armed=false;
      if (explicit) {session.ended=false;session.cancelled=true;}
    }
  }
  function canAdvance() {
    return !!session && v.open && enabled() && !document.hidden && ready() && !engine.autoMixActive;
  }
  function moveTo(id) {
    engine.glideCrossfaderTo(id==="A"?0:1,.25);
  }
  async function advance(s,fromLocal) {
    const seq=++ticket, rev=revision();
    const valid=()=>s===session && seq===ticket && rev===revision() && canAdvance() &&
      v.videoId===s.id && !v.playing && !other().isPlaying;
    if (!valid()) return;
    sync();
    await s.waiting;
    if (!valid()) return;
    const pool=available(s);
    const item=state.autoNext.order==="shuffle" ? pool[Math.floor(Math.random()*pool.length)] : pool[0];
    if(!item) { toast("유튜브 다음 곡이 없습니다. 다른 곡을 선택해 주세요."); return; }
    const id=v.deck;
    if (player().open(item,id,true,{items:s.items,blocked:s.blocked,attempts:s.attempts})) {
      if (fromLocal) moveTo(id);
      toast("자동넘김 · "+id+" · "+item.title);
    }
  }
  function ended(){
    const s=session;
    if (!s?.armed || s.ended) return;
    s.armed=false;s.ended=true;
    if (!canAdvance()) return;
    const d=other();
    if (d.isPlaying) return;
    if (prepared(d)) {
      d.play(false);
      if (d.isPlaying) {
        moveTo(d.id);
        follow(d.track);
        toast("자동넘김 · "+d.id+" · "+(d.track?.title||"준비한 곡"));
        sync();
        return;
      }
    }
    void advance(s,false);
  }
  function localEnded(id) {
    if (!canAdvance() || id===v.deck || v.playing || other().isPlaying) return;
    // Never restart a manually paused video or replay the completed one.
    if (session.ended) {void advance(session,true);return;}
    if (!session.started && !session.cancelled && !v.error) {
      player().play();
      moveTo(v.deck);
    }
  }
  function failed(code) {
    const s=session;
    if (!s?.automatic || s.started || ![100,101,150].includes(Number(code)) || !canAdvance()) return;
    s.blocked.add(s.id);
    if (++s.attempts>=3 || !available(s).length) {toast("재생 가능한 다음 영상을 골라 주세요.");return;}
    void advance(s,false);
  }
  return {opened,reset,started,paused,ended,localEnded,failed,sync,cancel};
}
