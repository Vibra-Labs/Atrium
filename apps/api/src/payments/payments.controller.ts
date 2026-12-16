import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Put,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { PaymentsService } from "./payments.service";
import { CreateCheckoutDto, ConnectAuthorizeDto, SaveCurrencyDto, SaveDirectKeysDto, SavePaymentMethodsDto } from "./payments.dto";
import { AuthGuard, RolesGuard, Roles, CurrentUser, CurrentOrg, Public, RequiresFeature } from "../common";
import { BillingService } from "../billing/billing.service";

@Controller("payments")
@UseGuards(AuthGuard, RolesGuard)
export class PaymentsController {
  constructor(
    private paymentsService: PaymentsService,
    private billingService: BillingService,
  ) {}

  // ── Unified status ──

  @Get("status")
  @Roles("owner")
  getPaymentStatus(@CurrentOrg("id") orgId: string) {
    return this.paymentsService.getPaymentStatus(orgId);
  }

  @Get("available-methods")
  @Roles("owner")
  getAvailablePaymentMethods(@CurrentOrg("id") orgId: string) {
    return this.paymentsService.getAvailablePaymentMethods(orgId);
  }

  @Get("enabled")
  async isEnabled(@CurrentOrg("id") orgId: string) {
    const [status, entitled] = await Promise.all([
      this.paymentsService.getPaymentStatus(orgId),
      this.billingService.hasFeature(orgId, "online_payments"),
    ]);
    return { enabled: status.enabled && entitled };
  }

  // ── Workspace currency ──

  /** Any member, portal clients included: amounts are shown in it. */
  @Get("currency")
  getCurrency(@CurrentOrg("id") orgId: string): Promise<{ currency: string; defaultCurrency: string }> {
    return this.paymentsService.getWorkspaceCurrency(orgId);
  }

  @Put("currency")
  @Roles("owner", "admin")
  saveCurrency(
    @CurrentOrg("id") orgId: string,
    @Body() dto: SaveCurrencyDto,
  ): Promise<{ currency: string; defaultCurrency: string }> {
    return this.paymentsService.saveWorkspaceCurrency(orgId, dto.currency);
  }

  // ── Direct keys mode ──

  @Post("direct/save-key")
  @Roles("owner")
  @RequiresFeature("online_payments")
  saveDirectKey(
    @CurrentOrg("id") orgId: string,
    @Body() dto: SaveDirectKeysDto,
  ) {
    return this.paymentsService.saveDirectKeys(orgId, dto.stripeSecretKey);
  }

  @Post("direct/remove-key")
  @Roles("owner")
  removeDirectKey(@CurrentOrg("id") orgId: string) {
    return this.paymentsService.removeDirectKeys(orgId);
  }

  @Post("payment-methods")
  @Roles("owner")
  savePaymentMethods(
    @CurrentOrg("id") orgId: string,
    @Body() dto: SavePaymentMethodsDto,
  ) {
    return this.paymentsService.savePaymentMethods(orgId, dto.paymentMethods);
  }

  // ── Connect OAuth mode ──

  @Post("connect/authorize")
  @Roles("owner")
  @RequiresFeature("online_payments")
  getAuthorizeUrl(
    @CurrentOrg("id") orgId: string,
    @Body() dto: ConnectAuthorizeDto,
  ) {
    return this.paymentsService.getConnectAuthorizeUrl(orgId, dto.returnUrl);
  }

  @Get("connect/callback")
  @Public()
  async handleCallback(
    @Query("code") code: string,
    @Query("state") state: string,
    @Query("error") error: string,
    @Res() res: Response,
  ) {
    if (error || !code) {
      res.redirect(this.paymentsService.buildOAuthErrorRedirect(error));
      return;
    }

    try {
      // Auth is via HMAC-signed state (orgId embedded + verified), not session
      const { returnUrl } = await this.paymentsService.handleOAuthCallback(code, state);
      const separator = returnUrl.includes("?") ? "&" : "?";
      res.redirect(`${returnUrl}${separator}stripe=connected`);
    } catch {
      res.redirect(this.paymentsService.buildOAuthErrorRedirect());
    }
  }

  @Post("connect/disconnect")
  @Roles("owner")
  disconnect(@CurrentOrg("id") orgId: string) {
    return this.paymentsService.disconnectAccount(orgId);
  }

  // ── Checkout (any authenticated user — access checked at service level) ──

  @Post("checkout/:invoiceId")
  @RequiresFeature("online_payments")
  createCheckout(
    @Param("invoiceId") invoiceId: string,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
    @Body() dto: CreateCheckoutDto,
  ) {
    return this.paymentsService.createCheckoutSession(
      invoiceId,
      userId,
      orgId,
      dto.successUrl,
      dto.cancelUrl,
    );
  }
}
