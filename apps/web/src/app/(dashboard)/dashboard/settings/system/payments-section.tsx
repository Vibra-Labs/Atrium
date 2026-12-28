"use client";

import { useEffect, useState, useRef } from "react";
import { apiFetch } from "@/lib/api";
import {
  Field,
  SectionHeading,
  SettingsLoading,
  SettingsSection,
  dangerOutlineButton,
  inputClass,
  primaryButton,
  sectionClass,
} from "@/components/settings-ui";
import { useConfirm } from "@/components/confirm-modal";
import { useToast } from "@/components/toast";
import { useUnsavedPart } from "../unsaved-changes";
import { usePlanFeatures, useIsTrialing } from "@/lib/plan-features";
import { ProBadge, UpgradeLink, TrialTag } from "@/components/pro-badge";
import { ExternalLink, Unlink, ChevronDown } from "lucide-react";

interface PaymentStatus {
  mode: "direct" | "connect";
  enabled: boolean;
  livemode: boolean;
  paymentMethods: string[];
}

const TITLE = "Online payments";

const DISCONNECTED: PaymentStatus = { mode: "direct", enabled: false, livemode: false, paymentMethods: ["card"] };

const METHOD_META: Record<string, { label: string; description: string; fee: string; bnpl?: boolean }> = {
  card:              { label: "Card",               description: "Visa, Mastercard, Amex, Apple Pay, Google Pay", fee: "2.9% + 30¢" },
  us_bank_account:   { label: "ACH bank transfer",  description: "US bank accounts (USD only)",             fee: "0.8%, max $5" },
  link:              { label: "Link",               description: "Stripe's one-click checkout (req. Card)",  fee: "2.9% + 30¢" },
  sepa_debit:        { label: "SEPA Direct Debit",  description: "European bank accounts (EUR only)",       fee: "0.8%, max €5" },
  ideal:             { label: "iDEAL",              description: "Dutch bank transfers (Netherlands only)",  fee: "80¢ flat" },
  bacs_debit:        { label: "Bacs Direct Debit",  description: "UK bank accounts (GBP only)",            fee: "1%, max £2" },
  klarna:            { label: "Klarna",             description: "Pay in installments",                     fee: "~3.29% + 30¢", bnpl: true },
  afterpay_clearpay: { label: "Afterpay / Clearpay",description: "Pay in 4 installments",                  fee: "~6% + 30¢",    bnpl: true },
  affirm:            { label: "Affirm",             description: "Pay over time",                           fee: "~6% + 30¢",    bnpl: true },
  cashapp:           { label: "Cash App Pay",       description: "Cash App mobile payments",               fee: "2.9% + 30¢" },
};

