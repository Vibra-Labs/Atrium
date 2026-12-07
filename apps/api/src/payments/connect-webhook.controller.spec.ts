import { describe, expect, it, mock } from "bun:test";
import { BadRequestException } from "@nestjs/common";
import type { RawBodyRequest } from "@nestjs/common";
import type { Request } from "express";
import Stripe from "stripe";
import { ConnectWebhookController } from "./connect-webhook.controller";
import type { PaymentsService } from "./payments.service";
import type { StripeService } from "../billing/stripe.service";

// Runs under Bun, like the Docker image. Bun gets Stripe's SubtleCrypto
// provider, which can only verify asynchronously (issue #132).
const SECRET: string = "whsec_test_payments";
const stripe: Stripe = new Stripe("sk_test_dummy");
const PAYLOAD: string = JSON.stringify({ id: "evt_1", object: "event", type: "checkout.session.completed" });

async function signedRequest(secret: string = SECRET): Promise<RawBodyRequest<Request>> {
  const sig: string = await stripe.webhooks.generateTestHeaderStringAsync({ payload: PAYLOAD, secret });
  return { headers: { "stripe-signature": sig }, rawBody: Buffer.from(PAYLOAD) } as unknown as RawBodyRequest<Request>;
}

function build(): { controller: ConnectWebhookController; handle: ReturnType<typeof mock> } {
  const handle = mock((): Promise<void> => Promise.resolve());
  const payments = {
    handleWebhookEvent: handle,
    getConnectWebhookSecret: (): string => SECRET,
    getOrgWebhookSecret: (): Promise<string> => Promise.resolve(SECRET),
  } as unknown as PaymentsService;
  return { controller: new ConnectWebhookController(payments, { stripe } as unknown as StripeService), handle };
}

describe("ConnectWebhookController", () => {
  it("accepts a correctly signed Connect event", async () => {
    const { controller, handle } = build();
    expect(await controller.handleConnectWebhook(await signedRequest())).toEqual({ received: true });
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("accepts a correctly signed direct-keys event for the org", async () => {
    const { controller, handle } = build();
    expect(await controller.handleDirectWebhook("org-1", await signedRequest())).toEqual({ received: true });
    expect(handle.mock.calls[0]?.[1]).toBe("org-1");
  });

  it("rejects events signed with another secret", async () => {
    const { controller, handle } = build();
    await expect(controller.handleConnectWebhook(await signedRequest("whsec_other"))).rejects.toThrow(
      BadRequestException,
    );
    await expect(controller.handleDirectWebhook("org-1", await signedRequest("whsec_other"))).rejects.toThrow(
      BadRequestException,
    );
    expect(handle).not.toHaveBeenCalled();
  });
});
