import * as Sentry from "@sentry/nextjs";
import type { ErrorEvent } from "@sentry/nextjs";
import { shouldDropClientEvent } from "./src/lib/sentry-filters";
import { browserSentryAlwaysOn } from "./src/lib/sentry-config";

function scrubEvent(event: ErrorEvent): ErrorEvent | null {
  if (shouldDropClientEvent(event)) return null;
  if (event.request) {
    delete event.request.cookies;
    if (event.request.headers) {
      delete event.request.headers["cookie"];
      delete event.request.headers["authorization"];
      delete event.request.headers["set-cookie"];
    }
  }
  if (event.user) {
    delete event.user.email;
    delete event.user.username;
    delete event.user.ip_address;
  }
  return event;
}

// Only initialize if DSN is provided (it won't be in most dev environments)
if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
  // Hosted: the server marked <html> (SENTRY_ENABLED=true), always on.
  // Self-hosted: no marker, so start disabled until the owner opts in.
  const enabled: boolean = browserSentryAlwaysOn(document.documentElement);

  Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    enabled: enabled,
    tracesSampleRate: 0.1,
    ignoreErrors: [
      "ResizeObserver loop limit exceeded",
      "Non-Error promise rejection captured",
    ],
    beforeSend: scrubEvent,
  });
}
