import { describe, expect, it } from "bun:test";
import { resolveSmtpSecurity, SMTP_ERROR, smtpErrorLogFields, smtpErrorMessage, smtpTransportOptions, smtpTransportSecurity } from "./smtp-security";
import type { SmtpConfig } from "./smtp-security";

describe("smtpTransportOptions", () => {
  const base: SmtpConfig = { host: "smtp.example.com", port: 587, user: "me", pass: "secret", security: "starttls" };

  it("builds the connection options with the mode's TLS flags", () => {
    expect(smtpTransportOptions(base)).toEqual({
      host: "smtp.example.com",
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: "me", pass: "secret" },
    });
    expect(smtpTransportOptions({ ...base, port: 465, security: "tls" })).toMatchObject({ secure: true, requireTLS: false });
  });

  it("leaves auth out without a username and password", () => {
    expect(smtpTransportOptions({ ...base, user: null, pass: null }).auth).toBeUndefined();
    expect(smtpTransportOptions({ ...base, pass: null }).auth).toBeUndefined();
  });

  it("leaves the host undefined when none is set", () => {
    expect(smtpTransportOptions({ ...base, host: null }).host).toBeUndefined();
  });
});

describe("resolveSmtpSecurity", () => {
  it("uses a stored mode as is", () => {
    expect(resolveSmtpSecurity("tls", true, 587)).toBe("tls");
    expect(resolveSmtpSecurity("starttls", false, 465)).toBe("starttls");
    expect(resolveSmtpSecurity("none", true, 465)).toBe("none");
  });

  it("derives a mode from the old checkbox when none is stored", () => {
    expect(resolveSmtpSecurity(null, true, 465)).toBe("tls");
    expect(resolveSmtpSecurity(null, true, 587)).toBe("starttls");
    expect(resolveSmtpSecurity(null, false, 587)).toBe("none");
  });

  it("treats port 465 as implicit TLS even with the old checkbox off", () => {
    expect(resolveSmtpSecurity(null, false, 465)).toBe("tls");
  });

  it("defaults to STARTTLS when nothing is known", () => {
    expect(resolveSmtpSecurity(null, null, null)).toBe("starttls");
    expect(resolveSmtpSecurity(undefined, undefined, undefined)).toBe("starttls");
  });

  it("ignores an unknown stored value", () => {
    expect(resolveSmtpSecurity("ssl", true, 587)).toBe("starttls");
  });
});

describe("smtpTransportSecurity", () => {
  it("maps each mode to nodemailer options", () => {
    expect(smtpTransportSecurity("tls")).toEqual({ secure: true, requireTLS: false });
    expect(smtpTransportSecurity("starttls")).toEqual({ secure: false, requireTLS: true });
    expect(smtpTransportSecurity("none")).toEqual({ secure: false, requireTLS: false });
  });
});

describe("smtpErrorMessage", () => {
  const openssl = "80A1B9F401000000:error:0A00010B:SSL routines:tls_validate_record_header:wrong version number";
  const smtpError = (message: string, fields: Record<string, unknown>): Error => Object.assign(new Error(message), fields);

  it("explains a TLS handshake against a plain-text server", () => {
    const message: string = smtpErrorMessage(new Error(openssl), "tls", 587);
    expect(message).toStartWith(SMTP_ERROR.TLS);
    expect(message).toContain("port 587");
    expect(message).toContain("STARTTLS");
    expect(message).not.toContain("SSL routines");
  });

  it("explains a silent server when STARTTLS is used on an implicit-TLS port", () => {
    const message: string = smtpErrorMessage(new Error("Greeting never received"), "starttls", 465);
    expect(message).toStartWith(SMTP_ERROR.CONNECT);
    expect(message).toContain("port 465");
    expect(message).toContain("SSL/TLS");
  });

  it("never echoes a service banner", () => {
    const banner = smtpError("Invalid greeting. response=SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13: SSH-2.0-OpenSSH_9.6p1", { code: "EPROTOCOL" });
    const message: string = smtpErrorMessage(banner, "starttls", 587);
    expect(message).toBe(SMTP_ERROR.CONNECT);
    expect(message).not.toContain("SSH");
  });

  it.each([
    [smtpError("Invalid login: 535 5.7.8 Authentication credentials invalid", { code: "EAUTH", responseCode: 535 }), SMTP_ERROR.AUTH],
    [smtpError("connect ECONNREFUSED 203.0.114.10:587", { code: "ESOCKET" }), SMTP_ERROR.CONNECT],
    [smtpError("Connection timeout", { code: "ETIMEDOUT" }), SMTP_ERROR.CONNECT],
    [smtpError("self-signed certificate in certificate chain", { code: "ESOCKET" }), SMTP_ERROR.TLS],
    [smtpError("Error initiating TLS", { code: "ETLS" }), SMTP_ERROR.TLS],
    [smtpError("Can't send mail - all recipients were rejected: 550 5.1.1 relay denied", { code: "EENVELOPE", responseCode: 550 }), SMTP_ERROR.REFUSED],
    [smtpError("something odd: internal-host-7 said hello", {}), SMTP_ERROR.UNKNOWN],
  ])("reports only a category (%#)", (err: Error, expected: string) => {
    expect(smtpErrorMessage(err, "starttls", 587)).toBe(expected);
  });
});

describe("smtpErrorLogFields", () => {
  it("keeps the detail for the log but blanks the username and password", () => {
    const err = Object.assign(new Error("Invalid login for me@example.com with hunter2"), { code: "EAUTH", responseCode: 535 });
    expect(smtpErrorLogFields(err, { user: "me@example.com", pass: "hunter2" })).toEqual({
      code: "EAUTH",
      responseCode: 535,
      error: "Invalid login for [redacted] with [redacted]",
    });
  });
});
