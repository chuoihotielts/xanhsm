/**
 * Bộ phát âm thanh cảnh báo & giọng nói tiếng Việt tối ưu cho iOS Safari.
 * Cần gọi unlock() trong sự kiện chạm/bấm đầu tiên của người dùng.
 */
export class AudioFeedback {
  constructor() {
    this.ctx = null;
    this.beepEnabled = true;
    this.voiceEnabled = true;
    this.lastVoiceKey = "";
    this.lastVoiceAt = 0;
  }

  unlock() {
    if (typeof window === "undefined") return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx && !this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  setBeepEnabled(enabled) {
    this.beepEnabled = Boolean(enabled);
  }

  setVoiceEnabled(enabled) {
    this.voiceEnabled = Boolean(enabled);
  }

  playBeep(urgent = false) {
    if (!this.beepEnabled) return;
    this.unlock();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const pulses = urgent ? [0, 0.16] : [0];
    const freq = urgent ? 1320 : 880;

    for (const offset of pulses) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = urgent ? "square" : "sine";
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.22, now + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.12);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.13);
    }
  }

  speak(text, dedupKey = text, cooldownMs = 6000) {
    if (!this.voiceEnabled || typeof window === "undefined" || !("speechSynthesis" in window)) {
      return;
    }
    const now = Date.now();
    if (dedupKey === this.lastVoiceKey && now - this.lastVoiceAt < cooldownMs) {
      return;
    }
    this.lastVoiceKey = dedupKey;
    this.lastVoiceAt = now;

    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "vi-VN";
      utter.rate = 1.06;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore synthesis errors
    }
  }
}
