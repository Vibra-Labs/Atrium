import { OwnerOnly } from "@/components/owner-only";
import { GeneralSection } from "../general/general-section";
import { PageHeading } from "../page-heading";

export default function EmailSettingsPage(): React.ReactElement {
  return (
    <div>
      <PageHeading title="Email" intro="How Atrium sends invitations, password resets and other emails." />
      <OwnerOnly>
        <div className="space-y-8">
          <GeneralSection part="email" />
        </div>
      </OwnerOnly>
    </div>
  );
}
