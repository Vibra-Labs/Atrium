import { track } from "@/lib/track";

/** Where a plan checkout was started. */
export type CheckoutSource = "billing" | "offer" | "signup";

/** The plans a checkout can buy. */
const PAID_PLANS: readonly string[] = ["pro", "lifetime"];

/** The billing page's success query, so the return knows what was bought and from where. */
export function checkoutReturnQuery(plan: string, source: CheckoutSource): string {
  return `success=true&purchased=${encodeURIComponent(plan)}&source=${source}`;
}

/** Reads the source back from the billing page's query; anything unexpected counts as the billing page. */
export function checkoutSourceFrom(value: string | null): CheckoutSource {
  return value === "offer" ? "offer" : "billing";
}

/**
 * Records a finished plan checkout in Umami. This means checkout finished, not
 * that money arrived: Stripe stays the record of revenue. The plan comes from
 * the URL, so only a known paid plan is passed on.
 */
export function trackCheckoutCompleted(plan: string | null, source: CheckoutSource): void {
  const data: Record<string, string> = { source };
  if (plan && PAID_PLANS.includes(plan)) data.plan = plan;
  const send = (): void => track("plan_checkout_completed", data);
  // Coming back from Stripe is a fresh page load, so Umami's deferred script may
  // not have run yet. By the load event it has.
  if (document.readyState === "complete") send();
  else window.addEventListener("load", send, { once: true });
}
