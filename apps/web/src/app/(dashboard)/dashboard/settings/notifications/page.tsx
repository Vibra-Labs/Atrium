import { PageHeading } from "../page-heading";
import { EmailPreferencesSection } from "./email-preferences-section";

export default function NotificationsPage(): React.ReactElement {
  return (
    <div>
      <PageHeading title="Notifications" intro="Emails Atrium sends you about your work. This only changes your own." />
      <div>
        <EmailPreferencesSection />
      </div>
    </div>
  );
}
