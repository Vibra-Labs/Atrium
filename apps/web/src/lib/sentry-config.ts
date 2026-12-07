type Env = Record<string, string | undefined>;

/** Build time: the browser SDK is bundled only when a public DSN is baked in. */
export function shouldBundleSentry(env: Env): boolean {
  return Boolean(env.NEXT_PUBLIC_SENTRY_DSN);
}

/** Runtime on the server: Sentry starts only with a server DSN. */
export function shouldInitServerSentry(env: Env): boolean {
  return Boolean(env.SENTRY_DSN);
}

/**
 * Runtime on the server: true on the hosted deployment (always reports, no
 * consent prompt). Never NEXT_PUBLIC_SENTRY_ENABLED: that is inlined at build
 * time, and the published image is built with hosted values (issue #131).
 */
export function isSentryAlwaysOn(env: Env): boolean {
  return env.SENTRY_ENABLED === "true";
}

/** Set on <html> by the root layout when isSentryAlwaysOn holds. */
export const SENTRY_ENABLED_ATTRIBUTE: string = "data-sentry-enabled";

/** In the browser: whether the server marked this page as always reporting. */
export function browserSentryAlwaysOn(root: Pick<Element, "getAttribute">): boolean {
  return root.getAttribute(SENTRY_ENABLED_ATTRIBUTE) === "true";
}
