import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { SMTP_ALLOWED_PORTS, SMTP_PORT_MESSAGE } from "@atrium/shared";
import { isPrivateAddress, SsrfError } from "../embeds/safe-fetch";
import { smtpTransportOptions } from "./smtp-security";
import type { SmtpConfig, SmtpTransportOptions } from "./smtp-security";

/** Every address a hostname resolves to. */
export type LookupAll = (host: string) => Promise<string[]>;

export const lookupAll: LookupAll = async (host: string): Promise<string[]> =>
  (await lookup(host, { all: true })).map((r: { address: string }) => r.address);

/** An SMTP port outside SMTP_ALLOWED_PORTS. */
export class SmtpPortError extends Error {}

export function isAllowedSmtpPort(port: number): boolean {
  return SMTP_ALLOWED_PORTS.includes(port);
}

/**
 * Whether this workspace may point SMTP at a private, loopback or link-local
 * host. A private host lets the mailer reach the server's own network, so only
 * when one of these holds:
 * - SMTP_ALLOW_PRIVATE_HOSTS=true (the operator opted in, hosted or not);
 * - self-hosted (billing off) with ALLOW_SIGNUPS=false, so every workspace
 *   was created by someone the operator let in;
 * - self-hosted and this is the instance's first workspace (the operator's own).
 * `firstOrganizationId` is only called when the answer depends on it.
 */
export async function smtpAllowsPrivateHosts(
  config: { get(key: string): string | undefined },
  organizationId: string | undefined,
  firstOrganizationId: () => Promise<string | null>,
): Promise<boolean> {
  if (config.get("SMTP_ALLOW_PRIVATE_HOSTS") === "true") return true;
  if (config.get("BILLING_ENABLED") === "true") return false;
  if (config.get("ALLOW_SIGNUPS") === "false") return true;
  if (!organizationId) return false;
  return (await firstOrganizationId()) === organizationId;
}

/**
 * The nodemailer options for an SMTP config. The port must be an allowed one
 * (SmtpPortError otherwise). Unless private hosts are allowed, the host is resolved, every address must be public, and the connection is
 * pinned to the checked address (with the hostname kept for TLS) so DNS cannot
 * change between the check and the connect. Throws SsrfError otherwise.
 */
export async function resolveSmtpConnection(
  smtp: SmtpConfig,
  allowPrivate: boolean,
  lookupFn: LookupAll = lookupAll,
): Promise<SmtpTransportOptions> {
  if (!isAllowedSmtpPort(smtp.port)) throw new SmtpPortError(SMTP_PORT_MESSAGE);
  if (allowPrivate) return smtpTransportOptions(smtp);
  const host: string = smtp.host?.trim() ?? "";
  // nodemailer falls back to localhost when no host is given.
  if (!host) throw new SsrfError("SMTP host is not set");

  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new SsrfError(`SMTP host ${host} is a private address`);
    return smtpTransportOptions({ ...smtp, host });
  }

  // A lookup failure is refused like a private address, so callers can't tell the two apart.
  let addresses: string[];
  try {
    addresses = await lookupFn(host);
  } catch (err: unknown) {
    throw new SsrfError(`Could not resolve SMTP host ${host}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (addresses.length === 0) throw new SsrfError(`Could not resolve SMTP host ${host}`);
  const blocked: string | undefined = addresses.find((address: string) => isPrivateAddress(address));
  if (blocked) throw new SsrfError(`SMTP host ${host} resolves to private address ${blocked}`);
  return { ...smtpTransportOptions(smtp), host: addresses[0], tls: { servername: host } };
}
