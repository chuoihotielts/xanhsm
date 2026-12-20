/**
 * ev_stations.js — Quét 1 chạm "Trạm sạc" & "Đổi pin" quanh vị trí GPS hiện tại:
 * 1. Khi có VietMap Services Key: gọi chính thức GET /api/search/v4 với
 *    layers=POI, circle_center=lat,lng, circle_radius=5000, focus=lat,lng, display_type=5
 *    rồi giải tọa độ tối đa 6 ref_id gần nhất qua Place v4 (KHÔNG hotlink API nội bộ tools.vietmap.vn/live).
 * 2. Khi chưa có Key hoặc lỗi 401/403/423: fallback miễn phí sang Photon OSM (amenity:charging_station, bbox TP.HCM)
 *    kết hợp dữ liệu tham khảo TP.HCM ./data/hcmc_ev_stations.json.
 * 3. Cache tạm 5 phút (RAM + localStorage) theo ô lưới ~500m để phản hồi tức thì & tiết kiệm quota.
 */
import { fastDistM } from "./alerts_engine.js";
import { getVietMapStatus, markVietMapServicesDegraded, vietmapPlaceV4 } from "./vietmap_api.js";

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 phút
const CACHE_PREFIX = "exact_ev_cache_v1_";
const DEFAULT_RADIUS_M = 5000;
const VIETMAP_BASE = "https://maps.vietmap.vn";
const HCMC_BBOX = "106.50,10.60,106.90,10.95";

const memCache = new Map();
let localFallbackStations = [];

export function setLocalEvStations(list) {
  localFallbackStations = Array.isArray(list) ? list : [];
}

export function formatEvDistance(distM) {
  const m = Math.max(0, Math.round(Number(distM) || 0));
  if (m >= 1000) return `${(m / 1000).toFixed(1)} km`;
  return `${m} m`;
}

function makeCacheKey(category, lat, lon, hasKey) {
  const gLat = Math.round(lat * 200) / 200; // ~550m grid
  const gLon = Math.round(lon * 200) / 200;
  return `${CACHE_PREFIX}${hasKey ? "vm" : "osm"}_${category}_${gLat}_${gLon}`;
}

function readCache(key) {
  const now = Date.now();
  const hit = memCache.get(key);
  if (hit && now - hit.ts < CACHE_TTL_MS) return hit.data;

  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && now - parsed.ts < CACHE_TTL_MS && Array.isArray(parsed.data)) {
        memCache.set(key, parsed);
        return parsed.data;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function writeCache(key, data) {
  const entry = { ts: Date.now(), data };
  memCache.set(key, entry);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, JSON.stringify(entry));
    }
  } catch {
    // Ignore quota errors
  }
}

function deduplicateStations(stations, originLat, originLon) {
  const sorted = stations
    .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
    .map((s) => ({
      ...s,
      distM: Math.round(fastDistM(originLat, originLon, s.lat, s.lon)),
    }))
    .sort((a, b) => a.distM - b.distM);

  const kept = [];
  for (const s of sorted) {
    const dup = kept.some((k) => fastDistM(k.lat, k.lon, s.lat, s.lon) < 60);
    if (!dup) kept.push(s);
  }
  return kept;
}

