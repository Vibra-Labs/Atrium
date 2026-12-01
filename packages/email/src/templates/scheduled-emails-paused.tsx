import { Body, Container, Head, Heading, Html, Link, Preview, Text } from "@react-email/components";
import * as React from "react";

interface ScheduledEmailsPausedEmailProps {
  organizationNames: string[];
  mondayDigest: boolean;
  weeklyReminders: boolean;
  settingsUrl: string;
}

const BUTTON: React.CSSProperties = {
  display: "inline-block",
  padding: "12px 24px",
  borderRadius: "6px",
  textDecoration: "none",
  fontSize: "16px",
  marginTop: "16px",
  backgroundColor: "#006b68",
  color: "#ffffff",
};

/** "A", "A and B", "A, B and C". */
function list(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** One-time notice sent when Atrium switches off the Monday digest and Friday reminder for inactivity. */
export function ScheduledEmailsPausedEmail({
  organizationNames,
  mondayDigest,
  weeklyReminders,
  settingsUrl,
}: ScheduledEmailsPausedEmailProps): React.ReactElement {
  const stopped: string[] = [];
  if (mondayDigest) stopped.push("the Monday digest");
  if (weeklyReminders) stopped.push("Friday update reminders");
  return (
    <Html>
      <Head />
      <Preview>We've paused your Atrium weekly emails</Preview>
      <Body style={{ fontFamily: "sans-serif", padding: "40px 0" }}>
        <Container style={{ maxWidth: "480px", margin: "0 auto" }}>
          <Heading style={{ fontSize: "24px", marginBottom: "24px" }}>We've paused your weekly emails</Heading>
          <Text style={{ fontSize: "16px", lineHeight: "24px" }}>
            You haven't used Atrium in a month, so we've stopped sending {list(stopped)} for{" "}
            <strong>{list(organizationNames)}</strong>.
          </Text>
          <Link href={settingsUrl} style={BUTTON}>
            Turn them back on
          </Link>
          <Text style={{ fontSize: "13px", color: "#6b7280", marginTop: "32px" }}>
            This is a one-time notice. Nothing else about your workspace has changed.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
