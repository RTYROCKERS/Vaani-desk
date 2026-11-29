import { useEffect, useRef, useState } from "react";
import {
  connectWS,
  connectionState,
  onConnectionChange,
  type ConnectionState,
  type ConnectWsCallbacks,
} from "../services/wsClient";
import type { WsRole } from "../types/api";

export function useConnectionState(): ConnectionState {
  const [conn, setConn] = useState<ConnectionState>(() => connectionState());
  useEffect(() => onConnectionChange(setConn), []);
  return conn;
}

export function useWebSocket(
  role: WsRole | null,
  callbacks: ConnectWsCallbacks = {},
  enabled = true
): void {
  const cbRef = useRef(callbacks);
  cbRef.current = callbacks;

  useEffect(() => {
    if (!role || !enabled) return;
    const handle = connectWS(role, {
      onEvent: (evt) => cbRef.current.onEvent?.(evt),
      onOpen: () => cbRef.current.onOpen?.(),
      onClose: (e) => cbRef.current.onClose?.(e),
    });
    return () => {
      handle.close();
    };
  }, [role, enabled]);
}
