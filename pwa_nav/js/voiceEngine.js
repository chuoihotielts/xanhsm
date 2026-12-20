/**
 * voiceEngine.js — Giọng nói nữ tiếng Việt tối ưu Safari iOS & Android Chrome:
 * - Ưu tiên giọng nữ tự nhiên: Apple "Linh" (Enhanced/Premium), Microsoft "HoaiMy", "Google Tiếng Việt"
 * - Chuông 2 âm sóng sin mềm (không dùng sóng vuông chói tai) trước cảnh báo quan trọng
 * - unlock() bắt buộc gọi trong thao tác chạm đầu tiên trên iOS Safari
 * - Kịch bản đọc chống lặp theo mốc: 300m / 100m / 25m, camera 250m, quá tốc độ 15s cooldown, lệch tuyến, tới nơi
 */

const VOICE_URI_KEY = "exact_voice_uri";
const VOICE_RATE_KEY = "exact_voice_rate";

const FEMALE_PRIORITY = [
  "linh (enhanced)",
  "linh (premium)",
  "linh",
  "hoaimy",
  "hoài my",
  "google tiếng việt",
  "google tieng viet",
  "microsoft an",
  "an",
  "mai anh",
  "female",
  "nữ",
];

const MALE_EXCLUDE = ["male", "nam ", "quốc", "quoc", "minh", "hùng", "hung", "đức", "duc", "namminh"];

const ABBREV_MAP = [
  [/\bTP\s*\.?\s*HCM\b|\bTPHCM\b/gi, "Thành phố Hồ Chí Minh"],
  [/\bQL\s*\.?\s*(\d+[A-Za-z]?)/gi, "Quốc lộ $1"],
  [/\bTL\s*\.?\s*(\d+[A-Za-z]?)/gi, "Tỉnh lộ $1"],
  [/\bXLHN\b/gi, "Xa lộ Hà Nội"],
  [/\bCMT8\b/gi, "Cách Mạng Tháng Tám"],
  [/\bXVNT\b/gi, "Xô Viết Nghệ Tĩnh"],
  [/\bNKKN\b/gi, "Nam Kỳ Khởi Nghĩa"],
  [/\bĐ\.\s*/g, "Đường "],
  [/\bP\.\s*/g, "Phường "],
  [/\bQ\.\s*(\d+)/gi, "Quận $1"],
  [/\bkm\/h\b/gi, "ki-lô-mét trên giờ"],
];

function normalizeVietnameseSpeech(text) {
  let out = String(text || "").trim();
  for (const [re, rep] of ABBREV_MAP) {
    out = out.replace(re, rep);
  }
  return out.replace(/\s+/g, " ").trim();
}