async function searchVietMapEvV4(category, lat, lon, apiKey, radiusM = DEFAULT_RADIUS_M) {
  const keywords =
    category === "swap"
      ? ["trạm đổi pin", "tủ đổi pin VinFast"]
      : ["trạm sạc VinFast", "trạm sạc xe điện"];

  const rawHits = [];
  for (const kw of keywords) {
    const params = new URLSearchParams([
      ["apikey", apiKey],
      ["text", kw],
      ["focus", `${lat},${lon}`],
      ["layers", "POI"],
      ["circle_center", `${lat},${lon}`],
      ["circle_radius", String(radiusM)],
      ["display_type", "5"],
    ]);
    const res = await fetch(`${VIETMAP_BASE}/api/search/v4?${params.toString()}`, {
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(7000) : undefined,
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 423) {
        markVietMapServicesDegraded(`HTTP ${res.status}`);
      }
      throw new Error(`VietMap Search v4 HTTP ${res.status}`);
    }
    const list = await res.json();
    if (Array.isArray(list)) {
      rawHits.push(...list);
    }
    if (rawHits.length >= 6) break;
  }

  // Giới hạn gọi Place v4 cho tối đa 6 kết quả gần nhất (tiết kiệm quota, sau đó cache 5 phút)
  const topRefs = rawHits
    .filter((item) => item?.ref_id)
    .sort((a, b) => (a.distance ?? 99) - (b.distance ?? 99))
    .slice(0, 6);

  const resolved = [];
  for (const item of topRefs) {
    try {
      const place = await vietmapPlaceV4(item.ref_id, apiKey);
      resolved.push({
        id: `vm-${item.ref_id.slice(-10)}`,
        type: category,
        name: place.name || item.name || (category === "swap" ? "Trạm đổi pin" : "Trạm sạc EV"),
        address: item.address || place.display || "",
        lat: place.lat,
        lon: place.lon,
        source: "VietMap",
      });
    } catch {
      // Bỏ qua item lẻ lỗi
    }
  }
  return resolved;
}

async function searchPhotonOsmEv(category, lat, lon) {
  const query = category === "swap" ? "doi pin" : "VinFast";
  const url =
    `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}` +
    `&bbox=${HCMC_BBOX}&osm_tag=amenity:charging_station&limit=10`;

  const res = await fetch(url, {
    signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined,
  });
  if (!res.ok) return [];
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("json")) return [];
  const data = await res.json();
  if (!Array.isArray(data?.features)) return [];

  return data.features
    .filter((f) => f?.geometry?.coordinates?.length === 2)
    .map((f, idx) => {
      const p = f.properties || {};
      const [pLon, pLat] = f.geometry.coordinates;
      return {
        id: `osm-${p.osm_id || idx}`,
        type: category,
        name: p.name || (category === "swap" ? "Trạm đổi pin EV" : "Trạm sạc EV"),
        address: [p.street, p.district, p.city].filter(Boolean).join(", "),
        lat: Number(pLat),
        lon: Number(pLon),
        source: "OSM",
      };
    });
}

export async function findNearbyEvStations({
  category = "charge", // "charge" | "swap"
  lat = 10.7721,
  lon = 106.6983,
  apiKey = "",
  limit = 10,
} = {}) {
  const key = String(apiKey || "").trim();
  const canUseVm = Boolean(key && !getVietMapStatus().servicesDegraded);
  const cacheKey = makeCacheKey(category, lat, lon, canUseVm);

  const cached = readCache(cacheKey);
  if (cached) {
    return cached.slice(0, limit);
  }

  let results = [];
  let sourceLabel = "OSM";

  if (canUseVm) {
    try {
      results = await searchVietMapEvV4(category, lat, lon, key, DEFAULT_RADIUS_M);
      if (results.length) sourceLabel = "VietMap";
    } catch {
      // Fallback mượt sang OSM + dữ liệu cục bộ TP.HCM
    }
  }

  if (!results.length) {
    try {
      const osmHits = await searchPhotonOsmEv(category, lat, lon);
      results.push(...osmHits);
    } catch {
      // Không log lỗi đỏ console; dùng dữ liệu tham khảo cục bộ
    }
    const localHits = localFallbackStations
      .filter((s) => s.type === category)
      .map((s) => ({ ...s, source: s.source || "Tham khảo TP.HCM" }));
    results.push(...localHits);
    sourceLabel = "OSM + TP.HCM";
  }

  const deduped = deduplicateStations(results, lat, lon).slice(0, limit);
  if (deduped.length) {
    writeCache(cacheKey, deduped);
  }
  deduped.sourceLabel = sourceLabel;
  return deduped;
}
