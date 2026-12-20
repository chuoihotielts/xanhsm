/**
 * map_view.js — Bản đồ Vector 3D WebGL (VietMap GL JS v6.0.1 / OpenFreeMap fallback):
 * - Có VietMap API Key: nạp style Vector VietMap Ngày (lm) / Đêm (dm) rõ hẻm & số nhà TP.HCM
 * - Không có Key hoặc lỗi 401/403/423: tự động fallback mượt về OpenFreeMap (liberty / dark)
 * - Camera 3D heading-up mượt (pitch 48°, bearing theo hướng xe, dynamic auto-zoom)
 * - Tôn trọng thứ tự tọa độ [lng, lat] chuẩn GeoJSON / WebGL
 */
import { ALERT_RED_LIGHT, ALERT_SPEED_CAM } from "./alerts_engine.js";
import { markVietMapTilemapDegraded, resolveMapStyleUrl } from "./vietmap_api.js";

const EMPTY_FC = { type: "FeatureCollection", features: [] };

function makeAccuracyPolygon(lat, lon, radiusM) {
  const steps = 24;
  const coords = [];
  const dLat = radiusM / 111320;
  const dLon = radiusM / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    coords.push([lon + Math.cos(a) * dLon, lat + Math.sin(a) * dLat]);
  }
  return {
    type: "FeatureCollection",
    features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [coords] }, properties: {} }],
  };
}

export class MapView {
  constructor(containerId, onFallbackNotice, onManualZoom, onFollowChange, onProviderChange, onEvNavigate) {
    this.containerId = containerId;
    this.onFallbackNotice = onFallbackNotice || (() => {});
    this.onManualZoom = onManualZoom || (() => {});
    this.onFollowChange = onFollowChange || (() => {});
    this.onProviderChange = onProviderChange || (() => {});
    this.onEvNavigate = onEvNavigate || (() => {});

    this.map = null;
    this.styleReady = false;
    this.activeProvider = "openfreemap";
    this.activeStyleUrl = "";
    this.currentTheme = "dark";
    this.currentApiKey = "";
    this.drivingMode = false;
    this.followMode = true;
    this.targetZoom = 16;

    this.bikeMarker = null;
    this.bikePuckEl = null;
    this.destMarker = null;
    this.popup = null;

    // Dữ liệu cache để tự vẽ lại khi đổi style Ngày/Đêm hoặc fallback
    this.cachedAlerts = [];
    this.cachedOneway = [];
    this.cachedEvStations = [];
    this.cachedEvCategory = "";
    this.onewayVisible = true;
    this.cachedRoute = null;
    this.cachedDestLabel = "";
    this.lastPose = { lat: 10.7721, lon: 106.6983, heading: 0, accuracy: 25 };

    this.programmaticMove = false;
    this.programmaticZoom = false;
    this.fallbackInProgress = false;
  }

  getGl() {
    if (typeof window === "undefined") return null;
    return window.vietmapgl || window.maplibregl || null;
  }

