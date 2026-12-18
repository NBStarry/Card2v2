const MUTE_KEY = "card2v2_muted";

class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted: boolean;

  constructor() {
    try {
      this.muted = localStorage.getItem(MUTE_KEY) === "1";
    } catch {
      this.muted = false;
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    try {
      localStorage.setItem(MUTE_KEY, this.muted ? "1" : "0");
    } catch {
      // ignore storage errors
    }
    if (!this.muted) this.playSelect();
    return this.muted;
  }

  private getContext(): AudioContext | null {
    if (this.muted) return null;
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private tone(freq: number, duration: number, type: OscillatorType = "triangle", gainPeak = 0.08, delay = 0, endFreq?: number): void {
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playSelect(): void {
    this.tone(540, 0.055, "sine", 0.045, 0, 680);
  }

  playCard(): void {
    this.tone(240, 0.08, "triangle", 0.09, 0, 150);
    this.tone(420, 0.06, "sine", 0.05, 0.015, 520);
  }

  playPass(): void {
    this.tone(290, 0.11, "sine", 0.045, 0, 210);
  }

  playClashFlip(): void {
    this.tone(360, 0.09, "triangle", 0.07, 0, 480);
    this.tone(520, 0.12, "triangle", 0.07, 0.09, 720);
    this.tone(760, 0.22, "sine", 0.06, 0.18, 880);
  }

  playBomb(): void {
    this.tone(140, 0.34, "sawtooth", 0.12, 0, 38);
    this.tone(220, 0.24, "square", 0.06, 0.03, 55);
    this.tone(660, 0.16, "triangle", 0.06, 0.08, 330);
  }

  playRocket(): void {
    this.tone(180, 0.28, "sawtooth", 0.1, 0, 920);
    this.tone(120, 0.42, "sawtooth", 0.13, 0.16, 36);
    this.tone(880, 0.25, "triangle", 0.07, 0.2, 1320);
  }

  playSupremeRocket(): void {
    this.tone(150, 0.34, "sawtooth", 0.12, 0, 1180);
    this.tone(95, 0.52, "sawtooth", 0.14, 0.14, 32);
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((n, i) =>
      this.tone(n, 0.26, "triangle", 0.07, 0.16 + i * 0.045),
    );
  }

  playStraight(): void {
    const scale = [392, 440, 493.88, 587.33, 659.25, 783.99];
    scale.forEach((n, i) => this.tone(n, 0.12, "triangle", 0.055, i * 0.045));
  }

  playConsecutivePairs(): void {
    const pairs = [440, 523.25, 659.25];
    pairs.forEach((n, i) => {
      this.tone(n, 0.1, "triangle", 0.055, i * 0.09);
      this.tone(n * 1.25, 0.1, "sine", 0.045, i * 0.09 + 0.025);
    });
  }

  playAirplane(): void {
    this.tone(240, 0.55, "sawtooth", 0.055, 0, 620);
    this.tone(360, 0.45, "triangle", 0.05, 0.06, 980);
    this.tone(720, 0.22, "sine", 0.04, 0.32, 420);
  }

  playHeavyCombo(): void {
    this.tone(175, 0.24, "sawtooth", 0.09, 0, 72);
    this.tone(330, 0.18, "triangle", 0.065, 0.05, 440);
    this.tone(554.37, 0.2, "triangle", 0.055, 0.11, 659.25);
  }

  playFourWith(): void {
    this.tone(290, 0.12, "triangle", 0.075, 0, 380);
    this.tone(440, 0.14, "triangle", 0.065, 0.07, 520);
  }

  playKickerCounter(): void {
    this.tone(587.33, 0.1, "triangle", 0.07, 0, 880);
    this.tone(880, 0.18, "sine", 0.065, 0.07, 1174.66);
  }

  playWin(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, i) => this.tone(n, 0.24, "triangle", 0.08, i * 0.09));
  }

  playTurn(): void {
    this.tone(660, 0.09, "sine", 0.05, 0, 784);
  }

  playCountdownTick(urgent = false): void {
    this.tone(urgent ? 880 : 660, 0.055, "sine", urgent ? 0.055 : 0.035, 0, urgent ? 960 : 620);
  }

  playDealTick(step = 0): void {
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const bufferSize = Math.floor(ctx.sampleRate * 0.028);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1400 + (step % 4) * 140, now);
    filter.Q.setValueAtTime(1.8, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.055, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.032);
  }
}

export const sfx = new SoundEngine();
