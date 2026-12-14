import { describe, test, expect, mock } from "bun:test";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { isPrivateAddress, pinnedFetch, requestPinned, safeFetch, SsrfError } from "./safe-fetch";
import type { PinnedRequestInit, Resolver } from "./safe-fetch";

describe("isPrivateAddress — IPv4", () => {
  test("flags 0.0.0.0", () => {
    expect(isPrivateAddress("0.0.0.0")).toBe(true);
  });

  test("flags loopback (127.x.x.x)", () => {
    expect(isPrivateAddress("127.0.0.1")).toBe(true);
    expect(isPrivateAddress("127.1.2.3")).toBe(true);
  });

  test("flags the classic private ranges", () => {
    expect(isPrivateAddress("10.0.0.1")).toBe(true);
    expect(isPrivateAddress("172.16.5.5")).toBe(true);
    expect(isPrivateAddress("172.31.255.254")).toBe(true);
    expect(isPrivateAddress("192.168.1.1")).toBe(true);
  });

  test("flags link-local incl. the AWS metadata address 169.254.169.254", () => {
    expect(isPrivateAddress("169.254.169.254")).toBe(true);
    expect(isPrivateAddress("169.254.0.1")).toBe(true);
  });

  test("flags carrier-grade NAT (100.64.0.0/10)", () => {
    expect(isPrivateAddress("100.64.0.1")).toBe(true);
    expect(isPrivateAddress("100.127.255.254")).toBe(true);
    // Just outside CGNAT is public.
    expect(isPrivateAddress("100.128.0.1")).toBe(false);
  });

  test("flags multicast and reserved", () => {
    expect(isPrivateAddress("224.0.0.1")).toBe(true);
    expect(isPrivateAddress("255.255.255.255")).toBe(true);
  });

  test("flags the remaining special-purpose ranges", () => {
    expect(isPrivateAddress("0.1.2.3")).toBe(true);
    expect(isPrivateAddress("192.0.0.8")).toBe(true);
    expect(isPrivateAddress("198.18.0.1")).toBe(true);
    expect(isPrivateAddress("198.19.255.255")).toBe(true);
    expect(isPrivateAddress("239.255.255.250")).toBe(true);
    expect(isPrivateAddress("240.0.0.1")).toBe(true);
    expect(isPrivateAddress("198.20.0.1")).toBe(false);
  });

  test("allows typical public addresses", () => {
    expect(isPrivateAddress("1.1.1.1")).toBe(false);
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
    expect(isPrivateAddress("172.15.0.1")).toBe(false); // just outside 172.16/12
    expect(isPrivateAddress("172.32.0.1")).toBe(false); // just outside 172.16/12
  });

  test("malformed input is treated as unsafe", () => {
    expect(isPrivateAddress("not-an-ip")).toBe(true);
    expect(isPrivateAddress("")).toBe(true);
  });
});

