/**
 * Port chuẩn xác của firmware_c/alerts.c sang ES Module:
 * - Lọc bounding box ~0.003 deg (~330m)
 * - Khoảng cách equirectangular fast_dist_m (< 0.5% sai số ở 250m)
 * - Hình nón phía trước đầu xe <= 55 độ + lọc hướng camera dir_deg để không báo nhầm làn ngược chiều
 * - Hysteresis chống nhấp nháy tốc độ: bật ở > limit + 2 km/h, tắt ở <= limit
 * - Beep cooldown 3000ms khi quá tốc độ hoặc camera < 150m
 */

export const ALERT_NONE = 0;
export const ALERT_SPEED_CAM = 1;
export const ALERT_RED_LIGHT = 2;
export const ALERT_SPEED_LIMIT = 3;

export const MAX_BEARING_DIFF_DEG = 55.0;
export const DEFAULT_RADIUS_M = 250;
export const LOOKAHEAD_LIMIT_RADIUS_M = 600;
export const BEEP_CAMERA_DIST_M = 150;
export const BEEP_COOLDOWN_MS = 3000;

const DEG2RAD = Math.PI / 180.0;
const RAD2DEG = 180.0 / Math.PI;

export function normDeg(deg) {
  const r = deg % 360.0;
  return r < 0.0 ? r + 360.0 : r;
}

export function angleDiffDeg(a, b) {
  return Math.abs((((normDeg(a) - normDeg(b) + 540.0) % 360.0) + 360.0) % 360.0 - 180.0);
}

export function fastDistM(lat1, lon1, lat2, lon2) {
  const midLat = (lat1 + lat2) * 0.5 * DEG2RAD;
  const dlat = (lat2 - lat1) * DEG2RAD;
  const dlon = (lon2 - lon1) * DEG2RAD * Math.cos(midLat);
  return Math.sqrt(dlat * dlat + dlon * dlon) * 6371000.0;
}

