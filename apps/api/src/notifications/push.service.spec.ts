import { describe, it, expect, mock } from "bun:test";
import { createECDH, randomBytes } from "crypto";
import * as webPush from "web-push";
import { PushService } from "./push.service";
import type { Resolver, PinnedRequestFn } from "../embeds/safe-fetch";

/** A real browser-style subscription keypair, so web-push can encrypt offline. */
function clientKeys(): { p256dh: string; auth: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
}

const vapid = webPush.generateVAPIDKeys();

function makeService(prisma: any) {
  const config: any = {
    getOrThrow: () => "unit-test-secret-at-least-32-chars-xx",
    get: (k: string, d?: any) => (k === "WEB_URL" ? "https://portal.example" : d),
  };
  const logger: any = { info() {}, warn() {}, error() {} };
  return new PushService(prisma, config, logger);
}

describe("PushService.subscribe (SSRF guard, VRB-306)", () => {
  it("rejects a loopback endpoint and stores nothing", async () => {
    const upsert = mock(async () => undefined);
    const svc = makeService({ pushSubscription: { upsert } });
    await expect(
      svc.subscribe("u1", "o1", { endpoint: "https://127.0.0.1/x", keys: clientKeys() }),
    ).rejects.toMatchObject({ status: 400 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("rejects a non-https endpoint", async () => {
    const upsert = mock(async () => undefined);
    const svc = makeService({ pushSubscription: { upsert } });
    await expect(
      svc.subscribe("u1", "o1", { endpoint: "http://fcm.googleapis.com/x", keys: clientKeys() }),
    ).rejects.toMatchObject({ status: 400 });
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("PushService send path (pinned, VRB-306)", () => {
  const vapidKeys = { publicKey: vapid.publicKey, privateKey: vapid.privateKey };

  it("delivers to a public endpoint via a pinned request to the checked address", async () => {
    const keys = clientKeys();
    const prisma: any = {
      pushSubscription: {
        findMany: mock(async () => [{ id: "s1", endpoint: "https://fcm.googleapis.com/fcm/send/abc", ...keys }]),
        delete: mock(async () => undefined),
      },
    };
    const svc = makeService(prisma);

    const calls: Array<{ host: string; address: string; method?: string }> = [];
    const resolve: Resolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const request: PinnedRequestFn = async (url, address, init) => {
      calls.push({ host: url.host, address, method: init.method });
      return new Response(null, { status: 201 });
    };

    await svc.sendToUser("u1", "o1", { title: "t", message: "m" }, vapidKeys, { resolve, request });

    expect(calls.length).toBe(1);
    expect(calls[0]).toMatchObject({ host: "fcm.googleapis.com", address: "93.184.216.34", method: "POST" });
    expect(prisma.pushSubscription.delete).not.toHaveBeenCalled();
  });

  it("never contacts a private endpoint and drops the row", async () => {
    const keys = clientKeys();
    const del = mock(async (_arg: { where: { id: string } }) => undefined);
    const request = mock((async () => new Response(null, { status: 201 })) as PinnedRequestFn);
    const prisma: any = {
      pushSubscription: {
        findMany: mock(async () => [{ id: "s1", endpoint: "https://127.0.0.1:9/x", ...keys }]),
        delete: del,
      },
    };
    const svc = makeService(prisma);

    await svc.sendToUser("u1", "o1", { title: "t", message: "m" }, vapidKeys, { request });

    expect(request).not.toHaveBeenCalled();
    expect(del).toHaveBeenCalledTimes(1);
    expect(del.mock.calls[0][0]).toMatchObject({ where: { id: "s1" } });
  });

  it("deletes a subscription the push service reports gone (410)", async () => {
    const keys = clientKeys();
    const del = mock(async (_arg: { where: { id: string } }) => undefined);
    const prisma: any = {
      pushSubscription: {
        findMany: mock(async () => [{ id: "s1", endpoint: "https://fcm.googleapis.com/fcm/send/abc", ...keys }]),
        delete: del,
      },
    };
    const svc = makeService(prisma);
    const resolve: Resolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const request: PinnedRequestFn = async () => new Response(null, { status: 410 });

    await svc.sendToUser("u1", "o1", { title: "t", message: "m" }, vapidKeys, { resolve, request });

    expect(del).toHaveBeenCalledTimes(1);
    expect(del.mock.calls[0][0]).toMatchObject({ where: { id: "s1" } });
  });
});
