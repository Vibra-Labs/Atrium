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

interface RecurringInvoiceReadyEmailProps {
  recipientName: string;
  invoiceNumber: string;
  amount: string;
  projectName: string;
  dashboardUrl: string;
  /** It was set to send itself but couldn't (no clients on the project, or sending failed). */
  couldNotSend?: boolean;
}

/** A repeating invoice issued its next copy as a draft; someone has to review and send it. */
export function RecurringInvoiceReadyEmail({
  recipientName,
  invoiceNumber,
  amount,
  projectName,
  dashboardUrl,
  couldNotSend = false,
}: RecurringInvoiceReadyEmailProps): React.ReactElement {
  return (
    <Html>
      <Head />
      <Preview>Invoice {invoiceNumber} is ready to send</Preview>
      <Body style={{ fontFamily: "sans-serif", padding: "40px 0" }}>
        <Container style={{ maxWidth: "480px", margin: "0 auto" }}>
          <Heading style={{ fontSize: "24px", marginBottom: "24px" }}>
            Invoice ready to send
          </Heading>
          <Text style={{ fontSize: "16px", lineHeight: "24px" }}>
            {recipientName}, this period's copy of your repeating invoice for {projectName} is
            ready: {invoiceNumber}, {amount}. It's saved as a draft and won't reach your client
            until you send it.
          </Text>
          <Link
            href={dashboardUrl}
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
            Review and send
          </Link>
          <Text style={{ fontSize: "14px", color: "#6b7280", marginTop: "24px" }}>
            {couldNotSend
              ? "It was set to send automatically but couldn't be sent. Check that the project has a client, then send it yourself."
              : 'To have future copies go out by themselves, turn on "Send automatically" on the invoice.'}
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
