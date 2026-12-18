import { describe, test, expect } from "bun:test";
import { auditSignerRole, canSignField, loginIpForm, signatureCaption, signerRoleLabel } from "./signing-rules";

const STAFF = "staff-1";
const CLIENT = "client-1";

describe("canSignField", () => {
  test("staff cannot sign an unassigned field", () => {
    expect(canSignField({ assignedTo: null }, { userId: STAFF, isStaff: true, isProjectClient: false })).toBe(false);
  });

  test("staff who are also a project client still cannot sign an unassigned field", () => {
    expect(canSignField({ assignedTo: null }, { userId: STAFF, isStaff: true, isProjectClient: true })).toBe(false);
  });

  test("staff can sign a field assigned to them", () => {
    expect(canSignField({ assignedTo: STAFF }, { userId: STAFF, isStaff: true, isProjectClient: false })).toBe(true);
  });

  test("staff cannot sign a field assigned to someone else", () => {
    expect(canSignField({ assignedTo: CLIENT }, { userId: STAFF, isStaff: true, isProjectClient: false })).toBe(false);
  });

  test("a project client can sign an unassigned field", () => {
    expect(canSignField({ assignedTo: null }, { userId: CLIENT, isStaff: false, isProjectClient: true })).toBe(true);
  });

  test("a project client cannot sign a field assigned to staff", () => {
    expect(canSignField({ assignedTo: STAFF }, { userId: CLIENT, isStaff: false, isProjectClient: true })).toBe(false);
  });

  test("a member who is not on the project cannot sign an unassigned field", () => {
    expect(canSignField({ assignedTo: null }, { userId: CLIENT, isStaff: false, isProjectClient: false })).toBe(false);
  });
});

describe("signerRoleLabel", () => {
  test("labels clients and staff, and returns null when the role was not recorded", () => {
    expect(signerRoleLabel("client")).toBe("Client");
    expect(signerRoleLabel("owner")).toBe("Staff (Owner)");
    expect(signerRoleLabel("admin")).toBe("Staff (Admin)");
    expect(signerRoleLabel(undefined)).toBeNull();
    expect(signerRoleLabel("something-else")).toBeNull();
  });
});

describe("signatureCaption", () => {
  test("marks a staff signature on the PDF", () => {
    expect(signatureCaption("signature", "Olive Owner", "owner", "May 1, 2026"))
      .toBe("Signed by Olive Owner (staff, Owner) on May 1, 2026");
    expect(signatureCaption("initials", "Ada Admin", "admin", "May 1, 2026"))
      .toBe("Initialed by Ada Admin (staff, Admin) on May 1, 2026");
  });

  test("leaves a client signature caption as it was", () => {
    expect(signatureCaption("signature", "Test Client", "member", "May 1, 2026"))
      .toBe("Signed by Test Client on May 1, 2026");
  });
});

describe("auditSignerRole", () => {
  test("records owners and admins by role and everyone else as a client", () => {
    expect(auditSignerRole("owner")).toBe("owner");
    expect(auditSignerRole("admin")).toBe("admin");
    expect(auditSignerRole("member")).toBe("client");
  });
});

describe("loginIpForm", () => {
  test("writes an IP the way logins store it, so a signer's IP can be matched", () => {
    expect(loginIpForm("203.0.113.7")).toBe("203.0.113.7");
    expect(loginIpForm("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(loginIpForm("::ffff:c000:201")).toBe("192.0.2.1");
    expect(loginIpForm("::1")).toBe("127.0.0.1");
    // IPv6 logins are stored expanded and cut to their /64 network.
    expect(loginIpForm("2001:DB8:1:2:3:4:5:6")).toBe("2001:0db8:0001:0002:0000:0000:0000:0000");
    expect(loginIpForm("2001:db8::1")).toBe("2001:0db8:0000:0000:0000:0000:0000:0000");
    expect(loginIpForm("not-an-ip")).toBeNull();
  });
});