export function PaymentsSection() {
  const [status, setStatus] = useState<PaymentStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [secretKey, setSecretKey] = useState("");
  const [savedMethods, setSavedMethods] = useState<string[]>(["card"]);
  const [selectedMethods, setSelectedMethods] = useState<string[]>(["card"]);
  const [availableMethods, setAvailableMethods] = useState<{ id: string; active: boolean }[]>([]);
  const [showMethods, setShowMethods] = useState(false);
  const { success, error: showError, info } = useToast();
  const confirm = useConfirm();
  const planFeatures = usePlanFeatures();
  const isTrialing: boolean = useIsTrialing();
  const connectTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    apiFetch<PaymentStatus>("/payments/status")
      .then((data) => {
        setStatus(data);
        const methods: string[] = data.paymentMethods?.length > 0 ? data.paymentMethods : ["card"];
        setSavedMethods(methods);
        setSelectedMethods(methods);
      })
      .catch((err: unknown) => {
        console.error("Failed to load payment status", err);
        setStatus(DISCONNECTED);
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    return () => {
      if (connectTimeout.current) clearTimeout(connectTimeout.current);
    };
  }, []);

  useEffect(() => {
    if (status?.enabled !== true) return;
    apiFetch<{ methods: { id: string; active: boolean }[] }>("/payments/available-methods")
      .then((data) => setAvailableMethods(data.methods))
      .catch(() => {});
  }, [status?.enabled]);

  // Handle OAuth redirect results (Connect mode)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const stripeParam = params.get("stripe");
    const errorParam = params.get("error");

    if (stripeParam === "connected") {
      success("Stripe account connected successfully");
      apiFetch<PaymentStatus>("/payments/status").then(setStatus);
    } else if (stripeParam === "cancelled" || errorParam === "access_denied") {
      info("Stripe connection was cancelled. You can try again whenever you're ready.");
    } else if (stripeParam === "error") {
      showError("Something went wrong connecting your Stripe account. Please try again.");
    }

    if (stripeParam || errorParam) {
      const url = new URL(window.location.href);
      url.searchParams.delete("stripe");
      url.searchParams.delete("error");
      window.history.replaceState({}, "", url.toString());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Direct Keys handlers ──

  const handleSaveKey = async () => {
    if (!secretKey.trim()) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ livemode: boolean }>(
        "/payments/direct/save-key",
        {
          method: "POST",
          body: JSON.stringify({ stripeSecretKey: secretKey.trim() }),
        },
      );
      setSecretKey("");
      setStatus({ mode: "direct", enabled: true, livemode: res.livemode, paymentMethods: ["card"] });
      success("Stripe key saved. Webhook registered automatically.");
    } catch (err) {
      console.error("Failed to save Stripe key", err);
      showError(err instanceof Error ? err.message : "Failed to save Stripe key");
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveKey = async () => {
    const ok: boolean = await confirm({
      title: "Remove Stripe key",
      message: "Clients will no longer be able to pay invoices online.",
      confirmLabel: "Remove",
      variant: "danger",
    });
    if (!ok) return;
    setDisconnecting(true);
    try {
      await apiFetch("/payments/direct/remove-key", { method: "POST" });
      setStatus(DISCONNECTED);
      success("Stripe key removed");
    } catch (err) {
      console.error("Failed to remove key", err);
      showError(err instanceof Error ? err.message : "Failed to remove key");
    } finally {
      setDisconnecting(false);
    }
  };

  // ── Connect OAuth handlers ──

  const handleConnect = async () => {
    setConnecting(true);
    try {
      const returnUrl = window.location.href.split("?")[0];
      const res = await apiFetch<{ url: string }>("/payments/connect/authorize", {
        method: "POST",
        body: JSON.stringify({ returnUrl }),
      });
      connectTimeout.current = setTimeout(() => {
        setConnecting(false);
        showError("Redirect took too long. Please try again.");
      }, 15000);
      window.location.href = res.url;
    } catch (err) {
      console.error("Failed to start Stripe Connect", err);
      showError(err instanceof Error ? err.message : "Failed to start Stripe Connect");
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    const ok: boolean = await confirm({
      title: "Disconnect Stripe",
      message: "Clients will no longer be able to pay invoices online.",
      confirmLabel: "Disconnect",
      variant: "danger",
    });
    if (!ok) return;
    setDisconnecting(true);
    try {
      await apiFetch("/payments/connect/disconnect", { method: "POST" });
      setStatus({ ...DISCONNECTED, mode: "connect" });
      success("Stripe account disconnected");
    } catch (err) {
      console.error("Failed to disconnect", err);
      showError(err instanceof Error ? err.message : "Failed to disconnect");
    } finally {
      setDisconnecting(false);
    }
  };

  useUnsavedPart({
    // The order they were ticked in doesn't matter.
    dirty: [...selectedMethods].sort().join() !== [...savedMethods].sort().join(),
    label: "payment methods",
    save: async () => {
      await apiFetch("/payments/payment-methods", {
        method: "POST",
        body: JSON.stringify({ paymentMethods: selectedMethods }),
      });
      setSavedMethods(selectedMethods);
    },
    discard: () => setSelectedMethods(savedMethods),
  });

  if (loading || !planFeatures) {
    return (
      <SettingsSection title={TITLE}>
        <SettingsLoading className="h-36" />
      </SettingsSection>
    );
  }

  // Free plan with nothing connected: online payments are a Pro feature
  if (!planFeatures.online_payments && !status?.enabled) {
    return (
      <section className={sectionClass} data-testid="payments-locked">
        <div className="flex items-center gap-2">
          <SectionHeading title={TITLE} />
          <ProBadge />
        </div>
        <p className="text-sm text-[var(--muted-foreground)]">
          Connect Stripe so clients can pay by card or bank transfer from the portal.
        </p>
        <UpgradeLink reason="online-payments" />
      </section>
    );
  }

  // ── Connected state (either mode) ──
  if (status?.enabled) {
    return (
      <SettingsSection
        title={TITLE}
        intro="Clients can pay invoices directly from the portal. Payments go to your Stripe account."
      >
        {isTrialing && <TrialTag />}
        {!planFeatures.online_payments && (
          <p className="text-sm text-amber-700 dark:text-amber-400" data-testid="payments-paused">
            Online payments are paused on the Free plan. Clients won&apos;t see a pay button until you upgrade.{" "}
            <UpgradeLink reason="online-payments" />
          </p>
        )}
        <div className="flex items-center gap-2 p-3 border border-[var(--border)] rounded-lg bg-[var(--muted)]">
          <div className="w-2 h-2 rounded-full bg-green-500" />
          <span className="text-sm font-medium">Connected</span>
          <span className="text-xs text-[var(--muted-foreground)]">
            {status.mode === "connect" ? "via Stripe Connect" : "via API key"}
          </span>
          <span
            className={`text-xs px-2 py-0.5 rounded-full ml-auto ${
              status.livemode
                ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                : "bg-amber-500/20 text-amber-700 dark:text-amber-300"
            }`}
          >
            {status.livemode ? "Live" : "Test mode"}
          </span>
        </div>
        {!status.livemode && (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            Clients cannot submit real payments in test mode. Use a live Stripe key to accept real payments.
          </p>
        )}
        <div>
          <button
            type="button"
            onClick={() => setShowMethods((v) => !v)}
            className="flex items-center justify-between w-full text-sm font-medium"
          >
            <span>Accepted payment methods</span>
            <ChevronDown
              size={16}
              className={`text-[var(--muted-foreground)] transition-transform ${showMethods ? "rotate-180" : ""}`}
            />
          </button>
          {showMethods && (
            <div className="mt-3 space-y-3">
              {availableMethods.length === 0 ? (
                <div className="space-y-2">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="h-10 bg-[var(--muted)] rounded animate-pulse" />
                  ))}
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between px-1 pb-1 border-b border-[var(--border)]">
                    <span className="text-xs text-[var(--muted-foreground)]">Method</span>
                    <span className="text-xs text-[var(--muted-foreground)]">Stripe fee</span>
                  </div>
                  {availableMethods.map((m) => {
                    const meta = METHOD_META[m.id];
                    if (!meta) return null;
                    // Can't uncheck the last selected method
                    const isLastSelected = selectedMethods.includes(m.id) && selectedMethods.length === 1;
                    const disabled = !m.active || isLastSelected;
                    return (
                      <label key={m.id} className={`flex items-start gap-3 ${disabled ? "opacity-50" : "cursor-pointer"}`}>
                        <input
                          type="checkbox"
                          checked={selectedMethods.includes(m.id)}
                          disabled={disabled}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedMethods((prev) => [...prev, m.id]);
                            else setSelectedMethods((prev) => prev.filter((x) => x !== m.id));
                          }}
                          className="mt-1"
                        />
                        <span className="flex-1">
                          <span className="flex items-center justify-between">
                            <span className="text-sm font-medium">{meta.label}</span>
                            <span className="text-xs text-[var(--muted-foreground)] font-mono">{meta.fee}</span>
                          </span>
                          <span className="block text-xs text-[var(--muted-foreground)]">{meta.description}</span>
                          {!m.active && (
                            <span className="block text-xs text-[var(--muted-foreground)] mt-0.5">
                              {meta.bnpl ? (
                                <>Enable in your{" "}
                                  <a
                                    href="https://dashboard.stripe.com/settings/payment_methods"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="underline"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    Stripe dashboard
                                  </a>
                                  {" "}to use this</>
                              ) : (
                                <span className="relative group/tip inline-block">
                                  Not available for your Stripe account
                                  <span className="pointer-events-none absolute bottom-full left-0 mb-1.5 w-56 rounded-md bg-[var(--foreground)] text-[var(--background)] text-xs px-2.5 py-1.5 opacity-0 group-hover/tip:opacity-100 transition-opacity z-10 shadow-md">
                                    You may be able to enable this in your{" "}
                                    <a
                                      href="https://dashboard.stripe.com/settings/payment_methods"
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="underline pointer-events-auto"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      Stripe dashboard
                                    </a>
                                    {" "}based on your account's country and capabilities.
                                  </span>
                                </span>
                              )}
                            </span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                </>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={status.mode === "connect" ? handleDisconnect : handleRemoveKey}
          disabled={disconnecting}
          className={dangerOutlineButton}
        >
          <Unlink size={16} />
          {disconnecting
            ? "Disconnecting..."
            : status.mode === "connect"
              ? "Disconnect Stripe"
              : "Remove Stripe key"}
        </button>
      </SettingsSection>
    );
  }

  // ── Not connected: Connect mode ──
  if (status?.mode === "connect") {
    return (
      <SettingsSection
        title={TITLE}
        intro="Connect your Stripe account to let clients pay invoices directly from the portal."
      >
        {isTrialing && <TrialTag />}
        <button
          type="button"
          onClick={handleConnect}
          disabled={connecting}
          className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#635bff] px-4 text-sm font-medium text-white transition-colors hover:bg-[#5851db] disabled:opacity-50"
        >
          <ExternalLink size={16} />
          {connecting ? "Redirecting..." : "Connect with Stripe"}
        </button>
      </SettingsSection>
    );
  }

  // ── Not connected: Direct keys mode ──
  return (
    <SettingsSection
      title={TITLE}
      intro="Enter your Stripe secret key to let clients pay invoices directly from the portal. Your key is stored encrypted and never displayed again."
    >
      {isTrialing && <TrialTag />}
      <Field
        id="stripe-key"
        label="Stripe secret key"
        hint={
          <>
            Find your key at{" "}
            <a
              href="https://dashboard.stripe.com/apikeys"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--primary)] hover:underline"
            >
              dashboard.stripe.com/apikeys
            </a>
          </>
        }
      >
        <input
          id="stripe-key"
          type="password"
          autoComplete="off"
          value={secretKey}
          onChange={(e) => setSecretKey(e.target.value)}
          placeholder="sk_test_... or sk_live_..."
          className={`${inputClass} font-mono`}
        />
      </Field>
      <button
        type="button"
        onClick={handleSaveKey}
        disabled={saving || !secretKey.trim()}
        className={primaryButton}
      >
        {saving ? "Connecting..." : "Save and connect"}
      </button>
    </SettingsSection>
  );
}
