import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { checkoutReturnQuery, trackCheckoutCompleted } from "./checkout-return";

type TrackedData = Record<string, string | number | boolean>;

interface Sent {
  event: string;
  data?: TrackedData;
}

function recordUmami(): Sent[] {
  const sent: Sent[] = [];
  (globalThis as { window?: unknown }).window = {
    umami: { track: (event: string, data?: TrackedData) => sent.push({ event, data }) },
  };
  return sent;
}

function setDocument(readyState: DocumentReadyState): void {
  (globalThis as { document?: unknown }).document = { readyState };
}

beforeEach(() => setDocument("complete"));

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  delete (globalThis as { document?: unknown }).document;
});

describe("checkoutReturnQuery", () => {
  it("names the plan and where the checkout started", () => {
    expect(checkoutReturnQuery("pro", "offer")).toBe("success=true&purchased=pro&source=offer");
  });
});

describe("trackCheckoutCompleted", () => {
  it("sends the plan and source", () => {
    const sent: Sent[] = recordUmami();
    trackCheckoutCompleted("lifetime", "signup");
    expect(sent).toEqual([{ event: "plan_checkout_completed", data: { plan: "lifetime", source: "signup" } }]);
  });

  it("leaves out a plan that isn't a known paid plan, since it comes from the URL", () => {
    const sent: Sent[] = recordUmami();
    trackCheckoutCompleted("<script>", "billing");
    trackCheckoutCompleted("free", "billing");
    trackCheckoutCompleted(null, "billing");
    expect(sent.map((s) => s.data)).toEqual([{ source: "billing" }, { source: "billing" }, { source: "billing" }]);
  });

  it("waits for the page to load, since Umami's deferred script may not have run yet", () => {
    const sent: Sent[] = [];
    const onLoad: Array<() => void> = [];
    const win: Record<string, unknown> = {
      addEventListener: (type: string, listener: () => void) => {
        if (type === "load") onLoad.push(listener);
      },
    };
    (globalThis as { window?: unknown }).window = win;
    setDocument("interactive");

    trackCheckoutCompleted("pro", "billing");
    expect(onLoad).toHaveLength(1);

    win.umami = { track: (event: string, data?: TrackedData) => sent.push({ event, data }) };
    onLoad.forEach((listener) => listener());
    expect(sent).toEqual([{ event: "plan_checkout_completed", data: { plan: "pro", source: "billing" } }]);
  });

  it("is not told to Google", () => {
    const pushed: unknown[] = [];
    (globalThis as { window?: unknown }).window = { google_tag_manager: {}, dataLayer: pushed };
    trackCheckoutCompleted("pro", "billing");
    expect(pushed).toEqual([]);
  });
});
