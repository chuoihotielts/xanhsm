import { RTE1_KIND } from "./rte1_encoder.js";
import {
  getVietMapStatus,
  resetVietMapStatus,
  vietmapAutocompleteV4,
  vietmapPlaceV4,
  vietmapReverseV4,
  vietmapRouteV4,
} from "./vietmap_api.js";

export {
  getVietMapStatus,
  resetVietMapStatus,
  vietmapAutocompleteV4,
  vietmapPlaceV4,
  vietmapReverseV4,
};

/**
 * Định tuyến xe máy TP.HCM:
 * - Điểm nóng Xanh SM TP.HCM có sẵn để test 1 chạm
 * - Dán nhanh tọa độ / link Google Maps (kể cả link rút gọn maps.app.goo.gl qua /api/resolve-url)
 * - Ưu tiên VietMap Routing API v4 (vehicle=motorcycle) -> Máy chủ OSRM xe máy riêng (X-Route-Key) -> OSRM công cộng
 */

export const HCMC_DEFAULT_ORIGIN = {
  name: "Chợ Bến Thành (Q.1)",
  lat: 10.7721,
  lon: 106.6983,
};

export const HCMC_HOTSPOTS = [
  { id: "tsn", name: "Sân bay Tân Sơn Nhất", lat: 10.8185, lon: 106.6588 },
  { id: "bxmdm", name: "Bến xe Miền Đông mới", lat: 10.8794, lon: 106.8142 },
  { id: "benthanh", name: "Chợ Bến Thành", lat: 10.7721, lon: 106.6983 },
  { id: "landmark", name: "Landmark 81", lat: 10.7950, lon: 106.7219 },
  { id: "pmh", name: "Phú Mỹ Hưng (Q.7)", lat: 10.7292, lon: 106.7216 },
  { id: "bxmt", name: "Bến xe Miền Tây", lat: 10.7405, lon: 106.6184 },
  { id: "gasaigon", name: "Ga Sài Gòn", lat: 10.7824, lon: 106.6776 },
  { id: "hangxanh", name: "Ngã tư Hàng Xanh", lat: 10.8012, lon: 106.7118 },
];

