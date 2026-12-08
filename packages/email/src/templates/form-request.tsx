import { Body, Container, Head, Heading, Html, Link, Preview, Text } from "@react-email/components";
import * as React from "react";

interface FormRequestEmailProps {
  clientName: string;
  projectName: string;
  formTitle: string;
  portalUrl: string;
}

/** Tells a client the team sent them a form to fill in. */
export function FormRequestEmail({ clientName, projectName, formTitle, portalUrl }: FormRequestEmailProps): React.ReactElement {
  return (
    <Html>
      <Head />
      <Preview>Please fill in: {formTitle}</Preview>
      <Body style={{ fontFamily: "sans-serif", padding: "40px 0" }}>
        <Container style={{ maxWidth: "480px", margin: "0 auto" }}>
          <Heading style={{ fontSize: "24px", marginBottom: "24px" }}>A form is waiting for you</Heading>
          <Text style={{ fontSize: "16px", lineHeight: "24px" }}>
            {clientName}, please fill in <strong>{formTitle}</strong> for {projectName}. It only takes a few minutes.
          </Text>
          <Link
            href={portalUrl}
            style={{
              display: "inline-block",
              padding: "12px 24px",
              backgroundColor: "#006b68",
              color: "#ffffff",
              borderRadius: "6px",
              textDecoration: "none",
              fontSize: "16px",
              marginTop: "16px",
            }}
          >
            Fill it in
          </Link>
          <Text style={{ fontSize: "14px", color: "#6b7280", marginTop: "24px" }}>
            You are receiving this email because you are a client on this project.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
