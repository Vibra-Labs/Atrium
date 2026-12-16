import { Controller, Get, Query, Req, Res, HttpException, HttpStatus } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import { Public, mcpOAuthEnabled } from "./common";
import { getCurrency } from "./common/helpers/currency";
import { turnstileEnabled } from "./common/helpers/turnstile";
import { PrismaService } from "./prisma/prisma.service";
import { BillingService } from "./billing/billing.service";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

@SkipThrottle()
@Controller("health")
export class HealthController {
  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private billingService: BillingService,
  ) {}

  @Public()
  @Get("config")
  getConfig() {
    return {
      billingEnabled: this.config.get("BILLING_ENABLED") === "true",
      signupEnabled: this.config.get("ALLOW_SIGNUPS") !== "false",
      currency: getCurrency(this.config),
      mcpOAuthEnabled: mcpOAuthEnabled(this.config),
      turnstileSiteKey: turnstileEnabled(this.config) ? this.config.get<string>("TURNSTILE_SITE_KEY") : null,
    };
  }

  @Public()
  @Get("domain-check")
  async domainCheck(
    @Query("domain") domain: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // Only Caddy (running on the same host) should call this endpoint.
    // Reject any request not originating from loopback to prevent enumeration.
    //
    // TOPOLOGY NOTE: This loopback guard assumes Caddy and the API process share
    // the same network namespace (e.g. same container or same host). If the
    // deployment is split so that Caddy runs in a separate container/host and
    // reaches the API over a private network, `remoteAddress` will NOT be a
    // loopback address and every request will receive 403. In that case, replace
    // the loopback check with a shared secret header validated here.
    //
    // A reverse proxy on this host (Caddy's public site) also connects from
    // loopback, but adds X-Forwarded-For; Caddy's on-demand TLS "ask" call does
    // not. docker/Caddyfile also blocks this path on the public site.
    const remoteIp = req.socket.remoteAddress ?? "";
    const proxied: boolean = req.headers["x-forwarded-for"] !== undefined;
    if (!LOOPBACK.has(remoteIp) || proxied) { res.status(403).send(); return; }
    if (!domain) { res.status(400).send(); return; }
    // No certificate for a domain until its owner has proven control of it.
    const org = await this.prisma.organization.findUnique({
      where: { customDomain: domain, customDomainVerifiedAt: { not: null } },
    });
    // A workspace that dropped to Free keeps its saved domain but stops serving it.
    const entitled: boolean = org ? await this.billingService.hasFeature(org.id, "custom_domain") : false;
    res.status(entitled ? 200 : 404).send();
  }

  // The container healthcheck and any uptime monitor hit this unauthenticated.
  @Public()
  @Get()
  async check() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return {
        status: "ok",
        database: "connected",
        timestamp: new Date().toISOString(),
      };
    } catch {
      throw new HttpException(
        {
          status: "degraded",
          database: "disconnected",
          timestamp: new Date().toISOString(),
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }
}
