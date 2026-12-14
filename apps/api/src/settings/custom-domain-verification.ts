import { createHmac } from "crypto";

/** The DNS label an owner adds a TXT record under to prove they control a custom domain. */
export const VERIFY_RECORD_LABEL = "_atrium-verify";

export interface DomainVerificationRecord {
  type: "TXT";
  name: string;
  value: string;
}

/** The TXT record that proves control of `domain` for this workspace. Stable, so it can be added before saving. */
export function domainVerificationRecord(key: Buffer, organizationId: string, domain: string): DomainVerificationRecord {
  const digest: string = createHmac("sha256", key).update(`${organizationId}:${domain}`).digest("hex").slice(0, 32);
  return { type: "TXT", name: `${VERIFY_RECORD_LABEL}.${domain}`, value: `atrium-verify=${digest}` };
}

/** Whether any TXT record (which DNS may split into several strings) equals the expected value. */
export function txtRecordsContain(records: string[][], value: string): boolean {
  return records.some((chunks: string[]) => chunks.join("").trim() === value);
}
