import { describe, expect, it, mock } from "bun:test";
import { HttpException } from "@nestjs/common";
import { HealthController } from "./health.controller";
import type { PrismaService } from "./prisma/prisma.service";
import type { ConfigService } from "@nestjs/config";
import type { BillingService } from "./billing/billing.service";
import type { Request, Response } from "express";

const makePrisma = (opts: { dbOk: boolean; org?: object | null }) => ({
  $queryRaw: opts.dbOk
    ? mock(() => Promise.resolve([1]))
    : mock(() => Promise.reject(new Error("Connection refused"))),
  organization: {
    findUnique: mock(() => Promise.resolve(opts.org ?? null)),
  },
});

function makeRes() {
  const codes: number[] = [];
  const send = mock(() => {});
  const status = mock((code: number) => { codes.push(code); return { send } as unknown as Response; });
  return { status, send, _codes: codes } as unknown as Response & { status: typeof status; _codes: number[] };
}

function makeReq(ip: string, headers: Record<string, string> = {}) {
  return { socket: { remoteAddress: ip }, headers } as unknown as Request;
}

const makeBilling = (entitled = true) =>
  ({ hasFeature: mock(() => Promise.resolve(entitled)) }) as unknown as BillingService;

const makeConfig = (vals: Record<string, string> = {}) =>
  ({ get: (key: string) => vals[key] }) as unknown as ConfigService;

describe("HealthController", () => {
  it("returns ok status when DB is connected", async () => {
    const controller = new HealthController(makePrisma({ dbOk: true }) as unknown as PrismaService, makeConfig(), makeBilling());
    const result = await controller.check();
    expect(result.status).toBe("ok");
    expect(result.database).toBe("connected");
    expect(result.timestamp).toBeDefined();
  });

  it("throws 503 when DB fails", async () => {
    const controller = new HealthController(makePrisma({ dbOk: false }) as unknown as PrismaService, makeConfig(), makeBilling());
    try {
      await controller.check();
      expect(true).toBe(false);
    } catch (e) {
      expect(e).toBeInstanceOf(HttpException);
      const err = e as HttpException;
      expect(err.getStatus()).toBe(503);
      const body = err.getResponse() as Record<string, unknown>;
      expect(body.status).toBe("degraded");
      expect(body.database).toBe("disconnected");
    }
  });

  describe("getConfig", () => {
    it("reports signupEnabled true by default", () => {
      const controller = new HealthController(
        makePrisma({ dbOk: true }) as unknown as PrismaService,
        makeConfig(), makeBilling(),
      );
      expect(controller.getConfig().signupEnabled).toBe(true);
    });

    it("reports signupEnabled false when ALLOW_SIGNUPS is 'false'", () => {
      const controller = new HealthController(
        makePrisma({ dbOk: true }) as unknown as PrismaService,
        makeConfig({ ALLOW_SIGNUPS: "false" }), makeBilling(),
      );
      expect(controller.getConfig().signupEnabled).toBe(false);
    });

    it("reports the configured currency, defaulting to usd", () => {
      const make = (vals: Record<string, string>) => new HealthController(
        makePrisma({ dbOk: true }) as unknown as PrismaService,
        makeConfig(vals), makeBilling(),
      );
      expect(make({}).getConfig().currency).toBe("usd");
      expect(make({ STRIPE_CURRENCY: "EUR" }).getConfig().currency).toBe("eur");
    });
  });

  describe("domainCheck", () => {
    it("returns 403 for non-loopback callers", async () => {
      const controller = new HealthController(makePrisma({ dbOk: true }) as unknown as PrismaService, makeConfig(), makeBilling());
      const res = makeRes();
      await controller.domainCheck("example.com", makeReq("8.8.8.8"), res);
      expect(res.status).toHaveBeenCalledWith(403);
    });

    // A reverse proxy on the same host (Caddy's public site, Next.js) connects from
    // loopback too, but always adds X-Forwarded-For; Caddy's own "ask" call doesn't.
    it("returns 403 for loopback requests relayed by a proxy", async () => {
      const prisma = makePrisma({ dbOk: true, org: { id: "org-1" } });
      const controller = new HealthController(prisma as unknown as PrismaService, makeConfig(), makeBilling());
      const res = makeRes();
      await controller.domainCheck("portal.acme.com", makeReq("127.0.0.1", { "x-forwarded-for": "8.8.8.8" }), res);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(prisma.organization.findUnique).not.toHaveBeenCalled();
    });

    it("returns 400 when domain param is missing", async () => {
      const controller = new HealthController(makePrisma({ dbOk: true }) as unknown as PrismaService, makeConfig(), makeBilling());
      const res = makeRes();
      await controller.domainCheck("", makeReq("127.0.0.1"), res);
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it("returns 200 for a registered domain from loopback", async () => {
      const controller = new HealthController(makePrisma({ dbOk: true, org: { id: "org-1" } }) as unknown as PrismaService, makeConfig(), makeBilling());
      const res = makeRes();
      await controller.domainCheck("portal.acme.com", makeReq("127.0.0.1"), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it("only looks up domains whose ownership was verified", async () => {
      const prisma = makePrisma({ dbOk: true, org: { id: "org-1" } });
      const controller = new HealthController(prisma as unknown as PrismaService, makeConfig(), makeBilling());
      await controller.domainCheck("portal.acme.com", makeReq("127.0.0.1"), makeRes());
      expect(prisma.organization.findUnique).toHaveBeenCalledWith({
        where: { customDomain: "portal.acme.com", customDomainVerifiedAt: { not: null } },
      });
    });

    it("returns 404 for an unregistered domain from loopback", async () => {
      const controller = new HealthController(makePrisma({ dbOk: true, org: null }) as unknown as PrismaService, makeConfig(), makeBilling());
      const res = makeRes();
      await controller.domainCheck("unknown.com", makeReq("127.0.0.1"), res);
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it("returns 404 for a domain whose workspace lost custom domains", async () => {
      const controller = new HealthController(
        makePrisma({ dbOk: true, org: { id: "org-1" } }) as unknown as PrismaService,
        makeConfig(),
        makeBilling(false),
      );
      const res = makeRes();
      await controller.domainCheck("portal.acme.com", makeReq("127.0.0.1"), res);
      expect(res.status).toHaveBeenCalledWith(404);
    });
  });
});