  init(centerLat = 10.7721, centerLon = 106.6983, initialTheme = "dark", apiKey = "") {
    const gl = this.getGl();
    if (!gl || !gl.Map) {
      this.onFallbackNotice(
        "Không tải được bản đồ Vector WebGL (kiểm tra mạng). Tốc độ, cảnh báo phạt nguội và giọng nói vẫn chạy bình thường."
      );
      return false;
    }

    this.lastPose.lat = centerLat;
    this.lastPose.lon = centerLon;
    this.currentTheme = initialTheme === "day" ? "day" : "dark";
    this.currentApiKey = String(apiKey || "").trim();

    const styleChoice = resolveMapStyleUrl(this.currentTheme, this.currentApiKey);
    this.activeProvider = styleChoice.provider;
    this.activeStyleUrl = styleChoice.url;
    this.onProviderChange(this.activeProvider);

    this.map = new gl.Map({
      container: this.containerId,
      style: styleChoice.url,
      center: [centerLon, centerLat],
      zoom: 15,
      pitch: 0,
      bearing: 0,
      attributionControl: true,
    });

    this.map.on("style.load", () => {
      this.styleReady = true;
      this.ensureDataLayers();
      this.syncAllOverlays();
    });

    // Dự phòng cho trường hợp VietMap GL JS / MapLibre đổi style mà missed event style.load
    this.map.on("styledata", () => {
      if (this.map && this.map.isStyleLoaded() && !this.map.getSource("exact-route")) {
        this.styleReady = true;
        this.ensureDataLayers();
        this.syncAllOverlays();
      }
    });

    this.map.on("error", (evt) => {
      const msg = String(evt?.error?.message || evt?.message || "");
      const status = Number(evt?.error?.status || evt?.status || 0);
      const isVietMapErr =
        this.activeProvider === "vietmap" &&
        (status === 401 ||
          status === 403 ||
          status === 423 ||
          /401|403|423|apikey|unauthorized|forbidden|failed to fetch|style\.json/i.test(msg));

      if (isVietMapErr && !this.fallbackInProgress) {
        this.fallbackInProgress = true;
        markVietMapTilemapDegraded(status ? `HTTP ${status}` : "Lỗi tải style VietMap");
        this.onFallbackNotice(
          "Không nạp được bản đồ VietMap (kiểm tra Key / Referer / quota). Đã tự chuyển sang OpenFreeMap miễn phí."
        );
        this.applyStyle(this.currentTheme, "");
        setTimeout(() => {
          this.fallbackInProgress = false;
        }, 1200);
      }
    });

    this.map.on("dragstart", () => {
      if (!this.programmaticMove) {
        this.followMode = false;
        this.onFollowChange(false);
      }
    });

    this.map.on("zoomend", () => {
      if (!this.programmaticZoom && this.map) {
        this.targetZoom = this.map.getZoom();
        this.onManualZoom(this.targetZoom);
      }
      this.programmaticZoom = false;
    });

    // Vehicle Arrow Puck (DOM marker sắc nét, xoay mượt)
    const wrap = document.createElement("div");
    wrap.className = "bike-marker-wrap";
    wrap.innerHTML =
      '<div class="bike-puck" aria-hidden="true">' +
      '<svg viewBox="0 0 40 40" width="40" height="40">' +
      '<circle cx="20" cy="20" r="17" fill="#0F766E" stroke="#FFFFFF" stroke-width="3"/>' +
      '<path d="M20 8 L29 28 L20 23 L11 28 Z" fill="#FFFFFF"/>' +
      "</svg></div>";
    this.bikePuckEl = wrap.querySelector(".bike-puck");
    this.bikeMarker = new gl.Marker({ element: wrap, anchor: "center" })
      .setLngLat([centerLon, centerLat])
      .addTo(this.map);

    return true;
  }

  applyStyle(effTheme, apiKey = this.currentApiKey) {
    this.currentTheme = effTheme === "day" ? "day" : "dark";
    this.currentApiKey = String(apiKey || "").trim();
    if (!this.map) return;

    const choice = resolveMapStyleUrl(this.currentTheme, this.currentApiKey);
    this.activeProvider = choice.provider;
    this.onProviderChange(this.activeProvider);

    if (choice.url === this.activeStyleUrl) return;
    this.activeStyleUrl = choice.url;
    this.styleReady = false;
    this.map.setStyle(choice.url);
  }

  setDrivingMode(isDriving) {
    this.drivingMode = Boolean(isDriving);
    if (!this.map) return;
    if (!this.drivingMode) {
      this.programmaticMove = true;
      this.map.easeTo({ pitch: 0, bearing: 0, duration: 350 });
      setTimeout(() => {
        this.programmaticMove = false;
      }, 380);
    } else if (this.followMode) {
      this.programmaticMove = true;
      this.map.easeTo({
        center: [this.lastPose.lon, this.lastPose.lat],
        pitch: 48,
        bearing: this.lastPose.heading || 0,
        zoom: Math.max(this.targetZoom, 16.4),
        duration: 420,
      });
      setTimeout(() => {
        this.programmaticMove = false;
      }, 450);
    }
  }

