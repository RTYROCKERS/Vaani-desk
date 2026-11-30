import type { Desk, User, UserRole } from "../types/api";

/** Navigation screens (open access — no role-based login). English titles are the i18n keys. */
export interface Screen {
  path: string;
  title: string;
  roles: UserRole[];
  desk?: Desk;
  audience: string;
}

export const SCREENS: Screen[] = [
  { path: "/", title: "Control Centre", roles: ["ADMIN"], audience: "admins" },
  { path: "/counter", title: "Registration counter", roles: ["STAFF"], desk: "COUNTER", audience: "counter staff" },
  { path: "/doctor", title: "Doctor", roles: ["DOCTOR"], audience: "doctors" },
  { path: "/pharmacy", title: "Medicine counter", roles: ["STAFF"], desk: "PHARMACY", audience: "pharmacy staff" },
  { path: "/emergency-board", title: "Emergency desk", roles: ["STAFF"], desk: "EMERGENCY", audience: "emergency desk staff" },
  { path: "/admin", title: "Admin", roles: ["ADMIN"], audience: "admins" },
];

export const screenFor = (path: string): Screen | undefined => SCREENS.find((s) => s.path === path);

export function canOpen(_user: User | null, screen: Screen | undefined): boolean {
  return Boolean(screen);
}

/** Screens shown in the top-bar switcher. */
export function screensFor(_user: User | null): Screen[] {
  return SCREENS;
}

export function homeFor(_user: User | null): string {
  return "/";
}

export const ROLE_LABEL: Record<UserRole, string> = {
  CLIENT: "Patient",
  DOCTOR: "Doctor",
  STAFF: "Staff",
  ADMIN: "Admin",
};
