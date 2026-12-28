"use client";

import { useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/api";
import { setWorkspaceCurrency } from "@/lib/app-config";
import { Field, SettingsLoading, inputClass, sectionClass } from "@/components/settings-ui";
import { useToast } from "@/components/toast";
import { STRIPE_CURRENCIES } from "@atrium/shared";
import { useUnsavedPart } from "../unsaved-changes";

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
  const { error: showError } = useToast();
  const [setting, setSetting] = useState<CurrencySetting | null>(null);
  const [selected, setSelected] = useState<string>("");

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

  const save = async (): Promise<void> => {
    const saved: CurrencySetting = await apiFetch<CurrencySetting>("/payments/currency", {
      method: "PUT",
      body: JSON.stringify({ currency: selected }),
    });
    setSetting(saved);
    setWorkspaceCurrency(saved.currency);
  };

  useUnsavedPart({
    dirty: setting !== null && selected !== setting.currency,
    label: "currency",
    save,
    discard: () => setSelected(setting?.currency ?? ""),
  });

  return (
    <section className={sectionClass} data-testid="currency-section">
      {setting ? (
        <Field
          id="workspace-currency"
          label="Currency"
          hint={
            <>
              Applies to new invoices. Existing invoices keep their currency. Bank transfer (ACH) is only offered on USD
              invoices.
              {setting.currency !== setting.defaultCurrency &&
                ` This server's default is ${setting.defaultCurrency.toUpperCase()}.`}
            </>
          }
        >
          <select
            id="workspace-currency"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            className={inputClass}
          >
            {options.map((code: string) => (
              <option key={code} value={code}>
                {code.toUpperCase()} · {currencyName(code)}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <SettingsLoading className="h-24" />
      )}
    </section>
  );
}
