/**
 * hlp1_bridge.js — Cầu nối giao thức mở HLP/1 (HudLink / Waze Mod / Lily HUD):
 * - BLE Service UUID cố định:        8a7e0001-4d6e-4c48-9a9d-484c504c0001
 * - BLE TX (Phone -> HUD, Write):    8a7e0002-4d6e-4c48-9a9d-484c504c0001
 * - BLE RX (HUD -> Phone, Notify):   8a7e0003-4d6e-4c48-9a9d-484c504c0001
 * - Định dạng gói: JSON Lines (kết thúc bằng '\n'), tự cắt chunk <= 180 byte an toàn MTU
 * - Tự phát hiện hỗ trợ Web Bluetooth (Chrome Android / Edge / Bluefy iOS);
 *   trên Safari iOS chuẩn sẽ báo rõ và gợi ý dùng Wi-Fi WebSocket Bridge / exact_ios_app.
 */

export const HLP1_BLE_SERVICE_UUID = "8a7e0001-4d6e-4c48-9a9d-484c504c0001";
export const HLP1_BLE_TX_CHAR_UUID = "8a7e0002-4d6e-4c48-9a9d-484c504c0001";
export const HLP1_BLE_RX_CHAR_UUID = "8a7e0003-4d6e-4c48-9a9d-484c504c0001";
export const HLP1_SPP_UUID = "00001101-0000-1000-8000-00805f9b34fb";

const DEFAULT_BLE_CHUNK_BYTES = 180;

export function buildHlp1Packet({
  navActive = false,
  speedKmh = 0,
  speedLimitKmh = 0,
  overspeed = false,
  turnType = 0,
  turnDistM = 0,
  turnStreet = "",
  etaMin = 0,
  remainM = 0,
  alertKind = 0,
  alertDistM = 0,
  tsMs = Date.now(),
} = {}) {
  const pkt = {
    v: 1,
    t: "s",
    nav: navActive ? 1 : 0,
    spd: Math.max(0, Math.round(Number(speedKmh) || 0)),
    lim: Math.max(0, Math.round(Number(speedLimitKmh) || 0)),
    over: overspeed ? 1 : 0,
    trn: Math.max(0, Math.round(Number(turnType) || 0)),
    dst: Math.max(0, Math.round(Number(turnDistM) || 0)),
    st: String(turnStreet || "").slice(0, 48),
    ts: Math.round(Number(tsMs) || 0),
  };
  if (etaMin > 0) pkt.eta = Math.round(etaMin);
  if (remainM > 0) pkt.rm = Math.round(remainM);
  if (alertKind > 0 && alertDistM > 0) {
    pkt.alr = Math.round(alertKind);
    pkt.alrd = Math.round(alertDistM);
  }
  return pkt;
}

export function formatHlp1Line(packet) {
  return `${JSON.stringify(packet)}\n`;
}

export function chunkUtf8Bytes(text, maxChunkBytes = DEFAULT_BLE_CHUNK_BYTES) {
  const encoder = new TextEncoder();
  const data = encoder.encode(String(text || ""));
  const size = Math.max(20, Math.min(512, maxChunkBytes));
  const chunks = [];
  for (let i = 0; i < data.length; i += size) {
    chunks.push(data.slice(i, i + size));
  }
  return chunks;
}

export function isWebBluetoothSupported() {
  return typeof navigator !== "undefined" && typeof navigator.bluetooth?.requestDevice === "function";
}

export class Hlp1BleBridge {
  constructor(onStatusChange) {
    this.onStatusChange = onStatusChange || (() => {});
    this.device = null;
    this.server = null;
    this.txChar = null;
    this.rxChar = null;
    this.connected = false;
    this.deviceName = "";
    this.writing = false;
    this.pendingLine = null;
    this.lastLine = "";
    this.lastSendMs = 0;
    this.minIntervalMs = 150;
    this.rxBuffer = "";
    this.onHudMessage = null;
  }

  getStatusText() {
    if (this.connected) return `Đã kết nối BLE: ${this.deviceName || "HUD HLP/1"}`;
    if (!isWebBluetoothSupported()) {
      return "Trình duyệt này không có Web Bluetooth (Safari iOS chặn BLE). Hãy dùng Chrome Android / Bluefy iOS, hoặc bật chế độ Wi-Fi Bridge.";
    }
    return "Sẵn sàng quét Lily HUD (chế độ Waze Mod) / ESP32 HLP/1.";
  }

