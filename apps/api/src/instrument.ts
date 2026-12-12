import * as Sentry from "@sentry/nestjs";
import type { ErrorEvent, EventHint } from "@sentry/nestjs";
import { redactUrl } from "./common/helpers/redact-url";

type SentryOptions = NonNullable<Parameters<typeof Sentry.init>[0]>;
export type TransactionEvent = Parameters<NonNullable<SentryOptions["beforeSendTransaction"]>>[0];

type SentryRequest = NonNullable<ErrorEvent["request"]>;
type QueryParams = NonNullable<SentryRequest["query_string"]>;

const REDACTED: string = "[redacted]";

/** Span and trace attributes that hold a full URL or path. */
const URL_KEYS: readonly string[] = ["url", "http.url", "url.full", "http.target"];
/** Span and trace attributes that hold just a query string. */
const QUERY_KEYS: readonly string[] = ["http.query", "url.query"];

/** A query string with every value redacted (names kept), in whichever shape Sentry holds it. */
function redactQuery(query: QueryParams): QueryParams {
  if (typeof query === "string") return redactUrl(`?${query.replace(/^\?/, "")}`).slice(1);
  if (Array.isArray(query)) return query.map(([name]: [string, string]): [string, string] => [name, REDACTED]);
  return Object.fromEntries(Object.keys(query).map((name: string) => [name, REDACTED]));
}

/** Magic-link, reset and verify tokens travel in URLs, so the URL is redacted along with cookies and auth headers. */
function scrubRequest(request: SentryRequest | undefined): void {
  if (!request) return;
  delete request.cookies;
  if (request.headers) {
    delete request.headers["cookie"];
    delete request.headers["authorization"];
    delete request.headers["set-cookie"];
  }
  if (request.url) request.url = redactUrl(request.url);
  if (request.query_string) request.query_string = redactQuery(request.query_string);
}

function scrubAttributes(data: Record<string, unknown> | undefined): void {
  if (!data) return;
  for (const key of URL_KEYS) {
    if (typeof data[key] === "string") data[key] = redactUrl(data[key] as string);
  }
  for (const key of QUERY_KEYS) {
    if (typeof data[key] === "string") data[key] = redactQuery(data[key] as string);
  }
}

function scrubUser(user: ErrorEvent["user"]): void {
  if (!user) return;
  delete user.email;
  delete user.username;
  delete user.ip_address;
}

export function scrubEvent(event: ErrorEvent, _hint: EventHint): ErrorEvent {
  scrubRequest(event.request);
  scrubUser(event.user);
  return event;
}

/** Transactions carry the same request, plus the URL in their name, trace context and spans. */
export function scrubTransaction(event: TransactionEvent, _hint: EventHint): TransactionEvent {
  scrubRequest(event.request);
  if (event.transaction) event.transaction = redactUrl(event.transaction);
  scrubAttributes(event.contexts?.trace?.data);
  for (const span of event.spans ?? []) {
    if (span.description) span.description = redactUrl(span.description);
    scrubAttributes(span.data);
  }
  scrubUser(event.user);
  return event;
}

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
