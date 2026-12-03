import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../src/app";
import type { HttpResult, Wso2Transport } from "../src/integrations/wso2/client";
import type { Wso2TokenSource } from "../src/integrations/wso2/Wso2TokenProvider";
import type { ApiHealthRow } from "../src/usage/health";
import type { UsageEvent } from "../src/usage/metricsLog";
import {
  truncate,
  type ApiPopularityRow,
  type ApplicationCallsRow,
  type IUsageRepository,
  type LogCursor,
  type UsageDetailRow,
  type UsageQuery,
  type UsageRollupRow,
} from "../src/usage/UsageRepository";
import type {
  ApplicationChanges,
  ApplicationRecord,
  IApplicationRepository,
  NewApplication,
} from "../src/repositories/ApplicationRepository";
import type {
  IUserRepository,
  PublicUser,
  UserCredentials,
} from "../src/repositories/UserRepository";
import type {
  IRefreshTokenRepository,
  NewRefreshToken,
  RefreshTokenRecord,
} from "../src/repositories/RefreshTokenRepository";
import type { ISavedApiRepository, SavedApi } from "../src/repositories/SavedApiRepository";
import type { PasswordHasher } from "../src/security/PasswordHasher";
import { UserTokenService } from "../src/security/UserTokenService";
import type { LogEntry } from "../src/observability/requestLogging";

export const TEST_SECRET = "test-secret-that-is-at-least-32-bytes-long";

/** In-memory stand-in for the Mongo user repository, including its unique-email error. */
export class InMemoryUserRepository implements IUserRepository {
  private readonly users = new Map<string, UserCredentials>();
  private nextId = 1;

  async create(email: string, passwordHash: string): Promise<PublicUser> {
    if ([...this.users.values()].some((u) => u.email === email)) {
      throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
    }
    const user = { id: String(this.nextId++), email, passwordHash };
    this.users.set(user.id, user);
    return { id: user.id, email };
  }

  async findCredentials(email: string): Promise<UserCredentials | null> {
    return [...this.users.values()].find((u) => u.email === email) ?? null;
  }

  async findCredentialsById(id: string): Promise<UserCredentials | null> {
    return this.users.get(id) ?? null;
  }

  async updatePasswordHash(id: string, passwordHash: string): Promise<boolean> {
    const user = this.users.get(id);
    if (!user) return false;
    user.passwordHash = passwordHash;
    return true;
  }

  async findById(id: string): Promise<PublicUser | null> {
    const user = this.users.get(id);
    return user ? { id: user.id, email: user.email } : null;
  }
}

export class InMemoryRefreshTokenRepository implements IRefreshTokenRepository {
  readonly records: RefreshTokenRecord[] = [];
  private nextId = 1;

  async create(token: NewRefreshToken): Promise<void> {
    this.records.push({ ...token, id: String(this.nextId++) });
  }

  async findByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const record = this.records.find((r) => r.tokenHash === tokenHash);
    return record ? { ...record } : null;
  }

  async markUsed(id: string, at: Date): Promise<boolean> {
    const record = this.records.find((r) => r.id === id);
    if (!record || record.usedAt) return false;
    record.usedAt = at;
    return true;
  }

  async revokeFamily(familyId: string, at: Date): Promise<void> {
    for (const r of this.records) if (r.familyId === familyId) r.revokedAt ??= at;
  }

  async revokeAllForUser(userId: string, at: Date, exceptFamilyId?: string): Promise<void> {
    for (const r of this.records) {
      if (r.userId === userId && r.familyId !== exceptFamilyId) r.revokedAt ??= at;
    }
  }

  async isFamilyActive(familyId: string, userId: string, at: Date): Promise<boolean> {
    return this.records.some(
      (r) => r.familyId === familyId && r.userId === userId && !r.revokedAt && r.expiresAt > at,
    );
  }
}

/** A clock tests can move forward. */
export class TestClock {
  private ms = Date.now();
  now = () => new Date(this.ms);
  advance(seconds: number): void {
    this.ms += seconds * 1000;
  }
}

