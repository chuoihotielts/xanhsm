import { AlertsEngine, ALERT_RED_LIGHT } from "./alerts_engine.js";
import { findNearbyEvStations, formatEvDistance, setLocalEvStations } from "./ev_stations.js";
import { Hlp1BleBridge } from "./hlp1_bridge.js";
import { MapView } from "./map_view.js";
import { NavEngine } from "./nav_engine.js";
import {
  HCMC_DEFAULT_ORIGIN,
  HCMC_HOTSPOTS,
  fetchMotorcycleRoute,
  geocodeHcmc,
  getVietMapStatus,
  parseQuickInput,
  resetVietMapStatus,
  resolveDestinationInput,
  vietmapAutocompleteV4,
  vietmapPlaceV4,
  vietmapReverseV4,
} from "./routing.js";
import { createDebouncer } from "./vietmap_api.js";
import { getSolarTheme } from "./solar_theme.js";
import { VoiceEngine } from "./voiceEngine.js";
import { ExactWsClient } from "./ws_client.js";

const VIETMAP_KEY_STORAGE = "exact_vietmap_apikey";
const THEME_MODE_KEY = "exact_theme_mode";
const ONEWAY_VISIBLE_KEY = "exact_oneway_visible";
const MIRROR_HUD_KEY = "exact_mirror_hud";
const HLP_WS_MIRROR_KEY = "exact_hlp_ws_mirror";

const el = {
  appRoot: document.getElementById("appRoot"),
  mapFallbackBanner: document.getElementById("mapFallbackBanner"),
  // Idle UI
  routeForm: document.getElementById("routeForm"),
  destInput: document.getElementById("destInput"),
  searchSuggestList: document.getElementById("searchSuggestList"),
  btnPaste: document.getElementById("btnPaste"),
  btnFindRoute: document.getElementById("btnFindRoute"),
  btnOpenSettings: document.getElementById("btnOpenSettings"),
  btnEvCharge: document.getElementById("btnEvCharge"),
  btnEvSwap: document.getElementById("btnEvSwap"),
  evResultsSheet: document.getElementById("evResultsSheet"),
  evSheetTitle: document.getElementById("evSheetTitle"),
  evSheetMeta: document.getElementById("evSheetMeta"),
  evStationList: document.getElementById("evStationList"),
  btnCloseEvSheet: document.getElementById("btnCloseEvSheet"),
  hotspotChips: document.getElementById("hotspotChips"),
  routeSummaryRow: document.getElementById("routeSummaryRow"),
  routeDestName: document.getElementById("routeDestName"),
  routeMetrics: document.getElementById("routeMetrics"),
  routeEngineTag: document.getElementById("routeEngineTag"),
  btnStartGps: document.getElementById("btnStartGps"),
  btnStartSim: document.getElementById("btnStartSim"),
  btnIdleLocate: document.getElementById("btnIdleLocate"),
  idleBottomCard: document.getElementById("idleBottomCard"),
  // Driving UI
  maneuverCard: document.getElementById("maneuverCard"),
  maneuverProgressFill: document.getElementById("maneuverProgressFill"),
  turnIconWrap: document.getElementById("turnIconWrap"),
  turnDistText: document.getElementById("turnDistText"),
  turnStreetText: document.getElementById("turnStreetText"),
  nextTurnPill: document.getElementById("nextTurnPill"),
  nextTurnText: document.getElementById("nextTurnText"),
  camAlertCard: document.getElementById("camAlertCard"),
  camAlertText: document.getElementById("camAlertText"),
  camAlertDist: document.getElementById("camAlertDist"),
  speedBox: document.getElementById("speedBox"),
  speedValue: document.getElementById("speedValue"),
  limitSign: document.getElementById("limitSign"),
  limitValue: document.getElementById("limitValue"),
  nextLimitWrap: document.getElementById("nextLimitWrap"),
  nextLimitValue: document.getElementById("nextLimitValue"),
  nextLimitDist: document.getElementById("nextLimitDist"),
  etaMinText: document.getElementById("etaMinText"),
  remainKmText: document.getElementById("remainKmText"),
  etaClockText: document.getElementById("etaClockText"),
  btnMute: document.getElementById("btnMute"),
  iconAudioOn: document.getElementById("iconAudioOn"),
  iconAudioOff: document.getElementById("iconAudioOff"),
  btnRecenter: document.getElementById("btnRecenter"),
  btnStopNav: document.getElementById("btnStopNav"),
  // Toast & Settings
  toastMsg: document.getElementById("toastMsg"),
  settingsDialog: document.getElementById("settingsDialog"),
  btnCloseSettings: document.getElementById("btnCloseSettings"),
  voiceSelect: document.getElementById("voiceSelect"),
  voiceRateRange: document.getElementById("voiceRateRange"),
  voiceRateLabel: document.getElementById("voiceRateLabel"),
  btnTestVoice: document.getElementById("btnTestVoice"),
  themeSelect: document.getElementById("themeSelect"),
  simSpeedSelect: document.getElementById("simSpeedSelect"),
  chkOnewayLayer: document.getElementById("chkOnewayLayer"),
  chkMirrorHud: document.getElementById("chkMirrorHud"),
  hlpStatusHint: document.getElementById("hlpStatusHint"),
  btnHlpConnect: document.getElementById("btnHlpConnect"),
  btnHlpDisconnect: document.getElementById("btnHlpDisconnect"),
  chkHlpWsMirror: document.getElementById("chkHlpWsMirror"),
  hlpPacketPreview: document.getElementById("hlpPacketPreview"),
  vietmapKeyInput: document.getElementById("vietmapKeyInput"),
  btnSaveVmKey: document.getElementById("btnSaveVmKey"),
  btnClearVmKey: document.getElementById("btnClearVmKey"),
  vietmapStatusHint: document.getElementById("vietmapStatusHint"),
  btnTestCam: document.getElementById("btnTestCam"),
  btnTestOverspeed: document.getElementById("btnTestOverspeed"),
  chkWsEnable: document.getElementById("chkWsEnable"),
  wsUrlInput: document.getElementById("wsUrlInput"),
  wsStatusHint: document.getElementById("wsStatusHint"),
};