export function stripVietnameseAccents(str) {
  if (!str) return "";
  return String(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseQuickInput(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return { type: "empty" };

  // 1. Tọa độ thuần: "10.7769, 106.7009" hoặc "10.7769 106.7009"
  const coordMatch = text.match(/^(-?\d{1,2}\.\d+)\s*[,\s]\s*(-?\d{1,3}\.\d+)$/);
  if (coordMatch) {
    const lat = Number(coordMatch[1]);
    const lon = Number(coordMatch[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { type: "coords", lat, lon, label: `${lat.toFixed(5)}, ${lon.toFixed(5)}` };
    }
  }

  // 2. Link Google Maps có sẵn tọa độ
  const urlCoordPatterns = [
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /[?&](?:q|ll|destination|daddr)=(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
  ];
  for (const re of urlCoordPatterns) {
    const m = decodeURIComponent(text).match(re);
    if (m) {
      const lat = Number(m[1]);
      const lon = Number(m[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        const placeMatch = decodeURIComponent(text).match(/\/place\/([^/@?]+)/);
        const label = placeMatch ? placeMatch[1].replace(/\+/g, " ") : "Điểm từ Google Maps";
        return { type: "coords", lat, lon, label };
      }
    }
  }

  // 3. Link rút gọn cần server giải mã redirect
  if (/https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl|maps\.google\.com|www\.google\.com)/i.test(text)) {
    const urlMatch = text.match(/https?:\/\/\S+/i);
    return { type: "short_url", url: urlMatch ? urlMatch[0] : text };
  }

  // 4. Từ khóa tên đường / địa danh TP.HCM
  return { type: "query", query: text };
}

export async function resolveDestinationInput(rawText) {
  const parsed = parseQuickInput(rawText);
  if (parsed.type === "empty") {
    throw new Error("Vui lòng nhập địa chỉ, tọa độ hoặc dán link Google Maps.");
  }

  if (parsed.type === "coords") {
    return { name: parsed.label, lat: parsed.lat, lon: parsed.lon };
  }

  if (parsed.type === "short_url") {
    if (IS_STATIC_HOST) {
      throw new Error("Link rút gọn cần mở bằng Google Maps để lấy link đầy đủ có tọa độ (@lat,lon), hoặc nhập tên đường TP.HCM.");
    }
    const res = await fetch(`./api/resolve-url?url=${encodeURIComponent(parsed.url)}`);
    const data = await res.json();
    if (!res.ok || !data.coords) {
      throw new Error(data.error || "Không tách được tọa độ từ link Google Maps này.");
    }
    return {
      name: "Điểm Google Maps",
      lat: data.coords.lat,
      lon: data.coords.lon,
    };
  }

  // Tìm nhanh trong các điểm nóng TP.HCM trước khi gọi mạng
  const lower = parsed.query.toLowerCase();
  const localHit = HCMC_HOTSPOTS.find((h) => h.name.toLowerCase().includes(lower));
  if (localHit) {
    return { name: localHit.name, lat: localHit.lat, lon: localHit.lon };
  }

  const results = await geocodeHcmc(parsed.query);
  if (!results.length) {
    throw new Error(`Không tìm thấy "${parsed.query}" tại TP.HCM.`);
  }
  return results[0];
}

const IS_STATIC_HOST =
  typeof location !== "undefined" &&
  (/github\.io$/i.test(location.hostname) || location.protocol === "file:");

export async function geocodeHcmc(query) {
  if (!IS_STATIC_HOST) {
    try {
      const res = await fetch(`./api/geocode?q=${encodeURIComponent(query)}`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.results) && data.results.length) {
          return data.results;
        }
      }
    } catch {
      // Fallback sang Photon / Nominatim trực tiếp
    }
  }

  try {
    const photonUrl =
      `https://photon.komoot.io/api/?q=${encodeURIComponent(query + " Ho Chi Minh")}` +
      "&lat=10.7769&lon=106.7009&limit=5";
    const resp = await fetch(photonUrl);
    if (resp.ok) {
      const geo = await resp.json();
      if (geo.features?.length) {
        return geo.features.map((f) => ({
          name: f.properties?.name || f.properties?.street || query,
          displayName: [f.properties?.name, f.properties?.street, f.properties?.district, f.properties?.city]
            .filter(Boolean)
            .join(", "),
          lat: f.geometry.coordinates[1],
          lon: f.geometry.coordinates[0],
        }));
      }
    }
  } catch {
    // Fallback Nominatim
  }

  const nomUrl =
    "https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=vn&bounded=1" +
    "&viewbox=106.35,11.16,107.03,10.35&limit=5" +
    `&q=${encodeURIComponent(query + ", TP. Hồ Chí Minh")}`;
  const nomRes = await fetch(nomUrl);
  if (!nomRes.ok) return [];
  const list = await nomRes.json();
  return (list || []).map((item) => ({
    name: item.name || String(item.display_name || query).split(",")[0],
    displayName: item.display_name || query,
    lat: Number(item.lat),
    lon: Number(item.lon),
  }));
}

/**
 * Chuẩn hóa turn_type khớp ws_bridge.h (0..4) và giữ đầy đủ rte1Kind (0..10) cho ESP32 NavESP.
 */
function mapVietMapSignToTurnType(sign) {
  switch (Number(sign)) {
    case 4:
      return 4;
    case -1:
    case -2:
    case -3:
      return 1;
    case 1:
    case 2:
    case 3:
      return 2;
    case -7:
    case 7:
    case -8:
    case 8:
      return 3;
    default:
      return 0;
  }
}

function mapVietMapSignToRte1Kind(sign) {
  switch (Number(sign)) {
    case 1:
      return RTE1_KIND.SLIGHT_RIGHT;
    case 2:
      return RTE1_KIND.RIGHT;
    case 3:
      return RTE1_KIND.SHARP_RIGHT;
    case -1:
      return RTE1_KIND.SLIGHT_LEFT;
    case -2:
      return RTE1_KIND.LEFT;
    case -3:
      return RTE1_KIND.SHARP_LEFT;
    case 4:
      return RTE1_KIND.ARRIVE;
    case 6:
      return RTE1_KIND.ROUNDABOUT;
    case -7:
    case 7:
    case -8:
    case 8:
      return RTE1_KIND.UTURN;
    default:
      return RTE1_KIND.STRAIGHT;
  }
}

function mapOsrmManeuverToTurnType(maneuver) {
  if (!maneuver) return 0;
  if (maneuver.type === "arrive") return 4;
  const mod = maneuver.modifier || "";
  if (mod.includes("uturn")) return 3;
  if (mod.includes("left")) return 1;
  if (mod.includes("right")) return 2;
  return 0;
}

function mapOsrmManeuverToRte1Kind(maneuver) {
  if (!maneuver) return RTE1_KIND.STRAIGHT;
  const t = maneuver.type || "";
  const mod = maneuver.modifier || "straight";
  if (t === "depart") return RTE1_KIND.DEPART;
  if (t === "arrive") return RTE1_KIND.ARRIVE;
  if (t === "roundabout" || t === "rotary" || t === "roundabout turn") return RTE1_KIND.ROUNDABOUT;
  switch (mod) {
    case "slight right":
      return RTE1_KIND.SLIGHT_RIGHT;
    case "right":
      return RTE1_KIND.RIGHT;
    case "sharp right":
      return RTE1_KIND.SHARP_RIGHT;
    case "uturn":
      return RTE1_KIND.UTURN;
    case "sharp left":
      return RTE1_KIND.SHARP_LEFT;
    case "left":
      return RTE1_KIND.LEFT;
    case "slight left":
      return RTE1_KIND.SLIGHT_LEFT;
    default:
      return RTE1_KIND.STRAIGHT;
  }
}

function viManeuverLabel(turnType, streetName) {
  const street = streetName ? ` vào ${streetName}` : "";
  switch (turnType) {
    case 1:
      return `Rẽ trái${street}`;
    case 2:
      return `Rẽ phải${street}`;
    case 3:
      return `Quay đầu${street}`;
    case 4:
      return "Đã tới điểm trả/đón khách";
    default:
      return streetName ? `Đi thẳng theo ${streetName}` : "Đi thẳng";
  }
}

function findClosestCoordIndex(coords, targetLat, targetLon, startIdx = 0) {
  let bestIdx = startIdx;
  let bestD = Infinity;
  for (let i = startIdx; i < coords.length; i++) {
    const dLat = coords[i][0] - targetLat;
    const dLon = coords[i][1] - targetLon;
    const d2 = dLat * dLat + dLon * dLon;
    if (d2 < bestD) {
      bestD = d2;
      bestIdx = i;
    }
  }
  return bestIdx;
}

async function routeWithVietMap(origin, dest, apiKey, headingDeg = null) {
  const path = await vietmapRouteV4(origin, dest, headingDeg, apiKey);

  const coords = path.points.coordinates.map(([lon, lat]) => [lat, lon]);
  const rawInst = Array.isArray(path.instructions) ? path.instructions : [];
  const steps = rawInst.map((inst) => {
    const turnType = mapVietMapSignToTurnType(inst.sign);
    const rte1Kind = mapVietMapSignToRte1Kind(inst.sign);
    const exit = Number(inst.exit_number || 0);
    const street = inst.street_name || inst.text || "";
    const coordIdx = Array.isArray(inst.interval) ? inst.interval[0] : 0;
    return {
      turnType,
      rte1Kind,
      exit,
      street,
      instruction: inst.text || viManeuverLabel(turnType, street),
      distM: Math.round(inst.distance || 0),
      loc: coords[coordIdx] || coords[0],
      coordIdx,
    };
  });

  return {
    engine: "VietMap v4 (Xe máy)",
    coords,
    distanceM: Math.round(path.distance || 0),
    durationS: Math.round((path.time || 0) / 1000),
    steps,
  };
}

async function routeWithOsrm(origin, dest, customUrl = "", customKey = "") {
  const base = (customUrl || "https://router.project-osrm.org").replace(/\/+$/, "");
  const url =
    `${base}/route/v1/driving/` +
    `${origin.lon},${origin.lat};${dest.lon},${dest.lat}` +
    `?overview=full&geometries=geojson&steps=true`;

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), customUrl ? 4000 : 10000) : null;
  const headers = customKey ? { "X-Route-Key": customKey } : {};

  let res;
  try {
    res = await fetch(url, { headers, signal: controller?.signal });
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
  const data = await res.json();
  const route = data?.routes?.[0];
  if (!route || !route.geometry?.coordinates?.length) {
    throw new Error("OSRM không tìm thấy tuyến đường.");
  }

  const coords = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
  const legSteps = route.legs?.[0]?.steps || [];
  let cursor = 0;
  const steps = legSteps.map((s) => {
    const turnType = mapOsrmManeuverToTurnType(s.maneuver);
    const rte1Kind = mapOsrmManeuverToRte1Kind(s.maneuver);
    const exit = rte1Kind === RTE1_KIND.ROUNDABOUT ? Number(s.maneuver?.exit || 0) : 0;
    const street = s.name || "";
    const [mLon, mLat] = s.maneuver?.location || [coords[0][1], coords[0][0]];
    cursor = findClosestCoordIndex(coords, mLat, mLon, cursor);
    return {
      turnType,
      rte1Kind,
      exit,
      street,
      instruction: viManeuverLabel(turnType, street),
      distM: Math.round(s.distance || 0),
      loc: [mLat, mLon],
      coordIdx: cursor,
    };
  });

  return {
    engine: customUrl ? "OSRM Xe máy riêng" : "OSRM (Fallback Xe máy)",
    coords,
    distanceM: Math.round(route.distance || 0),
    durationS: Math.round(route.duration || 0),
    steps,
  };
}

export async function fetchMotorcycleRoute(origin, dest, options = "") {
  const opts =
    typeof options === "string"
      ? { vietmapApiKey: options, customOsrmUrl: "", customOsrmKey: "", heading: null }
      : options || {};

  let fallbackReason = "";
  const trimmedKey = String(opts.vietmapApiKey || "").trim();
  if (trimmedKey) {
    try {
      return await routeWithVietMap(origin, dest, trimmedKey, opts.heading);
    } catch (err) {
      fallbackReason = err.message || "VietMap lỗi";
      console.warn("[EXACT-ROUTE] VietMap lỗi, tự động chuyển OSRM:", fallbackReason);
    }
  }

  const customOsrm = String(opts.customOsrmUrl || "").trim();
  if (customOsrm) {
    try {
      const r = await routeWithOsrm(origin, dest, customOsrm, String(opts.customOsrmKey || "").trim());
      return fallbackReason ? { ...r, fallbackReason } : r;
    } catch (err) {
      console.warn("[EXACT-ROUTE] Máy chủ OSRM riêng lỗi/quá 4s, chuyển về OSRM công cộng:", err.message);
    }
  }

  const fallback = await routeWithOsrm(origin, dest);
  return fallbackReason ? { ...fallback, fallbackReason } : fallback;
}
