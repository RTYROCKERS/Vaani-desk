import type { Desk, User, UserRole } from "../types/api";

/** One home screen per role; ADMIN may open every staff screen. English titles are the i18n keys. */
export interface Screen {
  path: string;
  title: string;
  roles: UserRole[];
  desk?: Desk;
  /** who the screen is for, shown when someone else opens it ("This screen is for …") */
  audience: string;
}

export const SCREENS: Screen[] = [
  { path: "/home", title: "My health desk", roles: ["CLIENT"], audience: "patients" },
  { path: "/doctor", title: "Doctor", roles: ["DOCTOR"], audience: "doctors" },
  { path: "/counter", title: "Registration counter", roles: ["STAFF"], desk: "COUNTER", audience: "counter staff" },
  { path: "/pharmacy", title: "Medicine counter", roles: ["STAFF"], desk: "PHARMACY", audience: "pharmacy staff" },
  { path: "/emergency-board", title: "Emergency desk", roles: ["STAFF"], desk: "EMERGENCY", audience: "emergency desk staff" },
  { path: "/control", title: "Control Centre", roles: ["ADMIN"], audience: "admins" },
  { path: "/admin", title: "Admin", roles: ["ADMIN"], audience: "admins" },
];

export const screenFor = (path: string): Screen | undefined => SCREENS.find((s) => s.path === path);

export function canOpen(user: User | null, screen: Screen | undefined): boolean {
  if (!user || !screen) return false;
  if (user.role === "ADMIN") return screen.path !== "/home"; // admins have no household
  if (!screen.roles.includes(user.role)) return false;
  return !screen.desk || user.desks.includes(screen.desk);
}

/** Screens shown in the top-bar switcher (only when there is more than one). */
export function screensFor(user: User | null): Screen[] {
  return SCREENS.filter((s) => canOpen(user, s));
}

export function homeFor(user: User | null): string {
  if (!user) return "/";
  switch (user.role) {
    case "CLIENT":
      return "/home";
    case "DOCTOR":
      return "/doctor";
    case "ADMIN":
      return "/control";
    case "STAFF": {
      const first = SCREENS.find((s) => s.desk && user.desks.includes(s.desk));
      return first ? first.path : "/";
    }
  }
  return "/";
}

export const ROLE_LABEL: Record<UserRole, string> = {
  CLIENT: "Patient",
  DOCTOR: "Doctor",
  STAFF: "Staff",
  ADMIN: "Admin",
};
