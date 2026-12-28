"use client";

import { useIsOwner } from "@/components/owner-only";
import { PageHeading } from "../page-heading";
import { CurrencySection } from "../system/currency-section";
import { PaymentsSection } from "../system/payments-section";
import { PaymentsSummary } from "../system/payments-summary";

export default function PaymentsSettingsPage(): React.ReactElement {
  const isOwner: boolean = useIsOwner();

  return (
    <div>
      <PageHeading
        title="Client payments"
        intro="The currency you invoice in, and how clients pay you online."
      />
      <div className="space-y-8">
        <CurrencySection />
        {isOwner ? <PaymentsSection /> : <PaymentsSummary />}
      </div>
    </div>
  );
}
