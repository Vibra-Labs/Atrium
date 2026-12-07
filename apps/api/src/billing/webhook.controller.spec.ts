import { describe, expect, it, mock } from "bun:test";
import { BadRequestException } from "@nestjs/common";
import type { RawBodyRequest } from "@nestjs/common";
import type { Request } from "express";
import Stripe from "stripe";
import { WebhookController } from "./webhook.controller";
import type { BillingService } from "./billing.service";
import type { StripeService } from "./stripe.service";

// Runs under Bun, like the Docker image. Bun gets Stripe's SubtleCrypto
// provider, which can only verify asynchronously (issue #132).
const SECRET: string = "whsec_test_billing";
const stripe: Stripe = new Stripe("sk_test_dummy");
const PAYLOAD: string = JSON.stringify({ id: "evt_1", object: "event", type: "invoice.paid" });

async function signedRequest(secret: string = SECRET): Promise<RawBodyRequest<Request>> {
  const sig: string = await stripe.webhooks.generateTestHeaderStringAsync({ payload: PAYLOAD, secret });
  return { headers: { "stripe-signature": sig }, rawBody: Buffer.from(PAYLOAD) } as unknown as RawBodyRequest<Request>;
}

function build(): { controller: WebhookController; handle: ReturnType<typeof mock> } {
  const handle = mock((): Promise<void> => Promise.resolve());
  const billing = { handleWebhookEvent: handle } as unknown as BillingService;
  const stripeService = { stripe, resolveKey: (): string => SECRET } as unknown as StripeService;
  return { controller: new WebhookController(billing, stripeService), handle };
}

describe("WebhookController", () => {
  it("accepts a correctly signed event", async () => {
    const { controller, handle } = build();
    expect(await controller.handleWebhook(await signedRequest())).toEqual({ received: true });
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("rejects an event signed with another secret", async () => {
    const { controller, handle } = build();
    await expect(controller.handleWebhook(await signedRequest("whsec_other"))).rejects.toThrow(
      BadRequestException,
    );
    expect(handle).not.toHaveBeenCalled();
  });
});
