import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Html,
  Preview,
  Text,
} from "@react-email/components";
import * as React from "react";

interface InviteNudgeEmailProps {
  organizationName: string;
  inviteUrl: string;
}

export function InviteNudgeEmail({ organizationName, inviteUrl }: InviteNudgeEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>Your portal is ready. Invite a client to see it in action.</Preview>
      <Body style={{ fontFamily: "sans-serif", padding: "40px 0" }}>
        <Container style={{ maxWidth: "480px", margin: "0 auto" }}>
          <Heading style={{ fontSize: "24px", marginBottom: "24px" }}>
            Invite your first client
          </Heading>
          <Text style={{ fontSize: "16px", lineHeight: "24px" }}>
            <strong>{organizationName}</strong> is set up, but no client has been invited yet.
            Atrium pays off once a client can log in: they see project progress, review files and
            pay invoices in one place, and you stop answering &quot;where are we?&quot; emails.
          </Text>
          <Text style={{ fontSize: "16px", lineHeight: "24px" }}>
            Add them as a contact, then invite them to the portal. It takes a minute, and they get
            a link to set up their login.
          </Text>
          <Button
            href={inviteUrl}
            style={{
              backgroundColor: "#006b68",
              color: "#ffffff",
              padding: "12px 20px",
              borderRadius: "8px",
              fontSize: "15px",
              fontWeight: 600,
              textDecoration: "none",
              display: "inline-block",
              marginTop: "8px",
            }}
          >
            Invite a client
          </Button>
          <Text style={{ fontSize: "13px", color: "#6b7280", marginTop: "32px" }}>
            You are receiving this once because you created {organizationName} on Atrium a couple of
            days ago. We won&apos;t send it again.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
