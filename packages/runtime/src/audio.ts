// Audio engine (M31): buses (master/music/sfx/voice), 3D positional sources,
// convolver reverb send. Context is injectable so logic is testable headless;
// real playback runs on WebAudio in the browser/player.
export type BusName = 'master' | 'music' | 'sfx' | 'voice';

export interface AudioSourceHandle {
  id: string;
  stop(): void;
  setVolume(v: number): void;
  setPosition(x: number, y: number, z: number): void;
}

interface BusNodes {
  gain: GainNode;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private buses = new Map<BusName, BusNodes>();
  private sources = new Map<string, { source: AudioBufferSourceNode; gain: GainNode; panner: PannerNode | null }>();
  private volumes: Record<BusName, number> = { master: 1, music: 0.8, sfx: 1, voice: 1 };
  private reverb: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;
  private counter = 0;

  /** Must be called from a user gesture in browsers. */
  init(ctx?: AudioContext): void {
    this.ctx = ctx ?? new AudioContext();
    const master = this.ctx.createGain();
    master.gain.value = this.volumes.master;
    master.connect(this.ctx.destination);
    this.buses.set('master', { gain: master });
    for (const name of ['music', 'sfx', 'voice'] as BusName[]) {
      const g = this.ctx.createGain();
      g.gain.value = this.volumes[name];
      g.connect(master);
      this.buses.set(name, { gain: g });
    }
    // Reverb: generated impulse (exponentially decaying noise)
    this.reverb = this.ctx.createConvolver();
    this.reverb.buffer = this.makeImpulse(1.8, 2.5);
    this.reverbSend = this.ctx.createGain();
    this.reverbSend.gain.value = 0.25;
    this.reverbSend.connect(this.reverb);
    this.reverb.connect(master);
  }

  private makeImpulse(durationSec: number, decay: number): AudioBuffer {
    const ctx = this.ctx!;
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * durationSec);
    const buffer = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
    }
    return buffer;
  }

  setBusVolume(bus: BusName, volume: number): void {
    this.volumes[bus] = Math.max(0, Math.min(1, volume));
    const node = this.buses.get(bus);
    if (node && this.ctx) node.gain.gain.setValueAtTime(this.volumes[bus], this.ctx.currentTime);
  }

  getBusVolume(bus: BusName): number {
    return this.volumes[bus];
  }

  async decode(bytes: Uint8Array): Promise<AudioBuffer> {
    if (!this.ctx) throw new Error('AudioEngine not initialized');
    return this.ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  }

  play(
    buffer: AudioBuffer,
    opts: { bus?: BusName; volume?: number; loop?: boolean; position?: { x: number; y: number; z: number }; reverb?: number } = {},
  ): AudioSourceHandle {
    if (!this.ctx) throw new Error('AudioEngine not initialized');
    const ctx = this.ctx;
    const id = `src-${++this.counter}`;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = opts.loop ?? false;
    const gain = ctx.createGain();
    gain.gain.value = opts.volume ?? 1;
    let panner: PannerNode | null = null;
    if (opts.position) {
      panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 1;
      panner.maxDistance = 60;
      panner.positionX.value = opts.position.x;
      panner.positionY.value = opts.position.y;
      panner.positionZ.value = opts.position.z;
      source.connect(gain).connect(panner).connect(this.buses.get(opts.bus ?? 'sfx')!.gain);
    } else {
      source.connect(gain).connect(this.buses.get(opts.bus ?? 'sfx')!.gain);
    }
    if (opts.reverb && this.reverbSend) {
      const send = ctx.createGain();
      send.gain.value = opts.reverb;
      gain.connect(send).connect(this.reverbSend);
    }
    this.sources.set(id, { source, gain, panner });
    source.onended = () => this.sources.delete(id);
    source.start();
    return {
      id,
      stop: () => { try { source.stop(); } catch { /* already stopped */ } this.sources.delete(id); },
      setVolume: (v) => { gain.gain.value = v; },
      setPosition: (x, y, z) => {
        if (panner) { panner.positionX.value = x; panner.positionY.value = y; panner.positionZ.value = z; }
      },
    };
  }

  /**
   * Procedural UI/game blip (M6): short oscillator tone per event name so
   * gameplay feedback is audible without audio assets. No-op without a
   * live context (headless). Returns true when a tone was scheduled.
   */
  playBlip(name: string): boolean {
    if (!this.ctx) return false;
    const freqs: Record<string, [number, number]> = {
      pickup: [880, 1320],
      questComplete: [660, 990],
      trigger: [520, 780],
      interact: [440, 550],
      talk: [392, 494],
    };
    const [f0, f1] = freqs[name] ?? [440, 440];
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f1, t + 0.12);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    osc.connect(gain).connect(this.buses.get('sfx')!.gain);
    osc.start(t);
    osc.stop(t + 0.25);
    return true;
  }

  setListenerPosition(x: number, y: number, z: number): void {
    if (!this.ctx) return;
    const l = this.ctx.listener;
    l.positionX.value = x;
    l.positionY.value = y;
    l.positionZ.value = z;
  }

  activeSources(): number {
    return this.sources.size;
  }

  stopAll(): void {
    for (const s of this.sources.values()) {
      try { s.source.stop(); } catch { /* noop */ }
    }
    this.sources.clear();
  }
}
