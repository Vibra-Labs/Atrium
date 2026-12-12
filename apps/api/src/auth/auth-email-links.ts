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
 * other origin is replaced by WEB_URL's, keeping the path, query and hash.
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
    if (!URL.canParse(value, webOrigin)) continue;
    const target = new URL(value, webOrigin);
    if (kept.includes(target.origin)) continue;
    link.searchParams.set(name, `${webOrigin}${target.pathname}${target.search}${target.hash}`);
    changed = true;
  }
  return changed ? link.toString() : url;
}
