// ============================================================================
// MODULE 7: COMBAT, ELEMENTAL REACTIONS, DESTRUCTIBLES, CONDUCTIVE PUDDLES, PERKS & HUD
// ============================================================================
import * as THREE from 'three';

export class SoundFX {
  constructor(audioPrng) {
    this.audioPrng = audioPrng;
    this.ctx = null;
    this.noiseBuf = null;
    this.crispNoiseBuf = null;
    this.master = null;
    this.rainStarted = false;
    this.droneOscA = null;
    this.droneOscB = null;
    this.droneFilter = null;
    this.droneGain = null;
    this.activeVoices = 0;
    this.maxVoices = 6;
    this.lastShotMs = -1000;
    this.lastHitMs = -1000;
    this.lastReactionMs = -1000;
    // Pre-generate deterministic noise buffers at boot so unlock() stays fast and non-blocking
    const nLen = 12000;
    this._noiseSamples = new Float32Array(nLen);
    let b0 = 0;
    for (let i = 0; i < nLen; i++) {
      const w = this.audioPrng.next() * 2 - 1;
      b0 = 0.94 * b0 + w * 0.06;
      this._noiseSamples[i] = w * 0.65 + b0 * 1.4;
    }
    const cLen = 3600;
    this._crispSamples = new Float32Array(cLen);
    for (let i = 0; i < cLen; i++) {
      const env = 1 - i / cLen;
      this._crispSamples[i] = (this.audioPrng.next() * 2 - 1) * env;
    }
    this._ambientPending = false;
  }
  _canAlloc(weight = 1) {
    return Boolean(this.ctx && this.ctx.state === 'running' && this.master && (this.activeVoices + weight) <= this.maxVoices);
  }
  _trackVoice(node) {
    if (!node) return;
    this.activeVoices++;
    node.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    };
  }
  _startAmbientNodes() {
    this._ambientPending = false;
    if (this.rainStarted || !this.ctx || !this.noiseBuf || !this.master) return;
    try {
      this.rainStarted = true;
      const rainSrc = this.ctx.createBufferSource(); rainSrc.buffer = this.noiseBuf; rainSrc.loop = true;
      const rainFilt = this.ctx.createBiquadFilter(); rainFilt.type = 'bandpass'; rainFilt.frequency.value = 820; rainFilt.Q.value = 0.55;
      const rainGain = this.ctx.createGain(); rainGain.gain.value = 0.028;
      rainSrc.connect(rainFilt); rainFilt.connect(rainGain); rainGain.connect(this.master);
      rainSrc.start();

      // Pre-allocated adaptive sector tension drone (zero setInterval)
      this.droneOscA = this.ctx.createOscillator();
      this.droneOscB = this.ctx.createOscillator();
      this.droneFilter = this.ctx.createBiquadFilter();
      this.droneGain = this.ctx.createGain();
      this.droneOscA.type = 'sawtooth'; this.droneOscA.frequency.value = 55;
      this.droneOscB.type = 'triangle'; this.droneOscB.frequency.value = 82.4;
      this.droneFilter.type = 'lowpass'; this.droneFilter.frequency.value = 240; this.droneFilter.Q.value = 1.8;
      this.droneGain.gain.value = 0.012;
      this.droneOscA.connect(this.droneFilter);
      this.droneOscB.connect(this.droneFilter);
      this.droneFilter.connect(this.droneGain);
      this.droneGain.connect(this.master);
      this.droneOscA.start();
      this.droneOscB.start();
    } catch {}
  }
  unlock() {
    try {
      if (this.ctx && this.ctx.state === 'running' && (this.rainStarted || this._ambientPending)) return;
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -14; comp.knee.value = 18; comp.ratio.value = 6;
        comp.attack.value = 0.003; comp.release.value = 0.18;
        const mg = this.ctx.createGain(); mg.gain.value = 0.92;
        comp.connect(mg); mg.connect(this.ctx.destination);
        this.master = comp;

        const len = Math.max(4096, Math.min(this._noiseSamples.length, this.ctx.sampleRate >> 2));
        this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        this.noiseBuf.getChannelData(0).set(this._noiseSamples.subarray(0, len));

        const cLen = Math.max(1024, Math.min(this._crispSamples.length, Math.floor(this.ctx.sampleRate * 0.08)));
        this.crispNoiseBuf = this.ctx.createBuffer(1, cLen, this.ctx.sampleRate);
        this.crispNoiseBuf.getChannelData(0).set(this._crispSamples.subarray(0, cLen));
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      if (!this.rainStarted && !this._ambientPending && this.noiseBuf && this.master) {
        this._ambientPending = true;
        setTimeout(() => this._startAmbientNodes(), 0);
      }
    } catch {}
  }
  setTension(tension01 = 0, sectorOrArchetype = 1, isPaused = false) {
    if (!this.ctx || !this.droneFilter || !this.droneGain || !this.droneOscA || !this.droneOscB) return;
    const t = this.ctx.currentTime;
    const clamped = Math.max(0, Math.min(1, Number(tension01) || 0));
    const baseHz = (sectorOrArchetype === 'emp_reactor_vault' || sectorOrArchetype === 2)
      ? 46.25
      : ((sectorOrArchetype === 'rooftop_uplinks' || sectorOrArchetype === 3) ? 73.42 : 55.0);
    const targetGain = isPaused ? 0.008 : (0.012 + clamped * 0.032);
    const targetFreq = isPaused ? 180 : (220 + clamped * 560);
    this.droneOscA.frequency.setTargetAtTime(baseHz, t, 0.35);
    this.droneOscB.frequency.setTargetAtTime(baseHz * 1.498, t, 0.35);
    this.droneFilter.frequency.setTargetAtTime(targetFreq, t, 0.35);
    this.droneGain.gain.setTargetAtTime(targetGain, t, 0.35);
  }
  playShot(wepId, opts = {}) {
    if (!this.ctx || !this.noiseBuf || !this.master) return;
    const nowMs = performance.now();
    if (wepId === 'm4a1' && (nowMs - this.lastShotMs) < 95) return;
    if (!this._canAlloc(2)) return;
    this.lastShotMs = nowMs;
    const t = this.ctx.currentTime;
    const sup = Boolean(opts?.suppressed);
    const elem = opts?.element || 'kinetic';
    const lightVoice = this.activeVoices >= 2;

    const src = this.ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const gain = this.ctx.createGain();
    if (lightVoice && wepId === 'm4a1') {
      src.connect(gain); gain.connect(this.master);
      this._trackVoice(src);
      gain.gain.setValueAtTime(sup ? 0.11 : 0.19, t); gain.gain.exponentialRampToValueAtTime(0.001, t + (sup ? 0.065 : 0.11));
      src.start(t); src.stop(t + 0.12);
      return;
    }
    const filt = this.ctx.createBiquadFilter();
    src.connect(filt); filt.connect(gain); gain.connect(this.master);
    this._trackVoice(src);
    let osc = null, og = null;
    if (!lightVoice) {
      osc = this.ctx.createOscillator(); og = this.ctx.createGain();
      osc.connect(og); og.connect(this.master);
      this._trackVoice(osc);
    }

    if (wepId === 'm4a1') {
      filt.type = sup ? 'lowpass' : 'bandpass';
      filt.frequency.setValueAtTime(sup ? 780 : 1620, t); filt.Q.value = 0.9;
      gain.gain.setValueAtTime(sup ? 0.14 : 0.25, t); gain.gain.exponentialRampToValueAtTime(0.001, t + (sup ? 0.065 : 0.12));
      if (osc) {
        osc.type = 'triangle'; osc.frequency.setValueAtTime(sup ? 135 : 175, t); osc.frequency.exponentialRampToValueAtTime(44, t + (sup ? 0.05 : 0.08));
        og.gain.setValueAtTime(sup ? 0.12 : 0.22, t); og.gain.exponentialRampToValueAtTime(0.001, t + (sup ? 0.05 : 0.08));
      }
    } else if (wepId === 'm870') {
      filt.type = 'lowpass'; filt.frequency.setValueAtTime(sup ? 620 : 1250, t);
      gain.gain.setValueAtTime(sup ? 0.24 : 0.42, t); gain.gain.exponentialRampToValueAtTime(0.001, t + (sup ? 0.14 : 0.27));
      if (osc) {
        osc.type = 'sawtooth'; osc.frequency.setValueAtTime(118, t); osc.frequency.exponentialRampToValueAtTime(28, t + (sup ? 0.12 : 0.22));
        og.gain.setValueAtTime(sup ? 0.18 : 0.32, t); og.gain.exponentialRampToValueAtTime(0.001, t + (sup ? 0.12 : 0.22));
      }
      if (!lightVoice && this._canAlloc(3)) {
        const pOsc = this.ctx.createOscillator(); const pg = this.ctx.createGain();
        pOsc.type = 'square'; pOsc.frequency.setValueAtTime(520, t + 0.24); pOsc.frequency.setValueAtTime(760, t + 0.30);
        pg.gain.setValueAtTime(0.001, t); pg.gain.setValueAtTime(0.055, t + 0.24); pg.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
        pOsc.connect(pg); pg.connect(this.master); this._trackVoice(pOsc); pOsc.start(t + 0.23); pOsc.stop(t + 0.36);
      }
    } else if (wepId === 'rail_awp') {
      filt.type = sup ? 'bandpass' : 'highpass'; filt.frequency.setValueAtTime(sup ? 640 : 980, t);
      gain.gain.setValueAtTime(sup ? 0.18 : 0.32, t); gain.gain.exponentialRampToValueAtTime(0.001, t + (sup ? 0.16 : 0.30));
      if (osc) {
        osc.type = 'sawtooth'; osc.frequency.setValueAtTime(sup ? 780 : 1320, t); osc.frequency.exponentialRampToValueAtTime(78, t + (sup ? 0.15 : 0.28));
        og.gain.setValueAtTime(sup ? 0.15 : 0.26, t); og.gain.exponentialRampToValueAtTime(0.001, t + (sup ? 0.15 : 0.28));
      }
    } else {
      filt.type = 'lowpass'; filt.frequency.setValueAtTime(sup ? 440 : 620, t);
      gain.gain.setValueAtTime(sup ? 0.16 : 0.26, t); gain.gain.exponentialRampToValueAtTime(0.001, t + (sup ? 0.12 : 0.20));
      if (osc) {
        osc.type = 'sine'; osc.frequency.setValueAtTime(215, t); osc.frequency.exponentialRampToValueAtTime(48, t + (sup ? 0.11 : 0.18));
        og.gain.setValueAtTime(sup ? 0.22 : 0.36, t); og.gain.exponentialRampToValueAtTime(0.001, t + (sup ? 0.11 : 0.18));
      }
    }
    if (!lightVoice && (elem === 'cryo' || elem === 'fire') && this._canAlloc(3)) {
      const shimmer = this.ctx.createOscillator(); const sg = this.ctx.createGain();
      shimmer.type = 'sine';
      shimmer.frequency.setValueAtTime(elem === 'cryo' ? 2180 : 320, t);
      shimmer.frequency.exponentialRampToValueAtTime(elem === 'cryo' ? 1440 : 140, t + 0.09);
      sg.gain.setValueAtTime(0.055, t); sg.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
      shimmer.connect(sg); sg.connect(this.master); this._trackVoice(shimmer);
      shimmer.start(t); shimmer.stop(t + 0.10);
    }
    src.start(t); src.stop(t + 0.32);
    if (osc) { osc.start(t); osc.stop(t + 0.30); }
  }
  playHit(kind = 'body') {
    if (!this.ctx || !this.master) return;
    const nowMs = performance.now();
    if (kind !== 'kill' && (nowMs - this.lastHitMs) < 65) return;
    if (!this._canAlloc(1)) return;
    this.lastHitMs = nowMs;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator(); const g = this.ctx.createGain();
    osc.connect(g); g.connect(this.master); this._trackVoice(osc);
    if (kind === 'kill') {
      osc.type = 'triangle'; osc.frequency.setValueAtTime(980, t); osc.frequency.setValueAtTime(1480, t + 0.04);
      g.gain.setValueAtTime(0.24, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      osc.start(t); osc.stop(t + 0.15);
    } else if (kind === 'crit') {
      osc.type = 'triangle'; osc.frequency.setValueAtTime(1680, t); osc.frequency.setValueAtTime(2280, t + 0.045);
      g.gain.setValueAtTime(0.24, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
      osc.start(t); osc.stop(t + 0.16);
    } else if (kind === 'shield') {
      osc.type = 'sine'; osc.frequency.setValueAtTime(1320, t); osc.frequency.exponentialRampToValueAtTime(620, t + 0.08);
      g.gain.setValueAtTime(0.17, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      osc.start(t); osc.stop(t + 0.10);
    } else {
      osc.type = 'sine'; osc.frequency.setValueAtTime(880, t);
      g.gain.setValueAtTime(0.13, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      osc.start(t); osc.stop(t + 0.07);
    }
  }
  playExplosion() {
    if (!this.ctx || !this.noiseBuf || !this.master || !this._canAlloc(1)) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass'; filt.frequency.setValueAtTime(580, t); filt.frequency.exponentialRampToValueAtTime(55, t + 0.74);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.54, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.80);
    src.connect(filt); filt.connect(g); g.connect(this.master); this._trackVoice(src);
    src.start(t); src.stop(t + 0.82);
  }
  playEmp() {
    if (!this.ctx || !this.master || !this._canAlloc(1)) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator(); const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(920, t); osc.frequency.exponentialRampToValueAtTime(42, t + 0.50);
    g.gain.setValueAtTime(0.32, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.52);
    osc.connect(g); g.connect(this.master); this._trackVoice(osc); osc.start(t); osc.stop(t + 0.54);
  }
  playReload(wepId = 'm4a1') {
    if (!this.ctx || !this.master || !this._canAlloc(2)) return;
    const t = this.ctx.currentTime;
    const freqs = wepId === 'rail_awp' ? [480, 740, 1080] : [360, 620, 890];
    const times = [0.0, 0.11, 0.24];
    for (let i = 0; i < 3; i++) {
      if (!this._canAlloc(1)) break;
      const osc = this.ctx.createOscillator(); const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freqs[i], t + times[i]);
      g.gain.setValueAtTime(0.001, t);
      g.gain.setValueAtTime(0.08, t + times[i]);
      g.gain.exponentialRampToValueAtTime(0.001, t + times[i] + 0.06);
      osc.connect(g); g.connect(this.master); this._trackVoice(osc);
      osc.start(t + times[i]); osc.stop(t + times[i] + 0.065);
    }
    if (this.crispNoiseBuf && this._canAlloc(1)) {
      const n = this.ctx.createBufferSource(); n.buffer = this.crispNoiseBuf;
      const bp = this.ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1850;
      const ng = this.ctx.createGain(); ng.gain.setValueAtTime(0.06, t + 0.11); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.19);
      n.connect(bp); bp.connect(ng); ng.connect(this.master); this._trackVoice(n);
      n.start(t + 0.11); n.stop(t + 0.20);
    }
  }
  playJump(isDouble = false) {
    if (!this.ctx || !this.master || !this._canAlloc(1)) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator(); const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isDouble ? 360 : 210, t);
    osc.frequency.exponentialRampToValueAtTime(isDouble ? 680 : 340, t + 0.12);
    g.gain.setValueAtTime(0.10, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    osc.connect(g); g.connect(this.master); this._trackVoice(osc); osc.start(t); osc.stop(t + 0.15);
  }
  playMobility(kind) {
    if (!this.ctx || !this.master || !this._canAlloc(1)) return;
    const t = this.ctx.currentTime;
    if (kind === 'parry') {
      const partials = [1180, 1790, 2640];
      for (let i = 0; i < partials.length; i++) {
        if (!this._canAlloc(1)) break;
        const osc = this.ctx.createOscillator(); const g = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(partials[i], t);
        osc.frequency.exponentialRampToValueAtTime(partials[i] * 1.16, t + 0.16);
        g.gain.setValueAtTime(0.09 / (i + 1), t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.19);
        osc.connect(g); g.connect(this.master); this._trackVoice(osc);
        osc.start(t); osc.stop(t + 0.20);
      }
      if (this.crispNoiseBuf && this._canAlloc(1)) {
        const src = this.ctx.createBufferSource(); src.buffer = this.crispNoiseBuf;
        const hp = this.ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2600;
        const ng = this.ctx.createGain(); ng.gain.setValueAtTime(0.14, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
        src.connect(hp); hp.connect(ng); ng.connect(this.master); this._trackVoice(src);
        src.start(t); src.stop(t + 0.085);
      }
      return;
    }
    const osc = this.ctx.createOscillator(); const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    const f0 = kind === 'dash' ? 720 : kind === 'grapple' ? 540 : 260;
    osc.frequency.setValueAtTime(f0, t); osc.frequency.exponentialRampToValueAtTime(160, t + 0.16);
    g.gain.setValueAtTime(0.11, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    osc.connect(g); g.connect(this.master); this._trackVoice(osc); osc.start(t); osc.stop(t + 0.19);
    if (this.noiseBuf && this._canAlloc(1)) {
      const src = this.ctx.createBufferSource(); src.buffer = this.noiseBuf;
      const bp = this.ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.setValueAtTime(kind === 'dash' ? 1400 : 880, t);
      bp.frequency.exponentialRampToValueAtTime(340, t + 0.16);
      const ng = this.ctx.createGain(); ng.gain.setValueAtTime(0.10, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
      src.connect(bp); bp.connect(ng); ng.connect(this.master); this._trackVoice(src);
      src.start(t); src.stop(t + 0.18);
    }
  }
  playReaction(kind) {
    if (!this.ctx || !this.master) return;
    const nowMs = performance.now();
    if ((nowMs - this.lastReactionMs) < 85) return;
    this.lastReactionMs = nowMs;
    const t = this.ctx.currentTime;
    if (kind === 'shatter') {
      const notes = [1760, 2349, 3136];
      for (let i = 0; i < notes.length; i++) {
        if (!this._canAlloc(1)) break;
        const osc = this.ctx.createOscillator(); const g = this.ctx.createGain();
        osc.type = 'sine'; osc.frequency.setValueAtTime(notes[i], t + i * 0.025);
        g.gain.setValueAtTime(0.11, t + i * 0.025); g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.025 + 0.16);
        osc.connect(g); g.connect(this.master); this._trackVoice(osc);
        osc.start(t + i * 0.025); osc.stop(t + i * 0.025 + 0.17);
      }
      this.playShatter();
    } else if (kind === 'chainShock') {
      for (let i = 0; i < 3; i++) {
        if (!this._canAlloc(1)) break;
        const osc = this.ctx.createOscillator(); const g = this.ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(420 + i * 160, t + i * 0.035);
        osc.frequency.exponentialRampToValueAtTime(980, t + i * 0.035 + 0.07);
        g.gain.setValueAtTime(0.08, t + i * 0.035); g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.035 + 0.09);
        osc.connect(g); g.connect(this.master); this._trackVoice(osc);
        osc.start(t + i * 0.035); osc.stop(t + i * 0.035 + 0.10);
      }
    } else if (kind === 'thermalShock') {
      if (this._canAlloc(1)) {
        const osc = this.ctx.createOscillator(); const g = this.ctx.createGain();
        osc.type = 'sawtooth'; osc.frequency.setValueAtTime(140, t); osc.frequency.exponentialRampToValueAtTime(36, t + 0.34);
        g.gain.setValueAtTime(0.24, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
        osc.connect(g); g.connect(this.master); this._trackVoice(osc); osc.start(t); osc.stop(t + 0.37);
      }
      if (this.noiseBuf && this._canAlloc(1)) {
        const src = this.ctx.createBufferSource(); src.buffer = this.noiseBuf;
        const bp = this.ctx.createBiquadFilter(); bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1200, t); bp.frequency.exponentialRampToValueAtTime(3200, t + 0.25);
        const g = this.ctx.createGain(); g.gain.setValueAtTime(0.18, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
        src.connect(bp); bp.connect(g); g.connect(this.master); this._trackVoice(src);
        src.start(t); src.stop(t + 0.27);
      }
    } else if (kind === 'empStrip') {
      if (this._canAlloc(1)) {
        const osc = this.ctx.createOscillator(); const filt = this.ctx.createBiquadFilter(); const g = this.ctx.createGain();
        osc.type = 'sawtooth'; osc.frequency.setValueAtTime(1480, t); osc.frequency.exponentialRampToValueAtTime(62, t + 0.28);
        filt.type = 'lowpass'; filt.Q.value = 6.0; filt.frequency.setValueAtTime(2200, t); filt.frequency.exponentialRampToValueAtTime(180, t + 0.28);
        g.gain.setValueAtTime(0.20, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.30);
        osc.connect(filt); filt.connect(g); g.connect(this.master); this._trackVoice(osc);
        osc.start(t); osc.stop(t + 0.31);
      }
    }
  }
  playWeakpointBreak() {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    if (this.noiseBuf && this._canAlloc(1)) {
      const src = this.ctx.createBufferSource(); src.buffer = this.noiseBuf;
      const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(920, t); lp.frequency.exponentialRampToValueAtTime(120, t + 0.42);
      const g = this.ctx.createGain(); g.gain.setValueAtTime(0.32, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.44);
      src.connect(lp); lp.connect(g); g.connect(this.master); this._trackVoice(src);
      src.start(t); src.stop(t + 0.45);
    }
    const chime = [880, 587, 440];
    for (let i = 0; i < chime.length; i++) {
      if (!this._canAlloc(1)) break;
      const osc = this.ctx.createOscillator(); const g = this.ctx.createGain();
      osc.type = 'square'; osc.frequency.setValueAtTime(chime[i], t + 0.06 + i * 0.08);
      g.gain.setValueAtTime(0.08, t + 0.06 + i * 0.08); g.gain.exponentialRampToValueAtTime(0.001, t + 0.06 + i * 0.08 + 0.09);
      osc.connect(g); g.connect(this.master); this._trackVoice(osc);
      osc.start(t + 0.06 + i * 0.08); osc.stop(t + 0.06 + i * 0.08 + 0.10);
    }
  }
  playShatter() {
    if (!this.ctx || !this.noiseBuf || !this.master || !this._canAlloc(1)) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter(); filt.type = 'highpass'; filt.frequency.value = 2200;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.24, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    src.connect(filt); filt.connect(g); g.connect(this.master); this._trackVoice(src); src.start(t); src.stop(t + 0.25);
  }
}

export function createMetaCodex(biome) {
  const STORAGE_KEY = 'kimi_fps_meta_codex_v2';
  const buildDefault = () => {
    const bestiary = {};
    for (const e of (biome?.enemies || [])) {
      bestiary[e.id] = {
        id: e.id, name: e.name, role: e.role, isBoss: Boolean(e.is_boss),
        weakpoints: (e.weakpoints || []).map((w) => ({ id: w.id, name: w.name, disables: w.disables_attack })),
        seen: 0, kills: 0, headshots: 0,
      };
    }
    return {
      version: 2,
      totalRuns: 0,
      victories: 0,
      totalKills: 0,
      totalHeadshots: 0,
      bestScore: 0,
      bestWave: 1,
      bestClearTimeSec: null,
      unlockedMods: [],
      discoveredPerks: [],
      discoveredReactions: [],
      reactionCounts: { shatter: 0, chainShock: 0, thermalShock: 0, empStrip: 0 },
      weakpointsBroken: 0,
      bestiary,
      seedHistory: [],
    };
  };

  let data = buildDefault();
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        data = {
          ...data,
          ...parsed,
          reactionCounts: { ...data.reactionCounts, ...(parsed.reactionCounts || {}) },
          bestiary: { ...data.bestiary, ...(parsed.bestiary || {}) },
        };
      }
    }
  } catch {}

  let dirty = false;
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    try {
      window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {}
  };
  const markDirty = () => {
    dirty = true;
  };
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('pagehide', flush, { once: false });
    window.addEventListener('beforeunload', flush, { once: false });
  }

  return {
    flush,
    recordEnemySeen(id) {
      if (!id || !data.bestiary[id]) return;
      data.bestiary[id].seen = (data.bestiary[id].seen || 0) + 1;
      markDirty();
    },
    recordKill(id, isHead = false) {
      data.totalKills++;
      if (isHead) data.totalHeadshots++;
      if (id && data.bestiary[id]) {
        data.bestiary[id].kills = (data.bestiary[id].kills || 0) + 1;
        if (isHead) data.bestiary[id].headshots = (data.bestiary[id].headshots || 0) + 1;
      }
      markDirty();
    },
    recordModAttached(modId) {
      if (!modId) return;
      if (!data.unlockedMods.includes(modId)) {
        data.unlockedMods.push(modId);
        markDirty();
      }
    },
    recordPerkPicked(perkId) {
      if (!perkId) return;
      if (!data.discoveredPerks.includes(perkId)) {
        data.discoveredPerks.push(perkId);
        markDirty();
      }
    },
    recordReaction(kind) {
      if (!kind) return;
      data.reactionCounts[kind] = (data.reactionCounts[kind] || 0) + 1;
      if (!data.discoveredReactions.includes(kind)) data.discoveredReactions.push(kind);
      markDirty();
    },
    recordWeakpointBreak() {
      data.weakpointsBroken = (data.weakpointsBroken || 0) + 1;
      markDirty();
    },
    recordRunEnd({ victory, score, wave, seed, elapsedSec }) {
      data.totalRuns++;
      if (victory) {
        data.victories++;
        if (typeof elapsedSec === 'number' && (data.bestClearTimeSec === null || elapsedSec < data.bestClearTimeSec)) {
          data.bestClearTimeSec = Number(elapsedSec.toFixed(1));
        }
      }
      if (score > data.bestScore) data.bestScore = score;
      if (wave > data.bestWave) data.bestWave = wave;
      if (seed !== undefined && seed !== null) {
        const sNum = Number(seed);
        data.seedHistory = [{ seed: sNum, score, wave, victory: Boolean(victory) }, ...(data.seedHistory || []).filter((x) => x.seed !== sNum)].slice(0, 8);
      }
      dirty = true;
      flush();
    },
    resetCodex() {
      data = buildDefault();
      dirty = true;
      flush();
    },
    getSnapshot() {
      return {
        totalRuns: data.totalRuns,
        victories: data.victories,
        totalKills: data.totalKills,
        totalHeadshots: data.totalHeadshots,
        bestScore: data.bestScore,
        bestWave: data.bestWave,
        bestClearTimeSec: data.bestClearTimeSec,
        unlockedMods: [...data.unlockedMods],
        discoveredPerks: [...data.discoveredPerks],
        discoveredReactions: [...data.discoveredReactions],
        reactionCounts: { ...data.reactionCounts },
        weakpointsBroken: data.weakpointsBroken || 0,
        bestiary: Object.values(data.bestiary),
        seedHistory: [...(data.seedHistory || [])],
      };
    },
  };
}

