import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CredentialsResetBanner, passwordSettingsHref } from "./credentials-reset-notice";

describe("passwordSettingsHref", () => {
  it("points portal clients and staff at the page where they can set a password", () => {
    expect(passwordSettingsHref("/portal")).toBe("/portal/settings");
    expect(passwordSettingsHref("/portal/projects/p1")).toBe("/portal/settings");
    expect(passwordSettingsHref("/dashboard")).toBe("/dashboard/settings/security");
    expect(passwordSettingsHref("/dashboard/projects")).toBe("/dashboard/settings/security");
  });

  it("waits off those surfaces (accept-invite, login)", () => {
    expect(passwordSettingsHref("/accept-invite")).toBeNull();
    expect(passwordSettingsHref("/portalx")).toBeNull();
    expect(passwordSettingsHref(null)).toBeNull();
  });
});

describe("CredentialsResetBanner", () => {
  it("explains what was removed and links to setting a password", () => {
    const html: string = renderToStaticMarkup(<CredentialsResetBanner href="/portal/settings" onDismiss={() => undefined} />);
    expect(html).toContain("Your email is confirmed and you&#x27;re signed in here.");
    expect(html).toContain("sign-in methods set up before confirmation were removed");
    expect(html).toContain('href="/portal/settings"');
    expect(html).toContain("to sign in on other devices.");
    expect(html).toContain(">Settings</a>");
  });

  it("names the dashboard page the link opens", () => {
    const html: string = renderToStaticMarkup(
      <CredentialsResetBanner href="/dashboard/settings/security" onDismiss={() => undefined} />,
    );
    expect(html).toContain('href="/dashboard/settings/security"');
    expect(html).toContain("Settings → Sign-in and security");
  });
});
