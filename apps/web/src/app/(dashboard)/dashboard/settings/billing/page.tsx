"use client";

import { BillingSection } from "./billing-section";
import { PaymentsSection } from "../system/payments-section";
import { CurrencySection } from "../system/currency-section";
import { useAppConfig } from "@/lib/app-config";
import { CreditCard } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { checkoutSourceFrom, trackCheckoutCompleted } from "@/lib/checkout-return";

interface CheckoutReturn {
  success: boolean;
  purchased: string | null;
  source: string | null;
}

function readCheckoutReturn(): CheckoutReturn {
  if (typeof window === "undefined") return { success: false, purchased: null, source: null };
  const params: URLSearchParams = new URLSearchParams(window.location.search);
  return { success: params.get("success") === "true", purchased: params.get("purchased"), source: params.get("source") };
}

export default function BillingPage(): React.ReactElement {
  const config = useAppConfig();
  const billingEnabled = config?.billingEnabled ?? false;
  // Read once at mount: the query is cleared below, and the billing section may
  // only mount after the app config loads.
  const [checkout] = useState<CheckoutReturn>(readCheckoutReturn);
  const counted = useRef<boolean>(false);

  useEffect(() => {
    if (!checkout.success || counted.current) return;
    counted.current = true;
    trackCheckoutCompleted(checkout.purchased, checkoutSourceFrom(checkout.source));
    // Cleared so a refresh doesn't count the checkout again.
    window.history.replaceState({}, "", window.location.pathname);
  }, [checkout]);

  return (
    <div className="space-y-12 divide-y divide-[var(--border)]">
      {/* 1. Atrium Subscription & Plan Limits (if enabled on this deployment) */}
      {billingEnabled ? (
        <div>
          <BillingSection checkoutSuccess={checkout.success} />
        </div>
      ) : (
        <div className="pb-2">
          <p className="text-sm text-[var(--muted-foreground)]">
            Atrium subscription billing is not enabled on this deployment.
          </p>
        </div>
      )}

      {/* 2. Client Invoice Payments via Stripe Connect */}
      <div className={billingEnabled ? "pt-10 space-y-4 max-w-lg" : "max-w-lg"}>
        <div className="flex items-center gap-2">
          <CreditCard size={18} className="text-[var(--primary)]" />
          <h2 className="text-base font-semibold text-[var(--foreground)]">Client Invoice Payments</h2>
        </div>
        <p className="text-sm text-[var(--muted-foreground)]">
          Connect your Stripe account to let clients pay their invoices directly through their portal.
        </p>
        <div className="pt-2">
          <CurrencySection />
        </div>
        <div className="pt-2">
          <PaymentsSection />
        </div>
      </div>
    </div>
  );
}
