import { describe, test, expect } from "bun:test";
import {
  auditMetadataUserIds,
  parseAuditMetadata,
  signingLinkDetail,
  SIGNING_LINK_GENERATED,
  SIGNING_LINK_REVOKED,
  VIA_SIGNING_LINK,
} from "./signing-link-audit";

const names: Record<string, string> = { staff: "Sam Staff", client: "Cara Client" };
const nameOf = (id: string): string => names[id] ?? "Unknown";

describe("signingLinkDetail", () => {
  test("names the signer a link was generated for", () => {
    expect(signingLinkDetail(SIGNING_LINK_GENERATED, { signerId: "client" }, nameOf))
      .toBe("Signing link generated for Cara Client");
  });

  test("names the signer whose link was revoked", () => {
    expect(signingLinkDetail(SIGNING_LINK_REVOKED, { signerId: "client" }, nameOf))
      .toBe("Signing link for Cara Client revoked");
  });

  test("marks a signature made through a staff-issued link with who issued it", () => {
    expect(signingLinkDetail("signed", { via: VIA_SIGNING_LINK, linkIssuedById: "staff" }, nameOf))
      .toBe("Signed through a link issued by Sam Staff, not from the signer's own login");
  });

  test("still marks a signature through a link whose issuer was never recorded", () => {
    expect(signingLinkDetail("signed", { via: VIA_SIGNING_LINK, linkIssuedById: null }, nameOf))
      .toContain("issuer not recorded");
  });

  test("says nothing extra for a signature made from the signer's own login", () => {
    expect(signingLinkDetail("signed", { fieldId: "f1" }, nameOf)).toBeNull();
    expect(signingLinkDetail("viewed", null, nameOf)).toBeNull();
  });
});

describe("audit metadata helpers", () => {
  test("parses JSON metadata and tolerates bad input", () => {
    expect(parseAuditMetadata('{"signerId":"client"}')).toEqual({ signerId: "client" });
    expect(parseAuditMetadata("not json")).toBeNull();
    expect(parseAuditMetadata(null)).toBeNull();
  });

  test("collects the users named in metadata", () => {
    expect(auditMetadataUserIds({ signerId: "client", linkIssuedById: "staff" })).toEqual(["client", "staff"]);
    expect(auditMetadataUserIds({ linkIssuedById: null })).toEqual([]);
  });
});

describe("signing-link IP matches", () => {
  const names: Record<string, string> = { "u-staff": "Ada Admin", "u-issuer": "Olive Owner" };
  const nameOf = (id: string): string => names[id] ?? "Unknown";

  test("says whose recent login shares the signer's IP", () => {
    expect(signingLinkDetail("signed", { via: "signing_link", linkIssuedById: "u-issuer", staffIpMatchIds: ["u-staff"] }, nameOf))
      .toBe("Signed through a link issued by Olive Owner, not from the signer's own login. Signed from the same IP address as a recent login by staff: Ada Admin");
  });

  test("names the matched staff so the certificate can print them", () => {
    expect(auditMetadataUserIds({ linkIssuedById: "u-issuer", staffIpMatchIds: ["u-staff"] }).sort()).toEqual(["u-issuer", "u-staff"]);
  });
});
