/**
 * Bộ đóng/mở gói nhị phân RTE1 (100% tương thích firmware_c / quangvd917/esp32_nav route_bin.py & route_nav.c):
 *   Header : "RTE1" (4B) + u32 n_pts
 *   Points : n_pts * (i32 lat_e7, i32 lon_e7) [little-endian]
 *   Steps  : u16 n_steps + n_steps * (u32 pt_index, u8 kind, u8 exit, u8 len, len bytes UTF-8)
 *   CRC32  : Chuẩn IEEE 802.3 (0xEDB88320, khớp zlib.crc32 & esp_rom_crc32_le)
 */

export const RTE1_KIND = {
  STRAIGHT: 0,
  SLIGHT_RIGHT: 1,
  RIGHT: 2,
  SHARP_RIGHT: 3,
  UTURN: 4,
  SHARP_LEFT: 5,
  LEFT: 6,
  SLIGHT_LEFT: 7,
  ROUNDABOUT: 8,
  ARRIVE: 9,
  DEPART: 10,
};

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function uint8ToBase64(bytes) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToUint8(b64) {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function encodeRte1(route) {
  const coords = Array.isArray(route?.coords) ? route.coords : [];
  if (coords.length < 2) {
    throw new Error("Tuyến phải có ít nhất 2 điểm tọa độ để đóng gói RTE1.");
  }

  const encoder = new TextEncoder();
  const steps = Array.isArray(route?.steps) ? route.steps : [];
  const encodedSteps = steps.map((s) => {
    const rawName = String(s.street || s.instruction || "");
    let nameBytes = encoder.encode(rawName);
    if (nameBytes.length > 255) {
      nameBytes = nameBytes.subarray(0, 255);
    }
    const idx = Math.max(0, Math.min(coords.length - 1, Number(s.coordIdx) || 0));
    const kind = Math.max(0, Math.min(10, Number(s.rte1Kind ?? s.turnType ?? 0)));
    const exit = Math.max(0, Math.min(255, Number(s.exit) || 0));
    return { idx, kind, exit, nameBytes };
  });

  const stepsSize = encodedSteps.reduce((acc, s) => acc + 7 + s.nameBytes.length, 0);
  const totalSize = 8 + coords.length * 8 + 2 + stepsSize;
  const buf = new ArrayBuffer(totalSize);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);

  // Magic "RTE1"
  u8[0] = 0x52; // R
  u8[1] = 0x54; // T
  u8[2] = 0x45; // E
  u8[3] = 0x31; // 1
  view.setUint32(4, coords.length, true);

  let off = 8;
  for (let i = 0; i < coords.length; i++) {
    const latE7 = Math.round(coords[i][0] * 1e7);
    const lonE7 = Math.round(coords[i][1] * 1e7);
    view.setInt32(off, latE7, true);
    view.setInt32(off + 4, lonE7, true);
    off += 8;
  }

  view.setUint16(off, encodedSteps.length, true);
  off += 2;

  for (const st of encodedSteps) {
    view.setUint32(off, st.idx, true);
    u8[off + 4] = st.kind;
    u8[off + 5] = st.exit;
    u8[off + 6] = st.nameBytes.length;
    u8.set(st.nameBytes, off + 7);
    off += 7 + st.nameBytes.length;
  }

  const crc = crc32(u8);
  return {
    bytes: u8,
    crc32: crc,
    crcHex: `0x${crc.toString(16).toUpperCase().padStart(8, "0")}`,
    base64: uint8ToBase64(u8),
    sizeBytes: u8.length,
    pointCount: coords.length,
    stepCount: encodedSteps.length,
  };
}

export function decodeRte1(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 10) {
    return { valid: false, error: "Gói RTE1 quá ngắn" };
  }
  if (bytes[0] !== 0x52 || bytes[1] !== 0x54 || bytes[2] !== 0x45 || bytes[3] !== 0x31) {
    return { valid: false, error: "Sai magic header (không phải RTE1)" };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nPts = view.getUint32(4, true);
  if (nPts < 2 || bytes.length < 8 + nPts * 8 + 2) {
    return { valid: false, error: "Số điểm tọa độ RTE1 không hợp lệ" };
  }

  const pts = [];
  let off = 8;
  for (let i = 0; i < nPts; i++) {
    const lat = view.getInt32(off, true) * 1e-7;
    const lon = view.getInt32(off + 4, true) * 1e-7;
    pts.push([lat, lon]);
    off += 8;
  }

  const nSteps = view.getUint16(off, true);
  off += 2;
  const decoder = new TextDecoder("utf-8");
  const steps = [];

  for (let i = 0; i < nSteps; i++) {
    if (off + 7 > bytes.length) {
      return { valid: false, error: "Thiếu header bước rẽ RTE1" };
    }
    const idx = view.getUint32(off, true);
    const kind = bytes[off + 4];
    const exit = bytes[off + 5];
    const len = bytes[off + 6];
    off += 7;
    if (off + len > bytes.length) {
      return { valid: false, error: "Tên đường bước rẽ bị cắt cụt" };
    }
    const name = decoder.decode(bytes.subarray(off, off + len));
    off += len;
    steps.push({ idx, kind, exit, name });
  }

  return {
    valid: true,
    pts,
    steps,
    crc32: crc32(bytes),
  };
}