  async connect() {
    if (!isWebBluetoothSupported()) {
      this.onStatusChange("unsupported", this.getStatusText());
      return false;
    }

    try {
      this.onStatusChange("connecting", "Đang mở hộp thoại quét Bluetooth BLE...");
      const device = await navigator.bluetooth.requestDevice({
        filters: [
          { services: [HLP1_BLE_SERVICE_UUID] },
          { namePrefix: "lilybox" },
          { namePrefix: "Lily" },
          { namePrefix: "WazeHUD" },
          { namePrefix: "EXACT" },
          { namePrefix: "ESP32" },
        ],
        optionalServices: [HLP1_BLE_SERVICE_UUID],
      });

      this.device = device;
      this.deviceName = device.name || "HUD HLP/1";
      device.addEventListener("gattserverdisconnected", () => {
        this.connected = false;
        this.txChar = null;
        this.rxChar = null;
        this.onStatusChange("disconnected", `Đã ngắt kết nối ${this.deviceName}`);
      });

      this.server = await device.gatt.connect();
      const service = await this.server.getPrimaryService(HLP1_BLE_SERVICE_UUID);
      this.txChar = await service.getCharacteristic(HLP1_BLE_TX_CHAR_UUID);

      try {
        this.rxChar = await service.getCharacteristic(HLP1_BLE_RX_CHAR_UUID);
        await this.rxChar.startNotifications();
        this.rxChar.addEventListener("characteristicvaluechanged", (e) => {
          const val = e.target?.value;
          if (!val) return;
          const chunk = new TextDecoder().decode(val);
          this.rxBuffer += chunk;
          let nlIdx;
          while ((nlIdx = this.rxBuffer.indexOf("\n")) !== -1) {
            const line = this.rxBuffer.slice(0, nlIdx).trim();
            this.rxBuffer = this.rxBuffer.slice(nlIdx + 1);
            if (line && this.onHudMessage) this.onHudMessage(line);
          }
        });
      } catch {
        // RX characteristic là tùy chọn trên một số firmware HUD tối giản
      }

      this.connected = true;
      this.onStatusChange("connected", this.getStatusText());
      return true;
    } catch (err) {
      this.connected = false;
      const msg =
        err?.name === "NotFoundError"
          ? "Đã hủy chọn thiết bị Bluetooth."
          : err?.name === "NetworkError"
            ? "Thiết bị không hỗ trợ dịch vụ HLP/1 (8a7e0001-...). Trên Lily Box hãy chọn Nguồn dữ liệu: Waze Mod."
            : `Lỗi kết nối BLE: ${err?.message || err}`;
      this.onStatusChange("error", msg);
      return false;
    }
  }

  disconnect() {
    this.pendingLine = null;
    this.connected = false;
    try {
      if (this.device?.gatt?.connected) {
        this.device.gatt.disconnect();
      }
    } catch {
      // Ignore disconnect errors
    }
    this.txChar = null;
    this.rxChar = null;
    this.onStatusChange("disconnected", "Đã ngắt kết nối HUD HLP/1.");
  }

  sendPacket(packet) {
    const line = formatHlp1Line(packet);
    this.lastLine = line.trim();
    if (!this.connected || !this.txChar) return false;

    const now = Date.now();
    if (now - this.lastSendMs < this.minIntervalMs) {
      this.pendingLine = line;
      return false;
    }
    this.lastSendMs = now;
    this._enqueueWrite(line);
    return true;
  }

  async _enqueueWrite(line) {
    if (this.writing) {
      // Coalesce: chỉ giữ gói mới nhất để không bị trễ trên BLE
      this.pendingLine = line;
      return;
    }
    this.writing = true;
    try {
      const chunks = chunkUtf8Bytes(line, DEFAULT_BLE_CHUNK_BYTES);
      for (const chunk of chunks) {
        if (!this.connected || !this.txChar) break;
        if (typeof this.txChar.writeValueWithResponse === "function") {
          await this.txChar.writeValueWithResponse(chunk);
        } else {
          await this.txChar.writeValue(chunk);
        }
      }
    } catch (err) {
      if (String(err?.message || "").toLowerCase().includes("gatt")) {
        this.connected = false;
        this.onStatusChange("disconnected", "Mất kết nối GATT với HUD.");
      }
    } finally {
      this.writing = false;
      if (this.pendingLine && this.connected && this.txChar) {
        const next = this.pendingLine;
        this.pendingLine = null;
        this.lastSendMs = Date.now();
        this._enqueueWrite(next);
      }
    }
  }
}
