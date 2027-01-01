// Ultra-Lightweight Pro 2-Deck Web Audio DJ Engine (v2)
// Optimized for low-spec laptops, iPhones, and Android devices:
// - Lazy FX connection (0% CPU for disabled Reverb/Flanger/Echo/Gate)
// - Fast (<30ms) BPM + Beatgrid Downbeat Phase Analysis
// - Easy Beatmatching: Phase-locked Beat Sync, Quantize, Beat Jump, Visual Phase Offset Meter
// - Full 8-FX Performance Rack (Echo, Reverb, Flanger, Gate, HPF Sweep, LPF Dive, 1/4 Roll, Vinyl Brake)
// - Smart Bass-Swap Auto-Transition, Split Mono Headphone PFL option, 8-slot Sampler, Mix Recorder

import { SlipFX } from "./slip-fx.js";

// Long Layer III mixes can occupy over 1 GiB when fully decoded. Keep the
// compressed Blob, stream it through the same mixer, and decode small windows
// for the waveform, hot cues and vinyl. An index handles both CBR and VBR.
function indexLongMP3(data, meta) {
  if (data.byteLength < 256 * 1024 || !(/\.mp3$/i.test(meta?.name) || /^mp3$/i.test(meta?.ext))) return null;
  const bytes = new Uint8Array(data);
  const v1 = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320];
  const v2 = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
  const rates=[44100,48000,32000];
  let pos = 0, frameSec = 0, bad = 0;
  if (bytes[0]===73 && bytes[1]===68 && bytes[2]===51)
    pos = 10 + (bytes[6]<<21) + (bytes[7]<<14) + (bytes[8]<<7) + bytes[9];
  const frames = [];
  while (pos+4 <= bytes.length) {
    const h=bytes[pos+1], v=(h>>3)&3, info=bytes[pos+2], srIndex=(info>>2)&3;
    const rate=rates[srIndex] / (v===3?1:v===2?2:4);
    const kbps=(v===3?v1:v2)[info>>4];
    const n=Math.floor((v===3?144000:72000)*kbps/rate)+((info>>1)&1);
    const dt=(v===3?1152:576)/rate;
    if (bytes[pos]!==255 || (h&230)!==226 || v===1 || !n || n<24 || (frameSec && dt!==frameSec)) {
      if (++bad > 65536) break;
      pos++;
      continue;
    }
    if (pos+n>bytes.length) break;
    if (!frameSec && (bytes[pos+n]!==255 || (bytes[pos+n+1]&254)!==(h&254))) { pos++; continue; }
    frameSec=dt;
    frames.push(pos);
    pos+=n;
  }
  const seconds=frames.length*frameSec;
  if (seconds < 90 || pos < bytes.length*.97) return null;
  // Keep the existing long-mix grid and cue convention. Ordinary MP3s
  // instead use exactly the same analysis positions as full PCM tracks.
  const song=seconds<480;
  const first=frames[0], mpeg1=((bytes[first+1]>>3)&3)===3;
  const samples=mpeg1?1152:576, rate=Math.round(samples/frameSec);
  let tail=0;
  if (song) {
    const mono=(bytes[first+3]>>6)===3;
    const tag=first+4+(mpeg1 ? (mono?17:32) : (mono?9:17));
    const word=i=>String.fromCharCode(bytes[i],bytes[i+1],bytes[i+2],bytes[i+3]);
    if (word(tag)==="Xing" || word(tag)==="Info") {
      const flags=bytes[tag+7];
      const enc=tag+8+(flags&1?4:0)+(flags&2?4:0)+(flags&4?100:0)+(flags&8?4:0);
      if (enc+24<=frames[1] && ["LAME","Lavc","Lavf"].includes(word(enc))) {
        // The decoder skips 529 synthesis samples at the front. Only
        // padding beyond that is removed at the end of a gapless file.
        tail=Math.max(0,((bytes[enc+22]&15)*256+bytes[enc+23])-529);
      }
    }
  }
  return {frames:Uint32Array.from(frames), frameSec, song, samples, rate, tail};
}

// Keep only analysis and completed overview data, never a deck or PCM.
// A renamed or replaced file cannot inherit another track's timing.
const recentAnalysis = new Map();
async function analysisId(data, rate) {
  if (!globalThis.crypto?.subtle || data.byteLength > 20*1024*1024) return null;
  try {
    const digest=await crypto.subtle.digest("SHA-256", data);
    return rate+":"+new Uint32Array(digest).join("-");
  } catch { return null; }
}

class LongMix {
  constructor(ctx, data, index) {
    Object.assign(this,index);
    this.ctx = ctx;
    this.blob = new Blob([data], {type:"audio/mpeg"});
    this.url = URL.createObjectURL(this.blob);
    this.audio = new Audio();
    this.audio.preload = "auto";
    this.audio.preservesPitch = false;
    this.sampleRate = ctx.sampleRate;
    this.pieces = new Map();
    this.stride = this.song ? 12 : 20;
    this.idReady = this.song ? analysisId(data,ctx.sampleRate) : null;
    this.trim = 0;
    this.peakScale = 2.2;
    this.epoch = this.sequence = 0;
  }
  async init() {
    const a=this.audio;
    const ready=new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>finish(false),9000);
      const finish=ok=>{
        clearTimeout(timeout);
        this.cancelReady=null;
        a.onloadedmetadata=a.oncanplay=a.onerror=null;
        if(ok) resolve(); else reject(new Error("MP3 파일을 읽을 수 없습니다."));
      };
      this.cancelReady=()=>finish(false);
      const playable=()=>finish(Number.isFinite(a.duration) && a.duration>0);
      if (this.song) a.oncanplay=playable;
      else a.onloadedmetadata=playable;
      a.onerror=()=>finish(false);
      a.src=this.url;
    });
    const [first]=await Promise.all([this.decodePiece(0),ready]);
    const frameDur=this.frames.length*this.frameSec;
    this.duration=this.song ? a.duration : Math.min(a.duration, frameDur + 1);
    this.length=Math.floor(this.duration*this.sampleRate);
    if (this.song) {
      // The browser duration can be a bitrate estimate. Count complete
      // frames and measure the decoder's actual leading trim in the first
      // slice. The resulting absolute sample clock also follows VBR songs.
      const played=Math.ceil(first.buf.length*this.rate/this.sampleRate);
      this.trim=first.endFrame*this.samples-played;
      const n=this.frames.length*this.samples-this.trim-this.tail;
      this.songLength=Math.floor(n*this.sampleRate/this.rate);
      if (this.trim < -2 || this.trim > this.rate*.4 ||
          Math.abs(this.duration-this.songLength/this.sampleRate)>Math.max(2,this.duration*.02))
        throw new Error("MP3 길이를 확인하지 못했습니다.");
    }
    this.analysisKey=await this.idReady;
    this.numberOfChannels=first.buf.numberOfChannels;
    this.count=Math.ceil(this.duration/this.stride);
    this.peaks=new Float32Array(Math.min(120000,Math.ceil(this.duration*35))*3);
    this.done=new Set();
    this.remember(first);
    this.draw(first);
    return first.buf;
  }
  async decodePiece(k) {
    const start=Math.max(0,Math.floor((k*this.stride-3)/this.frameSec));
    const end=Math.ceil(((k+1)*this.stride+3)/this.frameSec);
    return this.decodeFrames(k,start,end);
  }
  async decodeFrames(k,start,end) {
    const s=Math.max(0,Math.min(this.frames.length-1,start));
    const e=Math.max(s+1,Math.min(this.frames.length,end));
    const byteStart=this.frames[s];
    const byteEnd=e<this.frames.length ? this.frames[e] : this.blob.size;
    const part=await this.blob.slice(byteStart,byteEnd).arrayBuffer();
    if (this.closed) throw new Error("취소");
    const buf=await this.ctx.decodeAudioData(part);
    if (this.closed) throw new Error("취소");
    const at=s ? s*this.frameSec-this.trim/this.rate : 0;
    return { k, buf, at, endFrame:e };
  }
  async sampleGain() {
    // Small snippets spread across the same middle 60% as computeAutoGain.
    // Discard the first frames of every snippet to refill the bit reservoir.
    const fragments=[], count=24, lead=Math.ceil(.12/this.frameSec);
    const span=lead+Math.ceil(.24/this.frameSec);
    for(let i=0;i<count;i++){
      const center=Math.round(this.frames.length*(.2+.6*(i+.5)/count));
      const k=center-lead-Math.floor((span-lead)/2);
      fragments.push(this.blob.slice(this.frames[k],this.frames[k+span]));
    }
    const data=await new Blob(fragments).arrayBuffer();
    if (this.closed) return null;
    const buf=await this.ctx.decodeAudioData(data), ch=buf.getChannelData(0);
    const frame=this.frameSec*buf.sampleRate;
    if (Math.abs(ch.length-frame*count*span)>frame*2) return null;
    let ss=0,n=0;
    for (let i=0;i<count;i++) {
      const end=Math.floor(((i+1)*span-.25)*frame);
      for(let j=Math.round((i*span+lead)*frame);j<end;j+=15){
        ss+=ch[j]*ch[j]; n++;
      }
    }
    const rms=Math.sqrt(ss/n);
    if (!Number.isFinite(rms) || rms<.01) return null;
    return Math.max(.55,Math.min(1.65,.22/rms));
  }
  async summarize() {
    const key=this.analysisKey;
    const cached=key && recentAnalysis.get(key);
    if (cached && cached.length===this.songLength) {
      recentAnalysis.delete(key);
      recentAnalysis.set(key,cached);
      if (cached.peaks?.length===this.peaks.length) {
        this.peaks.set(cached.peaks);
        for(let k=0;k<this.count;k++) this.done.add(k);
      }
      return cached;
    }
    const [section, gain]=await Promise.all([this.analysisWindow(),this.sampleGain().catch(()=>null)]);
    if (this.closed) throw new Error("취소");
    const {buf,startSample,keySample,base}=section;
    const resolvedGain=gain ?? computeAutoGain(buf);
    const nextScale=Math.max(1.1,Math.min(4.5,resolvedGain*1.9));
    if (Math.abs(nextScale-this.peakScale)>0.15) {
      this.peakScale=nextScale;
      const firstPiece=this.pieces.get(0);
      if (firstPiece) {
        this.done.delete(0);
        this.draw(firstPiece);
      }
    }
    const summary={
      length:this.songLength, grid:analyzeBeatGrid(buf,startSample,base),
      key:analyzeMusicalKey(buf,keySample-base),
      gain:resolvedGain
    };
    if (key) {
      recentAnalysis.set(key,summary);
      if (recentAnalysis.size>8) recentAnalysis.delete(recentAnalysis.keys().next().value);
    }
    return summary;
  }
  async analysisWindow() {
    // Reproduce the full track's 14% beat window, not 14% of the intro.
    // Include one second at 22% for key detection (8 x 512 decimated samples).
    const sr=this.sampleRate, startSample=Math.floor(this.songLength*.14);
    const keySample=Math.floor(this.songLength*.22);
    const first=Math.floor((startSample/sr-.45)/this.frameSec);
    const end=Math.ceil((Math.max(startSample/sr+16,keySample/sr+1)+.45)/this.frameSec);
    // Align the resampling phase and allow the MP3 bit reservoir to fill.
    // Up to 49 frames cover the full phase cycle at 44.1 -> 48 kHz.
    let start=first, error=Infinity;
    for (let i=first;i>Math.max(0,first-49);i--) {
      const pos=(i*this.samples-this.trim)*sr/this.rate;
      const diff=Math.abs(pos-Math.round(pos));
      if (diff<error) { start=i; error=diff; }
      if (!diff) break;
    }
    const piece=await this.decodeFrames(-1,start,end);
    const base=Math.round(piece.at*sr);
    if (base>startSample || base+piece.buf.length<Math.max(startSample+16*sr,keySample+sr))
      throw new Error("MP3 분석 구간이 짧습니다.");
    return {buf:piece.buf, base, startSample, keySample};
  }
  draw(piece) {
    const {k,buf,at}=piece;
    if(this.done.has(k)) return;
    // Normalize chunks against the global track loudness scale so quiet intros
    // and breakdowns keep accurate dynamic contrast relative to loud drops.
    const p=computeMultiBandPeaks(buf, this.peakScale);
    const scale=this.peaks.length/3/this.duration;
    for (let i=Math.floor(k*this.stride*scale); i<Math.min(this.peaks.length/3,Math.floor((k+1)*this.stride*scale));i++) {
      const j=Math.max(0,Math.min(p.length/3-1, Math.floor((i/scale-at)/buf.duration*p.length/3)))*3;
      this.peaks[3*i]=p[j];
      this.peaks[3*i+1]=p[j+1];
      this.peaks[3*i+2]=p[j+2];
    }
    this.done.add(k);
    if (this.done.size===this.count && this.analysisKey) {
      const cached=recentAnalysis.get(this.analysisKey);
      if (cached) cached.peaks=this.peaks.slice();
    }
    if (this.deck) {
      this.deck._computeAutoHighlight();
      this.deck._computeStructureMap();
      this.deck.engine.emit("mixPeaks",{deckId:this.deck.id});
    }
  }
  remember(piece) {
    this.pieces.set(piece.k,piece);
    if (this.pieces.size>2) this.pieces.delete(this.pieces.keys().next().value);
  }
  hasRange(startSample, endSample) {
    for (const {at,buf} of this.pieces.values()) {
      const base=Math.round(at*this.sampleRate);
      if (base<=startSample && endSample<=base+buf.length) return true;
    }
    return false;
  }
  // Scratch reads a short span of PCM at an absolute sample offset.
  // Stitch overlapping decoded pieces cleanly even when offset precedes piece start.
  copyFromChannel(dst, channel, offset) {
    dst.fill(0);
    for (const {at,buf} of this.pieces.values()) {
      const pieceStart=Math.round(at*this.sampleRate);
      const overlapStart=Math.max(offset, pieceStart);
      const overlapEnd=Math.min(offset+dst.length, pieceStart+buf.length);
      if (overlapEnd<=overlapStart) continue;
      const ch=Math.min(channel, buf.numberOfChannels-1);
      const dstOff=overlapStart-offset;
      const srcOff=overlapStart-pieceStart;
      const len=overlapEnd-overlapStart;
      const view=(dstOff===0 && len===dst.length) ? dst : dst.subarray(dstOff, dstOff+len);
      buf.copyFromChannel(view, ch, srcOff);
      if (dstOff===0 && len===dst.length) break;
    }
  }
  prepare(pos) {
    const k=Math.min(this.count-1,Math.floor(Math.max(0,pos)/this.stride));
    if (this.closed || this.want===k) return;
    this.want=k;
    if (this.pieces.has(k)) {
      const current = this.pieces.get(k);
      this.pieces.delete(k);
      this.pieces.set(k,current);
      return;
    }
    const token=++this.epoch;
    clearTimeout(this.seekTimer);
    this.seekTimer=setTimeout(async()=>{
      if (this.closed || this.want!==k) return;
      try {
        const piece=await this.decodePiece(k);
        if (!this.closed && this.epoch===token && this.want===k) {
          this.remember(piece);
          if (this.deck?.mix===this) {
            this.deck.slip.refreshWindow();
            if (this.deck.loopActive && !this.loopVoice) this.updateLoop();
          }
          this.draw(piece);
        }
      } catch {
        if (!this.closed && this.epoch===token && this.want===k) this.want=null;
      }
    },40);
  }
  attach(deck) {
    this.deck=deck;
    this.node=this.ctx.createMediaElementSource(this.audio);
    this.node.connect(deck.nodes.recordGain);
    this.audio.onended=()=>{
      if (this.closed || deck.mix!==this || !deck.isPlaying || deck.slip.hand) return;
      if (deck.loopActive) { deck._startSourceAt(deck.loopStart); return; }
      deck.pause();
      deck.offset=deck.duration;
      deck.engine.emit("trackEnded",{deckId:deck.id});
    };
    this.audio.ontimeupdate=()=>{
      if (!deck.slip.hand && !this.audio.paused) this.prepare(this.audio.currentTime+1.5);
    };
    this.audio.onerror=()=>{if (!this.closed && deck.mix===this) deck.pause();};
    let next=1;
    const scan=async()=>{
      while(this.done.has(next)) next++;
      if(this.closed || next>=this.count) return;
      try {
        const piece=await this.decodePiece(next++);
        if (this.closed) return;
        this.draw(piece);
      } catch {}
      if(!this.closed) this.timer=setTimeout(scan,550);
    };
    this.timer=setTimeout(scan,750);
  }
  // Loop a prepared window on the audio clock. Repeated media-element
  // seeks otherwise overshoot a short loop by up to an entire UI frame.
  position() {
    const v=this.loopVoice;
    if (!v) return this.audio.currentTime;
    const time=v.offset+(this.ctx.currentTime-v.at)*v.rate;
    return time<v.end ? time : v.start+(time-v.start)%(v.end-v.start);
  }
  stopLoopVoice(fadeSec = 0) {
    const v=this.loopVoice;
    if (!v) return;
    this.loopVoice=null;
    if (fadeSec > 0 && v.gain) {
      const now=this.ctx.currentTime;
      v.gain.gain.cancelScheduledValues(now);
      v.gain.gain.setValueAtTime(v.gain.gain.value, now);
      v.gain.gain.linearRampToValueAtTime(0, now + fadeSec);
      v.node.onended=()=>{ try { v.node.disconnect(); v.gain.disconnect(); } catch {} };
      try { v.node.stop(now + fadeSec + 0.002); } catch {}
      return;
    }
    try { v.node.stop(); } catch {}
    try { v.node.disconnect(); v.gain?.disconnect(); } catch {}
  }
  startLoopVoice(pos,rate) {
    const d=this.deck;
    if (!this.song || !d.loopActive || !d.isPlaying || d.slip.hand || this.closed) return false;
    const start=d.loopStart, end=d.loopEnd;
    if (end<=start || pos<start-1) return false;
    if (pos>=end) pos=start+(pos-start)%(end-start);
    for (const {at,buf} of this.pieces.values()) {
      if (at>Math.min(pos,start) || at+buf.duration<end) continue;
      const node=this.ctx.createBufferSource();
      const gain=this.ctx.createGain();
      node.buffer=buf;
      node.loop=true;
      node.loopStart=start-at;
      node.loopEnd=end-at;
      node.playbackRate.value=rate;
      const now=this.ctx.currentTime;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(1, now + 0.003);
      node.connect(gain);
      gain.connect(d.nodes.recordGain);
      this.stopLoopVoice(0.004);
      ++this.sequence;
      clearTimeout(this.pauseTimer);
      this.audio.pause();
      this.loopVoice={node,gain,at:now,offset:pos,start,end,rate};
      node.start(now,pos-at);
      return true;
    }
    return false;
  }
  updateLoop() {
    if (!this.song || this.closed || !this.deck.isPlaying || this.deck.slip.hand) return;
    const pos=this.position(), rate=this.deck.getPlaybackRate();
    if (this.startLoopVoice(pos,rate)) return;
    if (this.loopVoice) this.play(pos,rate);
  }
  setRate(rate) {
    const v=this.loopVoice;
    if (v) {
      v.offset=this.position();
      v.at=this.ctx.currentTime;
      v.rate=rate;
      v.node.playbackRate.value=rate;
    }
    this.audio.playbackRate=rate;
  }
  play(pos,rate) {
    clearTimeout(this.pauseTimer);
    this.stopLoopVoice(0.004);
    if (this.startLoopVoice(pos,rate)) return;
    const a=this.audio, seq=++this.sequence;
    a.playbackRate=rate;
    if(Math.abs(a.currentTime-pos)>.006) a.currentTime=pos;
    this.prepare(pos);
    a.play().catch(()=>{
      if(this.closed || this.sequence!==seq) return;
      this.deck.pause();
      this.deck.engine.emit("mixError");
    });
  }
  pause(fadeSec = 0) {
    const seq=this.sequence=(this.sequence||0)+1;
    clearTimeout(this.pauseTimer);
    clearInterval(this.rateTimer);
    this.stopLoopVoice(fadeSec > 0 ? fadeSec : 0.004);
    if (fadeSec > 0) {
      this.pauseTimer=setTimeout(()=>{
        if (this.sequence===seq) this.audio.pause();
      }, Math.ceil(fadeSec * 1000) + 2);
    } else {
      this.audio.pause();
    }
  }
  ramp(to, seconds, from=this.audio.playbackRate) {
    clearInterval(this.rateTimer);
    const start=performance.now();
    this.rateTimer=setInterval(()=>{
      const t=Math.min(1,(performance.now()-start)/(seconds*1000));
      this.setRate(Math.max(.1,from+(to-from)*t));
      if (t>=1) clearInterval(this.rateTimer);
    },16);
  }
  close() {
    if (this.closed) return;
    this.closed=true;
    this.cancelReady?.();
    clearTimeout(this.seekTimer);
    clearTimeout(this.timer);
    clearTimeout(this.pauseTimer);
    this.pause();
    this.audio.ontimeupdate=this.audio.onended=this.audio.onerror=null;
    this.node?.disconnect();
    this.audio.removeAttribute("src");
    this.audio.load();
    URL.revokeObjectURL(this.url);
    this.pieces.clear();
    this.blob=null;
  }
}

export class DJDeck {
  constructor(id, engine) {
    this.id = id; // 'A' or 'B'
    this.engine = engine;
    this.ctx = null;

    this.track = null;
    this.buffer = null;
    this.peaks = null; // Display-only triples: amplitude, low ratio, high ratio.
    this.baseBpm = 120;
    this.bpm = 120;
    this.beatOffset = 0; // seconds of detected downbeat 1
    this.duration = 0;
    this.musicalKey = null; // { root, mode, name, camelot, label }

    // Key Lock / Real-Time Tune (Semitone Pitch Shift) & Stems
    this.keyLock = false;
    this.tuneSemitones = 0; // -6 .. +6 semitones
    this.stemMode = "full"; // 'full' | 'vocal' | 'inst' | 'bass'
    this.buildUpActive = false;
    this._buildUpTimer = null;
    this._buildUpClock = null;
    this._buildUpNoise = null;
    this._pitchShifter = null;
    this._pitchShifterActive = false;
    this._stemNodes = null;
    this._stemConnected = false;
    this._stemDisconnectTimer = null;
    this._reverbConv = null;
    this._fxReleaseTimers = new Set();
    this._echoFreeze = null;
    this._backspinVoice = null;
    this._toneVoice = null;
    this._fadeOutTimer = null;
    this.fadeOutActive = false;
    this.halftimeActive = false;
    this.scratchGateMode = 0;

    // Playback state
    this.isPlaying = false;
    this.source = null;
    this.offset = 0;
    this.startedAt = 0;
    this.pitch = 0; // -1..+1 relative to pitchRange
    this.pitchRange = 0.08;
    this.syncActive = false;
    this._preSyncPitchRange = 0.08;
    this.bendOffset = 0;
    this.bendTimer = null;
    this._brakeActive = false;
    this._brakeState = null;

    // Scratch / Jog state
    this.isTouchingJog = false;
    this.slip = new SlipFX(this);
    this.jogAngle = 0;

    // Cue & Hot Cues
    this.cuePoint = 0;
    this.hotCues = new Array(8).fill(null);
    this._autoHighlightSec = 0;
    this._autoHighlightDoneCount = -1;
    this._autoHighlightPeaksRef = null;
    this._structureMap = [];
    this._structureDoneCount = -1;
    this._structurePeaksRef = null;

    // Loop & Roll state
    this.loopActive = false;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.loopBeats = 4;
    this._rollReturnLoop = null;

    // Mixer params
    this.volume = 0.85;
    this.gain = 1.0;
    this.quickSong = null;
    this.loadedGain = 1;
    this.eq = { high: 0, mid: 0, low: 0 };
    this.eqKill = { high: false, mid: false, low: false };
    this._eqSweepTimer = null;
    this.eqSweepMode = null;
    this.filter = 0; // -1 (LPF) .. 0 .. +1 (HPF)
    this._touchFX = null;
    this.pfl = false;

    // Full 8-FX Rack
    this.fx = {
      echo: false,
      reverb: false,
      flanger: false,
      gate: false,
      hpfSweep: false,
      lpfDive: false,
      roll: false,
      brake: false,
      wet: 0.48,
      param: 0.5,
    };

    this._tapTimes = [];
    this.nodes = null;
  }

