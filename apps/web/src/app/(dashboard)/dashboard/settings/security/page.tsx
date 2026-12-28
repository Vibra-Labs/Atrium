import { SecuritySection } from "@/components/two-factor/security-section";
import { SessionsSection } from "@/components/sessions-section";
import { PageHeading } from "../page-heading";
import { PasswordSection } from "./password-section";

export default function SecuritySettingsPage(): React.ReactElement {
  return (
    <div>
      <PageHeading title="Sign-in and security" intro="How you sign in, and where you are signed in." />
      <div className="space-y-8">
        <PasswordSection />
        <SecuritySection plain />
        <SessionsSection plain />
      </div>
    </div>
  );
}
