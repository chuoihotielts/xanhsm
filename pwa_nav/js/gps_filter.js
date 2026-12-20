/**
 * Bộ lọc GPS mượt (EMA kiểu Kalman rút gọn) cho tài xế xe máy TP.HCM:
 * - Loại bỏ điểm nhảy ngoại lệ (teleport khi vào hẻm sâu / gầm cầu)
 * - Khóa đứng khi dừng đèn đỏ (< 3 km/h và dịch chuyển nhỏ)
 * - Làm mượt góc heading theo sin/cos để mũi tên không xoay loạn
 */
import { calcBearingDeg, fastDistM, normDeg } from "./alerts_engine.js";

const MAX_PLAUSIBLE_KMH = 115;
const STATIONARY_KMH = 3;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export class GpsFilter {
  constructor() {
    this.reset();
  }

  reset() {
    this.last = null;
    this.lastTimeMs = 0;
  }

  push({ lat, lon, accuracy = 20, speedMps = null, headingDeg = null, timeMs = Date.now() }) {
    const acc = Math.max(4, Math.min(200, Number(accuracy) || 20));
    const speedKmhRaw =
      typeof speedMps === "number" && Number.isFinite(speedMps) && speedMps >= 0
        ? speedMps * 3.6
        : null;

    if (!this.last) {
      this.last = {
        lat,
        lon,
        accuracy: acc,
        speedKmh: speedKmhRaw ?? 0,
        heading: typeof headingDeg === "number" && Number.isFinite(headingDeg) && headingDeg >= 0 ? normDeg(headingDeg) : 0,
      };
      this.lastTimeMs = timeMs;
      return { ...this.last };
    }

    const dtSec = Math.max(0.1, (timeMs - this.lastTimeMs) / 1000);
    const jumpM = fastDistM(this.last.lat, this.last.lon, lat, lon);
    const maxAllowedM = (MAX_PLAUSIBLE_KMH / 3.6) * dtSec + acc * 1.5 + 15;

    // Loại điểm nhảy vô lý
    if (jumpM > maxAllowedM && dtSec < 10) {
      return { ...this.last };
    }

    // Tính tốc độ fallback khi trình duyệt/iOS trả speed === null
    const derivedSpeedKmh = (jumpM / dtSec) * 3.6;
    const estSpeedKmh = speedKmhRaw !== null ? speedKmhRaw : Math.min(95, derivedSpeedKmh);

    // Khóa đứng khi dừng đèn đỏ
    const lockDistM = Math.max(4, acc * 0.55);
    if (estSpeedKmh < STATIONARY_KMH && jumpM < lockDistM) {
      this.last.accuracy = acc;
      this.last.speedKmh = 0;
      this.lastTimeMs = timeMs;
      return { ...this.last };
    }

    // EMA vị trí theo độ tin cậy accuracy
    const alpha = Math.max(0.22, Math.min(0.85, 22 / (acc + 12)));
    const nextLat = this.last.lat + (lat - this.last.lat) * alpha;
    const nextLon = this.last.lon + (lon - this.last.lon) * alpha;

    // Hướng xe: ưu tiên GPS heading nếu chạy >= 5 km/h, else tính bearing từ chuyển động
    let targetHeading = this.last.heading;
    if (typeof headingDeg === "number" && Number.isFinite(headingDeg) && headingDeg >= 0 && estSpeedKmh >= 5) {
      targetHeading = headingDeg;
    } else if (jumpM >= 3.5) {
      targetHeading = calcBearingDeg(this.last.lat, this.last.lon, lat, lon);
    }

    const hAlpha = 0.35;
    const sinAvg =
      Math.sin(this.last.heading * DEG2RAD) * (1 - hAlpha) + Math.sin(targetHeading * DEG2RAD) * hAlpha;
    const cosAvg =
      Math.cos(this.last.heading * DEG2RAD) * (1 - hAlpha) + Math.cos(targetHeading * DEG2RAD) * hAlpha;
    const smoothHeading = normDeg(Math.atan2(sinAvg, cosAvg) * RAD2DEG);

    this.last = {
      lat: nextLat,
      lon: nextLon,
      accuracy: acc,
      speedKmh: this.last.speedKmh * 0.3 + estSpeedKmh * 0.7,
      heading: smoothHeading,
    };
    this.lastTimeMs = timeMs;
    return { ...this.last };
  }
}
