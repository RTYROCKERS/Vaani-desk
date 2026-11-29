import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api, getToken, setToken } from "../services/api";
import type { AuthResponse, User } from "../types/api";
import { appUrl } from "../utils/base";
import { homeFor } from "../utils/roles";

/**
 * Session login (replaces the old shared staff PIN). The token lives in localStorage and is sent as
 * `Authorization: Bearer …` by services/api.ts; a 401 from any staff API sends the user back to /login.
 */
interface AuthContextValue {
  user: User | null;
  /** false until the stored token has been checked with /api/auth/me */
  ready: boolean;
  signIn: (res: AuthResponse) => void;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  home: string;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  const refresh = useCallback(async () => {
    if (!getToken()) {
      setUser(null);
      return;
    }
    try {
      setUser(await api<User>("/api/auth/me"));
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) {
        setToken("");
        setUser(null);
      }
      /* offline: keep whatever we had */
    }
  }, []);

  useEffect(() => {
    refresh().finally(() => setReady(true));
  }, [refresh]);

  // expired / revoked session → back to the login screen, then return to this page
  useEffect(() => {
    const onAuthRequired = () => {
      // a request still in flight while the user signs out: nothing to do, they are already signed out
      if (!getToken()) return;
      setToken("");
      setUser(null);
      const path = location.pathname.replace(/\/+$/, "") || "/";
      const here = path + location.search;
      if (!["/login", "/register", "/forgot"].includes(path)) {
        navigate(`/login?next=${encodeURIComponent(here)}`, { replace: true });
      }
    };
    window.addEventListener("opd:auth-required", onAuthRequired);
    return () => window.removeEventListener("opd:auth-required", onAuthRequired);
  }, [location.pathname, location.search, navigate]);

  // another tab signed in / out
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === "opd.session") void refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [refresh]);

  const signIn = useCallback((res: AuthResponse) => {
    setToken(res.token);
    setUser(res.user);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } catch {
      /* offline: still forget the token here */
    }
    // a full page load: drops this screen's live sockets and state, and no role guard can bounce us to /login
    setToken("");
    window.location.assign(appUrl("/"));
  }, [navigate]);


  const value = useMemo(
    () => ({ user, ready, signIn, signOut, refresh, home: homeFor(user) }),
    [user, ready, signIn, signOut, refresh]
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
