// A small back-and-forth gesture snaps back. A net quarter turn at normal
// sensitivity moves the transport. Measure travel in song seconds, not time held.
const SEEK_DISTANCE = 1.8 / 4;

// WebKit/Safari-safe AudioParam hold helper (guards cancelAndHoldAtTime).
function holdParam(param, now) {
  if (typeof param.cancelAndHoldAtTime === "function") {
    param.cancelAndHoldAtTime(now);
  } else {
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
  }
}

// A short voiced "ah" for the stylus. The transport, direction and pitch
// come from the live hand. No additional song or FX sample is played.
const scratchVoices = new WeakMap();
function scratchVoice(ctx) {
  if (scratchVoices.has(ctx)) return scratchVoices.get(ctx);
  const sr = 24000, buf = ctx.createBuffer(1, 4800, sr);
  const pcm = buf.getChannelData(0), tau = 2 * Math.PI;
  const partials = [0,.18,.17,.24,.67,1,.69,.27,.13,.17,.38,.31,.14,.06,.09,.19,.14];
  let seed = 531, prev = 0;
  for (let i = 0; i < pcm.length; i++) {
    const u = i / pcm.length, p = tau * (31*u + .086*Math.sin(tau*u) + .024*Math.sin(3*tau*u));
    let voice = 0;
    for (let n = 1; n < partials.length; n++) voice += partials[n] * Math.sin(p*n+.39*n*n);
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
    const noise = seed/2147483648-1;
    pcm[i] = .245 * (voice + .23*(noise-prev)*Math.min(1,i/40,(pcm.length-1-i)/40));
    prev = noise;
  }
  scratchVoices.set(ctx,buf);
  return buf;
}

const scratchCurve = Float32Array.from({length:1025}, (_, i) =>
  .685 * Math.tanh((i/512 - 1) * 2.28));

// Auto gain may exceed unity on quiet songs. Leave headroom only on the
// scratch branch, upstream of the ordinary deck gain and the master.
function scratchTrim(d) {
  return Math.min(1, 1.28 / (d.gain * Math.max(1, d.engine.masterVolume)));
}

function scratchPath(d) {
  const ctx = d.ctx, low = ctx.createBiquadFilter(), presence = ctx.createBiquadFilter();
  low.type = "lowshelf";
  low.frequency.value = 145;
  low.gain.value = -3;
  presence.type = "peaking";
  presence.frequency.value = 1750;
  presence.Q.value = .8;
  presence.gain.value = 3;
  const guard = ctx.createWaveShaper();
  guard.curve = scratchCurve;
  low.connect(presence);
  presence.connect(guard);
  const trim = ctx.createGain();
  trim.gain.value = scratchTrim(d);
  guard.connect(trim);
  trim.connect(d.nodes.inputGain);
  return {input:low, guard, trim};
}

function accentStroke(h, ctx, delta) {
  const now = ctx.currentTime, dir = Math.sign(delta);
  // Keep the vocal attack on quick strokes only. For a sustained spin,
  // leave just the live record in the scratch path, even on a slow turn.
  if (h.dir !== dir) { h.dir = dir; h.strokeAt = now; }
  const weight = Math.min(1, (.41 - Math.abs(h.target-h.start))/.18,
    (.19 - (now-h.strokeAt))/.09);
  if (weight <= 0) {
    if (h.voice && h.voice.dir) {
      const gain = h.voice.env.gain;
      holdParam(gain, now);
      gain.linearRampToValueAtTime(0, now + .006);
      h.voice.dir = 0;
    }
    return;
  }
  if (!h.voice) {
    const src = ctx.createBufferSource(), env = ctx.createGain();
    src.buffer = scratchVoice(ctx);
    src.loop = true;
    env.gain.value = 0;
    src.connect(env);
    env.connect(h.path.guard);
    src.start(now);
    h.voice = {src, env, last:-1, dir:0};
  }
  const v = h.voice, speed = Math.min(1, Math.abs(delta)/10);
  const rate = v.src.playbackRate, gain = v.env.gain;
  // A pull starts high, a push sweeps up. Each change of direction
  // retriggers the articulation, not a complete pre-recorded phrase.
  const fresh = v.dir !== dir || now - v.last > .075;
  if (fresh) {
    rate.cancelScheduledValues(now);
    rate.setValueAtTime(dir > 0 ? .67 : 1.57 + speed*.38, now);
    rate.exponentialRampToValueAtTime(dir > 0 ? 1.65 + speed*.4 : .62, now + .049);
    rate.exponentialRampToValueAtTime(dir > 0 ? 1.02 : .82, now + .100);
    v.began = now;
  } else if (now - v.began > .10) {
    rate.setTargetAtTime(.72 + speed * .85, now, .014);
  }
  holdParam(gain, now);
  const peak = weight * (dir > 0 ? .28 : .245) * (.89+.25*speed);
  if (fresh) gain.linearRampToValueAtTime(.01, now+.002);
  gain.linearRampToValueAtTime(peak, now+(fresh ? .007 : .003));
  gain.linearRampToValueAtTime(peak*.77, now+.024);
  gain.linearRampToValueAtTime(0, now+.065);
  v.last = now;
  v.dir = dir;
}