  initNodes(ctx, masterInput, pflInput) {
    if (this.nodes) return;
    this.ctx = ctx;

    const inputGain = ctx.createGain();
    inputGain.gain.value = this.gain;
    const recordGain = ctx.createGain();
    recordGain.connect(inputGain);

    // Pre-EQ junction for lazy Pitch Shifter (Key Lock / Tune) & Stems Matrix
    const preEqOut = ctx.createGain();
    preEqOut.gain.value = 1;
    const postPitchNode = ctx.createGain();
    postPitchNode.gain.value = 1;
    const dryStemGain = ctx.createGain();
    dryStemGain.gain.value = 1;

    // 3-band DJ Isolator EQ
    const eqLow = ctx.createBiquadFilter();
    eqLow.type = "lowshelf";
    eqLow.frequency.value = 250;

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = "peaking";
    eqMid.frequency.value = 1100;
    eqMid.Q.value = 0.9;

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = "highshelf";
    eqHigh.frequency.value = 4000;

    // Combo Filter (LPF + HPF)
    const lpf = ctx.createBiquadFilter();
    lpf.type = "lowpass";
    lpf.frequency.value = 20000;
    lpf.Q.value = 0.9;

    const hpf = ctx.createBiquadFilter();
    hpf.type = "highpass";
    hpf.frequency.value = 20;
    hpf.Q.value = 0.9;

    const gateGain = ctx.createGain();
    gateGain.gain.value = 1;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 1;

    const fxSum = ctx.createGain();
    const channelFader = ctx.createGain();
    channelFader.gain.value = this.volume <= 0.015 ? 0 : this.volume;

    // Dedicated smooth fade-out & sidechain duck gains so volume fader stays untouched.
    const fadeGain = ctx.createGain();
    fadeGain.gain.value = 1;
    const duckGain = ctx.createGain();
    duckGain.gain.value = 1;

    const crossfaderGain = ctx.createGain();
    crossfaderGain.gain.value = 0;

    const pflGain = ctx.createGain();
    pflGain.gain.value = 0;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128; // Ultra-lightweight FFT for low-spec CPUs
    analyser.smoothingTimeConstant = 0.72;

    // Main zero-overhead dry path (Pitch Shifter & Stems stay bypassed until enabled!)
    inputGain.connect(postPitchNode);
    postPitchNode.connect(dryStemGain);
    dryStemGain.connect(preEqOut);
    preEqOut.connect(eqLow);
    eqLow.connect(eqMid);
    eqMid.connect(eqHigh);
    eqHigh.connect(lpf);
    lpf.connect(hpf);
    hpf.connect(gateGain);
    gateGain.connect(dryGain);
    dryGain.connect(fxSum);

    fxSum.connect(channelFader);
    channelFader.connect(fadeGain);
    fadeGain.connect(duckGain);
    duckGain.connect(analyser);
    analyser.connect(crossfaderGain);
    crossfaderGain.connect(masterInput);

    // Pre-fader PFL headphone cue tap
    fxSum.connect(pflGain);
    if (pflInput) pflGain.connect(pflInput);

    this.nodes = {
      recordGain,
      inputGain,
      postPitchNode,
      dryStemGain,
      preEqOut,
      eqLow,
      eqMid,
      eqHigh,
      lpf,
      hpf,
      gateGain,
      dryGain,
      fxSum,
      channelFader,
      fadeGain,
      duckGain,
      crossfaderGain,
      pflGain,
      analyser,
      vuData: new Uint8Array(analyser.fftSize),
      freqData: new Uint8Array(analyser.frequencyBinCount),
      // Lazy-created FX branches
      echo: null,
      reverb: null,
      flanger: null,
      gate: null,
    };

    this._applyEQ();
    this._applyFilter();
    this._applyPfl();
    this._updatePitchShifter();
    this._applyStemMode();
  }

  _ensurePitchShifter() {
    if (this._pitchShifter) return this._pitchShifter;
    const ctx = this.ctx;
    const sr = ctx.sampleRate;
    const len = 4096;

    // Create 180-deg phase-shifted falling/rising sawtooth & constant-power sin^2 fade buffers
    const fallBufA = ctx.createBuffer(1, len, sr);
    const fallBufB = ctx.createBuffer(1, len, sr);
    const riseBufA = ctx.createBuffer(1, len, sr);
    const riseBufB = ctx.createBuffer(1, len, sr);
    const fadeBufA = ctx.createBuffer(1, len, sr);
    const fadeBufB = ctx.createBuffer(1, len, sr);

    const fa = fallBufA.getChannelData(0);
    const fb = fallBufB.getChannelData(0);
    const ra = riseBufA.getChannelData(0);
    const rb = riseBufB.getChannelData(0);
    const wa = fadeBufA.getChannelData(0);
    const wb = fadeBufB.getChannelData(0);

    for (let i = 0; i < len; i++) {
      const pA = i / len;
      const pB = (pA + 0.5) % 1;
      fa[i] = 1 - pA;
      fb[i] = 1 - pB;
      ra[i] = pA;
      rb[i] = pB;
      const sA = Math.sin(Math.PI * pA);
      const sB = Math.sin(Math.PI * pB);
      wa[i] = sA * sA;
      wb[i] = sB * sB;
    }

    const input = ctx.createGain();
    const output = ctx.createGain();
    const delayA = ctx.createDelay(0.25);
    const delayB = ctx.createDelay(0.25);
    const gainA = ctx.createGain();
    const gainB = ctx.createGain();
    gainA.gain.value = 0;
    gainB.gain.value = 0;

    const modGainA = ctx.createGain();
    const modGainB = ctx.createGain();
    const windowSec = 0.085;
    modGainA.gain.value = windowSec;
    modGainB.gain.value = windowSec;

    input.connect(delayA);
    input.connect(delayB);
    delayA.connect(gainA);
    delayB.connect(gainB);
    gainA.connect(output);
    gainB.connect(output);

    this._pitchShifter = {
      input,
      output,
      delayA,
      delayB,
      gainA,
      gainB,
      modGainA,
      modGainB,
      modSrcA: null,
      modSrcB: null,
      fadeSrcA: null,
      fadeSrcB: null,
      fallBufA,
      fallBufB,
      riseBufA,
      riseBufB,
      fadeBufA,
      fadeBufB,
      windowSec,
      bufferDur: len / sr,
      direction: 0,
      running: false,
    };
    return this._pitchShifter;
  }

  _stopPitchShifterMods(ps) {
    if (!ps || !ps.running) return;
    ps.running = false;
    for (const key of ["modSrcA", "modSrcB", "fadeSrcA", "fadeSrcB"]) {
      const s = ps[key];
      ps[key] = null;
      if (!s) continue;
      try { s.stop(); } catch {}
      try { s.disconnect(); } catch {}
    }
    ps.modGainA.disconnect();
    ps.modGainB.disconnect();
  }

  _startPitchShifterMods(ps, dir, bufRate) {
    this._stopPitchShifterMods(ps);
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const mA = ctx.createBufferSource();
    const mB = ctx.createBufferSource();
    const fA = ctx.createBufferSource();
    const fB = ctx.createBufferSource();
    mA.buffer = dir > 0 ? ps.fallBufA : ps.riseBufA;
    mB.buffer = dir > 0 ? ps.fallBufB : ps.riseBufB;
    fA.buffer = ps.fadeBufA;
    fB.buffer = ps.fadeBufB;
    mA.loop = mB.loop = fA.loop = fB.loop = true;
    mA.playbackRate.value = bufRate;
    mB.playbackRate.value = bufRate;
    fA.playbackRate.value = bufRate;
    fB.playbackRate.value = bufRate;
    ps.modGainA.connect(ps.delayA.delayTime);
    ps.modGainB.connect(ps.delayB.delayTime);
    mA.connect(ps.modGainA);
    mB.connect(ps.modGainB);
    fA.connect(ps.gainA.gain);
    fB.connect(ps.gainB.gain);
    mA.start(t0);
    mB.start(t0);
    fA.start(t0);
    fB.start(t0);
    ps.modSrcA = mA;
    ps.modSrcB = mB;
    ps.fadeSrcA = fA;
    ps.fadeSrcB = fB;
    ps.direction = dir;
    ps.running = true;
  }

  _updatePitchShifter() {
    if (!this.nodes || !this.ctx) return;
    const playRate = this.getPlaybackRate();
    const tuneRatio = Math.pow(2, (this.tuneSemitones || 0) / 12);
    const targetPitchRatio = this.keyLock ? tuneRatio / playRate : tuneRatio;
    const needShift = Math.abs(targetPitchRatio - 1) > 0.008;

    if (!needShift) {
      if (this._pitchShifterActive && this._pitchShifter) {
        try {
          this.nodes.inputGain.disconnect(this._pitchShifter.input);
          this._pitchShifter.output.disconnect(this.nodes.postPitchNode);
          this.nodes.inputGain.connect(this.nodes.postPitchNode);
        } catch {
          // ignore
        }
        this._stopPitchShifterMods(this._pitchShifter);
        this._pitchShifterActive = false;
      }
      return;
    }

    const ps = this._ensurePitchShifter();
    const dir = targetPitchRatio >= 1 ? 1 : -1;
    const freqHz = Math.abs(targetPitchRatio - 1) / ps.windowSec;
    const bufRate = Math.max(0.01, Math.min(40, freqHz * ps.bufferDur));
    if (!ps.running || dir !== ps.direction) {
      this._startPitchShifterMods(ps, dir, bufRate);
    } else {
      const now = this.ctx.currentTime;
      ps.modSrcA.playbackRate.setTargetAtTime(bufRate, now, 0.015);
      ps.modSrcB.playbackRate.setTargetAtTime(bufRate, now, 0.015);
      ps.fadeSrcA.playbackRate.setTargetAtTime(bufRate, now, 0.015);
      ps.fadeSrcB.playbackRate.setTargetAtTime(bufRate, now, 0.015);
    }

    if (!this._pitchShifterActive) {
      try {
        this.nodes.inputGain.disconnect(this.nodes.postPitchNode);
        this.nodes.inputGain.connect(ps.input);
        ps.output.connect(this.nodes.postPitchNode);
        this._pitchShifterActive = true;
      } catch {
        // ignore
      }
    }
  }

  _ensureStemNodes() {
    if (this._stemNodes) return this._stemNodes;
    const ctx = this.ctx;
    const input = ctx.createGain();
    const output = ctx.createGain();
    const splitter = ctx.createChannelSplitter(2);
    const midSum = ctx.createGain();
    const sideSum = ctx.createGain();
    const lMid = ctx.createGain(); lMid.gain.value = 0.5;
    const rMid = ctx.createGain(); rMid.gain.value = 0.5;
    const lSide = ctx.createGain(); lSide.gain.value = 0.65;
    const rSide = ctx.createGain(); rSide.gain.value = -0.65;

    input.connect(splitter);
    splitter.connect(lMid, 0);
    splitter.connect(rMid, 1);
    lMid.connect(midSum);
    rMid.connect(midSum);

    splitter.connect(lSide, 0);
    splitter.connect(rSide, 1);
    lSide.connect(sideSum);
    rSide.connect(sideSum);

    // Vocal branch: Mid bandpass 280Hz..4500Hz + presence
    const vHp = ctx.createBiquadFilter(); vHp.type = "highpass"; vHp.frequency.value = 280; vHp.Q.value = 0.8;
    const vLp = ctx.createBiquadFilter(); vLp.type = "lowpass"; vLp.frequency.value = 4600; vLp.Q.value = 0.8;
    const vBoost = ctx.createBiquadFilter(); vBoost.type = "peaking"; vBoost.frequency.value = 2200; vBoost.gain.value = 3.5;
    const vocalGain = ctx.createGain(); vocalGain.gain.value = 0;
    midSum.connect(vHp); vHp.connect(vLp); vLp.connect(vBoost); vBoost.connect(vocalGain); vocalGain.connect(output);

    // Inst branch: Side highpass (>220Hz) + Mono Bass (<220Hz) + Air highs (>5800Hz)
    const sHp = ctx.createBiquadFilter(); sHp.type = "highpass"; sHp.frequency.value = 220;
    const bLp = ctx.createBiquadFilter(); bLp.type = "lowpass"; bLp.frequency.value = 220; bLp.Q.value = 0.9;
    const airHp = ctx.createBiquadFilter(); airHp.type = "highpass"; airHp.frequency.value = 5800;
    const instSideGain = ctx.createGain(); instSideGain.gain.value = 0;
    const instBassGain = ctx.createGain(); instBassGain.gain.value = 0;
    const instAirGain = ctx.createGain(); instAirGain.gain.value = 0;
    sideSum.connect(sHp); sHp.connect(instSideGain); instSideGain.connect(output);
    midSum.connect(bLp); bLp.connect(instBassGain); instBassGain.connect(output);
    midSum.connect(airHp); airHp.connect(instAirGain); instAirGain.connect(output);

    this._stemNodes = { input, output, vocalGain, instSideGain, instBassGain, instAirGain };
    return this._stemNodes;
  }

  _applyStemMode() {
    if (!this.nodes || !this.ctx) return;
    const now = this.ctx.currentTime;
    clearTimeout(this._stemDisconnectTimer);
    this._stemDisconnectTimer = null;

    if (this.stemMode === "full") {
      // Smooth 15ms crossfade back to dry path before detaching stem matrix.
      this.nodes.dryStemGain.gain.setTargetAtTime(1, now, 0.008);
      if (this._stemConnected && this._stemNodes) {
        const st = this._stemNodes;
        st.vocalGain.gain.setTargetAtTime(0, now, 0.008);
        st.instSideGain.gain.setTargetAtTime(0, now, 0.008);
        st.instBassGain.gain.setTargetAtTime(0, now, 0.008);
        st.instAirGain.gain.setTargetAtTime(0, now, 0.008);
        this._stemDisconnectTimer = setTimeout(() => {
          this._stemDisconnectTimer = null;
          if (this.stemMode !== "full" || !this._stemConnected) return;
          try {
            this.nodes.postPitchNode.disconnect(st.input);
            st.output.disconnect(this.nodes.preEqOut);
          } catch {
            // ignore
          }
          this._stemConnected = false;
        }, 65);
      }
      return;
    }

    const st = this._ensureStemNodes();
    if (!this._stemConnected) {
      try {
        this.nodes.postPitchNode.connect(st.input);
        st.output.connect(this.nodes.preEqOut);
        this._stemConnected = true;
      } catch {
        // ignore
      }
    }

    const isVocal = this.stemMode === "vocal";
    const isInst = this.stemMode === "inst";
    const isBass = this.stemMode === "bass";
    this.nodes.dryStemGain.gain.setTargetAtTime(0, now, 0.008);
    st.vocalGain.gain.setTargetAtTime(isVocal ? 1.35 : 0, now, 0.008);
    st.instSideGain.gain.setTargetAtTime(isInst ? 1.25 : 0, now, 0.008);
    st.instBassGain.gain.setTargetAtTime(isInst ? 1.05 : isBass ? 1.45 : 0, now, 0.008);
    st.instAirGain.gain.setTargetAtTime(isInst ? 0.55 : 0, now, 0.008);
  }

  setStemMode(mode) {
    const valid = new Set(["full", "vocal", "inst", "bass"]);
    this.stemMode = valid.has(mode) ? (this.stemMode === mode && mode !== "full" ? "full" : mode) : "full";
    this._applyStemMode();
    this.engine.emit("stateChanged");
  }

  setKeyLock(enabled) {
    this.keyLock = Boolean(enabled);
    this._updatePitchShifter();
    this.engine.emit("stateChanged");
  }

  setTune(semitones) {
    this.tuneSemitones = Math.max(-6, Math.min(6, Math.round(Number(semitones) || 0)));
    this._updatePitchShifter();
    this.engine.emit("stateChanged");
  }

  getEffectiveKey() {
    if (!this.musicalKey) return null;
    const playRate = this.getPlaybackRate();
    const rateSemis = this.keyLock ? 0 : Math.round(12 * Math.log2(playRate));
    const shift = (this.tuneSemitones || 0) + rateSemis;
    return shiftKeyInfo(this.musicalKey, shift);
  }

  syncKeyTo(otherDeck) {
    if (!this.musicalKey || !otherDeck || !otherDeck.musicalKey) return false;
    const otherEff = otherDeck.getEffectiveKey();
    const myBase = this.keyLock ? this.musicalKey : shiftKeyInfo(this.musicalKey, Math.round(12 * Math.log2(this.getPlaybackRate())));
    const delta = computeHarmonicSyncSemitones(myBase, otherEff);
    this.setTune(delta);
    return true;
  }

  _stopBuildUpClock() {
    clearInterval(this._buildUpTimer);
    this._buildUpTimer = null;
    if (this._buildUpClock) {
      this._buildUpClock.onended = null;
      try { this._buildUpClock.stop(); } catch {}
      this._buildUpClock = null;
    }
  }

  _advanceBuildUp(step, rolls) {
    if (!this.buildUpActive || !this.ctx || step >= rolls.length - 1) return;
    const spb = 60 / Math.max(70, this.getEffectiveBpm());
    const clock = this._buildUpClock = this.ctx.createConstantSource();
    clock.onended = () => {
      if (this._buildUpClock !== clock) return;
      this._buildUpClock = null;
      if (!this.buildUpActive || !this.isPlaying) return;
      const nextStep = step + 1;
      if (this.loopActive && this.loopBeats === rolls[step]) this.halveOrDoubleLoop(0.5);
      else this.setAutoLoop(rolls[nextStep]);
      this.setFilter(Math.min(0.82, 0.22 + nextStep * 0.15));
      this._advanceBuildUp(nextStep, rolls);
    };
    clock.start();
    clock.stop(this.ctx.currentTime + Math.max(0.22, spb));
  }