let toastTimer = null;
function showToast(msg, durationMs = 3400) {
  el.toastMsg.textContent = msg;
  el.toastMsg.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toastMsg.classList.add("hidden"), durationMs);
}

function getTurnSvg(turnType) {
  const paths = {
    0: '<path d="M12 20V4M12 4l-6 6M12 4l6 6"/>',
    1: '<path d="M18 20v-7a4 4 0 0 0-4-4H5M5 9l5-5M5 9l5 5"/>',
    2: '<path d="M6 20v-7a4 4 0 0 1 4-4h9M19 9l-5-5M19 9l-5 5"/>',
    3: '<path d="M17 20v-9a5 5 0 0 0-10 0v6M7 17l-3-3M7 17l3-3"/>',
    4: '<path d="M12 21s6-5.3 6-11a6 6 0 1 0-12 0c0 5.7 6 11 6 11z"/><circle cx="12" cy="10" r="2.2"/>',
  };
  return `<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${paths[turnType] || paths[0]}</svg>`;
}

function formatDist(m) {
  if (m >= 1000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.max(0, Math.round(m))} m`;
}

function turnTextVi(t) {
  if (t === 1) return "rẽ trái";
  if (t === 2) return "rẽ phải";
  if (t === 3) return "quay đầu";
  return "đi thẳng";
}

function getEffectiveTheme(mode) {
  const solar = getSolarTheme(navEngine.pose.lat, navEngine.pose.lon);
  return mode === "auto" ? (solar.theme === "day" ? "day" : "dark") : mode;
}

function getStoredVmKey() {
  return (localStorage.getItem(VIETMAP_KEY_STORAGE) || "").trim();
}

function updateVietMapStatusHint(provider = mapView.activeProvider) {
  const key = getStoredVmKey();
  const st = getVietMapStatus();
  if (!key) {
    el.vietmapStatusHint.textContent =
      "Đang dùng: OpenFreeMap Vector + OSRM miễn phí. Key chỉ lưu trong localStorage; hãy giới hạn HTTP Referer trong VietMap Console.";
  } else if (st.tilemapDegraded || st.servicesDegraded) {
    el.vietmapStatusHint.textContent = `Fallback miễn phí (${st.lastReason || "lỗi VietMap"}). Kiểm tra lại Key / HTTP Referer / quota.`;
  } else if (provider === "vietmap") {
    el.vietmapStatusHint.textContent = "Đang dùng: VietMap Vector GL v6 + API v4 (Xe máy).";
  } else {
    el.vietmapStatusHint.textContent = "Đã lưu VietMap Key (đang nạp bản đồ...).";
  }
}

function applyTheme(mode) {
  const eff = getEffectiveTheme(mode);
  document.documentElement.setAttribute("data-theme", eff);
  mapView.applyStyle(eff, getStoredVmKey());
  updateVietMapStatusHint();
}

function populateVoiceSelect() {
  const list = voice.getVietnameseVoices();
  el.voiceSelect.innerHTML = "";
  const autoOpt = document.createElement("option");
  autoOpt.value = "";
  const best = voice.pickBestFemaleVoice();
  autoOpt.textContent = best
    ? `Tự động nữ (${best.name})`
    : "Tự động chọn giọng nữ vi-VN (mặc định iOS)";
  el.voiceSelect.appendChild(autoOpt);

  for (const v of list) {
    const opt = document.createElement("option");
    opt.value = v.voiceURI;
    opt.textContent = `${v.name} (${v.lang})`;
    if (v.voiceURI === voice.selectedVoiceUri) opt.selected = true;
    el.voiceSelect.appendChild(opt);
  }
}

let activeDestination = null;
let onewayData = [];
let activeEvCategory = ""; // "" | "charge" | "swap"

const alertsEngine = new AlertsEngine();
const voice = new VoiceEngine();

const hlpBridge = new Hlp1BleBridge((status, msg) => {
  if (el.hlpStatusHint) el.hlpStatusHint.textContent = msg;
  if (status === "connected" || status === "unsupported" || status === "error") {
    showToast(msg, 4200);
  }
});

const wsClient = new ExactWsClient((status) => {
  if (status === "connected") el.wsStatusHint.textContent = "Đã kết nối ESP32 / Simulator.";
  else if (status === "connecting") el.wsStatusHint.textContent = "Đang thử kết nối WebSocket...";
  else if (status === "blocked") el.wsStatusHint.textContent = "Safari HTTPS chặn ws:// nội bộ. Dùng wss:// hoặc chạy độc lập.";
  else if (status === "disconnected") el.wsStatusHint.textContent = "Chưa kết nối được WebSocket.";
  else el.wsStatusHint.textContent = "Chế độ độc lập trên điện thoại (không gọi WebSocket).";
});

const mapView = new MapView(
  "map",
  (msg) => {
    // Nếu lỗi offline không tải được SDK GL thì hiện banner; còn fallback VietMap -> OpenFreeMap thì toast gọn
    if (msg.includes("WebGL")) {
      el.mapFallbackBanner.textContent = msg;
      el.mapFallbackBanner.classList.remove("hidden");
    } else {
      showToast(msg, 4800);
    }
    updateVietMapStatusHint();
  },
  () => {
    navEngine.notifyManualZoom();
  },
  (isFollowing) => {
    el.btnRecenter.classList.toggle("is-highlight", !isFollowing);
  },
  (provider) => {
    updateVietMapStatusHint(provider);
  },
  (station) => {
    goToEvStation(station);
  }
);

const navEngine = new NavEngine({
  alertsEngine,
  wsClient,
  hlpBridge,
  voice,
  onError: (msg) => showToast(msg, 4500),
  onAutoZoom: (z) => mapView.setZoomSmooth(z),
  onOffRoute: async (pose) => {
    if (!activeDestination) return;
    await planRouteTo(activeDestination, { lat: pose.lat, lon: pose.lon }, true);
  },
  onReverseCheck: async ({ lat, lon }) => {
    const key = getStoredVmKey();
    if (!key) return;
    try {
      const rev = await vietmapReverseV4(lat, lon, key);
      if (rev?.name) navEngine.setReverseStreetName(rev.name);
    } catch {
      // Im lặng bỏ qua để không làm phiền tài xế
    }
  },
  onStateUpdate: ({ mode, pose, nav, alert, hlpLine }) => {
    const isDriving = mode !== "idle";
    el.appRoot.setAttribute("data-driving", String(isDriving));
    mapView.setDrivingMode(isDriving);
    if (hlpLine && el.hlpPacketPreview) {
      el.hlpPacketPreview.textContent = hlpLine;
    }

    if (isDriving) {
      el.maneuverCard.classList.toggle("is-off-route", nav.offRoute);
      el.turnIconWrap.innerHTML = getTurnSvg(nav.turnType);
      el.turnDistText.textContent = nav.offRoute
        ? "Lệch tuyến"
        : nav.arrived
          ? "Tới nơi"
          : formatDist(nav.turnDistM);
      el.turnStreetText.textContent = nav.turnStreet;
      if (el.maneuverProgressFill) {
        const pct = nav.arrived
          ? 100
          : nav.offRoute || nav.turnDistM > 300
            ? 0
            : Math.max(0, Math.min(100, ((300 - nav.turnDistM) / 300) * 100));
        el.maneuverProgressFill.style.width = `${pct.toFixed(0)}%`;
      }

      if (nav.nextAfterType > 0) {
        el.nextTurnPill.classList.remove("hidden");
        el.nextTurnText.textContent = `Sau đó ${turnTextVi(nav.nextAfterType)}${nav.nextAfterStreet ? ` • ${nav.nextAfterStreet}` : ""}`;
      } else {
        el.nextTurnPill.classList.add("hidden");
      }

      el.speedValue.textContent = String(Math.round(pose.speedKmh));
      el.speedBox.classList.toggle("is-overspeed", alert.overspeed);
      el.limitValue.textContent = String(alert.speedLimitKmh);
      el.limitSign.classList.toggle("is-overspeed", alert.overspeed);

      if (alert.nextSpeedLimitKmh > 0) {
        el.nextLimitWrap.classList.remove("hidden");
        el.nextLimitValue.textContent = String(alert.nextSpeedLimitKmh);
        el.nextLimitDist.textContent = `${alert.nextSpeedLimitDistM}m`;
      } else {
        el.nextLimitWrap.classList.add("hidden");
      }

      if (alert.hasAlert && alert.distM <= 250) {
        el.camAlertCard.classList.remove("hidden");
        el.camAlertText.textContent =
          alert.kind === ALERT_RED_LIGHT ? "CAMERA ĐÈN ĐỎ" : "CAM PHẠT NGUỘI";
        el.camAlertDist.textContent = `${alert.distM} m`;
      } else {
        el.camAlertCard.classList.add("hidden");
      }

      el.etaMinText.textContent = nav.arrived ? "Đã đến" : `${nav.etaMin} phút`;
      el.remainKmText.textContent = `${(nav.remainM / 1000).toFixed(1)} km`;
      el.etaClockText.textContent = nav.currentStreet && nav.currentStreet !== "TP. Hồ Chí Minh" && nav.currentStreet !== "Đang di chuyển"
        ? `${nav.etaClockStr} • ${nav.currentStreet}`
        : nav.etaClockStr;
    }

    mapView.updateVehicle(
      pose.displayLat ?? pose.lat,
      pose.displayLon ?? pose.lon,
      pose.heading,
      pose.accuracy
    );
  },
});

async function planRouteTo(destObj, originOverride = null, isReroute = false) {
  voice.unlock();
  el.btnFindRoute.disabled = true;
  el.btnFindRoute.textContent = "...";
  try {
    activeDestination = destObj;
    const origin =
      originOverride ||
      (navEngine.pose.hasRealGps
        ? { lat: navEngine.pose.lat, lon: navEngine.pose.lon }
        : { lat: HCMC_DEFAULT_ORIGIN.lat, lon: HCMC_DEFAULT_ORIGIN.lon });

    const route = await fetchMotorcycleRoute(origin, destObj, {
      vietmapApiKey: getStoredVmKey(),
      heading: navEngine.pose.hasRealGps ? navEngine.pose.heading : null,
    });

    navEngine.setRoute(route, destObj.name);
    mapView.renderRoute(route, destObj.name);
    navEngine.pushRte1OverWs();

    const etaMin = Math.max(1, Math.round(route.durationS / 60));
    el.routeDestName.textContent = destObj.name;
    el.routeMetrics.textContent = `${(route.distanceM / 1000).toFixed(1)} km • ~${etaMin} phút`;
    el.routeEngineTag.textContent = route.engine.includes("VietMap") ? "VietMap" : "OSRM";
    el.routeSummaryRow.classList.remove("hidden");
    updateVietMapStatusHint();

    navEngine.emitFrame();
    if (!isReroute) {
      if (route.fallbackReason) {
        showToast(`${route.fallbackReason} — đang dùng OSRM miễn phí.`, 4800);
      } else {
        showToast(`Đã tìm tuyến tới ${destObj.name}`);
      }
    }
  } catch (err) {
    showToast(err.message || "Không tìm được tuyến đường.", 4500);
  } finally {
    el.btnFindRoute.disabled = false;
    el.btnFindRoute.textContent = "Tìm";
  }
}

function renderHotspots() {
  el.hotspotChips.innerHTML = "";
  for (const spot of HCMC_HOTSPOTS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip-btn";
    btn.setAttribute("role", "listitem");
    btn.textContent = spot.name;
    btn.addEventListener("click", () => {
      for (const node of el.hotspotChips.querySelectorAll(".chip-btn")) {
        node.classList.remove("is-active");
      }
      btn.classList.add("is-active");
      el.destInput.value = spot.name;
      planRouteTo(spot);
    });
    el.hotspotChips.appendChild(btn);
  }
}

function hideSuggestions() {
  el.searchSuggestList.classList.add("hidden");
  el.searchSuggestList.innerHTML = "";
}

function renderSuggestions(items) {
  el.searchSuggestList.innerHTML = "";
  if (!items || !items.length) {
    hideSuggestions();
    return;
  }
  for (const item of items) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "suggest-item";
    btn.setAttribute("role", "option");
    const sub = item.oldAddress && item.oldAddress !== item.address
      ? `${item.address} (cũ: ${item.oldAddress})`
      : item.address || item.displayName || "";
    const titleEl = document.createElement("strong");
    titleEl.textContent = item.name;
    const subEl = document.createElement("span");
    subEl.textContent = sub;
    btn.appendChild(titleEl);
    btn.appendChild(subEl);
    btn.addEventListener("click", async () => {
      hideSuggestions();
      el.destInput.value = item.name;
      try {
        if (item.provider === "vietmap" && item.refId) {
          const place = await vietmapPlaceV4(item.refId, getStoredVmKey());
          await planRouteTo({ name: place.name, lat: place.lat, lon: place.lon });
        } else {
          await planRouteTo({ name: item.name, lat: item.lat, lon: item.lon });
        }
      } catch (err) {
        showToast(err.message || "Không lấy được tọa độ điểm chọn.", 4200);
      }
    });
    li.appendChild(btn);
    el.searchSuggestList.appendChild(li);
  }
  el.searchSuggestList.classList.remove("hidden");
}

const debouncedSearch = createDebouncer(async (rawText) => {
  const parsed = parseQuickInput(rawText);
  if (parsed.type !== "query" || rawText.trim().length < 2) {
    hideSuggestions();
    return;
  }
  const key = getStoredVmKey();
  if (key) {
    try {
      const vmItems = await vietmapAutocompleteV4(
        rawText,
        { lat: navEngine.pose.lat, lon: navEngine.pose.lon },
        key
      );
      if (vmItems.length) {
        renderSuggestions(vmItems);
        return;
      }
    } catch {
      updateVietMapStatusHint();
    }
  }
  try {
    const osmItems = await geocodeHcmc(rawText);
    renderSuggestions(
      osmItems.slice(0, 5).map((r) => ({
        provider: "osm",
        name: r.name,
        displayName: r.displayName,
        address: r.displayName,
        lat: r.lat,
        lon: r.lon,
      }))
    );
  } catch {
    hideSuggestions();
  }
}, 500);

async function init() {
  renderHotspots();

  const savedTheme = localStorage.getItem(THEME_MODE_KEY) || "auto";
  el.themeSelect.value = savedTheme;
  const effTheme = getEffectiveTheme(savedTheme);
  document.documentElement.setAttribute("data-theme", effTheme);

  const savedKey = getStoredVmKey();
  el.vietmapKeyInput.value = savedKey;
  mapView.init(HCMC_DEFAULT_ORIGIN.lat, HCMC_DEFAULT_ORIGIN.lon, effTheme, savedKey);
  updateVietMapStatusHint();
  el.voiceRateRange.value = String(voice.rate);
  el.voiceRateLabel.textContent = `${voice.rate.toFixed(2)}×`;
  populateVoiceSelect();
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    window.speechSynthesis.addEventListener?.("voiceschanged", populateVoiceSelect);
  }

  el.chkWsEnable.checked = wsClient.enabled;
  el.wsUrlInput.value = wsClient.url;

  const mirrorOn = localStorage.getItem(MIRROR_HUD_KEY) === "true";
  document.documentElement.setAttribute("data-mirror", String(mirrorOn));
  el.chkMirrorHud.checked = mirrorOn;

  const hlpWsOn = localStorage.getItem(HLP_WS_MIRROR_KEY) !== "false";
  navEngine.hlpWsMirror = hlpWsOn;
  el.chkHlpWsMirror.checked = hlpWsOn;
  el.hlpStatusHint.textContent = hlpBridge.getStatusText();

  try {
    const alertsRes = await fetch("./data/hcmc_alerts.json");
    if (alertsRes.ok) {
      const pts = await alertsRes.json();
      alertsEngine.setBasePoints(pts);
      mapView.renderAlerts(pts);
    }
  } catch {
    // Offline fallback
  }

  try {
    const owRes = await fetch("./data/hcmc_oneway.json");
    if (owRes.ok) {
      onewayData = await owRes.json();
      const showOw = localStorage.getItem(ONEWAY_VISIBLE_KEY) !== "false";
      el.chkOnewayLayer.checked = showOw;
      mapView.renderOneway(onewayData, showOw);
    }
  } catch {
    // Optional layer
  }

  try {
    const evRes = await fetch("./data/hcmc_ev_stations.json");
    if (evRes.ok) {
      setLocalEvStations(await evRes.json());
    }
  } catch {
    // Optional offline fallback
  }

  if (wsClient.enabled && wsClient.url) {
    wsClient.connect();
  }

  navEngine.emitFrame();

  if (typeof ResizeObserver !== "undefined" && el.idleBottomCard) {
    const sync = () => {
      document.documentElement.style.setProperty("--idle-card-h", `${el.idleBottomCard.offsetHeight}px`);
    };
    new ResizeObserver(sync).observe(el.idleBottomCard);
    sync();
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

// ===== Events =====
el.destInput.addEventListener("input", () => {
  debouncedSearch(el.destInput.value);
});

document.addEventListener("click", (e) => {
  if (!el.routeForm.contains(e.target) && !el.searchSuggestList.contains(e.target)) {
    hideSuggestions();
  }
});

el.routeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  debouncedSearch.cancel();
  hideSuggestions();
  const raw = el.destInput.value.trim();
  if (!raw) {
    showToast("Nhập địa chỉ TP.HCM hoặc dán link Google Maps.");
    return;
  }
  try {
    const dest = await resolveDestinationInput(raw);
    await planRouteTo(dest);
  } catch (err) {
    showToast(err.message, 4500);
  }
});

el.btnPaste.addEventListener("click", async () => {
  voice.unlock();
  try {
    const txt = (await navigator.clipboard.readText()).trim();
    if (!txt) {
      showToast("Bộ nhớ tạm trống.");
      return;
    }
    el.destInput.value = txt;
    const dest = await resolveDestinationInput(txt);
    await planRouteTo(dest);
  } catch {
    el.destInput.focus();
    showToast("Chạm giữ ô tìm kiếm để Dán trực tiếp trên iPhone.");
  }
});

el.btnStartGps.addEventListener("click", async () => {
  voice.unlock();
  clearEvMode();
  if (!navEngine.route) {
    const first = HCMC_HOTSPOTS[0];
    el.destInput.value = first.name;
    await planRouteTo(first);
  }
  mapView.setFollowMode(true);
  navEngine.startGps();
});

function clearEvMode() {
  activeEvCategory = "";
  el.btnEvCharge.classList.remove("is-active");
  el.btnEvSwap.classList.remove("is-active");
  el.btnEvCharge.setAttribute("aria-pressed", "false");
  el.btnEvSwap.setAttribute("aria-pressed", "false");
  el.evResultsSheet.classList.add("hidden");
  el.evStationList.innerHTML = "";
  mapView.clearEvStations();
}

async function goToEvStation(station) {
  voice.unlock();
  clearEvMode();
  el.destInput.value = station.name;
  await planRouteTo({ name: station.name, lat: station.lat, lon: station.lon });
  mapView.setFollowMode(true);
  navEngine.startGps();
}

function renderEvSheet(category, stations) {
  el.evSheetTitle.textContent = category === "swap" ? "Trạm đổi pin gần nhất" : "Trạm sạc gần nhất";
  const top5 = stations.slice(0, 5);
  const srcText = top5[0]?.source === "VietMap" ? "VietMap API v4" : "OSM + TP.HCM";
  el.evSheetMeta.textContent = top5.length
    ? `${top5.length} điểm gần nhất • ${srcText} (cache 5 phút)`
    : "Chưa tìm thấy trạm phù hợp quanh vị trí này.";

  el.evStationList.innerHTML = "";
  for (const st of top5) {
    const li = document.createElement("li");
    li.className = "ev-station-item";
    const copy = document.createElement("div");
    copy.className = "ev-station-copy";
    const title = document.createElement("strong");
    title.textContent = st.name;
    const sub = document.createElement("span");
    sub.textContent = [formatEvDistance(st.distM), st.address].filter(Boolean).join(" • ");
    copy.appendChild(title);
    copy.appendChild(sub);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ev-go-btn";
    btn.textContent = "Đi ngay";
    btn.addEventListener("click", () => goToEvStation(st));

    li.appendChild(copy);
    li.appendChild(btn);
    el.evStationList.appendChild(li);
  }
  el.evResultsSheet.classList.remove("hidden");
}

async function toggleEvCategory(category) {
  if (activeEvCategory === category) {
    clearEvMode();
    return;
  }
  activeEvCategory = category;
  el.btnEvCharge.classList.toggle("is-active", category === "charge");
  el.btnEvSwap.classList.toggle("is-active", category === "swap");
  el.btnEvCharge.setAttribute("aria-pressed", String(category === "charge"));
  el.btnEvSwap.setAttribute("aria-pressed", String(category === "swap"));

  el.evSheetTitle.textContent = category === "swap" ? "Đang tìm trạm đổi pin..." : "Đang tìm trạm sạc...";
  el.evSheetMeta.textContent = "Quét bán kính 5 km quanh vị trí hiện tại";
  el.evStationList.innerHTML = "";
  el.evResultsSheet.classList.remove("hidden");

  const lat = navEngine.pose.hasRealGps ? navEngine.pose.lat : HCMC_DEFAULT_ORIGIN.lat;
  const lon = navEngine.pose.hasRealGps ? navEngine.pose.lon : HCMC_DEFAULT_ORIGIN.lon;
  const stations = await findNearbyEvStations({
    category,
    lat,
    lon,
    apiKey: getStoredVmKey(),
    limit: 10,
  });

  if (activeEvCategory !== category) return; // Người dùng đã tắt/chuyển pill khác
  mapView.renderEvStations(stations, category);
  renderEvSheet(category, stations);
}

el.btnEvCharge.addEventListener("click", () => toggleEvCategory("charge"));
el.btnEvSwap.addEventListener("click", () => toggleEvCategory("swap"));
el.btnCloseEvSheet.addEventListener("click", clearEvMode);

el.btnStartSim.addEventListener("click", async () => {
  voice.unlock();
  el.settingsDialog.close();
  clearEvMode();
  if (!navEngine.route) {
    const first = HCMC_HOTSPOTS[0];
    el.destInput.value = first.name;
    await planRouteTo(first);
  }
  mapView.setFollowMode(true);
  navEngine.startSim();
});

el.btnIdleLocate.addEventListener("click", () => {
  voice.unlock();
  mapView.setFollowMode(true);
  navEngine.locateOnce();
});

el.btnRecenter.addEventListener("click", () => {
  mapView.centerOn(navEngine.pose.lat, navEngine.pose.lon, 16);
});

el.btnStopNav.addEventListener("click", () => {
  navEngine.stop();
});

let audioMuted = false;
el.btnMute.addEventListener("click", () => {
  voice.unlock();
  audioMuted = !audioMuted;
  voice.setEnabled(!audioMuted);
  el.iconAudioOn.classList.toggle("hidden", audioMuted);
  el.iconAudioOff.classList.toggle("hidden", !audioMuted);
  showToast(audioMuted ? "Đã tắt giọng đọc." : "Đã bật giọng đọc nữ tiếng Việt.");
});

el.btnOpenSettings.addEventListener("click", () => {
  populateVoiceSelect();
  el.settingsDialog.showModal();
});

el.btnCloseSettings.addEventListener("click", () => el.settingsDialog.close());

el.voiceSelect.addEventListener("change", () => voice.setVoiceUri(el.voiceSelect.value));
el.voiceRateRange.addEventListener("input", () => {
  const r = Number(el.voiceRateRange.value);
  el.voiceRateLabel.textContent = `${r.toFixed(2)}×`;
  voice.setRate(r);
});
el.btnTestVoice.addEventListener("click", () => voice.testFemaleVoice());

el.themeSelect.addEventListener("change", () => {
  const mode = el.themeSelect.value;
  localStorage.setItem(THEME_MODE_KEY, mode);
  applyTheme(mode);
});

el.simSpeedSelect.addEventListener("change", () => {
  navEngine.setSimMultiplier(Number(el.simSpeedSelect.value));
});

el.chkOnewayLayer.addEventListener("change", () => {
  const vis = el.chkOnewayLayer.checked;
  localStorage.setItem(ONEWAY_VISIBLE_KEY, String(vis));
  mapView.renderOneway(onewayData, vis);
});

el.chkMirrorHud.addEventListener("change", () => {
  const mirror = el.chkMirrorHud.checked;
  localStorage.setItem(MIRROR_HUD_KEY, String(mirror));
  document.documentElement.setAttribute("data-mirror", String(mirror));
  showToast(mirror ? "Đã bật chế độ Chiếu kính lái (lật gương)." : "Đã tắt chế độ Lật gương.");
});

el.btnHlpConnect.addEventListener("click", () => {
  voice.unlock();
  hlpBridge.connect();
});

el.btnHlpDisconnect.addEventListener("click", () => {
  hlpBridge.disconnect();
});

el.chkHlpWsMirror.addEventListener("change", () => {
  const enabled = el.chkHlpWsMirror.checked;
  navEngine.hlpWsMirror = enabled;
  localStorage.setItem(HLP_WS_MIRROR_KEY, String(enabled));
});

function saveVietMapKey(newKey) {
  const cleaned = String(newKey || "").trim();
  resetVietMapStatus();
  if (cleaned) {
    localStorage.setItem(VIETMAP_KEY_STORAGE, cleaned);
  } else {
    localStorage.removeItem(VIETMAP_KEY_STORAGE);
  }
  el.vietmapKeyInput.value = cleaned;
  applyTheme(el.themeSelect.value || "auto");
  showToast(
    cleaned
      ? "Đã áp dụng VietMap API Key (Vector + v4)."
      : "Đã xóa Key — chuyển về OpenFreeMap + OSRM miễn phí."
  );
}

el.btnSaveVmKey.addEventListener("click", () => saveVietMapKey(el.vietmapKeyInput.value));
el.btnClearVmKey.addEventListener("click", () => saveVietMapKey(""));
el.vietmapKeyInput.addEventListener("change", () => saveVietMapKey(el.vietmapKeyInput.value));

el.btnTestCam.addEventListener("click", () => {
  voice.unlock();
  const next = !alertsEngine.forceTest;
  alertsEngine.setForceTest(next);
  el.btnTestCam.textContent = next ? "Tắt Cam [C]" : "Test Cam [C]";
  navEngine.emitFrame();
});

el.btnTestOverspeed.addEventListener("click", () => {
  voice.unlock();
  const next = !navEngine.simOverspeed;
  navEngine.setSimOverspeed(next);
  el.btnTestOverspeed.textContent = next ? "Đang 62 km/h" : "Vượt tốc 62";
  navEngine.emitFrame();
});

el.chkWsEnable.addEventListener("change", () => {
  wsClient.setEnabled(el.chkWsEnable.checked, el.wsUrlInput.value.trim());
});

el.wsUrlInput.addEventListener("change", () => {
  if (el.chkWsEnable.checked) {
    wsClient.setEnabled(true, el.wsUrlInput.value.trim());
  } else {
    localStorage.setItem("exact_ws_url", el.wsUrlInput.value.trim());
  }
});

document.addEventListener("keydown", (e) => {
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) return;
  if (e.key === "c" || e.key === "C") {
    alertsEngine.setForceTest(!alertsEngine.forceTest);
    navEngine.emitFrame();
  } else if (e.key === "o" || e.key === "O") {
    navEngine.triggerTestOffRoute(5000);
  }
});

init();
