import { describe, expect, test } from "bun:test";
import {
  appleIcon,
  buildManifest,
  iconInitial,
  iconVersion,
  buildThemeColor,
  favicon,
  isIos,
  linkOpensOutsideApp,
  logoImageType,
  needsInstallForPush,
  pageTitle,
  uploadedLogoPath,
} from "./web-app";
import type { BrandingData } from "./branding";

const BRAND: BrandingData = {
  orgName: "Acme Studio",
  primaryColor: "#ff5500",
  logoSrc: "/api/branding/logo/org1?k=abc",
  hideLogo: false,
};

describe("buildManifest", () => {
  test("defaults to Atrium", () => {
    const m = buildManifest(null);
    expect(m.name).toBe("Atrium");
    expect(m.short_name).toBe("Atrium");
    expect(m.start_url).toBe("/dashboard");
    expect(m.display).toBe("standalone");
    expect(m.theme_color).toBe("#006b68");
    expect(m.icons).toContainEqual({ src: "/icon.png", sizes: "512x512", type: "image/png" });
    expect(m.icons).toContainEqual({
      src: "/icon-maskable.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    });
  });

  test("uses the workspace name and color, with square icons drawn from its brand", () => {
    const m = buildManifest(BRAND);
    expect(m.name).toBe("Acme Studio");
    expect(m.short_name).toBe("Acme Studio");
    expect(m.theme_color).toBe("#ff5500");
    const v: string = iconVersion(BRAND);
    expect(m.icons).toEqual([
      { src: `/app-icon?size=192&v=${v}`, sizes: "192x192", type: "image/png" },
      { src: `/app-icon?size=512&v=${v}`, sizes: "512x512", type: "image/png" },
      { src: `/app-icon?size=512&maskable=1&v=${v}`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ]);
  });

  test("never shows the Atrium icon on a workspace's own domain, logo or not", () => {
    for (const icon of buildManifest({ ...BRAND, logoSrc: null }).icons ?? []) {
      expect(icon.src.startsWith("/app-icon")).toBe(true);
    }
  });

  test("keeps the Atrium color when the workspace has none", () => {
    expect(buildManifest({ ...BRAND, primaryColor: null }).theme_color).toBe("#006b68");
  });

  test("shortens long names for the home screen", () => {
    const m = buildManifest({ ...BRAND, orgName: "The Very Long Agency Name LLC" });
    expect(m.name).toBe("The Very Long Agency Name LLC");
    expect(m.short_name).toBe("The Very Long");
  });
});

describe("buildThemeColor", () => {
  test("follows light and dark mode by default", () => {
    expect(buildThemeColor(null)).toEqual([
      { media: "(prefers-color-scheme: light)", color: "#006b68" },
      { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
    ]);
  });

  test("uses the workspace color in light mode", () => {
    expect(buildThemeColor(BRAND)[0]).toEqual({ media: "(prefers-color-scheme: light)", color: "#ff5500" });
  });
});

describe("appleIcon", () => {
  test("is the padded Atrium icon by default and the drawn icon for a workspace", () => {
    expect(appleIcon(null)).toBe("/apple-touch-icon.png");
    expect(appleIcon(BRAND)).toBe(`/app-icon?size=180&v=${iconVersion(BRAND)}`);
  });
});

describe("iconVersion", () => {
  test("changes when the logo, color or name changes, so a cached icon isn't reused", () => {
    const base: string = iconVersion(BRAND);
    expect(iconVersion({ ...BRAND })).toBe(base);
    expect(iconVersion({ ...BRAND, logoSrc: "/api/branding/logo/org1?k=new" })).not.toBe(base);
    expect(iconVersion({ ...BRAND, primaryColor: "#000000" })).not.toBe(base);
    expect(iconVersion({ ...BRAND, orgName: "Beta Studio" })).not.toBe(base);
    expect(iconVersion({ ...BRAND, hideLogo: true })).not.toBe(base);
  });

  test("is URL-safe", () => {
    expect(iconVersion(BRAND)).toMatch(/^[a-z0-9]+$/);
  });
});

describe("iconInitial", () => {
  test("is the first letter, capitalised", () => {
    expect(iconInitial("acme studio")).toBe("A");
    expect(iconInitial("  Élan")).toBe("É");
  });

  test("skips characters the icon font can't draw", () => {
    expect(iconInitial("🚀 Rocket Co")).toBe("R");
    expect(iconInitial("東京 Design")).toBe("D");
    expect(iconInitial("東京")).toBe("A");
    expect(iconInitial("")).toBe("A");
  });
});

describe("uploadedLogoPath", () => {
  test("is the API path of a logo uploaded to this workspace, with its version", () => {
    expect(uploadedLogoPath({ ...BRAND, orgId: "org1" })).toBe("/api/branding/logo/org1?k=abc");
    expect(uploadedLogoPath({ ...BRAND, orgId: "org1", logoSrc: "https://api.example.com/api/branding/logo/org1" })).toBe(
      "/api/branding/logo/org1",
    );
  });

  test("is null for a hidden logo, no logo, or a logo hosted elsewhere", () => {
    expect(uploadedLogoPath({ ...BRAND, orgId: "org1", hideLogo: true })).toBeNull();
    expect(uploadedLogoPath({ ...BRAND, orgId: "org1", logoSrc: null })).toBeNull();
    expect(uploadedLogoPath({ ...BRAND, orgId: "org1", logoSrc: "https://cdn.example.com/logo.png" })).toBeNull();
    expect(uploadedLogoPath({ ...BRAND, orgId: undefined })).toBeNull();
  });
});

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPHONE_OLD_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1";
const IPHONE_GMAIL =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 GSA/1.0";
const IPAD_DESKTOP_SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";

describe("isIos", () => {
  test("spots iPhones, and iPads that ask for the desktop site", () => {
    expect(isIos(IPHONE_SAFARI, 5)).toBe(true);
    expect(isIos(IPAD_DESKTOP_SAFARI, 5)).toBe(true);
  });

  test("leaves out Macs, which have no touch screen, and Android", () => {
    expect(isIos(IPAD_DESKTOP_SAFARI, 0)).toBe(false);
    expect(isIos(ANDROID, 5)).toBe(false);
  });
});

describe("needsInstallForPush", () => {
  test("is true in Safari on iOS 16.4 or later, iPad included", () => {
    expect(needsInstallForPush(IPHONE_SAFARI, 5, false, false)).toBe(true);
    expect(needsInstallForPush(IPAD_DESKTOP_SAFARI, 5, false, false)).toBe(true);
  });

  test("is false once installed or when push is available", () => {
    expect(needsInstallForPush(IPHONE_SAFARI, 5, true, false)).toBe(false);
    expect(needsInstallForPush(IPHONE_SAFARI, 5, false, true)).toBe(false);
  });

  test("is false where installing would not bring push", () => {
    expect(needsInstallForPush(IPHONE_OLD_SAFARI, 5, false, false)).toBe(false);
    expect(needsInstallForPush(IPHONE_CHROME, 5, false, false)).toBe(false);
    expect(needsInstallForPush(IPHONE_GMAIL, 5, false, false)).toBe(false);
    expect(needsInstallForPush(ANDROID, 5, false, false)).toBe(false);
  });
});

describe("linkOpensOutsideApp", () => {
  // The installed app's user agent has no Safari or Version token.
  const IPHONE_APP = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

  test("is true in the installed app on iOS, which has its own cookies", () => {
    expect(linkOpensOutsideApp(IPHONE_APP, 5, true)).toBe(true);
    expect(linkOpensOutsideApp(IPAD_DESKTOP_SAFARI, 5, true)).toBe(true);
  });

  test("is false in Safari or off iOS", () => {
    expect(linkOpensOutsideApp(IPHONE_SAFARI, 5, false)).toBe(false);
    expect(linkOpensOutsideApp(ANDROID, 5, true)).toBe(false);
  });
});

describe("logoImageType", () => {
  const bytes = (...values: number[]): Uint8Array => new Uint8Array([...values, 0, 0, 0, 0, 0, 0, 0, 0]);

  test("reads PNG, JPEG and GIF from the file itself, not the served type", () => {
    expect(logoImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe("image/png");
    expect(logoImageType(bytes(0xff, 0xd8, 0xff))).toBe("image/jpeg");
    expect(logoImageType(bytes(0x47, 0x49, 0x46, 0x38))).toBe("image/gif");
  });

  test("is null for formats the icon renderer can't draw, such as WebP", () => {
    expect(logoImageType(bytes(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50))).toBeNull();
    expect(logoImageType(new Uint8Array([]))).toBeNull();
  });
});

describe("pageTitle", () => {
  test("is Atrium without a workspace name", () => {
    expect(pageTitle(null)).toEqual({ default: "Atrium", template: "%s · Atrium" });
    expect(pageTitle("")).toEqual({ default: "Atrium", template: "%s · Atrium" });
  });

  test("uses the workspace name, after each page's own title", () => {
    expect(pageTitle("Acme Studio")).toEqual({ default: "Acme Studio", template: "%s · Acme Studio" });
  });
});

describe("favicon", () => {
  test("is Atrium's icon without branding", () => {
    expect(favicon(null)).toBe("/icon-64.png");
  });

  test("is the workspace's drawn icon, versioned, when branded", () => {
    expect(favicon(BRAND)).toBe(`/app-icon?size=192&v=${iconVersion(BRAND)}`);
  });
});