const RARITY_CN = { common: '普通', rare: '稀有', epic: '史诗', legendary: '传说' };

const PERK_ICONS = {
  chain_lightning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 4 14 11 14 10 22 20 10 13 10 13 2" fill="currentColor" fill-opacity="0.22"/><path d="M18 4l3-1m-1 5h2M3 19l-1 3"/></svg>',
  vampiric_nanites: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-4.4-8.5-9.2C2.3 7.8 5.2 4 8.7 4c1.7 0 2.7.9 3.3 2 .6-1.1 1.6-2 3.3-2 3.5 0 6.4 3.8 5.2 7.8C19 16.6 12 21 12 21z" fill="currentColor" fill-opacity="0.2"/><path d="M12 8.5v6M9 11.5h6"/></svg>',
  double_tap_pellets: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="2.2" fill="currentColor"/><circle cx="6.5" cy="7.5" r="1.7" fill="currentColor"/><circle cx="17.5" cy="7.5" r="1.7" fill="currentColor"/><circle cx="6.5" cy="16.5" r="1.7" fill="currentColor"/><circle cx="17.5" cy="16.5" r="1.7" fill="currentColor"/></svg>',
  explosive_headshots: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="6.5"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/><polygon points="12 7.5 13.4 10.6 16.5 12 13.4 13.4 12 16.5 10.6 13.4 7.5 12 10.6 10.6" fill="currentColor"/></svg>',
  overclocked_mag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4h6l1.5 11.5c.2 1.7 1.1 3.2 2.5 4.2l-5.2 1.3c-1.8-1.3-3-3.4-3.3-5.8L7 4z" fill="currentColor" fill-opacity="0.2"/></svg>',
  jetpack_double_jump: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l4.5 7.5H19l-2 4.5H7L5 10.5h2.5L12 3z" fill="currentColor" fill-opacity="0.2"/><path d="M9 15v4l3 2 3-2v-4"/></svg>',
  adrenaline_rush: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="2 13 6.5 13 9 5.5 12.5 18.5 15.5 10 17.8 13 22 13"/></svg>',
  cryo_rounds: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="2" x2="12" y2="22"/><line x1="3.3" y1="7" x2="20.7" y2="17"/><line x1="20.7" y1="7" x2="3.3" y2="17"/></svg>',
  tungsten_core: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l9-9c2.5-2.5 6.5-3.5 7-3s-.5 4.5-3 7l-9 9H4v-4z" fill="currentColor" fill-opacity="0.24"/></svg>',
  kevlar_plating: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5L4.5 5.8v5.7c0 4.9 3.2 9.1 7.5 10.5 4.3-1.4 7.5-5.6 7.5-10.5V5.8L12 2.5z" fill="currentColor" fill-opacity="0.22"/></svg>',
  hair_trigger: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 7 10.5 12 5 17"/><polyline points="11.5 7 17 12 11.5 17"/></svg>',
  demolition_expert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="14" r="6.5" fill="currentColor" fill-opacity="0.22"/></svg>',
};

function buildPerkApply(pk) {
  switch (pk.id) {
    case 'chain_lightning': return (s) => { s.chainLightning = true; };
    case 'vampiric_nanites': return (s) => { s.healOnKill += 18; };
    case 'double_tap_pellets': return (s) => { s.extraPellets += 4; s.damageMult += 0.18; };
    case 'explosive_headshots': return (s) => { s.explosiveHeadshots = true; };
    case 'overclocked_mag': return (s) => { s.magMult += 0.6; s.reloadMult += 0.4; };
    case 'jetpack_double_jump': return (s) => { s.doubleJump = true; s.speedMult += 0.15; };
    case 'adrenaline_rush': return (s) => { s.adrenalineOnKill = true; };
    case 'cryo_rounds': return (s) => { s.cryoPerkUnlocked = true; s.cryoRounds = true; };
    case 'tungsten_core': return (s) => { s.damageMult += 0.25; };
    case 'kevlar_plating': return (s, p) => { s.bonusMaxHp += 35; p.maxHp += 35; p.hp = Math.min(p.maxHp, p.hp + 45); p.maxShield += 25; p.shield = p.maxShield; };
    case 'hair_trigger': return (s) => { s.fireRateMult += 0.22; s.recoilMult *= 0.7; };
    case 'demolition_expert': return (s) => { s.blastMult += 0.45; };
    default: return (s) => { s[pk.stat_key] = pk.delta_or_flag; };
  }
}

