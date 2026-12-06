// Spatialized Web Audio API player for authentic Doom DMX 8-bit PCM sound lumps

export class DoomAudio {
  constructor(wad) {
    this.wad = wad;
    this.ctx = null;
    this.masterGain = null;
    this.buffers = new Map();
    this.enabled = true;
    this._lastPlayTime = new Map();
  }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.42;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setEnabled(flag) {
    this.enabled = flag;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(flag ? 0.42 : 0.0, this.ctx.currentTime, 0.02);
    }
  }

  _decodeDmx(name) {
    if (this.buffers.has(name)) return this.buffers.get(name);
    if (!this.ctx) return null;
    const lump = this.wad.getLump(name);
    if (!lump || lump.size < 24) return null;

    const view = this.wad.view;
    const bytes = this.wad.bytes;
    const base = lump.filepos;
    const format = view.getUint16(base, true);
    const sampleRate = view.getUint16(base + 2, true);
    const totalSamples = view.getUint32(base + 4, true);

    if (format !== 3 || sampleRate < 4000 || sampleRate > 48000 || totalSamples < 32) {
      return null;
    }

    // DMX pads 16 samples at start and 16 at end
    const dataOffset = base + 8 + 16;
    const count = Math.min(totalSamples - 32, lump.size - 24);
    if (count <= 0) return null;

    const audioBuf = this.ctx.createBuffer(1, count, sampleRate);
    const ch = audioBuf.getChannelData(0);
    for (let i = 0; i < count; i++) {
      ch[i] = (bytes[dataOffset + i] - 128) / 128.0;
    }
    this.buffers.set(name, audioBuf);
    return audioBuf;
  }

  play(name, volume = 1.0, pitchJitter = 0.04) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const prev = this._lastPlayTime.get(name) || 0;
    if (now - prev < 0.035) return;
    this._lastPlayTime.set(name, now);

    const buf = this._decodeDmx(name);
    if (!buf) return;

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 1.0 + (Math.random() * 2 - 1) * pitchJitter;

    const gain = this.ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1.5, volume));

    src.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
  }

  play3D(name, worldPos, listenerPos, listenerYaw, volume = 1.0) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    const dx = worldPos[0] - listenerPos[0];
    const dz = worldPos[2] - listenerPos[2];
    const dist = Math.hypot(dx, dz);
    const maxDist = 1400;
    if (dist > maxDist) return;

    const atten = Math.pow(1.0 - dist / maxDist, 1.6);
    const buf = this._decodeDmx(name);
    if (!buf) return;

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.96 + Math.random() * 0.08;

    const gain = this.ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1.2, volume * atten));

    // Compute stereo pan relative to listener right vector: (sin yaw, cos yaw)
    const rx = Math.sin(listenerYaw);
    const rz = Math.cos(listenerYaw);
    const pan = dist > 1 ? Math.max(-1, Math.min(1, (dx * rx + dz * rz) / dist)) : 0;

    if (this.ctx.createStereoPanner) {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;
      src.connect(gain);
      gain.connect(panner);
      panner.connect(this.masterGain);
    } else {
      src.connect(gain);
      gain.connect(this.masterGain);
    }
    src.start(now);
  }
}
