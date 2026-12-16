/**
 * The reset deletes a whole workspace on a timer, so the test that matters
 * most is the one proving it refuses to run when it cannot confirm the target
 * is the demo — the same contract as test/integration/guard.ts refusing a
 * database whose name does not end in _test.
 */
import { describe, expect, it, mock } from "bun:test";
import { NotFoundException } from "@nestjs/common";
import { DEMO_MAX_STALENESS_MS, DemoResetService } from "./demo-reset.service";
import type { DemoService } from "./demo.service";
import type { PrismaService } from "../prisma/prisma.service";

const SLUG = "demo";

function build(options: {
  enabled?: boolean;
  slug?: string | null;
  storedSlug?: string | null;
  lastActivityAt?: Date | null;
  lastResetAt?: Date;
  ownerEmail?: string | null;
  seedFails?: boolean;
} = {}) {
  const enabled: boolean = options.enabled ?? true;
  const slug: string | null = options.slug === undefined ? SLUG : options.slug;
  const storedSlug: string | null =
    options.storedSlug === undefined ? slug : options.storedSlug;

  const demo = {
    enabled,
    orgSlug: slug,
    ownerEmail: "owner@demo.invalid",
    clientEmail: "client@demo.invalid",
    lastActivityAt: options.lastActivityAt ?? null,
    lastResetAt: options.lastResetAt ?? new Date(),
    touch: mock(() => {}),
    markReset: mock(() => {}),
    announceReset: mock((_at: Date) => {}),
    clearPendingReset: mock(() => {}),
  };
  const ownerEmail: string | null =
    options.ownerEmail === undefined ? "owner@demo.invalid" : options.ownerEmail;
  const prisma = {
    organization: {
      findUnique: mock(() =>
        Promise.resolve(
          storedSlug === null
            ? null
            : {
                id: "org-1",
                slug: storedSlug,
                members: ownerEmail === null ? [] : [{ user: { email: ownerEmail } }],
              },
        ),
      ),
    },
  };
  const seeder = mock(() =>
    options.seedFails
      ? Promise.reject(new Error("seed failed"))
      : Promise.resolve({ organizationId: "org-1" }),
  );
  const service = new DemoResetService(
    prisma as unknown as PrismaService,
    demo as unknown as DemoService,
    seeder as never,
  );
  // No real wait in unit tests; the announcement itself is what is asserted.
  service.warningMs = 0;

  return {
    demo,
    prisma,
    seeder,
    service,
  };
}