export class VoiceEngine {
  constructor() {
    this.audioCtx = null;
    this.enabled = true;
    this.chimeEnabled = true;
    this.selectedVoiceUri =
      (typeof localStorage !== "undefined" && localStorage.getItem(VOICE_URI_KEY)) || "";
    this.rate =
      Number((typeof localStorage !== "undefined" && localStorage.getItem(VOICE_RATE_KEY)) || 1.0) ||
      1.0;
    this.pitch = 1.05;
    this.volume = 1.0;
    this.voices = [];
    this.unlocked = false;

    // Cờ chống lặp câu
    this.announcedTurns = new Set();
    this.announcedCams = new Set();
    this.lastOverspeedSpeakMs = 0;
    this.lastOffRouteSpeakMs = 0;
    this.lastChimeMs = 0;

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      this.refreshVoices();
      window.speechSynthesis.addEventListener?.("voiceschanged", () => this.refreshVoices());
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && "speechSynthesis" in window) {
          try {
            window.speechSynthesis.resume();
          } catch {
            // Ignore
          }
        }
      });
    }
  }

  refreshVoices() {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
    const all = window.speechSynthesis.getVoices() || [];
    this.voices = all.filter((v) => /^vi\b/i.test(v.lang || "") || /viet/i.test(v.name || ""));
    return this.voices;
  }

  getVietnameseVoices() {
    if (!this.voices.length) this.refreshVoices();
    return this.voices;
  }

  pickBestFemaleVoice() {
    const list = this.getVietnameseVoices();
    if (!list.length) return null;

    if (this.selectedVoiceUri) {
      const exact = list.find((v) => v.voiceURI === this.selectedVoiceUri);
      if (exact) return exact;
    }

    const scoreVoice = (v) => {
      const name = String(v.name || "").toLowerCase();
      if (MALE_EXCLUDE.some((m) => name.includes(m))) return -100;
      let score = v.localService ? 10 : 0;
      for (let i = 0; i < FEMALE_PRIORITY.length; i++) {
        if (name.includes(FEMALE_PRIORITY[i])) {
          score += 100 - i * 5;
          break;
        }
      }
      if (/^vi-vn$/i.test(v.lang || "")) score += 15;
      return score;
    };

    const sorted = [...list].sort((a, b) => scoreVoice(b) - scoreVoice(a));
    return sorted[0] || null;
  }

  setVoiceUri(uri) {
    this.selectedVoiceUri = uri || "";
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(VOICE_URI_KEY, this.selectedVoiceUri);
    }
  }

  setRate(rate) {
    this.rate = Math.max(0.85, Math.min(1.15, Number(rate) || 1.0));
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(VOICE_RATE_KEY, String(this.rate));
    }
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled && typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }

  setChimeEnabled(enabled) {
    this.chimeEnabled = Boolean(enabled);
  }

  resetTripFlags() {
    this.announcedTurns.clear();
    this.announcedCams.clear();
    this.lastOverspeedSpeakMs = 0;
    this.lastOffRouteSpeakMs = 0;
  }

  /**
   * Mở khóa AudioContext & speechSynthesis ngay trong event chạm/click của người dùng (bắt buộc trên iOS Safari).
   */
  unlock() {
    if (typeof window === "undefined") return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx && !this.audioCtx) {
      this.audioCtx = new AudioCtx();
    }
    if (this.audioCtx && this.audioCtx.state === "suspended") {
      this.audioCtx.resume().catch(() => {});
    }
    if (!this.unlocked && "speechSynthesis" in window) {
      this.unlocked = true;
      try {
        window.speechSynthesis.cancel();
        const warm = new SpeechSynthesisUtterance(" ");
        warm.lang = "vi-VN";
        warm.volume = 0;
        window.speechSynthesis.speak(warm);
      } catch {
        // Ignore
      }
      this.refreshVoices();
    }
  }

  /**
   * Chuông 2 âm sóng sine dịu tai (thay thế hoàn toàn tiếng bíp vuông chói tai).
   */
  playChime(urgent = false) {
    if (!this.enabled || !this.chimeEnabled) return;
    const nowMs = Date.now();
    if (nowMs - this.lastChimeMs < 2500) return;
    this.lastChimeMs = nowMs;

    this.unlock();
    if (!this.audioCtx) return;

    const now = this.audioCtx.currentTime;
    const notes = urgent ? [698.46, 932.33] : [587.33, 783.99]; // F5->Bb5 hoặc D5->G5 mềm
    notes.forEach((freq, idx) => {
      const start = now + idx * 0.13;
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(urgent ? 0.16 : 0.11, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.19);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(start);
      osc.stop(start + 0.21);
    });
  }

  speak(rawText, { urgent = false, withChime = false } = {}) {
    if (!this.enabled || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const text = normalizeVietnameseSpeech(rawText);
    if (!text) return;

    if (withChime) this.playChime(urgent);

    try {
      if (urgent) {
        window.speechSynthesis.cancel();
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "vi-VN";
      const voice = this.pickBestFemaleVoice();
      if (voice) utter.voice = voice;
      utter.rate = this.rate;
      utter.pitch = this.pitch;
      utter.volume = this.volume;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore synthesis failure on locked devices
    }
  }

  testFemaleVoice() {
    this.unlock();
    this.speak(
      "Xin chào tài xế Xanh S M. Phía trước 250 mét có camera phạt nguội, tốc độ tối đa 50 ki-lô-mét trên giờ.",
      { urgent: true, withChime: true }
    );
  }

  announceTurnMilestone(stepKey, turnType, distM, streetName) {
    const dirLabel =
      turnType === 1
        ? "rẽ trái"
        : turnType === 2
          ? "rẽ phải"
          : turnType === 3
            ? "quay đầu"
            : turnType === 4
              ? "tới điểm đến"
              : "đi thẳng";

    if (turnType === 0 || turnType === 4) return;
    const cleanStreet = streetName ? streetName.trim() : "";

    if (distM <= 35 && !this.announcedTurns.has(`${stepKey}:25`)) {
      this.announcedTurns.add(`${stepKey}:25`);
      this.announcedTurns.add(`${stepKey}:100`);
      this.announcedTurns.add(`${stepKey}:300`);
      this.speak(`Rẽ ${dirLabel.replace(/^rẽ\s+/, "")} ngay bây giờ.`, { withChime: false });
    } else if (distM <= 115 && distM > 35 && !this.announcedTurns.has(`${stepKey}:100`)) {
      this.announcedTurns.add(`${stepKey}:100`);
      this.announcedTurns.add(`${stepKey}:300`);
      this.speak(`Còn 100 mét, ${dirLabel}.`, { withChime: false });
    } else if (distM <= 320 && distM > 115 && !this.announcedTurns.has(`${stepKey}:300`)) {
      this.announcedTurns.add(`${stepKey}:300`);
      const target = cleanStreet ? ` vào ${cleanStreet}` : "";
      this.speak(`Còn 300 mét, chuẩn bị ${dirLabel}${target}.`, { withChime: false });
    }
  }

  announceCamera(camKey, kind, speedLimitKmh) {
    if (this.announcedCams.has(camKey)) return;
    this.announcedCams.add(camKey);
    if (kind === 2) {
      this.speak("Phía trước 250 mét có camera vượt đèn đỏ.", { urgent: true, withChime: true });
    } else if (kind === 1) {
      this.speak(
        `Phía trước 250 mét có camera phạt nguội, tốc độ tối đa ${speedLimitKmh} ki-lô-mét trên giờ.`,
        { urgent: true, withChime: true }
      );
    }
  }

  announceOverspeed(nowMs = Date.now()) {
    if (nowMs - this.lastOverspeedSpeakMs < 15000) return;
    this.lastOverspeedSpeakMs = nowMs;
    this.speak("Bạn đang vượt quá tốc độ cho phép.", { urgent: true, withChime: true });
  }

  announceOffRoute(nowMs = Date.now()) {
    if (nowMs - this.lastOffRouteSpeakMs < 15000) return;
    this.lastOffRouteSpeakMs = nowMs;
    this.speak("Bạn đã đi lệch tuyến, đang tính lại đường.", { urgent: true, withChime: true });
  }

  announceArrived() {
    this.speak("Bạn đã đến điểm đến.", { urgent: true, withChime: true });
  }
}