  setBuildUp(active, dropOnRelease = true) {
    const next = Boolean(active);
    if (this.buildUpActive === next) return;
    this.buildUpActive = next;

    if (next) {
      if (!this.buffer || !this.isPlaying || this.fx.roll) { this.buildUpActive = false; return; }
      const ctx = this.engine.ensureContext();
      this._buildUpPrevFilter = this.filter;
      this._buildUpPrevLoop = this.loopActive ? { start: this.loopStart, end: this.loopEnd, beats: this.loopBeats } : null;
      const rolls = [1, 0.5, 0.25, 0.125, 0.0625];
      const spb = 60 / Math.max(70, this.getEffectiveBpm());

      // White noise riser with clickless tail fade and full node cleanup.
      const dur = Math.min(6, spb * 6);
      const nb = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
      const nd = nb.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
      const nsrc = ctx.createBufferSource();
      nsrc.buffer = nb;
      const nfilt = ctx.createBiquadFilter();
      nfilt.type = "bandpass";
      nfilt.Q.value = 3.5;
      const now = ctx.currentTime;
      nfilt.frequency.setValueAtTime(420, now);
      nfilt.frequency.exponentialRampToValueAtTime(8100, now + dur);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.01, now);
      ng.gain.linearRampToValueAtTime(0.22, now + dur * 0.65);
      ng.gain.setValueAtTime(0.22, Math.max(now + dur * 0.66, now + dur - 0.06));
      ng.gain.linearRampToValueAtTime(0, now + dur);
      nsrc.connect(nfilt); nfilt.connect(ng); ng.connect(this.nodes.fxSum);
      const cleanupNoise = () => {
        try { nsrc.disconnect(); } catch {}
        try { nfilt.disconnect(); } catch {}
        try { ng.disconnect(); } catch {}
      };
      nsrc.onended = cleanupNoise;
      nsrc.start(now);
      this._buildUpNoise = { nsrc, nfilt, ng, cleanup: cleanupNoise };

      if (!this.loopActive || this.loopBeats !== rolls[0]) this.setAutoLoop(rolls[0]);
      this.setFilter(0.22);
      this._advanceBuildUp(0, rolls);
    } else {
      this._stopBuildUpClock();
      if (this._buildUpNoise) {
        const noise = this._buildUpNoise;
        this._buildUpNoise = null;
        try {
          const level = noise.ng.gain;
          const now = this.ctx.currentTime, start = level.value;
          level.cancelScheduledValues(now);
          level.setValueAtTime(start, now);
          level.setTargetAtTime(0, now, .012);
          noise.nsrc.stop(now + 0.08);
          setTimeout(noise.cleanup, 120);
        } catch {
          noise.cleanup();
        }
      }
      this._restoreFxLoop(this._buildUpPrevLoop);
      this._buildUpPrevLoop = null;
      this.setFilter(this._buildUpPrevFilter || 0);
      // Punchy Sub Drop Impact on release!
      if (dropOnRelease && this.isPlaying) this.engine.emit("buildDrop", this.id);
    }
    this.engine.emit("stateChanged");
  }

  // True Reverse Vinyl Backspin ("whiiiip-chrrrk-stop!") supporting both buffer and LongMix.
  triggerBackspin() {
    if ((!this.buffer && !this.mix) || !this.isPlaying || !this.nodes || !this.ctx) return false;
    const ctx = this.engine.ensureContext();
    const curPos = this.getCurrentTime();
    this.offset = curPos;
    this.slip.cancel();
    this._clearEchoFreeze();
    // Stop forward playback cleanly BEFORE setting up the reverse voice (_stopSourceNodeOnly calls cancelBackspin).
    if (this.nodes.recordGain) {
      const t = ctx.currentTime;
      this.nodes.recordGain.gain.cancelScheduledValues(t);
      this.nodes.recordGain.gain.setValueAtTime(this.nodes.recordGain.gain.value, t);
      this.nodes.recordGain.gain.linearRampToValueAtTime(0, t + 0.010);
      this.nodes.recordGain.gain.setValueAtTime(1, t + 0.016);
    }
    this._stopSourceNodeOnly(0.010);
    this.isPlaying = false;
    this._brakeActive = true;
    this._setAudible(true);

    const now = ctx.currentTime;
    const pcmSrc = this.mix || this.buffer;
    const sr = pcmSrc.sampleRate || ctx.sampleRate;
    const wantDur = 1.65;
    const wantLen = Math.max(512, Math.round(wantDur * sr));
    let startSample, endSample;
    if (curPos >= 0.35) {
      endSample = Math.min(pcmSrc.length, Math.floor(curPos * sr));
      startSample = Math.max(0, endSample - wantLen);
    } else {
      startSample = Math.max(0, Math.floor(curPos * sr));
      endSample = Math.min(pcmSrc.length, startSample + wantLen);
    }
    const copyLen = Math.max(0, endSample - startSample);
    const chCount = Math.max(1, Math.min(2, pcmSrc.numberOfChannels || 1));

    let revBuf = null;
    if (copyLen >= 512) {
      const candidate = ctx.createBuffer(chCount, copyLen, sr);
      let energy = 0;
      for (let c = 0; c < chCount; c++) {
        const dst = candidate.getChannelData(c);
        pcmSrc.copyFromChannel(dst, c, startSample);
        dst.reverse();
        const fade = Math.min(Math.floor(copyLen * 0.15), Math.max(8, Math.round(0.003 * sr)));
        for (let i = 0; i < fade; i++) {
          const w = i / fade;
          dst[i] *= w;
          dst[copyLen - 1 - i] *= w;
        }
        for (let i = 0; i < copyLen; i += 32) energy += dst[i] * dst[i];
      }
      if (!this.mix || energy > 1e-6) {
        revBuf = candidate;
      }
    }

    // Fallback synth reverse vinyl zip if streamed LongMix hasn't buffered PCM at curPos yet.
    if (!revBuf) {
      const fbLen = Math.round(0.78 * sr);
      revBuf = ctx.createBuffer(chCount, fbLen, sr);
      let seed = 0x4b29a1;
      const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648) - 1;
      for (let c = 0; c < chCount; c++) {
        const dst = revBuf.getChannelData(c);
        let ph = 0, lp = 0;
        for (let i = 0; i < fbLen; i++) {
          const u = i / fbLen;
          const freq = 520 * Math.pow(0.14, u);
          ph += 2 * Math.PI * freq / sr;
          const n = rand();
          lp += 0.25 * (n - lp);
          const env = Math.min(1, u * 45) * Math.min(1, (1 - u) * 8);
          dst[i] = (0.45 * Math.sin(ph) + 0.28 * Math.sin(2.5 * ph) + (n - lp) * 0.35) * env * 0.65;
        }
      }
    }

    const src = ctx.createBufferSource();
    const spinGain = ctx.createGain();
    src.buffer = revBuf;
    src.playbackRate.setValueAtTime(3.6, now);
    src.playbackRate.exponentialRampToValueAtTime(1.35, now + 0.28);
    src.playbackRate.exponentialRampToValueAtTime(0.18, now + 0.76);
    spinGain.gain.setValueAtTime(0.01, now);
    spinGain.gain.linearRampToValueAtTime(1.0, now + 0.008);
    spinGain.gain.setValueAtTime(1.0, now + 0.58);
    spinGain.gain.linearRampToValueAtTime(0.0, now + 0.78);
    src.connect(spinGain);
    spinGain.connect(this.nodes.eqLow);

    const voice = this._backspinVoice = { src, gain: spinGain, buffer: revBuf };
    const finish = () => {
      try { src.disconnect(); spinGain.disconnect(); } catch {}
      if (this._backspinVoice === voice) {
        this._backspinVoice = null;
        this._brakeActive = false;
        clearTimeout(this._backspinTimer);
        this._backspinTimer = null;
        if (!this.isPlaying && !this._echoFreeze) this._setAudible(false);
        this.engine.emit("stateChanged");
      }
    };
    src.onended = finish;
    src.start(now);
    src.stop(now + 0.80);
    this._backspinTimer = setTimeout(finish, 840);
    this.engine.emit("stateChanged");
    return true;
  }

  cancelBackspin() {
    clearTimeout(this._backspinTimer);
    this._backspinTimer = null;
    this._brakeActive = false;
    const v = this._backspinVoice;
    if (!v) return;
    this._backspinVoice = null;
    v.src.onended = null;
    if (this.ctx) {
      const t = this.ctx.currentTime;
      v.gain.gain.cancelScheduledValues(t);
      v.gain.gain.setValueAtTime(v.gain.gain.value, t);
      v.gain.gain.linearRampToValueAtTime(0, t + 0.012);
      try { v.src.stop(t + 0.016); } catch {}
      setTimeout(() => { try { v.src.disconnect(); v.gain.disconnect(); } catch {} }, 35);
    } else {
      try { v.src.stop(); } catch {}
      try { v.src.disconnect(); v.gain.disconnect(); } catch {}
    }
  }

  // Modulation runs on the audio clock. A short looping control signal gives
  // the gate soft edges and allows phase-aligned starts anywhere in the track.
  _fxModulator(name, beats, period) {
    const ctx = this.ctx;
    const waves = this.engine._fxWaves ||= {};
    if (!waves[name]) {
      const wave = ctx.createBuffer(1, 4096, ctx.sampleRate);
      const data = wave.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        const x = i / data.length;
        if (name === "gate") {
          const edge = Math.max(0, Math.min(1, (x - .32) / .046, (.49 - x) / .046),
            Math.min(1, (x - .59) / .046, (1 - x) / .046));
          data[i] = -.5 + .5 * Math.cos(Math.PI * edge);
        } else data[i] = Math.sin(2 * Math.PI * x);
      }
      waves[name] = wave;
    }
    const voice = ctx.createBufferSource();
    voice.buffer = waves[name];
    voice.loop = true;
    voice.playbackRate.value = voice.buffer.duration / period;
    let pos = this.mix ? this.mix.position() : this.offset + (ctx.currentTime - this.startedAt) * this.getPlaybackRate();
    if (this.loopActive && pos >= this.loopEnd && this.loopEnd > this.loopStart) {
      pos = this.loopStart + (pos - this.loopStart) % (this.loopEnd - this.loopStart);
    }
    const phase = (pos - this.beatOffset) * this.baseBpm / (60 * beats);
    voice.start(ctx.currentTime, (phase - Math.floor(phase)) * voice.buffer.duration);
    return voice;
  }

  _createFX(name, beats, period) {
    const ctx = this.ctx, output = ctx.createGain();
    output.gain.value = 0;
    const b = { output, beats, period };
    if (name === "gate") {
      b.voice = this._fxModulator(name, beats, period);
      b.voice.connect(output);
      output.connect(this.nodes.gateGain.gain);
      return b;
    }
    // Keep sub-bass in the direct signal. Each repeat gradually loses highs.
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = name === "flanger" ? 110 : name === "echo" ? 165 : 220;
    hp.Q.value = -3;
    b.input = hp;
    this.nodes.gateGain.connect(hp);
    const delay = b.delay = ctx.createDelay(name === "echo" ? 2.5 : name === "reverb" ? .35 : .03);
    delay.delayTime.value = name === "flanger" ? Math.max(.009, 128 / ctx.sampleRate + .0057) : period;
    hp.connect(delay);
    let tail = delay;
    if (name !== "flanger") {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = name === "echo" ? 6100 : 7600;
      lp.Q.value = -3;
      delay.connect(lp);
      tail = lp;
    }
    if (name === "reverb") {
      // Reuse 1 ConvolverNode per deck so hot cues / param changes never re-FFT the IR.
      if (!this._reverbConv) {
        this._reverbConv = ctx.createConvolver();
        this._reverbConv.buffer = this.engine.getReverbImpulse();
      }
      try { this._reverbConv.disconnect(); } catch {}
      b.conv = this._reverbConv;
      b.preConv = tail;
      tail.connect(b.conv);
      tail = b.conv;
    } else {
      const feedback = b.feedback = ctx.createGain();
      feedback.gain.value = 0;
      tail.connect(feedback);
      feedback.connect(hp);
      if (name === "flanger") {
        const depth = ctx.createGain();
        depth.gain.value = .0055;
        b.voice = this._fxModulator(name, beats, period);
        b.voice.connect(depth);
        depth.connect(delay.delayTime);
      }
    }
    if (name === "echo") {
      // A second, quieter offbeat tap across the stereo field. Only the
      // original tap feeds back so mono playback stays stable.
      const left = ctx.createStereoPanner(), right = ctx.createStereoPanner();
      left.pan.value = -.52;
      right.pan.value = .72;
      const bounce = b.bounce = ctx.createDelay(1.3), trim = ctx.createGain();
      bounce.delayTime.value = period * .5;
      trim.gain.value = .64;
      tail.connect(left).connect(output);
      tail.connect(bounce).connect(trim).connect(right).connect(output);
    } else tail.connect(output);
    // Shape only the return. The deck and master gains remain untouched.
    const guard = b.guard = ctx.createWaveShaper();
    guard.curve = this.engine._wetCurve ||= Float32Array.from({length:1025},
      (_, i) => .54 * Math.tanh(2.43 * (i / 512 - 1)));
    output.connect(guard);
    guard.connect(this.nodes.fxSum);
    return b;
  }

  _releaseFX(name) {
    const b = this.nodes[name];
    if (!b) return;
    // Detach the retiring graph by identity so a quick retrigger cannot
    // inherit old delay samples or get cut by a previous release.
    this.nodes[name] = null;
    const now = this.ctx.currentTime;
    const tau = !this.isPlaying || this.slip.hand ? .002 : name === "gate" ? .004 : name === "flanger" ? .007 : .014;
    b.output.gain.setTargetAtTime(0, now, tau);
    b.feedback?.gain.setTargetAtTime(0, now, .005);
    let cleaned = false;
    let timerId = null;
    const done = () => {
      if (cleaned) return;
      cleaned = true;
      if (timerId !== null) {
        clearTimeout(timerId);
        this._fxReleaseTimers.delete(timerId);
        timerId = null;
      }
      try { if (b.input) this.nodes.gateGain.disconnect(b.input); } catch {}
      try { if (b.preConv && b.conv) b.preConv.disconnect(b.conv); } catch {}
      try { if (b.conv) b.conv.disconnect(b.output); } catch {}
      try { b.feedback?.disconnect(); } catch {}
      try { b.guard?.disconnect(); } catch {}
      try { b.output.disconnect(); } catch {}
    };
    const fallbackMs = Math.ceil(tau * 10 * 1000) + 35;
    timerId = setTimeout(done, fallbackMs);
    this._fxReleaseTimers.add(timerId);
    if (b.voice) {
      b.voice.onended = done;
      try { b.voice.stop(now + tau * 10); } catch { done(); }
    }
  }

  getPlaybackRate() {
    const base = 1 + this.pitch * this.pitchRange + this.bendOffset;
    const rate = this.halftimeActive ? base * 0.5 : base;
    return Math.max(0.15, Math.min(2.5, rate));
  }

  getEffectiveBpm() {
    return this.baseBpm * (1 + this.pitch * this.pitchRange) * (this.halftimeActive ? 0.5 : 1);
  }

  _reanchorClock() {
    if (!this.isPlaying || !this.ctx || this.mix || this.slip.hand) return;
    this.offset = this.getCurrentTime();
    this.startedAt = this.ctx.currentTime;
    if (this._brakeState) {
      this._brakeState.startOffset = this.offset;
      this._brakeState.startTime = this.startedAt;
    }
  }

  getCurrentTime() {
    if (!this.buffer && !this.mix) return 0;
    if (this.slip.hand) return this.slip.hand.target;
    if (!this.isPlaying || !this.ctx) {
      return Math.max(0, Math.min(this.duration, this.offset));
    }
    if (this.mix) {
      if (this.mix.loopVoice) return this.mix.position();
      const a = this.mix.audio;
      if (this.loopActive && a.currentTime >= this.loopEnd && this.loopEnd > this.loopStart)
        a.currentTime = this.loopStart + (a.currentTime - this.loopEnd) % (this.loopEnd - this.loopStart);
      return a.currentTime;
    }
    let pos;
    if (this._brakeState) {
      const bs = this._brakeState;
      const dt = Math.max(0, this.ctx.currentTime - bs.startTime);
      const r0 = Math.max(0.01, bs.fromRate);
      const r1 = Math.max(0.01, bs.toRate);
      const dur = Math.max(0.001, bs.dur);
      const rampT = Math.min(dt, dur);
      let integral;
      if (Math.abs(r1 - r0) < 1e-4) {
        integral = r0 * rampT;
      } else {
        const ratio = r1 / r0;
        const rCur = r0 * Math.pow(ratio, rampT / dur);
        integral = (dur / Math.log(ratio)) * (rCur - r0);
      }
      if (dt > dur) integral += (dt - dur) * r1;
      pos = bs.startOffset + integral;
      if (!this._brakeActive && dt >= dur) {
        this.offset = pos;
        this.startedAt = this.ctx.currentTime;
        this._brakeState = null;
      }
    } else {
      const elapsed = (this.ctx.currentTime - this.startedAt) * this.getPlaybackRate();
      pos = this.offset + elapsed;
    }
    if (this.loopActive && this.loopEnd > this.loopStart) {
      const len = this.loopEnd - this.loopStart;
      if (pos >= this.loopEnd) {
        pos = this.loopStart + ((pos - this.loopStart) % len);
      }
    }
    if (pos >= this.duration) {
      const wasPlaying = this.isPlaying;
      this.stop(false);
      this.offset = this.duration;
      if (wasPlaying) this.engine.emit("trackEnded", { deckId: this.id });
      return this.duration;
    }
    return Math.max(0, pos);
  }

  // Beatgrid position for Easy Beatmatching
  getBeatInfo() {
    const secPerBeat = 60 / Math.max(50, this.baseBpm);
    const cur = this.getCurrentTime();
    const beatsFromGrid = (cur - this.beatOffset) / secPerBeat;
    const beatIndex = Math.floor(beatsFromGrid);
    const beatInBar = (((beatIndex % 4) + 4) % 4) + 1; // 1..4
    let frac = beatsFromGrid - Math.floor(beatsFromGrid); // 0..1
    if (frac > 0.5) frac -= 1; // -0.5..+0.5 signed distance to nearest beat
    return {
      beatIndex,
      beatInBar,
      phaseInBeat: frac, // 0 = exact beat hit
      secPerBeat,
    };
  }

  async loadArrayBuffer(arrayBuffer, trackMeta, savedCues = null, canLoad = null, onCommit = null, signal = null) {
    const ctx = this.engine.ensureContext();
    const revision=this._loadRevision=(this._loadRevision||0)+1;
    if (signal?.aborted || (canLoad && !canLoad())) return null;
    const index=indexLongMP3(arrayBuffer,trackMeta);
    let mix=index ? new LongMix(ctx,arrayBuffer,index) : null;
    const current=()=>!signal?.aborted && revision===this._loadRevision && (!canLoad || canLoad());
    const cancelPending=()=>mix?.close();
    if (mix) signal?.addEventListener("abort",cancelPending,{once:true});
    let analysis=null;
    let audioBuffer;
    try {
      audioBuffer=mix ? await mix.init() : await ctx.decodeAudioData(arrayBuffer);
      if (mix?.song && current()) analysis=await mix.summarize();
    } catch(err) {
      mix?.close();
      if (!current()) return null;
      // A damaged index or unusual header must not break a previously
      // playable track. Only regular-sized songs may use full decoding.
      if (!index?.song) throw err;
      mix=null;
      audioBuffer=await ctx.decodeAudioData(arrayBuffer);
    } finally {
      signal?.removeEventListener("abort",cancelPending);
    }
    if (!current()) {
      mix?.close();
      return null;
    }
    // Do the expensive analysis before stopping the old source. No second
    // decoded copy is needed, and a broken file cannot cut off the live track.
    let peaks, grid, targetGain;
    try {
      peaks = mix?.peaks || computeMultiBandPeaks(audioBuffer);
      grid = analysis?.grid ?? analyzeBeatGrid(audioBuffer);
      if (this.engine.autoGain) targetGain = analysis?.gain ?? computeAutoGain(audioBuffer);
    } catch (error) {
      mix?.close();
      throw error;
    }
    const continuePlaying = onCommit?.(trackMeta);
    this.stop(false);
    this.cancelEqSweep();
    this.slip.clearRemix();
    this._cuePreviewing = false;
    this.mix?.close();
    this.mix=mix;
    this.buffer=mix || audioBuffer;
    this.duration = this.buffer.duration;
    mix?.attach(this);
    this.track = trackMeta;
    this.offset = 0;
    this.cuePoint = 0;
    this.loopActive = false;
    this._rollReturnLoop = null;
    this._stopRollClock();
    this.fx.roll = this.fx.brake = false;
    this._brakeActive = false;
    this._brakeState = null;
    this.halftimeActive = false;
    this.pitch = 0;
    this.pitchRange = 0.08;
    this.syncActive = false;
    this._preSyncPitchRange = 0.08;
    this.bendOffset = 0;
    this.jogAngle = 0;
    this.tuneSemitones = 0;
    this.stemMode = "full";
    if (this.buildUpActive) this.setBuildUp(false, false);
    this.hotCues = Array.isArray(savedCues) && savedCues.length === 8 ? [...savedCues] : new Array(8).fill(null);

    this.peaks = peaks;
    this.baseBpm = grid.bpm || 120;
    this.beatOffset = grid.offset || 0;
    this.bpm = this.baseBpm;
    this.cuePoint = this.beatOffset;
    this.musicalKey = analysis?.key ?? null;
    this._autoHighlightSec = 0;
    this._autoHighlightDoneCount = -1;
    this._autoHighlightPeaksRef = null;
    this._structureMap = [];
    this._structureDoneCount = -1;
    this._structurePeaksRef = null;
    this._computeAutoHighlight();
    this._computeStructureMap();

    this._updatePitchShifter();
    this._applyStemMode();

    // Auto-Gain normalization: smoothly balances quiet YouTube audio vs loud MP3s
    const wasQuick = this.quickSong;
    this.quickSong = null;
    this.loadedGain = targetGain == null ? 1 : Math.max(.25,Math.min(2,targetGain));
    if (targetGain !== undefined) this.setGain(targetGain);
    if (wasQuick) this._applyInputLevel(0,true);
    if (continuePlaying) this._startSourceAt(0);

    this.engine.emit("deckLoaded", { deckId: this.id, track: this.track });

    // Defer musical key chromagram slightly so track becomes playable immediately without stalling UI!
    const targetBuf = this.buffer;
    if (!analysis) setTimeout(() => {
      if (this.buffer !== targetBuf) return;
      this.musicalKey = analyzeMusicalKey(audioBuffer);
      this.engine.emit("stateChanged");
    }, 60);

    return this.track;
  }

  _startSourceAt(positionSec) {
    if (!this.buffer && !this.mix) return;
    this.slip.cancel();
    this._clearEchoFreeze();
    this._cancelSmoothFadeOut();
    this._brakeState = null;
    const ctx = this.engine.ensureContext();
    this._stopSourceNodeOnly();
    this._setAudible(true);
    if (this.nodes?.recordGain) {
      const now = ctx.currentTime;
      this.nodes.recordGain.gain.cancelScheduledValues(now);
      this.nodes.recordGain.gain.setValueAtTime(1, now);
    }

    const pos = Math.max(0, Math.min(this.duration - 0.01, positionSec));
    if (this.quickSong) this._applyInputLevel(pos,true);
    if (this.mix) {
      this.offset=pos;
      this.startedAt=ctx.currentTime;
      this.isPlaying=true;
      this.mix.play(pos,this.getPlaybackRate());
      this._applyFX(true);
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = this.getPlaybackRate();
    if (this.loopActive && this.loopEnd > this.loopStart) {
      src.loop = true;
      src.loopStart = this.loopStart;
      src.loopEnd = this.loopEnd;
    }
    src.connect(this.nodes.recordGain);
    src.onended = () => {
      if (this.source === src && this.isPlaying && !src.loop) {
        const cur = this.getCurrentTime();
        if (this.source === src && this.isPlaying && cur >= this.duration - 0.08) {
          this.isPlaying = false;
          this._setAudible(false);
          this.source = null;
          this.offset = this.duration;
          this.engine.emit("stateChanged");
          this.engine.emit("trackEnded", { deckId: this.id });
        }
      }
    };
    this.offset = pos;
    this.startedAt = ctx.currentTime;
    this.source = src;
    this.isPlaying = true;
    this._applyFX(true);
    src.start(0, pos);
  }

  _stopSourceNodeOnly(fade = 0) {
    this.cancelBackspin();
    this._brakeActive = false;
    this._brakeState = null;
    this.fx.brake = false;
    this.mix?.pause(fade);
    const source = this.source;
    this.source = null;
    if (!source) return;
    if (fade > 0) {
      source.onended = () => source.disconnect();
      source.stop(this.ctx.currentTime + fade);
      return;
    }
    source.onended = null;
    try { source.stop(); } catch {}
    try { source.disconnect(); } catch {}
  }

  // Silence delay tails in both the master and headphone paths without
  // changing the physical fader, EQ, PFL or the other deck.
  _setAudible(on) {
    if (!this.nodes || !this.ctx) return;
    const t = this.ctx.currentTime, gain = this.nodes.fxSum.gain;
    gain.cancelScheduledValues(t);
    gain.setTargetAtTime(on ? 1 : 0, t, .002);
    if (!on) {
      this._brakeActive = this.fx.brake = false;
      this._applyFX();
    }
  }

  play(quantizeAlign = true) {
    if (!this.buffer && !this.mix) return;
    this.engine.ensureContext();
    if (this.isPlaying) return;
    if (this.offset >= this.duration - 0.05) this.offset = this.beatOffset || 0;

    // Easy Beatmatch Quantize Launch: if the other deck is playing and quantize is ON,
    // snap start offset slightly to align phase seamlessly!
    let startPos = this.offset;
    if (quantizeAlign && this.engine.quantize) {
      const other = this.id === "A" ? this.engine.deckB : this.engine.deckA;
      if (other.isPlaying && (other.buffer || other.mix) && Math.abs(this.getEffectiveBpm() - other.getEffectiveBpm()) < 4) {
        const otherPhase = other.getBeatInfo().phaseInBeat; // -0.5..+0.5
        const myInfo = this.getBeatInfo();
        const phaseError = otherPhase - myInfo.phaseInBeat;
        const shiftSec = phaseError * myInfo.secPerBeat;
        const candidate = startPos + shiftSec;
        if (candidate >= 0 && candidate < this.duration - 0.1) {
          startPos = candidate;
        }
      }
    }

    this._startSourceAt(startPos);
    this.engine.emit("stateChanged");
  }

  pause() {
    const held = this.slip.hand;
    const wasFading = Boolean(this._fadeOutTimer || this.fadeOutActive);
    if (this._fadeOutTimer) {
      clearTimeout(this._fadeOutTimer);
      this._fadeOutTimer = null;
    }
    this.fadeOutActive = false;
    this.slip.cancel();
    if (this.isPlaying && !held) this.offset = this.getCurrentTime();
    this._stopSourceNodeOnly();
    this.isPlaying = false;
    this._setAudible(false);
    if (wasFading && this.nodes?.fadeGain && this.ctx) {
      const t = this.ctx.currentTime;
      this.nodes.fadeGain.gain.cancelScheduledValues(t);
      this.nodes.fadeGain.gain.setValueAtTime(1, t + 0.02);
    }
    if (this.buildUpActive) this.setBuildUp(false, false);
    this.engine.emit("stateChanged");
  }

  togglePlay() {
    if (this.isPlaying) this.pause();
    else this.play(true);
  }

  stop(resetToCue = true) {
    this.slip.cancel();
    this.stopTonePlay();
    this._clearEchoFreeze();
    this._cancelSmoothFadeOut();
    this.isTouchingJog = false;
    this._stopSourceNodeOnly();
    this.isPlaying = false;
    this._setAudible(false);
    if (this.halftimeActive) {
      this.halftimeActive = false;
      this._applyFilter();
    }
    if (this.buildUpActive) this.setBuildUp(false, false);
    this.offset = resetToCue ? this.cuePoint : 0;
    this.engine.emit("stateChanged");
  }

  _cancelSmoothFadeOut() {
    if (this._fadeOutTimer) {
      clearTimeout(this._fadeOutTimer);
      this._fadeOutTimer = null;
    }
    this.fadeOutActive = false;
    if (this.nodes?.fadeGain && this.ctx) {
      const g = this.nodes.fadeGain.gain, now = this.ctx.currentTime;
      g.cancelScheduledValues(now);
      g.setTargetAtTime(1, now, 0.015);
    }
  }

  smoothFadeOut(durationSec = 2.5) {
    if (!this.isPlaying || !this.nodes || !this.ctx) return false;
    const dur = Math.max(0.25, Math.min(12, Number(durationSec) || 2.5));
    if (this._fadeOutTimer) {
      clearTimeout(this._fadeOutTimer);
      this._fadeOutTimer = null;
    }
    this.fadeOutActive = true;
    const now = this.ctx.currentTime;
    const g = this.nodes.fadeGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(Math.max(0.001, g.value), now);
    g.exponentialRampToValueAtTime(0.0005, now + dur);
    this._fadeOutTimer = setTimeout(() => {
      this._fadeOutTimer = null;
      this.fadeOutActive = false;
      this.pause();
      if (this.nodes?.fadeGain && this.ctx) {
        const t = this.ctx.currentTime;
        this.nodes.fadeGain.gain.cancelScheduledValues(t);
        this.nodes.fadeGain.gain.setValueAtTime(1, t + 0.02);
      }
      this.engine.emit("stateChanged");
    }, Math.round(dur * 1000) + 25);
    this.engine.emit("stateChanged");
    return true;
  }

  // Lightweight (<0.5ms) O(N) sliding ~4s energy window across 22%..78% of track peaks.
  // Automatically refreshes as LongMix decodes more waveform chunks.
  _computeAutoHighlight() {
    if ((!this.buffer && !this.mix) || !Number.isFinite(this.duration) || this.duration <= 0) {
      this._autoHighlightSec = 0;
      this._autoHighlightDoneCount = -1;
      this._autoHighlightPeaksRef = null;
      return 0;
    }
    const fallback = Math.round(this.duration * 0.35 * 1000) / 1000;
    const peaks = this.mix?.peaks || this.peaks;
    const doneCount = this.mix?.done ? this.mix.done.size : -1;
    if (!peaks || peaks.length < 12) {
      this._autoHighlightSec = fallback;
      this._autoHighlightDoneCount = doneCount;
      this._autoHighlightPeaksRef = peaks || null;
      return fallback;
    }
    const numBuckets = Math.floor(peaks.length / 3);
    const startB = Math.floor(numBuckets * 0.22);
    const endB = Math.min(numBuckets, Math.ceil(numBuckets * 0.78));
    if (endB - startB < 4) {
      this._autoHighlightSec = fallback;
      this._autoHighlightDoneCount = doneCount;
      this._autoHighlightPeaksRef = peaks;
      return fallback;
    }
    const bucketsPerSec = numBuckets / this.duration;
    const win = Math.max(4, Math.min(endB - startB, Math.round(4 * bucketsPerSec)));

    let sum = 0;
    for (let i = startB; i < startB + win; i++) {
      const a = peaks[i * 3];
      sum += a * a;
    }
    let bestSum = sum;
    let bestStart = startB;
    for (let i = startB + 1; i + win <= endB; i++) {
      const aOut = peaks[(i - 1) * 3];
      const aIn = peaks[(i + win - 1) * 3];
      sum += aIn * aIn - aOut * aOut;
      // Strict >0.5% margin favors the onset of the first loudest chorus/climax.
      if (sum > bestSum * 1.005) {
        bestSum = sum;
        bestStart = i;
      }
    }

    let sec = fallback;
    if (bestSum > 1e-5) {
      sec = bestStart / bucketsPerSec;
      if (this.baseBpm >= 50 && this.baseBpm <= 240) {
        const spb = 60 / this.baseBpm;
        const snapped = this.beatOffset + Math.round((sec - this.beatOffset) / spb) * spb;
        if (snapped >= 0 && snapped < this.duration - 0.5 && Math.abs(snapped - sec) <= 0.35) {
          sec = snapped;
        }
      }
    }
    sec = Math.max(0, Math.min(Math.max(0, this.duration - 0.5), Math.round(sec * 1000) / 1000));
    this._autoHighlightSec = sec;
    this._autoHighlightDoneCount = doneCount;
    this._autoHighlightPeaksRef = peaks;
    return sec;
  }

  getAutoHighlightTime() {
    if ((!this.buffer && !this.mix) || !Number.isFinite(this.duration) || this.duration <= 0) return 0;
    const peaks = this.mix?.peaks || this.peaks;
    const doneCount = this.mix?.done ? this.mix.done.size : -1;
    if (
      this._autoHighlightPeaksRef !== peaks ||
      this._autoHighlightDoneCount !== doneCount ||
      !Number.isFinite(this._autoHighlightSec) ||
      this._autoHighlightSec <= 0
    ) {
      return this._computeAutoHighlight();
    }
    return this._autoHighlightSec;
  }

  getHighlightTime() {
    if ((!this.buffer && !this.mix) || !Number.isFinite(this.duration) || this.duration <= 0) return 0;
    if (this.hotCues[0] !== null && Number.isFinite(this.hotCues[0])) {
      return Math.max(0, Math.min(Math.max(0, this.duration - 0.05), this.hotCues[0]));
    }
    return this.getAutoHighlightTime();
  }

  jumpToHighlight() {
    if (!this.buffer && !this.mix) return false;
    const target = this.getHighlightTime();
    this.seek(target);
    return true;
  }

  // Fast (<1ms) O(N) energy segmentation into intro / verse / chorus / outro sections.
  _computeStructureMap() {
    if ((!this.buffer && !this.mix) || !Number.isFinite(this.duration) || this.duration <= 0) {
      this._structureMap = [];
      this._structureDoneCount = -1;
      this._structurePeaksRef = null;
      return this._structureMap;
    }
    const dur = this.duration;
    const peaks = this.mix?.peaks || this.peaks;
    const doneCount = this.mix?.done ? this.mix.done.size : -1;
    const labels = { intro: "인트로", verse: "벌스", chorus: "하이라이트", outro: "아웃트로" };
    const defaultSections = () => [
      { startSec: 0, endSec: Math.round(dur * 0.15 * 100) / 100, type: "intro", label: labels.intro },
      { startSec: Math.round(dur * 0.15 * 100) / 100, endSec: Math.round(dur * 0.35 * 100) / 100, type: "verse", label: labels.verse },
      { startSec: Math.round(dur * 0.35 * 100) / 100, endSec: Math.round(dur * 0.84 * 100) / 100, type: "chorus", label: labels.chorus },
      { startSec: Math.round(dur * 0.84 * 100) / 100, endSec: Math.round(dur * 100) / 100, type: "outro", label: labels.outro },
    ];
    if (!peaks || peaks.length < 24 || dur < 12) {
      this._structureMap = dur < 12
        ? [{ startSec: 0, endSec: Math.round(dur * 100) / 100, type: "chorus", label: labels.chorus }]
        : defaultSections();
      this._structureDoneCount = doneCount;
      this._structurePeaksRef = peaks || null;
      return this._structureMap;
    }

    const numBuckets = Math.floor(peaks.length / 3);
    const blockCount = Math.max(8, Math.min(32, Math.round(dur / Math.max(4, Math.min(12, dur / 24)))));
    const blockEnergies = new Float32Array(blockCount);
    let maxE = 0;
    let nonZeroBlocks = 0;
    for (let b = 0; b < blockCount; b++) {
      const s0 = Math.floor((b * numBuckets) / blockCount);
      const s1 = Math.max(s0 + 1, Math.floor(((b + 1) * numBuckets) / blockCount));
      let sum = 0;
      for (let i = s0; i < s1; i++) sum += peaks[i * 3];
      const avg = sum / (s1 - s0);
      blockEnergies[b] = avg;
      if (avg > 1e-4) nonZeroBlocks++;
      if (avg > maxE) maxE = avg;
    }

    // If peaks are still mostly unpopulated (early LongMix scan), return clean default map.
    if (maxE <= 1e-4 || nonZeroBlocks < Math.max(3, Math.floor(blockCount * 0.25))) {
      this._structureMap = defaultSections();
      this._structureDoneCount = doneCount;
      this._structurePeaksRef = peaks;
      return this._structureMap;
    }

    const chorusThresh = maxE * 0.72;
    const raw = [];
    for (let b = 0; b < blockCount; b++) {
      const startSec = (b / blockCount) * dur;
      const endSec = ((b + 1) / blockCount) * dur;
      const ratio = (b + 0.5) / blockCount;
      const e = blockEnergies[b];
      let type;
      if (ratio <= 0.18 && e < chorusThresh) type = "intro";
      else if (ratio >= 0.84 && e < chorusThresh) type = "outro";
      else if (e >= chorusThresh) type = "chorus";
      else type = "verse";
      const prev = raw[raw.length - 1];
      if (prev && prev.type === type) {
        prev.endSec = endSec;
      } else {
        raw.push({ startSec, endSec, type, label: labels[type] });
      }
    }

    // Gently snap interior section boundaries to nearest beat (within +-0.35s).
    const spb = this.baseBpm >= 50 && this.baseBpm <= 240 ? 60 / this.baseBpm : 0;
    for (let i = 1; i < raw.length; i++) {
      let edge = raw[i].startSec;
      if (spb > 0) {
        const snapped = this.beatOffset + Math.round((edge - this.beatOffset) / spb) * spb;
        if (snapped > raw[i - 1].startSec + 1 && snapped < raw[i].endSec - 1 && Math.abs(snapped - edge) <= 0.35) {
          edge = snapped;
        }
      }
      edge = Math.round(edge * 100) / 100;
      raw[i - 1].endSec = edge;
      raw[i].startSec = edge;
    }
    if (raw.length) {
      raw[0].startSec = 0;
      raw[raw.length - 1].endSec = Math.round(dur * 100) / 100;
    }

    this._structureMap = raw;
    this._structureDoneCount = doneCount;
    this._structurePeaksRef = peaks;
    return this._structureMap;
  }

  getStructureMap() {
    if ((!this.buffer && !this.mix) || !Number.isFinite(this.duration) || this.duration <= 0) return [];
    const peaks = this.mix?.peaks || this.peaks;
    const doneCount = this.mix?.done ? this.mix.done.size : -1;
    if (
      this._structurePeaksRef !== peaks ||
      this._structureDoneCount !== doneCount ||
      !Array.isArray(this._structureMap) ||
      !this._structureMap.length
    ) {
      return this._computeStructureMap();
    }
    return this._structureMap;
  }

  jumpToSection(delta = 1) {
    if (!this.buffer && !this.mix) return false;
    const sections = this.getStructureMap();
    if (!sections.length) return false;
    const cur = this.getCurrentTime();
    let target = 0;
    if (delta >= 0) {
      const next = sections.find((s) => s.startSec > cur + 0.5);
      target = next ? next.startSec : sections[sections.length - 1].startSec;
    } else {
      let prev = null;
      for (let i = sections.length - 1; i >= 0; i--) {
        if (sections[i].startSec < cur - 1.5) {
          prev = sections[i];
          break;
        }
      }
      target = prev ? prev.startSec : 0;
    }
    this.seek(target);
    return true;
  }

  _clearEchoFreeze() {
    const f = this._echoFreeze;
    if (!f) return;
    this._echoFreeze = null;
    clearTimeout(f.captureTimer);
    clearTimeout(f.timer);
    if (f.gateConnected && f.sendGain && this.nodes?.gateGain) {
      try { this.nodes.gateGain.disconnect(f.sendGain); } catch {}
    }
    if (this.ctx) {
      const now = this.ctx.currentTime;
      f.outGain.gain.cancelScheduledValues(now);
      f.outGain.gain.setValueAtTime(f.outGain.gain.value, now);
      f.outGain.gain.linearRampToValueAtTime(0, now + 0.015);
      f.feedback.gain.cancelScheduledValues(now);
      f.feedback.gain.setValueAtTime(f.feedback.gain.value, now);
      f.feedback.gain.linearRampToValueAtTime(0, now + 0.015);
      if (f.sliceSrc) {
        try { f.sliceSrc.stop(now + 0.016); } catch {}
      }
    } else if (f.sliceSrc) {
      try { f.sliceSrc.stop(); } catch {}
    }
    setTimeout(() => {
      try { f.sliceSrc?.disconnect(); } catch {}
      try { f.sendGain?.disconnect(); } catch {}
      try { f.delay.disconnect(); } catch {}
      try { f.hp.disconnect(); } catch {}
      try { f.lp.disconnect(); } catch {}
      try { f.feedback.disconnect(); } catch {}
      try { f.outGain.disconnect(); } catch {}
    }, 40);
  }

  // True Pioneer DJM Club Echo-Out ("ttan! ... ttan .. ttan . ttan"):
  // Clean single-delay 1/2-beat feedback loop with 260Hz-4.4kHz tone clearing, zero ping-pong bounce.
  triggerEchoFreeze() {
    if ((!this.buffer && !this.mix) || !this.nodes || !this.ctx) return false;
    if (this._echoFreeze) {
      this._clearEchoFreeze();
      if (!this.isPlaying && !this._backspinVoice) this._setAudible(false);
      this.engine.emit("stateChanged");
      return false;
    }
    if (!this.isPlaying) return false;

    const ctx = this.engine.ensureContext();
    const now = ctx.currentTime;
    const beat = 60 / Math.max(40, this.getEffectiveBpm() || 120);
    const echoTime = Math.max(0.24, Math.min(0.46, beat * 0.5));
    const curPos = this.getCurrentTime();
    const playRate = this.getPlaybackRate();

    // Dedicated warm single-delay club echo chain (100% -> 64% -> 41% -> 26% -> 17% -> 11% -> 7%).
    const delay = ctx.createDelay(1.0);
    delay.delayTime.setValueAtTime(echoTime, now);
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 260;
    hp.Q.value = 0.7;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 4400;
    lp.Q.value = 0.7;
    const feedback = ctx.createGain();
    feedback.gain.setValueAtTime(0.64, now);
    const outGain = ctx.createGain();
    outGain.gain.setValueAtTime(1.0, now);

    delay.connect(hp);
    hp.connect(lp);
    lp.connect(feedback);
    feedback.connect(delay);
    feedback.connect(outGain);
    outGain.connect(this.nodes.fxSum);

    const freeze = this._echoFreeze = {
      delay,
      hp,
      lp,
      feedback,
      outGain,
      echoTime,
      sliceSrc: null,
      sendGain: null,
      gateConnected: false,
      captureTimer: null,
      timer: null,
    };

    // Attempt zero-chop instant PCM slice extraction (supports both buffer and buffered LongMix).
    const pcmSrc = this.mix || this.buffer;
    const sr = pcmSrc.sampleRate || ctx.sampleRate;
    const sliceSec = Math.min(echoTime * 0.92, 0.34);
    const sliceFrames = Math.max(256, Math.round(sliceSec * playRate * sr));
    const endSample = Math.min(pcmSrc.length, Math.max(sliceFrames, Math.floor(curPos * sr)));
    const startSample = Math.max(0, endSample - sliceFrames);
    const chCount = Math.max(1, Math.min(2, pcmSrc.numberOfChannels || 1));
    const hasPcm = !this.mix || (typeof this.mix.hasRange === "function" && this.mix.hasRange(startSample, endSample));

    let sliceBuf = null;
    if (hasPcm && endSample - startSample >= 256) {
      const len = endSample - startSample;
      const candidate = ctx.createBuffer(chCount, len, sr);
      const headFade = Math.min(Math.floor(len * 0.2), Math.max(8, Math.round(0.008 * sr)));
      const tailFade = Math.min(Math.floor(len * 0.4), Math.max(16, Math.round(0.028 * sr)));
      let energy = 0;
      for (let c = 0; c < chCount; c++) {
        const dst = candidate.getChannelData(c);
        pcmSrc.copyFromChannel(dst, c, startSample);
        for (let i = 0; i < headFade; i++) dst[i] *= i / headFade;
        for (let i = 0; i < tailFade; i++) {
          const u = i / tailFade;
          dst[len - 1 - i] *= 0.5 - 0.5 * Math.cos(Math.PI * u);
        }
        for (let i = 0; i < len; i += 16) energy += dst[i] * dst[i];
      }
      if (!this.mix || energy > 1e-6) sliceBuf = candidate;
    }

    const scheduleAutoClean = (startSec) => {
      outGain.gain.setTargetAtTime(0, startSec + 2.6, 0.28);
      freeze.timer = setTimeout(() => {
        if (this._echoFreeze === freeze) {
          this._clearEchoFreeze();
          if (!this.isPlaying && !this._backspinVoice) this._setAudible(false);
          this.engine.emit("stateChanged");
        }
      }, 3400);
    };

    if (sliceBuf) {
      // Smoothly fade out & stop live forward track (18ms) and fire the clean slice into direct + delay.
      this.slip.cancel();
      this.offset = curPos;
      if (this.nodes.recordGain) {
        this.nodes.recordGain.gain.cancelScheduledValues(now);
        this.nodes.recordGain.gain.setValueAtTime(this.nodes.recordGain.gain.value, now);
        this.nodes.recordGain.gain.linearRampToValueAtTime(0, now + 0.018);
        this.nodes.recordGain.gain.setValueAtTime(1, now + 0.025);
      }
      this._stopSourceNodeOnly(0.018);
      this.isPlaying = false;
      this._setAudible(true);
      this.nodes.fxSum.gain.cancelScheduledValues(now);
      this.nodes.fxSum.gain.setValueAtTime(1, now);

      const sliceSrc = ctx.createBufferSource();
      sliceSrc.buffer = sliceBuf;
      sliceSrc.playbackRate.value = playRate;
      sliceSrc.connect(outGain);
      sliceSrc.connect(delay);
      freeze.sliceSrc = sliceSrc;
      sliceSrc.start(now);
      scheduleAutoClean(now);
    } else {
      // Fallback for unbuffered LongMix: feed live gateGain into delay for ~0.85 * echoTime then smoothly cut.
      const sendGain = ctx.createGain();
      sendGain.gain.setValueAtTime(0, now);
      sendGain.gain.linearRampToValueAtTime(1, now + 0.006);
      this.nodes.gateGain.connect(sendGain);
      sendGain.connect(delay);
      freeze.sendGain = sendGain;
      freeze.gateConnected = true;
      const captureMs = Math.round(echoTime * 850);
      freeze.captureTimer = setTimeout(() => {
        if (this._echoFreeze !== freeze) return;
        const t = ctx.currentTime;
        sendGain.gain.cancelScheduledValues(t);
        sendGain.gain.setValueAtTime(sendGain.gain.value, t);
        sendGain.gain.linearRampToValueAtTime(0, t + 0.020);
        setTimeout(() => {
          if (freeze.gateConnected && this.nodes?.gateGain) {
            try { this.nodes.gateGain.disconnect(sendGain); } catch {}
            freeze.gateConnected = false;
          }
        }, 30);
        this.slip.cancel();
        if (this.isPlaying) this.offset = this.getCurrentTime();
        if (this.nodes.recordGain) {
          this.nodes.recordGain.gain.cancelScheduledValues(t);
          this.nodes.recordGain.gain.setValueAtTime(this.nodes.recordGain.gain.value, t);
          this.nodes.recordGain.gain.linearRampToValueAtTime(0, t + 0.018);
          this.nodes.recordGain.gain.setValueAtTime(1, t + 0.025);
        }
        this._stopSourceNodeOnly(0.018);
        this.isPlaying = false;
        this._setAudible(true);
        this.nodes.fxSum.gain.cancelScheduledValues(t);
        this.nodes.fxSum.gain.setValueAtTime(1, t);
        scheduleAutoClean(t);
        this.engine.emit("stateChanged");
      }, captureMs);
    }

    this.engine.emit("stateChanged");
    return true;
  }

  // Clear ALL active FX/echo/backspin/halftime/loop/EQ/filter/tune/gate/stem/slip cuts on this deck WITHOUT stopping music!
  clearAllEffects() {
    this.cancelEqSweep();
    this._stopRollClock();
    this._rollReturnLoop = null;
    for (const key of ["echo", "reverb", "flanger", "gate", "hpfSweep", "lpfDive", "roll", "brake"]) {
      this.fx[key] = false;
    }
    this._touchFX = null;
    if (this.buildUpActive) this.setBuildUp(false, false);
    this._clearEchoFreeze();
    this.cancelBackspin();
    this.stopTonePlay();
    this.slip.endCut();
    this.slip.clearRemix();
    const wasBraking = this._brakeActive || Boolean(this._brakeState);
    this._brakeActive = false;
    this._brakeState = null;
    if (this.halftimeActive) {
      this._reanchorClock();
      this.halftimeActive = false;
      this.bpm = this.getEffectiveBpm();
      this._syncRateNode();
    } else if (wasBraking) {
      this._syncRateNode();
    }
    if (this.loopActive) this.exitLoop();
    if (this.syncActive) this.disableSync(true);
    this.eqKill = { high: false, mid: false, low: false };
    this.eq = { high: 0, mid: 0, low: 0 };
    this._applyEQ();
    if (this.tuneSemitones !== 0) this.setTune(0);
    if (this.scratchGateMode) this.setScratchGate(0);
    this.filter = 0;
    this.stemMode = "full";
    this._applyStemMode();
    this._applyFilter();
    this._applyFX();
    if (this.isPlaying && this.nodes && this.ctx) {
      const now = this.ctx.currentTime;
      if (this.nodes.gateGain) {
        this.nodes.gateGain.gain.cancelScheduledValues(now);
        this.nodes.gateGain.gain.setTargetAtTime(1, now, 0.006);
      }
      if (this.nodes.recordGain) {
        this.nodes.recordGain.gain.cancelScheduledValues(now);
        this.nodes.recordGain.gain.setTargetAtTime(1, now, 0.006);
      }
      if (this.nodes.fxSum) {
        this.nodes.fxSum.gain.cancelScheduledValues(now);
        this.nodes.fxSum.gain.setTargetAtTime(1, now, 0.006);
      }
      this._setAudible(true);
    }
    this.engine.emit("stateChanged");
  }

  // Momentary 0.5x slow-motion + 1.8kHz LPF drop.
  setHalftime(active) {
    const next = Boolean(active);
    if (this.halftimeActive === next) return;
    this._reanchorClock();
    this.halftimeActive = next;
    this.bpm = this.getEffectiveBpm();
    this._syncRateNode();
    this._applyFilter();
    this._syncTempoFx();
    this.engine.emit("stateChanged");
  }

  // Pitch-Play Hot Cue 1 across an 8-note diatonic scale: [-2, 0, +2, +4, +5, +7, +9, +12].
  stopTonePlay() {
    const v = this._toneVoice;
    if (!v) return;
    this._toneVoice = null;
    if (this.ctx) {
      const now = this.ctx.currentTime;
      v.env.gain.cancelScheduledValues(now);
      v.env.gain.setValueAtTime(v.env.gain.value, now);
      v.env.gain.linearRampToValueAtTime(0, now + 0.012);
      try { v.src.stop(now + 0.016); } catch {}
    } else {
      try { v.src.stop(); } catch {}
    }
  }

  triggerTonePlay(stepIndex) {
    if (!this.buffer || !Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex > 7) return false;
    const scale = [-2, 0, 2, 4, 5, 7, 9, 12];
    const semitones = scale[stepIndex];
    const ctx = this.engine.ensureContext();
    this._setAudible(true);
    const sr = this.buffer.sampleRate;
    const anchorSec = this.hotCues[0] !== null ? this.hotCues[0] : (this.cuePoint || this.getCurrentTime());
    const startSample = Math.max(0, Math.min(this.buffer.length - 256, Math.floor(anchorSec * sr)));
    const maxLen = Math.min(Math.round(sr * 1.25), this.buffer.length - startSample);
    if (maxLen < 256) return false;
    if (this.mix && !this.mix.hasRange(startSample, startSample + Math.min(maxLen, Math.round(sr * 0.5)))) {
      this.mix.prepare(anchorSec);
      return false;
    }
    this.stopTonePlay();
    const chCount = Math.min(2, this.buffer.numberOfChannels);
    const slice = ctx.createBuffer(chCount, maxLen, sr);
    for (let c = 0; c < chCount; c++) {
      this.buffer.copyFromChannel(slice.getChannelData(c), c, startSample);
    }
    const src = ctx.createBufferSource();
    const env = ctx.createGain();
    const rate = Math.max(0.25, Math.min(4.0, this.getPlaybackRate() * Math.pow(2, semitones / 12)));
    const dur = slice.duration / rate;
    const now = ctx.currentTime;
    src.buffer = slice;
    src.playbackRate.value = rate;
    env.gain.setValueAtTime(0, now);
    env.gain.linearRampToValueAtTime(0.95, now + 0.004);
    env.gain.setValueAtTime(0.95, Math.max(now + 0.01, now + dur - 0.035));
    env.gain.linearRampToValueAtTime(0, now + dur);
    src.connect(env);
    env.connect(this.nodes.inputGain);
    const voice = this._toneVoice = { src, env };
    src.onended = () => {
      try { src.disconnect(); env.disconnect(); } catch {}
      if (this._toneVoice === voice) this._toneVoice = null;
    };
    src.start(now);
    return true;
  }

  // Transformer Scratch Auto-Gate: 0=off, 1=1/16, 2=1/32, 3=triplet.
  setScratchGate(mode) {
    const next = Math.max(0, Math.min(3, Math.round(Number(mode) || 0)));
    if (this.scratchGateMode === next) return;
    this.scratchGateMode = next;
    this.slip.updateGate();
    this.engine.emit("stateChanged");
  }

  seek(seconds) {
    if (!this.buffer && !this.mix) return;
    this.slip.cancel();
    const target = Math.max(0, Math.min(this.duration - 0.01, seconds));
    this.mix?.prepare(target);
    if (this.isPlaying) {
      this._startSourceAt(target);
    } else {
      this.offset = target;
    }
    this.engine.emit("stateChanged");
  }

  seekRatio(ratio) {
    if (!this.buffer && !this.mix) return;
    this.seek(Math.max(0, Math.min(1, ratio)) * this.duration);
  }

  beatJump(beats) {
    if (!this.buffer && !this.mix) return;
    const secPerBeat = 60 / Math.max(50, this.baseBpm);
    this.seek(this.getCurrentTime() + beats * secPerBeat);
  }

  nudgePhase(dir) {
    if (!this.buffer && !this.mix) return;
    // Quick 18ms phase micro-shift for effortless manual beatmatching
    this.seek(this.getCurrentTime() + dir * 0.018);
  }

  setDownbeatHere() {
    if (!this.buffer && !this.mix) return;
    this.beatOffset = this.getCurrentTime();
    this._applyFX(true);
    this.engine.emit("stateChanged");
  }

  multiplyBpm(factor) {
    if (!this.buffer && !this.mix) return;
    const next = this.baseBpm * factor;
    if (next >= 55 && next <= 220) {
      this.baseBpm = Math.round(next * 10) / 10;
      this.bpm = this.getEffectiveBpm();
      this._syncTempoFx();
      this.engine.emit("stateChanged");
    }
  }

  cuePress() {
    if (!this.buffer && !this.mix) return;
    this.engine.ensureContext();
    if (this.isPlaying) {
      this.pause();
      this.offset = this.cuePoint;
      this.engine.emit("stateChanged");
    } else {
      const dist = Math.abs(this.offset - this.cuePoint);
      if (dist > 0.08) {
        this.cuePoint = this.offset;
        this.engine.emit("stateChanged");
      } else {
        this._startSourceAt(this.cuePoint);
        this._cuePreviewing = true;
        this.engine.emit("stateChanged");
      }
    }
  }

  cueRelease() {
    if (this._cuePreviewing) {
      this._cuePreviewing = false;
      this.pause();
      this.offset = this.cuePoint;
      this.engine.emit("stateChanged");
    }
  }

  triggerHotCue(index, clear = false) {
    if ((!this.buffer && !this.mix) || index < 0 || index >= 8) return;
    if (clear) {
      this.hotCues[index] = null;
      this.engine.emit("cuesChanged", { deckId: this.id });
      return;
    }
    if (this.hotCues[index] === null) {
      let pos = this.getCurrentTime();
      if (this.engine.quantize) {
        const spb = 60 / Math.max(50, this.baseBpm);
        const nearestBeat = Math.round((pos - this.beatOffset) / spb);
        const snapped = this.beatOffset + nearestBeat * spb;
        if (Math.abs(snapped - pos) < spb * 0.25 && snapped >= 0 && snapped < this.duration) {
          pos = snapped;
        }
      }
      this.hotCues[index] = pos;
      this.engine.emit("cuesChanged", { deckId: this.id });
    } else {
      const target = this.hotCues[index];
      if (this.isPlaying) this._startSourceAt(target);
      else {
        this.offset = target;
        this.play(false);
      }
    }
    this.engine.emit("stateChanged");
  }

  setAutoLoop(beats) {
    if (!this.buffer && !this.mix) return;
    if (this.loopActive && this.loopBeats === beats) {
      this.exitLoop();
      return;
    }
    const secPerBeat = 60 / Math.max(50, this.baseBpm);
    let start = this.getCurrentTime();
    if (this.engine.quantize) {
      const nearest = Math.round((start - this.beatOffset) / secPerBeat);
      const snapped = this.beatOffset + nearest * secPerBeat;
      if (Math.abs(snapped - start) < secPerBeat * 0.25 && snapped >= 0) {
        start = snapped;
      }
    }
    const end = Math.min(this.duration - 0.01, start + secPerBeat * beats);
    if (end <= start + 0.025) return;
    this._reanchorClock();
    this.loopBeats = beats;
    this.loopStart = start;
    this.loopEnd = end;
    this.loopActive = true;
    this.mix?.updateLoop();
    if (this.isPlaying && this.source) {
      this.source.loop = true;
      this.source.loopStart = this.loopStart;
      this.source.loopEnd = this.loopEnd;
    }
    this.engine.emit("stateChanged");
  }

  setLoopIn() {
    if (!this.buffer && !this.mix) return;
    this._reanchorClock();
    this.loopStart = this.getCurrentTime();
    if (this.loopEnd <= this.loopStart + 0.05) {
      this.loopEnd = Math.min(this.duration - 0.01, this.loopStart + (60 / Math.max(50, this.baseBpm)) * 4);
    }
    if (this.loopActive) this.mix?.updateLoop();
    this.engine.emit("stateChanged");
  }

  setLoopOut() {
    if (!this.buffer && !this.mix) return;
    const cur = this.getCurrentTime();
    if (cur > this.loopStart + 0.05) {
      this._reanchorClock();
      this.loopEnd = cur;
      this.loopActive = true;
      this.mix?.updateLoop();
      if (this.isPlaying && this.source) {
        this.source.loop = true;
        this.source.loopStart = this.loopStart;
        this.source.loopEnd = this.loopEnd;
      }
      this.engine.emit("stateChanged");
    }
  }

  halveOrDoubleLoop(factor) {
    if (!this.buffer && !this.mix) return;
    if (!this.loopActive) {
      this.setAutoLoop(4);
      return;
    }
    this._reanchorClock();
    const nextBeats = Math.max(0.0625, Math.min(32, this.loopBeats * factor));
    const secPerBeat = 60 / Math.max(50, this.baseBpm);
    this.loopBeats = nextBeats;
    this.loopEnd = Math.min(this.duration - 0.01, this.loopStart + secPerBeat * nextBeats);
    this.mix?.updateLoop();
    if (this.isPlaying && this.source) {
      this.source.loopStart = this.loopStart;
      this.source.loopEnd = this.loopEnd;
    }
    this.engine.emit("stateChanged");
  }

  exitLoop() {
    if (!this.loopActive) return;
    const cur = this.getCurrentTime();
    this.loopActive = false;
    // A released roll continues from the current loop phase. Reuse the
    // running source so ALL OFF cannot retrigger a deck or end a jog hold.
    if (this.source) this.source.loop = false;
    if (this.mix?.loopVoice) this.mix.updateLoop();
    if (this.isPlaying && this.ctx) {
      this.offset = cur;
      this.startedAt = this.ctx.currentTime;
    }
    this.engine.emit("stateChanged");
  }

  setPitch(normalized, opts = null) {
    if (this.isPlaying && this.ctx) {
      this.offset = this.getCurrentTime();
      this.startedAt = this.ctx.currentTime;
    }
    if (!opts?.keepSync) this.syncActive = false;
    this.pitch = Math.max(-1, Math.min(1, normalized));
    this.bpm = this.getEffectiveBpm();
    this._syncRateNode();
    this._syncTempoFx();
    this.engine.emit("stateChanged");
  }

  setPitchRange(range) {
    if (this.isPlaying && this.ctx) {
      this.offset = this.getCurrentTime();
      this.startedAt = this.ctx.currentTime;
    }
    this.pitchRange = range;
    this.bpm = this.getEffectiveBpm();
    this._syncRateNode();
    this._syncTempoFx();
    this.engine.emit("stateChanged");
  }

  disableSync(resetPitch = true) {
    this.syncActive = false;
    if (resetPitch) {
      this.pitchRange = this._preSyncPitchRange || 0.08;
      this.setPitch(0);
    } else {
      this.engine.emit("stateChanged");
    }
  }

  toggleSync(otherDeck, alignPhase = true) {
    if (this.syncActive) {
      this.disableSync(true);
      return "off";
    }
    return this.syncTo(otherDeck, alignPhase) ? "on" : "fail";
  }

  // True Phase-Locked Beat Sync with smart octave folding & +-35% musical clamp!
  syncTo(otherDeck, alignPhase = true) {
    const hasAudio = (d) => Boolean(d && (d.buffer || d.mix));
    if (!hasAudio(this) || !hasAudio(otherDeck)) return false;
    const targetBpm = otherDeck.getEffectiveBpm();
    if (!(targetBpm > 0) || !(this.baseBpm > 0)) return false;

    const rawRatio = targetBpm / this.baseBpm;
    const candidates = [rawRatio];
    // Fold only true half-time (e.g. 68 vs 136 -> 1.00) or double-time (160 vs 80 -> 1.00) pairs;
    // NEVER flip a fast->slow match (e.g. 130->85) into a chipmunk speedup!
    if (rawRatio < 0.62 && Math.abs(rawRatio * 2 - 1) <= 0.22) {
      candidates.push(rawRatio * 2);
    }
    if (rawRatio > 1.55 && Math.abs(rawRatio / 2 - 1) <= 0.25) {
      candidates.push(rawRatio / 2);
    }
    let ratio = candidates[0];
    let bestDist = Math.abs(Math.log2(Math.max(0.05, ratio)));
    for (let i = 1; i < candidates.length; i++) {
      const dist = Math.abs(Math.log2(Math.max(0.05, candidates[i])));
      if (dist < bestDist) {
        bestDist = dist;
        ratio = candidates[i];
      }
    }
    ratio = Math.max(0.65, Math.min(1.35, ratio));

    if (!this.syncActive) {
      this._preSyncPitchRange = this.pitchRange || 0.08;
    }
    const neededDelta = ratio - 1;
    const absDelta = Math.abs(neededDelta);
    const baseRange = this._preSyncPitchRange || 0.08;
    this.pitchRange = absDelta > 0.16
      ? 0.35
      : absDelta > 0.08
        ? Math.max(0.16, baseRange)
        : Math.max(0.08, baseRange);
    this.setPitch(neededDelta / this.pitchRange, { keepSync: true });
    this.syncActive = true;

    if (alignPhase && otherDeck.isPlaying) {
      const otherPhase = otherDeck.getBeatInfo().phaseInBeat;
      const myInfo = this.getBeatInfo();
      let err = otherPhase - myInfo.phaseInBeat;
      if (err > 0.5) err -= 1;
      if (err < -0.5) err += 1;
      const targetPos = this.getCurrentTime() + err * myInfo.secPerBeat;
      if (targetPos >= 0 && targetPos < this.duration - 0.05) {
        this.seek(targetPos);
      }
    }
    this.engine.emit("stateChanged");
    return true;
  }

  tapBpm() {
    const now = performance.now();
    this._tapTimes = this._tapTimes.filter((t) => now - t < 3500);
    this._tapTimes.push(now);
    if (this._tapTimes.length >= 2) {
      let sum = 0;
      for (let i = 1; i < this._tapTimes.length; i++) {
        sum += this._tapTimes[i] - this._tapTimes[i - 1];
      }
      const measured = 60000 / (sum / (this._tapTimes.length - 1));
      if (measured >= 55 && measured <= 210) {
        this.baseBpm = Math.round(measured * 10) / 10;
        this.bpm = this.getEffectiveBpm();
        this._syncTempoFx();
        this.engine.emit("stateChanged");
      }
    }
  }

  jogTouch(pressed, scratchEnabled) {
    this.isTouchingJog = pressed;
    if (pressed && scratchEnabled) { this._setAudible(true); this.slip.start(); }
    else this.slip.release();
    this.engine.emit("stateChanged");
  }

  jogTurn(delta, isScratchMode, sensitivity = 1.0) {
    if (!delta) return;
    this.jogAngle = (this.jogAngle + delta * 1.6) % 360;
    if (!this.buffer && !this.mix) return;
    if (isScratchMode) {
      if (!this.slip.hand) this._setAudible(true);
      this.slip.move(delta, sensitivity);
    } else if (!this.isPlaying) {
      this.seek(this.offset + delta * .011 * sensitivity);
    } else {
      if (this.ctx) {
        this.offset = this.getCurrentTime();
        this.startedAt = this.ctx.currentTime;
      }
      this.bendOffset = Math.max(-0.12, Math.min(0.12, delta * 0.016 * sensitivity));
      this._syncRateNode();
      clearTimeout(this.bendTimer);
      this.bendTimer = setTimeout(() => {
        if (this.isPlaying && this.ctx) {
          this.offset = this.getCurrentTime();
          this.startedAt = this.ctx.currentTime;
        }
        this.bendOffset = 0;
        this._syncRateNode();
      }, 105);
    }
  }

  _playScratchGrain(posSec, delta, destination) {
    const nowMs = performance.now();
    if (this._lastScratchGrainMs && nowMs - this._lastScratchGrainMs < 28) return;
    this._lastScratchGrainMs = nowMs;
    try {
      const ctx = this.ctx;
      const sr = this.buffer.sampleRate;
      const grainDur = 0.068;
      const grainSamples = Math.max(256, Math.floor(sr * grainDur));
      const startSample = Math.max(0, Math.min(this.buffer.length - grainSamples - 1, Math.floor(posSec * sr)));
      if (startSample < 0 || startSample + grainSamples > this.buffer.length) return;

      const chCount = Math.min(2, this.buffer.numberOfChannels);
      const grainBuf = ctx.createBuffer(chCount, grainSamples, sr);
      const reverse = delta < 0;
      for (let c = 0; c < chCount; c++) {
        const srcData = new Float32Array(grainSamples);
        this.buffer.copyFromChannel(srcData,c,startSample);
        const dstData = grainBuf.getChannelData(c);
        for (let i = 0; i < grainSamples; i++) {
          const win = Math.sin((Math.PI * i) / grainSamples); // Smooth Hann-like clickless envelope
          const srcIdx = reverse ? grainSamples - 1 - i : i;
          dstData[i] = srcData[srcIdx] * win;
        }
      }
      const gSrc = ctx.createBufferSource();
      gSrc.buffer = grainBuf;
      const speed = Math.max(0.55, Math.min(2.6, 0.7 + Math.abs(delta) * 0.22));
      gSrc.playbackRate.value = speed;
      const gGain = ctx.createGain();
      gGain.gain.value = 0.9;
      gSrc.connect(gGain);
      gGain.connect(destination);
      gSrc.start();
    } catch {
      // ignore transient audio errors
    }
  }

  _syncRateNode() {
    if (this.mix && !this._brakeActive) this.mix.setRate(this.getPlaybackRate());
    if (this.source && this.ctx && !this._brakeActive) {
      this.source.playbackRate.setTargetAtTime(this.getPlaybackRate(), this.ctx.currentTime, 0.012);
    }
    if (this.keyLock) {
      this._updatePitchShifter();
    }
  }

  setVolume(v) {
    const raw = Math.max(0, Math.min(1, v));
    this.volume = raw <= 0.015 ? 0 : raw >= 0.985 ? 1 : raw;
    if (this.nodes && this.ctx) {
      const now = this.ctx.currentTime;
      if (this.volume === 0) {
        this.nodes.channelFader.gain.cancelScheduledValues(now);
        this.nodes.channelFader.gain.setTargetAtTime(0, now, 0.005);
      } else {
        this.nodes.channelFader.gain.setTargetAtTime(this.volume, now, 0.01);
      }
    }
    this.engine.emit("stateChanged");
  }

  // Quick songs retain the hardware trim knob, but measured tracks use the
  // source loudness calibration in place of the normal deck auto-gain.
  setQuickSong(profile, level) {
    this.quickSong = {profile,level,next:0};
    this._applyInputLevel(this.offset || 0, !this.isPlaying);
  }

  setQuickVolume(level) {
    if (!this.quickSong) return;
    this.quickSong.level=level;
    this._applyInputLevel(this.getCurrentTime());
  }

  _applyInputLevel(position, immediate=false, smoothing=.012) {
    if (!this.ctx || !this.nodes) return;
    const t = this.ctx.currentTime;
    const q = this.quickSong;
    let level = this.gain;
    if (q) {
      level *= q.level;
      if (q.profile) {
        const {gains,stepSec} = q.profile;
        const x = Math.max(0,Math.min(gains.length-1,position/stepSec));
        const i = Math.floor(x);
        const factor = gains[i] + ((gains[i+1] ?? gains[i])-gains[i])*(x-i);
        level *= factor / this.loadedGain;
      }
      q.next = t + .08;
    }
    const param = this.nodes.inputGain.gain;
    if(immediate){
      param.cancelScheduledValues(t);
      param.setValueAtTime(level,t);
    }else param.setTargetAtTime(level,t,smoothing);
  }


  setGain(g) {
    this.gain = Math.max(0.25, Math.min(2.0, g));
    if (this.nodes && this.ctx) {
      this.slip.updateHeadroom();
      this._applyInputLevel(this.quickSong ? this.getCurrentTime() : 0);
    }
    this.engine.emit("stateChanged");
  }

  setPfl(active) {
    this.pfl = Boolean(active);
    this._applyPfl();
    this.engine.emit("stateChanged");
  }

  _applyPfl() {
    if (!this.nodes || !this.ctx) return;
    this.nodes.pflGain.gain.setTargetAtTime(this.pfl ? 0.9 : 0, this.ctx.currentTime, 0.015);
  }

  cancelEqSweep() {
    if (this._eqSweepTimer) {
      clearInterval(this._eqSweepTimer);
      this._eqSweepTimer = null;
    }
    this.eqSweepMode = null;
  }

  autoSweepEQ(mode = "allDown", durationSec = 4.0) {
    const targetsByMode = {
      allDown: { high: -1, mid: -1, low: -1 },
      lowDown: { low: -1 },
      highMidDown: { high: -1, mid: -1 },
      restore: { high: 0, mid: 0, low: 0 },
    };
    const targets = targetsByMode[mode];
    if (!targets) return false;
    this.cancelEqSweep();

    const durMs = Math.max(0.4, Math.min(16, Number(durationSec) || 4.0)) * 1000;
    const startEq = { high: this.eq.high, mid: this.eq.mid, low: this.eq.low };
    const startFilter = this.filter;
    const sweepFilter = mode === "restore";
    const bands = Object.keys(targets);

    if (mode === "restore") {
      this.eqKill = { high: false, mid: false, low: false };
      this._applyEQ();
    }

    this.eqSweepMode = mode;
    const startedAt = performance.now();
    this.engine.emit("stateChanged");

    this._eqSweepTimer = setInterval(() => {
      const t = Math.min(1, (performance.now() - startedAt) / durMs);
      const eased = 0.5 - 0.5 * Math.cos(Math.PI * t);
      for (const b of bands) {
        this.eq[b] = t >= 1 ? targets[b] : startEq[b] + (targets[b] - startEq[b]) * eased;
      }
      if (sweepFilter) {
        this.filter = t >= 1 ? 0 : startFilter * (1 - eased);
      }
      this._applyEQ();
      if (sweepFilter) this._applyFilter();
      if (t >= 1) {
        this.cancelEqSweep();
      }
      this.engine.emit("stateChanged");
    }, 33);
    return true;
  }

  setEQ(band, val) {
    if (!(band in this.eq)) return;
    if (this._eqSweepTimer) this.cancelEqSweep();
    this.eq[band] = Math.max(-1, Math.min(1, val));
    this._applyEQ();
    this.engine.emit("stateChanged");
  }

  toggleEQKill(band) {
    if (!(band in this.eqKill)) return;
    this.eqKill[band] = !this.eqKill[band];
    this._applyEQ();
    this.engine.emit("stateChanged");
  }

  resetEQ() {
    this.cancelEqSweep();
    this.eq = { high: 0, mid: 0, low: 0 };
    this.eqKill = { high: false, mid: false, low: false };
    this._applyEQ();
    this.engine.emit("stateChanged");
  }

  resetEQAndFilter() {
    this.cancelEqSweep();
    this.eq = { high: 0, mid: 0, low: 0 };
    this.eqKill = { high: false, mid: false, low: false };
    this.filter = 0;
    this._applyEQ();
    this._applyFilter();
    this.engine.emit("stateChanged");
  }

  _applyEQ() {
    if (!this.nodes || !this.ctx) return;
    const toDb = (v, killed) => (killed ? -40 : v < 0 ? v * 36 : v * 12);
    const now = this.ctx.currentTime;
    this.nodes.eqLow.gain.setTargetAtTime(toDb(this.eq.low, this.eqKill.low), now, 0.015);
    this.nodes.eqMid.gain.setTargetAtTime(toDb(this.eq.mid, this.eqKill.mid), now, 0.015);
    this.nodes.eqHigh.gain.setTargetAtTime(toDb(this.eq.high, this.eqKill.high), now, 0.015);
  }

  setFilter(val) {
    if (this._eqSweepTimer && this.eqSweepMode === "restore") this.cancelEqSweep();
    this.filter = Math.max(-1, Math.min(1, val));
    this._applyFilter();
    this.engine.emit("stateChanged");
  }

  // Momentary overlay. Keep the underlying knobs live, including MIDI changes
  // made while touching the pad. No mixer, deck or remote state is overwritten.
  setTouchFX(filter = null, echo = 0) {
    const old = this._touchFX;
    this._touchFX = filter === null ? null : {
      filter: Math.max(-1, Math.min(1, Number(filter) || 0)),
      echo: Math.max(0, Math.min(1, Number(echo) || 0)),
    };
    if (old?.filter !== this._touchFX?.filter) this._applyFilter();
    if (old?.echo !== this._touchFX?.echo) this._applyFX(false, true);
  }

  _applyFilter() {
    if (!this.nodes || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.halftimeActive && !this._touchFX) {
      this.nodes.lpf.frequency.setTargetAtTime(1800, now, 0.02);
      this.nodes.lpf.Q.setTargetAtTime(1.8, now, 0.02);
      this.nodes.hpf.frequency.setTargetAtTime(20, now, 0.02);
      this.nodes.hpf.Q.setTargetAtTime(0.7, now, 0.02);
      return;
    }
    let f = this.filter;
    const amount = 1 - (1 - this.fx.wet) ** 2.65;
    if (this.fx.hpfSweep) f += (.94 - f) * amount;
    if (this.fx.lpfDive) f += (-.94 - f) * amount;
    if (this._touchFX) f = this._touchFX.filter;
    const sweep = !this._touchFX && this.fx.wet > 0 && (this.fx.hpfSweep || this.fx.lpfDive);
    const speed = sweep ? Math.min(.12, 9 / Math.max(25, this.getEffectiveBpm() || 120)) : .02;

    if (Math.abs(f) < 0.03) {
      this.nodes.lpf.frequency.setTargetAtTime(20000, now, 0.02);
      this.nodes.lpf.Q.setTargetAtTime(0.7, now, 0.02);
      this.nodes.hpf.frequency.setTargetAtTime(20, now, 0.02);
      this.nodes.hpf.Q.setTargetAtTime(0.7, now, 0.02);
    } else if (f < 0) {
      const amt = -f;
      const cutoff = 20000 * Math.pow(120 / 20000, amt);
      this.nodes.lpf.frequency.setTargetAtTime(cutoff, now, speed);
      this.nodes.lpf.Q.setTargetAtTime(.7 + amt * (sweep ? 4.2 : 2.7), now, 0.02);
      this.nodes.hpf.frequency.setTargetAtTime(20, now, 0.02);
      this.nodes.hpf.Q.setTargetAtTime(.7, now, .02);
    } else {
      const amt = f;
      const cutoff = 25 * Math.pow(8500 / 25, amt);
      this.nodes.hpf.frequency.setTargetAtTime(cutoff, now, speed * (sweep ? 2 : 1));
      this.nodes.hpf.Q.setTargetAtTime(.7 + amt * (sweep ? 4.2 : 2.7), now, 0.02);
      this.nodes.lpf.frequency.setTargetAtTime(20000, now, 0.02);
      this.nodes.lpf.Q.setTargetAtTime(.7, now, .02);
    }
  }

  _restoreFxLoop(saved) {
    if (!saved) { this.exitLoop(); return; }
    this.loopStart = saved.start;
    this.loopEnd = saved.end;
    this.loopBeats = saved.beats;
    this.loopActive = true;
    this.mix?.updateLoop();
    if (this.source) {
      this.source.loopStart = saved.start;
      this.source.loopEnd = saved.end;
      this.source.loop = true;
    }
  }

  _stopRollClock() {
    if (!this._rollClock) return;
    this._rollClock.onended = null;
    this._rollClock.stop();
    this._rollClock = null;
  }

  _advanceRoll(beats) {
    if (!this.ctx || !this.isPlaying || !this.loopActive || this.loopBeats !== beats || beats <= .0625) return;
    const clock = this._rollClock = this.ctx.createConstantSource();
    clock.onended = () => {
      if (this._rollClock !== clock) return;
      this._rollClock = null;
      if (!this.fx.roll || !this.isPlaying || !this.loopActive || this.loopBeats !== beats || this.slip.hand) return;
      this.halveOrDoubleLoop(.5);
      this._advanceRoll(beats / 2);
    };
    clock.start();
    clock.stop(this.ctx.currentTime + 4 * beats * 60 / Math.max(25, this.getEffectiveBpm() || 120));
  }

  setFX(name, active) {
    if (name === "roll" && active && this.buildUpActive) return;
    if (typeof this.fx[name] !== "boolean") return;
    const next = Boolean(active);
    if (this.fx[name] === next) return;
    this.fx[name] = next;
    if (name === "hpfSweep" && next) this.fx.lpfDive = false;
    if (name === "lpfDive" && next) this.fx.hpfSweep = false;

    if (name === "roll") {
      if (next) {
        this._rollReturnLoop = this.loopActive ? { start: this.loopStart, end: this.loopEnd, beats: this.loopBeats } : null;
        if (!this.loopActive || this.loopBeats !== .25) this.setAutoLoop(.25);
        this._advanceRoll(.25);
      } else {
        this._stopRollClock();
        this._restoreFxLoop(this._rollReturnLoop);
        this._rollReturnLoop = null;
      }
    } else if (name === "brake") {
      this._triggerVinylBrake(next);
    }

    this._applyFilter();
    this._applyFX();
    this.engine.emit("stateChanged");
  }

  toggleFX(name) {
    if (!(name in this.fx)) return;
    this.setFX(name, !this.fx[name]);
  }

  _triggerVinylBrake(active) {
    if (this.mix && this.isPlaying) {
      this._brakeActive = active;
      this.mix.ramp(active ? .1 : this.getPlaybackRate(), active ? .42 : .13);
      return;
    }
    if (!this.source || !this.ctx || !this.isPlaying) return;
    const now = this.ctx.currentTime, rate = this.source.playbackRate;
    const curPos = this.getCurrentTime();
    const start = Math.max(.05, rate.value);
    const targetRate = active ? .05 : this.getPlaybackRate();
    const dur = active ? .42 : .13;
    this._brakeActive = active;
    this._brakeState = { startTime: now, fromRate: start, toRate: targetRate, dur, startOffset: curPos };
    this.offset = curPos;
    this.startedAt = now;
    rate.cancelScheduledValues(now);
    rate.setValueAtTime(start, now);
    rate.exponentialRampToValueAtTime(targetRate, now + dur);
  }

  setFXWet(wet) {
    this.fx.wet = Math.max(0, Math.min(1, Number(wet) || 0));
    this._applyFilter();
    this._applyFX();
    this.engine.emit("stateChanged");
  }

  setFXParam(param) {
    this.fx.param = Math.max(0, Math.min(1, Number(param) || 0));
    this._applyFX();
    this.engine.emit("stateChanged");
  }

  _syncTempoFx() {
    this._applyFX();
  }

  _applyFX(realign = false, echoOnly = false) {
    if (!this.nodes || !this.ctx) return;
    const now = this.ctx.currentTime;
    const running = this.isPlaying && !this.slip.hand;
    const w = running ? this.fx.wet : 0;
    const step = Math.min(3, Math.floor(this.fx.param * 4));
    const beat = 60 / Math.max(25, this.getEffectiveBpm() || 120);
    const layers = Number(this.fx.echo) + Number(this.fx.reverb) + Number(this.fx.flanger);
    const level = w / Math.sqrt(Math.max(1, layers));
    for (const name of ["gate", "echo", "reverb", "flanger"]) {
      if (echoOnly && name !== "echo") continue;
      const touched = name === "echo" && this._touchFX && running;
      if (!touched && (!w || !this.fx[name])) {
        this._releaseFX(name);
        continue;
      }
      // Keep an existing delay warm while dragging across the quiet edge.
      if (touched && !this._touchFX.echo && !this.nodes.echo) continue;
      const beats = name === "echo" ? (step + 1) / 4
        : name === "reverb" ? (1 << step) / 64
        : name === "gate" ? (1 << step) / 4 : 2 << step;
      const period = beat * beats;
      let b = this.nodes[name];
      // Rebuild large delay jumps rather than sweeping playback pitch across
      // the old recording. Keep reverb's ConvolverNode persistent without re-FFTing.
      const needRebuild = name !== "reverb" && b && (realign || b.beats !== beats || Math.abs(period / b.period - 1) > .12);
      if (needRebuild) {
        this._releaseFX(name);
        b = null;
      }
      if (!b) b = this.nodes[name] = this._createFX(name, beats, period);
      if (b.period !== period || b.beats !== beats) {
        if (b.voice) b.voice.playbackRate.setValueAtTime(b.voice.buffer.duration / period, now);
        else b.delay.delayTime.setTargetAtTime(period, now, .025);
        if (b.bounce) b.bounce.delayTime.setTargetAtTime(period * .5, now, .025);
        b.period = period;
        b.beats = beats;
      }
      const strength = touched ? this._touchFX.echo : w;
      if (b.feedback) b.feedback.gain.setTargetAtTime(name === "echo" ? .30 + .31 * strength : .26 + .30 * strength, now, .012);
      const target = name === "gate" ? .99 * (1 - (1 - w) ** 4)
        : touched ? .76 * strength / Math.sqrt(layers + (this.fx.echo ? 0 : 1))
        : level * (name === "echo" ? .76 : name === "flanger" ? 1.10 : 2.4);
      b.output.gain.setTargetAtTime(target, now, name === "gate" ? .004 : .010);
    }
  }

  getVuLevel() {
    if (!this.nodes || (!this.isPlaying && !this.slip.hand && !this._echoFreeze && !this._backspinVoice && !this._toneVoice)) return 0;
    const buf = this.nodes.vuData;
    this.nodes.analyser.getByteTimeDomainData(buf);
    let sumSq = 0;
    for (let i = 0; i < buf.length; i += 2) {
      const v = (buf[i] - 128) / 128;
      sumSq += v * v;
    }
    return Math.min(1, Math.sqrt(sumSq / (buf.length / 2)) * 2.4);
  }

  // Zero-allocation kick/bass transient pulse (0..1) from existing analyser low bins 0..4.
  getKickPulse() {
    if (!this.nodes || !this.nodes.freqData || (!this.isPlaying && !this.slip.hand)) {
      this._kickPrev = 0;
      return 0;
    }
    const f = this.nodes.freqData;
    this.nodes.analyser.getByteFrequencyData(f);
    const low = (f[0] * 0.42 + f[1] * 0.30 + f[2] * 0.14 + f[3] * 0.08 + f[4] * 0.06) / 255;
    const prev = this._kickPrev || 0;
    this._kickPrev = prev * 0.72 + low * 0.28;
    const transient = Math.max(0, low - prev * 0.82) * 1.9;
    return Math.max(0, Math.min(1, low * 0.55 + transient));
  }

  getSnapshot() {
    if (this.isPlaying && this.quickSong?.profile?.gains.length > 1 && this.ctx.currentTime >= this.quickSong.next) {
      this._applyInputLevel(this.getCurrentTime(),false,.055);
    }
    const hasAudio = Boolean(this.buffer || this.mix);
    const beat = hasAudio ? this.getBeatInfo() : { beatInBar: 1, phaseInBeat: 0, beatIndex: 0 };
    const effKey = this.getEffectiveKey();
    return {
      id: this.id,
      loaded: hasAudio,
      trackId: this.track ? this.track.id : null,
      title: this.track ? this.track.title : "트랙 없음",
      artist: this.track ? this.track.artist : "",
      thumbnail: this.track ? this.track.thumbnail || "" : "",
      source: this.track ? this.track.source || "local" : "local",
      hasVideo: Boolean(this.track && this.track.hasVideo),
      videoUrl: this.track && this.track.hasVideo ? this.track.url || "" : "",
      isPlaying: this.isPlaying,
      currentTime: this.getCurrentTime(),
      duration: this.duration,
      bpm: Math.round(this.getEffectiveBpm() * 10) / 10,
      baseBpm: Math.round(this.baseBpm * 10) / 10,
      beatOffset: this.beatOffset,
      beatInBar: beat.beatInBar,
      phaseInBeat: beat.phaseInBeat,
      musicalKey: this.musicalKey ? this.musicalKey.label : "",
      effectiveKey: effKey ? effKey.label : "",
      keyCamelot: effKey ? effKey.camelot : "",
      keyLock: this.keyLock,
      tuneSemitones: this.tuneSemitones,
      stemMode: this.stemMode,
      buildUpActive: this.buildUpActive,
      pitch: this.pitch,
      pitchRange: this.pitchRange,
      syncActive: Boolean(this.syncActive),
      playbackRate: this.getPlaybackRate(),
      volume: this.volume,
      gain: this.gain,
      eq: { ...this.eq },
      eqKill: { ...this.eqKill },
      eqSweepMode: this.eqSweepMode,
      filter: this.filter,
      pfl: this.pfl,
      cuePoint: this.cuePoint,
      hotCues: [...this.hotCues],
      autoHighlightSec: this.getAutoHighlightTime(),
      highlightSec: this.getHighlightTime(),
      sections: this.getStructureMap(),
      loopActive: this.loopActive,
      loopBeats: this.loopBeats,
      fx: { ...this.fx },
      vu: this.getVuLevel(),
      kick: this.getKickPulse(),
      isTouchingJog: this.isTouchingJog,
      scratchHeld: Boolean(this.slip.hand),
      slipGhostTime: this.slip.getSlipGhostPosition(),
      halftimeActive: this.halftimeActive,
      scratchGateMode: this.scratchGateMode,
      echoFreezeActive: Boolean(this._echoFreeze),
      fadeOutActive: this.fadeOutActive,
    };
  }
}

