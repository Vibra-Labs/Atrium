import { useEffect, useState } from "react";
import { DEFAULT_CURRENCY } from "@atrium/shared";
import { apiFetch } from "./api";

export interface AppConfig {
  billingEnabled: boolean;
  signupEnabled: boolean;
  currency: string;
}

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

// Module-level cache — fetched once per page load, shared across all consumers
let cache: AppConfig | null = null;
let pending: Promise<AppConfig> | null = null;

function fetchConfig(): Promise<AppConfig> {
  if (!pending) {
    pending = fetch(`${API_URL}/api/health/config`)
      .then((r) => r.json())
      .then((data: AppConfig) => {
        cache = data;
        return data;
      })
      .catch(() => {
        pending = null; // allow retry on next mount
        return { billingEnabled: false, signupEnabled: true, currency: DEFAULT_CURRENCY };
      });
  }
  return pending;
}

export function useAppConfig(): AppConfig | null {
  const [config, setConfig] = useState<AppConfig | null>(cache);

  useEffect(() => {
    // Another component may have filled the cache between this render and now.
    if (cache) {
      setConfig(cache);
      return;
    }
    void fetchConfig().then(setConfig);
  }, []);

  return config;
}

// The signed-in workspace's currency, shared like the config above.
let workspaceCurrency: string | null = null;
let workspacePending: Promise<string | null> | null = null;
const workspaceListeners: Set<(currency: string) => void> = new Set();

function fetchWorkspaceCurrency(): Promise<string | null> {
  if (!workspacePending) {
    workspacePending = apiFetch<{ currency: string }>("/payments/currency")
      .then((data: { currency: string }) => {
        workspaceCurrency = data.currency;
        return data.currency;
      })
      .catch((err: unknown) => {
        console.error("Could not load the workspace currency; using the instance default", err);
        workspacePending = null; // allow retry on next mount
        return null;
      });
  }
  return workspacePending;
}

/** Forget the cached workspace currency; the next page loads the new workspace's. */
export function resetWorkspaceCurrency(): void {
  workspaceCurrency = null;
  workspacePending = null;
}

/** Called after the currency is changed in settings, so open pages switch to it. */
export function setWorkspaceCurrency(currency: string): void {
  workspaceCurrency = currency;
  workspacePending = Promise.resolve(currency);
  workspaceListeners.forEach((listener: (currency: string) => void) => listener(currency));
}

/**
 * The workspace's currency (ISO 4217, lowercase) for new invoices and totals:
 * its own setting, else the instance currency, else USD until they load.
 */
export function useCurrency(): string {
  const instanceCurrency: string = useAppConfig()?.currency ?? DEFAULT_CURRENCY;
  const [currency, setCurrency] = useState<string | null>(workspaceCurrency);

  useEffect(() => {
    workspaceListeners.add(setCurrency);
    if (workspaceCurrency) setCurrency(workspaceCurrency);
    else
      void fetchWorkspaceCurrency().then((loaded: string | null) => {
        if (loaded) setCurrency(loaded);
      });
    return () => {
      workspaceListeners.delete(setCurrency);
    };
  }, []);

  return currency ?? instanceCurrency;
}
