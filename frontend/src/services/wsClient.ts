import { WS_BASE, getToken } from "./api";
import type { WsEvent, WsRole } from "../types/api";

const STAFF_ROLES = new Set<WsRole>(["counter", "doctor", "pharmacy", "emergency", "admin", "monitor"]);
const OFFLINE_GRACE_MS = 4000;

export interface ConnectionState {
  online: boolean;
  outage: boolean;
  reconnecting: boolean;
  /** a live socket is wanted on this page; pages without one show no online/offline state at all */
  watching: boolean;
}

const state: ConnectionState = {
  online: false,
  outage: false,
  reconnecting: false,
  watching: false,
};
let watchers = 0;

let graceTimer: number | null = null;
const listeners = new Set<(s: ConnectionState) => void>();

function notify(): void {
  const snap = { ...state };
  listeners.forEach((fn) => fn(snap));
}

export function onConnectionChange(fn: (s: ConnectionState) => void): () => void {
  listeners.add(fn);
  fn({ ...state });
  return () => {
    listeners.delete(fn);
  };
}

export function connectionState(): ConnectionState {
  return { ...state };
}

export function setOutage(v: boolean): void {
  state.outage = Boolean(v);
  notify();
}

export interface ConnectWsCallbacks {
  onEvent?: (evt: WsEvent) => void;
  onOpen?: () => void;
  onClose?: (e: CloseEvent) => void;
}

export interface WsHandle {
  close: () => void;
  reconnect: () => void;
}

export function connectWS(role: WsRole, callbacks: ConnectWsCallbacks = {}): WsHandle {
  const { onEvent, onOpen, onClose } = callbacks;
  watchers += 1;
  state.watching = true;
  if (!state.online) {
    // connecting: not "offline" yet — only after a grace period without a connection
    state.reconnecting = true;
    if (graceTimer !== null) window.clearTimeout(graceTimer);
    graceTimer = window.setTimeout(() => {
      if (!state.online) {
        state.reconnecting = false;
        notify();
      }
    }, OFFLINE_GRACE_MS);
  }
  notify();
  let ws: WebSocket | null = null;
  let retry = 0;
  let closed = false;
  let ping: number | null = null;
  let timer: number | null = null;

  const schedule = () => {
    if (closed) return;
    const delay = Math.min(10000, 1000 * 2 ** retry++) + Math.random() * 400;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(open, delay);
  };

  const open = () => {
    if (closed) return;
    let url = `${WS_BASE}/ws/${role}`;
    const token = getToken();
    if (STAFF_ROLES.has(role) && token) {
      url += `?token=${encodeURIComponent(token)}`;
    }
    try {
      ws = new WebSocket(url);
    } catch {
      schedule();
      return;
    }

    ws.onopen = () => {
      if (closed) {
        try { ws?.close(); } catch { /* ignore */ }
        return;
      }
      retry = 0;
      if (graceTimer !== null) window.clearTimeout(graceTimer);
      state.online = true;
      state.reconnecting = false;
      notify();
      ping = window.setInterval(() => {
        try {
          ws?.send("ping");
        } catch {
          /* reconnect handles it */
        }
      }, 30000);
      onOpen?.();
    };

    ws.onmessage = (m) => {
      if (closed) return;
      let evt: WsEvent;
      try {
        evt = JSON.parse(m.data as string) as WsEvent;
      } catch {
        return;
      }
      if (evt.type === "pong") return;
      if (evt.type === "hello") {
        state.outage = Boolean(evt.payload && evt.payload.outage);
        notify();
      }
      if (evt.type === "outage_toggle") {
        state.outage = Boolean(evt.payload && evt.payload.outage);
        notify();
      }
      onEvent?.(evt);
    };

    ws.onclose = (e) => {
      if (ping !== null) window.clearInterval(ping);
      if (closed) return;
      if (state.online) {
        state.online = false;
        state.reconnecting = true;
        if (graceTimer !== null) window.clearTimeout(graceTimer);
        graceTimer = window.setTimeout(() => {
          state.reconnecting = false;
          notify();
        }, OFFLINE_GRACE_MS);
      }
      notify();
      onClose?.(e);
      if (e.code === 4401) {
        window.dispatchEvent(new CustomEvent("opd:auth-required"));
      }
      schedule();
    };

    ws.onerror = () => {
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    };
  };

  const kick = () => {
    if (closed || document.visibilityState === "hidden") return;
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      retry = 0;
      if (timer !== null) window.clearTimeout(timer);
      open();
    }
  };

  document.addEventListener("visibilitychange", kick);
  window.addEventListener("online", kick);
  open();

  return {
    close() {
      if (!closed) {
        watchers = Math.max(0, watchers - 1);
        if (!watchers) {
          state.watching = false;
          state.online = false;
          state.reconnecting = false;
        }
        notify();
      }
      closed = true;
      if (timer !== null) window.clearTimeout(timer);
      if (ping !== null) window.clearInterval(ping);
      document.removeEventListener("visibilitychange", kick);
      window.removeEventListener("online", kick);
      if (ws) ws.close();
    },
    reconnect() {
      if (ws) ws.close();
    },
  };
}
