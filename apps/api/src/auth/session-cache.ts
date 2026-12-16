import { Injectable } from "@nestjs/common";
import type { AuthSession, AuthUser, BearerKind, FullOrganization, OrgMember } from "../common";

export interface CachedSession {
  user: AuthUser;
  session: AuthSession;
  organization?: FullOrganization;
  member?: OrgMember;
  /** The active workspace's "Require 2FA for staff" setting. */
  workspaceRequiresTwoFactor?: boolean;
  apiKeyId?: string;
  bearerKind?: BearerKind;
  expiresAt: number;
}

/** Above this many entries, set() sweeps out expired ones. */
const SOFT_CAP: number = 1000;

/**
 * Sessions resolved by SessionMiddleware: cookie sessions keyed by the raw
 * session token, and API-key / OAuth bearer sessions keyed by `<kind>:<hash>`.
 * Injectable so a change to a user's security (2FA turned on, step-up, reset,
 * a revoked key) can drop their entries at once instead of waiting out the TTL.
 * Per process: other API instances catch up when their entry expires.
 */
@Injectable()
export class SessionCache {
  private entries = new Map<string, CachedSession>();
  /**
   * Deliberately a separate map: the cookie branch trusts an attacker-controlled
   * token, so a shared map would let anyone who learns a stored key hash replay
   * it as a session cookie.
   */
  private bearer = new Map<string, CachedSession>();

  get(token: string): CachedSession | undefined {
    return readLive(this.entries, token);
  }

  set(token: string, entry: CachedSession): void {
    writeCapped(this.entries, token, entry);
  }

  delete(token: string): void {
    this.entries.delete(token);
  }

  getBearer(key: string): CachedSession | undefined {
    return readLive(this.bearer, key);
  }

  setBearer(key: string, entry: CachedSession): void {
    writeCapped(this.bearer, key, entry);
  }

  /** Drops a cookie session by its id: the cache is keyed by the signed cookie value, not the DB token. */
  deleteSession(sessionId: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.session.id === sessionId) this.entries.delete(key);
    }
  }

  /** Drops every cached session of this user: cookie, API key and OAuth. */
  deleteUser(userId: string): void {
    for (const map of [this.entries, this.bearer]) {
      for (const [key, entry] of map) {
        if (entry.user.id === userId) map.delete(key);
      }
    }
  }

  deleteApiKey(apiKeyId: string): void {
    for (const [key, entry] of this.bearer) {
      if (entry.apiKeyId === apiKeyId) this.bearer.delete(key);
    }
  }
}

function readLive(map: Map<string, CachedSession>, key: string): CachedSession | undefined {
  const entry: CachedSession | undefined = map.get(key);
  if (entry && entry.expiresAt <= Date.now()) {
    map.delete(key);
    return undefined;
  }
  return entry;
}

function writeCapped(map: Map<string, CachedSession>, key: string, entry: CachedSession): void {
  map.set(key, entry);
  if (map.size <= SOFT_CAP) return;
  const now: number = Date.now();
  for (const [k, e] of map) {
    if (e.expiresAt < now) map.delete(k);
  }
}