describe("DemoResetService", () => {
  it("throws when demo mode is off", async () => {
    const { service, seeder } = build({ enabled: false });

    await expect(service.reset()).rejects.toBeInstanceOf(NotFoundException);
    expect(seeder).not.toHaveBeenCalled();
  });

  it("throws when DEMO_ORG_SLUG is unset", async () => {
    const { service, seeder } = build({ slug: null });

    await expect(service.reset()).rejects.toThrow();
    expect(seeder).not.toHaveBeenCalled();
  });

  it("throws before seeding when the target's owner is not a demo account", async () => {
    // The real misconfiguration is DEMO_ORG_SLUG pointing at a live workspace.
    // Checking the slug cannot catch that — the row was looked up BY slug — so
    // the assertion has to be a property the seed guarantees and a real
    // workspace cannot have: an owner on @demo.invalid.
    const { service, seeder } = build({ ownerEmail: "edgar@vibralabs.co" });

    await expect(service.reset()).rejects.toThrow(/demo/i);
    expect(seeder).not.toHaveBeenCalled();
  });

  it("throws when the target workspace has no owner to vouch for it", async () => {
    const { service, seeder } = build({ ownerEmail: null });

    await expect(service.reset()).rejects.toThrow(/demo/i);
    expect(seeder).not.toHaveBeenCalled();
  });

  it("reseeds when the demo org is confirmed", async () => {
    const { service, seeder } = build();

    expect(await service.reset()).toEqual({ reset: true });
    expect(seeder).toHaveBeenCalled();
  });

  it("seeds a missing demo org rather than refusing, so first boot works", async () => {
    const { service, seeder } = build({ storedSlug: null });

    expect(await service.reset()).toEqual({ reset: true });
    expect(seeder).toHaveBeenCalled();
  });

  it("skips when there was demo activity in the last five minutes", async () => {
    const { service, seeder } = build({ lastActivityAt: new Date(Date.now() - 60_000) });

    expect(await service.reset()).toEqual({ reset: false });
    expect(seeder).not.toHaveBeenCalled();
  });

  it("resets anyway once the quiet period has passed", async () => {
    const { service, seeder } = build({ lastActivityAt: new Date(Date.now() - 10 * 60_000) });

    expect(await service.reset()).toEqual({ reset: true });
    expect(seeder).toHaveBeenCalled();
  });

  it("resets a workspace that is overdue even though someone is using it", async () => {
    // The quiet period defers a reset; it must not cancel one. Every request
    // touches the demo, reads included, so a single page poll once a minute
    // would otherwise hold the workspace open forever — visitor content
    // accumulating without bound while the banner promises a reset that never
    // comes. Past the staleness cap the reset lands regardless of traffic.
    const { service, seeder } = build({
      lastActivityAt: new Date(),
      lastResetAt: new Date(Date.now() - (DEMO_MAX_STALENESS_MS + 60_000)),
    });

    expect(await service.reset()).toEqual({ reset: true });
    expect(seeder).toHaveBeenCalled();
  });

  it("still defers while the workspace is within the staleness cap", async () => {
    const { service, seeder } = build({
      lastActivityAt: new Date(),
      lastResetAt: new Date(Date.now() - 60_000),
    });

    expect(await service.reset()).toEqual({ reset: false });
    expect(seeder).not.toHaveBeenCalled();
  });

  it("records the reset, so the staleness cap measures from the last one", async () => {
    const { service, demo } = build();

    await service.reset();

    expect(demo.markReset).toHaveBeenCalled();
  });

  it("does not record a reset it skipped", async () => {
    const { service, demo } = build({ lastActivityAt: new Date(Date.now() - 60_000) });

    await service.reset();

    expect(demo.markReset).not.toHaveBeenCalled();
  });

  it("passes the configured demo addresses to the seeder", async () => {
    const { service, seeder } = build();

    await service.reset();

    expect(seeder).toHaveBeenCalledWith(expect.anything(), SLUG, {
      ownerEmail: "owner@demo.invalid",
      clientEmail: "client@demo.invalid",
    });
  });

  it("announces the reset before it reseeds, so visitors get a warning", async () => {
    const { service, demo, seeder } = build();
    service.warningMs = 30_000;
    const waits: number[] = [];
    service.wait = (ms: number): Promise<void> => {
      waits.push(ms);
      expect(seeder).not.toHaveBeenCalled();
      return Promise.resolve();
    };
    const before: number = Date.now();

    await service.reset();

    expect(demo.announceReset).toHaveBeenCalledTimes(1);
    const at: Date = demo.announceReset.mock.calls[0][0];
    expect(at.getTime()).toBeGreaterThanOrEqual(before + 30_000);
    expect(waits).toEqual([30_000]);
    expect(seeder).toHaveBeenCalled();
  });

  it("does not announce a reset it skipped", async () => {
    const { service, demo } = build({ lastActivityAt: new Date(Date.now() - 60_000) });

    await service.reset();

    expect(demo.announceReset).not.toHaveBeenCalled();
  });

  it("withdraws the announcement when the reseed fails", async () => {
    const { service, demo } = build({ seedFails: true });

    await expect(service.reset()).rejects.toThrow("seed failed");

    expect(demo.clearPendingReset).toHaveBeenCalled();
  });

  it("withdraws the announcement when it refuses the target", async () => {
    const { service, demo } = build({ ownerEmail: "edgar@vibralabs.co" });

    await expect(service.reset()).rejects.toThrow(/demo/i);

    expect(demo.clearPendingReset).toHaveBeenCalled();
  });
});