export class DJAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterInput = null;
    this.pflBus = null;
    this.previewMonitorBus = null;
    this.masterGain = null;
    this.masterLimiter = null;
    this.masterAnalyser = null;
    this.masterVuData = null;
    this.isRecording = false;

    this.crossfader = 0.5;
    this.crossfaderCurve = "smooth";
    this.masterVolume = 0.9;
    this.samplerVolume = 1.25;
    this.beatVolume = 1.0;
    this.scratchMode = true;
    this.trueSlipMode = false;
    this.talkoverActive = false;
    this.talkoverDb = -14;
    this.talkoverGain = null;
    this.stemMashupActive = false;
    this._masterFreqData = null;
    this.quantize = true;
    this.autoGain = true;
    this.splitMonoCue = false;
    // Pro Headphone / Earphone Monitor Routing:
    // 'off' | 'separate' (2nd audio device via setSinkId) | 'multichannel' (Hercules Ch 3-4) | 'split' (L=Master, R=PFL)
    this.monitorMode = "off";
    this.monitorDeviceId = "";
    this.headphoneVolume = 0.9;
    this.cueMix = 0; // 0 = PFL only, 0.5 = 50/50, 1 = Master only
    this._monitorAudioEl = null;
    this._monitorRevision = 0;
    this._headphoneContext = this._headphoneBridge = null;
    this._outputChange = null;
    this._reverbImpulse = null;

    this.customSamples = new Array(8).fill(null);
    this._liveLoops = [0, 1].map((slot) => ({
      slot,
      buffer: null,
      loaded: false,
      playing: false,
      label: "",
      beats: 4,
      volume: 0.85,
      rate: 1,
      src: null,
      gain: null,
    }));

    this.deckA = new DJDeck("A", this);
    this.deckB = new DJDeck("B", this);

    this.listeners = new Map();
    this._autoMixTimer = null;
    this._xfGlideTimer = null;
    this.autoMixActive = false;
    this.autoMixStyle = "smooth"; // smooth | bassSwap | echoOut | filterWash | backspin
    this.autoDjEnabled = false;
    this._autoDjBusy = false;
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
  }

  emit(event, detail) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(detail);
      } catch (e) {
        console.error(e);
      }
    }
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: "interactive" });
      this.vinylReady = false;
      if (this.ctx.audioWorklet) {
        this.ctx.audioWorklet.addModule(new URL("./vinyl-worklet.js", import.meta.url))
          .then(() => { this.vinylReady = true; })
          .catch(() => { this.vinylReady = false; });
      }

      this.masterInput = this.ctx.createGain();
      this.pflBus = this.ctx.createGain();
      this.pflBus.gain.value = 0; // Open only after a monitor route is ready.
      this.previewMonitorBus = this.ctx.createGain();
      this.previewMonitorBus.gain.value = 0; // Dedicated headphone preview bus (bypasses cueMix, muted when monitor is off).

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;

      this.talkoverGain = this.ctx.createGain();
      this.talkoverGain.gain.value = this.talkoverActive ? Math.pow(10, this.talkoverDb / 20) : 1;

      this.masterLimiter = this.ctx.createDynamicsCompressor();
      this.masterLimiter.threshold.value = -2;
      this.masterLimiter.knee.value = 6;
      this.masterLimiter.ratio.value = 12;
      this.masterLimiter.attack.value = 0.003;
      this.masterLimiter.release.value = 0.12;

      this.masterAnalyser = this.ctx.createAnalyser();
      this.masterAnalyser.fftSize = 128;
      this.masterAnalyser.smoothingTimeConstant = 0.72;
      // Force stereo speaker upmix so mono tracks/SFX reach both L+R before 4CH ChannelSplitterNode.
      this.masterAnalyser.channelCount = 2;
      this.masterAnalyser.channelCountMode = "explicit";
      this.masterAnalyser.channelInterpretation = "speakers";
      this.masterVuData = new Uint8Array(this.masterAnalyser.fftSize);
      this._masterFreqData = new Uint8Array(this.masterAnalyser.frequencyBinCount);

      // Dedicated Headphone Monitor Bus (lazy MediaStreamDestination -> 0% WebRTC audio-thread overhead when idle!)
      this.monitorPflGain = this.ctx.createGain();
      this.monitorMasterGain = this.ctx.createGain();
      this.monitorOutGain = this.ctx.createGain();
      // Force stereo speaker upmix so mono PFL/preview audio reaches both headphone ears in 4CH mode.
      this.monitorOutGain.channelCount = 2;
      this.monitorOutGain.channelCountMode = "explicit";
      this.monitorOutGain.channelInterpretation = "speakers";
      this.monitorStreamDest = null;
      this.monitorPflGain.gain.value = 1 - this.cueMix;
      this.monitorMasterGain.gain.value = this.cueMix;
      this.monitorOutGain.gain.value = this.headphoneVolume;

      this.pflBus.connect(this.monitorPflGain);
      this.monitorPflGain.connect(this.monitorOutGain);
      this.monitorMasterGain.connect(this.monitorOutGain);
      this.previewMonitorBus.connect(this.monitorOutGain);

      // Stereo, 4-Channel (Hercules Ch 1-2 Speakers + Ch 3-4 Headphones), & Split Mono routing
      this._stereoOut = this.ctx.createGain();
      this._splitMerger = this.ctx.createChannelMerger(2);
      this._quadMerger = this.ctx.createChannelMerger(4);
      this._masterSplit = this.ctx.createChannelSplitter(2);
      this._monitorSplit = this.ctx.createChannelSplitter(2);
      this._masterMonoSum = this.ctx.createGain();
      this._masterMonoSum.channelCount = 1;
      this._masterMonoSum.channelCountMode = "explicit";
      this._pflMonoSum = this.ctx.createGain();
      this._pflMonoSum.channelCount = 1;
      this._pflMonoSum.channelCountMode = "explicit";

      this.masterInput.connect(this.masterGain);
      this.masterGain.connect(this.talkoverGain);
      this.talkoverGain.connect(this.masterLimiter);
      // The compressor can miss brief peaks on the attack. Use a memoryless
      // soft ceiling only above .88, with no lookahead or music ducking.
      const peakInput = this.ctx.createGain(), peakGuard = this.ctx.createWaveShaper();
      peakInput.gain.value = .5;
      peakGuard.curve = Float32Array.from({length:4097}, (_, i) => {
        const x = i / 1024 - 2, a = Math.abs(x);
        return a <= .88 ? x : Math.sign(x) * (.88 + .085 * Math.tanh((a - .88) / .085));
      });
      this.masterLimiter.connect(peakInput);
      peakInput.connect(peakGuard);
      peakGuard.connect(this.masterAnalyser);
      this.masterAnalyser.connect(this.monitorMasterGain);
      this.masterAnalyser.connect(this._stereoOut);
      this._stereoOut.connect(this.ctx.destination);

      this.deckA.initNodes(this.ctx, this.masterInput, this.pflBus);
      this.deckB.initNodes(this.ctx, this.masterInput, this.pflBus);
      this._applyCrossfader(true);
      this._applyOutputMode();
      this.ctx.addEventListener?.("sinkchange", () => {
        if (this.monitorMode !== "off" && this.ctx.sinkId !== this._monitorMasterId) {
          this.setMonitorMode("off");
        }
      });
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setSplitMonoCue(enabled) {
    return this.setMonitorMode(enabled ? "split" : "off");
  }

  setHeadphoneVolume(val) {
    this.headphoneVolume = Math.max(0, Math.min(1.5, Number(val) || 0));
    if (this.monitorOutGain && this.ctx) {
      this.monitorOutGain.gain.setTargetAtTime(this.headphoneVolume, this.ctx.currentTime, 0.015);
    }
    this.emit("stateChanged");
  }

  setCueMix(val) {
    this.cueMix = Math.max(0, Math.min(1, Number(val) || 0));
    if (this.monitorPflGain && this.monitorMasterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.monitorPflGain.gain.setTargetAtTime(1 - this.cueMix, now, 0.015);
      this.monitorMasterGain.gain.setTargetAtTime(this.cueMix, now, 0.015);
    }
    this.emit("stateChanged");
  }

  _closeMonitor() {
    ++this._monitorRevision;
    if (this.ctx) {
      const now = this.ctx.currentTime;
      try { this.pflBus?.gain?.cancelScheduledValues?.(now); } catch {}
      try { this.previewMonitorBus?.gain?.cancelScheduledValues?.(now); } catch {}
    }
    if (this.pflBus) this.pflBus.gain.value = 0;
    if (this.previewMonitorBus) this.previewMonitorBus.gain.value = 0;
    const hp=this._headphoneContext, bridge=this._headphoneBridge;
    this._headphoneContext=this._headphoneBridge=null;
    if (bridge) {
      bridge.quad.disconnect();
      bridge.input.disconnect();
      bridge.pair.disconnect();
      try { this.monitorOutGain.disconnect(bridge.bus); } catch {}
      for (const track of bridge.bus.stream.getTracks()) track.stop();
    }
    if (hp && hp.state!=="closed") hp.close().catch(()=>{});
    const el = this._monitorAudioEl;
    this._monitorAudioEl = null;
    if (el) {
      el.muted = true;
      el.pause();
      el.srcObject = null;
      el.remove();
    }
    if (this.monitorStreamDest) {
      try { this.monitorOutGain.disconnect(this.monitorStreamDest); } catch {}
    }
    this.monitorMode = "off";
    this.splitMonoCue = false;
    this._applyOutputMode();
  }

  async setMonitorMode(mode, deviceId = null) {
    const ctx = this.ensureContext();
    this._closeMonitor();
    const revision = this._monitorRevision;
    const current = () => revision === this._monitorRevision;
    try {
      if (mode === "off") return true;
      if (this._outputChange && (!await this._outputChange || !current())) return false;
      this._monitorMasterId = ctx.sinkId;
      if (mode === "pcHercules") {
        // A regular stereo <audio> sent to the controller feeds its RCA jacks.
        // Route the monitor through a separate, explicitly addressed quad sink.
        const id = deviceId;
        if (!id || id==="default" || id==="communications" || id===ctx.sinkId) return false;
        const hp = new AudioContext({sinkId:id, latencyHint:"interactive"});
        this._headphoneContext = hp;
        const correct = () => hp.sinkId===id && hp.destination.maxChannelCount>=4 &&
          ctx.sinkId===this._monitorMasterId && current();
        if (!correct()) throw new Error("Headphone channels unavailable");
        hp.destination.channelCount=4;
        hp.destination.channelCountMode="explicit";
        hp.destination.channelInterpretation="discrete";
        if (hp.destination.channelCount!==4) throw new Error("Stereo fallback refused");
        await hp.resume();
        if (!current()) return false;
        if (!correct() || hp.state!=="running") throw new Error("Headphone sink changed");
        const bus=ctx.createMediaStreamDestination();
        const input=hp.createMediaStreamSource(bus.stream);
        const pair=hp.createChannelSplitter(2);
        const quad=hp.createChannelMerger(4);
        this._headphoneBridge={bus,input,pair,quad};
        input.connect(pair);
        pair.connect(quad,0,2);
        pair.connect(quad,1,3);
        quad.connect(hp.destination);
        const check=()=>{
          if (current() && (!correct() || hp.state==="closed" || hp.state==="interrupted"))
            this.setMonitorMode("off");
        };
        hp.addEventListener("sinkchange",check);
        hp.addEventListener("statechange",check);
        hp.addEventListener("error",()=>{if(current()) this.setMonitorMode("off");});
        this.monitorOutGain.connect(bus);
        this.monitorDeviceId=id;
        this.monitorMode=mode;
        this.pflBus.gain.value=1;
        this.previewMonitorBus.gain.value=1;
        return true;
      }
      if (mode === "separate") {
        const id = deviceId ?? this.monitorDeviceId;
        // System aliases may name the very same speakers as an explicit ID.
        const explicit = value => typeof value === "string" && value && value !== "default" && value !== "communications";
        if (!explicit(id) || !explicit(ctx.sinkId) || ctx.sinkId === id) return false;
        const el = document.createElement("audio");
        if (typeof el.setSinkId !== "function") return false;
        this._monitorAudioEl = el;
        el.autoplay = false;
        el.muted = true;
        el.playsInline = true;
        el.style.display = "none";
        document.body.appendChild(el);
        el.addEventListener("error", () => {
          if (current()) this.setMonitorMode("off");
        });
        await el.setSinkId(id);
        if (!current()) return false;
        if (el.sinkId !== id || ctx.sinkId !== this._monitorMasterId) throw new Error("Sink changed");
        this.monitorStreamDest ||= ctx.createMediaStreamDestination();
        el.srcObject = this.monitorStreamDest.stream;
        await el.play();
        if (!current()) return false;
        if (el.paused || el.sinkId !== id || ctx.sinkId !== this._monitorMasterId) throw new Error("Sink changed");
        this.monitorOutGain.connect(this.monitorStreamDest);
        this.monitorDeviceId = id;
        this.monitorMode = "separate";
        this.pflBus.gain.value = 1;
        if (this.previewMonitorBus) this.previewMonitorBus.gain.value = 1;
        el.muted = false;
        return true;
      }
      if (mode !== "multichannel" && mode !== "split") return false;
      this.monitorMode = mode;
      this.splitMonoCue = mode === "split";
      return this._applyOutputMode();
    } catch {
      if (current()) this._closeMonitor();
      return false;
    } finally {
      if (current() || this.monitorMode === "off") this.emit("stateChanged");
    }
  }

  _applyOutputMode() {
    if (!this.ctx || !this._stereoOut) return false;
    const safeDisconnect = (node) => { try { node.disconnect(); } catch {} };
    safeDisconnect(this._stereoOut);
    safeDisconnect(this._splitMerger);
    safeDisconnect(this._quadMerger);
    safeDisconnect(this._masterSplit);
    safeDisconnect(this._monitorSplit);
    safeDisconnect(this._masterMonoSum);
    safeDisconnect(this._pflMonoSum);
    try { this.masterAnalyser.disconnect(this._masterMonoSum); } catch {}
    try { this.masterAnalyser.disconnect(this._masterSplit); } catch {}
    try { this.monitorOutGain.disconnect(this._pflMonoSum); } catch {}
    try { this.monitorOutGain.disconnect(this._monitorSplit); } catch {}

    const maxCh = Math.max(1, Number(this.ctx.destination.maxChannelCount) || 2);
    const stereoCh = Math.min(2, maxCh);

    if (this.monitorMode === "split") {
      try { this.ctx.destination.channelCountMode = "max"; } catch {}
      try { this.ctx.destination.channelInterpretation = "speakers"; } catch {}
      try { this.ctx.destination.channelCount = stereoCh; } catch {}
      if (this.ctx.destination.channelCount !== 2) throw new Error("Stereo unavailable");
      this.pflBus.gain.value = 1;
      if (this.previewMonitorBus) this.previewMonitorBus.gain.value = 1;
      this.masterAnalyser.connect(this._masterMonoSum);
      this.monitorOutGain.connect(this._pflMonoSum);
      this._masterMonoSum.connect(this._splitMerger, 0, 0); // Left = Master
      this._pflMonoSum.connect(this._splitMerger, 0, 1); // Right = Headphone Monitor
      this._splitMerger.connect(this.ctx.destination);
      return true;
    }

    if (this.monitorMode === "multichannel") {
      if (this.ctx.destination.maxChannelCount >= 4) {
        this.ctx.destination.channelCount = 4;
        this.ctx.destination.channelCountMode = "explicit";
        this.ctx.destination.channelInterpretation = "discrete";
        if (this.ctx.destination.channelCount !== 4) throw new Error("Four outputs unavailable");
        this.pflBus.gain.value = 1;
        if (this.previewMonitorBus) this.previewMonitorBus.gain.value = 1;
        this.masterAnalyser.connect(this._masterSplit);
        this.monitorOutGain.connect(this._monitorSplit);
        this._masterSplit.connect(this._quadMerger, 0, 0);
        this._masterSplit.connect(this._quadMerger, 1, 1);
        this._monitorSplit.connect(this._quadMerger, 0, 2);
        this._monitorSplit.connect(this._quadMerger, 1, 3);
        this._quadMerger.connect(this.ctx.destination);
        return true;
      }
      throw new Error("Four outputs unavailable");
    }

    try { this.ctx.destination.channelCountMode = "max"; } catch {}
    try { this.ctx.destination.channelInterpretation = "speakers"; } catch {}
    try { this.ctx.destination.channelCount = stereoCh; } catch {}
    const monitorOpen = ["separate","pcHercules"].includes(this.monitorMode) ? 1 : 0;
    this.pflBus.gain.value = monitorOpen;
    if (this.previewMonitorBus) this.previewMonitorBus.gain.value = monitorOpen;
    this._stereoOut.connect(this.ctx.destination);
    return true;
  }

  getDeck(id) {
    return id === "B" ? this.deckB : this.deckA;
  }

  getReverbImpulse() {
    if (this._reverbImpulse) return this._reverbImpulse;
    const ctx = this.ensureContext();
    // Short stereo room shared by both decks. Keep kick transients clear.
    const length = Math.floor(ctx.sampleRate * .88);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    // Fixed room texture: the same track must sound consistent on each launch.
    let seed = 1978;
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const spread = Math.min(1, i / (.012 * ctx.sampleRate));
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        data[i] = (seed / 2147483648 - 1) * spread * Math.pow(1 - i / length, 2.35);
      }
      // Early reflections arrive at different times in each ear.
      for (const [time, level] of [[.016, 16], [.034, -12], [.071, 9]])
        data[Math.round((time + ch * .006) * ctx.sampleRate)] += level;
    }
    this._reverbImpulse = impulse;
    return impulse;
  }

  // Easy Beatmatch Phase Guide computation between Deck A and Deck B
  getBeatmatchGuide() {
    const a = this.deckA;
    const b = this.deckB;
    if ((!a.buffer && !a.mix) || (!b.buffer && !b.mix)) {
      return { ready: false, bpmDiff: 0, phaseDiff: 0, locked: false, bpmMatched: false, hint: "양쪽 덱에 곡을 불러오면 비트매칭 가이드가 활성화됩니다" };
    }
    const bpmA = a.getEffectiveBpm();
    const bpmB = b.getEffectiveBpm();
    const bpmDiff = Math.round((bpmB - bpmA) * 10) / 10;
    const bpmMatched = Math.abs(bpmDiff) <= 0.25;

    const infoA = a.getBeatInfo();
    const infoB = b.getBeatInfo();
    let phaseDiff = infoB.phaseInBeat - infoA.phaseInBeat; // -0.5..+0.5
    if (phaseDiff > 0.5) phaseDiff -= 1;
    if (phaseDiff < -0.5) phaseDiff += 1;

    const bothPlaying = a.isPlaying && b.isPlaying;
    const locked = bpmMatched && (!bothPlaying || Math.abs(phaseDiff) < 0.08);

    let hint = "PERFECT LOCK";
    if (!bpmMatched) {
      hint = bpmDiff > 0 ? `B 템포를 ${Math.abs(bpmDiff).toFixed(1)} BPM 낮추세요 (또는 SYNC)` : `B 템포를 ${Math.abs(bpmDiff).toFixed(1)} BPM 높이세요 (또는 SYNC)`;
    } else if (bothPlaying && Math.abs(phaseDiff) >= 0.08) {
      hint = phaseDiff > 0 ? "Deck B가 약간 빠름 -> 조그휠 왼쪽으로 살짝 밀기" : "Deck B가 약간 느림 -> 조그휠 오른쪽으로 살짝 당기기";
    }
    const harmonic = getHarmonicCompatibility(a.getEffectiveKey(), b.getEffectiveKey());
    return {
      ready: true,
      bothPlaying,
      bpmA: Math.round(bpmA * 10) / 10,
      bpmB: Math.round(bpmB * 10) / 10,
      bpmDiff,
      phaseDiff,
      bpmMatched,
      locked,
      harmonic,
      hint,
    };
  }

  setCrossfader(val) {
    if (this._xfGlideTimer) {
      clearInterval(this._xfGlideTimer);
      this._xfGlideTimer = null;
    }
    const raw = Math.max(0, Math.min(1, Number(val)));
    this.crossfader = raw <= 0.02 ? 0 : raw >= 0.98 ? 1 : raw;
    this._applyCrossfader(false);
    this.emit("stateChanged");
  }

  setCrossfaderCurve(curve) {
    this.crossfaderCurve = curve;
    this._applyCrossfader(false);
    this.emit("stateChanged");
  }

  _applyCrossfader(immediate = false) {
    if (!this.deckA.nodes || !this.deckB.nodes || !this.ctx) return;
    // 2.5% hardware end-stop deadzone guarantees 100% absolute silence on the opposite deck!
    const DEAD = 0.025;
    let x = this.crossfader;
    let gA = 1;
    let gB = 1;
    if (x <= DEAD) {
      gA = 1;
      gB = 0;
    } else if (x >= 1 - DEAD) {
      gA = 0;
      gB = 1;
    } else {
      const nx = (x - DEAD) / (1 - DEAD * 2);
      if (this.crossfaderCurve === "linear") {
        gA = 1 - nx;
        gB = nx;
      } else if (this.crossfaderCurve === "cut") {
        gA = nx > 0.92 ? (1 - nx) / 0.08 : 1;
        gB = nx < 0.08 ? nx / 0.08 : 1;
      } else {
        gA = Math.cos(nx * 0.5 * Math.PI);
        gB = Math.sin(nx * 0.5 * Math.PI);
      }
    }
    const now = this.ctx.currentTime;
    const gainA = this.deckA.nodes.crossfaderGain.gain;
    const gainB = this.deckB.nodes.crossfaderGain.gain;
    if (immediate || this.ctx.state !== "running") {
      gainA.cancelScheduledValues(now);
      gainB.cancelScheduledValues(now);
      gainA.value = gA;
      gainB.value = gB;
      gainA.setValueAtTime(gA, now);
      gainB.setValueAtTime(gB, now);
    } else {
      gainA.setTargetAtTime(gA, now, gA === 0 ? 0.005 : 0.01);
      gainB.setTargetAtTime(gB, now, gB === 0 ? 0.005 : 0.01);
    }
  }

  setMasterVolume(val) {
    this.masterVolume = Math.max(0, Math.min(1.2, val));
    if (this.masterGain && this.ctx) {
      this.deckA.slip.updateHeadroom();
      this.deckB.slip.updateHeadroom();
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.015);
    }
    this.emit("stateChanged");
  }

  setSamplerVolume(val) {
    if (!Number.isFinite(val)) return;
    this.samplerVolume = Math.max(0, Math.min(2.5, val));
    for (const src of this._samplerVoices || []) {
      src.volumeNode.gain.setTargetAtTime(this.samplerVolume, this.ctx.currentTime, .006);
    }
    this.deckA.slip.syncRemixLevel();
    this.deckB.slip.syncRemixLevel();
    this.emit("stateChanged");
  }

  setBeatVolume(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return;
    this.beatVolume = Math.max(0, Math.min(2.0, n));
    this.emit("stateChanged");
  }

  // Smooth MC talkover ducking (0.35s attack, 0.60s release) on dedicated master stage.
  setTalkover(active, db = -14) {
    const next = Boolean(active);
    const nextDb = Math.max(-30, Math.min(-3, Number(db) || -14));
    if (this.talkoverActive === next && this.talkoverDb === nextDb) return this.talkoverActive;
    this.talkoverActive = next;
    this.talkoverDb = nextDb;
    if (this.talkoverGain && this.ctx) {
      const now = this.ctx.currentTime;
      const target = next ? Math.pow(10, nextDb / 20) : 1.0;
      // 3*tau ~ 0.35s attack / 0.60s release.
      this.talkoverGain.gain.setTargetAtTime(target, now, next ? 0.11 : 0.19);
    }
    this.emit("talkoverChanged", { active: this.talkoverActive, db: this.talkoverDb });
    this.emit("stateChanged");
    return this.talkoverActive;
  }

  // Smooth exponential fade-out -> pause -> auto-restore gain for next track.
  smoothFadeOut(deckIdOrAll = "all", durationSec = 2.5) {
    const id = typeof deckIdOrAll === "string" ? deckIdOrAll.toUpperCase() : "ALL";
    const targets = id === "A" ? [this.deckA]
      : id === "B" ? [this.deckB]
      : [this.deckA, this.deckB];
    let started = false;
    for (const deck of targets) {
      if (deck.smoothFadeOut(durationSec)) started = true;
    }
    return started;
  }

  setTrueSlipMode(enabled) {
    const next = Boolean(enabled);
    if (this.trueSlipMode === next) return;
    this.trueSlipMode = next;
    this.emit("stateChanged");
  }

  // One-click Stem Mashup: auto SYNC + Key Sync (when Key Lock enabled), A=vocal & B=inst.
  toggleStemMashup() {
    if (this.stemMashupActive) {
      this.stemMashupActive = false;
      this.deckA.setStemMode("full");
      this.deckB.setStemMode("full");
      this.emit("stateChanged");
      return false;
    }
    this.stemMashupActive = true;
    if ((this.deckA.buffer || this.deckA.mix) && (this.deckB.buffer || this.deckB.mix)) {
      if (this.deckA.isPlaying) {
        this.deckB.syncTo(this.deckA, true);
        if (this.deckB.keyLock) this.deckB.syncKeyTo(this.deckA);
      } else if (this.deckB.isPlaying) {
        this.deckA.syncTo(this.deckB, true);
        if (this.deckA.keyLock) this.deckA.syncKeyTo(this.deckB);
      }
    }
    this.deckA.stemMode = "vocal";
    this.deckA._applyStemMode();
    this.deckB.stemMode = "inst";
    this.deckB._applyStemMode();
    this.emit("stateChanged");
    return true;
  }

  // Sidechain pump: briefly duck the opposite playing deck (-9dB / 140ms) on drum/subDrop hits.
  duckOppositeDeck(sourceDeckId = null, db = -9, ms = 140) {
    if (!this.ctx) return;
    const targets = [];
    if (sourceDeckId === "A" && this.deckB.isPlaying) targets.push(this.deckB);
    else if (sourceDeckId === "B" && this.deckA.isPlaying) targets.push(this.deckA);
    else {
      if (this.deckA.isPlaying) targets.push(this.deckA);
      if (this.deckB.isPlaying) targets.push(this.deckB);
    }
    if (!targets.length) return;
    const now = this.ctx.currentTime;
    const floor = Math.pow(10, Math.max(-24, Math.min(-1, Number(db) || -9)) / 20);
    const relSec = Math.max(0.04, Math.min(0.5, (Number(ms) || 140) / 1000));
    for (const d of targets) {
      const g = d.nodes?.duckGain?.gain;
      if (!g) continue;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(floor, now + 0.005);
      g.setTargetAtTime(1.0, now + 0.012, relSec * 0.35);
    }
  }

  // Zero-allocation master frequency spectrum helper for Standby VJ 2.0 (24/32/64 bins).
  getMasterSpectrum(targetUint8Array = null) {
    if (!this.masterAnalyser || !this._masterFreqData) {
      if (targetUint8Array) targetUint8Array.fill(0);
      return targetUint8Array || null;
    }
    this.masterAnalyser.getByteFrequencyData(this._masterFreqData);
    if (!targetUint8Array) return this._masterFreqData;
    const src = this._masterFreqData;
    const dstLen = targetUint8Array.length;
    if (dstLen === src.length) {
      targetUint8Array.set(src);
      return targetUint8Array;
    }
    const usable = Math.min(src.length, 48);
    const step = usable / Math.max(1, dstLen);
    for (let i = 0; i < dstLen; i++) {
      const s0 = Math.floor(i * step);
      const s1 = Math.max(s0 + 1, Math.min(src.length, Math.floor((i + 1) * step)));
      let sum = 0;
      for (let j = s0; j < s1; j++) sum += src[j];
      targetUint8Array[i] = Math.round(sum / (s1 - s0));
    }
    return targetUint8Array;
  }

  async setOutputDevice(deviceId) {
    const ctx = this.ensureContext();
    const id = deviceId === "default" ? "" : deviceId;
    if (typeof id !== "string") return false;
    const previous = this._outputChange;
    if (!previous && id === ctx.sinkId) return true;
    // A new output can have a different channel layout. Keep only stereo
    // master connected until the caller explicitly reopens its monitor.
    this._closeMonitor();
    const change = (async () => {
      if (previous) await previous;
      if (typeof ctx.setSinkId !== "function") return false;
      try {
        await ctx.setSinkId(id);
        return ctx.sinkId === id;
      } catch {
        return false;
      }
    })();
    this._outputChange = change;
    this.emit("stateChanged");
    const ok = await change;
    if (this._outputChange !== change) return false;
    this._outputChange = null;
    return ok;
  }

  getMasterVu() {
    if (!this.masterAnalyser) return 0;
    this.masterAnalyser.getByteTimeDomainData(this.masterVuData);
    let sumSq = 0;
    for (let i = 0; i < this.masterVuData.length; i += 2) {
      const v = (this.masterVuData[i] - 128) / 128;
      sumSq += v * v;
    }
    return Math.min(1, Math.sqrt(sumSq / (this.masterVuData.length / 2)) * 2.4);
  }

  setAutoMixStyle(style) {
    const valid = new Set(["smooth", "gentle", "bassSwap", "echoOut", "filterWash", "backspin"]);
    if (valid.has(style)) {
      this.autoMixStyle = style;
      this.emit("stateChanged");
    }
  }

  setAutoDj(enabled) {
    this.autoDjEnabled = Boolean(enabled);
    this._autoDjBusy = false;
    this.emit("stateChanged");
  }

  cancelAutoTransition() {
    if (this._xfGlideTimer) {
      clearInterval(this._xfGlideTimer);
      this._xfGlideTimer = null;
    }
    if (!this._autoMixTimer) return;
    clearInterval(this._autoMixTimer);
    this._autoMixTimer = null;
    this.autoMixActive = false;
    this._restoreTransition?.();
    this._restoreTransition = null;
    this.transitionFrom = null;
    this.emit("stateChanged");
  }

  // Smooth post-EOF cosine crossfader slide when transitioning to the opposite deck.
  glideCrossfaderTo(targetXf, durationSec = 0.45) {
    if (this._xfGlideTimer) {
      clearInterval(this._xfGlideTimer);
      this._xfGlideTimer = null;
    }
    const target = Math.max(0, Math.min(1, Number(targetXf) || 0));
    const startVal = this.crossfader;
    const durMs = Math.max(40, Math.min(5000, Math.round((Number(durationSec) || 0.45) * 1000)));
    if (Math.abs(target - startVal) < 0.005) {
      this.setCrossfader(target);
      return true;
    }
    const startTs = performance.now();
    this._xfGlideTimer = setInterval(() => {
      const p = Math.min(1, (performance.now() - startTs) / durMs);
      const eased = 0.5 - 0.5 * Math.cos(Math.PI * p);
      const rawX = p >= 1 ? target : Math.max(0, Math.min(1, startVal + (target - startVal) * eased));
      this.crossfader = rawX <= 0.02 ? 0 : rawX >= 0.98 ? 1 : rawX;
      this._applyCrossfader(false);
      if (p >= 1) {
        clearInterval(this._xfGlideTimer);
        this._xfGlideTimer = null;
      }
      this.emit("stateChanged");
    }, 20);
    return true;
  }

  // One-Click Pro Transitions 3-Pack: "echoDrop" | "filterSweep" | "backspinHorn"
  triggerProTransition(style = "echoDrop", fromDeckId = null, hooks = null) {
    this.cancelAutoTransition();
    const id = typeof fromDeckId === "string" ? fromDeckId.toUpperCase() : "";
    const fromDeck = id === "A" ? this.deckA
      : id === "B" ? this.deckB
      : this.crossfader < 0.5 ? this.deckA : this.deckB;
    const toDeck = fromDeck === this.deckA ? this.deckB : this.deckA;
    const target = toDeck === this.deckB ? 1 : 0;
    const startVal = this.crossfader;
    this.transitionFrom = fromDeck;

    const hasAudio = (d) => Boolean(d && (d.buffer || d.mix));

    if (style === "echoDrop") {
      if (hasAudio(toDeck)) {
        if (hasAudio(fromDeck) && fromDeck.isPlaying) toDeck.syncTo(fromDeck, false);
        toDeck.jumpToHighlight();
        if (!toDeck.isPlaying) toDeck.play(false);
      }
      if (fromDeck.isPlaying) fromDeck.triggerEchoFreeze();
      this.autoMixActive = true;
      const startTs = performance.now();
      const durMs = 750;
      this._restoreTransition = () => {};
      this._autoMixTimer = setInterval(() => {
        const p = Math.min(1, (performance.now() - startTs) / durMs);
        const eased = p * (2 - p);
        const rawX = Math.max(0, Math.min(1, startVal + (target - startVal) * eased));
        this.crossfader = rawX <= 0.02 ? 0 : rawX >= 0.98 ? 1 : rawX;
        this._applyCrossfader(false);
        if (p >= 1) {
          clearInterval(this._autoMixTimer);
          this._autoMixTimer = null;
          this.autoMixActive = false;
          this.transitionFrom = this._restoreTransition = null;
          this.emit("autoTransitionDone", { fromDeckId: fromDeck.id, toDeckId: toDeck.id, style });
        }
        this.emit("stateChanged");
      }, 25);
      this.emit("stateChanged");
      return true;
    }

    if (style === "filterSweep") {
      if (hasAudio(toDeck)) {
        if (hasAudio(fromDeck) && fromDeck.isPlaying) toDeck.syncTo(fromDeck, true);
        if (!toDeck.isPlaying) toDeck.play(true);
      }
      const prevFilter = fromDeck.filter;
      const spb = 60 / Math.max(80, fromDeck.getEffectiveBpm() || 120);
      const durMs = Math.max(2000, Math.min(4000, Math.round(spb * 8 * 1000)));
      const startTs = performance.now();
      this._restoreTransition = () => {
        fromDeck.setFilter(prevFilter);
      };
      this.autoMixActive = true;
      this._autoMixTimer = setInterval(() => {
        const p = Math.min(1, (performance.now() - startTs) / durMs);
        const rawX = Math.max(0, Math.min(1, startVal + (target - startVal) * p));
        this.crossfader = rawX <= 0.02 ? 0 : rawX >= 0.98 ? 1 : rawX;
        this._applyCrossfader(false);
        if (hasAudio(fromDeck)) {
          fromDeck.filter = prevFilter + (0.75 - prevFilter) * p;
          fromDeck._applyFilter();
        }
        if (p >= 1) {
          clearInterval(this._autoMixTimer);
          this._autoMixTimer = null;
          this.autoMixActive = false;
          fromDeck.setFilter(prevFilter);
          if (fromDeck.isPlaying) fromDeck.pause();
          this.transitionFrom = this._restoreTransition = null;
          this.emit("autoTransitionDone", { fromDeckId: fromDeck.id, toDeckId: toDeck.id, style });
        }
        this.emit("stateChanged");
      }, 35);
      this.emit("stateChanged");
      return true;
    }

    // "backspinHorn"
    hooks?.onHorn?.({ fromDeckId: fromDeck.id, toDeckId: toDeck.id });
    this.emit("proTransitionHorn", { fromDeckId: fromDeck.id, toDeckId: toDeck.id });
    if (fromDeck.isPlaying) fromDeck.triggerBackspin();
    if (hasAudio(toDeck) && !toDeck.isPlaying) toDeck.play(false);
    this.autoMixActive = true;
    const startTs = performance.now();
    const durMs = 520;
    this._restoreTransition = () => {
      fromDeck.cancelBackspin();
    };
    this._autoMixTimer = setInterval(() => {
      const p = Math.min(1, (performance.now() - startTs) / durMs);
      const rawX = Math.max(0, Math.min(1, startVal + (target - startVal) * (p * p)));
      this.crossfader = rawX <= 0.02 ? 0 : rawX >= 0.98 ? 1 : rawX;
      this._applyCrossfader(false);
      if (p >= 1) {
        clearInterval(this._autoMixTimer);
        this._autoMixTimer = null;
        this.autoMixActive = false;
        this.transitionFrom = this._restoreTransition = null;
        this.emit("autoTransitionDone", { fromDeckId: fromDeck.id, toDeckId: toDeck.id, style: "backspinHorn" });
      }
      this.emit("stateChanged");
    }, 25);
    this.emit("stateChanged");
    return true;
  }

  // ==================== LIVE LOOP CAPTURE / LIVE LOOPER ====================
  _startLiveLoopVoice(slotObj) {
    if (!slotObj || !slotObj.buffer) return false;
    const ctx = this.ensureContext();
    this._stopLiveLoopVoice(slotObj, 0.01);
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    src.buffer = slotObj.buffer;
    src.loop = true;
    src.playbackRate.value = slotObj.rate || 1;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(slotObj.volume, now + 0.012);
    src.connect(gain);
    gain.connect(this.masterInput);
    slotObj.src = src;
    slotObj.gain = gain;
    slotObj.playing = true;
    src.onended = () => {
      try { src.disconnect(); gain.disconnect(); } catch {}
      if (slotObj.src === src) {
        slotObj.src = null;
        slotObj.gain = null;
        slotObj.playing = false;
      }
    };
    src.start(now);
    return true;
  }

  _stopLiveLoopVoice(slotObj, fadeSec = 0.015) {
    if (!slotObj || !slotObj.src) {
      if (slotObj) slotObj.playing = false;
      return;
    }
    const { src, gain } = slotObj;
    slotObj.src = null;
    slotObj.gain = null;
    slotObj.playing = false;
    if (this.ctx && gain) {
      const now = this.ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0, now + fadeSec);
      src.onended = () => { try { src.disconnect(); gain.disconnect(); } catch {} };
      try { src.stop(now + fadeSec + 0.004); } catch {}
    } else {
      try { src.stop(); } catch {}
      try { src.disconnect(); gain?.disconnect(); } catch {}
    }
  }

  captureLiveLoop(deckId = null, slot = 0, beats = 4) {
    const slotIdx = slot === 1 ? 1 : 0;
    const id = typeof deckId === "string" ? deckId.toUpperCase() : "";
    const deck = id === "A" ? this.deckA
      : id === "B" ? this.deckB
      : (this.crossfader > 0.5 && this.deckB.isPlaying) ? this.deckB
      : this.deckA.isPlaying ? this.deckA
      : this.deckB.isPlaying ? this.deckB
      : this.deckA;
    if (!deck || !deck.buffer) return false;
    const ctx = this.ensureContext();
    const buf = deck.buffer;
    const sr = buf.sampleRate;
    const validBeats = Math.max(1, Math.min(8, Number(beats) || 4));
    const srcBeat = 60 / Math.max(50, Math.min(240, deck.baseBpm || 120));
    const loopLen = Math.max(Math.round(0.25 * sr), Math.min(buf.length, Math.round(validBeats * srcBeat * sr)));
    if (loopLen < 256) return false;

    const curSec = deck.getCurrentTime();
    const posSample = Math.floor(curSec * sr);
    const startSample = posSample >= loopLen
      ? posSample - loopLen
      : Math.max(0, Math.min(buf.length - loopLen, posSample));
    const xfadeLen = Math.min(Math.floor(loopLen / 8), Math.round(0.012 * sr));
    const tailAvail = buf.length - (startSample + loopLen) >= xfadeLen;
    const checkStart = (!tailAvail && startSample >= xfadeLen) ? startSample - xfadeLen : startSample;
    const checkEnd = tailAvail ? startSample + loopLen + xfadeLen : startSample + loopLen;
    if (deck.mix && !deck.mix.hasRange(checkStart, checkEnd)) {
      deck.mix.prepare(curSec);
      return false;
    }

    const chCount = Math.min(2, buf.numberOfChannels);
    const loopBuf = ctx.createBuffer(chCount, loopLen, sr);
    const fadeScratch = xfadeLen > 0 ? new Float32Array(xfadeLen) : null;
    for (let c = 0; c < chCount; c++) {
      const dst = loopBuf.getChannelData(c);
      buf.copyFromChannel(dst, c, startSample);
      // 12ms seamless loop-wrap crossfade to guarantee zero wrap clicks.
      if (fadeScratch && xfadeLen > 0) {
        if (tailAvail) {
          buf.copyFromChannel(fadeScratch, c, startSample + loopLen);
          for (let i = 0; i < xfadeLen; i++) {
            const w = i / xfadeLen;
            dst[i] = dst[i] * w + fadeScratch[i] * (1 - w);
          }
        } else if (startSample >= xfadeLen) {
          buf.copyFromChannel(fadeScratch, c, startSample - xfadeLen);
          for (let i = 0; i < xfadeLen; i++) {
            const w = i / xfadeLen;
            const tailIdx = loopLen - xfadeLen + i;
            dst[tailIdx] = dst[tailIdx] * (1 - w) + fadeScratch[i] * w;
          }
        }
      }
    }

    const slotObj = this._liveLoops[slotIdx];
    slotObj.buffer = loopBuf;
    slotObj.loaded = true;
    slotObj.beats = validBeats;
    slotObj.rate = deck.getPlaybackRate();
    const title = deck.track?.title ? String(deck.track.title).slice(0, 16) : `Deck ${deck.id}`;
    slotObj.label = `${title} (${validBeats}B)`;
    this._startLiveLoopVoice(slotObj);
    this.emit("liveLoopChanged", { slot: slotIdx, state: this.getLiveLoopState() });
    this.emit("stateChanged");
    return true;
  }

  toggleLiveLoop(slot = 0) {
    const slotObj = this._liveLoops[slot === 1 ? 1 : 0];
    if (!slotObj || !slotObj.loaded) return false;
    if (slotObj.playing) {
      this.stopLiveLoop(slotObj.slot);
      return false;
    }
    this._startLiveLoopVoice(slotObj);
    this.emit("liveLoopChanged", { slot: slotObj.slot, state: this.getLiveLoopState() });
    this.emit("stateChanged");
    return true;
  }

  stopLiveLoop(slot = 0) {
    const slotObj = this._liveLoops[slot === 1 ? 1 : 0];
    if (!slotObj) return;
    this._stopLiveLoopVoice(slotObj, 0.015);
    this.emit("liveLoopChanged", { slot: slotObj.slot, state: this.getLiveLoopState() });
    this.emit("stateChanged");
  }

  clearLiveLoop(slot = 0) {
    const slotObj = this._liveLoops[slot === 1 ? 1 : 0];
    if (!slotObj) return;
    this._stopLiveLoopVoice(slotObj, 0.015);
    slotObj.buffer = null;
    slotObj.loaded = false;
    slotObj.label = "";
    this.emit("liveLoopChanged", { slot: slotObj.slot, state: this.getLiveLoopState() });
    this.emit("stateChanged");
  }

  setLiveLoopVolume(slot = 0, vol = 0.85) {
    const slotObj = this._liveLoops[slot === 1 ? 1 : 0];
    if (!slotObj || !Number.isFinite(Number(vol))) return;
    slotObj.volume = Math.max(0, Math.min(1.2, Number(vol)));
    if (slotObj.gain && this.ctx) {
      slotObj.gain.gain.setTargetAtTime(slotObj.volume, this.ctx.currentTime, 0.012);
    }
    this.emit("stateChanged");
  }

  getLiveLoopState() {
    return this._liveLoops.map((s) => ({
      slot: s.slot,
      loaded: s.loaded,
      playing: s.playing,
      label: s.label,
      beats: s.beats,
      volume: s.volume,
    }));
  }

  // Pro Multi-Style Smart Auto-Transition (Smooth / Gentle / Bass Swap / Echo Out / Filter Wash / Backspin)
  triggerAutoTransition(forceDirection = null, opts = null) {
    if (this._autoMixTimer) return this.cancelAutoTransition();
    if (this._xfGlideTimer) {
      clearInterval(this._xfGlideTimer);
      this._xfGlideTimer = null;
    }
    let styleOverride = null;
    let durationSec = null;
    let skipBeatSync = false;
    if (typeof opts === "string") {
      styleOverride = opts;
    } else if (typeof opts === "number" && Number.isFinite(opts)) {
      durationSec = opts;
    } else if (opts && typeof opts === "object") {
      styleOverride = opts.style || null;
      if (Number.isFinite(Number(opts.durationSec))) durationSec = Number(opts.durationSec);
      skipBeatSync = Boolean(opts.skipBeatSync);
    }

    const style = styleOverride || this.autoMixStyle || "smooth";
    const toB = forceDirection === "toB" ? true : forceDirection === "toA" ? false : this.crossfader < 0.5;
    const fromDeck = toB ? this.deckA : this.deckB;
    const toDeck = toB ? this.deckB : this.deckA;
    const target = toB ? 1 : 0;
    const hasAudio = (d) => Boolean(d && (d.buffer || d.mix));

    // Gentle end-of-track A <-> B handoff: cosine crossfader glide, no forced pitch-stretch or harsh EQ/filter.
    if (style === "gentle") {
      if (hasAudio(toDeck)) {
        if (!skipBeatSync && hasAudio(fromDeck) && fromDeck.isPlaying) {
          toDeck.syncTo(fromDeck, true);
        }
        if (!toDeck.isPlaying) {
          if (toDeck.offset >= toDeck.duration - 0.5) toDeck.offset = toDeck.beatOffset || 0;
          toDeck.play(!skipBeatSync);
        }
      }
      const startVal = this.crossfader;
      const durMs = Math.max(250, Math.min(8000, Math.round((durationSec || 1.5) * 1000)));
      const startTs = performance.now();
      this.transitionFrom = fromDeck;
      this._restoreTransition = () => {};
      this.autoMixActive = true;
      this._autoMixTimer = setInterval(() => {
        const p = Math.min(1, (performance.now() - startTs) / durMs);
        const eased = 0.5 - 0.5 * Math.cos(Math.PI * p);
        const rawX = p >= 1 ? target : Math.max(0, Math.min(1, startVal + (target - startVal) * eased));
        this.crossfader = rawX <= 0.02 ? 0 : rawX >= 0.98 ? 1 : rawX;
        this._applyCrossfader(false);
        if (p >= 1) {
          clearInterval(this._autoMixTimer);
          this._autoMixTimer = null;
          this.autoMixActive = false;
          this.transitionFrom = this._restoreTransition = null;
          if (fromDeck.isPlaying) fromDeck.pause();
          this.emit("autoTransitionDone", { fromDeckId: fromDeck.id, toDeckId: toDeck.id, style: "gentle" });
        }
        this.emit("stateChanged");
      }, 25);
      this.emit("stateChanged");
      return true;
    }

    if (hasAudio(toDeck)) {
      if (!skipBeatSync && hasAudio(fromDeck) && fromDeck.isPlaying) {
        toDeck.syncTo(fromDeck, true);
        // Auto-harmonize only if Key Lock is already enabled on toDeck (avoids injecting
        // a 42.5ms pitch-shifter latency flam onto an unlocked deck mid-transition).
        if (toDeck.keyLock && fromDeck.musicalKey && toDeck.musicalKey) {
          const delta = computeHarmonicSyncSemitones(toDeck.musicalKey, fromDeck.getEffectiveKey());
          if (Math.abs(delta) <= 2 && delta !== 0) {
            toDeck.setTune(delta);
          }
        }
      }
      if (!toDeck.isPlaying) toDeck.play(!skipBeatSync);
    }

    const startVal = this.crossfader;
    const spb = 60 / Math.max(80, fromDeck.getEffectiveBpm() || 120);
    this.transitionFrom = fromDeck;
    const lowA = fromDeck.eq.low, lowB = toDeck.eq.low;
    const filterA = fromDeck.filter, filterB = toDeck.filter;
    const { wet, echo, reverb } = fromDeck.fx;
    this._restoreTransition = () => {
      if (style === "backspin") fromDeck.cancelBackspin();
      if (style === "smooth" || style === "bassSwap") {
        fromDeck.setEQ("low", lowA);
        toDeck.setEQ("low", lowB);
      }
      if (style === "filterWash") {
        fromDeck.setFilter(filterA);
        toDeck.setFilter(filterB);
        fromDeck.setFX("reverb", reverb);
      }
      if (style === "echoOut") fromDeck.setFX("echo", echo);
      if (style === "filterWash" || style === "echoOut") fromDeck.setFXWet(wet);
    };

    // Style 5: Instant Club Backspin Drop!
    if (style === "backspin") {
      this.autoMixActive = true;
      if (fromDeck.isPlaying) fromDeck.triggerBackspin();
      const startTs = performance.now();
      this._autoMixTimer = setInterval(() => {
        const p = Math.min(1, (performance.now() - startTs) / 680);
        this.setCrossfader(startVal + (target - startVal) * (p * p));
        if (p >= 1) {
          clearInterval(this._autoMixTimer);
          this._autoMixTimer = null;
          this.autoMixActive = false;
          this.transitionFrom = this._restoreTransition = null;
          this.emit("autoTransitionDone", { fromDeckId: fromDeck.id, toDeckId: toDeck.id });
          this.emit("stateChanged");
        }
      }, 30);
      return true;
    }

    const durationMs = durationSec && durationSec > 0
      ? Math.max(250, Math.min(12000, Math.round(durationSec * 1000)))
      : style === "bassSwap"
        ? Math.max(2400, Math.min(5400, spb * 12 * 1000))
        : style === "echoOut"
          ? Math.max(2200, Math.min(4800, spb * 8 * 1000))
          : Math.max(3400, Math.min(7600, spb * 16 * 1000));
    const startTs = performance.now();

    if (style === "echoOut" && hasAudio(fromDeck)) {
      fromDeck.setFXWet(0.68);
      fromDeck.setFX("echo", true);
    } else if (style === "filterWash" && hasAudio(fromDeck)) {
      fromDeck.setFXWet(0.62);
      fromDeck.setFX("reverb", true);
    }

    this.autoMixActive = true;
    let lastBassHalf = -1;
    this._autoMixTimer = setInterval(() => {
      const p = Math.min(1, (performance.now() - startTs) / durationMs);
      const rawX = Math.max(0, Math.min(1, startVal + (target - startVal) * p));
      this.crossfader = rawX <= 0.02 ? 0 : rawX >= 0.98 ? 1 : rawX;
      this._applyCrossfader(false);

      if (hasAudio(fromDeck) && hasAudio(toDeck)) {
        if (style === "bassSwap") {
          const half = p < 0.5 ? 0 : 1;
          if (half !== lastBassHalf) {
            lastBassHalf = half;
            fromDeck.eq.low = half === 0 ? 0 : -0.85;
            toDeck.eq.low = half === 0 ? -0.85 : 0;
            fromDeck._applyEQ();
            toDeck._applyEQ();
          }
        } else if (style === "filterWash") {
          fromDeck.filter = p * 0.78;
          toDeck.filter = (1 - p) * -0.45;
          fromDeck._applyFilter();
          toDeck._applyFilter();
        } else if (style === "smooth") {
          fromDeck.eq.low = -p * 0.55;
          toDeck.eq.low = -(1 - p) * 0.55;
          fromDeck._applyEQ();
          toDeck._applyEQ();
        }
      }

      if (p >= 1) {
        clearInterval(this._autoMixTimer);
        this._autoMixTimer = null;
        this.autoMixActive = false;
        this._restoreTransition?.();
        this.transitionFrom = this._restoreTransition = null;
        if (this.autoDjEnabled && fromDeck.isPlaying) fromDeck.pause();
        this.emit("autoTransitionDone", { fromDeckId: fromDeck.id, toDeckId: toDeck.id });
      }
      this.emit("stateChanged");
    }, 40);
    return true;
  }

  // Instant Club Bass-Swap convenience tool: swaps low-end bass cleanly between Deck A & B
  swapBassEQ() {
    const aCut = this.deckA.eq.low < -0.45;
    if (aCut) {
      this.deckA.setEQ("low", 0);
      this.deckB.setEQ("low", -0.82);
    } else {
      this.deckA.setEQ("low", -0.82);
      this.deckB.setEQ("low", 0);
    }
  }

  swapBass() {
    return this.swapBassEQ();
  }

  stopSamplers() {
    if (!this._samplerVoices) return;
    for (const src of this._samplerVoices) {
      try { src.stop(); } catch {}
      src.disconnect();
    }
    this._samplerVoices.clear();
  }

  triggerSampler(slot) {
    const buffer = this.customSamples[slot];
    if (!buffer) return;
    const ctx = this.ensureContext();
    const voices = this._samplerVoices ||= new Set();
    const src = ctx.createBufferSource(), gain = ctx.createGain();
    src.buffer = buffer;
    src.volumeNode = gain;
    gain.gain.value = this.samplerVolume;
    src.connect(gain);
    gain.connect(this.masterInput);
    voices.add(src);
    src.onended = () => { voices.delete(src); src.disconnect(); gain.disconnect(); };
    src.start();
  }

  // One-click panic clear: cancels active transitions/glides and resets ALL FX, loops, EQ,
  // tune, scratch gate, echo, backspin, halftime, filter, stems, talkover, live loops, samplers,
  // mashup & true-slip state while keeping Deck A & B music playing!
  clearAllEffects() {
    this.cancelAutoTransition();
    if (this._xfGlideTimer) {
      clearInterval(this._xfGlideTimer);
      this._xfGlideTimer = null;
    }
    this.deckA.clearAllEffects();
    this.deckB.clearAllEffects();
    this.setTalkover(false);
    this.stopLiveLoop(0);
    this.stopLiveLoop(1);
    this.stopSamplers();
    this.stemMashupActive = false;
    this.setTrueSlipMode(false);
    this.emit("stateChanged");
  }

  // Real-time mix recording removed; keep safe no-op methods for backward compatibility.
  toggleRecording() {
    this.isRecording = false;
    return false;
  }

  toggleRecord() {
    return this.toggleRecording();
  }

  getSnapshot() {
    return {
      deckA: this.deckA.getSnapshot(),
      deckB: this.deckB.getSnapshot(),
      beatmatch: this.getBeatmatchGuide(),
      crossfader: this.crossfader,
      crossfaderCurve: this.crossfaderCurve,
      masterVolume: this.masterVolume,
      samplerVolume: this.samplerVolume,
      beatVolume: this.beatVolume,
      masterVu: this.getMasterVu(),
      scratchMode: this.scratchMode,
      trueSlipMode: this.trueSlipMode,
      talkoverActive: this.talkoverActive,
      stemMashupActive: this.stemMashupActive,
      quantize: this.quantize,
      splitMonoCue: this.splitMonoCue,
      monitorMode: this.monitorMode,
      headphoneVolume: this.headphoneVolume,
      cueMix: this.cueMix,
      isRecording: this.isRecording,
      autoMixActive: this.autoMixActive,
      autoMixStyle: this.autoMixStyle,
      autoDjEnabled: this.autoDjEnabled,
      liveLoops: this.getLiveLoopState(),
    };
  }
}

