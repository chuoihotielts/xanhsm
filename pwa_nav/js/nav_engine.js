/**
 * nav_engine.js — Điều phối dẫn đường xe máy thực chiến TP.HCM:
 * - GPS thật watchPosition (highAccuracy, maxAge 1s, timeout 10s) qua GpsFilter (chống nhảy & khóa đèn đỏ)
 * - Chế độ Chạy thử (Sim Mode) hỗ trợ tốc độ 1x / 2x / 5x & giả lập vượt tốc / lệch tuyến
 * - Đọc giọng nữ tiếng Việt đúng mốc: 300m / 100m / 25m, camera 250m, quá tốc độ 15s, lệch tuyến, tới nơi
 * - Auto-Zoom: gần ngã rẽ < 150m zoom 17, chạy nhanh zoom 15
 * - Lệch tuyến > 45m quá 3 giây -> tự reroute (debounce 12s)
 */
import { calcBearingDeg, fastDistM } from "./alerts_engine.js";
import { GpsFilter } from "./gps_filter.js";
import { buildHlp1Packet, formatHlp1Line } from "./hlp1_bridge.js";
import { HCMC_DEFAULT_ORIGIN, stripVietnameseAccents } from "./routing.js";
import { encodeRte1 } from "./rte1_encoder.js";

const OFF_ROUTE_HOLD_MS = 3000;
const REROUTE_DEBOUNCE_MS = 15000;
const AUTOZOOM_MANUAL_MS = 25000;
const REVERSE_MIN_DIST_M = 80;
const REVERSE_MIN_INTERVAL_MS = 15000;

export class NavEngine {
  constructor({ alertsEngine, wsClient, hlpBridge, voice, onStateUpdate, onAutoZoom, onOffRoute, onReverseCheck, onError }) {
    this.alertsEngine = alertsEngine;
    this.wsClient = wsClient;
    this.hlpBridge = hlpBridge || null;
    this.hlpWsMirror = true;
    this.voice = voice;
    this.onStateUpdate = onStateUpdate || (() => {});
    this.onAutoZoom = onAutoZoom || (() => {});
    this.onOffRoute = onOffRoute || (() => {});
    this.onReverseCheck = onReverseCheck || (() => {});
    this.onError = onError || (() => {});

    this.gpsFilter = new GpsFilter();
    this.mode = "idle"; // idle | gps | sim
    this.route = null;
    this.routeCumM = [];
    this.routeMeta = { destName: "", crc32: 0, crcHex: "", sizeBytes: 0, rte1Bytes: null, rte1Base64: "" };

    this.simBaseSpeedKmh = 40;
    this.simMultiplier = 1; // 1 | 2 | 5
    this.simOverspeed = false;
    this.offRouteThresholdM = 40;
    this.autoZoomEnabled = true;

    this.reverseStreetName = "";
    this.lastReversePos = null;
    this.lastReverseMs = 0;

    this.pose = {
      lat: HCMC_DEFAULT_ORIGIN.lat,
      lon: HCMC_DEFAULT_ORIGIN.lon,
      speedKmh: 0,
      heading: 0,
      accuracy: 25,
      hasRealGps: false,
    };

    this.simState = {
      segIdx: 0,
      segProgressM: 0,
      tickTimer: null,
      lastTickMs: 0,
      testOffRouteUntilMs: 0,
    };

    this.snapSeg = 0;
    this.offSinceMs = 0;
    this.lastRerouteMs = 0;
    this.manualZoomUntilMs = 0;
    this.lastAutoZoom = 15;
    this.gpsWatchId = null;
  }

  setSimMultiplier(mult) {
    this.simMultiplier = mult === 5 ? 5 : mult === 2 ? 2 : 1;
  }

  setSimOverspeed(enable) {
    this.simOverspeed = Boolean(enable);
  }

  setOffRouteThreshold(m) {
    this.offRouteThresholdM = Math.max(20, Math.min(80, Number(m) || 40));
  }

  setReverseStreetName(name) {
    this.reverseStreetName = String(name || "").trim();
  }

  notifyManualZoom() {
    this.manualZoomUntilMs = Date.now() + AUTOZOOM_MANUAL_MS;
  }