describe("isPrivateAddress — IPv6", () => {
  test("flags loopback ::1 and unspecified ::", () => {
    expect(isPrivateAddress("::1")).toBe(true);
    expect(isPrivateAddress("::")).toBe(true);
  });

  test("flags link-local (fe80::)", () => {
    expect(isPrivateAddress("fe80::1")).toBe(true);
  });

  test("flags ULA (fc00::/7)", () => {
    expect(isPrivateAddress("fc00::1")).toBe(true);
    expect(isPrivateAddress("fd12:3456::1")).toBe(true);
  });

  test("flags multicast (ff00::/8)", () => {
    expect(isPrivateAddress("ff02::1")).toBe(true);
  });

  test("flags IPv4-mapped private addresses (::ffff:127.0.0.1)", () => {
    expect(isPrivateAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateAddress("::ffff:192.168.1.1")).toBe(true);
    // IPv4-mapped public address is fine.
    expect(isPrivateAddress("::ffff:1.1.1.1")).toBe(false);
  });

  test("flags non-canonical spellings of loopback and mapped addresses", () => {
    expect(isPrivateAddress("0:0::1")).toBe(true);
    expect(isPrivateAddress("0000:0000:0000:0000:0000:0000:0000:0001")).toBe(true);
    expect(isPrivateAddress("::ffff:7f00:1")).toBe(true); // ::ffff:127.0.0.1
    expect(isPrivateAddress("::ffff:a9fe:a9fe")).toBe(true); // ::ffff:169.254.169.254
    expect(isPrivateAddress("::ffff:101:101")).toBe(false); // ::ffff:1.1.1.1
  });

  test("flags IPv4-compatible addresses (::/96)", () => {
    expect(isPrivateAddress("::127.0.0.1")).toBe(true);
    expect(isPrivateAddress("::7f00:1")).toBe(true);
    expect(isPrivateAddress("::a9fe:a9fe")).toBe(true);
  });

  test("flags NAT64 prefixes embedding a private IPv4", () => {
    expect(isPrivateAddress("64:ff9b::127.0.0.1")).toBe(true);
    expect(isPrivateAddress("64:ff9b::7f00:1")).toBe(true);
    expect(isPrivateAddress("64:ff9b::a9fe:a9fe")).toBe(true);
    expect(isPrivateAddress("64:ff9b:1::7f00:1")).toBe(true);
    // NAT64 to a public IPv4 is fine.
    expect(isPrivateAddress("64:ff9b::1.1.1.1")).toBe(false);
  });

  test("flags 6to4 (2002::/16) embedding a private IPv4", () => {
    expect(isPrivateAddress("2002:7f00:1::")).toBe(true);
    expect(isPrivateAddress("2002:c0a8:101::1")).toBe(true); // 192.168.1.1
    expect(isPrivateAddress("2002:a9fe:a9fe::")).toBe(true);
    expect(isPrivateAddress("2002:101:101::1")).toBe(false); // 1.1.1.1
  });

  test("flags the whole link-local fe80::/10 and site-local fec0::/10", () => {
    expect(isPrivateAddress("fe90::1")).toBe(true);
    expect(isPrivateAddress("feb0::1")).toBe(true);
    expect(isPrivateAddress("febf:ffff::1")).toBe(true);
    expect(isPrivateAddress("fec0::1")).toBe(true);
    expect(isPrivateAddress("feff::1")).toBe(true);
  });

  test("flags Teredo, documentation and discard-only prefixes", () => {
    expect(isPrivateAddress("2001::1")).toBe(true);
    expect(isPrivateAddress("2001:0:4136:e378:8000:63bf:3fff:fdd2")).toBe(true);
    expect(isPrivateAddress("2001:db8::1")).toBe(true);
    expect(isPrivateAddress("100::1")).toBe(true);
  });

  test("handles zone ids, brackets, uppercase and dotted tails", () => {
    expect(isPrivateAddress("fe80::1%eth0")).toBe(true);
    expect(isPrivateAddress("[::1]")).toBe(true);
    expect(isPrivateAddress("FE80::ABCD")).toBe(true);
    expect(isPrivateAddress("::FFFF:127.0.0.1")).toBe(true);
    expect(isPrivateAddress("0:0:0:0:0:ffff:127.0.0.1")).toBe(true);
    expect(isPrivateAddress("[2606:4700:4700::1111]")).toBe(false);
  });

  test("malformed IPv6 is treated as unsafe", () => {
    expect(isPrivateAddress("1::2::3")).toBe(true);
    expect(isPrivateAddress("12345::1")).toBe(true);
    expect(isPrivateAddress("1:2:3:4:5:6:7:8:9")).toBe(true);
    expect(isPrivateAddress("::ffff:300.0.0.1")).toBe(true);
  });

  test("allows typical public IPv6", () => {
    expect(isPrivateAddress("2606:4700:4700::1111")).toBe(false);
    expect(isPrivateAddress("2001:4860:4860::8888")).toBe(false);
  });
});

describe("safeFetch — pre-flight guards", () => {
  test("rejects non-https schemes before any I/O", async () => {
    await expect(safeFetch("http://example.com/")).rejects.toBeInstanceOf(
      SsrfError,
    );
    await expect(safeFetch("ftp://example.com/")).rejects.toBeInstanceOf(
      SsrfError,
    );
  });

  test("rejects IP literals in the private range", async () => {
    await expect(safeFetch("https://127.0.0.1/")).rejects.toBeInstanceOf(
      SsrfError,
    );
    await expect(safeFetch("https://169.254.169.254/")).rejects.toBeInstanceOf(
      SsrfError,
    );
  });

  test("rejects malformed URLs", async () => {
    await expect(safeFetch("not a url")).rejects.toBeInstanceOf(SsrfError);
  });
});

