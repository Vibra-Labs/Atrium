import { Body, Container, Head, Heading, Html, Link, Preview, Text } from "@react-email/components";
import * as React from "react";

interface ScheduledEmailsPausedEmailProps {
  organizationName: string;
  settingsUrl: string;
}

const BUTTON = {
  display: "inline-block",
  padding: "12px 24px",
  borderRadius: "6px",
  textDecoration: "none",
  fontSize: "16px",
  marginTop: "16px",
  backgroundColor: "#006b68",
  color: "#ffffff",
};

/** One-time notice sent when Atrium switches off the Monday digest and Friday reminder for inactivity. */
export function ScheduledEmailsPausedEmail({ organizationName, settingsUrl }: ScheduledEmailsPausedEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>We've paused your Atrium weekly emails</Preview>
      <Body style={{ fontFamily: "sans-serif", padding: "40px 0" }}>
        <Container style={{ maxWidth: "480px", margin: "0 auto" }}>
          <Heading style={{ fontSize: "24px", marginBottom: "24px" }}>We've paused your weekly emails</Heading>
          <Text style={{ fontSize: "16px", lineHeight: "24px" }}>
            You haven't used Atrium in a month, so we've stopped sending the Monday digest and Friday update
            reminders for <strong>{organizationName}</strong>.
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
