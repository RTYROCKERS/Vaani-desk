import React, { createContext, useContext, useMemo } from "react";
import type { AuthResponse, User } from "../types/api";

/** Open access context (role-based login removed). */
interface AuthContextValue {
  user: User | null;
  ready: boolean;
  signIn: (res: AuthResponse) => void;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  home: string;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const value = useMemo<AuthContextValue>(
    () => ({
      user: null,
      ready: true,
      signIn: () => {},
      signOut: async () => {},
      refresh: async () => {},
      home: "/",
    }),
    []
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
