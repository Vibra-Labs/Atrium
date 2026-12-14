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
async function visitorHeaders(): Promise<Record<string, string>> {
  const forwardedFor: string | null = (await headers()).get("x-forwarded-for");
  return forwardedFor ? { "X-Forwarded-For": forwardedFor } : {};
}

function loggedNull(err: unknown): null {
  console.error("Branding fetch failed", err);
  return null;
}

function domainPath(host: string): string {
  return `/api/branding/domain?host=${encodeURIComponent(host)}`;
}

export function getBrandingByDomain(host: string): Promise<BrandingData | null> {
  return fetchBranding(domainPath(host)).catch(loggedNull);
}

// Throws on 5xx so the caller can show a proper 404 vs error page
export function getBrandingBySlug(slug: string): Promise<BrandingData | null> {
  return fetchBranding(`/api/branding/public/${slug}`);
}

/** The login page's branding: only once a logo is uploaded (see getHostBranding for the app's). */
export function getInstanceBranding(): Promise<BrandingData | null> {
  return fetchBranding("/api/branding/instance").catch(loggedNull);
}

/**
 * The installed app's look for this request: by custom domain, else the single-workspace
 * instance's (which also covers a self-hosted instance reached on another hostname).
 * Null means plain Atrium; it throws when the API can't say, so callers don't brand a
 * workspace's install as Atrium during an outage.
 */
export async function getHostBranding(fresh: boolean = false): Promise<BrandingData | null> {
  const customHost: string | null = (await headers()).get("x-custom-host");
  if (customHost) {
    const byDomain: BrandingData | null = await fetchBranding(domainPath(customHost), fresh);
    if (byDomain) return byDomain;
  }
  return fetchBranding("/api/branding/instance?for=app", fresh);
}

export function buildBrandingStyle(branding: BrandingData | null): React.CSSProperties {
  const style: Record<string, string> = {};
  if (branding?.primaryColor) style["--primary"] = branding.primaryColor;
  return style as React.CSSProperties;
}
