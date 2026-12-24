import { apiFetch } from "@/lib/api";
import { checkoutReturnQuery } from "@/lib/checkout-return";

export type PlanOfferKind = "early" | "usage" | "trial_end" | "free";
export type PlanOfferOutcome = "shown" | "dismissed" | "checkout";
export type CheckoutPlan = "pro" | "lifetime";
export type BillingInterval = "month" | "year";

export interface WorkspaceActivity {
  sharedProjects: number;
  clients: number;
  updates: number;
}

export interface OfferPricing {
  proMonthlyCents: number;
  /** False when Lifetime is sold out or switched off. */
  lifetimeAvailable: boolean;
}

export interface DueOffer {
  offer: PlanOfferKind | null;
  activity: WorkspaceActivity | null;
  pricing: OfferPricing | null;
}

/** Fired after an invite goes out, so a due plan offer can show right away. */
export const INVITE_SENT_EVENT: string = "atrium:invite-sent";

export function notifyInviteSent(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(INVITE_SENT_EVENT));
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** The usage card's line, worded around what the workspace has done. */
export function usageOfferText(activity: WorkspaceActivity, pricing: OfferPricing): string {
  const lead: string =
    activity.sharedProjects > 0 && activity.clients > 0
      ? `You've shared ${plural(activity.sharedProjects, "project")} with ${plural(activity.clients, "client")}.`
      : "You've been putting Atrium to work this week.";
  const pro: string = `Keep Pro for ${formatPlanPrice(pricing.proMonthlyCents)}/mo`;
  return pricing.lifetimeAvailable ? `${lead} ${pro}, or get Lifetime while seats last.` : `${lead} ${pro}.`;
}

export function loadDueOffer(): Promise<DueOffer> {
  return apiFetch<DueOffer>("/plan-offers/due");
}

/** For "shown", `claimed` is false when another tab already showed an offer. */
export function recordOffer(kind: PlanOfferKind, outcome: PlanOfferOutcome): Promise<{ claimed: boolean }> {
  return apiFetch<{ claimed: boolean }>(`/plan-offers/${kind}`, { method: "POST", body: JSON.stringify({ outcome }) });
}

/** Starts Stripe checkout for the plan and leaves the page. */
export async function offerCheckout(planSlug: CheckoutPlan, interval: BillingInterval): Promise<void> {
  const result = await apiFetch<{ url: string }>("/billing/checkout", {
    method: "POST",
    body: JSON.stringify({
      planSlug,
      ...(interval === "year" && { interval }),
      successUrl: `${window.location.origin}/dashboard/settings/billing?${checkoutReturnQuery(planSlug, "offer")}`,
      cancelUrl: window.location.href,
    }),
  });
  if (result.url) window.location.href = result.url;
}

/**
 * "$29" for whole dollars and "$29.99" otherwise. Rounding to whole dollars once showed
 * $29 for a price Stripe charged as $29.99, so cents always show when there are any.
 */
export function formatPlanPrice(cents: number): string {
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

interface PricedPlan {
  isRecurring: boolean;
  priceMonthly: number;
  priceLifetime: number;
  priceYearly?: number;
  stripeYearlyPriceId?: string | null;
}

/** A recurring plan offers yearly billing only once it has a yearly price in Stripe. */
export function hasYearlyBilling(plan: PricedPlan): boolean {
  return plan.isRecurring && (plan.priceYearly ?? 0) > 0 && Boolean(plan.stripeYearlyPriceId);
}

/** Whole-percent saving of yearly over twelve monthly payments, or 0 when there is none. */
export function yearlySavingsPercent(plan: PricedPlan): number {
  if (!hasYearlyBilling(plan) || plan.priceMonthly <= 0) return 0;
  const saving: number = 1 - (plan.priceYearly ?? 0) / (plan.priceMonthly * 12);
  return saving > 0 ? Math.round(saving * 100) : 0;
}

/** "Free", "$29/mo", "$290/yr" or "$499 once". Free is stored as one-time, so price decides first. */
export function planPriceLabel(plan: PricedPlan, interval: BillingInterval = "month"): string {
  if (interval === "year" && hasYearlyBilling(plan)) return `${formatPlanPrice(plan.priceYearly ?? 0)}/yr`;
  const cents: number = plan.isRecurring ? plan.priceMonthly : plan.priceLifetime;
  if (cents <= 0) return "Free";
  const dollars: string = formatPlanPrice(cents);
  return plan.isRecurring ? `${dollars}/mo` : `${dollars} once`;
}
