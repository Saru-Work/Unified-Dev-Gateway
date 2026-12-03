import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import { startTestServer, TEST_SECRET, type TestServer } from "./helpers";

describe("sessions (refresh tokens)", () => {
  let server: TestServer;
  let n = 0;
  before(async () => {
    server = await startTestServer();
  });
  after(() => server.close());

  /** Registers a fresh user and signs in, returning the login body. */
  async function signIn(email = `s${n++}@example.com`, password = "password123") {
    await server.post("/auth/register", { email, password });
    const res = await server.post("/auth/login", { email, password });
    assert.equal(res.status, 200);
    return { ...res.body, email, password };
  }

  const refresh = (refreshToken: unknown) => server.post("/auth/refresh", { refreshToken });

  it("returns a refresh token with the access token on login", async () => {
    const login = await signIn();
    assert.equal(typeof login.refreshToken, "string");
    assert.ok(login.refreshToken.length >= 40);
    assert.equal(login.refreshExpiresIn, 30 * 24 * 60 * 60);
  });

  it("stores only a hash of the refresh token", async () => {
    const login = await signIn();
    assert.ok(server.refreshTokens.records.every((r) => r.tokenHash !== login.refreshToken));
  });

  it("swaps a refresh token for a working access token and a new refresh token", async () => {
    const login = await signIn();
    const res = await refresh(login.refreshToken);
    assert.equal(res.status, 200);
    assert.notEqual(res.body.refreshToken, login.refreshToken);
    assert.equal(res.body.user.email, login.email);

    const me = await server.get("/auth/me", { authorization: `Bearer ${res.body.accessToken}` });
    assert.equal(me.status, 200);

    // The new one works in turn.
    assert.equal((await refresh(res.body.refreshToken)).status, 200);
  });

  it("allows a used token again within the grace period (parallel requests)", async () => {
    const login = await signIn();
    const [a, b] = await Promise.all([refresh(login.refreshToken), refresh(login.refreshToken)]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    server.clock.advance(5);
    assert.equal((await refresh(login.refreshToken)).status, 200);
    // Both branches keep working.
    assert.equal((await refresh(a.body.refreshToken)).status, 200);
    assert.equal((await refresh(b.body.refreshToken)).status, 200);
  });

  it("revokes the whole session when a used token is replayed later", async () => {
    const login = await signIn();
    const next = await refresh(login.refreshToken);
    server.clock.advance(60);

    const replay = await refresh(login.refreshToken);
    assert.equal(replay.status, 401);
    // The legitimate holder of the newer token is signed out too.
    assert.equal((await refresh(next.body.refreshToken)).status, 401);
  });

  it("rejects an expired refresh token", async () => {
    const login = await signIn();
    server.clock.advance(30 * 24 * 60 * 60 + 1);
    assert.equal((await refresh(login.refreshToken)).status, 401);
  });

  it("rejects unknown and missing refresh tokens", async () => {
    assert.equal((await refresh("not-a-real-token")).status, 401);
    assert.equal((await refresh(undefined)).status, 400);
    assert.equal((await refresh(42)).status, 400);
    assert.equal((await refresh("")).status, 400);
  });

  it("signs out with POST /auth/logout", async () => {
    const login = await signIn();
    const next = await refresh(login.refreshToken);
    const res = await server.post("/auth/logout", { refreshToken: next.body.refreshToken });
    assert.equal(res.status, 204);
    assert.equal((await refresh(next.body.refreshToken)).status, 401);
    // Logging out an unknown token is harmless.
    assert.equal((await server.post("/auth/logout", { refreshToken: "nope" })).status, 204);
  });

  it("keeps other sessions when one signs out", async () => {
    const first = await signIn();
    const second = await server.post("/auth/login", { email: first.email, password: first.password });
    await server.post("/auth/logout", { refreshToken: first.refreshToken });
    assert.equal((await refresh(second.body.refreshToken)).status, 200);
  });

  it("rejects a non-string refreshToken on password change", async () => {
    const login = await signIn();
    const res = await server.post(
      "/auth/password",
      { currentPassword: login.password, newPassword: "new-password-1", refreshToken: 7 },
      { authorization: `Bearer ${login.accessToken}` },
    );
    assert.equal(res.status, 400);
  });
});

// A fresh server: the sign-in rate limit (20 per 15 minutes) is per app.
describe("sessions after a password change", () => {
  let server: TestServer;
  let n = 0;
  before(async () => {
    server = await startTestServer();
  });
  after(() => server.close());

  async function signIn(email = `p${n++}@example.com`, password = "password123") {
    await server.post("/auth/register", { email, password });
    const res = await server.post("/auth/login", { email, password });
    assert.equal(res.status, 200);
    return { ...res.body, email, password };
  }

  const refresh = (refreshToken: unknown) => server.post("/auth/refresh", { refreshToken });

  it("signs out other sessions on password change, keeping the current one", async () => {
    const current = await signIn();
    const other = await server.post("/auth/login", { email: current.email, password: current.password });

    const res = await server.post(
      "/auth/password",
      { currentPassword: current.password, newPassword: "new-password-1", refreshToken: current.refreshToken },
      { authorization: `Bearer ${current.accessToken}` },
    );
    assert.equal(res.status, 204);
    assert.equal((await refresh(other.body.refreshToken)).status, 401);
    assert.equal((await refresh(current.refreshToken)).status, 200);
  });

  it("signs out every session on password change without a refresh token", async () => {
    const login = await signIn();
    await server.post(
      "/auth/password",
      { currentPassword: login.password, newPassword: "new-password-1" },
      { authorization: `Bearer ${login.accessToken}` },
    );
    assert.equal((await refresh(login.refreshToken)).status, 401);
  });

  it("can't keep another user's session alive through a password change", async () => {
    const victim = await signIn();
    const attacker = await signIn();
    await server.post(
      "/auth/password",
      { currentPassword: attacker.password, newPassword: "new-password-1", refreshToken: victim.refreshToken },
      { authorization: `Bearer ${attacker.accessToken}` },
    );
    // Attacker's own sessions are all revoked; the victim's is untouched.
    assert.equal((await refresh(attacker.refreshToken)).status, 401);
    assert.equal((await refresh(victim.refreshToken)).status, 200);
  });
});

// A fresh server for each test here, for the same rate-limit reason.
describe("access tokens and sign-ins", () => {
  let server: TestServer;
  let n = 0;
  beforeEach(async () => {
    server = await startTestServer();
  });
  afterEach(() => server.close());

  async function signIn(email = `a${n++}@example.com`, password = "password123") {
    await server.post("/auth/register", { email, password });
    const res = await server.post("/auth/login", { email, password });
    assert.equal(res.status, 200);
    return { ...res.body, email, password };
  }

  const refresh = (refreshToken: unknown) => server.post("/auth/refresh", { refreshToken });

  it("ties each access token to its sign-in, across refreshes", async () => {
    const login = await signIn();
    const first = await server.tokens.verify(login.accessToken);
    const family = server.refreshTokens.records.at(-1)!.familyId;
    assert.equal(first.sessionId, family);

    const next = await refresh(login.refreshToken);
    assert.equal((await server.tokens.verify(next.body.accessToken)).sessionId, family);

    // A second sign-in is a different session.
    const other = await server.post("/auth/login", { email: login.email, password: login.password });
    assert.notEqual((await server.tokens.verify(other.body.accessToken)).sessionId, family);
  });

  const me = (accessToken: string) =>
    server.get("/auth/me", { authorization: `Bearer ${accessToken}` });

  it("rejects an access token as soon as its sign-in signs out", async () => {
    const login = await signIn();
    assert.equal((await me(login.accessToken)).status, 200);
    await server.post("/auth/logout", { refreshToken: login.refreshToken });
    const res = await me(login.accessToken);
    assert.equal(res.status, 401);
    assert.match(res.body.message, /Session has ended/);
  });

  it("keeps other sign-ins' access tokens working when one signs out", async () => {
    const first = await signIn();
    const second = await server.post("/auth/login", { email: first.email, password: first.password });
    await server.post("/auth/logout", { refreshToken: first.refreshToken });
    assert.equal((await me(second.body.accessToken)).status, 200);
  });

  it("rejects other sessions' access tokens at once after a password change", async () => {
    const current = await signIn();
    const other = await server.post("/auth/login", { email: current.email, password: current.password });
    const res = await server.post(
      "/auth/password",
      { currentPassword: current.password, newPassword: "new-password-1", refreshToken: current.refreshToken },
      { authorization: `Bearer ${current.accessToken}` },
    );
    assert.equal(res.status, 204);
    assert.equal((await me(other.body.accessToken)).status, 401);
    assert.equal((await me(current.accessToken)).status, 200);
  });

  it("rejects access tokens of a sign-in revoked for refresh-token reuse", async () => {
    const login = await signIn();
    const next = await refresh(login.refreshToken);
    server.clock.advance(60);
    assert.equal((await refresh(login.refreshToken)).status, 401);
    assert.equal((await me(next.body.accessToken)).status, 401);
  });

  it("rejects access tokens once the sign-in has expired", async () => {
    const login = await signIn();
    server.clock.advance(30 * 24 * 60 * 60 + 1);
    assert.equal((await me(login.accessToken)).status, 401);
  });

  it("can't use another user's sign-in as its own", async () => {
    const victim = await signIn();
    const attacker = await signIn();
    const victimSid = (await server.tokens.verify(victim.accessToken)).sessionId!;
    const attackerId = (await server.tokens.verify(attacker.accessToken)).userId;
    const forged = await server.tokens.issue(attackerId, victimSid);
    assert.equal((await me(forged)).status, 401);
  });

  it("still accepts tokens issued before sign-in ids existed, until they expire", async () => {
    const login = await signIn();
    const userId = (await server.tokens.verify(login.accessToken)).userId;
    const legacy = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(userId)
      .setIssuer("opengate")
      .setAudience("opengate-backend")
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(new TextEncoder().encode(TEST_SECRET));
    assert.equal((await me(legacy)).status, 200);
  });

  it("signs out everywhere with POST /auth/logout-all", async () => {
    const first = await signIn();
    const second = await server.post("/auth/login", { email: first.email, password: first.password });
    const res = await server.post("/auth/logout-all", undefined, {
      authorization: `Bearer ${first.accessToken}`,
    });
    assert.equal(res.status, 204);
    // Every sign-in ends, this one included: access and refresh tokens alike.
    for (const session of [first, second.body]) {
      assert.equal((await me(session.accessToken)).status, 401);
      assert.equal((await refresh(session.refreshToken)).status, 401);
    }
  });

  it("leaves other users signed in when one signs out everywhere", async () => {
    const leaving = await signIn();
    const staying = await signIn();
    await server.post("/auth/logout-all", undefined, {
      authorization: `Bearer ${leaving.accessToken}`,
    });
    assert.equal((await me(staying.accessToken)).status, 200);
    assert.equal((await refresh(staying.refreshToken)).status, 200);
  });

  it("requires a live access token to sign out everywhere", async () => {
    assert.equal((await server.post("/auth/logout-all", undefined)).status, 401);
    const login = await signIn();
    await server.post("/auth/logout", { refreshToken: login.refreshToken });
    const res = await server.post("/auth/logout-all", undefined, {
      authorization: `Bearer ${login.accessToken}`,
    });
    assert.equal(res.status, 401);
  });

  it("lets you sign in again after signing out everywhere", async () => {
    const login = await signIn();
    await server.post("/auth/logout-all", undefined, {
      authorization: `Bearer ${login.accessToken}`,
    });
    const again = await server.post("/auth/login", { email: login.email, password: login.password });
    assert.equal(again.status, 200);
    assert.equal((await me(again.body.accessToken)).status, 200);
  });
});
