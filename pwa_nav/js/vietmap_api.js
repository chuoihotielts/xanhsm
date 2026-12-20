/**
 * vietmap_api.js — Tích hợp chính thức VietMap Maps API v4 & Vector Style v6:
 * - Vector Styles (Day/Night/Street/Hybrid) cho VietMap GL JS v6.0.1
 * - Fallback tự động sang OpenFreeMap (liberty / dark) khi không có key hoặc lỗi 401/403/423
 * - Autocomplete v4 (display_type=5, debounce 500ms) -> Place v4 (ref_id v4 != v3)
 * - Reverse Geocoding v4 (display_type=5) để biết chính xác tên đường đang đứng
 * - Route v4 (vehicle=motorcycle, heading, time UTC ISO-8601, points_encoded=false)
 * - KHÔNG BAO GIỜ hardcode API key trong mã nguồn git.
 */

const VIETMAP_BASE = "https://maps.vietmap.vn";

export const VIETMAP_STYLE_URLS = {
  street: (key) => `${VIETMAP_BASE}/maps/styles/tm/style.json?apikey=${encodeURIComponent(key)}`,
  day: (key) => `${VIETMAP_BASE}/maps/styles/lm/style.json?apikey=${encodeURIComponent(key)}`,
  night: (key) => `${VIETMAP_BASE}/maps/styles/dm/style.json?apikey=${encodeURIComponent(key)}`,
  hybrid: (key) => `${VIETMAP_BASE}/maps/styles/hm/style.json?apikey=${encodeURIComponent(key)}`,
};

export const OPENFREEMAP_STYLE_URLS = {
  day: "https://tiles.openfreemap.org/styles/liberty",
  night: "https://tiles.openfreemap.org/styles/dark",
};

const apiState = {
  tilemapDegraded: false,
  servicesDegraded: false,
  lastReason: "",
};

export function resetVietMapStatus() {
  apiState.tilemapDegraded = false;
  apiState.servicesDegraded = false;
  apiState.lastReason = "";
}

export function markVietMapTilemapDegraded(reason = "HTTP 401/403/423") {
  apiState.tilemapDegraded = true;
  apiState.lastReason = reason;
}

export function markVietMapServicesDegraded(reason = "HTTP 401/403/423") {
  apiState.servicesDegraded = true;
  apiState.lastReason = reason;
}

export function getVietMapStatus() {
  return { ...apiState };
}

export function resolveMapStyleUrl(effTheme, apiKey) {
  const isDay = effTheme === "day";
  const key = String(apiKey || "").trim();
  if (key && !apiState.tilemapDegraded) {
    return {
      provider: "vietmap",
      url: isDay ? VIETMAP_STYLE_URLS.day(key) : VIETMAP_STYLE_URLS.night(key),
    };
  }
  return {
    provider: "openfreemap",
    url: isDay ? OPENFREEMAP_STYLE_URLS.day : OPENFREEMAP_STYLE_URLS.night,
  };
}

export function createDebouncer(fn, delayMs = 500) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

function makeApiError(message, status = 0, code = "") {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  err.isAuthOrQuota = status === 401 || status === 403 || status === 423 || code === "OVER_DAILY_LIMIT";
  return err;
}

async function fetchVietMapJson(url, timeoutMs = 8000) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let res;
  try {
    res = await fetch(url, { signal: controller?.signal });
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!res.ok) {
    const reason =
      res.status === 401
        ? "VietMap API Key không hợp lệ (401)"
        : res.status === 403
          ? "VietMap API Key bị chặn miền/quyền (403)"
          : res.status === 423
            ? "VietMap API hết quota hoặc chưa bật dịch vụ (423)"
            : `VietMap HTTP ${res.status}`;
    const err = makeApiError(reason, res.status);
    if (err.isAuthOrQuota) markVietMapServicesDegraded(reason);
    throw err;
  }

  const data = await res.json();
  if (data && typeof data === "object" && !Array.isArray(data) && data.code) {
    if (data.code === "OVER_DAILY_LIMIT") {
      const err = makeApiError("VietMap đã vượt hạn mức trong ngày", 423, data.code);
      markVietMapServicesDegraded(err.message);
      throw err;
    }
    if (data.code !== "OK") {
      throw makeApiError(`VietMap ${data.code}`, 0, data.code);
    }
  }
  return data;
}

