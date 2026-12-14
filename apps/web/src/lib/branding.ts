import { headers } from "next/headers";
import { internalApiUrl } from "./server-api";

export interface BrandingData {
  orgName: string;
  orgId?: string;
  primaryColor: string | null;
  logoSrc: string | null;
  hideLogo: boolean;
}

/**
 * Cached for a minute by default. `fresh` skips the cache for the rare reads that must
 * be current, and forwards the visitor's IP: these calls all leave from the web server,
 * so without it one visitor could spend the API's per-IP rate limit for everyone.
 */
async function fetchBranding(path: string, fresh: boolean = false): Promise<BrandingData | null> {
  try {
    const init: RequestInit = fresh
      ? { cache: "no-store", headers: await visitorHeaders() }
      : { next: { revalidate: 60 } };
    const res: Response = await fetch(`${internalApiUrl()}${path}`, init);
    if (res.status === 404 || res.status === 204) return null;
    if (!res.ok) throw new Error(`Branding fetch failed: ${res.status}`);
    return res.json();
  } catch (err) {
    // Re-throw so callers can distinguish "not found" (null) from "API error" (thrown)
    throw err;
  }
}

/** The visitor's X-Forwarded-For, for uncached server-side API calls. */
export async function visitorHeaders(): Promise<Record<string, string>> {
  const forwardedFor: string | null = (await headers()).get("x-forwarded-for");
  return forwardedFor ? { "X-Forwarded-For": forwardedFor } : {};
}

function loggedNull(err: unknown): null {
  console.error("Branding fetch failed", err);
  return null;
}

export function getBrandingByDomain(host: string, fresh: boolean = false): Promise<BrandingData | null> {
  return fetchBranding(`/api/branding/domain?host=${encodeURIComponent(host)}`, fresh).catch(loggedNull);
}

// Throws on 5xx so the caller can show a proper 404 vs error page
export function getBrandingBySlug(slug: string): Promise<BrandingData | null> {
  return fetchBranding(`/api/branding/public/${slug}`);
}

/** The login page gets it only once a logo is uploaded; forApp gets the name and color regardless. */
export function getInstanceBranding(forApp: boolean = false, fresh: boolean = false): Promise<BrandingData | null> {
  return fetchBranding(`/api/branding/instance${forApp ? "?for=app" : ""}`, fresh).catch(loggedNull);
}

/** The installed app's look for this request: by custom domain, or a single-workspace instance. */
export async function getHostBranding(fresh: boolean = false): Promise<BrandingData | null> {
  const customHost: string | null = (await headers()).get("x-custom-host");
  return customHost ? getBrandingByDomain(customHost, fresh) : getInstanceBranding(true, fresh);
}

export function buildBrandingStyle(branding: BrandingData | null): React.CSSProperties {
  const style: Record<string, string> = {};
  if (branding?.primaryColor) style["--primary"] = branding.primaryColor;
  return style as React.CSSProperties;
}