export class SlipFX {
  constructor(deck) {
    this.deck = deck;
    this.cut = null;
    this.hand = null;
    this.phrase = null;
    this.reversePhrase = null;
    this._lastEmitMs = 0;
  }
  updateHeadroom() {
    if (!this.hand) return;
    const gain = this.hand.path.trim.gain, target = scratchTrim(this.deck);
    gain.setTargetAtTime(target, this.deck.ctx.currentTime, target < gain.value ? .002 : .026);
  }
  updateGate() {
    if (!this.hand?.node) return;
    this.hand.node.port.postMessage({
      gateMode: this.deck.scratchGateMode || 0,
      bpm: this.deck.getEffectiveBpm() || 120,
    });
  }
  getSlipGhostPosition() {
    const h = this.hand, d = this.deck;
    if (!h || !h.playing || !d.engine.trueSlipMode || !d.ctx) return null;
    let slipPos = h.start + Math.max(0, d.ctx.currentTime - h.startedAt) * h.rate;
    if (d.loopActive && d.loopEnd > d.loopStart && slipPos >= d.loopEnd) {
      slipPos = d.loopStart + ((slipPos - d.loopStart) % (d.loopEnd - d.loopStart));
    }
    return Math.max(0, Math.min(d.duration - 0.01, slipPos));
  }
  level(value, time = .005) {
    const d = this.deck, t = d.ctx.currentTime, g = d.nodes.recordGain.gain;
    holdParam(g, t);
    g.linearRampToValueAtTime(value, t + time);
  }
  endCut(restoreDry = true) {
    const cut = this.cut;
    if (!cut) return;
    this.cut = null;
    const t = this.deck.ctx.currentTime;
    for (const src of cut.sources) {
      try { src.stop(t + .009); } catch {}
    }
    cut.bus.gain.setTargetAtTime(0, t, .002);
    if (!cut.remix && restoreDry) this.level(1, .009);
  }
  _hasRange(startSample, endSample) {
    const d = this.deck;
    if (!d.mix) return true;
    if (typeof d.mix.hasRange === "function") return d.mix.hasRange(startSample, endSample);
    const sr = d.buffer.sampleRate;
    return Array.from(d.mix.pieces.values()).some(({ at, buf }) => {
      const base = Math.round(at * sr);
      return base <= startSample && endSample <= base + buf.length;
    });
  }
  // Copy only the last two beats, even for an hour-long streamed set.
  _grabPhrase(position, beat) {
    const d = this.deck, original = d.buffer, sr = original.sampleRate;
    const end = Math.min(original.length, Math.floor(position * sr));
    const length = Math.min(end, Math.round(2 * beat * sr));
    if (length < .08 * sr) return null;
    if (!this._hasRange(end - length, end)) {
      d.mix?.prepare(position);
      return null;
    }
    const clip = d.ctx.createBuffer(Math.min(2, original.numberOfChannels), length, sr);
    for (let c = 0; c < clip.numberOfChannels; c++)
      original.copyFromChannel(clip.getChannelData(c), c, end - length);
    return clip;
  }
  clearRemix() {
    if (this.cut?.remix) this.endCut();
    this.phrase = null;
    this.reversePhrase = null;
  }
  syncRemixLevel() {
    const c = this.cut;
    if (!c?.remix) return;
    const level = this.deck.engine.samplerVolume * scratchTrim(this.deck);
    if (c.level !== level) {
      c.level = level;
      c.bus.gain.setTargetAtTime(level, this.deck.ctx.currentTime, .006);
    }
  }
  // One independent overlay per deck. The transport, dry audio and normal
  // FX chain never get a scheduled gain, filter or seek from this bank.
  remix(slot, drop) {
    const d = this.deck;
    if (!Number.isInteger(slot) || slot < 0 || slot > 6 || !d.isPlaying || !d.buffer || this.hand) return false;
    const pos = d.getCurrentTime();
    if (!d.isPlaying) return false;
    const club = slot === 6;
    const srcBeat = 60 / Math.max(50, Math.min(240, d.baseBpm || 120));
    const rate = d.getPlaybackRate(), beat = Math.max(.2, Math.min(1.5, srcBeat / rate));
    const phrase = club || slot === 0 || !this.phrase ? this._grabPhrase(pos, srcBeat) : this.phrase;
    if (!phrase || (club && !drop)) return false;
    if (!club && phrase !== this.phrase) {
      this.phrase = phrase;
      this.reversePhrase = null;
    }
    const ctx = d.ctx;
    if (slot === 3 && !this.reversePhrase) {
      const rev = ctx.createBuffer(phrase.numberOfChannels, phrase.length, phrase.sampleRate);
      for (let c = 0; c < rev.numberOfChannels; c++) {
        const pcm = rev.getChannelData(c);
        phrase.copyFromChannel(pcm, c);
        pcm.reverse();
      }
      this.reversePhrase = rev;
    }
    this.endCut();
    const at = ctx.currentTime + .004;
    const hp = ctx.createBiquadFilter(), presence = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = club ? 90 : 145;
    hp.Q.value = -.7;
    presence.type = "peaking";
    presence.frequency.value = 1900;
    presence.Q.value = .85;
    presence.gain.value = 2.8;
    const sum = ctx.createWaveShaper(), bus = ctx.createGain();
    sum.curve = scratchCurve;
    const level = d.engine.samplerVolume * scratchTrim(d);
    bus.gain.value = level;
    hp.connect(presence).connect(sum).connect(bus).connect(d.nodes.inputGain);
    const cut = this.cut = {remix:true, slot, bus, at, end:at, level, sources:[], hits:[]};
    const dispose = () => {
      hp.disconnect(); presence.disconnect(); sum.disconnect(); bus.disconnect();
      if (this.cut === cut) this.cut = null;
    };
    let active = 0;
    // The offset and duration are expressed in beats. Each slice has its own
    // short attack/release, including the roll's fastest subdivisions.
    const play = (offset, beats, gain = 1, pitch = 0, buf = phrase, dest = hp) => {
      const time = at + offset * beat;
      const speed = buf === drop ? 1 : rate * Math.pow(2, pitch / 12);
      const duration = Math.min(beats * beat, buf.duration / speed);
      const end = time + duration, voice = ctx.createBufferSource(), env = ctx.createGain();
      voice.buffer = buf;
      voice.playbackRate.value = speed;
      env.gain.setValueAtTime(0, time);
      env.gain.linearRampToValueAtTime(gain, time + Math.min(.003, duration * .15));
      env.gain.setValueAtTime(gain, end - Math.min(buf === drop ? .12 : .009, duration * .33));
      env.gain.linearRampToValueAtTime(0, end);
      voice.connect(env).connect(dest);
      cut.sources.push(voice);
      cut.hits.push(time);
      cut.end = Math.max(cut.end, end);
      active++;
      voice.onended = () => {
        voice.disconnect(); env.disconnect();
        if (--active === 0) dispose();
      };
      voice.start(time);
      voice.stop(end);
    };
    switch (slot) {
      case 0:
        for (let i = 0; i < 4; i++) play(i * .25, .225, .92 + .08 * i);
        play(1, 2, 1.1);
        break;
      case 1:
        play(0, .92, 1.1); play(1, .92, 1.1);
        break;
      case 2:
        for (let i = 0; i < 4; i++) play(i * .25, .23, 1);
        for (let i = 0; i < 8; i++) play(1 + i * .125, .116, 1.1, i * .55);
        break;
      case 3:
        play(0, 2, 1.08, 0, this.reversePhrase);
        break;
      case 4:
      case 5:
        [0, 3, 7, 12].forEach((semitones, i) => play(i * .5, .47, 1.03, slot === 4 ? semitones : -semitones));
        break;
      case 6: {
        // The first hit follows the button, the drop lands on the nearest
        // grid beat four beats later. No UI timer can delay the roll.
        const phase = (pos - (d.beatOffset || 0)) / srcBeat;
        const landing = 4 + Math.round(phase) - phase;
        const roll = landing - 2;
        cut.dropAt = at + landing * beat;
        hp.frequency.setValueAtTime(90, at);
        hp.frequency.exponentialRampToValueAtTime(2150, cut.dropAt - .03);
        play(0, roll, .94);
        for (let i = 0; i < 4; i++) play(roll + i * .25, .225, 1.08, i);
        for (let i = 0; i < 8; i++) play(roll + 1 + i * .125, .103, 1.16, i + 3);
        // Repeats of the last stab decay across the downbeat. Route the
        // sub impact past the high-pass, still through the deck and its PFL.
        for (let i = 0; i < 3; i++) play(landing + .125 + i * .25, .103, .78 * Math.pow(.53, i), 10);
        play(landing, 1.6, .74, 0, drop, sum);
        break;
      }
    }
    cut.hits.sort((x, y) => x - y);
    return true;
  }
  lastRemixHit(now) {
    const hits = this.cut?.hits;
    if (hits) for (let i = hits.length - 1; i >= 0; i--) if (hits[i] <= now) return hits[i];
    return -10;
  }
  // Cut a phrase from the current record. The stylus glides along a continuous
  // path with a short fader gate on the returns. The dry song never stops.
  scratchPhrase(style) {
    const d = this.deck;
    if (!d.isPlaying || !d.buffer || this.hand) return false;
    const ctx = d.ctx, buf = d.buffer, sr = buf.sampleRate, rate = d.getPlaybackRate();
    const position = d.getCurrentTime(), info = d.getBeatInfo();
    const beat = info.secPerBeat / rate;
    const duration = beat * (style === 3 ? 2 : 1);
    if (!Number.isFinite(duration) || duration < .12 || duration > 3 ||
        position + (duration + .008) * rate >= d.duration) return false;
    const start = (position + .008 * rate) * sr;
    const n = Math.ceil(sr * duration);
    const strokes = [1, 2, 2, 3][style];
    const reach = Math.min(.245 * sr, .65 * n * rate / strokes);
    const startSample = Math.floor(start);
    const needLen = Math.ceil(reach) + 3;
    if (!this._hasRange(startSample, startSample + needLen)) {
      d.mix?.prepare(position);
      return false;
    }
    this.endCut(false);
    const now = ctx.currentTime;
    const t = now + .008;
    const clip = ctx.createBuffer(Math.min(2, buf.numberOfChannels), n, sr);
    const output = Array.from({length:clip.numberOfChannels}, (_, c) => clip.getChannelData(c));
    const input = output.map((_, c) => {
      const piece = new Float32Array(needLen);
      buf.copyFromChannel(piece, c, startSample);
      return piece;
    });
    for (let i = 0; i < n; i++) {
      const u = i / n, cycle = u * strokes, part = cycle % 1;
      const pos = start % 1 + reach * (.5 - .5 * Math.cos(cycle * 2 * Math.PI));
      const j = Math.floor(pos), frac = pos - j;
      const gate = style === 2 ? Math.min(1, Math.max(0, (.34 - Math.abs(part - .27)) * 27))
        : style === 3 ? .22 + .78 * Math.min(1, Math.abs(Math.sin(u * 8 * Math.PI)) * 4) : 1;
      const env = gate * Math.min(1, Math.abs(Math.sin(cycle * 2 * Math.PI)) * 6, i / (sr * .008), (n - i) / (sr * .023));
      for (let c = 0; c < input.length; c++) {
        const data = input[c];
        output[c][i] = (data[j] + (data[j + 1] - data[j]) * frac) * env;
      }
    }
    const bus = ctx.createGain(), voice = ctx.createBufferSource();
    const cut = this.cut = {bus, sources:[voice], at:t};
    voice.buffer = clip;
    bus.gain.value = .9;
    voice.connect(bus); bus.connect(d.nodes.inputGain);
    const dry = d.nodes.recordGain.gain;
    holdParam(dry, now);
    dry.linearRampToValueAtTime(.24, t + .013);
    dry.setValueAtTime(.24, t + duration - .038);
    dry.linearRampToValueAtTime(1, t + duration);
    voice.onended = () => {
      voice.disconnect(); bus.disconnect();
      if (this.cut === cut) this.cut = null;
    };
    voice.start(t);
    return true;
  }
  // Cue a small slice without seeking or changing the deck's transport.
  punch(kind) {
    const d = this.deck;
    if (!d.isPlaying || !d.buffer || this.hand || !["roll", "echo", "reverse"].includes(kind)) return false;
    const buf = d.buffer, ctx = d.ctx, sr = buf.sampleRate, rate = d.getPlaybackRate();
    const position = d.getCurrentTime();
    const beat = 60 / Math.max(50, d.baseBpm), realBeat = beat / rate;
    if (position + beat >= d.duration) return false;
    const roll = kind === "roll", reverse = kind === "reverse";
    const count = reverse ? 1 : 4;
    const duration = roll ? realBeat / 4 : reverse ? realBeat : realBeat / 2;
    const length = Math.max(2, Math.floor(sr * duration * rate));
    const start = Math.max(0, Math.min(buf.length - length, Math.floor(position * sr) - (reverse ? length : 0)));
    if (!this._hasRange(start, start + length)) {
      d.mix?.prepare(position);
      return false;
    }
    this.endCut(kind === "echo");
    const now = ctx.currentTime;
    const t = now + .005;
    const clip = ctx.createBuffer(Math.min(2, buf.numberOfChannels), length, sr);
    for (let c = 0; c < clip.numberOfChannels; c++) {
      const samples = clip.getChannelData(c);
      buf.copyFromChannel(samples, c, start);
      if (reverse) samples.reverse();
    }
    const bus = ctx.createGain(), cut = {bus, sources:[], at:t};
    bus.connect(d.nodes.inputGain);
    this.cut = cut;
    const dry = d.nodes.recordGain.gain;
    if (kind !== "echo") {
      holdParam(dry, now);
      dry.linearRampToValueAtTime(.025, t + .006);
      dry.setValueAtTime(.025, t + realBeat - .018);
      dry.linearRampToValueAtTime(1, t + realBeat);
    }
    let active = count;
    for (let i = 0; i < count; i++) {
      const echo = kind === "echo";
      const at = t + (i + (echo ? 1 : 0)) * duration;
      const gain = echo ? .40 * Math.pow(.57, i) : .9;
      const voice = ctx.createBufferSource(), env = ctx.createGain();
      voice.buffer = clip;
      voice.playbackRate.value = rate;
      env.gain.setValueAtTime(0, at);
      env.gain.linearRampToValueAtTime(gain, at + .004);
      env.gain.setValueAtTime(gain, at + duration - .015);
      env.gain.linearRampToValueAtTime(0, at + duration - .001);
      voice.connect(env);
      env.connect(bus);
      voice.onended = () => {
        voice.disconnect(); env.disconnect();
        if (--active === 0) {
          bus.disconnect();
          if (this.cut === cut) this.cut = null;
        }
      };
      cut.sources.push(voice);
      voice.start(at);
    }
    return true;
  }
  start() {
    const d = this.deck;
    if (!d.buffer) return;
    if (this.hand) { this.arm(); return; }
    this.endCut();
    d.engine.ensureContext();
    const ctx = d.ctx, playing = d.isPlaying, pos = d.getCurrentTime();
    if (playing && !d.isPlaying) return;
    this._lastEmitMs = 0;
    const hand = this.hand = {
      target: pos,
      start: pos,
      startedAt: ctx.currentTime,
      rate: d.getPlaybackRate(),
      base: -1,
      playing,
      node: null,
      grains: null,
      path: scratchPath(d),
      get pos() { return this.target; },
      get willSeek() { return !this.playing || Math.abs(this.target - this.start) >= SEEK_DISTANCE - 1e-8; },
    };
    if (playing) {
      // Retain PLAY intent so a real PAUSE, CUE, seek or load can cancel it.
      // No dry source keeps advancing behind a muted fader.
      d.offset = pos;
      this.level(0, .004);
      d._stopSourceNodeOnly(.004);
      d._applyFX();
    }
    if (d.engine.vinylReady) {
      try {
        hand.node = new AudioWorkletNode(ctx, "studio-vinyl", {numberOfInputs:0, numberOfOutputs:1, outputChannelCount:[2]});
        hand.node.connect(hand.path.input);
        hand.node.onprocessorerror = () => {
          if (this.hand !== hand) return;
          hand.node.disconnect();
          hand.node.port.close();
          hand.node = null;
        };
      } catch { hand.node = null; }
    }
    this.send();
    this.arm();
  }
  arm() {
    clearTimeout(this.watchdog);
    // Only synthesize a release for jogs that send motion without a touch note.
    // A real touch can be held indefinitely, including with no motion at all.
    if (!this.deck.isTouchingJog) this.watchdog = setTimeout(() => this.release(), 110);
  }
  move(delta, sensitivity) {
    this.start();
    const d = this.deck, h = this.hand;
    if (!h) return;
    const step = delta * 1.8 / 512 * sensitivity;
    const previous = h.target;
    h.target = Math.max(0, Math.min(d.duration - .001, previous + step));
    if (h.target === previous) return;
    if (!h.playing) d.offset = h.target;
    d.mix?.prepare(h.target);
    accentStroke(h, d.ctx, delta);
    if (h.node) this.send();
    else {
      if (!h.grains) {
        h.grains = d.ctx.createGain();
        h.grains.connect(h.path.input);
      }
      d._playScratchGrain(h.target, delta, h.grains);
    }
    const nowMs = performance.now();
    if (nowMs - this._lastEmitMs >= 30) {
      this._lastEmitMs = nowMs;
      d.engine.emit("stateChanged");
    }
  }
  refreshWindow() {
    if (!this.hand?.node) return;
    this.hand.base = -1;
    this.send();
  }
  send() {
    const h = this.hand;
    if (!h.node) return;
    const audio = this.deck.buffer, sr = audio.sampleRate;
    const target = Math.floor(h.target * sr);
    if (h.base < 0 || (h.base > 0 && target < h.base + .25 * sr) ||
        (h.end < audio.length && target > h.end - .25 * sr)) {
      const size = Math.min(audio.length, sr * 2);
      h.base = Math.max(0, Math.min(audio.length - size, target - sr));
      h.end = h.base + size;
      const samples = [];
      for (let c = 0; c < Math.min(2, audio.numberOfChannels); c++) {
        const piece = new Float32Array(size);
        audio.copyFromChannel(piece, c, h.base);
        samples.push(piece);
      }
      h.node.port.postMessage({
        samples,
        base: h.base,
        start: h.start * sr,
        target,
        rate: sr,
        gateMode: this.deck.scratchGateMode || 0,
        bpm: this.deck.getEffectiveBpm() || 120,
      }, samples.map(s => s.buffer));
    } else {
      h.node.port.postMessage({ target });
    }
  }
  release(resume = true) {
    const h = this.hand;
    if (!h) return;
    const d = this.deck, t = d.ctx.currentTime;
    this.hand = null;
    this._lastEmitMs = 0;
    clearTimeout(this.watchdog);
    if (h.node) {
      const node = h.node;
      node.port.postMessage({ close: true });
      setTimeout(() => { try { node.disconnect(); node.port.close(); } catch {} }, 45);
    }
    if (h.grains) {
      h.grains.gain.setTargetAtTime(0, t, .0015);
      setTimeout(() => { try { h.grains.disconnect(); } catch {} }, 25);
    }
    if (h.voice) {
      const { src, env } = h.voice;
      holdParam(env.gain, t);
      env.gain.linearRampToValueAtTime(0, t + .004);
      src.onended = () => { try { src.disconnect(); env.disconnect(); } catch {} };
      try { src.stop(t + .005); } catch {}
    }
    setTimeout(() => { try { h.path.guard.disconnect(); h.path.trim.disconnect(); } catch {} }, 50);
    const seek = h.willSeek;
    let position;
    if (seek) {
      position = h.target;
    } else if (h.playing && d.engine.trueSlipMode) {
      let slipPos = h.start + Math.max(0, t - h.startedAt) * h.rate;
      if (d.loopActive && d.loopEnd > d.loopStart && slipPos >= d.loopEnd) {
        slipPos = d.loopStart + ((slipPos - d.loopStart) % (d.loopEnd - d.loopStart));
      }
      position = Math.max(0, Math.min(d.duration - 0.01, slipPos));
    } else {
      position = h.start;
    }
    // Do not let an old loop wrap a deliberate seek back to its beginning.
    if (seek && h.target !== h.start && d.loopActive && (position < d.loopStart || position >= d.loopEnd))
      d.loopActive = false;
    d.offset = position;
    if (h.playing) d.startedAt = t;
    this.level(1, .005);
    if (resume && h.playing && d.isPlaying && d.buffer) d._startSourceAt(position);
    else d.mix?.prepare(position);
    if (resume) d.engine.emit("stateChanged");
  }
  // Explicit transport actions own the next source. Never auto-start on cancel.
  cancel() { this.endCut(); this.release(false); }
}