export class InMemoryApplicationRepository implements IApplicationRepository {
  readonly records: ApplicationRecord[] = [];
  /** Set to make the next create() throw, to exercise rollback. */
  failNextCreate: Error | null = null;
  private nextId = 1;

  async create(input: NewApplication): Promise<ApplicationRecord> {
    if (this.failNextCreate) {
      const err = this.failNextCreate;
      this.failNextCreate = null;
      throw err;
    }
    const record: ApplicationRecord = {
      ...input,
      id: `app-${this.nextId++}`,
      createdAt: new Date(Date.now() + this.nextId).toISOString(),
    };
    this.records.push(record);
    return record;
  }

  async listByOwner(ownerId: string): Promise<ApplicationRecord[]> {
    return this.records
      .filter((r) => r.ownerId === ownerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async findForOwner(
    id: string,
    ownerId: string,
  ): Promise<ApplicationRecord | null> {
    return this.records.find((r) => r.id === id && r.ownerId === ownerId) ?? null;
  }

  async updateForOwner(
    id: string,
    ownerId: string,
    changes: ApplicationChanges,
  ): Promise<ApplicationRecord | null> {
    const record = await this.findForOwner(id, ownerId);
    if (!record) return null;
    Object.assign(record, changes);
    return { ...record };
  }

  async deleteForOwner(id: string, ownerId: string): Promise<boolean> {
    const i = this.records.findIndex((r) => r.id === id && r.ownerId === ownerId);
    if (i === -1) return false;
    this.records.splice(i, 1);
    return true;
  }
}

export class InMemorySavedApiRepository implements ISavedApiRepository {
  private readonly byUser = new Map<string, SavedApi[]>();

  async list(userId: string): Promise<SavedApi[]> {
    return this.byUser.get(userId) ?? [];
  }

  async save(userId: string, apiId: string): Promise<void> {
    const saved = await this.list(userId);
    if (saved.some((s) => s.apiId === apiId)) return;
    this.byUser.set(userId, [{ apiId, savedAt: new Date().toISOString() }, ...saved]);
  }

  async remove(userId: string, apiId: string): Promise<void> {
    this.byUser.set(userId, (await this.list(userId)).filter((s) => s.apiId !== apiId));
  }
}

/** Reversible "hash" so tests don't pay argon2's deliberate slowness. */
export const fakeHasher: PasswordHasher = {
  hash: async (password) => `hashed:${password}`,
  verify: async (hash, password) => hash === `hashed:${password}`,
};

export interface RecordedCall {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
  authorization?: string | undefined;
}

/** Records every WSO2 call and replies with whatever `respond` returns. */
export class FakeWso2 implements Wso2Transport {
  readonly calls: RecordedCall[] = [];
  respond: (call: RecordedCall) => HttpResult | Promise<HttpResult> = () => ({
    status: 200,
    data: {},
  });

  async get(path: string, authorization?: string): Promise<HttpResult> {
    const call: RecordedCall = { method: "GET", path, authorization };
    this.calls.push(call);
    return this.respond(call);
  }

  async post(
    path: string,
    body: unknown,
    authorization: string,
  ): Promise<HttpResult> {
    const call: RecordedCall = { method: "POST", path, body, authorization };
    this.calls.push(call);
    return this.respond(call);
  }

  async put(path: string, body: unknown, authorization: string): Promise<HttpResult> {
    const call: RecordedCall = { method: "PUT", path, body, authorization };
    this.calls.push(call);
    return this.respond(call);
  }

  async delete(path: string, authorization: string): Promise<HttpResult> {
    const call: RecordedCall = { method: "DELETE", path, authorization };
    this.calls.push(call);
    return this.respond(call);
  }
}

/** Stands in for the backend's WSO2 service-account token. */
export class FakeWso2Token implements Wso2TokenSource {
  /** Tokens handed out in order; the last one repeats. */
  tokens = ["wso2-token"];
  /** Set to make getAuthorization() throw, e.g. WSO2's token endpoint is down. */
  failWith: Error | null = null;
  readonly invalidated: string[] = [];
  private issued = 0;

  async getAuthorization(): Promise<string> {
    if (this.failWith) throw this.failWith;
    const token = this.tokens[Math.min(this.issued, this.tokens.length - 1)];
    return `Bearer ${token}`;
  }

  invalidate(authorization: string): void {
    this.invalidated.push(authorization);
    this.issued++;
  }
}

export interface TestServer {
  url: string;
  wso2: FakeWso2;
  wso2Token: FakeWso2Token;
  applications: InMemoryApplicationRepository;
  tokens: UserTokenService;
  refreshTokens: InMemoryRefreshTokenRepository;
  /** Drives refresh-token expiry and reuse checks. */
  clock: TestClock;
  /** Everything the app logged, instead of writing it to the console. */
  logs: LogEntry[];
  close(): Promise<void>;
  /** POST JSON and return status + parsed body. */
  post(
    path: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<{ status: number; body: any }>;
  get(
    path: string,
    headers?: Record<string, string>,
  ): Promise<{ status: number; body: any }>;
  /** PUT without a body. */
  put(
    path: string,
    headers?: Record<string, string>,
  ): Promise<{ status: number; body: any }>;
  patch(
    path: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<{ status: number; body: any }>;
  delete(
    path: string,
    headers?: Record<string, string>,
  ): Promise<{ status: number; body: any }>;
  /** Registers + logs in a user and returns an Authorization header for them. */
  login(email?: string): Promise<Record<string, string>>;
}

/** In-memory stand-in for the Mongo usage repository, with the same rollup semantics. */
export class InMemoryUsageRepository implements IUsageRepository {
  readonly events = new Map<string, UsageEvent>();
  readonly cursors = new Map<string, LogCursor>();

  async insertMany(events: UsageEvent[]): Promise<void> {
    for (const e of events) if (!this.events.has(e.correlationId)) this.events.set(e.correlationId, e);
  }

  private matching(q: { wso2ApplicationIds: string[]; from: Date; to: Date }): UsageEvent[] {
    return [...this.events.values()].filter(
      (e) => q.wso2ApplicationIds.includes(e.wso2ApplicationId) && e.timestamp >= q.from && e.timestamp < q.to,
    );
  }

  async rollup(q: UsageQuery): Promise<UsageRollupRow[]> {
    const rows = new Map<string, UsageRollupRow>();
    for (const e of this.matching(q)) {
      const bucket = truncate(e.timestamp, q.unit);
      const key = `${bucket.getTime()}|${e.apiId}|${e.status}`;
      const row = rows.get(key) ?? {
        bucket, apiId: e.apiId, apiName: e.apiName, status: e.status, calls: 0, latencySum: 0, latencyCount: 0,
      };
      row.calls++;
      if (e.latencyMs !== undefined) {
        row.latencySum += e.latencyMs;
        row.latencyCount++;
      }
      rows.set(key, row);
    }
    return [...rows.values()];
  }

  async details(q: UsageQuery): Promise<UsageDetailRow[]> {
    const rows: UsageDetailRow[] = [];
    for (const wso2ApplicationId of [...q.wso2ApplicationIds].sort()) {
      for (const row of await this.rollup({ ...q, wso2ApplicationIds: [wso2ApplicationId] })) {
        rows.push({ ...row, wso2ApplicationId });
      }
    }
    return rows.sort(
      (a, b) =>
        a.bucket.getTime() - b.bucket.getTime() ||
        a.wso2ApplicationId.localeCompare(b.wso2ApplicationId) ||
        a.apiId.localeCompare(b.apiId) ||
        a.status - b.status,
    );
  }

  async latencyP95(q: Omit<UsageQuery, "unit">): Promise<number | undefined> {
    const values = this.matching(q)
      .map((e) => e.latencyMs)
      .filter((v): v is number => v !== undefined)
      .sort((a, b) => a - b);
    return values.length ? values[Math.ceil(0.95 * values.length) - 1] : undefined;
  }

  async callsByApplication(q: Omit<UsageQuery, "unit">): Promise<ApplicationCallsRow[]> {
    const rows = new Map<string, ApplicationCallsRow>();
    for (const e of this.matching(q)) {
      const row = rows.get(e.wso2ApplicationId) ?? { wso2ApplicationId: e.wso2ApplicationId, calls: 0, errors: 0 };
      row.calls++;
      if (e.status >= 400) row.errors++;
      rows.set(e.wso2ApplicationId, row);
    }
    return [...rows.values()];
  }

  async lastCallAt(wso2ApplicationIds: string[]): Promise<Date | undefined> {
    const times = [...this.events.values()]
      .filter((e) => wso2ApplicationIds.includes(e.wso2ApplicationId))
      .map((e) => e.timestamp.getTime());
    return times.length ? new Date(Math.max(...times)) : undefined;
  }

  async healthByApi(from: Date, to: Date): Promise<ApiHealthRow[]> {
    const byApi = new Map<string, UsageEvent[]>();
    for (const e of this.events.values()) {
      if (e.timestamp >= from && e.timestamp < to) byApi.set(e.apiId, [...(byApi.get(e.apiId) ?? []), e]);
    }
    return [...byApi].sort().map(([apiId, events]) => {
      const timed = events.flatMap((e) => (e.latencyMs === undefined ? [] : [e.latencyMs]));
      return {
        apiId,
        calls: events.length,
        serverErrors: events.filter((e) => e.status >= 500).length,
        ...(timed.length > 0 && { avgLatencyMs: timed.reduce((a, b) => a + b, 0) / timed.length }),
      };
    });
  }

  async popularApis(from: Date, to: Date, limit: number): Promise<ApiPopularityRow[]> {
    const byApi = new Map<string, { apps: Set<string>; calls: number }>();
    for (const e of this.events.values()) {
      if (e.timestamp < from || e.timestamp >= to || e.status >= 400) continue;
      const api = byApi.get(e.apiId) ?? { apps: new Set<string>(), calls: 0 };
      api.apps.add(e.wso2ApplicationId);
      api.calls++;
      byApi.set(e.apiId, api);
    }
    return [...byApi]
      .sort(([a, x], [b, y]) => y.apps.size - x.apps.size || y.calls - x.calls || a.localeCompare(b))
      .slice(0, limit)
      .map(([apiId, { apps }]) => ({ apiId, applications: apps.size }));
  }

  async getCursor(file: string): Promise<LogCursor | null> {
    return this.cursors.get(file) ?? null;
  }

  async saveCursor(file: string, cursor: LogCursor): Promise<void> {
    this.cursors.set(file, { ...cursor });
  }
}

export async function startTestServer(
  options: { usage?: IUsageRepository; trustProxy?: number } = {},
): Promise<TestServer> {
  const wso2 = new FakeWso2();
  const wso2Token = new FakeWso2Token();
  const tokens = new UserTokenService(TEST_SECRET);
  const applications = new InMemoryApplicationRepository();
  const refreshTokens = new InMemoryRefreshTokenRepository();
  const clock = new TestClock();
  const logs: LogEntry[] = [];
  const app = createApp({
    log: (entry) => logs.push(entry),
    users: new InMemoryUserRepository(),
    applications,
    savedApis: new InMemorySavedApiRepository(),
    passwords: fakeHasher,
    tokens,
    refreshTokens,
    refreshTokenOptions: { now: clock.now },
    wso2,
    wso2Token,
    usage: options.usage,
    trustProxy: options.trustProxy,
  });

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const request = async (
    method: string,
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };

  const ts: TestServer = {
    url,
    wso2,
    wso2Token,
    applications,
    tokens,
    refreshTokens,
    clock,
    logs,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
    post: (path, body, headers) => request("POST", path, body, headers),
    get: (path, headers) => request("GET", path, undefined, headers),
    put: (path, headers) => request("PUT", path, undefined, headers),
    patch: (path, body, headers) => request("PATCH", path, body, headers),
    delete: (path, headers) => request("DELETE", path, undefined, headers),
    login: async (email = "dev@example.com") => {
      await ts.post("/auth/register", { email, password: "password123" });
      const { body } = await ts.post("/auth/login", {
        email,
        password: "password123",
      });
      return { authorization: `Bearer ${body.accessToken}` };
    },
  };
  return ts;
}