// Retain transient detail across the scrolling window. Cap at ~1 MiB per deck.
function computeMultiBandPeaks(audioBuffer, fixedScale = null) {
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
  const len = ch0.length;
  const numBuckets = Math.min(len, 90000, Math.max(900, Math.ceil(audioBuffer.duration * 80)));
  const bucketSize = len / numBuckets;
  const peaks = new Float32Array(numBuckets * 3);
  let loudest = 0;

  const shortLag = Math.max(1, Math.round(audioBuffer.sampleRate / 12000));
  const longLag = Math.max(3, Math.round(audioBuffer.sampleRate / 1700));

  for (let b = 0; b < numBuckets; b++) {
    const start = Math.floor(b * bucketSize);
    const end = b === numBuckets - 1 ? len : Math.floor((b + 1) * bucketSize);
    const step = Math.max(1, Math.floor((end - start) / 22));
    let maxAmp = 0, energy = 0, count = 0;
    let lowSum = 0;
    let midSum = 0;
    let highSum = 0;

    for (let i = start; i < end; i += step) {
      // Don't lose right-only or out-of-phase material by summing channels.
      const channel = Math.abs(ch0[i]) >= Math.abs(ch1[i]) ? ch0 : ch1;
      const s = channel[i];
      const absS = Math.abs(s);
      if (absS > maxAmp) maxAmp = absS;

      energy += .5 * (ch0[i] * ch0[i] + ch1[i] * ch1[i]);
      count++;
      // Local slopes retain useful colour information even when decimating long tracks.
      const hi = Math.abs(s - channel[Math.max(0, i-shortLag)]);
      const mid = Math.max(0, Math.abs(s - channel[Math.max(0, i-longLag)]) - hi);
      const low = Math.max(0, absS - mid*.55 - hi*.8);

      lowSum += low;
      midSum += mid;
      highSum += hi;
    }

    const total = lowSum + midSum + highSum + 0.0001;
    const envelope = .78 * Math.sqrt(energy / Math.max(1,count)) + .22 * maxAmp;
    loudest = Math.max(loudest, envelope);
    peaks[b * 3] = envelope;
    peaks[b * 3 + 1] = Math.min(1, lowSum / total); // Bass dominance
    peaks[b * 3 + 2] = Math.min(1, highSum / total); // Treble dominance
  }
  // Display gain only. Never alter the audio buffer, its peak level or the mixer.
  if (fixedScale && fixedScale > 0) {
    for (let n = 0; n < peaks.length; n += 3) peaks[n] = Math.min(1, peaks[n] * fixedScale);
  } else {
    const scale = 1 / Math.max(.00045, loudest);
    for (let n = 0; n < peaks.length; n += 3) peaks[n] *= scale;
  }
  return peaks;
}

