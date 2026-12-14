import { SMTP_SECURITY, SMTP_SECURITY_VALUES } from "@atrium/shared";
import type { SmtpSecurity } from "@atrium/shared";

const IMPLICIT_TLS_PORT = 465;

/**
 * The connection mode to use. A stored mode wins. Older rows only have the
 * "Use TLS/SSL" checkbox, which nodemailer reads as implicit TLS, so on
 * port 587 a ticked box failed the handshake. Port 465 is always implicit TLS;
 * on any other port a ticked box means STARTTLS and an unticked one means none.
 */
export function resolveSmtpSecurity(
  stored: string | null | undefined,
  legacySecure: boolean | null | undefined,
  port: number | null | undefined,
): SmtpSecurity {
  const known: SmtpSecurity | undefined = SMTP_SECURITY_VALUES.find((value: SmtpSecurity) => value === stored);
  if (known) return known;
  if (port === IMPLICIT_TLS_PORT) return SMTP_SECURITY.TLS;
  return legacySecure === false ? SMTP_SECURITY.NONE : SMTP_SECURITY.STARTTLS;
}

/** The nodemailer options for a mode. "none" still upgrades to TLS when the server offers it. */
export function smtpTransportSecurity(security: SmtpSecurity): { secure: boolean; requireTLS: boolean } {
  return {
    secure: security === SMTP_SECURITY.TLS,
    requireTLS: security === SMTP_SECURITY.STARTTLS,
  };
}

export interface SmtpConfig {
  host: string | null;
  port: number;
  user: string | null;
  pass: string | null;
  security: SmtpSecurity;
}

export interface SmtpTransportOptions {
  host: string | undefined;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  auth: { user: string; pass: string } | undefined;
  /** Set when host is a pinned IP address, so TLS still checks the certificate against the hostname. */
  tls?: { servername: string };
}

/** The nodemailer connection options for an SMTP config; one place so sending and the test email agree. */
export function smtpTransportOptions(smtp: SmtpConfig): SmtpTransportOptions {
  return {
    host: smtp.host ?? undefined,
    port: smtp.port,
    ...smtpTransportSecurity(smtp.security),
    auth: smtp.user && smtp.pass ? { user: smtp.user, pass: smtp.pass } : undefined,
  };
}

/**
 * What the person is told when a send through their SMTP server fails. Never
 * the server's own text: that would echo whatever answered on the host and
 * port (an SSH banner, an internal service's greeting) back to the caller.
 */
export const SMTP_ERROR = {
  CONNECT: "Couldn't connect to the mail server",
  AUTH: "The mail server rejected the username or password",
  TLS: "Secure connection (TLS) to the mail server failed",
  REFUSED: "The mail server refused the message",
  UNKNOWN: "The mail server couldn't send the message",
} as const;

const CONNECT_CODES: string[] = [
  "ECONNECTION", "ETIMEDOUT", "EDNS", "ESOCKET", "EPROTOCOL", "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EHOSTUNREACH",
];

interface SmtpErrorFields {
  code: string | undefined;
  responseCode: number | undefined;
  message: string;
}

function smtpErrorFields(err: unknown): SmtpErrorFields {
  const fields: { code?: unknown; responseCode?: unknown } = typeof err === "object" && err !== null ? err : {};
  return {
    code: typeof fields.code === "string" ? fields.code : undefined,
    responseCode: typeof fields.responseCode === "number" ? fields.responseCode : undefined,
    message: err instanceof Error ? err.message : String(err),
  };
}

/** The SMTP_ERROR category for a nodemailer error. */
export function smtpErrorCategory(err: unknown): string {
  const { code, responseCode, message } = smtpErrorFields(err);
  if (code === "EAUTH" || code === "ENOAUTH" || responseCode === 535) return SMTP_ERROR.AUTH;
  if (code === "ETLS" || /\b(ssl|tls)\b|certificate|wrong version number/i.test(message)) return SMTP_ERROR.TLS;
  if (code === "EENVELOPE" || code === "EMESSAGE") return SMTP_ERROR.REFUSED;
  if ((code && CONNECT_CODES.includes(code)) || /greeting never received/i.test(message)) return SMTP_ERROR.CONNECT;
  return SMTP_ERROR.UNKNOWN;
}

/**
 * The message for a failed send: its category, plus our own hint when the
 * Security mode and port look mismatched. Contains no text from the server.
 */
export function smtpErrorMessage(err: unknown, security: SmtpSecurity, port: number): string {
  const category: string = smtpErrorCategory(err);
  const { message } = smtpErrorFields(err);
  if (security === SMTP_SECURITY.TLS && /wrong version number/i.test(message)) {
    return `${category}. The server on port ${port} did not accept an SSL/TLS connection. Most servers on port 587 want STARTTLS instead: set Security to STARTTLS, or use SSL/TLS with port 465.`;
  }
  if (security !== SMTP_SECURITY.TLS && /greeting never received/i.test(message)) {
    return `${category}. The server on port ${port} did not answer. If this is port 465, set Security to SSL/TLS.`;
  }
  return category;
}

/** The detail worth logging about a failed send, with the SMTP username and password blanked out. */
export function smtpErrorLogFields(
  err: unknown,
  smtp: Pick<SmtpConfig, "user" | "pass"> | null,
): { code: string | undefined; responseCode: number | undefined; error: string } {
  const { code, responseCode, message } = smtpErrorFields(err);
  let error: string = message;
  for (const secret of [smtp?.pass, smtp?.user]) {
    if (secret) error = error.split(secret).join("[redacted]");
  }
  return { code, responseCode, error };
}
