import * as Sentry from "@sentry/nestjs";
import type { Breadcrumb, ErrorEvent, EventHint } from "@sentry/nestjs";
import { redactUrl } from "./common/helpers/redact-url";

type SentryOptions = NonNullable<Parameters<typeof Sentry.init>[0]>;
export type TransactionEvent = Parameters<NonNullable<SentryOptions["beforeSendTransaction"]>>[0];

type SentryRequest = NonNullable<ErrorEvent["request"]>;
type QueryParams = NonNullable<SentryRequest["query_string"]>;

const REDACTED: string = "[redacted]";

/** Span, trace and breadcrumb attributes that hold a full URL or path. */
const URL_KEYS: readonly string[] = ["url", "http.url", "url.full", "http.target", "url.path"];
/** Span, trace and breadcrumb attributes that hold just a query string or fragment. */
const QUERY_KEYS: readonly string[] = ["http.query", "url.query", "http.fragment", "url.fragment"];
/** Breadcrumb categories recorded for outgoing requests. */
const OUTGOING_CATEGORIES: ReadonlySet<string> = new Set(["http", "fetch", "xhr"]);

const ABSOLUTE_URL: RegExp = /\bhttps?:\/\/[^\s"'<>]+/gi;
const STARTS_ABSOLUTE: RegExp = /^https?:\/\//i;
const CONTAINS_ABSOLUTE: RegExp = /\bhttps?:\/\//i;

/** Hosts of the app itself, whose URLs are kept (with tokens redacted). */
function appHosts(): Set<string> {
  const hosts: Set<string> = new Set();
  for (const value of [process.env.WEB_URL, process.env.API_URL, process.env.BETTER_AUTH_URL]) {
    if (!value) continue;
    try {
      hosts.add(new URL(value).host);
    } catch (err) {
      console.error(`Sentry scrubbing: ignoring unparsable app URL: ${String(err)}`);
    }
  }
  return hosts;
}

/** Whether `url` is absolute and points somewhere other than the app (a webhook, an unfurl target, ...). */
function isForeignUrl(url: string, hosts: Set<string>): boolean {
  if (!STARTS_ABSOLUTE.test(url)) return false;
  try {
    return !hosts.has(new URL(url).host);
  } catch {
    return true; // unparsable: treat as foreign, so it is reduced
  }
}

/**
 * A URL safe to send to Sentry. Another host's URL (Slack and Discord webhook
 * URLs carry their secret in the path) is cut to its origin; the app's own
 * URLs keep their path with tokens redacted.
 */
function scrubUrl(url: string, hosts: Set<string>): string {
  if (!isForeignUrl(url, hosts)) return redactUrl(url);
  try {
    return new URL(url).origin;
  } catch {
    return REDACTED;
  }
}

/** Every absolute URL inside free text, scrubbed. */
function scrubUrlsInText(text: string, hosts: Set<string>): string {
  return text.replace(ABSOLUTE_URL, (url: string) => scrubUrl(url, hosts));
}

/** A query string with every value redacted (names kept), in whichever shape Sentry holds it. */
function redactQuery(query: QueryParams): QueryParams {
  if (typeof query === "string") return redactUrl(`?${query.replace(/^\?/, "")}`).slice(1);
  if (Array.isArray(query)) return query.map(([name]: [string, string]): [string, string] => [name, REDACTED]);
  return Object.fromEntries(Object.keys(query).map((name: string) => [name, REDACTED]));
}

/**
 * Magic-link, reset and verify tokens travel in URLs, so the URL is redacted
 * along with cookies and auth headers. The body (passwords, reset tokens,
 * 2FA codes) is dropped.
 */
/**
 * Request headers never sent to Sentry. The Referer carries the page the
 * request came from, which for a same-origin call can be /reset-password?token=…
 * or a magic-link page.
 */
const SECRET_HEADERS: Set<string> = new Set(["cookie", "authorization", "set-cookie", "referer", "referrer"]);

function scrubRequest(request: SentryRequest | undefined): void {
  if (!request) return;
  delete request.cookies;
  delete request.data;
  if (request.headers) {
    for (const name of Object.keys(request.headers)) {
      if (SECRET_HEADERS.has(name.toLowerCase())) delete request.headers[name];
    }
  }
  if (request.url) request.url = redactUrl(request.url);
  if (request.query_string) request.query_string = redactQuery(request.query_string);
}

/**
 * Redacts URL attributes. For an outgoing request a path without its host
 * cannot be told apart from a secret one, so it is dropped, and a foreign
 * URL's query and fragment go with it.
 */
function scrubAttributes(data: Record<string, unknown> | undefined, outgoing: boolean, hosts: Set<string>): void {
  if (!data) return;
  let foreign: boolean = false;
  for (const key of URL_KEYS) {
    const value: unknown = data[key];
    if (typeof value !== "string") continue;
    if (outgoing && !STARTS_ABSOLUTE.test(value)) {
      data[key] = REDACTED;
      continue;
    }
    if (isForeignUrl(value, hosts)) foreign = true;
    data[key] = scrubUrl(value, hosts);
  }
  for (const key of QUERY_KEYS) {
    if (typeof data[key] !== "string") continue;
    if (outgoing && foreign) delete data[key];
    else data[key] = redactQuery(data[key] as string);
  }
}

function scrubBreadcrumbs(breadcrumbs: Breadcrumb[] | undefined, hosts: Set<string>): void {
  for (const crumb of breadcrumbs ?? []) {
    if (crumb.message) crumb.message = scrubUrlsInText(crumb.message, hosts);
    scrubAttributes(crumb.data, OUTGOING_CATEGORIES.has(crumb.category ?? ""), hosts);
  }
}

function scrubUser(user: ErrorEvent["user"]): void {
  if (!user) return;
  delete user.email;
  delete user.username;
  delete user.ip_address;
}

export function scrubEvent(event: ErrorEvent, _hint: EventHint): ErrorEvent {
  const hosts: Set<string> = appHosts();
  scrubRequest(event.request);
  scrubBreadcrumbs(event.breadcrumbs, hosts);
  scrubUser(event.user);
  return event;
}

/** Transactions carry the same request, plus the URL in their name, trace context and spans. */
export function scrubTransaction(event: TransactionEvent, _hint: EventHint): TransactionEvent {
  const hosts: Set<string> = appHosts();
  scrubRequest(event.request);
  if (event.transaction) event.transaction = redactUrl(scrubUrlsInText(event.transaction, hosts));
  scrubAttributes(event.contexts?.trace?.data, event.contexts?.trace?.op === "http.client", hosts);
  for (const span of event.spans ?? []) {
    const outgoing: boolean = span.op === "http.client";
    if (span.description) {
      const text: string = scrubUrlsInText(span.description, hosts);
      // An outgoing span named "POST /path" has no host to judge it by.
      span.description =
        outgoing && !CONTAINS_ABSOLUTE.test(span.description) ? text.replace(/\s\/\S*/, ` ${REDACTED}`) : redactUrl(text);
    }
    scrubAttributes(span.data, outgoing, hosts);
  }
  scrubBreadcrumbs(event.breadcrumbs, hosts);
  scrubUser(event.user);
  return event;
}

type HttpIntegrationOptions = NonNullable<Parameters<typeof Sentry.httpIntegration>[0]>;

/** Incoming bodies hold passwords, reset tokens and 2FA codes: never attach them. */
export const HTTP_INTEGRATION_OPTIONS: HttpIntegrationOptions = { maxIncomingRequestBodySize: "none" };

export function initSentry() {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;

  // SENTRY_ENABLED=true → hosted deployment, always captures.
  // Absent → self-hosted, enabled only when org owner opts in (controlled via web dashboard).
  const enabled = process.env.SENTRY_ENABLED === "true";

  Sentry.init({
    dsn,
    enabled,
    tracesSampleRate: 0.1,
    integrations: [Sentry.httpIntegration(HTTP_INTEGRATION_OPTIONS)],
    beforeSend: scrubEvent,
    beforeSendTransaction: scrubTransaction,
  });
}

/**
 * Dynamically toggle Sentry on/off at runtime when the org owner changes
 * the telemetry preference via the settings dashboard.
 */
export function setSentryEnabled(enabled: boolean) {
  const client = Sentry.getClient();
  if (client) {
    client.getOptions().enabled = enabled;
  }
}