  ensureDataLayers() {
    if (!this.map || !this.styleReady) return;
    const map = this.map;

    const addSource = (id) => {
      if (!map.getSource(id)) {
        map.addSource(id, { type: "geojson", data: EMPTY_FC });
      }
    };

    addSource("exact-accuracy");
    addSource("exact-oneway");
    addSource("exact-route");
    addSource("exact-alerts");
    addSource("exact-ev");

    if (!map.getLayer("exact-accuracy-fill")) {
      map.addLayer({
        id: "exact-accuracy-fill",
        type: "fill",
        source: "exact-accuracy",
        paint: { "fill-color": "#10B981", "fill-opacity": 0.14 },
      });
      map.addLayer({
        id: "exact-accuracy-line",
        type: "line",
        source: "exact-accuracy",
        paint: { "line-color": "#10B981", "line-width": 1.2, "line-opacity": 0.45 },
      });
    }

    if (!map.getLayer("exact-oneway-line")) {
      map.addLayer({
        id: "exact-oneway-line",
        type: "line",
        source: "exact-oneway",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#38BDF8",
          "line-width": 3,
          "line-opacity": 0.65,
          "line-dasharray": [2, 2.5],
        },
      });
    }

    if (!map.getLayer("exact-route-shadow")) {
      map.addLayer({
        id: "exact-route-shadow",
        type: "line",
        source: "exact-route",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#064E3B", "line-width": 11, "line-opacity": 0.85 },
      });
      map.addLayer({
        id: "exact-route-line",
        type: "line",
        source: "exact-route",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#10B981", "line-width": 6, "line-opacity": 1 },
      });
    }

    if (!map.getLayer("exact-alerts-circle")) {
      map.addLayer({
        id: "exact-alerts-circle",
        type: "circle",
        source: "exact-alerts",
        paint: {
          "circle-radius": 6.5,
          "circle-color": ["get", "color"],
          "circle-stroke-color": "#FFFFFF",
          "circle-stroke-width": 1.8,
          "circle-opacity": 0.94,
        },
      });

      map.on("click", "exact-alerts-circle", (e) => {
        const f = e.features?.[0];
        const gl = this.getGl();
        if (!f || !gl?.Popup) return;
        const p = f.properties || {};
        if (this.popup) this.popup.remove();
        this.popup = new gl.Popup({ offset: 10, closeButton: false })
          .setLngLat(f.geometry.coordinates)
          .setHTML(
            `<strong>${p.title || "Camera"}</strong><br/>${p.kindLabel || ""} • Tối đa ${p.limit || 50} km/h`
          )
          .addTo(map);
      });
    }

