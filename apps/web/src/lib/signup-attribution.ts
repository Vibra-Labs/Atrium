/**
 * Where a signup came from.
 *
 * The marketing site carries campaign params (utm_*, Reddit's rdt_cid), the
 * button that was clicked (`ref`) and the source it detected from the referrer
 * (`src`, `campaign`) onto links into the app. They are read here on the
 * signup page and sent with the signup, so the account records which source
 * produced it and the signup events can be split by source.
 *
 * Allowlisted, so nothing else in the query string is ever stored or sent.
 * Kept in localStorage so a visitor who leaves and comes back to sign up is
 * still attributed; a later visit with new campaign params replaces it.
 */
export const SIGNUP_ATTRIBUTION_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "ref",
  "src",
  "campaign",
  "rdt_cid",
] as const;

export type SignupAttributionKey = (typeof SIGNUP_ATTRIBUTION_KEYS)[number];
export type SignupAttribution = Partial<Record<SignupAttributionKey | "plan" | "referrer", string>>;

/** Matches the API's limit, so an oversized value can't fail the signup. */
export const MAX_ATTRIBUTION_LENGTH: number = 200;

const STORAGE_KEY: string = "atrium.signup-attribution";

export function pickSignupAttribution(search: string): SignupAttribution {
  const query: URLSearchParams = new URLSearchParams(search);
  const picked: SignupAttribution = {};
  for (const key of SIGNUP_ATTRIBUTION_KEYS) {
    const value: string = (query.get(key) ?? "").trim().slice(0, MAX_ATTRIBUTION_LENGTH);
    if (value) picked[key] = value;
  }
  return picked;
}

function readStored(storage: Storage): SignupAttribution {
  try {
    const raw: string | null = storage.getItem(STORAGE_KEY);
    if (!raw) return {};
    // Re-picked, so a tampered or outdated entry can only yield allowlisted keys.
    const parsed: Record<string, string> = JSON.parse(raw) as Record<string, string>;
    return pickSignupAttribution(new URLSearchParams(parsed).toString());
  } catch (err) {
    console.error("signup attribution: could not read stored source", err);
    return {};
  }
}

/**
 * The site that sent the visitor, as its origin only: paths and queries can hold
 * private ids or tokens, and browsers rarely send them across sites anyway.
 * Undefined for the app's own pages.
 */
export function externalReferrer(referrer: string, ownOrigin: string): string | undefined {
  if (!referrer) return undefined;
  try {
    const url: URL = new URL(referrer);
    if (url.origin === ownOrigin) return undefined;
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.origin.slice(0, MAX_ATTRIBUTION_LENGTH);
  } catch (err) {
    console.error("signup attribution: ignoring a malformed referrer", err);
    return undefined;
  }
}

/**
 * The attribution for this signup: this visit's campaign params, else the stored
 * ones, plus this visit's plan and external referrer. Those describe the visit,
 * not the source, so on their own they don't replace the stored params.
 */
export function rememberSignupAttribution(
  search: string,
  storage: Storage | undefined,
  referrer?: string,
): SignupAttribution {
  const result: SignupAttribution = { ...rememberParams(search, storage) };
  const plan: string = (new URLSearchParams(search).get("plan") ?? "").trim().slice(0, MAX_ATTRIBUTION_LENGTH);
  if (plan) result.plan = plan;
  if (referrer) result.referrer = referrer;
  return result;
}

function rememberParams(search: string, storage: Storage | undefined): SignupAttribution {
  const fresh: SignupAttribution = pickSignupAttribution(search);
  if (!storage) return fresh;

  if (Object.keys(fresh).length === 0) return readStored(storage);

  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(fresh));
  } catch (err) {
    console.error("signup attribution: could not store source", err);
  }
  return fresh;
}

/** One short source name for reports. */
export function attributionSource(attribution: SignupAttribution): string {
  if (attribution.utm_source) return attribution.utm_source;
  if (attribution.src) return attribution.src;
  if (attribution.rdt_cid) return "reddit";
  return "direct";
}
