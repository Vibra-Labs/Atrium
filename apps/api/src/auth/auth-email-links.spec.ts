import { describe, expect, it } from "bun:test";
import { onWebOrigin } from "./auth-email-links";

const origins = { webUrl: "https://app.atrium.test", apiUrl: "https://api.atrium.test" };

function param(url: string, name: string): string | null {
  return new URL(url).searchParams.get(name);
}

describe("onWebOrigin", () => {
  it("moves callbacks on a custom domain to WEB_URL, keeping the path and query", () => {
    const url =
      "https://api.atrium.test/api/auth/magic-link/verify?token=t1" +
      "&callbackURL=" + encodeURIComponent("https://portal.acme.com/accept-invite?id=i1") +
      "&errorCallbackURL=" + encodeURIComponent("https://portal.acme.com/login?error=link") +
      "&newUserCallbackURL=" + encodeURIComponent("https://portal.acme.com/portal");

    const out: string = onWebOrigin(url, origins);

    expect(param(out, "token")).toBe("t1");
    expect(param(out, "callbackURL")).toBe("https://app.atrium.test/accept-invite?id=i1");
    expect(param(out, "errorCallbackURL")).toBe("https://app.atrium.test/login?error=link");
    expect(param(out, "newUserCallbackURL")).toBe("https://app.atrium.test/portal");
    expect(new URL(out).origin).toBe("https://api.atrium.test");
  });

  it("works for a reset link, whose token is in the path", () => {
    const url = "https://api.atrium.test/api/auth/reset-password/tok?callbackURL=" + encodeURIComponent("https://portal.acme.com/reset-password");
    const out: string = onWebOrigin(url, origins);
    expect(new URL(out).pathname).toBe("/api/auth/reset-password/tok");
    expect(param(out, "callbackURL")).toBe("https://app.atrium.test/reset-password");
  });

  it("keeps callbacks already on WEB_URL or the API, and relative ones", () => {
    const url =
      "https://api.atrium.test/api/auth/verify-email?token=t" +
      "&callbackURL=" + encodeURIComponent("https://app.atrium.test/dashboard") +
      "&errorCallbackURL=" + encodeURIComponent("https://api.atrium.test/api/auth/oauth2/authorize?x=1") +
      "&newUserCallbackURL=" + encodeURIComponent("/portal");
    const out: string = onWebOrigin(url, origins);
    expect(param(out, "callbackURL")).toBe("https://app.atrium.test/dashboard");
    expect(param(out, "errorCallbackURL")).toBe("https://api.atrium.test/api/auth/oauth2/authorize?x=1");
    expect(param(out, "newUserCallbackURL")).toBe("/portal");
  });

  it("leaves a link without callbacks alone", () => {
    const url = "https://api.atrium.test/api/auth/verify-email?token=t";
    expect(onWebOrigin(url, origins)).toBe(url);
  });

  it("points a protocol-relative callback at WEB_URL", () => {
    const url = "https://api.atrium.test/api/auth/verify-email?token=t&callbackURL=" + encodeURIComponent("//evil.test/x");
    expect(param(onWebOrigin(url, origins), "callbackURL")).toBe("https://app.atrium.test/x");
  });
});

describe("onWebOrigin with callbacks that aren't http(s)", () => {
  function callback(value: string): string | null {
    const url = "https://api.atrium.test/api/auth/verify-email?token=t&callbackURL=" + encodeURIComponent(value);
    return param(onWebOrigin(url, origins), "callbackURL");
  }

  it("never splices a host out of a non-http(s) callback", () => {
    // The old rebuild read `x.evil.com` as part of the path and glued it onto WEB_URL's host.
    expect(callback("javascript:x.evil.com/")).toBe("https://app.atrium.test/");
    expect(callback("data:text/html,hi")).toBe("https://app.atrium.test/");
    expect(callback("mailto:a@evil.com")).toBe("https://app.atrium.test/");
  });

  it("replaces a callback that can't be parsed", () => {
    expect(callback("http://")).toBe("https://app.atrium.test/");
  });

  it("keeps a path that starts with two slashes on WEB_URL", () => {
    expect(callback("https://portal.acme.com//evil.test/x?y=1#z")).toBe("https://app.atrium.test//evil.test/x?y=1#z");
  });
});