// ==================== MUSICAL KEY & CAMELOT WHEEL ANALYZER ====================
const NOTE_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const CAMELOT_MAJ = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"];
const CAMELOT_MIN = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"];
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function makeKeyInfo(root, mode) {
  const r = ((root % 12) + 12) % 12;
  const name = mode === "min" ? `${NOTE_NAMES[r]}m` : NOTE_NAMES[r];
  const camelot = mode === "min" ? CAMELOT_MIN[r] : CAMELOT_MAJ[r];
  return { root: r, mode, name, camelot, label: `${camelot} · ${name}` };
}

function shiftKeyInfo(keyInfo, semitones) {
  if (!keyInfo) return null;
  return makeKeyInfo(keyInfo.root + semitones, keyInfo.mode);
}

function computeHarmonicSyncSemitones(sourceKey, targetKey) {
  if (!sourceKey || !targetKey) return 0;
  // Relative major/minor share the same harmonic scale (+3 / -3 semitones)
  let targetRoot = targetKey.root;
  if (sourceKey.mode !== targetKey.mode) {
    targetRoot = sourceKey.mode === "min" ? (targetKey.root + 9) % 12 : (targetKey.root + 3) % 12;
  }
  let diff = (targetRoot - sourceKey.root + 12) % 12;
  if (diff > 6) diff -= 12;
  return Math.max(-6, Math.min(6, diff));
}

