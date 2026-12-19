"use client";

import { useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/api";
import { setWorkspaceCurrency } from "@/lib/app-config";
import { useToast } from "@/components/toast";
import { STRIPE_CURRENCIES } from "@atrium/shared";

interface CurrencySetting {
  currency: string;
  defaultCurrency: string;
}

const COMMON: string[] = ["usd", "eur", "gbp", "cad", "aud", "nzd", "chf", "sek", "nok", "dkk", "jpy", "inr", "brl", "mxn", "sgd", "zar"];

function currencyName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "currency" }).of(code.toUpperCase()) ?? code.toUpperCase();
  } catch (err) {
    console.error(`Unknown currency code "${code}"`, err);
    return code.toUpperCase();
  }
}

/** The currency new invoices are issued in. Owners and admins can change it. */
export function CurrencySection(): React.ReactElement {
  const { success, error: showError } = useToast();
  const [setting, setSetting] = useState<CurrencySetting | null>(null);
  const [selected, setSelected] = useState<string>("");
  const [saving, setSaving] = useState<boolean>(false);

  const options: string[] = useMemo((): string[] => {
    const rest: string[] = STRIPE_CURRENCIES.filter((c: string) => !COMMON.includes(c));
    return [...COMMON, ...rest];
  }, []);

  useEffect(() => {
    apiFetch<CurrencySetting>("/payments/currency")
      .then((data: CurrencySetting) => {
        setSetting(data);
        setSelected(data.currency);
      })
      .catch((err: unknown) => {
        console.error("Failed to load the workspace currency", err);
        showError("Couldn't load the currency setting");
      });
  }, [showError]);

  const handleSave = async (): Promise<void> => {
    setSaving(true);
    try {
      const saved: CurrencySetting = await apiFetch<CurrencySetting>("/payments/currency", {
        method: "PUT",
        body: JSON.stringify({ currency: selected }),
      });
      setSetting(saved);
      setWorkspaceCurrency(saved.currency);
      success(`New invoices will be in ${saved.currency.toUpperCase()}`);
    } catch (err) {
      console.error("Failed to save the workspace currency", err);
      showError(err instanceof Error ? err.message : "Failed to save the currency");
    } finally {
      setSaving(false);
    }
  };

  if (!setting) {
    return <div className="h-16 bg-[var(--muted)] rounded-lg animate-pulse" />;
  }

  return (
    <div className="space-y-2" data-testid="currency-section">
      <label htmlFor="workspace-currency" className="text-sm font-medium">
        Currency
      </label>
      <div className="flex gap-2">
        <select
          id="workspace-currency"
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
          className="flex-1 min-w-0 px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
        >
          {options.map((code: string) => (
            <option key={code} value={code}>
              {code.toUpperCase()} · {currencyName(code)}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || selected === setting.currency}
          className="px-4 py-2 bg-[var(--primary)] text-white rounded-lg text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save"}
        </button>
      </div>
      <p className="text-xs text-[var(--muted-foreground)]">
        Applies to new invoices. Existing invoices keep their currency. Bank transfer (ACH) is only offered on USD invoices.
        {setting.currency !== setting.defaultCurrency && ` This server's default is ${setting.defaultCurrency.toUpperCase()}.`}
      </p>
    </div>
  );
}