  setRoute(route, destName = "") {
    this.route = route;
    this.snapSeg = 0;
    this.offSinceMs = 0;
    this.routeCumM = [];
    this.voice?.resetTripFlags?.();

    if (route?.coords?.length) {
      let acc = 0;
      this.routeCumM.push(0);
      for (let i = 1; i < route.coords.length; i++) {
        acc += fastDistM(
          route.coords[i - 1][0],
          route.coords[i - 1][1],
          route.coords[i][0],
          route.coords[i][1]
        );
        this.routeCumM.push(acc);
      }

      if (this.mode !== "gps") {
        this.pose.lat = route.coords[0][0];
        this.pose.lon = route.coords[0][1];
        if (route.coords.length > 1) {
          this.pose.heading = calcBearingDeg(
            route.coords[0][0],
            route.coords[0][1],
            route.coords[1][0],
            route.coords[1][1]
          );
        }
      }

      try {
        const rte1 = encodeRte1(route);
        this.routeMeta = {
          destName,
          crc32: rte1.crc32,
          crcHex: rte1.crcHex,
          sizeBytes: rte1.sizeBytes,
          rte1Bytes: rte1.bytes,
          rte1Base64: rte1.base64,
        };
      } catch {
        this.routeMeta = { destName, crc32: 0, crcHex: "", sizeBytes: 0, rte1Bytes: null, rte1Base64: "" };
      }
    }
  }

  pushRte1OverWs() {
    if (!this.routeMeta?.rte1Base64) return false;
    return this.wsClient.sendTelemetry({
      type: "rte1_upload",
      crc32: this.routeMeta.crc32,
      crc_hex: this.routeMeta.crcHex,
      size_bytes: this.routeMeta.sizeBytes,
      dest_name: stripVietnameseAccents(this.routeMeta.destName),
      base64: this.routeMeta.rte1Base64,
    });
  }

  triggerTestOffRoute(durationMs = 5000) {
    if (this.mode !== "sim" || !this.route) {
      this.onError("Hãy bật Chạy thử (Sim) trước khi kiểm thử lệch tuyến.");
      return false;
    }
    this.simState.testOffRouteUntilMs = Date.now() + durationMs;
    this.offSinceMs = Date.now() - OFF_ROUTE_HOLD_MS - 100;
    this.voice?.announceOffRoute?.(Date.now());
    this.emitFrame();
    return true;
  }

