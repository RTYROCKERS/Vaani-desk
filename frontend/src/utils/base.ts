/** Base path the app is served under: "/" (nginx, FastAPI, dev) or e.g. "/Vaani-desk/" (GitHub Pages). */
export const BASE_URL: string = import.meta.env.BASE_URL || "/";

/** Router basename: BASE_URL without the trailing slash (undefined for the root). */
export const ROUTER_BASENAME: string | undefined = BASE_URL === "/" ? undefined : BASE_URL.replace(/\/+$/, "");

/** Absolute in-app URL for plain <a href>/<iframe src> (React Router <Link> adds the basename itself). */
export function appUrl(path: string): string {
  return `${BASE_URL.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}
