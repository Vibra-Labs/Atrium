"use client";

import { BillingSection } from "./billing-section";
import { SettingsLoading } from "@/components/settings-ui";
import { PageHeading } from "../page-heading";
import { useAppConfig } from "@/lib/app-config";
import { useRouter } from "next/navigation";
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
  const router = useRouter();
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

  // Self-hosted installs have no plan; this page used to hold client payments too.
  const selfHosted: boolean = config?.billingEnabled === false;
  useEffect(() => {
    if (selfHosted) router.replace("/dashboard/settings/payments");
  }, [selfHosted, router]);

  return (
    <div>
      <PageHeading title="Plan" intro="Your Atrium subscription and what it includes." />
      {config?.billingEnabled ? (
        <BillingSection checkoutSuccess={checkout.success} />
      ) : (
        <SettingsLoading className="h-96" />
      )}
    </div>
  );
}
