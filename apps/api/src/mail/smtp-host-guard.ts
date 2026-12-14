import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivateAddress, SsrfError } from "../embeds/safe-fetch";
import { smtpTransportOptions } from "./smtp-security";
import type { SmtpConfig, SmtpTransportOptions } from "./smtp-security";

/** Every address a hostname resolves to. */
export type LookupAll = (host: string) => Promise<string[]>;

export const lookupAll: LookupAll = async (host: string): Promise<string[]> =>
  (await lookup(host, { all: true })).map((r: { address: string }) => r.address);

/**
 * Whether a workspace may point SMTP at a private, loopback or link-local host.
 * Self-hosted installs (billing off) often relay through a local mail server, so
 * they may; on the hosted service that would let a workspace probe our network,
 * so it is refused unless SMTP_ALLOW_PRIVATE_HOSTS=true.
 */
export function smtpAllowsPrivateHosts(config: { get(key: string): string | undefined }): boolean {
  if (config.get("SMTP_ALLOW_PRIVATE_HOSTS") === "true") return true;
  return config.get("BILLING_ENABLED") !== "true";
}

/**
 * The nodemailer options for an SMTP config. Unless private hosts are allowed,
 * the host is resolved, every address must be public, and the connection is
 * pinned to the checked address (with the hostname kept for TLS) so DNS cannot
 * change between the check and the connect. Throws SsrfError otherwise.
 */
export async function resolveSmtpConnection(
  smtp: SmtpConfig,
  allowPrivate: boolean,
  lookupFn: LookupAll = lookupAll,
): Promise<SmtpTransportOptions> {
  if (allowPrivate) return smtpTransportOptions(smtp);
  const host: string = smtp.host?.trim() ?? "";
  // nodemailer falls back to localhost when no host is given.
  if (!host) throw new SsrfError("SMTP host is not set");

  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new SsrfError(`SMTP host ${host} is a private address`);
    return smtpTransportOptions({ ...smtp, host });
  }

  const addresses: string[] = await lookupFn(host);
  if (addresses.length === 0) throw new SsrfError(`Could not resolve SMTP host ${host}`);
  const blocked: string | undefined = addresses.find((address: string) => isPrivateAddress(address));
  if (blocked) throw new SsrfError(`SMTP host ${host} resolves to private address ${blocked}`);
  return { ...smtpTransportOptions(smtp), host: addresses[0], tls: { servername: host } };
}
