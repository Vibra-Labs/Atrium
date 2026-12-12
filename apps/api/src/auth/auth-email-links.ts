/** The query parameters Better Auth puts on emailed links that say where the browser goes next. */
const CALLBACK_PARAMS: readonly string[] = ["callbackURL", "errorCallbackURL", "newUserCallbackURL"];

export interface AuthLinkOrigins {
  webUrl: string;
  apiUrl: string;
}

/**
 * An emailed sign-in, verification or reset link with every callback moved to
 * WEB_URL. A workspace's custom domain is served by whoever controls its DNS,
 * so a token-carrying link (or the session it creates) must never land there.
 * Callbacks on WEB_URL or the API stay as they are, as do relative paths; any
 * other http(s) origin is replaced by WEB_URL's, keeping the path, query and
 * hash. A callback that isn't http(s) (javascript:, data:, ...) or can't be
 * parsed becomes WEB_URL's root.
 */
export function onWebOrigin(url: string, origins: AuthLinkOrigins): string {
  const link = new URL(url);
  const webOrigin: string = new URL(origins.webUrl).origin;
  const kept: string[] = [webOrigin, new URL(origins.apiUrl).origin];
  let changed: boolean = false;
  for (const name of CALLBACK_PARAMS) {
    const value: string | null = link.searchParams.get(name);
    if (!value) continue;
    // Relative paths resolve against WEB_URL anyway; "//host" is not relative.
    if (value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\")) continue;
    const moved: string = onWebOriginCallback(value, webOrigin, kept);
    if (moved === value) continue;
    link.searchParams.set(name, moved);
    changed = true;
  }
  return changed ? link.toString() : url;
}

/** One callback moved to `webOrigin`, unless its origin is in `kept`. */
function onWebOriginCallback(value: string, webOrigin: string, kept: string[]): string {
  const target: URL | null = URL.canParse(value, webOrigin) ? new URL(value, webOrigin) : null;
  if (!target || (target.protocol !== "http:" && target.protocol !== "https:")) return `${webOrigin}/`;
  if (kept.includes(target.origin)) return value;
  // Set piece by piece: a path starting with "//" must stay a path, not become a host.
  const moved = new URL(webOrigin);
  moved.pathname = target.pathname;
  moved.search = target.search;
  moved.hash = target.hash;
  return moved.toString();
}
