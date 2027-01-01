// Follow the hand position in the audio thread. Only a local window travels here.
class VinylReader extends AudioWorkletProcessor {
  constructor() {
    super();
    this.level = 0;
    this.velocity = 0;
    this.closing = false;
    this.accel = 1 - Math.exp(-1 / (sampleRate * .002));
    this.ramp = 1 - Math.exp(-1 / (sampleRate * .0018));
    this.glideAccel = 1 - Math.exp(-1 / (sampleRate * .010));
    this.glide = 0;
    this.lastMove = -1;
    // 3ms crossfade buffer state for clickless catch-up on large coalesced jumps.
    this.xfadeSamples = Math.max(16, Math.round(sampleRate * .003));
    this.xfadeRem = 0;
    this.oldPos = 0;
    this.oldVel = 0;
    this.oldLevel = 0;
    // Transformer scratch auto-gate: 0=off, 1=1/16, 2=1/32, 3=1/16 triplet.
    this.gateMode = 0;
    this.bpm = 120;
    this.gatePhase = 0;
    this.gateGain = 1;

    this.port.onmessage = ({ data }) => {
      if (data.close) { this.closing = true; return; }
      if (data.gateMode !== undefined) {
        const nextMode = data.gateMode | 0;
        if (nextMode !== this.gateMode) {
          this.gateMode = nextMode;
          if (nextMode > 0) this.gatePhase = 0;
        }
      }
      if (data.bpm !== undefined && data.bpm > 20) {
        this.bpm = data.bpm;
      }
      if (data.samples) {
        this.samples = data.samples;
        this.base = data.base;
        this.rate = data.rate / sampleRate;
        if (this.pos === undefined) this.pos = data.start;
      }
      if (data.target === undefined) return;
      if (this.target !== undefined && this.target !== data.target) {
        const sign = Math.sign(data.target - this.target);
        if (this.direction !== sign || currentTime - this.lastMove > .080) {
          this.glide = 0;
          this.strokeAt = currentTime;
          if (this.gateMode > 0) this.gatePhase = 0;
        } else {
          // A continuous rotation arrives as separated MIDI ticks. Spread
          // their movement across packets so pitch does not pulse each tick.
          this.glide = Math.max(0, Math.min(1, (currentTime - this.strokeAt - .07) / .13));
        }
        this.direction = sign;
        this.lastMove = currentTime;
      }
      this.target = data.target;
      // Coalesced MIDI packets can jump across the old PCM window. Crossfade
      // smoothly over 3ms from the retiring playback position instead of hard-zeroing.
      if (this.pos !== undefined && this.rate) {
        const gap = this.target - this.pos;
        if (Math.abs(gap) > this.rate * sampleRate * .12) {
          if (this.level > .001) {
            this.oldPos = this.pos;
            this.oldVel = this.velocity;
            this.oldLevel = this.level;
            this.xfadeRem = this.xfadeSamples;
          }
          this.pos = this.target - Math.sign(gap) * this.rate * sampleRate * .045;
          this.velocity = Math.sign(gap) * Math.min(Math.abs(this.velocity) * .35, this.rate);
          this.level = 0;
        }
      }
    };
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!this.samples || !out.length) return !this.closing;
    const a = this.samples[0], b = this.samples[1] || a;
    const left = out[0], right = out[1];
    let x = this.pos, v = this.velocity, gain = this.level;
    let oldX = this.oldPos, xfadeRem = this.xfadeRem;
    const oldVel = this.oldVel, oldLevel = this.oldLevel;
    const invXfade = 1 / this.xfadeSamples;
    const end = a.length - 1, max = 4.8 * this.rate;
    const accel = this.accel + (this.glideAccel - this.accel) * this.glide;
    const lag = sampleRate * (.0075 + this.glide * .0205);

    const gateMode = this.gateMode;
    let gatePhase = this.gatePhase, gateGain = this.gateGain;
    const gateMult = gateMode === 1 ? 4 : gateMode === 2 ? 8 : gateMode === 3 ? 6 : 0;
    const gateStep = gateMult ? (this.bpm / 60) * gateMult / sampleRate : 0;

    for (let i = 0; i < left.length; i++) {
      const error = this.target - x;
      const aim = Math.max(-max, Math.min(max, error / lag));
      v += (aim - v) * accel;
      const k = x - this.base;
      const inBounds = k >= 0 && k < end;
      const level = (this.closing || !inBounds) ? 0 : Math.min(.99, Math.abs(v) * 10 / this.rate);
      gain += (level - gain) * this.ramp;

      let targetGate = 1;
      if (gateStep > 0) {
        gatePhase += gateStep;
        if (gatePhase >= 1) gatePhase -= 1;
        if (gatePhase < .04) targetGate = gatePhase / .04;
        else if (gatePhase < .48) targetGate = 1;
        else if (gatePhase < .52) targetGate = (.52 - gatePhase) / .04;
        else targetGate = .02;
      }
      gateGain += (targetGate - gateGain) * this.ramp;
      const effGain = gain * gateGain;

      let sL = 0, sR = 0;
      if (inBounds) {
        const n = Math.floor(k), f = k - n;
        sL = (a[n] + (a[n + 1] - a[n]) * f) * effGain;
        if (right) sR = (b[n] + (b[n + 1] - b[n]) * f) * effGain;
      }
      if (xfadeRem > 0) {
        const ok = oldX - this.base;
        if (ok >= 0 && ok < end) {
          const on = Math.floor(ok), of = ok - on;
          const fadeOut = oldLevel * (xfadeRem * invXfade) * gateGain;
          sL += (a[on] + (a[on + 1] - a[on]) * of) * fadeOut;
          if (right) sR += (b[on] + (b[on + 1] - b[on]) * of) * fadeOut;
        }
        oldX += oldVel;
        xfadeRem--;
      }

      left[i] = sL;
      if (right) right[i] = sR;
      x += v;
    }

    this.pos = x;
    this.velocity = v;
    this.level = gain;
    this.oldPos = oldX;
    this.xfadeRem = xfadeRem;
    this.gatePhase = gatePhase;
    this.gateGain = gateGain;
    return !this.closing || gain > .0001 || xfadeRem > 0;
  }
}
registerProcessor("studio-vinyl", VinylReader);