  locateOnce() {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      this.onError("Trình duyệt không hỗ trợ định vị GPS.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const filtered = this.gpsFilter.push({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          speedMps: pos.coords.speed,
          headingDeg: pos.coords.heading,
          timeMs: Date.now(),
        });
        this.pose = { ...filtered, hasRealGps: true };
        this.emitFrame();
      },
      (err) => {
        this.onError(`Không lấy được GPS (${err.message}). Hãy bật Định vị cho Safari.`);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 2000 }
    );
  }

  startGps() {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      this.onError("Thiết bị không hỗ trợ định vị GPS.");
      return false;
    }
    if (
      typeof window !== "undefined" &&
      !window.isSecureContext &&
      location.hostname !== "localhost" &&
      location.hostname !== "127.0.0.1"
    ) {
      this.onError("Safari iOS yêu cầu HTTPS để cấp quyền GPS thật.");
      return false;
    }

    this.stop(false);
    this.mode = "gps";
    this.alertsEngine.resetState();
    this.voice?.resetTripFlags?.();
    this.gpsFilter.reset();
    this.snapSeg = 0;
    this.offSinceMs = 0;
    this.wsClient.keepScreenAwake();
    this.pushRte1OverWs();

    this.gpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const filtered = this.gpsFilter.push({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          speedMps: pos.coords.speed,
          headingDeg: pos.coords.heading,
          timeMs: Date.now(),
        });
        this.pose = { ...filtered, hasRealGps: true };
        this.emitFrame();
      },
      (err) => {
        this.onError(`Lỗi GPS (${err.code}): ${err.message}`);
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 }
    );

    this.emitFrame();
    return true;
  }

  startSim() {
    if (!this.route || !this.route.coords || this.route.coords.length < 2) {
      this.onError("Hãy chọn điểm đến trước khi chạy thử tuyến.");
      return false;
    }
    this.stop(false);
    this.mode = "sim";
    this.alertsEngine.resetState();
    this.voice?.resetTripFlags?.();
    this.simState.segIdx = 0;
    this.simState.segProgressM = 0;
    this.simState.testOffRouteUntilMs = 0;
    this.simState.lastTickMs = performance.now();
    this.snapSeg = 0;
    this.offSinceMs = 0;
    this.wsClient.keepScreenAwake();

    this.pose.lat = this.route.coords[0][0];
    this.pose.lon = this.route.coords[0][1];
    this.pose.accuracy = 8;
    this.pose.speedKmh = this.simOverspeed ? 62 : this.simBaseSpeedKmh;

    this.pushRte1OverWs();
    this.emitFrame();
    this.simState.tickTimer = setInterval(() => this.stepSim(), 150);
    return true;
  }

  stepSim() {
    if (this.mode !== "sim" || !this.route) return;
    const now = performance.now();
    const dtSec = Math.min(0.4, Math.max(0.05, (now - this.simState.lastTickMs) / 1000));
    this.simState.lastTickMs = now;

    const displayedSpeed = this.simOverspeed ? 62 : this.simBaseSpeedKmh;
    let moveM = ((displayedSpeed * this.simMultiplier) / 3.6) * dtSec;
    this.pose.speedKmh = displayedSpeed;

    const coords = this.route.coords;
    while (moveM > 0 && this.simState.segIdx < coords.length - 1) {
      const a = coords[this.simState.segIdx];
      const b = coords[this.simState.segIdx + 1];
      const segLen = Math.max(0.5, fastDistM(a[0], a[1], b[0], b[1]));
      const remainInSeg = segLen - this.simState.segProgressM;

      if (moveM < remainInSeg) {
        this.simState.segProgressM += moveM;
        moveM = 0;
      } else {
        moveM -= remainInSeg;
        this.simState.segIdx++;
        this.simState.segProgressM = 0;
      }

      if (this.simState.segIdx < coords.length - 1) {
        const p1 = coords[this.simState.segIdx];
        const p2 = coords[this.simState.segIdx + 1];
        const len = Math.max(0.5, fastDistM(p1[0], p1[1], p2[0], p2[1]));
        const t = Math.min(1, this.simState.segProgressM / len);
        let lat = p1[0] + (p2[0] - p1[0]) * t;
        let lon = p1[1] + (p2[1] - p1[1]) * t;
        const heading = calcBearingDeg(p1[0], p1[1], p2[0], p2[1]);

        if (Date.now() < this.simState.testOffRouteUntilMs) {
          const perpRad = ((heading + 90) * Math.PI) / 180;
          lat += (85 * Math.cos(perpRad)) / 111320;
          lon += (85 * Math.sin(perpRad)) / (111320 * Math.cos((lat * Math.PI) / 180));
        }
        this.pose.lat = lat;
        this.pose.lon = lon;
        this.pose.heading = heading;
      }
    }

    if (this.simState.segIdx >= coords.length - 1) {
      const last = coords[coords.length - 1];
      this.pose.lat = last[0];
      this.pose.lon = last[1];
      this.pose.speedKmh = 0;
      this.voice?.announceArrived?.();
      this.emitFrame(true);
      this.stop(true);
      return;
    }

    this.emitFrame();
  }

  stop(notify = true) {
    if (this.simState.tickTimer) {
      clearInterval(this.simState.tickTimer);
      this.simState.tickTimer = null;
    }
    if (this.gpsWatchId !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(this.gpsWatchId);
      this.gpsWatchId = null;
    }
    this.mode = "idle";
    this.offSinceMs = 0;
    this.pose.speedKmh = 0;
    if (notify) this.emitFrame();
  }

  snapToRoute(lat, lon) {
    const coords = this.route?.coords;
    if (!coords || coords.length < 2) {
      return { bestDistM: 0, progM: 0, remainM: 0, snappedLat: lat, snappedLon: lon };
    }
    const mLat = 111320.0;
    const mLon = 111320.0 * Math.cos((lat * Math.PI) / 180.0);
    let bestDistM = 1e9;
    let bestI = this.snapSeg;
    let bestT = 0;

    for (let pass = 0; pass < 2 && bestDistM > this.offRouteThresholdM; pass++) {
      const from = pass ? 0 : Math.max(0, this.snapSeg - 1);
      const to = pass ? coords.length - 1 : Math.min(coords.length - 1, this.snapSeg + 30);
      for (let i = from; i < to; i++) {
        const ax = (coords[i][1] - lon) * mLon;
        const ay = (coords[i][0] - lat) * mLat;
        const bx = (coords[i + 1][1] - lon) * mLon;
        const by = (coords[i + 1][0] - lat) * mLat;
        const ex = bx - ax;
        const ey = by - ay;
        const len2 = ex * ex + ey * ey;
        let t = len2 > 0 ? -(ax * ex + ay * ey) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(ax + t * ex, ay + t * ey);
        if (d < bestDistM) {
          bestDistM = d;
          bestI = i;
          bestT = t;
        }
      }
    }

    this.snapSeg = bestI;
    const c0 = this.routeCumM[bestI] || 0;
    const c1 = this.routeCumM[bestI + 1] || c0;
    const totalM = this.routeCumM[this.routeCumM.length - 1] || this.route.distanceM || 0;
    const progM = c0 + bestT * (c1 - c0);
    const pA = coords[bestI];
    const pB = coords[bestI + 1] || pA;
    const snappedLat = pA[0] + (pB[0] - pA[0]) * bestT;
    const snappedLon = pA[1] + (pB[1] - pA[1]) * bestT;
    return { bestDistM, progM, remainM: Math.max(0, totalM - progM), snappedLat, snappedLon };
  }

  evaluateAutoZoom(turnDistM, nowMs) {
    if (!this.autoZoomEnabled || this.mode === "idle" || nowMs < this.manualZoomUntilMs) return;
    let targetZoom = 16.4;
    if (turnDistM > 0 && turnDistM <= 150) targetZoom = 17.5;
    else if (this.pose.speedKmh > 48 && turnDistM > 300) targetZoom = 15.2;
    if (Math.abs(targetZoom - this.lastAutoZoom) > 0.1) {
      this.lastAutoZoom = targetZoom;
      this.onAutoZoom(targetZoom);
    }
  }

  emitFrame(arrived = false) {
    const nowMs = Date.now();
    const hasRoute = Boolean(this.route?.coords?.length >= 2);

    let nav = {
      turnType: 0,
      turnDistM: 0,
      turnStreet: "",
      currentStreet: "TP. Hồ Chí Minh",
      nextAfterType: -1,
      nextAfterStreet: "",
      remainM: 0,
      etaMin: 0,
      etaClockStr: "--:--",
      offRoute: false,
      offRouteDistM: 0,
      arrived,
    };

    let displayLat = this.pose.lat;
    let displayLon = this.pose.lon;
    let snapped = false;

    if (hasRoute && !arrived) {
      const snap = this.snapToRoute(this.pose.lat, this.pose.lon);
      nav.remainM = Math.round(snap.remainM);
      if (snap.bestDistM <= 35) {
        displayLat = snap.snappedLat;
        displayLon = snap.snappedLon;
        snapped = true;
      }

      if (this.mode !== "idle" && snap.bestDistM > this.offRouteThresholdM) {
        if (!this.offSinceMs) this.offSinceMs = nowMs;
        if (nowMs - this.offSinceMs >= OFF_ROUTE_HOLD_MS) {
          nav.offRoute = true;
          nav.offRouteDistM = Math.round(snap.bestDistM);
          this.voice?.announceOffRoute?.(nowMs);
          if (this.mode === "gps" && nowMs - this.lastRerouteMs >= REROUTE_DEBOUNCE_MS) {
            this.lastRerouteMs = nowMs;
            this.onOffRoute({ ...this.pose, distM: nav.offRouteDistM });
          }
        }
      } else {
        this.offSinceMs = 0;
      }

      const activeSpeed = Math.max(20, this.pose.speedKmh || 30);
      nav.etaMin = Math.max(1, Math.round((nav.remainM / 1000 / activeSpeed) * 60));
      const etaDate = new Date(nowMs + nav.etaMin * 60000);
      nav.etaClockStr = `${String(etaDate.getHours()).padStart(2, "0")}:${String(etaDate.getMinutes()).padStart(2, "0")}`;

      const steps = this.route.steps || [];
      let currIdx = 0;
      let nextIdx = -1;
      for (let i = 0; i < steps.length; i++) {
        const sCum = this.routeCumM[steps[i].coordIdx] || 0;
        if (sCum <= snap.progM + 4) {
          currIdx = i;
        } else if (nextIdx === -1 && steps[i].rte1Kind !== 10) {
          nextIdx = i;
        }
      }
      if (nextIdx === -1) nextIdx = steps.length - 1;
      const currStep = steps[currIdx] || {};
      const nextStep = steps[nextIdx] || currStep;
      const afterStep = nextIdx + 1 < steps.length ? steps[nextIdx + 1] : null;

      nav.turnType = nav.offRoute ? 3 : nextStep.turnType ?? 0;
      nav.turnDistM = Math.max(0, Math.round((this.routeCumM[nextStep.coordIdx] ?? snap.progM) - snap.progM));
      nav.turnStreet = nav.offRoute
        ? `Cách tuyến ${nav.offRouteDistM} m`
        : nextStep.street || nextStep.instruction || "Đi thẳng";
      nav.currentStreet = currStep.street || this.reverseStreetName || "Đang di chuyển";
      if (afterStep && afterStep.turnType !== 0 && afterStep.turnType !== 4 && !nav.offRoute) {
        nav.nextAfterType = afterStep.turnType;
        nav.nextAfterStreet = afterStep.street || "";
      }

      if (this.mode !== "idle" && !nav.offRoute) {
        this.voice?.announceTurnMilestone?.(
          `s-${nextIdx}-${nextStep.coordIdx}`,
          nav.turnType,
          nav.turnDistM,
          nextStep.street || ""
        );
      }

      this.evaluateAutoZoom(nav.turnDistM, nowMs);
    } else if (arrived) {
      nav.turnType = 4;
      nav.turnStreet = "Đã đến điểm đến";
    }

    const alert = this.alertsEngine.evaluate(
      this.pose.lat,
      this.pose.lon,
      this.pose.heading,
      this.pose.speedKmh,
      0,
      nowMs
    );

    if (this.mode !== "idle" || this.alertsEngine.forceTest) {
      if (alert.hasAlert && alert.distM <= 250) {
        this.voice?.announceCamera?.(
          `${alert.kind}-${alert.pointName}`,
          alert.kind,
          alert.speedLimitKmh
        );
      }
      if (alert.overspeed) {
        this.voice?.announceOverspeed?.(nowMs);
      }
    }

    const hlpPacket = buildHlp1Packet({
      navActive: this.mode !== "idle" && !arrived,
      speedKmh: this.pose.speedKmh,
      speedLimitKmh: alert.speedLimitKmh,
      overspeed: alert.overspeed,
      turnType: nav.turnType,
      turnDistM: nav.turnDistM,
      turnStreet: nav.turnStreet,
      etaMin: nav.etaMin,
      remainM: nav.remainM,
      alertKind: alert.hasAlert ? alert.kind : 0,
      alertDistM: alert.hasAlert ? alert.distM : 0,
      tsMs: nowMs,
    });
    const hlpLine = formatHlp1Line(hlpPacket).trim();

    if (this.hlpBridge && (this.mode !== "idle" || this.alertsEngine.forceTest)) {
      this.hlpBridge.sendPacket(hlpPacket);
    }

    if (this.wsClient.isConnected() && (this.mode !== "idle" || this.alertsEngine.forceTest)) {
      this.wsClient.sendTelemetry({
        lat: Number(this.pose.lat.toFixed(6)),
        lon: Number(this.pose.lon.toFixed(6)),
        speed_kmh: Number(this.pose.speedKmh.toFixed(1)),
        heading: Number(this.pose.heading.toFixed(1)),
        turn_type: nav.turnType,
        turn_dist_m: nav.turnDistM,
        turn_street: stripVietnameseAccents(nav.turnStreet).slice(0, 63),
        current_street: stripVietnameseAccents(nav.currentStreet).slice(0, 63),
        remain_m: nav.remainM,
        eta_min: nav.etaMin,
        speed_limit_kmh: alert.speedLimitKmh,
        alert_type: alert.wsAlertType,
        alert_dist_m: alert.distM,
        off_route: nav.offRoute,
        off_route_dist_m: nav.offRouteDistM,
        next_speed_limit_kmh: alert.nextSpeedLimitKmh,
        next_speed_limit_dist_m: alert.nextSpeedLimitDistM,
        hlp1: this.hlpWsMirror ? hlpPacket : undefined,
      });
    }

    // Reverse geocoding throttled (khi có GPS thật và di chuyển >= 80m hoặc >= 15s)
    if (this.pose.hasRealGps && nowMs - this.lastReverseMs >= REVERSE_MIN_INTERVAL_MS) {
      const movedM = this.lastReversePos
        ? fastDistM(this.lastReversePos.lat, this.lastReversePos.lon, this.pose.lat, this.pose.lon)
        : REVERSE_MIN_DIST_M + 1;
      if (movedM >= REVERSE_MIN_DIST_M) {
        this.lastReverseMs = nowMs;
        this.lastReversePos = { lat: this.pose.lat, lon: this.pose.lon };
        this.onReverseCheck({ lat: this.pose.lat, lon: this.pose.lon });
      }
    }

    this.onStateUpdate({
      mode: this.mode,
      pose: { ...this.pose, displayLat, displayLon, snapped },
      nav,
      alert,
      hlpLine,
    });
  }
}