/**
 * Autocomplete v4: gợi ý tối đa 10 địa điểm tại Việt Nam.
 * display_type=5 trả địa chỉ hành chính mới (2 cấp) + data_old (3 cấp cũ).
 * KHÔNG trả về lat/lng -> phải gọi Place v4 bằng ref_id khi người dùng chọn.
 */
export async function vietmapAutocompleteV4(text, focus, apiKey) {
  const key = String(apiKey || "").trim();
  const query = String(text || "").trim();
  if (!key || !query || apiState.servicesDegraded) return [];

  const params = new URLSearchParams([
    ["apikey", key],
    ["text", query],
    ["display_type", "5"],
  ]);
  if (focus && Number.isFinite(focus.lat) && Number.isFinite(focus.lon)) {
    params.set("focus", `${focus.lat},${focus.lon}`);
  }

  const list = await fetchVietMapJson(`${VIETMAP_BASE}/api/autocomplete/v4?${params.toString()}`);
  if (!Array.isArray(list)) return [];

  return list.slice(0, 6).map((item) => ({
    provider: "vietmap",
    refId: item.ref_id || "",
    name: item.name || item.display || query,
    address: item.address || "",
    oldAddress: item.data_old?.address || "",
    display: item.display || item.name || query,
    distanceKm: typeof item.distance === "number" ? item.distance : null,
  }));
}

/**
 * Place v4: lấy tọa độ chính xác (lat/lng) từ ref_id của Autocomplete v4.
 */
export async function vietmapPlaceV4(refId, apiKey) {
  const key = String(apiKey || "").trim();
  const ref = String(refId || "").trim();
  if (!key || !ref) throw makeApiError("Thiếu ref_id hoặc VietMap API Key.");

  const params = new URLSearchParams([
    ["apikey", key],
    ["refid", ref],
  ]);
  const data = await fetchVietMapJson(`${VIETMAP_BASE}/api/place/v4?${params.toString()}`);
  const lat = Number(data?.lat);
  const lon = Number(data?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw makeApiError("VietMap Place v4 không trả về tọa độ hợp lệ.");
  }

  return {
    name: data.name || data.street || data.display || "Điểm đã chọn",
    display: data.display || data.address || "",
    street: data.street || "",
    lat,
    lon,
  };
}

/**
 * Reverse Geocoding v4: xác định tên đường / phường hiện tại từ tọa độ GPS.
 */
export async function vietmapReverseV4(lat, lon, apiKey) {
  const key = String(apiKey || "").trim();
  if (!key || apiState.servicesDegraded) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const params = new URLSearchParams([
    ["apikey", key],
    ["lat", String(lat)],
    ["lng", String(lon)],
    ["display_type", "5"],
  ]);
  const list = await fetchVietMapJson(`${VIETMAP_BASE}/api/reverse/v4?${params.toString()}`);
  const first = Array.isArray(list) ? list[0] : null;
  if (!first) return null;

  return {
    name: first.name || "",
    address: first.address || "",
    oldAddress: first.data_old?.address || "",
    display: first.display || first.name || first.address || "",
  };
}

/**
 * Route v4 dành riêng cho xe máy (vehicle=motorcycle).
 * points_encoded=false trả GeoJSON LineString theo thứ tự [lng, lat].
 */
export async function vietmapRouteV4(origin, dest, headingDeg, apiKey) {
  const key = String(apiKey || "").trim();
  if (!key || apiState.servicesDegraded) {
    throw makeApiError(apiState.lastReason || "VietMap Services đang tạm ngưng.", 423);
  }

  const params = new URLSearchParams([
    ["apikey", key],
    ["point", `${origin.lat},${origin.lon}`],
    ["point", `${dest.lat},${dest.lon}`],
    ["vehicle", "motorcycle"],
    ["points_encoded", "false"],
    ["time", new Date().toISOString()],
  ]);
  if (Number.isFinite(headingDeg) && headingDeg >= 0 && headingDeg <= 360) {
    params.set("heading", String(Math.round(headingDeg)));
  }

  const data = await fetchVietMapJson(`${VIETMAP_BASE}/api/route/v4?${params.toString()}`, 10000);
  const path = data?.paths?.[0];
  if (!path || !path.points?.coordinates?.length) {
    throw makeApiError("VietMap không trả về tọa độ tuyến.");
  }
  return path;
}
