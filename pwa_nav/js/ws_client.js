/**
 * ExactWsClient — Tùy chọn kết nối ESP32 / PC Simulator qua WebSocket.
 * Quan trọng: Khi chạy trên HTTPS (như GitHub Pages), chế độ MẶC ĐỊNH là Standalone (TẮT WebSocket)
 * để tránh lỗi Mixed Content, không bị treo "WS: Đang nối..." và không hao pin 4G trên iPhone.
 */
export class ExactWsClient {
  constructor(onStatusChange, onMessage) {
    this.ws = null;
    const isHttps = typeof location !== "undefined" && location.protocol === "https:";
    const defaultHost = typeof location !== "undefined" && location.hostname ? location.hostname : "localhost";

    this.isLocalHttp = !isHttps && /^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.)/.test(defaultHost);
    this.enabled =
      typeof localStorage !== "undefined" && localStorage.getItem("exact_ws_enabled") !== null
        ? localStorage.getItem("exact_ws_enabled") === "true"
        : this.isLocalHttp; // Chỉ tự bật khi chạy trên mạng LAN HTTP cục bộ

    this.url =
      (typeof localStorage !== "undefined" && localStorage.getItem("exact_ws_url")) ||
      (this.isLocalHttp ? `ws://${defaultHost}:8765` : "");

    this.onStatusChange = onStatusChange || (() => {});
    this.onMessage = onMessage || (() => {});
    this.reconnectTimer = null;
    this.wakeLock = null;
    this.manualDisconnect = !this.enabled;
    this.wakeLockEnabled = true;

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          if (this.wakeLockEnabled) this.keepScreenAwake();
          if (
            this.enabled &&
            this.url &&
            !this.manualDisconnect &&
            (!this.ws || this.ws.readyState !== WebSocket.OPEN)
          ) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = setTimeout(() => this.connect(), 400);
          }
        }
      });
    }
  }

  setEnabled(enable, customUrl) {
    this.enabled = Boolean(enable);
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("exact_ws_enabled", String(this.enabled));
    }
    if (customUrl !== undefined) {
      this.url = String(customUrl || "").trim();
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("exact_ws_url", this.url);
      }
    }
    if (!this.enabled) {
      this.disconnect();
    } else if (this.url) {
      this.connect(this.url);
    } else {
      this.onStatusChange("standalone", "");
    }
  }

  setWakeLockEnabled(enabled) {
    this.wakeLockEnabled = Boolean(enabled);
    if (!this.wakeLockEnabled && this.wakeLock) {
      this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    } else if (this.wakeLockEnabled) {
      this.keepScreenAwake();
    }
  }

  async keepScreenAwake() {
    if (!this.wakeLockEnabled) return false;
    if (typeof navigator !== "undefined" && "wakeLock" in navigator) {
      try {
        this.wakeLock = await navigator.wakeLock.request("screen");
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  connect(customUrl) {
    if (customUrl) {
      this.url = customUrl.trim();
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("exact_ws_url", this.url);
      }
    }
    if (!this.enabled || !this.url) {
      this.onStatusChange("standalone", "");
      return;
    }
    // Ngăn chặn lỗi Mixed Content trên Safari HTTPS gọi ws://
    if (
      typeof location !== "undefined" &&
      location.protocol === "https:" &&
      /^ws:\/\//i.test(this.url)
    ) {
      this.enabled = false;
      this.manualDisconnect = true;
      this.onStatusChange("blocked", this.url);
      return;
    }

    this.manualDisconnect = false;
    clearTimeout(this.reconnectTimer);

    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.close();
      } catch {
        // Ignore
      }
    }

    this.onStatusChange("connecting", this.url);
    try {
      this.ws = new WebSocket(this.url);
    } catch {
      this.onStatusChange("blocked", this.url);
      return;
    }

    this.ws.onopen = () => {
      this.onStatusChange("connected", this.url);
    };

    this.ws.onmessage = (evt) => {
      this.onMessage(evt.data);
    };

    this.ws.onclose = () => {
      if (!this.enabled || this.manualDisconnect) {
        this.onStatusChange("standalone", "");
        return;
      }
      this.onStatusChange("disconnected", this.url);
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.connect(), 2000);
    };

    this.ws.onerror = () => {
      try {
        this.ws?.close();
      } catch {
        // Ignore
      }
    };
  }

  disconnect() {
    this.manualDisconnect = true;
    clearTimeout(this.reconnectTimer);
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.onStatusChange("standalone", "");
  }

  isConnected() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  sendTelemetry(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }
}
