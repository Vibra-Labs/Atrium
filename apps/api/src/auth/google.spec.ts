import { describe, expect, it } from "bun:test";
import type { ConfigService } from "@nestjs/config";
import { googleCredentials } from "./google";

function configWith(values: Record<string, string>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

describe("googleCredentials", () => {
  it("is on only when both the client id and secret are set", () => {
    expect(googleCredentials(configWith({}))).toBeNull();
    expect(googleCredentials(configWith({ GOOGLE_CLIENT_ID: "id" }))).toBeNull();
    expect(googleCredentials(configWith({ GOOGLE_CLIENT_SECRET: "secret" }))).toBeNull();
    expect(googleCredentials(configWith({ GOOGLE_CLIENT_ID: " ", GOOGLE_CLIENT_SECRET: "secret" }))).toBeNull();
    expect(googleCredentials(configWith({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" }))).toEqual({
      clientId: "id",
      clientSecret: "secret",
    });
  });
});
