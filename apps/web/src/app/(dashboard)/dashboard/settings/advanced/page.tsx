"use client";

import { OwnerOnly } from "@/components/owner-only";
import { useAppConfig } from "@/lib/app-config";
import { GeneralSection } from "../general/general-section";
import { PageHeading } from "../page-heading";

export default function AdvancedSettingsPage(): React.ReactElement {
  const hosted: boolean = useAppConfig()?.billingEnabled === true;

  return (
    <div>
      <PageHeading title="Advanced" intro="Most workspaces never need to change these." />
      <OwnerOnly>
        <div className="space-y-8">
          <GeneralSection part="advanced" />
          {/* The hosted menu has no Email entry, so a workspace's own mail settings live here. */}
          {hosted && <GeneralSection part="email" />}
        </div>
      </OwnerOnly>
    </div>
  );
}
