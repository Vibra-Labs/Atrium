import { describe, expect, it, mock } from "bun:test";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "../common/decorators/public.decorator";
import { SignInOptionsController } from "./sign-in-options.controller";

describe("SignInOptionsController", () => {
  it("is reachable from the login page, before anyone signs in", () => {
    expect(new Reflector().get(IS_PUBLIC_KEY, SignInOptionsController)).toBe(true);
  });

  it("reports whether sign-in links can be emailed", async () => {
    const auth = { signInLinksAvailable: mock(() => Promise.resolve(false)), ssoSignInAvailable: mock(() => Promise.resolve(false)) };
    const controller = new SignInOptionsController(auth as never, { get: (key: string) => (key === "WEB_URL" ? "https://app.example.com" : undefined) } as never);

    expect(await controller.get()).toEqual({ magicLink: false, passkey: true, google: false, sso: false });
  });

  it("reports passkeys as off on a plain-http install", async () => {
    const auth = { signInLinksAvailable: mock(() => Promise.resolve(true)), ssoSignInAvailable: mock(() => Promise.resolve(false)) };
    const config = { get: (key: string) => (key === "WEB_URL" ? "http://portal.lan" : undefined) };
    const controller = new SignInOptionsController(auth as never, config as never);

    expect(await controller.get()).toEqual({ magicLink: true, passkey: false, google: false, sso: false });
  });

  it("reports Google as on only when the operator configured a client", async () => {
    const auth = { signInLinksAvailable: mock(() => Promise.resolve(true)), ssoSignInAvailable: mock(() => Promise.resolve(false)) };
    const values: Record<string, string> = { WEB_URL: "https://app.example.com", GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" };
    const controller = new SignInOptionsController(auth as never, { get: (key: string) => values[key] } as never);

    expect((await controller.get()).google).toBe(true);
  });

  it("reports SSO as on once some workspace has a verified provider", async () => {
    const auth = { signInLinksAvailable: mock(() => Promise.resolve(true)), ssoSignInAvailable: mock(() => Promise.resolve(true)) };
    const controller = new SignInOptionsController(auth as never, { get: () => undefined } as never);

    expect((await controller.get()).sso).toBe(true);
  });
});
