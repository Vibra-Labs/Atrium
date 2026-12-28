import "server-only";
import { cookies, headers } from "next/headers";
import { forwardHeaders, resolveInternalApiUrl } from "./internal-api-url";
import type { AppConfig } from "./app-config";

/** Resolved per call, not at import: `next build` loads this module without it set. */
export function internalApiUrl(): string {
  return resolveInternalApiUrl(process.env);
}

/** Calls the API from a server component as the visiting user. */
export async function serverFetch(path: string): Promise<Response> {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  return fetch(`${internalApiUrl()}${path}`, {
    headers: forwardHeaders(cookieStore.toString(), headerStore.get("x-forwarded-for")),
    cache: "no-store",
  });
}

/**
 * Whether new accounts can be made here (ALLOW_SIGNUPS). Open unless the API says otherwise.
 * Not serverFetch: it's the same for every visitor, so it needs no cookies and can be cached.
 */
export async function signupsOpen(): Promise<boolean> {
  try {
    const res: Response = await fetch(`${internalApiUrl()}/api/health/config`, { next: { revalidate: 60 } });
    if (!res.ok) return true;
    const config: Partial<Pick<AppConfig, "signupEnabled">> = await res.json();
    return config.signupEnabled !== false;
  } catch (err) {
    console.error("Failed to load the app config", err);
    return true;
  }
}

/** Whether this is the hosted service with plans; null if the API can't say. Same for every visitor, so cached. */
export async function billingEnabled(): Promise<boolean | null> {
  try {
    const res: Response = await fetch(`${internalApiUrl()}/api/health/config`, { next: { revalidate: 60 } });
    if (!res.ok) return null;
    const config: Partial<Pick<AppConfig, "billingEnabled">> = await res.json();
    return config.billingEnabled ?? null;
  } catch (err) {
    console.error("Failed to load the app config", err);
    return null;
  }
}
