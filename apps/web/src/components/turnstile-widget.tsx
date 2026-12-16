"use client";

import { useEffect, useRef } from "react";

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileApi {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!scriptPromise) {
    scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
      const script: HTMLScriptElement = document.createElement("script");
      script.src = SCRIPT_URL;
      script.async = true;
      const fail = (message: string): void => {
        scriptPromise = null; // let a remount try again
        script.remove();
        reject(new Error(message));
      };
      script.onload = () => (window.turnstile ? resolve(window.turnstile) : fail("Turnstile did not load"));
      script.onerror = () => fail("Turnstile script failed to load");
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

interface TurnstileWidgetProps {
  siteKey: string;
  /** Called with a fresh token, or "" when the token expires or the check fails. */
  onToken: (token: string) => void;
  /** Called when the check can't be shown or fails, so the page can say so. */
  onError: (message: string) => void;
}

/** Cloudflare Turnstile bot check. Rendered only when the instance configures a site key. */
export function TurnstileWidget({ siteKey, onToken, onError }: TurnstileWidgetProps): React.JSX.Element {
  const container = useRef<HTMLDivElement>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    let widgetId: string | null = null;
    let cancelled = false;
    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !container.current) return;
        widgetId = turnstile.render(container.current, {
          sitekey: siteKey,
          callback: (token: string) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(""),
          "error-callback": () => {
            onTokenRef.current("");
            onErrorRef.current("The bot check failed. Reload the page to try again.");
          },
        });
      })
      .catch((err: unknown) => {
        console.error("Could not load the bot check", err);
        onErrorRef.current(
          "Couldn't load the bot check from Cloudflare. Allow challenges.cloudflare.com (some content blockers stop it) and reload the page.",
        );
      });
    return () => {
      cancelled = true;
      if (widgetId) window.turnstile?.remove(widgetId);
    };
  }, [siteKey]);

  return <div ref={container} data-testid="turnstile" />;
}