export function createCombatAndHud({
  biome, sfx, renderPipeline, worldArena, dynamicGroup, simPrng, vfxPrng, state, camera,
}) {
  const { pools, poolGeo, wetUniforms, blastBounceLight } = renderPipeline;
  const PERK_POOL = biome.perks.map((pk) => ({
    id: pk.id, name: pk.name, rarity: pk.rarity, deltas: pk.deltas || [], desc: pk.description,
    modUnlock: pk.mod_unlock || null, apply: buildPerkApply(pk),
  }));

  const dmgPops = Array.from({ length: 16 }, () => ({ active: false, wx: 0, wy: 0, wz: 0, text: '', style: '', age: 0, maxAge: 0.65, ang: 0, rad: 32 }));
  let dmgPopIdx = 0;
  let dmgPopSeq = 0;
  const dirIndicators = Array.from({ length: 6 }, () => ({ active: false, worldYaw: 0, life: 0, maxLife: 0.75 }));
  let dirIndIdx = 0;
  let _wuiWasDirty = true;

  const _upVec = new THREE.Vector3(0, 1, 0);
  const _tmpDir = new THREE.Vector3();
  const _tmpMid = new THREE.Vector3();
  const _tmpV1 = new THREE.Vector3();
  const _tmpV2 = new THREE.Vector3();
  const _tmpProj = new THREE.Vector3();
  const _tmpPuddlePos = new THREE.Vector3();
  const _tmpRelayPos = new THREE.Vector3();

  const mmCtx = document.getElementById('minimap').getContext('2d', { willReadFrequently: true });
  const compCanvas = document.getElementById('compass-canvas');
  const compCtx = compCanvas.getContext('2d', { willReadFrequently: true });

  const hudElMap = new Map();
  const getHudEl = (id) => {
    let el = hudElMap.get(id);
    if (el === undefined) {
      el = document.getElementById(id);
      hudElMap.set(id, el);
    }
    return el;
  };
  const elKillFeed = document.getElementById('kill-feed');
  const elHitmarker = document.getElementById('hitmarker');
  const hmEls = ['hm1', 'hm2', 'hm3', 'hm4'].map((id) => document.getElementById(id));
  const elComboBadge = document.getElementById('combo-badge');
  const elShieldFill = document.getElementById('shield-fill');
  const elHpFill = document.getElementById('hp-fill');
  const elHpVal = document.getElementById('hp-val');
  const elReloadBar = document.getElementById('reload-bar');
  const elBossWrap = document.getElementById('boss-bar-wrap');
  const elHud = document.getElementById('hud');
  const elBossFill = document.getElementById('boss-fill');
  const elPerkBadges = document.getElementById('perk-badges');
  const elSectorPills = Array.from(document.querySelectorAll('.sector-pill'));
  const elAmmoNum = document.getElementById('ammo-num');
  let elAmmoText = null;
  let elAmmoSmallText = null;
  if (elAmmoNum) {
    elAmmoText = elAmmoNum.firstChild && elAmmoNum.firstChild.nodeType === 3 ? elAmmoNum.firstChild : document.createTextNode('');
    if (elAmmoText.parentNode !== elAmmoNum) elAmmoNum.prepend(elAmmoText);
    let sm = elAmmoNum.querySelector('small');
    if (!sm) { sm = document.createElement('small'); elAmmoNum.appendChild(sm); }
    elAmmoSmallText = sm.firstChild && sm.firstChild.nodeType === 3 ? sm.firstChild : document.createTextNode('');
    if (elAmmoSmallText.parentNode !== sm) sm.appendChild(elAmmoSmallText);
  }

  function setHudTxt(id, val) {
    if (state.hudCache[id] !== val) {
      state.hudCache[id] = val;
      const el = getHudEl(id);
      if (el) el.textContent = val;
    }
  }

  const _tracerPool = Array.from({ length: 48 }, () => ({
    isInst: true, pos: new THREE.Vector3(), quat: new THREE.Quaternion(),
    radius: 0.018, len: 1, color: 0xffd166, life: 0, maxLife: 0.11,
  }));
  let _tracerRing = 0;

  const _acquireRingSlot = (pool, startIdx) => {
    for (let k = 0; k < pool.length; k++) {
      const idx = (startIdx + k) % pool.length;
      if (pool[idx].life <= 0) return { slot: pool[idx], nextIdx: (idx + 1) % pool.length };
    }
    return null;
  };

  function spawnTracer(start, end, color = 0xffd166, thick = false) {
    if (state.tracers.length >= 48) {
      const evicted = state.tracers.shift();
      if (evicted) evicted.life = 0;
    }
    const got = _acquireRingSlot(_tracerPool, _tracerRing);
    if (!got) return;
    _tracerRing = got.nextIdx;
    const slot = got.slot;
    _tmpDir.subVectors(end, start);
    const len = Math.max(0.2, Math.min(120, _tmpDir.length()));
    _tmpMid.addVectors(start, end).multiplyScalar(0.5);
    const radius = thick ? 0.046 : 0.018;
    const life = thick ? 0.28 : 0.11;
    slot.pos.copy(_tmpMid);
    slot.quat.setFromUnitVectors(_upVec, _tmpDir.normalize());
    slot.radius = radius; slot.len = len; slot.color = Number(color); slot.life = life; slot.maxLife = life;
    state.tracers.push(slot);
  }

  const _sparkPool = Array.from({ length: 72 }, () => ({
    isSparkInst: true, pos: new THREE.Vector3(), quat: new THREE.Quaternion(),
    vx: 0, vy: 0, vz: 0, scale: 1, color: 0xff7b1c, life: 0, maxLife: 0.3,
  }));
  let _sparkRing = 0;
  const _cubePool = Array.from({ length: 72 }, () => ({
    isCubeInst: true, pos: new THREE.Vector3(), rx: 0, rz: 0,
    vx: 0, vy: 0, vz: 0, scale: 1, color: 0xff7b1c, life: 0, maxLife: 0.3,
  }));
  let _cubeRing = 0;

  function spawnParticles(pos, color, count, speed = 8, size = 0.12, elongated = false) {
    let cur = 0;
    for (let k = 0; k < state.particles.length; k++) {
      if (elongated ? state.particles[k].isSparkInst : state.particles[k].isCubeInst) cur++;
    }
    const s = size / 0.12;
    const colHex = Number(color);
    for (let i = 0; i < count; i++) {
      if (cur >= 72) break;
      cur++;
      _tmpV1.set((vfxPrng.next() - 0.5) * 2, vfxPrng.next() * 1.45 + 0.3, (vfxPrng.next() - 0.5) * 2)
        .normalize().multiplyScalar(speed * (0.45 + vfxPrng.next() * 0.9));
      const life = 0.22 + vfxPrng.next() * 0.20;
      if (elongated) {
        const got = _acquireRingSlot(_sparkPool, _sparkRing);
        if (!got) break;
        _sparkRing = got.nextIdx;
        const slot = got.slot;
        _tmpDir.copy(_tmpV1).normalize();
        slot.pos.copy(pos);
        slot.quat.setFromUnitVectors(_upVec, _tmpDir);
        slot.vx = _tmpV1.x; slot.vy = _tmpV1.y; slot.vz = _tmpV1.z;
        slot.scale = s; slot.color = colHex; slot.life = life; slot.maxLife = life;
        state.particles.push(slot);
      } else {
        const got = _acquireRingSlot(_cubePool, _cubeRing);
        if (!got) break;
        _cubeRing = got.nextIdx;
        const slot = got.slot;
        slot.pos.copy(pos);
        slot.rx = 0; slot.rz = 0;
        slot.vx = _tmpV1.x; slot.vy = _tmpV1.y; slot.vz = _tmpV1.z;
        slot.scale = s; slot.color = colHex; slot.life = life; slot.maxLife = life;
        state.particles.push(slot);
      }
    }
  }

  function spawnSmokePuffs(center, count = 8) {
    for (let i = 0; i < count; i++) {
      const slot = pools.acquirePoolSlot(pools.smokePool);
      if (!slot) break;
      const m = slot.mesh;
      slot.mat.opacity = 0.36;
      const ang = (i / Math.max(1, count)) * Math.PI * 2 + vfxPrng.next() * 0.5;
      const rad = 1.4 + vfxPrng.next() * 1.1;
      m.position.set(center.x + Math.cos(ang) * rad, Math.max(center.y + 1.3, 1.5) + vfxPrng.next() * 0.9, center.z + Math.sin(ang) * rad);
      m.scale.setScalar(1.0);
      m.visible = true;
      const life = 0.85 + vfxPrng.next() * 0.45;
      if (!slot.vel) slot.vel = new THREE.Vector3();
      slot.vel.set(Math.cos(ang) * 1.8, 3.4 + vfxPrng.next() * 2.2, Math.sin(ang) * 1.8);
      state.particles.push({ mesh: m, mat: slot.mat, poolSlot: slot, vel: slot.vel, life, maxLife: life, isSmoke: true });
    }
  }

  function spawnDamagePop(worldPos, amount, styleClass = '', opts = {}) {
    const slot = dmgPops[dmgPopIdx % dmgPops.length];
    dmgPopIdx++;
    const idx = dmgPopSeq++;
    slot.active = true;
    slot.wx = worldPos.x; slot.wy = worldPos.y; slot.wz = worldPos.z;
    slot.isBoss = Boolean(opts && opts.isBoss);
    slot.isCallout = typeof amount === 'string';
    slot.text = slot.isCallout ? amount : (styleClass === 'crit' ? `${Math.round(amount)}!` : `${Math.round(amount)}`);
    slot.style = styleClass;
    slot.age = 0; slot.maxAge = slot.isBoss && slot.isCallout ? 0.95 : 0.65;
    if (slot.isBoss) {
      const side = (idx % 2 === 0) ? 1 : -1;
      slot.side = side;
      slot.lane = idx % 3;
      slot.ang = side > 0 ? (-0.32 + (idx % 3) * 0.32) : (Math.PI - 0.32 + (idx % 3) * 0.32);
      slot.rad = 185 + (idx % 3) * 20;
    } else {
      slot.ang = idx * 1.45 - 0.8;
      slot.rad = 32 + (idx % 3) * 16;
    }
  }

  const killFeedTimers = new Set();
  const kfSlots = elKillFeed ? Array.from({ length: 3 }, () => {
    const div = document.createElement('div');
    div.className = 'kf-item';
    div.style.opacity = '0.002';
    div.textContent = '.';
    elKillFeed.appendChild(div);
    return { el: div, text: '', style: '', active: false, tid: null };
  }) : [];

  function pushKillFeed(text, style = '') {
    if (!kfSlots.length) return;
    for (let i = kfSlots.length - 1; i > 0; i--) {
      const dst = kfSlots[i], src = kfSlots[i - 1];
      if (dst.tid) { clearTimeout(dst.tid); killFeedTimers.delete(dst.tid); dst.tid = null; }
      dst.active = src.active; dst.text = src.text; dst.style = src.style;
      dst.el.className = 'kf-item' + (dst.style ? ' ' + dst.style : '');
      dst.el.textContent = dst.active ? dst.text : '.';
      dst.el.style.opacity = dst.active ? '1' : '0.002';
    }
    const top = kfSlots[0];
    if (top.tid) { clearTimeout(top.tid); killFeedTimers.delete(top.tid); }
    top.active = true; top.text = text; top.style = style;
    top.el.className = 'kf-item' + (style ? ' ' + style : '');
    top.el.textContent = text;
    top.el.style.opacity = '1';
    const tid = setTimeout(() => {
      killFeedTimers.delete(tid);
      for (const sl of kfSlots) {
        if (sl.tid === tid) {
          sl.tid = null; sl.active = false; sl.el.style.opacity = '0.002';
        }
      }
    }, 3600);
    top.tid = tid;
    killFeedTimers.add(tid);
  }

  function triggerHitmarker(kind = 'body') {
    if (kind === true) kind = 'crit';
    else if (kind === false) kind = 'body';
    state.hitmarkerTimer = kind === 'kill' ? 0.24 : 0.18;
    if (elHitmarker) {
      elHitmarker.classList.add('show');
      elHitmarker.classList.toggle('kill', kind === 'kill');
    }
    const col = kind === 'kill' ? '#ef4444' : kind === 'crit' ? '#fbbf24' : kind === 'shield' ? '#38bdf8' : '#ffffff';
    if (state.hudCache.hmCol !== col) {
      state.hudCache.hmCol = col;
      for (let i = 0; i < hmEls.length; i++) {
        if (hmEls[i]) hmEls[i].setAttribute('stroke', col);
      }
    }
    sfx.playHit(kind);
  }

  function electrifyPuddle(pd, source, activeSector) {
    if (!pd || !pd.conductive) return;
    const wasElectrified = Boolean(pd.electrified);
    if (!wasElectrified) {
      pd.electrified = true;
      state.puddlesElectrified++;
      pushKillFeed('高压积水通电导电!', 'emp');
    }
    pd.electrifiedTimer = 5.5;
    pd.shockTickTimer = 0.35;
    worldArena.syncPuddleUniforms(activeSector);
    const center = _tmpPuddlePos.set(pd.x, pd.y + 0.25, pd.z);
    renderPipeline.acquireDynamicLight({ pos: center, color: 0x38bdf8, intensity: 88, distance: 22, duration: 0.40, priority: 2, flashBoost: 1.4 });
    spawnParticles(center, 0x38bdf8, 8, 10, 0.10, true);
    sfx.playEmp();

    // Immediate ChainShock arc to up to 3 nearby enemies within 14m (fallback nearest <= 26m on direct trigger)
    const cands = [];
    for (let i = 0; i < state.enemies.length; i++) {
      const en = state.enemies[i];
      if (!en.alive) continue;
      const d = Math.hypot(en.x - pd.x, (en.y + 0.5) - (pd.y + 0.5), en.z - pd.z);
      if (d <= 14.0) cands.push({ en, d });
    }
    if (cands.length === 0 && (source === 'rail_awp' || source === 'emp_pulse')) {
      let best = null, bestD = 28.0;
      for (let i = 0; i < state.enemies.length; i++) {
        const en = state.enemies[i];
        if (!en.alive) continue;
        const d = Math.hypot(en.x - pd.x, en.z - pd.z);
        if (d < bestD) { bestD = d; best = en; }
      }
      if (best) cands.push({ en: best, d: bestD });
    }
    cands.sort((a, b) => a.d - b.d);
    const maxTargets = Math.min(3, cands.length);
    for (let i = 0; i < maxTargets; i++) {
      const en = cands[i].en;
      const shockDmg = 28;
      en.staggerTimer = Math.max(en.staggerTimer, 0.65);
      en.shockTimer = Math.max(en.shockTimer || 0, 2.0);
      state.elementalReactions.chainShock++;
      state.shockDamageDealt += shockDmg;
      state.codex?.recordReaction('chainShock');
      state.pushTrajEvent?.('elemental_reaction', { reaction: 'chainShock', target: en.type });
      const ePt = _tmpV2.set(en.x, en.y + en.height * 0.5, en.z);
      spawnTracer(center, ePt, 0x38bdf8, true);
      spawnDamagePop(ePt, `感电 ${shockDmg}`, 'emp');
      damageEnemy(en, shockDmg, false, ePt, activeSector, { element: 'arc', noChain: true });
    }
    if (maxTargets > 0) sfx.playReaction?.('chainShock');
  }

  function updateHud(activeSector, enemies) {
    const p = state.player;
    const w = state.weapons.find((x) => x.slot === p.activeSlot) || state.weapons[0];
    let aliveEnemiesCount = 0, boss = null;
    for (let i = 0; i < enemies.length; i++) {
      if (enemies[i].alive) { aliveEnemiesCount++; if (enemies[i].isBoss) boss = enemies[i]; }
    }
    let aliveRelaysCount = 0;
    for (let i = 0; i < activeSector.relays.length; i++) {
      if (!activeSector.relays[i].destroyed) aliveRelaysCount++;
    }

    setHudTxt('hud-wave', String(state.wave));
    setHudTxt('hud-enemies', String(aliveEnemiesCount));
    setHudTxt('hud-relays', String(aliveRelaysCount));
    setHudTxt('hud-score', String(state.score));
    setHudTxt('wanted-stars', '★'.repeat(state.wantedStars) + '☆'.repeat(5 - state.wantedStars));
    setHudTxt('minimap-tag', `S${activeSector.sectorNum} · Y:${p.pos.y.toFixed(1)}m`);

    if (state.hudCache.sectorNum !== activeSector.sectorNum) {
      state.hudCache.sectorNum = activeSector.sectorNum;
      for (let i = 0; i < elSectorPills.length; i++) {
        elSectorPills[i].classList.toggle('active', Number(elSectorPills[i].dataset.sector) === activeSector.sectorNum);
      }
    }

    const comboStr = state.combo >= 2 ? `连杀 x${state.combo}` : '';
    if (elComboBadge && state.hudCache.comboStr !== comboStr) {
      state.hudCache.comboStr = comboStr;
      if (comboStr) { elComboBadge.classList.add('on'); elComboBadge.textContent = comboStr; }
      else elComboBadge.classList.remove('on');
    }

    const shRound = String(Math.round(p.shield));
    const shFrac = Math.max(0, Math.min(1, p.shield / p.maxShield)).toFixed(3);
    setHudTxt('shield-val', shRound);
    if (state.hudCache.shPct !== shFrac) { state.hudCache.shPct = shFrac; if (elShieldFill) elShieldFill.style.transform = `scaleX(${shFrac})`; }

    const hpFracNum = Math.max(0, Math.min(1, p.hp / p.maxHp));
    const hpPctNum = hpFracNum * 100;
    const hpRound = String(Math.max(0, Math.round(p.hp)));
    const hpFrac = hpFracNum.toFixed(3);
    const hpCol = hpPctNum > 45 ? '#4ade80' : hpPctNum > 22 ? '#fbbf24' : '#ef4444';
    setHudTxt('hp-val', hpRound);
    if (state.hudCache.hpPct !== hpFrac) { state.hudCache.hpPct = hpFrac; if (elHpFill) elHpFill.style.transform = `scaleX(${hpFrac})`; }
    if (state.hudCache.hpCol !== hpCol) { state.hudCache.hpCol = hpCol; if (elHpVal) elHpVal.style.color = hpCol; }

    if (w) {
      setHudTxt('wep-name', w.name);
      const ammoVal = `${w.ammo} `;
      const resVal = `/ ${w.reserve}`;
      if (state.hudCache.ammoVal !== ammoVal) { state.hudCache.ammoVal = ammoVal; if (elAmmoText) elAmmoText.textContent = ammoVal; }
      if (state.hudCache.resVal !== resVal) { state.hudCache.resVal = resVal; if (elAmmoSmallText) elAmmoSmallText.textContent = resVal; }
      if (state.hudCache.reloading !== w.reloading) { state.hudCache.reloading = w.reloading; if (elReloadBar) elReloadBar.classList.toggle('active', w.reloading); }
    }

    const mobTxt = `Q冲刺 ${p.dashCooldown > 0 ? p.dashCooldown.toFixed(1) + 's' : '就绪'} · E钩爪 ${p.grappleCooldown > 0 ? p.grappleCooldown.toFixed(1) + 's' : '就绪'} · F脉冲 ${p.tacticalCooldown > 0 ? p.tacticalCooldown.toFixed(1) + 's' : '就绪'} · V格挡`;
    setHudTxt('mobility-bar', mobTxt);

    if (boss) {
      if (!state.hudCache.bossOn) { state.hudCache.bossOn = true; elBossWrap?.classList.add('active'); elHud?.classList.add('boss-active'); }
      const bHpStr = `${Math.max(0, Math.round(boss.hp))} / ${boss.maxHp}`;
      const bFrac = Math.max(0, Math.min(1, boss.hp / boss.maxHp)).toFixed(3);
      setHudTxt('boss-hp-text', bHpStr);
      if (state.hudCache.bPct !== bFrac) { state.hudCache.bPct = bFrac; if (elBossFill) elBossFill.style.transform = `scaleX(${bFrac})`; }
    } else if (state.hudCache.bossOn !== false) {
      state.hudCache.bossOn = false; elBossWrap?.classList.remove('active'); elHud?.classList.remove('boss-active');
    }

    const perkKey = p.activePerks.map((pk) => pk.id).join(',');
    if (state.hudCache.perkKey !== perkKey) {
      state.hudCache.perkKey = perkKey;
      if (elPerkBadges) {
        elPerkBadges.innerHTML =
          p.activePerks.map((pk) => `<span class="perk-chip ${pk.rarity}">${pk.name}</span>`).join('');
      }
    }
  }

  function triggerEmpPulse(center, radius, dmg, activeSector) {
    sfx.playEmp();
    state.shake = Math.min(0.4, state.shake + 0.18);
    state.chromaSpike = Math.min(1.0, state.chromaSpike + 0.55);

    const esSlot = pools.acquirePoolSlot(pools.empSpherePool);
    if (esSlot) {
      esSlot.mat.uniforms.uAge.value = 0;
      esSlot.mesh.position.set(center.x, activeSector.bounds.floor_y + 0.26, center.z);
      esSlot.mesh.scale.set(1.0, 1.0, 1.0);
      esSlot.mesh.visible = true;
      state.particles.push({ mesh: esSlot.mesh, mat: esSlot.mat, poolSlot: esSlot, vel: new THREE.Vector3(), life: 0.52, maxLife: 0.52, isEmpSphere: true, maxScale: radius });
    }
    const swSlot = pools.acquirePoolSlot(pools.shockPool);
    if (swSlot) {
      swSlot.mat.uniforms.uColA.value.setHex(0x0284c7);
      swSlot.mat.uniforms.uColB.value.setHex(0x7dd3fc);
      swSlot.mat.uniforms.uAlpha.value = 0.38;
      swSlot.mat.uniforms.uAge.value = 0;
      swSlot.mesh.position.set(center.x, activeSector.bounds.floor_y + 0.18, center.z);
      swSlot.mesh.scale.setScalar(radius);
      swSlot.mesh.visible = true;
      state.particles.push({ mesh: swSlot.mesh, mat: swSlot.mat, poolSlot: swSlot, vel: new THREE.Vector3(), life: 0.48, maxLife: 0.48, isShockShader: true });
    }

    // Clear nearby enemy bolts
    for (let i = state.projectiles.length - 1; i >= 0; i--) {
      const pr = state.projectiles[i];
      const pPos = pr.isBoltInst ? pr.pos : pr.mesh.position;
      if (!pr.fromPlayer && pPos.distanceTo(center) <= 5.5) {
        pr.life = 0;
        if (!pr.isBoltInst) {
          if (pr.poolSlot) { pr.poolSlot.inUse = false; pr.mesh.visible = false; }
          else dynamicGroup.remove(pr.mesh);
        }
        state.projectiles.splice(i, 1);
      }
    }

    // Electrify conductive puddles within radius
    for (const pd of activeSector.puddles) {
      if (Math.hypot(pd.x - center.x, pd.z - center.z) <= radius + pd.radius) {
        electrifyPuddle(pd, 'emp_pulse', activeSector);
      }
    }

    // Strip enemy shields & stagger
    for (const en of state.enemies) {
      if (!en.alive) continue;
      const d = Math.hypot(en.x - center.x, en.z - center.z);
      if (d <= radius) {
        if (en.shield > 0) {
          en.shield = 0;
          if (en.mesh?.userData?.shieldMesh) en.mesh.userData.shieldMesh.visible = false;
          state.elementalReactions.empStrip++;
          state.codex?.recordReaction('empStrip');
          state.pushTrajEvent?.('elemental_reaction', { reaction: 'empStrip', target: en.type });
          spawnDamagePop(new THREE.Vector3(en.x, en.y + en.height, en.z), 'EMP破盾!', 'emp', { isBoss: en.isBoss });
        }
        if (en.type === 'juggernaut' && !en.riotShieldBroken) {
          damageEnemyRiotShield(en, 65, new THREE.Vector3(en.x, en.y + 1.2, en.z), activeSector, { element: 'emp' });
        }
        en.staggerTimer = Math.max(en.staggerTimer, 1.8);
        en.shockTimer = Math.max(en.shockTimer || 0, 2.0);
        if (dmg > 0) damageEnemy(en, dmg, false, new THREE.Vector3(en.x, en.y + en.height * 0.5, en.z), activeSector, { element: 'emp' });
      }
    }
  }

  function damageDestructible(d, dmg, hitPoint, activeSector) {
    if (!d || d.broken) return;
    d.hp -= dmg;
    triggerHitmarker('body');
    if (d.kind === 'concrete_barrier') {
      if (d.hp > 0 && d.hp < d.maxHp * 0.5) {
        if (d.blockMesh && worldArena.concreteDamagedMat) d.blockMesh.material = worldArena.concreteDamagedMat;
        if (d.crackMesh) d.crackMesh.visible = true;
      }
      if (d.hp <= 0) {
        d.broken = true; d.hp = 0;
        d.aabb.active = false;
        d.colMesh.userData.disabled = true;
        activeSector.navGridDirty = true;
        if (d.blockMesh) d.blockMesh.visible = false;
        if (d.crackMesh) d.crackMesh.visible = false;
        if (d.rubbleMesh) d.rubbleMesh.visible = true;
        state.hitablesDirty = true;
        state.destructiblesBroken++;
        const pt = hitPoint || new THREE.Vector3(d.x, d.y, d.z);
        spawnParticles(pt, 0x64748b, 14, 10, 0.16, false);
        spawnSmokePuffs(pt, 3);
        sfx.playExplosion();
        renderPipeline.scheduleShadowUpdate(true);
        pushKillFeed('混凝土掩体击碎!', 'crit');
      }
    } else if (d.kind === 'hangar_glass') {
      if (d.hp <= 0) {
        d.broken = true; d.hp = 0;
        d.aabb.active = false;
        d.colMesh.userData.disabled = true;
        activeSector.navGridDirty = true;
        if (d.blockMesh) d.blockMesh.visible = false;
        state.hitablesDirty = true;
        state.destructiblesBroken++;
        const pt = hitPoint || new THREE.Vector3(d.x, d.y, d.z);
        spawnParticles(pt, 0x7dd3fc, 16, 12, 0.10, true);
        sfx.playShatter();
        pushKillFeed('强化玻璃粉碎!', 'emp');
      }
    }
  }

  function destroyRelay(r, activeSector) {
    if (r.destroyed) return;
    r.destroyed = true; r.hp = 0;
    state.hitablesDirty = true;
    state.relaysDestroyed++;
    state.score += 500;
    state.pushTrajEvent?.('relay_destroyed', { relayId: r.id, scoreDelta: 500 });
    state.player.shield = Math.min(state.player.maxShield, state.player.shield + 30);
    activeSector.entityGroup.remove(r.mesh);
    renderPipeline.scheduleShadowUpdate(true);
    sfx.playEmp();
    state.shake = Math.min(0.4, state.shake + 0.24);
    state.chromaSpike = Math.min(1.0, state.chromaSpike + 0.65);

    const center = _tmpV2.set(r.x, r.y + 1.4, r.z);
    _tmpRelayPos.set(r.x, r.y + 2.8, r.z);
    renderPipeline.acquireDynamicLight({ pos: _tmpRelayPos, color: 0x38bdf8, intensity: 125, distance: 34, duration: 0.55, priority: 3, flashBoost: 1.7 });

    const swSlot = pools.acquirePoolSlot(pools.shockPool);
    if (swSlot) {
      swSlot.mat.uniforms.uColA.value.setHex(0x0284c7);
      swSlot.mat.uniforms.uColB.value.setHex(0x7dd3fc);
      swSlot.mat.uniforms.uAlpha.value = 0.38;
      swSlot.mat.uniforms.uAge.value = 0;
      swSlot.mesh.position.set(r.x, r.y + 0.18, r.z);
      swSlot.mesh.scale.setScalar(14.0);
      swSlot.mesh.visible = true;
      state.particles.push({ mesh: swSlot.mesh, mat: swSlot.mat, poolSlot: swSlot, vel: new THREE.Vector3(), life: 0.56, maxLife: 0.56, isShockShader: true });
    }
    const esSlot = pools.acquirePoolSlot(pools.empSpherePool);
    if (esSlot) {
      esSlot.mat.uniforms.uAge.value = 0;
      esSlot.mesh.position.set(r.x, r.y + 0.26, r.z);
      esSlot.mesh.scale.set(1.0, 1.0, 1.0);
      esSlot.mesh.visible = true;
      state.particles.push({ mesh: esSlot.mesh, mat: esSlot.mat, poolSlot: esSlot, vel: new THREE.Vector3(), life: 0.60, maxLife: 0.60, isEmpSphere: true, maxScale: 32.0 });
    }

    for (const pd of activeSector.puddles) {
      if (Math.hypot(pd.x - r.x, pd.z - r.z) <= 18.0) electrifyPuddle(pd, 'relay', activeSector);
    }

    let strippedCount = 0;
    for (const en of state.enemies) {
      if (!en.alive) continue;
      const hadShield = en.shield > 0;
      if (hadShield) {
        en.shield = 0;
        if (en.mesh?.userData?.shieldMesh) en.mesh.userData.shieldMesh.visible = false;
        strippedCount++;
        state.elementalReactions.empStrip++;
        state.codex?.recordReaction('empStrip');
      }
      en.staggerTimer = 1.4;
      en.telegraphTimer = 0;
      if (hadShield || Math.hypot(en.x - r.x, en.z - r.z) < 38) {
        _tmpV1.set(en.x, en.y + en.height * 0.55, en.z);
        spawnTracer(center, _tmpV1, 0x38bdf8, true);
        spawnParticles(_tmpV1, 0x38bdf8, 8, 9, 0.10, true);
      }
    }
    if (strippedCount > 0) spawnDamagePop(center, 'EMP 破盾!', 'emp');
    spawnParticles(center, 0x38bdf8, 10, 15, 0.12, true);
    spawnParticles(center, 0x334155, 5, 9, 0.20, false);
    pushKillFeed(`安全中继塔摧毁 · EMP ${strippedCount > 0 ? '破盾' : ''}干扰 +500`, 'emp');
    updateHud(activeSector, state.enemies);
  }

  function triggerExplosion(center, baseRadius, baseDamage, element = 'fire', activeSector) {
    const mult = state.player.stats.blastMult;
    const radius = baseRadius * mult, damage = baseDamage * mult;
    sfx.playExplosion();
    state.shake = Math.min(0.45, state.shake + 0.32);
    state.chromaSpike = Math.min(1.0, state.chromaSpike + 0.85);

    if (element === 'cryo') {
      renderPipeline.acquireDynamicLight({ pos: new THREE.Vector3(center.x, center.y + 1.4, center.z), color: 0x38bdf8, intensity: 125, distance: 32, duration: 0.55, priority: 3, flashBoost: 1.7 });
      const swSlot = pools.acquirePoolSlot(pools.shockPool);
      if (swSlot) {
        swSlot.mat.uniforms.uColA.value.setHex(0x0284c7); swSlot.mat.uniforms.uColB.value.setHex(0xe0f2fe); swSlot.mat.uniforms.uAlpha.value = 1.0; swSlot.mat.uniforms.uAge.value = 0;
        swSlot.mesh.position.set(center.x, activeSector.bounds.floor_y + 0.14, center.z);
        swSlot.mesh.scale.setScalar(radius * 1.15); swSlot.mesh.visible = true;
        state.particles.push({ mesh: swSlot.mesh, mat: swSlot.mat, poolSlot: swSlot, vel: new THREE.Vector3(), life: 0.52, maxLife: 0.52, isShockShader: true });
      }
      spawnParticles(center, 0x7dd3fc, 22, 14, 0.14, true);
    } else if (element === 'plasma') {
      triggerEmpPulse(center, radius, damage * 0.5, activeSector);
      const dcSlot = pools.acquirePoolSlot(pools.decalPool);
      if (dcSlot) {
        dcSlot.mat.opacity = 0.78;
        dcSlot.mesh.rotation.z = vfxPrng.next() * Math.PI * 2;
        dcSlot.mesh.position.set(center.x, activeSector.bounds.floor_y + 0.03, center.z);
        dcSlot.mesh.scale.set(radius * 0.75, radius * 0.75, 1); dcSlot.mesh.visible = true;
        state.particles.push({ mesh: dcSlot.mesh, mat: dcSlot.mat, poolSlot: dcSlot, vel: new THREE.Vector3(), life: 16.0, maxLife: 16.0, isDecal: true });
      }
      spawnParticles(center, 0xc084fc, 16, 15, 0.13, true);
      spawnParticles(center, 0x38bdf8, 12, 13, 0.13, true);
      spawnParticles(center, 0x334155, 6, 10, 0.15, false);
    } else {
      renderPipeline.acquireDynamicLight({ pos: new THREE.Vector3(center.x, Math.max(2.2, center.y + 1.4), center.z), color: 0xff7b20, intensity: 165, distance: 38, duration: 0.68, priority: 3, flashBoost: 2.1 });

      const fbSlot1 = pools.acquirePoolSlot(pools.fireballPool);
      if (fbSlot1) {
        fbSlot1.mat.uniforms.uAge.value = 0;
        fbSlot1.mesh.position.set(center.x, Math.max(0.95, center.y + 0.45), center.z);
        fbSlot1.mesh.scale.setScalar(0.95); fbSlot1.mesh.visible = true;
        state.particles.push({ mesh: fbSlot1.mesh, mat: fbSlot1.mat, poolSlot: fbSlot1, vel: new THREE.Vector3(0, 2.6, 0), life: 0.70, maxLife: 0.70, isFireball: true, initScale: 0.95, maxScale: radius * 0.64 });
      }
      const fbSlot2 = pools.acquirePoolSlot(pools.fireballPool);
      if (fbSlot2) {
        fbSlot2.mat.uniforms.uAge.value = 0;
        fbSlot2.mesh.position.set(center.x + (vfxPrng.next() - 0.5) * 1.1, Math.max(1.4, center.y + 1.0), center.z + (vfxPrng.next() - 0.5) * 1.1);
        fbSlot2.mesh.scale.setScalar(0.95); fbSlot2.mesh.visible = true;
        state.particles.push({ mesh: fbSlot2.mesh, mat: fbSlot2.mat, poolSlot: fbSlot2, vel: new THREE.Vector3(0, 4.0, 0), life: 0.80, maxLife: 0.80, isFireball: true, initScale: 0.95, maxScale: radius * 0.52 });
      }
      const swSlot = pools.acquirePoolSlot(pools.shockPool);
      if (swSlot) {
        swSlot.mat.uniforms.uColA.value.setHex(0xc23208); swSlot.mat.uniforms.uColB.value.setHex(0xffaa2b); swSlot.mat.uniforms.uAlpha.value = 1.0; swSlot.mat.uniforms.uAge.value = 0;
        swSlot.mesh.position.set(center.x, activeSector.bounds.floor_y + 0.14, center.z);
        swSlot.mesh.scale.setScalar(radius * 1.12); swSlot.mesh.visible = true;
        state.particles.push({ mesh: swSlot.mesh, mat: swSlot.mat, poolSlot: swSlot, vel: new THREE.Vector3(), life: 0.44, maxLife: 0.44, isShockShader: true });
      }
      const dcSlot = pools.acquirePoolSlot(pools.decalPool);
      if (dcSlot) {
        dcSlot.mat.opacity = 0.88;
        dcSlot.mesh.rotation.z = vfxPrng.next() * Math.PI * 2;
        dcSlot.mesh.position.set(center.x, activeSector.bounds.floor_y + 0.03, center.z);
        dcSlot.mesh.scale.set(radius * 0.85, radius * 0.85, 1); dcSlot.mesh.visible = true;
        state.particles.push({ mesh: dcSlot.mesh, mat: dcSlot.mat, poolSlot: dcSlot, vel: new THREE.Vector3(), life: 18.0, maxLife: 18.0, isDecal: true });
      }
      spawnParticles(center, 0xffd166, 16, 16, 0.13, true);
      spawnParticles(center, 0xff6b1a, 12, 13, 0.14, true);
      spawnParticles(center, 0x334155, 8, 11, 0.16, false);
      spawnSmokePuffs(center, 5);
    }

    for (const en of state.enemies) {
      if (!en.alive) continue;
      const d = Math.hypot(en.x - center.x, (en.y + en.height * 0.5) - center.y, en.z - center.z);
      if (d <= radius) {
        if (element === 'cryo') {
          en.slowTimer = Math.max(en.slowTimer, 5.0);
          en.cryoTimer = Math.max(en.cryoTimer || 0, 5.0);
        }
        damageEnemy(en, damage * (1 - (d / radius) * 0.55), false, center, activeSector, { element });
      }
    }
    for (const b of activeSector.barrels) {
      if (!b.exploded && Math.hypot(b.x - center.x, b.z - center.z) <= radius * 0.95) detonateBarrel(b, activeSector);
    }
    for (const d of activeSector.destructibles) {
      if (!d.broken && (d.kind === 'concrete_barrier' || d.kind === 'hangar_glass') && Math.hypot(d.x - center.x, d.z - center.z) <= radius) {
        damageDestructible(d, damage * 0.9, center, activeSector);
      }
    }
    for (const r of activeSector.relays) {
      if (!r.destroyed && Math.hypot(r.x - center.x, r.z - center.z) <= radius) {
        r.hp -= damage * 0.8; if (r.hp <= 0) destroyRelay(r, activeSector);
      }
    }
  }

  function detonateBarrel(b, activeSector) {
    if (b.exploded) return;
    b.exploded = true; b.broken = true; b.hp = 0;
    state.hitablesDirty = true;
    state.destructiblesBroken++;
    state.pushTrajEvent?.('barrel_detonate', { barrelId: b.id, element: b.element || 'fire' });
    activeSector.entityGroup.remove(b.mesh);
    renderPipeline.scheduleShadowUpdate(true);
    const label = b.element === 'cryo' ? '液氮罐冷冻爆裂!' : b.element === 'plasma' ? '等离子罐电磁引爆!' : '红油桶链式引爆!';
    pushKillFeed(label, b.element === 'fire' ? 'crit' : 'emp');
    triggerHitmarker('kill');
    const popTxt = b.element === 'cryo' ? '冷冻爆裂!' : b.element === 'plasma' ? '电浆引爆!' : '爆裂!';
    spawnDamagePop(new THREE.Vector3(b.x, b.y + 1.4, b.z), popTxt, 'crit');
    triggerExplosion(new THREE.Vector3(b.x, b.y + 0.85, b.z), b.blastRadius || 7.5, b.blastDamage || 145, b.element || 'fire', activeSector);
  }

  function updateBossPhaseState(boss) {
    if (!boss || !boss.isBoss || boss.hp <= 0) return;
    const ratio = boss.maxHp > 0 ? boss.hp / boss.maxHp : 1;
    const nextPhase = ratio <= 0.30 ? 3 : (ratio <= 0.65 ? 2 : 1);
    if (nextPhase > (boss.bossPhase || 1)) {
      const prevPhase = boss.bossPhase || 1;
      boss.bossPhase = nextPhase;
      boss.phase2 = nextPhase >= 2;
      boss.speed = (prevPhase === 1 && nextPhase === 2) ? boss.speed * 1.28 : (nextPhase === 3 ? boss.speed * 1.14 : boss.speed);
      const ud = boss.mesh?.userData;
      if (ud) {
        if (ud.canopyGoldMat) {
          ud.canopyGoldMat.color.setHex(nextPhase >= 3 ? 0xdc2626 : 0xff3b30);
          ud.canopyGoldMat.emissive.setHex(nextPhase >= 3 ? 0xef4444 : 0xdc2626);
          ud.canopyGoldMat.emissiveIntensity = nextPhase >= 3 ? 1.75 : 1.35;
        }
        if (ud.exhaustGlow) ud.exhaustGlow.color.setHex(nextPhase >= 3 ? 0xff2a20 : 0xff3b30);
        if (ud.turbineCyan) ud.turbineCyan.color.setHex(nextPhase >= 3 ? 0xff3b30 : 0xff6b1a);
      }
      const bt = document.getElementById('boss-title');
      if (bt) bt.textContent = nextPhase >= 3 ? '女武神武装直升机 · 三阶段极限过载' : '女武神武装直升机 · 二阶段过载';
      document.getElementById('boss-bar-wrap')?.classList.add('phase2');
      pushKillFeed(nextPhase >= 3 ? '女武神进入三阶段极限过载!' : '女武神进入二阶段过载!', 'crit');
      state.onSyncBossWeakpoints?.(boss);
    }
  }

  function killEnemy(en, isHead, activeSector) {
    if (!en.alive) return;
    en.alive = false;
    state.hitablesDirty = true;
    dynamicGroup.remove(en.mesh);
    state.kills++; if (isHead) state.headshots++;
    state.codex?.recordKill(en.type, isHead);
    state.combo = Math.min(8, state.combo + 1); state.comboTimer = 4.5;
    const bonus = Math.round((en.score + (isHead ? 75 : 0)) * (1 + (state.combo - 1) * 0.15));
    state.score += bonus;
    state.pushTrajEvent?.('kill', { enemy: en.type, headshot: Boolean(isHead), scoreDelta: bonus });
    if (isHead) state.pushTrajEvent?.('headshot', { enemy: en.type });

    const deathCenter = new THREE.Vector3(en.x, en.y + 1.0, en.z);
    spawnParticles(deathCenter, 0x2d3748, en.isBoss ? 10 : 4, 10, 0.18, false);
    spawnParticles(deathCenter, en.isBoss ? 0xfbbf24 : 0xff9f1c, en.isBoss ? 12 : 6, 13, 0.10, true);
    if (en.isBoss) triggerExplosion(deathCenter, 8.5, 0, 'fire', activeSector);

    pushKillFeed(`${isHead ? '爆头 · ' : ''}${en.name} +${bonus}`, (isHead || en.isBoss) ? 'crit' : '');

    if (state.player.stats.healOnKill > 0) {
      state.player.hp = Math.min(state.player.maxHp, state.player.hp + state.player.stats.healOnKill);
      state.player.shield = Math.min(state.player.maxShield, state.player.shield + 15);
    }
    if (state.player.stats.adrenalineOnKill) state.player.adrenalineTimer = 4.5;

    let aliveCount = 0;
    for (let i = 0; i < state.enemies.length; i++) { if (state.enemies[i].alive) aliveCount++; }
    if (aliveCount === 0 && state.phase === 'playing') {
      if (state.wave >= biome.waves.length) state.onOpenSummary(true);
      else openPerkDraft();
    }
  }

  function damageEnemyRiotShield(en, dmg, hitPoint, activeSector, opts = {}) {
    if (!en || !en.alive || en.riotShieldBroken) return;
    const elem = opts.element || 'kinetic';
    const isEmp = elem === 'emp' || elem === 'arc' || elem === 'plasma';
    const mult = isEmp ? 1.8 : 1.0;
    const dealt = dmg * mult;
    en.riotShieldHp = Math.max(0, (en.riotShieldHp || 0) - dealt);
    const pt = hitPoint || _tmpV1.set(en.x, en.y + 1.2, en.z);
    triggerHitmarker('shield');
    spawnParticles(pt, 0x38bdf8, 5, 8, 0.08, true);
    spawnDamagePop(pt, isEmp ? `盾-${Math.round(dealt)}` : `${Math.round(dealt)}`, 'emp');

    if (en.riotShieldHp <= 0) {
      en.riotShieldBroken = true;
      state.hitablesDirty = true;
      en.staggerTimer = Math.max(en.staggerTimer, 1.6);
      en.aiState = 'shield_broken';
      if (en.mesh?.userData?.riotShieldGroup) en.mesh.userData.riotShieldGroup.visible = false;
      if (isEmp) {
        state.elementalReactions.empStrip++;
        state.codex?.recordReaction('empStrip');
        state.pushTrajEvent?.('elemental_reaction', { reaction: 'empStrip', target: 'riot_shield' });
        sfx.playReaction?.('empStrip');
      }
      spawnParticles(pt, 0xff9f1c, 12, 11, 0.12, true);
      spawnDamagePop(pt, '盾牌碎裂!', 'crit');
      pushKillFeed('重装破坏者 · 防爆盾击碎!', 'emp');
    }
    updateHud(activeSector, state.enemies);
  }

  function damageEnemy(en, dmg, isHead, hitPoint, activeSector, opts = {}) {
    if (!en.alive) return;
    const elem = opts.element || 'kinetic';
    const isCrit = Boolean(isHead || opts.isCrit);
    const weakpointId = opts.weakpointId || null;
    const noChain = Boolean(opts.noChain);
    const pt = hitPoint || _tmpV1.set(en.x, en.y + en.height * 0.5, en.z);

    let effectiveDmg = dmg;
    if (en.isBoss && Array.isArray(en.weakpoints) && en.weakpoints.length > 0) {
      let targetWp = null;
      if (weakpointId) {
        targetWp = en.weakpoints.find((w) => !w.destroyed && w.id === weakpointId) || null;
      } else if (hitPoint && !noChain) {
        let bestD = 1e9;
        for (let wi = 0; wi < en.weakpoints.length; wi++) {
          const w = en.weakpoints[wi];
          if (w.destroyed || !Number.isFinite(w.x)) continue;
          const d = Math.hypot(hitPoint.x - w.x, hitPoint.y - w.y, hitPoint.z - w.z);
          const maxR = (w.radius || 0.85) * 1.56 * 1.75;
          if (d <= maxR && d < bestD) { bestD = d; targetWp = w; }
        }
      }
      if (targetWp) {
        targetWp.hp = Math.max(0, targetWp.hp - dmg);
        effectiveDmg = dmg * 1.22;
        if (targetWp.hp <= 0 && !targetWp.destroyed) {
          targetWp.destroyed = true;
          state.hitablesDirty = true;
          const ud = en.mesh?.userData;
          if (targetWp.id === 'rotor_core') {
            if (ud?.rotorFragile) {
              for (let fi = 0; fi < ud.rotorFragile.length; fi++) ud.rotorFragile[fi].visible = false;
            }
          } else if (ud?.wpGroups?.[targetWp.id]) {
            ud.wpGroups[targetWp.id].visible = false;
          }
          en.staggerTimer = Math.max(en.staggerTimer, targetWp.id === 'rotor_core' ? 2.2 : 1.0);
          state.onSyncBossWeakpoints?.(en);
          state.codex?.recordWeakpointBreak();
          state.pushTrajEvent?.('weakpoint_break', { weakpointId: targetWp.id, name: targetWp.name });
          sfx.playWeakpointBreak?.();
          const wpPos = new THREE.Vector3(targetWp.x, targetWp.y, targetWp.z);
          spawnParticles(wpPos, 0xff9f1c, 16, 14, 0.14, true);
          spawnSmokePuffs(wpPos, 4);
          spawnDamagePop(wpPos, `${targetWp.name} 破坏!`, 'crit', { isBoss: en.isBoss });
          pushKillFeed(`女武神弱点破坏 · ${targetWp.name}!`, 'crit');
        }
      }
    }

    let remDmg = effectiveDmg;
    let hitShield = false;
    const isEmpLike = elem === 'emp' || elem === 'arc' || elem === 'plasma';
    if (en.shield > 0) {
      hitShield = true;
      const shMult = isEmpLike ? 2.4 : 1.0;
      const absorbed = Math.min(en.shield, remDmg * shMult);
      en.shield -= absorbed;
      remDmg -= absorbed / shMult;
      if (en.shield <= 0) {
        en.shield = 0;
        if (en.mesh?.userData?.shieldMesh) en.mesh.userData.shieldMesh.visible = false;
        if (isEmpLike) {
          state.elementalReactions.empStrip++;
          state.codex?.recordReaction('empStrip');
          state.pushTrajEvent?.('elemental_reaction', { reaction: 'empStrip', target: en.type });
          sfx.playReaction?.('empStrip');
          spawnDamagePop(pt, 'EMP破盾!', 'emp', { isBoss: en.isBoss });
        } else {
          spawnDamagePop(pt, '破盾!', 'emp', { isBoss: en.isBoss });
        }
        spawnParticles(pt, 0x38bdf8, 10, 10, 0.12, true);
      }
    }
    if (remDmg > 0) en.hp -= remDmg;

    let consumedCryo = false;
    let consumedThermal = false;
    if (!noChain && (en.reactionLockTimer || 0) <= 0) {
      if ((en.cryoTimer || 0) > 0 && (elem === 'fire' || elem === 'plasma')) {
        consumedCryo = true;
        en.cryoTimer = 0; en.thermalTimer = 0; en.reactionLockTimer = 0.45;
        state.elementalReactions.thermalShock++;
        state.codex?.recordReaction('thermalShock');
        state.pushTrajEvent?.('elemental_reaction', { reaction: 'thermalShock', target: en.type });
        sfx.playReaction?.('thermalShock');
        const tRad = 5.6 * state.player.stats.blastMult;
        const tDmg = 68 * state.player.stats.blastMult;
        for (const other of state.enemies) {
          if (!other.alive) continue;
          const od = Math.hypot(other.x - en.x, (other.y + other.height * 0.5) - pt.y, other.z - en.z);
          if (od <= tRad) {
            other.staggerTimer = Math.max(other.staggerTimer, 0.9);
            damageEnemy(other, tDmg * (1 - (od / tRad) * 0.45), false, pt, activeSector, { element: 'kinetic', noChain: true });
          }
        }
        const swSlot = pools.acquirePoolSlot(pools.shockPool);
        if (swSlot) {
          swSlot.mat.uniforms.uColA.value.setHex(0xf97316); swSlot.mat.uniforms.uColB.value.setHex(0xe0f2fe); swSlot.mat.uniforms.uAlpha.value = 1.0; swSlot.mat.uniforms.uAge.value = 0;
          swSlot.mesh.position.set(en.x, activeSector.bounds.floor_y + 0.16, en.z);
          swSlot.mesh.scale.setScalar(tRad); swSlot.mesh.visible = true;
          state.particles.push({ mesh: swSlot.mesh, mat: swSlot.mat, poolSlot: swSlot, vel: new THREE.Vector3(), life: 0.45, maxLife: 0.45, isShockShader: true });
        }
        spawnSmokePuffs(pt, 3);
        spawnParticles(pt, 0xff9f1c, 8, 12, 0.11, true);
        renderPipeline.acquireDynamicLight({ pos: pt, color: 0xff8c24, intensity: 86, distance: 20, duration: 0.28, priority: 2, flashBoost: 1.1 });
        spawnDamagePop(pt, '热震 THERMAL!', 'crit', { isBoss: en.isBoss });
        pushKillFeed('元素反应 · 热震蒸汽 THERMAL SHOCK!', 'crit');
      } else if ((en.thermalTimer || 0) > 0 && elem === 'cryo') {
        consumedThermal = true;
        en.cryoTimer = 0; en.thermalTimer = 0; en.reactionLockTimer = 0.45;
        state.elementalReactions.thermalShock++;
        state.codex?.recordReaction('thermalShock');
        state.pushTrajEvent?.('elemental_reaction', { reaction: 'thermalShock', target: en.type });
        sfx.playReaction?.('thermalShock');
        const tRad = 5.6 * state.player.stats.blastMult;
        const tDmg = 68 * state.player.stats.blastMult;
        for (const other of state.enemies) {
          if (!other.alive) continue;
          const od = Math.hypot(other.x - en.x, (other.y + other.height * 0.5) - pt.y, other.z - en.z);
          if (od <= tRad) {
            other.staggerTimer = Math.max(other.staggerTimer, 0.9);
            damageEnemy(other, tDmg * (1 - (od / tRad) * 0.45), false, pt, activeSector, { element: 'kinetic', noChain: true });
          }
        }
        spawnSmokePuffs(pt, 3);
        spawnParticles(pt, 0x38bdf8, 8, 12, 0.11, true);
        renderPipeline.acquireDynamicLight({ pos: pt, color: 0x38bdf8, intensity: 86, distance: 20, duration: 0.28, priority: 2, flashBoost: 1.1 });
        spawnDamagePop(pt, '热震 THERMAL!', 'crit', { isBoss: en.isBoss });
        pushKillFeed('元素反应 · 热震蒸汽 THERMAL SHOCK!', 'crit');
      } else if ((en.cryoTimer || 0) > 0 && (isCrit || elem === 'kinetic')) {
        consumedCryo = true;
        en.cryoTimer = 0; en.slowTimer = Math.max(en.slowTimer, 0.6); en.reactionLockTimer = 0.35;
        const bonus = Math.round(Math.max(42, effectiveDmg * 0.65));
        if (en.shield > 0) {
          const abs = Math.min(en.shield, bonus); en.shield -= abs;
          if (bonus - abs > 0) en.hp -= (bonus - abs);
        } else {
          en.hp -= bonus;
        }
        state.elementalReactions.shatter++;
        state.codex?.recordReaction('shatter');
        state.pushTrajEvent?.('elemental_reaction', { reaction: 'shatter', target: en.type, bonus });
        sfx.playReaction?.('shatter');
        spawnParticles(pt, 0xe0f2fe, 10, 13, 0.11, true);
        spawnParticles(pt, 0x38bdf8, 6, 11, 0.13, false);
        renderPipeline.acquireDynamicLight({ pos: pt, color: 0x7dd3fc, intensity: 72, distance: 18, duration: 0.25, priority: 2, flashBoost: 1.0 });
        spawnDamagePop(pt, `碎裂 +${bonus}`, 'emp', { isBoss: en.isBoss });
        pushKillFeed('元素反应 · 冰晶碎裂 SHATTER!', 'emp');
      }
    }

    if (elem === 'cryo' && !consumedCryo) {
      en.cryoTimer = Math.max(en.cryoTimer || 0, 4.5);
      en.slowTimer = Math.max(en.slowTimer, 4.0);
    } else if ((elem === 'fire' || elem === 'plasma') && !consumedThermal) {
      en.thermalTimer = Math.max(en.thermalTimer || 0, 4.5);
    }
    if (state.player.stats.cryoRounds) en.slowTimer = Math.max(en.slowTimer, 3.0);

    const killed = en.hp <= 0;
    const hmKind = killed ? 'kill' : (hitShield && remDmg <= 0 ? 'shield' : (isHead ? 'crit' : 'body'));
    triggerHitmarker(hmKind);
    spawnDamagePop(pt, effectiveDmg, hitShield && remDmg <= 0 ? 'emp' : (isHead ? 'crit' : ''), { isBoss: en.isBoss });

    if (en.isBoss && en.hp > 0) updateBossPhaseState(en);

    if (isHead && state.player.stats.chainLightning) {
      let arcs = 0;
      for (const other of state.enemies) {
        if (!other.alive || other === en || arcs >= 2) continue;
        if (Math.hypot(other.x - en.x, other.z - en.z) < 13) {
          arcs++; other.hp -= effectiveDmg * 0.65;
          _tmpV1.set(en.x, en.y + 1.2, en.z); _tmpV2.set(other.x, other.y + 1.2, other.z);
          spawnTracer(_tmpV1, _tmpV2, 0x38bdf8, true);
          if (other.hp <= 0) killEnemy(other, false, activeSector);
        }
      }
      for (const pd of activeSector.puddles) {
        if (Math.hypot(pd.x - en.x, pd.z - en.z) <= pd.radius + 3.0) electrifyPuddle(pd, 'chain_lightning', activeSector);
      }
    }
    if (isHead && state.player.stats.explosiveHeadshots) {
      triggerExplosion(new THREE.Vector3(en.x, en.y + 1.4, en.z), 4.8, 70, 'fire', activeSector);
    }
    if (killed) killEnemy(en, isHead, activeSector);
    updateHud(activeSector, state.enemies);
  }

  function applyDamageToPlayer(dmg, sourcePos = null) {
    const p = state.player; p.timeSinceHit = 0;
    state.chromaSpike = Math.min(1.0, state.chromaSpike + 0.65);
    if (sourcePos) {
      const slot = dirIndicators[dirIndIdx % dirIndicators.length];
      dirIndIdx++;
      slot.active = true;
      slot.worldYaw = Math.atan2(-(sourcePos.x - p.pos.x), -(sourcePos.z - p.pos.z));
      slot.life = 0.75; slot.maxLife = 0.75;
    }
    if (p.shield > 0) {
      const absorbed = Math.min(p.shield, dmg); p.shield -= absorbed;
      const overflow = dmg - absorbed; state.shieldVignette = 0.72;
      if (overflow > 0) { p.hp = Math.max(0, p.hp - overflow); state.dmgVignette = 0.75; }
    } else {
      p.hp = Math.max(0, p.hp - dmg); state.dmgVignette = 0.85;
    }
    state.shake = Math.min(0.28, state.shake + 0.12);
    state.pushTrajEvent?.('player_hit', { dmg: Math.round(dmg), hp: Math.round(p.hp), shield: Math.round(p.shield) });
    updateHud(state.activeSector, state.enemies);
    if (p.hp <= 0) state.onOpenSummary(false);
  }

  function openPerkDraft() {
    state.codex?.flush?.();
    state.onClearInputs();
    state.phase = 'perk'; state.aiDemoPerkTimer = 1.6; state.perkInputLockTimer = 0.55;
    state.player.ads = false; state.player.shield = state.player.maxShield;
    document.getElementById('hud')?.classList.remove('sniper-ads');
    try { if (document.pointerLockElement) document.exitPointerLock(); } catch {}

    const st = state.player.stats;
    const statsEl = document.getElementById('perk-stats-bar');
    if (statsEl) {
      statsEl.innerHTML =
        `<span class="st-hp">生命 <strong>${Math.round(state.player.hp)}/${state.player.maxHp}</strong></span>` +
        `<span class="st-sh">护盾 <strong>${Math.round(state.player.shield)}/${state.player.maxShield}</strong></span>` +
        `<span class="st-dmg">伤害 <strong>${Math.round(st.damageMult * 100)}%</strong></span>` +
        `<span>射速 <strong>${Math.round(st.fireRateMult * 100)}%</strong></span>` +
        `<span>移速 <strong>${Math.round(st.speedMult * 100)}%</strong></span>` +
        `<span>已装强化 <strong>${state.player.activePerks.length}</strong></span>`;
    }

    const owned = new Set(state.player.activePerks.map((x) => x.id));
    const pool = PERK_POOL.filter((p) => !owned.has(p.id));
    const srcPool = pool.length >= 3 ? pool : PERK_POOL;
    let drafted = simPrng.shuffle(srcPool).slice(0, 3);
    // Guarantee at least 1 3D weapon-mod perk on Wave 1 (or while no mods attached yet)
    if (state.activeMods.length === 0 && !drafted.some((pk) => Boolean(pk.modUnlock))) {
      const modCands = srcPool.filter((pk) => Boolean(pk.modUnlock));
      if (modCands.length > 0) {
        const pickedModPerk = modCands[Math.floor(simPrng.next() * modCands.length)];
        drafted = [pickedModPerk, ...drafted.slice(0, 2)];
      }
    }
    state.perkChoices = drafted;

    const grid = document.getElementById('perk-grid'); grid.innerHTML = '';
    state.perkChoices.forEach((pk, idx) => {
      const card = document.createElement('div');
      card.className = `perk-card ${pk.rarity}`; card.dataset.perkIndex = String(idx);
      if (pk.modUnlock) card.dataset.mod = pk.modUnlock;
      const iconSvg = PERK_ICONS[pk.id] || PERK_ICONS.tungsten_core;
      const deltasHtml = (pk.deltas || []).map((d) => `<span class="perk-delta-badge ${d.tone || ''}">${d.txt}</span>`).join('') +
        (pk.modUnlock ? `<span class="perk-delta-badge purple">配件解锁 · 3D改装</span>` : '');
      card.innerHTML = `
        <div class="perk-top">
          <div class="perk-icon-box">${iconSvg}</div>
          <div class="perk-meta">
            <div class="perk-rarity">${RARITY_CN[pk.rarity] || pk.rarity} · 按键 [${idx + 1}]</div>
            <div class="perk-title">${pk.name}</div>
          </div>
        </div>
        <div class="perk-deltas">${deltasHtml}</div>
        <div class="perk-desc">${pk.desc}</div>
        <div class="perk-cta">装备强化 →</div>
      `;
      card.addEventListener('click', () => pickPerk(idx));
      grid.appendChild(card);
    });
    document.getElementById('perk-modal').classList.add('active');
  }

  function pickPerk(idx) {
    if (state.phase !== 'perk' || !state.perkChoices[idx]) return;
    const pk = state.perkChoices[idx];
    pk.apply(state.player.stats, state.player);
    state.player.activePerks.push({ id: pk.id, name: pk.name, rarity: pk.rarity });
    state.codex?.recordPerkPicked(pk.id);
    state.pushTrajEvent?.('perk_picked', { perkId: pk.id, rarity: pk.rarity });
    if (pk.modUnlock) state.onAttachMod?.(pk.modUnlock, true);
    state.player.hp = Math.min(state.player.maxHp, state.player.hp + 30);
    state.player.shield = state.player.maxShield;

    for (const w of state.weapons) {
      w.reloading = false; w.magSize = Math.round(w.mag * state.player.stats.magMult);
      w.ammo = w.magSize; w.reserve = Math.min(w.reserve + Math.round(w.mag * 2), w.magSize * 7);
    }
    state.onPerkPicked();
  }

  function updatePuddlesAndParticles(dt, activeSector) {
    let puddleChanged = false;
    for (let i = 0; i < activeSector.puddles.length; i++) {
      const pd = activeSector.puddles[i];
      if (pd.electrifiedTimer > 0) {
        pd.electrifiedTimer = Math.max(0, pd.electrifiedTimer - dt);
        pd.shockTickTimer -= dt;
        puddleChanged = true;
        if (pd.shockTickTimer <= 0) {
          pd.shockTickTimer = 0.35;
          for (const en of state.enemies) {
            if (!en.alive) continue;
            if (en.y <= pd.y + 0.85 && Math.hypot(en.x - pd.x, en.z - pd.z) <= pd.radius + 1.2) {
              en.staggerTimer = Math.max(en.staggerTimer, 0.45);
              en.shockTimer = Math.max(en.shockTimer || 0, 1.5);
              state.elementalReactions.chainShock++;
              state.shockDamageDealt += 18;
              state.codex?.recordReaction('chainShock');
              const pOrig = _tmpV1.set(pd.x, pd.y + 0.15, pd.z);
              const ePt = _tmpV2.set(en.x, en.y + en.height * 0.5, en.z);
              spawnTracer(pOrig, ePt, 0x38bdf8, true);
              damageEnemy(en, 18, false, ePt, activeSector, { element: 'arc', noChain: true });
            }
          }
        }
        if (pd.electrifiedTimer <= 0) pd.electrified = false;
      }
    }
    if (puddleChanged) worldArena.syncPuddleUniforms(activeSector);

    for (let i = state.tracers.length - 1; i >= 0; i--) {
      const tr = state.tracers[i]; tr.life -= dt;
      if (!tr.isInst && tr.mat) tr.mat.opacity = Math.max(0, tr.life / tr.maxLife);
      if (tr.life <= 0) {
        if (!tr.isInst) {
          if (tr.poolSlot) { tr.poolSlot.inUse = false; tr.mesh.visible = false; }
          else dynamicGroup.remove(tr.mesh);
        }
        state.tracers.splice(i, 1);
      }
    }

    const fy = activeSector.bounds.floor_y;
    for (let i = state.particles.length - 1; i >= 0; i--) {
      const pt = state.particles[i]; pt.life -= dt;
      const age = 1 - Math.max(0, pt.life) / (pt.maxLife || 0.5);
      if (pt.isSparkInst || pt.isCubeInst) {
        pt.vy -= 18 * dt;
        pt.pos.x += pt.vx * dt; pt.pos.y += pt.vy * dt; pt.pos.z += pt.vz * dt;
        if (pt.pos.y < fy + 0.04) { pt.pos.y = fy + 0.04; pt.vy *= -0.35; }
        if (pt.isCubeInst) { pt.rx += dt * 10; pt.rz += dt * 7; }
      } else if (pt.isFireball) {
        pt.mat.uniforms.uAge.value = age;
        pt.mesh.scale.setScalar((pt.initScale || 0.7) + Math.pow(age, 0.50) * pt.maxScale);
        pt.mesh.position.addScaledVector(pt.vel, dt);
      } else if (pt.isEmpSphere) {
        pt.mat.uniforms.uAge.value = age;
        const rSc = 1.0 + Math.pow(age, 0.65) * pt.maxScale;
        pt.mesh.scale.set(rSc, 1.0, rSc);
      } else if (pt.isShockShader) {
        pt.mat.uniforms.uAge.value = age;
      } else if (pt.isDecal) {
        if (pt.life < 2.0) pt.mat.opacity = Math.max(0, (pt.life / 2.0) * 0.88);
      } else if (pt.isSmoke) {
        pt.mesh.position.addScaledVector(pt.vel, dt); pt.mesh.scale.setScalar(1 + age * 2.2);
        pt.mat.opacity = Math.max(0, (1 - age) * 0.34);
      } else {
        pt.vel.y -= 18 * dt; pt.mesh.position.addScaledVector(pt.vel, dt);
        if (pt.mesh.position.y < fy + 0.04) { pt.mesh.position.y = fy + 0.04; pt.vel.y *= -0.35; }
        if (!pt.isStreak) { pt.mesh.rotation.x += dt * 10; pt.mesh.rotation.z += dt * 7; }
        if (pt.mat && pt.mat.transparent) pt.mat.opacity = Math.max(0, 1 - age);
      }
      if (pt.life <= 0) {
        if (!pt.isSparkInst && !pt.isCubeInst) {
          if (pt.poolSlot) { pt.poolSlot.inUse = false; pt.mesh.visible = false; }
          else dynamicGroup.remove(pt.mesh);
        }
        state.particles.splice(i, 1);
      }
    }
  }

  let _compassKey = '';
  let _mmStaticCanvas = null;
  let _mmStaticKey = '';

  function drawCompass(activeSector) {
    const W = 320, H = 28;
    const heading = ((-state.player.yaw * 180 / Math.PI) % 360 + 360) % 360;
    const p = state.player.pos;
    let relayMask = 0;
    for (let i = 0; i < activeSector.relays.length; i++) {
      if (!activeSector.relays[i].destroyed) relayMask |= (1 << i);
    }
    const boss = state.enemies.find((e) => e.alive && e.isBoss);
    const key = `${Math.round(heading * 2)}|${Math.round(p.x)}|${Math.round(p.z)}|${relayMask}|${boss ? `${Math.round(boss.x)},${Math.round(boss.z)}` : ''}`;
    if (key === _compassKey) return;
    _compassKey = key;

    compCtx.clearRect(0, 0, W, H);
    const pxPerDeg = 2.4;
    const labels = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    compCtx.textAlign = 'center'; compCtx.textBaseline = 'middle';
    for (let deg = 0; deg < 360; deg += 15) {
      let diff = deg - heading;
      while (diff > 180) diff -= 360; while (diff < -180) diff += 360;
      if (Math.abs(diff) > 65) continue;
      const x = W / 2 + diff * pxPerDeg;
      const alpha = Math.max(0, 1 - Math.abs(diff) / 64);
      const isMajor = deg % 45 === 0;
      compCtx.strokeStyle = isMajor ? `rgba(251,191,36,${alpha * 0.88})` : `rgba(203,213,225,${alpha * 0.45})`;
      compCtx.lineWidth = isMajor ? 1.8 : 1;
      compCtx.beginPath(); compCtx.moveTo(x, 19); compCtx.lineTo(x, isMajor ? 26 : 23); compCtx.stroke();
      if (isMajor || deg % 30 === 0) {
        compCtx.font = isMajor ? 'bold 11px monospace' : '9px monospace';
        compCtx.fillStyle = isMajor ? `rgba(254,240,138,${alpha})` : `rgba(203,213,225,${alpha * 0.78})`;
        compCtx.fillText(labels[deg] || String(deg).padStart(3, '0'), x, 11);
      }
    }
    for (const r of activeSector.relays) {
      if (r.destroyed) continue;
      const bDeg = ((Math.atan2(r.x - p.x, -(r.z - p.z)) * 180 / Math.PI) + 360) % 360;
      let diff = bDeg - heading; while (diff > 180) diff -= 360; while (diff < -180) diff += 360;
      if (Math.abs(diff) > 62) continue;
      const x = W / 2 + diff * pxPerDeg;
      compCtx.fillStyle = '#38bdf8';
      compCtx.beginPath(); compCtx.moveTo(x, 16); compCtx.lineTo(x + 4, 20); compCtx.lineTo(x, 24); compCtx.lineTo(x - 4, 20); compCtx.closePath(); compCtx.fill();
    }
    if (boss) {
      const bDeg = ((Math.atan2(boss.x - p.x, -(boss.z - p.z)) * 180 / Math.PI) + 360) % 360;
      let diff = bDeg - heading; while (diff > 180) diff -= 360; while (diff < -180) diff += 360;
      const cx = W / 2 + Math.max(-60, Math.min(60, diff)) * pxPerDeg;
      compCtx.fillStyle = '#fbbf24';
      compCtx.beginPath(); compCtx.moveTo(cx - 4.5, 16); compCtx.lineTo(cx + 4.5, 16); compCtx.lineTo(cx, 24); compCtx.closePath(); compCtx.fill();
    }
    compCtx.fillStyle = '#fbbf24';
    compCtx.beginPath(); compCtx.moveTo(W / 2 - 4, 0); compCtx.lineTo(W / 2 + 4, 0); compCtx.lineTo(W / 2, 5); compCtx.closePath(); compCtx.fill();
  }

  function drawMinimap(activeSector) {
    const sz = 144;
    const bnd = activeSector.bounds;
    const spanX = Math.max(10, bnd.max_x - bnd.min_x);
    const spanZ = Math.max(10, bnd.max_z - bnd.min_z);
    const scale = (sz - 12) / Math.max(spanX, spanZ);
    const toMX = (val) => ((val - bnd.min_x) * scale) + 6;
    const toMZ = (val) => ((val - bnd.min_z) * scale) + 6;

    const mmKey = `${activeSector.sectorNum}|${state.destructiblesBroken}`;
    if (!_mmStaticCanvas) {
      _mmStaticCanvas = document.createElement('canvas');
      _mmStaticCanvas.width = sz;
      _mmStaticCanvas.height = sz;
    }
    if (_mmStaticKey !== mmKey) {
      _mmStaticKey = mmKey;
      const bg = _mmStaticCanvas.getContext('2d', { willReadFrequently: true });
      bg.fillStyle = '#0c1628'; bg.fillRect(0, 0, sz, sz);
      bg.strokeStyle = 'rgba(56, 189, 248, 0.14)'; bg.lineWidth = 1;
      for (let g = 24; g < sz; g += 24) {
        bg.beginPath(); bg.moveTo(g, 0); bg.lineTo(g, sz); bg.stroke();
        bg.beginPath(); bg.moveTo(0, g); bg.lineTo(sz, g); bg.stroke();
      }
      bg.fillStyle = 'rgba(56, 189, 248, 0.16)';
      for (const pd of activeSector.puddles) {
        bg.beginPath(); bg.ellipse(toMX(pd.x), toMZ(pd.z), pd.rx * scale, pd.rz * scale, 0, 0, Math.PI * 2); bg.fill();
      }
      bg.fillStyle = '#64748b';
      for (const ob of activeSector.obstacles) {
        if (!ob.active) continue;
        bg.fillRect(toMX(ob.minX), toMZ(ob.minZ), (ob.maxX - ob.minX) * scale, (ob.maxZ - ob.minZ) * scale);
      }
      bg.fillStyle = '#94a3b8';
      for (const rm of activeSector.ramps) {
        bg.fillRect(toMX(rm.minX), toMZ(rm.minZ), (rm.maxX - rm.minX) * scale, (rm.maxZ - rm.minZ) * scale);
      }
    }

    mmCtx.drawImage(_mmStaticCanvas, 0, 0);
    for (const pd of activeSector.puddles) {
      if (pd.electrifiedTimer > 0) {
        mmCtx.fillStyle = 'rgba(56, 189, 248, 0.55)';
        mmCtx.beginPath(); mmCtx.ellipse(toMX(pd.x), toMZ(pd.z), pd.rx * scale, pd.rz * scale, 0, 0, Math.PI * 2); mmCtx.fill();
      }
    }
    mmCtx.fillStyle = '#f97316';
    for (const b of activeSector.barrels) { if (!b.exploded) mmCtx.fillRect(toMX(b.x) - 2, toMZ(b.z) - 2, 4, 4); }
    mmCtx.fillStyle = '#38bdf8';
    for (const r of activeSector.relays) {
      if (r.destroyed) continue;
      const rx = toMX(r.x), rz = toMZ(r.z);
      mmCtx.beginPath(); mmCtx.moveTo(rx, rz - 4); mmCtx.lineTo(rx + 4, rz); mmCtx.lineTo(rx, rz + 4); mmCtx.lineTo(rx - 4, rz); mmCtx.closePath(); mmCtx.fill();
    }
    if (activeSector.extractionGate) {
      mmCtx.strokeStyle = '#34d399'; mmCtx.lineWidth = 2;
      mmCtx.beginPath(); mmCtx.arc(toMX(activeSector.extractionGate.x), toMZ(activeSector.extractionGate.z), 5, 0, Math.PI * 2); mmCtx.stroke();
    }
    for (const en of state.enemies) {
      if (!en.alive) continue;
      mmCtx.fillStyle = en.isBoss ? '#fbbf24' : '#ef4444';
      mmCtx.beginPath(); mmCtx.arc(toMX(en.x), toMZ(en.z), en.isBoss ? 5.2 : 3.2, 0, Math.PI * 2); mmCtx.fill();
    }
    const px = toMX(state.player.pos.x), pz = toMZ(state.player.pos.z);
    const ang = -state.player.yaw - Math.PI / 2;
    mmCtx.fillStyle = 'rgba(56, 189, 248, 0.25)';
    mmCtx.beginPath(); mmCtx.moveTo(px, pz); mmCtx.arc(px, pz, 22, ang - 0.45, ang + 0.45); mmCtx.closePath(); mmCtx.fill();
    mmCtx.fillStyle = '#38bdf8';
    mmCtx.beginPath(); mmCtx.arc(px, pz, 3.8, 0, Math.PI * 2); mmCtx.fill();
  }

  let _wuiLastDrawMs = -1000;
  let _wuiLastKey = '';
  let _wuiLastDynamicSig = 0;

  function drawWorldUiOverlay(dt, isScopeAds, activeSector) {
    const worldUiCanvas = renderPipeline.worldUiCtx.canvas;
    const worldUiCtx = renderPipeline.worldUiCtx;
    const W = worldUiCanvas.width, H = worldUiCanvas.height;
    if (state.phase !== 'playing') {
      if (_wuiWasDirty) {
        worldUiCtx.setTransform(1, 0, 0, 1, 0, 0);
        worldUiCtx.clearRect(0, 0, W, H);
        _wuiWasDirty = false;
        _wuiLastKey = '';
      }
      return;
    }

    let anyDir = false, dirCount = 0;
    for (let i = 0; i < dirIndicators.length; i++) {
      const di = dirIndicators[i];
      if (!di.active) continue;
      di.life -= dt;
      if (di.life <= 0) { di.active = false; continue; }
      anyDir = true;
      dirCount++;
    }
    let anyDamagedEnemy = false;
    let anyRelay = false;
    let anyDmgPop = false, popCount = 0;
    let damagedHpSum = 0;
    let relayMask = 0;
    if (!isScopeAds) {
      for (let i = 0; i < state.enemies.length; i++) {
        const en = state.enemies[i];
        if (en.alive && !en.isBoss && (en.hp < en.maxHp || en.shield < en.maxShield)) {
          anyDamagedEnemy = true;
          damagedHpSum += Math.round(en.hp + en.shield);
        }
      }
      for (let i = 0; i < activeSector.relays.length; i++) {
        if (!activeSector.relays[i].destroyed) { anyRelay = true; relayMask |= (1 << i); }
      }
      for (let i = 0; i < dmgPops.length; i++) {
        const dp = dmgPops[i];
        if (!dp.active) continue;
        dp.age += dt;
        if (dp.age >= dp.maxAge) { dp.active = false; continue; }
        anyDmgPop = true;
        popCount++;
      }
    }

    const willDraw = anyDir || anyDamagedEnemy || anyRelay || anyDmgPop;
    if (!willDraw && !_wuiWasDirty) return;

    const nowMs = performance.now();
    const hadAnyDyn = _wuiLastDynamicSig !== 0;
    const hasDynNow = anyDmgPop || anyDir;
    const forceNow = (hasDynNow !== hadAnyDyn) || (!willDraw && _wuiWasDirty);
    if (!forceNow) {
      if (hasDynNow) {
        if ((nowMs - _wuiLastDrawMs) < 80) return;
      } else {
        const p = state.player;
        const wuiKey = `${activeSector.sectorNum}|${isScopeAds ? 1 : 0}|${Math.round(p.pos.x * 20)},${Math.round(p.pos.y * 20)},${Math.round(p.pos.z * 20)}|${Math.round(p.yaw * 200)},${Math.round(p.pitch * 200)}|${relayMask}|${damagedHpSum}`;
        if (wuiKey === _wuiLastKey) return;
        if ((nowMs - _wuiLastDrawMs) < 80) return;
        _wuiLastKey = wuiKey;
      }
    }
    _wuiLastDynamicSig = hasDynNow ? 1 : 0;
    _wuiLastDrawMs = nowMs;

    worldUiCtx.setTransform(1, 0, 0, 1, 0, 0);
    if (_wuiWasDirty) {
      worldUiCtx.clearRect(0, 0, W, H);
      _wuiWasDirty = false;
    }
    if (!willDraw) { _wuiLastKey = ''; return; }

    const cssW = Math.max(320, window.innerWidth || 1280);
    const cssH = Math.max(180, window.innerHeight || 720);
    worldUiCtx.setTransform(W / cssW, 0, 0, H / cssH, 0, 0);
    let drew = false;

    const cx = cssW * 0.5, cy = cssH * 0.5;
    if (anyDir) {
      for (let i = 0; i < dirIndicators.length; i++) {
        const di = dirIndicators[i];
        if (!di.active) continue;
        const relAngle = state.player.yaw - di.worldYaw;
        const alpha = Math.max(0, di.life / di.maxLife);
        worldUiCtx.save();
        worldUiCtx.translate(cx, cy); worldUiCtx.rotate(relAngle);
        worldUiCtx.strokeStyle = `rgba(239, 68, 68, ${(alpha * 0.92).toFixed(2)})`;
        worldUiCtx.fillStyle = `rgba(248, 113, 113, ${(alpha * 0.78).toFixed(2)})`;
        worldUiCtx.lineWidth = 3.2;
        worldUiCtx.beginPath(); worldUiCtx.arc(0, 0, 135, -Math.PI * 0.5 - 0.24, -Math.PI * 0.5 + 0.24); worldUiCtx.stroke();
        worldUiCtx.beginPath(); worldUiCtx.moveTo(0, -149); worldUiCtx.lineTo(-8, -137); worldUiCtx.lineTo(8, -137); worldUiCtx.closePath(); worldUiCtx.fill();
        worldUiCtx.restore();
        drew = true;
      }
    }

    if (isScopeAds) { _wuiWasDirty = drew; return; }

    if (anyDamagedEnemy) {
      for (let i = 0; i < state.enemies.length; i++) {
        const en = state.enemies[i];
        if (!en.alive || en.isBoss || (en.hp >= en.maxHp && en.shield >= en.maxShield)) continue;
        _tmpProj.set(en.x, en.y + en.height + 0.45, en.z).project(camera);
        if (_tmpProj.z > 1) continue;
        const sx = (_tmpProj.x * 0.5 + 0.5) * cssW, sy = (-_tmpProj.y * 0.5 + 0.5) * cssH;
        const w = 44, h = 5;
        worldUiCtx.fillStyle = 'rgba(8,14,24,0.84)';
        worldUiCtx.fillRect(sx - w / 2 - 1, sy - 1, w + 2, h + 2);
        worldUiCtx.fillStyle = en.slowTimer > 0 ? '#38bdf8' : '#ef4444';
        worldUiCtx.fillRect(sx - w / 2, sy, w * Math.max(0, en.hp / en.maxHp), h);
        if (en.shield > 0 && en.maxShield > 0) {
          worldUiCtx.fillStyle = 'rgba(8,14,24,0.84)';
          worldUiCtx.fillRect(sx - w / 2 - 1, sy - 6, w + 2, 4);
          worldUiCtx.fillStyle = '#38bdf8';
          worldUiCtx.fillRect(sx - w / 2, sy - 5, w * Math.max(0, en.shield / en.maxShield), 3);
        }
        // Elemental prime status pips
        let pipX = sx + w / 2 + 4;
        if ((en.cryoTimer || 0) > 0) {
          worldUiCtx.fillStyle = '#38bdf8';
          worldUiCtx.fillRect(pipX, sy, 4, 4);
          pipX += 6;
        }
        if ((en.thermalTimer || 0) > 0) {
          worldUiCtx.fillStyle = '#f97316';
          worldUiCtx.fillRect(pipX, sy, 4, 4);
          pipX += 6;
        }
        if ((en.shockTimer || 0) > 0) {
          worldUiCtx.fillStyle = '#e0f2fe';
          worldUiCtx.fillRect(pipX, sy, 4, 4);
        }
        drew = true;
      }
    }

    if (anyRelay) {
      worldUiCtx.font = 'bold 10px monospace'; worldUiCtx.textAlign = 'center';
      for (let i = 0; i < activeSector.relays.length; i++) {
        const r = activeSector.relays[i];
        if (r.destroyed) continue;
        _tmpProj.set(r.x, r.y + 4.55, r.z).project(camera);
        if (_tmpProj.z > 1) continue;
        const sx = (_tmpProj.x * 0.5 + 0.5) * cssW, sy = (-_tmpProj.y * 0.5 + 0.5) * cssH;
        const dist = Math.round(Math.hypot(r.x - state.player.pos.x, r.z - state.player.pos.z));
        worldUiCtx.fillStyle = '#38bdf8';
        worldUiCtx.beginPath(); worldUiCtx.moveTo(sx, sy - 7); worldUiCtx.lineTo(sx + 6, sy); worldUiCtx.lineTo(sx, sy + 7); worldUiCtx.lineTo(sx - 6, sy); worldUiCtx.closePath(); worldUiCtx.fill();
        worldUiCtx.fillStyle = 'rgba(186,230,253,0.96)';
        worldUiCtx.fillText(`${dist}m`, sx, sy - 11);
        drew = true;
      }
    }

    if (anyDmgPop) {
      const activeBoss = state.enemies.find((e) => e.alive && e.isBoss);
      worldUiCtx.textAlign = 'center';
      for (let i = 0; i < dmgPops.length; i++) {
        const dp = dmgPops[i];
        if (!dp.active) continue;
        const t = dp.age / dp.maxAge;
        let sx, sy;
        if (dp.isBoss) {
          const bxW = activeBoss ? activeBoss.x : dp.wx;
          const byW = activeBoss ? (activeBoss.y + (dp.isCallout ? 2.8 : 0.2)) : dp.wy;
          const bzW = activeBoss ? activeBoss.z : dp.wz;
          _tmpProj.set(bxW, byW, bzW).project(camera);
          if (_tmpProj.z > 1) continue;
          const bx = (_tmpProj.x * 0.5 + 0.5) * cssW;
          const by = (-_tmpProj.y * 0.5 + 0.5) * cssH;
          if (dp.isCallout) {
            sx = Math.max(115, Math.min(cssW - 115, bx + (dp.side || 1) * 20));
            sy = Math.max(108, by - 52 - (dp.lane || 0) * 24 - t * 18);
          } else {
            sx = Math.max(48, Math.min(cssW - 48, bx + Math.cos(dp.ang) * dp.rad));
            sy = Math.max(108, by + Math.sin(dp.ang) * (dp.rad * 0.42) - 10 - t * 34);
          }
          worldUiCtx.globalAlpha = Math.max(0, 1 - t);
          worldUiCtx.font = dp.isCallout ? '900 15px "Segoe UI", sans-serif' : (dp.style === 'crit' ? '900 20px "Segoe UI", sans-serif' : '900 16px "Segoe UI", sans-serif');
          if (dp.isCallout) {
            const tw = worldUiCtx.measureText(dp.text).width + 14;
            worldUiCtx.fillStyle = 'rgba(8,14,24,0.84)';
            worldUiCtx.fillRect(sx - tw * 0.5, sy - 15, tw, 20);
          }
          worldUiCtx.fillStyle = 'rgba(0,0,0,0.92)';
          worldUiCtx.fillText(dp.text, sx + 1, sy + 1);
          worldUiCtx.fillStyle = dp.style === 'crit' ? '#fbbf24' : dp.style === 'emp' ? '#38bdf8' : '#ffffff';
          worldUiCtx.fillText(dp.text, sx, sy);
        } else {
          _tmpProj.set(dp.wx, dp.wy, dp.wz).project(camera);
          if (_tmpProj.z > 1) continue;
          sx = (_tmpProj.x * 0.5 + 0.5) * cssW + Math.cos(dp.ang) * dp.rad;
          sy = (-_tmpProj.y * 0.5 + 0.5) * cssH + Math.sin(dp.ang) * (dp.rad * 0.55) - 18 - t * 44;
          worldUiCtx.globalAlpha = Math.max(0, 1 - t);
          worldUiCtx.font = dp.style === 'crit' ? '900 22px "Segoe UI", sans-serif' : dp.style === 'emp' ? '900 18px "Segoe UI", sans-serif' : '900 16px "Segoe UI", sans-serif';
          worldUiCtx.fillStyle = 'rgba(0,0,0,0.92)';
          worldUiCtx.fillText(dp.text, sx + 1, sy + 1);
          worldUiCtx.fillStyle = dp.style === 'crit' ? '#fbbf24' : dp.style === 'emp' ? '#38bdf8' : '#ffffff';
          worldUiCtx.fillText(dp.text, sx, sy);
        }
        drew = true;
      }
      worldUiCtx.globalAlpha = 1.0;
    }
    _wuiWasDirty = drew;
  }

  function clearTransientVfx() {
    pools.releaseAllPools();
    for (let i = 0; i < _tracerPool.length; i++) _tracerPool[i].life = 0;
    for (let i = 0; i < _sparkPool.length; i++) _sparkPool[i].life = 0;
    for (let i = 0; i < _cubePool.length; i++) _cubePool[i].life = 0;
    for (const dp of dmgPops) dp.active = false;
    for (const di of dirIndicators) di.active = false;
  }

  let _hudWarmTimer = null;
  function warmHudSkia() {
    if (_hudWarmTimer) { cancelAnimationFrame(_hudWarmTimer); _hudWarmTimer = null; }
    const wasHudActive = elHud ? elHud.classList.contains('active') : false;
    if (elHud && !wasHudActive) elHud.classList.add('active');
    const elReloadFill = getHudEl('reload-fill');
    if (elComboBadge) { elComboBadge.textContent = '连杀 x2'; elComboBadge.classList.add('on'); }
    if (elHitmarker) elHitmarker.classList.add('show', 'kill');
    if (elReloadBar) elReloadBar.classList.add('active');
    if (elReloadFill) elReloadFill.style.transform = 'scaleX(0.65)';
    if (elShieldFill) elShieldFill.style.transform = 'scaleX(0.85)';
    if (elHpFill) elHpFill.style.transform = 'scaleX(0.9)';
    if (elBossWrap) elBossWrap.classList.add('active');
    const warmCls = ['kf-item emp', 'kf-item crit', 'kf-item'];
    const warmTxt = [
      'EMP脉冲 + 全息屏障展开! 高压积水通电导电!',
      '爆头 · 反应堆警卫兵重装盾卫猎犬无人机 +380',
      '混凝土掩体击碎! 冰晶碎裂热震蒸汽破盾!',
    ];
    for (let i = 0; i < kfSlots.length; i++) {
      kfSlots[i].el.className = warmCls[i % 3];
      kfSlots[i].el.textContent = warmTxt[i % 3];
      kfSlots[i].el.style.opacity = '1';
    }
    const wCtx = renderPipeline.worldUiCtx;
    const wCvs = wCtx?.canvas;
    if (wCtx && wCvs) {
      wCtx.setTransform(1, 0, 0, 1, 0, 0);
      wCtx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
      wCtx.fillStyle = 'rgba(248, 113, 113, 0.72)';
      wCtx.lineWidth = 3.2;
      wCtx.beginPath(); wCtx.arc(48, 48, 22, -1.8, -1.3); wCtx.stroke();
      wCtx.fillRect(16, 16, 44, 5);
      wCtx.fillStyle = 'rgba(255, 255, 255, 0.04)';
      wCtx.font = '900 16px "Segoe UI", sans-serif';
      wCtx.fillText('0123456789m!+-感电破盾碎裂热震盾牌暴击杀连火冰甲脉冲', 8, 24);
    }
    let warmFrames = 4;
    const finishWarm = () => {
      if (--warmFrames > 0) { _hudWarmTimer = requestAnimationFrame(finishWarm); return; }
      _hudWarmTimer = null;
      if (state.phase !== 'playing' && elHud && !wasHudActive) elHud.classList.remove('active');
      if (state.combo < 2 && elComboBadge) { elComboBadge.classList.remove('on'); elComboBadge.textContent = ''; }
      if (state.hitmarkerTimer <= 0 && elHitmarker) elHitmarker.classList.remove('show', 'kill');
      const wNow = state.weapons?.[state.player?.activeSlot - 1];
      if (!wNow?.reloading) {
        if (elReloadBar) elReloadBar.classList.remove('active');
        if (elReloadFill) elReloadFill.style.transform = 'scaleX(0)';
      }
      if (elShieldFill) elShieldFill.style.transform = `scaleX(${Math.max(0, state.player.shield / Math.max(1, state.player.maxShield))})`;
      if (elHpFill) elHpFill.style.transform = `scaleX(${Math.max(0, state.player.hp / Math.max(1, state.player.maxHp))})`;
      const bossAlive = state.enemies?.some((e) => e.alive && e.isBoss);
      if (!bossAlive && elBossWrap) elBossWrap.classList.remove('active');
      for (let i = 0; i < kfSlots.length; i++) {
        if (!kfSlots[i].active) {
          kfSlots[i].el.className = 'kf-item';
          kfSlots[i].el.textContent = '.';
          kfSlots[i].el.style.opacity = '0.002';
        }
      }
      if (wCtx && wCvs) {
        wCtx.setTransform(1, 0, 0, 1, 0, 0);
        wCtx.clearRect(0, 0, wCvs.width, wCvs.height);
        wCtx.fillStyle = 'rgba(0, 0, 0, 0.01)';
        wCtx.fillRect(0, 0, 2, 2);
      }
    };
    _hudWarmTimer = requestAnimationFrame(finishWarm);
  }

  function resetCombatUi(dynamicGroupRef) {
    if (_hudWarmTimer) { cancelAnimationFrame(_hudWarmTimer); _hudWarmTimer = null; }
    while (dynamicGroupRef.children.length > 0) dynamicGroupRef.remove(dynamicGroupRef.children[0]);
    clearTransientVfx();
    for (const tid of killFeedTimers) clearTimeout(tid);
    killFeedTimers.clear();
    const dl = document.getElementById('dmg-layer'); if (dl) dl.innerHTML = '';
    for (const sl of kfSlots) { sl.tid = null; sl.active = false; sl.text = ''; sl.el.style.opacity = '0.002'; }
  }

  let currentArmoryTab = 'mods';

  function renderArmoryList(tabOverride = null) {
    if (tabOverride) currentArmoryTab = tabOverride;
    document.querySelectorAll('.armory-tab').forEach((el) => {
      el.classList.toggle('active', el.dataset.armoryTab === currentArmoryTab);
    });
    document.querySelectorAll('.armory-panel').forEach((el) => {
      el.classList.toggle('active', el.id === `armory-tab-${currentArmoryTab}`);
    });

    const snap = state.codex ? state.codex.getSnapshot() : null;
    const unlockedSet = new Set(snap?.unlockedMods || []);

    const box = document.getElementById('armory-mod-list');
    if (box) {
      box.innerHTML = '';
      const mods = biome.weapon_mods || [];
      const isTitleCodex = state.phase === 'armory' && state.codexReturnPhase === 'title';
      mods.forEach((m) => {
        const attached = state.activeMods.some((am) => am && am.id === m.id && am.meshAttached);
        const everUnlocked = unlockedSet.has(m.id);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `armory-mod-btn${attached ? ' on' : ''}`;
        btn.dataset.modId = m.id;
        const badgeTxt = isTitleCodex
          ? (everUnlocked ? '已收录 · 局内可装配' : '未解锁 · 局内强化解锁')
          : (attached ? '已装配' : (everUnlocked ? '已收录 · 未装配' : '未装配'));
        btn.innerHTML = `<strong>${m.name}</strong><span>${m.attach_point} · ${badgeTxt}</span>`;
        if (isTitleCodex) {
          btn.disabled = true;
          btn.style.opacity = '0.58';
          btn.style.cursor = 'not-allowed';
        } else {
          btn.addEventListener('click', () => {
            state.onAttachMod?.(m.id, !attached);
            renderArmoryList();
          });
        }
        box.appendChild(btn);
      });
    }

    const reactEl = document.getElementById('armory-tab-reactions');
    if (reactEl) {
      const counts = snap?.reactionCounts || state.elementalReactions;
      const defs = [
        { key: 'shatter', title: '冰晶碎裂 · SHATTER', recipe: '冷冻(Cryo) + 动能/暴击', desc: '触发高额冰晶破片爆发伤害并强化减速。' },
        { key: 'chainShock', title: '感电连锁 · CHAIN SHOCK', recipe: '电弧/EMP + 积水(Puddle)', desc: '导电积水瞬间向 14m 内敌军释放多目标电弧连锁。' },
        { key: 'thermalShock', title: '热震蒸汽 · THERMAL SHOCK', recipe: '热能/等离子 ↔ 冷冻', desc: '冷热双向引爆 5.6m 蒸汽冲击波，造成范围伤害与硬直。' },
        { key: 'empStrip', title: '电磁破盾 · SHIELD STRIP', recipe: 'EMP/电弧/等离子 vs 护盾', desc: '对战术护盾与重装防爆盾造成 2.4x/1.8x 破盾倍率并瘫痪。' },
      ];
      reactEl.innerHTML = `<div class="codex-grid">${defs.map((d) => {
        const cnt = counts[d.key] || 0;
        const disc = cnt > 0 || (snap?.discoveredReactions || []).includes(d.key);
        return `<div class="codex-card${disc ? ' unlocked' : ''}">
          <div class="codex-card-hd"><strong>${d.title}</strong><span class="codex-badge">${disc ? `已触发 ${cnt}` : '待发现'}</span></div>
          <div class="codex-recipe">${d.recipe}</div>
          <div class="codex-desc">${d.desc}</div>
        </div>`;
      }).join('')}</div>`;
    }

    const bestEl = document.getElementById('armory-tab-bestiary');
    if (bestEl) {
      const list = snap?.bestiary || (biome.enemies || []).map((e) => ({
        id: e.id, name: e.name, role: e.role, isBoss: e.is_boss,
        weakpoints: (e.weakpoints || []).map((w) => ({ id: w.id, name: w.name })),
        seen: 0, kills: 0, headshots: 0,
      }));
      const roleCn = { suppress: '火力压制 · 掩体推进', flank: '高速侧翼 · 飞扑突袭', spot_shield: '高空侦察 · 护盾链接', breach: '正面破阵 · 物理防爆盾', boss: '三阶段 · 多部件可破坏武装' };
      bestEl.innerHTML = `<div class="codex-grid">${list.map((b) => {
        const wpTxt = (b.weakpoints && b.weakpoints.length)
          ? `<div class="codex-recipe">弱点部件：${b.weakpoints.map((w) => w.name).join(' / ')}</div>`
          : `<div class="codex-recipe">战术职责：${roleCn[b.role] || b.role}</div>`;
        return `<div class="codex-card${b.seen > 0 ? ' unlocked' : ''}">
          <div class="codex-card-hd"><strong>${b.name}</strong><span class="codex-badge">击杀 ${b.kills || 0} · 爆头 ${b.headshots || 0}</span></div>
          ${wpTxt}
          <div class="codex-desc">遭遇次数：${b.seen || 0}${b.isBoss ? ' · 破坏弱点可削弱火箭齐射与机炮压制' : ''}</div>
        </div>`;
      }).join('')}</div>`;
    }

    const recEl = document.getElementById('armory-tab-records');
    if (recEl) {
      const s = snap || { totalRuns: 0, victories: 0, totalKills: 0, totalHeadshots: 0, bestScore: 0, bestWave: 1, bestClearTimeSec: null, weakpointsBroken: 0, seedHistory: [] };
      const seedsHtml = (s.seedHistory || []).length
        ? s.seedHistory.map((sh) => `<button type="button" class="codex-seed-chip" data-codex-seed="${sh.seed}">SEED ${sh.seed} · W${sh.wave} · ${sh.score}分${sh.victory ? ' ★' : ''}</button>`).join('')
        : '<span style="color:#94a3b8;font-size:12px;">暂无历史种子记录</span>';
      recEl.innerHTML = `
        <div class="codex-stats-row">
          <div><span>最高积分</span><strong>${s.bestScore}</strong></div>
          <div><span>总击杀 / 爆头</span><strong>${s.totalKills} / ${s.totalHeadshots}</strong></div>
          <div><span>胜利 / 出击</span><strong>${s.victories} / ${s.totalRuns}</strong></div>
          <div><span>最快通关</span><strong>${s.bestClearTimeSec !== null ? s.bestClearTimeSec + 's' : '--'}</strong></div>
          <div><span>弱点破坏</span><strong>${s.weakpointsBroken || 0}</strong></div>
        </div>
        <div class="codex-seed-box">
          <div class="codex-recipe" style="margin-bottom:6px;">最近战斗种子（点击载入）：</div>
          <div class="codex-seed-list">${seedsHtml}</div>
        </div>
        <div class="codex-seed-box" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:8px;border-top:1px solid rgba(148,163,184,0.2);">
          <span style="font-size:12px;color:#bae6fd;">当前具身 RL 轨迹缓存：<strong id="codex-traj-count">${state.getTrajectoryCount?.() || 0}</strong> 帧 (20Hz)</span>
          <button id="btn-codex-export-rl" class="btn btn-secondary" type="button" style="padding:7px 14px;font-size:12px;">导出 RL 轨迹 (JSONL)</button>
        </div>
      `;
      recEl.querySelector('#btn-codex-export-rl')?.addEventListener('click', () => {
        state.onExportRlTrajectory?.();
      });
      recEl.querySelectorAll('[data-codex-seed]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sv = Number(btn.dataset.codexSeed);
          state.onSelectCodexSeed?.(sv);
        });
      });
    }
  }

  return {
    spawnTracer, spawnParticles, spawnSmokePuffs, spawnDamagePop, pushKillFeed,
    triggerHitmarker, electrifyPuddle, updateHud, triggerEmpPulse, damageDestructible,
    destroyRelay, triggerExplosion, detonateBarrel, damageEnemy, damageEnemyRiotShield,
    applyDamageToPlayer, openPerkDraft, pickPerk, updatePuddlesAndParticles,
    drawCompass, drawMinimap, drawWorldUiOverlay, clearTransientVfx, warmHudSkia, resetCombatUi, renderArmoryList,
  };
}