function getHarmonicCompatibility(keyA, keyB) {
  if (!keyA || !keyB) return { ready: false, match: false, badge: "" };
  const numA = parseInt(keyA.camelot, 10);
  const letA = keyA.camelot.slice(-1);
  const numB = parseInt(keyB.camelot, 10);
  const letB = keyB.camelot.slice(-1);
  const dist = Math.min((numA - numB + 12) % 12, (numB - numA + 12) % 12);
  const match = (numA === numB) || (letA === letB && dist <= 1);
  return {
    ready: true,
    match,
    badge: match ? `HARMONIC (${keyA.camelot}/${keyB.camelot})` : `KEY ${keyA.camelot} vs ${keyB.camelot}`,
  };
}

const KEY_HANN_512 = Float32Array.from({ length: 512 }, (_, n) => 0.5 * (1 - Math.cos((2 * Math.PI * n) / 511)));

// Fast (<10ms) Chromagram Musical Key Detector via boxcar-LPF decimated Goertzel resonators
export function analyzeMusicalKey(audioBuffer, at) {
  try {
    const sr = audioBuffer.sampleRate;
    const ch = audioBuffer.getChannelData(0);
    // Decimate to ~5512Hz with 4-tap boxcar LPF to suppress high-frequency aliasing.
    const dec = Math.max(1, Math.round(sr / 5512));
    const effSr = sr / dec;
    const start = at ?? Math.floor(ch.length * 0.22);
    const maxSamples = Math.min(Math.floor((ch.length - start) / dec), Math.floor(effSr * 10));
    if (maxSamples < 2048) return makeKeyInfo(9, "min");

    const buf = new Float32Array(maxSamples);
    const box = Math.min(dec, 4);
    const invBox = 1 / box;
    for (let i = 0; i < maxSamples; i++) {
      const idx = start + i * dec;
      let sum = 0;
      for (let t = 0; t < box && idx + t < ch.length; t++) sum += ch[idx + t];
      buf[i] = sum * invBox;
    }

    const chroma = new Float64Array(12);
    const winSize = 512;
    const numWins = Math.min(8, Math.floor(maxSamples / winSize));

    for (let pc = 0; pc < 12; pc++) {
      let energy = 0;
      // Check octaves 3, 4, 5 (130Hz..990Hz -- core harmonic body of music)
      for (let oct = 3; oct <= 5; oct++) {
        const midi = (oct + 1) * 12 + pc;
        const freq = 440 * Math.pow(2, (midi - 69) / 12);
        const w = (2 * Math.PI * freq) / effSr;
        const coeff = 2 * Math.cos(w);

        for (let wi = 0; wi < numWins; wi++) {
          const base = wi * winSize;
          let s1 = 0, s2 = 0;
          for (let n = 0; n < winSize; n++) {
            const s0 = buf[base + n] * KEY_HANN_512[n] + coeff * s1 - s2;
            s2 = s1;
            s1 = s0;
          }
          energy += Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
        }
      }
      chroma[pc] = Math.sqrt(energy);
    }

    let bestScore = -Infinity;
    let bestRoot = 0;
    let bestMode = "min";

    const corr = (profile, root) => {
      let dot = 0, n1 = 0, n2 = 0;
      for (let i = 0; i < 12; i++) {
        const a = chroma[(i + root) % 12];
        const b = profile[i];
        dot += a * b;
        n1 += a * a;
        n2 += b * b;
      }
      return dot / (Math.sqrt(n1 * n2) + 1e-9);
    };

    for (let r = 0; r < 12; r++) {
      const smaj = corr(KS_MAJOR, r);
      if (smaj > bestScore) { bestScore = smaj; bestRoot = r; bestMode = "maj"; }
      const smin = corr(KS_MINOR, r);
      if (smin > bestScore) { bestScore = smin; bestRoot = r; bestMode = "min"; }
    }
    return makeKeyInfo(bestRoot, bestMode);
  } catch {
    return makeKeyInfo(9, "min");
  }
}