    if (!map.getLayer("exact-ev-circle")) {
      map.addLayer({
        id: "exact-ev-circle",
        type: "circle",
        source: "exact-ev",
        paint: {
          "circle-radius": 9.5,
          "circle-color": ["get", "color"],
          "circle-stroke-color": "#FFFFFF",
          "circle-stroke-width": 2.5,
          "circle-opacity": 0.98,
        },
      });

      map.on("click", "exact-ev-circle", (e) => {
        const f = e.features?.[0];
        const gl = this.getGl();
        if (!f || !gl?.Popup) return;
        const p = f.properties || {};
        const [lon, lat] = f.geometry.coordinates;
        if (this.popup) this.popup.remove();

        const wrap = document.createElement("div");
        wrap.className = "ev-popup-card";
        const title = document.createElement("strong");
        title.textContent = p.name || "Trạm EV";
        const meta = document.createElement("div");
        meta.className = "ev-popup-meta";
        meta.textContent = [p.distText, p.address].filter(Boolean).join(" • ");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ev-go-btn ev-popup-btn";
        btn.textContent = "Đi ngay";
        btn.addEventListener("click", () => {
          this.popup?.remove();
          this.onEvNavigate({ name: p.name || "Trạm EV", lat, lon });
        });
        wrap.appendChild(title);
        if (meta.textContent) wrap.appendChild(meta);
        wrap.appendChild(btn);

        this.popup = new gl.Popup({ offset: 12, closeButton: true })
          .setLngLat([lon, lat])
          .setDOMContent(wrap)
          .addTo(map);
      });
    }
  }

  syncAllOverlays() {
    this.updateAlertsSource();
    this.updateOnewaySource();
    this.updateRouteSource();
    this.updateAccuracySource();
    this.updateEvSource();
  }

  updateEvSource() {
    if (!this.map || !this.styleReady) return;
    const src = this.map.getSource("exact-ev");
    if (!src) return;
    if (!this.cachedEvStations.length) {
      src.setData(EMPTY_FC);
      return;
    }
    const color = this.cachedEvCategory === "swap" ? "#EA580C" : "#16A34A";
    const features = this.cachedEvStations.map((st) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [st.lon, st.lat] },
      properties: {
        name: st.name || "Trạm EV",
        address: st.address || "",
        distText: st.distM >= 1000 ? `${(st.distM / 1000).toFixed(1)} km` : `${st.distM} m`,
        color,
      },
    }));
    src.setData({ type: "FeatureCollection", features });
  }

  renderEvStations(stations, category = "charge") {
    this.cachedEvStations = Array.isArray(stations) ? stations : [];
    this.cachedEvCategory = category;
    this.updateEvSource();

    const gl = this.getGl();
    if (!this.map || !this.cachedEvStations.length || !gl?.LngLatBounds || this.drivingMode) return;
    const bounds = new gl.LngLatBounds();
    bounds.extend([this.lastPose.lon, this.lastPose.lat]);
    for (const st of this.cachedEvStations.slice(0, 5)) {
      bounds.extend([st.lon, st.lat]);
    }
    this.programmaticMove = true;
    this.programmaticZoom = true;
    this.map.fitBounds(bounds, {
      padding: { top: 145, bottom: 260, left: 48, right: 48 },
      maxZoom: 15.5,
      duration: 420,
    });
    setTimeout(() => {
      this.programmaticMove = false;
    }, 450);
  }

  clearEvStations() {
    this.cachedEvStations = [];
    this.cachedEvCategory = "";
    if (this.popup) {
      this.popup.remove();
      this.popup = null;
    }
    this.updateEvSource();
  }

  updateAlertsSource() {
    if (!this.map || !this.styleReady) return;
    const src = this.map.getSource("exact-alerts");
    if (!src) return;
    const features = (this.cachedAlerts || []).map((pt) => {
      const color =
        pt.kind === ALERT_SPEED_CAM
          ? "#DC2626"
          : pt.kind === ALERT_RED_LIGHT
            ? "#EA580C"
            : "#D97706";
      const kindLabel =
        pt.kind === ALERT_SPEED_CAM
          ? "Camera phạt nguội"
          : pt.kind === ALERT_RED_LIGHT
            ? "Camera đèn đỏ"
            : "Biển tốc độ";
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [pt.lon, pt.lat] },
        properties: {
          title: pt.name || pt.road || kindLabel,
          kindLabel,
          limit: pt.speed_limit || 50,
          color,
        },
      };
    });
    src.setData({ type: "FeatureCollection", features });
  }

  updateOnewaySource() {
    if (!this.map || !this.styleReady) return;
    const src = this.map.getSource("exact-oneway");
    if (!src) return;
    if (!this.onewayVisible || !Array.isArray(this.cachedOneway)) {
      src.setData(EMPTY_FC);
      return;
    }
    const features = this.cachedOneway
      .filter((seg) => seg.start && seg.end)
      .map((seg) => ({
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: [
            [seg.start[1], seg.start[0]],
            [seg.end[1], seg.end[0]],
          ],
        },
        properties: { name: seg.name || "Đường 1 chiều" },
      }));
    src.setData({ type: "FeatureCollection", features });
  }

  updateRouteSource() {
    if (!this.map || !this.styleReady) return;
    const src = this.map.getSource("exact-route");
    if (!src) return;
    if (!this.cachedRoute?.coords?.length) {
      src.setData(EMPTY_FC);
      return;
    }
    const lngLatCoords = this.cachedRoute.coords.map(([lat, lon]) => [lon, lat]);
    src.setData({
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: { type: "LineString", coordinates: lngLatCoords }, properties: {} }],
    });
  }

  updateAccuracySource() {
    if (!this.map || !this.styleReady) return;
    const src = this.map.getSource("exact-accuracy");
    if (!src) return;
    src.setData(
      makeAccuracyPolygon(
        this.lastPose.lat,
        this.lastPose.lon,
        Math.min(150, Math.max(8, this.lastPose.accuracy || 20))
      )
    );
  }

  setFollowMode(follow) {
    this.followMode = Boolean(follow);
    this.onFollowChange(this.followMode);
  }

  renderAlerts(points) {
    this.cachedAlerts = Array.isArray(points) ? points : [];
    this.updateAlertsSource();
  }

  renderOneway(segments, visible = true) {
    this.cachedOneway = Array.isArray(segments) ? segments : [];
    this.onewayVisible = Boolean(visible);
    this.updateOnewaySource();
  }

  renderRoute(route, destLabel = "Điểm đến") {
    this.cachedRoute = route || null;
    this.cachedDestLabel = destLabel;
    this.updateRouteSource();

    const gl = this.getGl();
    if (this.destMarker) {
      this.destMarker.remove();
      this.destMarker = null;
    }
    if (!this.map || !route?.coords?.length || !gl) return;

    const last = route.coords[route.coords.length - 1];
    const dot = document.createElement("div");
    dot.className = "dest-pin-dot";
    dot.setAttribute("aria-label", destLabel);
    this.destMarker = new gl.Marker({ element: dot, anchor: "center" })
      .setLngLat([last[1], last[0]])
      .addTo(this.map);

    if (!this.drivingMode && gl.LngLatBounds) {
      const bounds = new gl.LngLatBounds();
      for (const [lat, lon] of route.coords) bounds.extend([lon, lat]);
      this.programmaticZoom = true;
      this.programmaticMove = true;
      this.map.fitBounds(bounds, {
        padding: { top: 96, bottom: 210, left: 48, right: 48 },
        maxZoom: 16.5,
        duration: 500,
      });
      setTimeout(() => {
        this.programmaticMove = false;
      }, 550);
    }
  }

  clearRoute() {
    this.cachedRoute = null;
    this.updateRouteSource();
    if (this.destMarker) {
      this.destMarker.remove();
      this.destMarker = null;
    }
  }

  updateVehicle(lat, lon, headingDeg, accuracyM = 20) {
    this.lastPose = { lat, lon, heading: headingDeg || 0, accuracy: accuracyM };
    if (!this.map) return;

    if (this.bikeMarker) {
      this.bikeMarker.setLngLat([lon, lat]);
    }
    if (this.bikePuckEl) {
      // Khi dẫn đường heading-up, bản đồ xoay theo hướng xe nên mũi tên luôn hướng thẳng lên
      const puckAngle = this.drivingMode && this.followMode ? 0 : Math.round(headingDeg || 0);
      this.bikePuckEl.style.transform = `rotate(${puckAngle}deg)`;
    }
    this.updateAccuracySource();

    if (this.followMode) {
      this.programmaticMove = true;
      if (this.drivingMode) {
        this.map.easeTo({
          center: [lon, lat],
          bearing: headingDeg || 0,
          pitch: 48,
          zoom: this.targetZoom,
          duration: 240,
        });
      } else {
        this.map.easeTo({ center: [lon, lat], duration: 220 });
      }
      setTimeout(() => {
        this.programmaticMove = false;
      }, 260);
    }
  }

  centerOn(lat, lon, zoom = 16.2) {
    this.setFollowMode(true);
    this.targetZoom = zoom;
    if (!this.map) return;
    this.programmaticMove = true;
    this.programmaticZoom = true;
    this.map.easeTo({
      center: [lon, lat],
      zoom: Math.max(this.map.getZoom(), zoom),
      pitch: this.drivingMode ? 48 : 0,
      bearing: this.drivingMode ? this.lastPose.heading || 0 : 0,
      duration: 360,
    });
    setTimeout(() => {
      this.programmaticMove = false;
    }, 390);
  }

  setZoomSmooth(zoomLevel) {
    this.targetZoom = zoomLevel;
    if (!this.map || !this.followMode) return;
    if (Math.abs(this.map.getZoom() - zoomLevel) > 0.15) {
      this.programmaticZoom = true;
      this.map.easeTo({ zoom: zoomLevel, duration: 420 });
    }
  }

  resize() {
    if (this.map) this.map.resize();
  }
}