export function calcBearingDeg(lat1, lon1, lat2, lon2) {
  const y = Math.sin((lon2 - lon1) * DEG2RAD) * Math.cos(lat2 * DEG2RAD);
  const x =
    Math.cos(lat1 * DEG2RAD) * Math.sin(lat2 * DEG2RAD) -
    Math.sin(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.cos((lon2 - lon1) * DEG2RAD);
  return normDeg(Math.atan2(y, x) * RAD2DEG);
}

export function alertKindToWsString(kind) {
  switch (kind) {
    case ALERT_SPEED_CAM:
      return "camera";
    case ALERT_RED_LIGHT:
      return "red_light";
    case ALERT_SPEED_LIMIT:
      return "speed_zone";
    default:
      return "none";
  }
}

export class AlertsEngine {
  constructor(initialPoints = []) {
    this.basePoints = Array.isArray(initialPoints) ? initialPoints : [];
    this.customPoints = [];
    this.forceTest = false;
    this.prevOverspeed = false;
    this.lastBeepMs = -BEEP_COOLDOWN_MS;
  }

  setBasePoints(points) {
    this.basePoints = Array.isArray(points) ? points : [];
  }

  setCustomPoints(points) {
    this.customPoints = Array.isArray(points) ? points : [];
  }

  getAllPoints() {
    return [...this.basePoints, ...this.customPoints];
  }

  setForceTest(enable) {
    this.forceTest = Boolean(enable);
  }

  resetState() {
    this.prevOverspeed = false;
    this.lastBeepMs = -BEEP_COOLDOWN_MS;
  }

  evaluate(lat, lon, headingDeg, speedKmh, pwaSpeedLimit = 0, nowMs = Date.now()) {
    const out = {
      hasAlert: false,
      kind: ALERT_NONE,
      wsAlertType: "none",
      distM: 0,
      speedLimitKmh: pwaSpeedLimit > 0 ? pwaSpeedLimit : 50,
      nextSpeedLimitKmh: 0,
      nextSpeedLimitDistM: 0,
      overspeed: false,
      beepTrigger: false,
      label: "",
      pointName: "",
    };

    if (this.forceTest) {
      out.hasAlert = true;
      out.kind = ALERT_SPEED_CAM;
      out.wsAlertType = "camera";
      out.distM = 120;
      out.speedLimitKmh = 50;
      out.nextSpeedLimitKmh = 40;
      out.nextSpeedLimitDistM = 350;
      out.overspeed = true;
      out.label = "CAM PHAT NGUOI";
      out.pointName = "Kiểm thử nhanh [C]";
      if (nowMs - this.lastBeepMs >= BEEP_COOLDOWN_MS) {
        out.beepTrigger = true;
        this.lastBeepMs = nowMs;
      }
      return out;
    }

    let bestDist = 1e9;
    let best = null;
    const all = this.getAllPoints();

    for (let i = 0; i < all.length; i++) {
      const pt = all[i];
      const radius = pt.radius_m > 0 ? pt.radius_m : DEFAULT_RADIUS_M;

      if (Math.abs(lat - pt.lat) > 0.003 || Math.abs(lon - pt.lon) > 0.003) continue;

      const dist = fastDistM(lat, lon, pt.lat, pt.lon);
      if (dist > radius) continue;

      const brng = calcBearingDeg(lat, lon, pt.lat, pt.lon);
      if (angleDiffDeg(brng, headingDeg) > MAX_BEARING_DIFF_DEG) continue;

      if (pt.dir_deg >= 0 && angleDiffDeg(pt.dir_deg, headingDeg) > MAX_BEARING_DIFF_DEG) {
        continue;
      }

      if (dist < bestDist) {
        bestDist = dist;
        best = pt;
      }
    }

    if (best) {
      out.hasAlert = true;
      out.kind = Number(best.kind) || ALERT_NONE;
      out.wsAlertType = alertKindToWsString(out.kind);
      out.distM = Math.round(bestDist);
      out.pointName = best.name || best.road || "";
      if (best.speed_limit > 0) {
        out.speedLimitKmh = Number(best.speed_limit);
      }
      switch (out.kind) {
        case ALERT_SPEED_CAM:
          out.label = "CAM PHAT NGUOI";
          break;
        case ALERT_RED_LIGHT:
          out.label = "DEN DO";
          break;
        case ALERT_SPEED_LIMIT:
          out.label = "GIOI HAN TOC DO";
          break;
        default:
          break;
      }
    }

    // Biển tốc độ kép (Waze Mod): tìm biển giới hạn tốc độ khác phía trước <= 600 m
    let bestNextDist = 1e9;
    let bestNextLimit = 0;
    for (let i = 0; i < all.length; i++) {
      const pt = all[i];
      if (!pt.speed_limit || pt.speed_limit === out.speedLimitKmh) continue;
      if (Math.abs(lat - pt.lat) > 0.006 || Math.abs(lon - pt.lon) > 0.006) continue;

      const dist = fastDistM(lat, lon, pt.lat, pt.lon);
      if (dist > LOOKAHEAD_LIMIT_RADIUS_M || (best && dist <= bestDist + 20)) continue;

      const brng = calcBearingDeg(lat, lon, pt.lat, pt.lon);
      if (angleDiffDeg(brng, headingDeg) > MAX_BEARING_DIFF_DEG) continue;
      if (pt.dir_deg >= 0 && angleDiffDeg(pt.dir_deg, headingDeg) > MAX_BEARING_DIFF_DEG) continue;

      if (dist < bestNextDist) {
        bestNextDist = dist;
        bestNextLimit = Number(pt.speed_limit);
      }
    }
    if (bestNextLimit > 0) {
      out.nextSpeedLimitKmh = bestNextLimit;
      out.nextSpeedLimitDistM = Math.round(bestNextDist);
    }

    if (!this.prevOverspeed && speedKmh > out.speedLimitKmh + 2) {
      this.prevOverspeed = true;
    } else if (this.prevOverspeed && speedKmh <= out.speedLimitKmh) {
      this.prevOverspeed = false;
    }
    out.overspeed = this.prevOverspeed;

    const dangerClose = out.hasAlert && out.kind === ALERT_SPEED_CAM && out.distM <= BEEP_CAMERA_DIST_M;
    if ((out.overspeed || dangerClose) && nowMs - this.lastBeepMs >= BEEP_COOLDOWN_MS) {
      out.beepTrigger = true;
      this.lastBeepMs = nowMs;
    }

    return out;
  }
}