describe("safeFetch — DNS rebinding", () => {
  const PUBLIC_IP: string = "93.184.216.34";
  const PRIVATE_IP: string = "169.254.169.254";

  /** Answers a public address the first time and a private one after that, like a rebinding DNS server. */
  function rebindingResolver(): Resolver & { mock: { calls: unknown[][] } } {
    let calls: number = 0;
    return mock((_hostname: string) => {
      calls++;
      return Promise.resolve([{ address: calls === 1 ? PUBLIC_IP : PRIVATE_IP, family: 4 }]);
    });
  }

  function okRequest() {
    return mock((_url: URL, _address: string, _init: PinnedRequestInit) =>
      Promise.resolve(new Response("<html><title>hi</title></html>", { status: 200, headers: { "content-type": "text/html" } })),
    );
  }

  test("connects to the address it checked, never resolving the host a second time", async () => {
    const resolve = rebindingResolver();
    const request = okRequest();

    const result = await safeFetch("https://rebind.example/page", { resolve, request });

    expect(result.status).toBe(200);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
    const [url, address] = request.mock.calls[0];
    expect(url.hostname).toBe("rebind.example");
    expect(address).toBe(PUBLIC_IP);
    expect(request.mock.calls.some((call) => call[1] === PRIVATE_IP)).toBe(false);
  });

  test("re-checks every redirect hop and refuses one that now resolves privately", async () => {
    const resolve = rebindingResolver();
    const request = mock((_url: URL, _address: string, _init: PinnedRequestInit) =>
      Promise.resolve(new Response(null, { status: 302, headers: { location: "https://rebind.example/next" } })),
    );

    await expect(safeFetch("https://rebind.example/start", { resolve, request })).rejects.toBeInstanceOf(SsrfError);

    expect(resolve).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]).toBe(PUBLIC_IP);
  });

  test("refuses a host with any private address", async () => {
    const resolve: Resolver = () =>
      Promise.resolve([
        { address: PUBLIC_IP, family: 4 },
        { address: "10.0.0.1", family: 4 },
      ]);
    const request = okRequest();
    await expect(safeFetch("https://mixed.example/", { resolve, request })).rejects.toBeInstanceOf(SsrfError);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("pinnedFetch", () => {
  test("refuses schemes other than http(s)", async () => {
    await expect(pinnedFetch(new URL("ftp://example.com/"), {})).rejects.toBeInstanceOf(SsrfError);
  });

  test("allowPrivate skips the address check but still pins the resolved address", async () => {
    const request = mock((_url: URL, _address: string, _init: PinnedRequestInit) => Promise.resolve(new Response("ok")));
    const resolve: Resolver = () => Promise.resolve([{ address: "10.0.0.5", family: 4 }]);
    await pinnedFetch(new URL("http://lan.example/hook"), { method: "POST" }, { resolve, request, allowPrivate: true });
    expect(request.mock.calls[0][1]).toBe("10.0.0.5");
    await expect(pinnedFetch(new URL("http://lan.example/hook"), {}, { resolve, request })).rejects.toBeInstanceOf(
      SsrfError,
    );
  });
});

describe("requestPinned", () => {
  // Loopback only: proves the runtime connects to the given address while
  // sending the URL's own host, with no DNS lookup of that host at all.
  test("connects to the pinned address and keeps the URL's Host header", async () => {
    const seen: { host?: string; method?: string; url?: string; body: string }[] = [];
    const server = http.createServer((req, res) => {
      let body: string = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        seen.push({ host: req.headers.host, method: req.method, url: req.url, body });
        res.writeHead(201, { "content-type": "text/plain", "set-cookie": ["a=1", "b=2"] });
        res.end("pinned");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      const url = new URL(`http://does-not-resolve.invalid:${port}/hook?x=1`);
      const res: Response = await requestPinned(url, "127.0.0.1", { method: "POST", body: "payload" });
      expect(res.status).toBe(201);
      expect(await res.text()).toBe("pinned");
      expect(seen).toEqual([
        { host: `does-not-resolve.invalid:${port}`, method: "POST", url: "/hook?x=1", body: "payload" },
      ]);
    } finally {
      server.close();
    }
  });
});

/** A loopback server; `handler` decides how (or whether) to answer. */
async function startServer(handler: http.RequestListener): Promise<{ port: number; close: () => void }> {
  const sockets: Set<Socket> = new Set();
  const server = http.createServer(handler);
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    close: () => {
      sockets.forEach((s: Socket) => s.destroy());
      server.close();
    },
  };
}

describe("timeouts on pinned requests", () => {
  test("a server that accepts and never answers is aborted by the signal", async () => {
    const server = await startServer(() => undefined); // never responds
    const started: number = Date.now();
    try {
      const url = new URL(`http://hang.invalid:${server.port}/`);
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("Timed out after 200ms")), 200);
      // The abort reason, not the "closed" error destroy() triggers on the way out.
      await expect(requestPinned(url, "127.0.0.1", { signal: controller.signal })).rejects.toThrow("Timed out after 200ms");
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      server.close();
    }
  });

  test("the idle timeout backstop fires without a signal", async () => {
    const server = await startServer(() => undefined);
    const started: number = Date.now();
    try {
      const url = new URL(`http://hang.invalid:${server.port}/`);
      await expect(requestPinned(url, "127.0.0.1", { idleTimeoutMs: 200 })).rejects.toThrow("No activity for 200ms");
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      server.close();
    }
  });

  test("an already-aborted signal rejects without connecting", async () => {
    const url = new URL("http://never.invalid:1/");
    await expect(requestPinned(url, "127.0.0.1", { signal: AbortSignal.abort() })).rejects.toThrow();
  });

  test("safeFetch times out a body that stalls after the headers", async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.write("<html>"); // then nothing more
    });
    // Resolve to a public address (passes the check), then send the request to the loopback server.
    const resolve: Resolver = () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]);
    const request = (url: URL, _address: string, init: PinnedRequestInit): Promise<Response> =>
      requestPinned(new URL(`http://stall.invalid:${server.port}${url.pathname}`), "127.0.0.1", init);
    const started: number = Date.now();
    try {
      await expect(safeFetch("https://stall.example/", { resolve, request, timeoutMs: 300 })).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      server.close();
    }
  });

  test("safeFetch times out a server that never answers", async () => {
    const server = await startServer(() => undefined);
    const resolve: Resolver = () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]);
    const request = (url: URL, _address: string, init: PinnedRequestInit): Promise<Response> =>
      requestPinned(new URL(`http://hang.invalid:${server.port}${url.pathname}`), "127.0.0.1", init);
    const started: number = Date.now();
    try {
      await expect(safeFetch("https://hang.example/", { resolve, request, timeoutMs: 300 })).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      server.close();
    }
  });
});

