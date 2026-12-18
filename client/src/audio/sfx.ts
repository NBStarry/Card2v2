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

  playWin(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, i) => this.tone(n, 0.24, "triangle", 0.08, i * 0.09));
  }

  playTurn(): void {
    this.tone(660, 0.09, "sine", 0.05, 0, 784);
  }
}

export const sfx = new SoundEngine();
