import {
  Body,
  Container,
  Head,
  Heading,
  Html,
  Link,
  Preview,
  Text,
} from "@react-email/components";
import * as React from "react";

interface SigningLinkEmailProps {
  clientName: string;
  senderName: string;
  projectName: string;
  documentTitle: string;
  documentType: string;
  signUrl: string;
  expiresOn: string;
}

export function SigningLinkEmail({
  clientName,
  senderName,
  projectName,
  documentTitle,
  documentType,
  signUrl,
  expiresOn,
}: SigningLinkEmailProps) {
  return (
    <Html>
      <Head />
      <Preview>Please sign: {documentTitle}</Preview>
      <Body style={{ fontFamily: "sans-serif", padding: "40px 0" }}>
        <Container style={{ maxWidth: "480px", margin: "0 auto" }}>
          <Heading style={{ fontSize: "24px", marginBottom: "24px" }}>
            A document is ready for your signature
          </Heading>
          <Text style={{ fontSize: "16px", lineHeight: "24px" }}>
            {clientName}, {senderName} sent you the {documentType}{" "}
            <strong>{documentTitle}</strong> on {projectName} to sign. You can
            sign it from this link without logging in.
          </Text>
          <Link
            href={signUrl}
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
            Review and Sign
          </Link>
          <Text style={{ fontSize: "14px", color: "#374151", marginTop: "24px" }}>
            This link is for you only and works until {expiresOn}. Please don't
            forward it.
          </Text>
          <Text style={{ fontSize: "14px", color: "#6b7280" }}>
            You are receiving this email because you are a client on this
            project.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