describe("dual-stack hosts", () => {
  function connectError(code: string): Error {
    return Object.assign(new Error(`connect ${code}`), { code });
  }

  test("tries IPv4 addresses before IPv6", async () => {
    const server = await startServer((_req, res) => res.end("ok"));
    const tried: string[] = [];
    const resolve: Resolver = () =>
      Promise.resolve([
        { address: "::1", family: 6 },
        { address: "127.0.0.1", family: 4 },
      ]);
    const request = (url: URL, address: string, init: PinnedRequestInit): Promise<Response> => {
      tried.push(address);
      return requestPinned(url, address, init);
    };
    try {
      const res: Response = await pinnedFetch(
        new URL(`http://dual.invalid:${server.port}/`),
        {},
        { resolve, request, allowPrivate: true },
      );
      expect(await res.text()).toBe("ok");
      expect(tried).toEqual(["127.0.0.1"]);
    } finally {
      server.close();
    }
  });

  test("moves on to the next address when a connection cannot be made", async () => {
    const server = await startServer((_req, res) => res.end("second"));
    const resolve: Resolver = () =>
      Promise.resolve([
        { address: "2606:4700::1", family: 6 },
        { address: "93.184.216.34", family: 4 },
      ]);
    const tried: string[] = [];
    const request = (url: URL, address: string, init: PinnedRequestInit): Promise<Response> => {
      tried.push(address);
      if (address === "93.184.216.34") return Promise.reject(connectError("ECONNREFUSED"));
      return requestPinned(new URL(`http://dual.invalid:${server.port}/`), "127.0.0.1", init);
    };
    try {
      const res: Response = await pinnedFetch(new URL("https://dual.example/"), {}, { resolve, request });
      expect(await res.text()).toBe("second");
      expect(tried).toEqual(["93.184.216.34", "2606:4700::1"]);
    } finally {
      server.close();
    }
  });

  test("does not retry errors after a connection was made, or once the signal aborted", async () => {
    const resolve: Resolver = () =>
      Promise.resolve([
        { address: "93.184.216.34", family: 4 },
        { address: "93.184.216.35", family: 4 },
      ]);
    const reset = mock(() => Promise.reject(connectError("ECONNRESET")));
    await expect(pinnedFetch(new URL("https://a.example/"), {}, { resolve, request: reset })).rejects.toThrow();
    expect(reset).toHaveBeenCalledTimes(1);

    const refused = mock(() => Promise.reject(connectError("ENETUNREACH")));
    const signal: AbortSignal = AbortSignal.abort();
    await expect(pinnedFetch(new URL("https://a.example/"), { signal }, { resolve, request: refused })).rejects.toThrow();
    expect(refused).toHaveBeenCalledTimes(1);
  });

  test("the last address's error is the one reported", async () => {
    const resolve: Resolver = () =>
      Promise.resolve([
        { address: "93.184.216.34", family: 4 },
        { address: "2606:4700::1", family: 6 },
      ]);
    const request = mock(() => Promise.reject(connectError("ENETUNREACH")));
    await expect(pinnedFetch(new URL("https://a.example/"), {}, { resolve, request })).rejects.toThrow("connect ENETUNREACH");
    expect(request).toHaveBeenCalledTimes(2);
  });
});