// Fast (<30ms) BPM + First-Downbeat Phase Grid Analyzer with perceptual tempo prior & harmonic reinforcement
export function analyzeBeatGrid(audioBuffer, absoluteStart, baseSample = 0) {
  try {
    const sr = audioBuffer.sampleRate;
    const ch = audioBuffer.getChannelData(0);
    const startSample = absoluteStart == null
      ? Math.min(Math.floor(ch.length * 0.14), Math.max(0, ch.length - sr * 16))
      : absoluteStart - baseSample;
    const analyzeLen = Math.min(ch.length - startSample, sr * 16);
    if (analyzeLen < sr * 5) return { bpm: 120, offset: 0 };

    const hop = 512;
    const frames = Math.floor(analyzeLen / hop);
    const env = new Float32Array(frames);
    let prevEnergy = 0;
    let lp = 0;

    for (let f = 0; f < frames; f++) {
      const base = startSample + f * hop;
      let e = 0;
      // Low-pass bias emphasizes kick drums for cleaner beatgrid detection
      for (let i = 0; i < hop; i += 8) {
        lp += 0.14 * (ch[base + i] - lp);
        e += lp * lp;
      }
      env[f] = Math.max(0, e - prevEnergy);
      prevEnergy = e * 0.82 + prevEnergy * 0.18;
    }

    const fps = sr / hop;
    const minLag = Math.max(4, Math.floor((fps * 60) / 172));
    const maxLag = Math.min(frames - 8, Math.ceil((fps * 60) / 76));
    const minAcLag = Math.max(2, Math.floor(minLag / 2));
    const maxAcLag = Math.min(frames - 8, maxLag * 2);
    const ac = new Float32Array(maxAcLag + 1);

    for (let lag = minAcLag; lag <= maxAcLag; lag++) {
      let sum = 0;
      const count = frames - lag;
      for (let i = 0; i < count; i += 2) {
        sum += env[i] * env[i + lag];
      }
      ac[lag] = count > 0 ? sum / (count / 2) : 0;
    }

    let bestLag = Math.round((fps * 60) / 120);
    let bestScore = -1;

    for (let lag = minLag; lag <= maxLag; lag++) {
      const bpmCand = (fps * 60) / lag;
      const prior = 0.65 + 0.35 * Math.exp(-0.5 * Math.pow((bpmCand - 118) / 38, 2));
      let harmonic = ac[lag];
      const doubleLag = lag * 2;
      if (doubleLag <= maxAcLag) harmonic += 0.35 * ac[doubleLag];
      const halfLag = Math.round(lag / 2);
      if (halfLag >= minLag) harmonic += 0.20 * ac[halfLag];
      const score = harmonic * prior;
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }

    // 3-point parabolic refinement eliminates integer hop-lag quantization error (e.g. 138 BPM).
    let refinedLag = bestLag;
    if (bestLag > minLag && bestLag < maxLag) {
      const y0 = ac[bestLag - 1], y1 = ac[bestLag], y2 = ac[bestLag + 1];
      const denom = 2 * (y0 - 2 * y1 + y2);
      if (Math.abs(denom) > 1e-9 && y1 >= y0 && y1 >= y2) {
        const shift = Math.max(-0.5, Math.min(0.5, (y0 - y2) / denom));
        refinedLag = bestLag + shift;
      }
    }

    let bpm = (fps * 60) / refinedLag;
    while (bpm < 76) bpm *= 2;
    while (bpm > 168) bpm /= 2;
    bpm = Math.round(bpm * 10) / 10;

    // Detect best beat phase offset via comb alignment
    const framesPerBeat = (fps * 60) / bpm;
    const steps = Math.max(8, Math.round(framesPerBeat));
    let bestPhaseFrame = 0;
    let bestPhaseScore = -1;

    for (let ph = 0; ph < steps; ph++) {
      let s = 0;
      for (let pos = ph; pos < frames; pos += framesPerBeat) {
        const idx = Math.floor(pos);
        if (idx < frames) s += env[idx];
      }
      if (s > bestPhaseScore) {
        bestPhaseScore = s;
        bestPhaseFrame = ph;
      }
    }

    const absBeatSec = (baseSample + startSample + bestPhaseFrame * hop) / sr;
    const spb = 60 / bpm;
    const offset = absBeatSec - Math.floor(absBeatSec / spb) * spb;
    return { bpm, offset: Math.round(offset * 1000) / 1000 };
  } catch {
    return { bpm: 120, offset: 0 };
  }
}

// Fast RMS loudness auto-gain (targets ~0.22 RMS so YouTube and MP3 volumes match seamlessly)
function computeAutoGain(audioBuffer) {
  try {
    const ch = audioBuffer.getChannelData(0);
    const start = Math.floor(ch.length * 0.2);
    const end = Math.min(ch.length, Math.floor(ch.length * 0.8));
    const step = Math.max(1, Math.floor((end - start) / 16000));
    let sumSq = 0;
    let count = 0;
    for (let i = start; i < end; i += step) {
      const s = ch[i];
      sumSq += s * s;
      count++;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, count));
    if (rms < 0.01) return 1.0;
    return Math.max(0.55, Math.min(1.65, 0.22 / rms));
  } catch {
    return 1.0;
  }
}
