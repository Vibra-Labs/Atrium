"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { NOTIFICATIONS_PATH } from "@/lib/last-dashboard-page";
import { PageHeading } from "../page-heading";
import { ProfileSection } from "../profile/profile-section";

export default function AccountSettingsPage(): React.ReactElement {
  const router = useRouter();

  // Emails sent before notifications had their own page link here. The server never sees the #.
  useEffect(() => {
    if (window.location.hash === "#notifications") router.replace(NOTIFICATIONS_PATH);
  }, [router]);

  return (
    <div>
      <PageHeading title="Profile" intro="Your name and account." />
      <ProfileSection />
    </div>
  );
}
