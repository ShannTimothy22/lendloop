// Convex -> n8n request notifications. The outgoing HTTP call is replaced by
// a recorder, so these tests see exactly what would leave the deployment.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { verifyRequest } from "./hmac";
import { MAX_ATTEMPTS } from "./notifications";
import {
  FIXED_NOW,
  expectCode,
  june,
  seedWorld,
  setup,
  signIn,
} from "./test.setup";

const WEBHOOK_URL = "https://n8n.example.test/webhook/lendloop-loan-events";
const SECRET = "test-webhook-secret-".padEnd(48, "s");
/** What the receiving workflow knows about itself: it serves this, by POST. */
const WEBHOOK_TARGET = { method: "POST", path: "/webhook/lendloop-loan-events" };

type SentRequest = { url: string; init: RequestInit };
let sent: SentRequest[];
/** What the fake n8n answers; replaced per test. */
let respond: (attempt: number) => Response | Promise<Response>;

beforeEach(() => {
  // All timers are faked, not just Date: retries are scheduled minutes apart
  // and the tests fast-forward through them.
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_NOW);
  vi.stubEnv("N8N_WEBHOOK_URL", WEBHOOK_URL);
  vi.stubEnv("N8N_WEBHOOK_SECRET", SECRET);
  sent = [];
  respond = () => new Response("ok", { status: 200 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return await respond(sent.length);
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type T = ReturnType<typeof setup>;

/** Runs every scheduled delivery, including retries, to completion. */
const drain = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

const events = (t: T) =>
  t.run((ctx) => ctx.db.query("automationEvents").collect());
const statusOf = (t: T, loanId: Id<"loans">) =>
  t.run(async (ctx) => (await ctx.db.get("loans", loanId))?.status);

const bodyOf = (request: SentRequest) => JSON.parse(request.init.body as string);

/** A world where the first notification (request created) is already out. */
async function requested() {
  const t = setup();
  const world = await seedWorld(t);
  const loanId = await world.bob.as.mutation(api.loans.request, {
    toolId: world.drillId,
    ...june(20, 22),
  });
  await drain(t);
  return { t, ...world, loanId };
}

// ---------------------------------------------------------------------------

describe("what is sent", () => {
  test("a new request posts exactly the minimal payload to the configured URL", async () => {
    const { loanId } = await requested();

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(WEBHOOK_URL);
    expect(sent[0].init.method).toBe("POST");
    // toEqual is exact: one more field anywhere in here fails the test.
    expect(bodyOf(sent[0])).toEqual({
      eventId: `loan:${loanId}:request_created`,
      event: "request_created",
      loanId,
      toolName: "Drill",
      startDate: "2026-06-20",
      endDate: "2026-06-22",
      recipient: { name: "Alice", email: "alice@example.com" },
      actedBy: { role: "borrower", name: "Bob" },
    });
  });

  test("it carries no ids of people, no other email, no token and no secret", async () => {
    const { alice, bob } = await requested();
    const wire = JSON.stringify(sent[0]);

    expect(wire).not.toContain(alice.userId);
    expect(wire).not.toContain(bob.userId);
    // Bob acted; his email is nobody's business here. Only the recipient's is.
    expect(wire).not.toContain("bob@example.com");
    expect(wire).not.toContain("clerk|");
    expect(wire).not.toMatch(/tokenIdentifier|description|condition|trusted/i);
    expect(wire).not.toContain(SECRET);
  });

  test("the request is signed: the receiving side's check accepts it as sent", async () => {
    await requested();
    const { init } = sent[0];

    expect(typeof init.body).toBe("string");
    const headers = new Headers(init.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(
      await verifyRequest({
        secret: SECRET,
        ...WEBHOOK_TARGET,
        rawBody: init.body as string,
        headers,
        nowMs: Date.now(),
      }),
    ).toEqual({ ok: true });
    // And it is not followed to another address if the receiver redirects.
    expect(init.redirect).toBe("manual");
  });

  test("the signature is bound to POST and to the webhook's own path: it is valid nowhere else", async () => {
    await requested();
    const { init } = sent[0];
    const captured = {
      secret: SECRET,
      rawBody: init.body as string,
      headers: new Headers(init.headers),
      nowMs: Date.now(),
    };

    expect(init.method).toBe("POST");
    expect(await verifyRequest({ ...captured, ...WEBHOOK_TARGET })).toEqual({ ok: true });
    // Another workflow's webhook on the same n8n, or another method.
    for (const elsewhere of [
      { method: "POST", path: "/webhook/some-other-workflow" },
      { method: "POST", path: "/webhook-test/lendloop-loan-events" },
      { method: "POST", path: "/automation/reminder-result" },
      { method: "GET", path: WEBHOOK_TARGET.path },
    ]) {
      expect(
        await verifyRequest({ ...captured, ...elsewhere }),
        JSON.stringify(elsewhere),
      ).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
    }
  });
});

describe("who is told: always the party who did not act", () => {
  // Deliveries are independent of each other, so two that are queued close
  // together can arrive in either order. Find a notification by its event
  // (the most recent one of that kind), not by its position.
  const bodyFor = (event: string) => {
    const matching = sent.map(bodyOf).filter((body) => body.event === event);
    expect(matching.length, `no ${event} notification was sent`).toBeGreaterThan(0);
    return matching[matching.length - 1];
  };
  const alice = { name: "Alice", email: "alice@example.com" };
  const bob = { name: "Bob", email: "bob@example.com" };

  test("request created -> the owner", async () => {
    await requested();

    expect(bodyFor("request_created")).toMatchObject({
      event: "request_created",
      recipient: alice,
      actedBy: { role: "borrower", name: "Bob" },
    });
  });

  test("approved -> the borrower", async () => {
    const world = await requested();
    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    await drain(world.t);

    expect(bodyFor("request_approved")).toMatchObject({
      event: "request_approved",
      recipient: bob,
      actedBy: { role: "owner", name: "Alice" },
    });
  });

  test("declined -> the borrower", async () => {
    const world = await requested();
    await world.alice.as.mutation(api.loans.decline, { loanId: world.loanId });
    await drain(world.t);

    expect(bodyFor("request_declined")).toMatchObject({
      event: "request_declined",
      recipient: bob,
      actedBy: { role: "owner", name: "Alice" },
    });
  });

  test("returned -> the borrower", async () => {
    const world = await requested();
    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    vi.setSystemTime(Date.UTC(2026, 5, 20, 12));
    await world.alice.as.mutation(api.loans.markReturned, {
      loanId: world.loanId,
    });
    await drain(world.t);

    expect(bodyFor("loan_returned")).toMatchObject({
      event: "loan_returned",
      recipient: bob,
      actedBy: { role: "owner", name: "Alice" },
    });
  });

  test("cancelled by the borrower (pending, or an approved booking) -> the owner", async () => {
    const pending = await requested();
    await pending.bob.as.mutation(api.loans.cancel, { loanId: pending.loanId });
    await drain(pending.t);
    expect(bodyFor("request_cancelled")).toMatchObject({
      event: "request_cancelled",
      recipient: alice,
      actedBy: { role: "borrower", name: "Bob" },
    });

    const booked = await requested();
    await booked.alice.as.mutation(api.loans.approve, { loanId: booked.loanId });
    await booked.bob.as.mutation(api.loans.cancel, { loanId: booked.loanId });
    await drain(booked.t);
    expect(bodyFor("request_cancelled")).toMatchObject({
      event: "request_cancelled",
      recipient: alice,
      actedBy: { role: "borrower", name: "Bob" },
    });
  });

  test("cancelled by the owner -> the borrower", async () => {
    const world = await requested();
    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    await world.alice.as.mutation(api.loans.cancel, { loanId: world.loanId });
    await drain(world.t);

    expect(bodyFor("request_cancelled")).toMatchObject({
      event: "request_cancelled",
      recipient: bob,
      actedBy: { role: "owner", name: "Alice" },
    });
  });

  test("cancelled because an admin removed the listing -> the borrower, without naming the admin", async () => {
    const world = await requested();
    await world.dana.as.mutation(api.tools.remove, { toolId: world.drillId });
    await drain(world.t);

    // The listing is gone by the time this is sent; its name was captured
    // when the event happened.
    expect(bodyFor("request_cancelled")).toEqual({
      eventId: `loan:${world.loanId}:request_cancelled`,
      event: "request_cancelled",
      loanId: world.loanId,
      toolName: "Drill",
      startDate: "2026-06-20",
      endDate: "2026-06-22",
      recipient: bob,
      actedBy: { role: "admin" },
    });
    expect(JSON.stringify(sent)).not.toContain("Dana");
  });

  test("one event, one notification; a refused action sends nothing", async () => {
    const world = await requested();
    expect(sent).toHaveLength(1);

    // Bob may not approve his own request, and Carol may do nothing at all.
    await expectCode(
      world.bob.as.mutation(api.loans.approve, { loanId: world.loanId }),
      "FORBIDDEN",
    );
    await expectCode(
      world.carol.as.mutation(api.loans.decline, { loanId: world.loanId }),
      "NOT_FOUND",
    );
    await drain(world.t);

    expect(sent).toHaveLength(1);
  });
});

describe("every notification leaves a record", () => {
  test("delivered -> sent, keyed by loan and event", async () => {
    const { t, loanId } = await requested();

    expect(await events(t)).toMatchObject([
      {
        loanId,
        type: "request_created",
        status: "sent",
        idempotencyKey: `loan:${loanId}:request_created`,
        attempts: 1,
      },
    ]);
    const [event] = await events(t);
    expect(event).not.toHaveProperty("reason");
    // Stamped with the server's clock, at the time of delivery.
    expect(event.createdAt).toBeGreaterThanOrEqual(FIXED_NOW);
    expect(event.createdAt).toBeLessThan(FIXED_NOW + 1000);
    expect(event.updatedAt).toBe(event.createdAt);
  });

  test("the record holds no payload: no name, email or tool", async () => {
    const { t } = await requested();

    const stored = JSON.stringify(await events(t));
    expect(stored).not.toMatch(/@|Alice|Bob|Drill/);
  });

  test("recipient has no verified email -> skipped with NO_VERIFIED_EMAIL, and nothing is sent", async () => {
    const t = setup();
    // Olga's email is on her identity but Clerk has not verified it, so
    // users.store did not keep it.
    const olga = t.withIdentity({
      name: "Olga",
      subject: "clerk|Olga",
      email: "olga@example.com",
      emailVerified: false,
    });
    await olga.mutation(api.users.store, {});
    const toolId = await olga.mutation(api.tools.create, {
      name: "Saw",
      category: "garden",
      condition: "good",
      description: "",
    });
    const bob = await signIn(t, "Bob");

    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      ...june(20, 22),
    });
    await drain(t);

    expect(sent).toEqual([]);
    expect(await events(t)).toMatchObject([
      {
        loanId,
        type: "request_created",
        status: "skipped",
        reason: "NO_VERIFIED_EMAIL",
      },
    ]);
    // The request itself went through as usual.
    expect(await statusOf(t, loanId)).toBe("requested");

    // The other direction still works: Bob has a verified email.
    await olga.mutation(api.loans.approve, { loanId });
    await drain(t);
    expect(sent).toHaveLength(1);
    expect(bodyOf(sent[0]).recipient.email).toBe("bob@example.com");
  });
});

describe("a failed notification never undoes the loan action", () => {
  test("n8n unreachable: the approval stands, the event is recorded as failed, and delivery is retried", async () => {
    const world = await requested();
    sent = [];
    respond = () => {
      throw new TypeError("fetch failed");
    };

    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    expect(await statusOf(world.t, world.loanId)).toBe("approved");

    await drain(world.t);

    // Tried MAX_ATTEMPTS times in total, then given up; still approved.
    expect(sent).toHaveLength(MAX_ATTEMPTS);
    expect(await statusOf(world.t, world.loanId)).toBe("approved");
    const approvedEvents = (await events(world.t)).filter(
      (event) => event.type === "request_approved",
    );
    // One record however many attempts were made.
    expect(approvedEvents).toMatchObject([
      { status: "failed", reason: "NETWORK_ERROR", attempts: MAX_ATTEMPTS },
    ]);
  });

  test("retries back off, and each attempt is signed afresh", async () => {
    const world = await requested();
    sent = [];
    const attemptTimes: number[] = [];
    respond = () => {
      attemptTimes.push(Date.now());
      return new Response("busy", { status: 503 });
    };

    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    await drain(world.t);

    const gaps = attemptTimes.slice(1).map((time, i) => time - attemptTimes[i]);
    expect(gaps).toHaveLength(MAX_ATTEMPTS - 1);
    // Each wait is longer than the one before.
    for (let i = 1; i < gaps.length; i++) {
      expect(gaps[i]).toBeGreaterThan(gaps[i - 1]);
    }
    // A retry carries a new timestamp and signature, valid at its own time;
    // re-sending the first one would be stale by the last attempt.
    const timestamps = sent.map((request) =>
      new Headers(request.init.headers).get("x-lendloop-timestamp"),
    );
    expect(new Set(timestamps).size).toBe(MAX_ATTEMPTS);
    for (const [i, request] of sent.entries()) {
      expect(
        await verifyRequest({
          secret: SECRET,
          ...WEBHOOK_TARGET,
          rawBody: request.init.body as string,
          headers: new Headers(request.init.headers),
          nowMs: attemptTimes[i],
        }),
      ).toEqual({ ok: true });
    }
  });

  test("a delivery that succeeds on a later attempt ends as sent, in the same record", async () => {
    const world = await requested();
    sent = [];
    respond = (attempt) =>
      attempt < 3
        ? new Response("bad gateway", { status: 502 })
        : new Response("ok", { status: 200 });

    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    await drain(world.t);

    expect(sent).toHaveLength(3);
    expect(
      (await events(world.t)).filter((e) => e.type === "request_approved"),
    ).toMatchObject([{ status: "sent", attempts: 3 }]);
  });

  test.each([400, 401, 403, 404])(
    "HTTP %i is a permanent failure: recorded, not retried",
    async (status) => {
      const world = await requested();
      sent = [];
      respond = () => new Response("no", { status });

      await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
      await drain(world.t);

      expect(sent).toHaveLength(1);
      expect(
        (await events(world.t)).filter((e) => e.type === "request_approved"),
      ).toMatchObject([{ status: "failed", reason: `HTTP_${status}`, attempts: 1 }]);
      expect(await statusOf(world.t, world.loanId)).toBe("approved");
    },
  );

  test.each([408, 429, 500])("HTTP %i is retried", async (status) => {
    const world = await requested();
    sent = [];
    respond = () => new Response("later", { status });

    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    await drain(world.t);

    expect(sent).toHaveLength(MAX_ATTEMPTS);
  });

  test("a redirect is not followed and counts as a failure", async () => {
    const world = await requested();
    sent = [];
    respond = () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://elsewhere.example/steal" },
      });

    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    await drain(world.t);

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(WEBHOOK_URL);
    expect(
      (await events(world.t)).filter((e) => e.type === "request_approved"),
    ).toMatchObject([{ status: "failed", reason: "HTTP_302" }]);
  });
});

describe("each event has an id the receiver can use to drop duplicates", () => {
  test("it is the same key the event is recorded under", async () => {
    const { t, loanId } = await requested();

    const [event] = await events(t);
    expect(bodyOf(sent[0]).eventId).toBe(event.idempotencyKey);
    expect(event.idempotencyKey).toBe(`loan:${loanId}:request_created`);
  });

  test("every retry of one event carries the same id, inside the signed body", async () => {
    const world = await requested();
    sent = [];
    respond = () => new Response("busy", { status: 503 });

    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    await drain(world.t);

    expect(sent).toHaveLength(MAX_ATTEMPTS);
    const ids = sent.map((request) => bodyOf(request).eventId);
    expect(new Set(ids)).toEqual(
      new Set([`loan:${world.loanId}:request_approved`]),
    );
    // Signed with the body, so it cannot be changed or removed in transit:
    // altering it invalidates the signature.
    const last = sent[sent.length - 1];
    const tampered = (last.init.body as string).replace(
      "request_approved",
      "request_approveX",
    );
    expect(
      await verifyRequest({
        secret: SECRET,
        ...WEBHOOK_TARGET,
        rawBody: tampered,
        headers: new Headers(last.init.headers),
        nowMs: Date.now(),
      }),
    ).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });

  test("different events, and the same event on different loans, have different ids", async () => {
    const world = await requested();
    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    const second = await world.carol.as.mutation(api.loans.request, {
      toolId: world.drillId,
      ...june(25, 26),
    });
    await drain(world.t);

    const ids = sent.map((request) => bodyOf(request).eventId);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(ids).toContain(`loan:${second}:request_created`);
  });
});

describe("configuration fails closed", () => {
  async function requestWith(env: Record<string, string | undefined>) {
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value as string);
    }
    const t = setup();
    const world = await seedWorld(t);
    const loanId = await world.bob.as.mutation(api.loans.request, {
      toolId: world.drillId,
      ...june(20, 22),
    });
    await drain(t);
    return { t, loanId };
  }

  test.each([
    ["no webhook URL", { N8N_WEBHOOK_URL: "" }],
    ["no secret", { N8N_WEBHOOK_SECRET: "" }],
    ["neither", { N8N_WEBHOOK_URL: "", N8N_WEBHOOK_SECRET: "" }],
  ])("%s: skipped as NOT_CONFIGURED, nothing sent, the app works", async (_label, env) => {
    const { t, loanId } = await requestWith(env);

    expect(sent).toEqual([]);
    expect(await events(t)).toMatchObject([
      { status: "skipped", reason: "NOT_CONFIGURED", attempts: 1 },
    ]);
    expect(await statusOf(t, loanId)).toBe("requested");
  });

  test.each([
    ["a secret too short to be one", { N8N_WEBHOOK_SECRET: "secret" }],
    ["a URL that is not a URL", { N8N_WEBHOOK_URL: "n8n" }],
    ["plain http to another machine", { N8N_WEBHOOK_URL: "http://n8n.example.test/webhook/x" }],
    ["a non-http scheme", { N8N_WEBHOOK_URL: "ftp://n8n.example.test/x" }],
    ["a URL with credentials in it", { N8N_WEBHOOK_URL: "https://user:pass@n8n.example.test/x" }],
    // The path is signed, and only a plain path can be (see convex/hmac.ts).
    ["a path that cannot be signed", { N8N_WEBHOOK_URL: "https://n8n.example.test/webhook/a.b" }],
    // A query string would travel unsigned.
    ["a URL with a query string", { N8N_WEBHOOK_URL: "https://n8n.example.test/webhook/x?token=1" }],
  ])("%s: failed as INVALID_CONFIG, nothing sent, not retried", async (_label, env) => {
    const { t } = await requestWith(env);

    expect(sent).toEqual([]);
    expect(await events(t)).toMatchObject([
      { status: "failed", reason: "INVALID_CONFIG", attempts: 1 },
    ]);
  });

  test("plain http is accepted for localhost only (a local n8n without a tunnel)", async () => {
    await requestWith({ N8N_WEBHOOK_URL: "http://localhost:5678/webhook/x" });

    expect(sent).toHaveLength(1);
  });
});

describe("recording is idempotent", () => {
  const record = (
    t: T,
    loanId: Id<"loans">,
    status: "sent" | "failed" | "skipped",
    attempt: number,
    reason?: string,
  ) =>
    t.mutation(internal.automationEvents.record, {
      loanId,
      type: "request_approved",
      idempotencyKey: `loan:${loanId}:request_approved`,
      status,
      attempt,
      reason,
    });

  test("the same key written twice is one record", async () => {
    const { t, loanId } = await requested();

    await record(t, loanId, "sent", 1);
    await record(t, loanId, "sent", 1);

    expect(
      (await events(t)).filter((e) => e.type === "request_approved"),
    ).toHaveLength(1);
  });

  test("a later result updates the record; createdAt stays, updatedAt moves", async () => {
    const { t, loanId } = await requested();

    const approvedEvent = async () =>
      (await events(t)).filter((e) => e.type === "request_approved")[0];

    await record(t, loanId, "failed", 1, "HTTP_503");
    const first = await approvedEvent();
    expect(first).toMatchObject({ status: "failed", reason: "HTTP_503" });

    vi.setSystemTime(FIXED_NOW + 5000);
    await record(t, loanId, "sent", 2);

    const second = await approvedEvent();
    expect(second).toMatchObject({
      _id: first._id,
      status: "sent",
      attempts: 2,
      createdAt: first.createdAt,
    });
    expect(second.updatedAt).toBeGreaterThanOrEqual(FIXED_NOW + 5000);
    expect(second).not.toHaveProperty("reason");
  });

  test("once sent, a stray late failure cannot turn it back into failed", async () => {
    const { t, loanId } = await requested();

    await record(t, loanId, "sent", 1);
    await record(t, loanId, "failed", 2, "NETWORK_ERROR");

    expect(
      (await events(t)).filter((e) => e.type === "request_approved"),
    ).toMatchObject([{ status: "sent", attempts: 1 }]);
  });
});

describe("notifications:ping, the connection test", () => {
  test("sends one signed, clearly fake notification and reports success", async () => {
    const t = setup();

    const result = await t.action(internal.notifications.ping, {});

    expect(result).toEqual({
      ok: true,
      detail: "n8n accepted the signed test notification.",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(WEBHOOK_URL);
    const body = bodyOf(sent[0]);
    expect(body.loanId).toBe("connection-test");
    // A new id every time, so repeating the test is not dropped as a duplicate.
    expect(body.eventId).toMatch(/^connection-test:\d+$/);
    // .invalid is a reserved top-level domain: it can never reach a mailbox.
    expect(body.recipient.email).toBe("tester@lendloop.invalid");
    expect(
      await verifyRequest({
        secret: SECRET,
        ...WEBHOOK_TARGET,
        rawBody: sent[0].init.body as string,
        headers: new Headers(sent[0].init.headers),
        nowMs: Date.now(),
      }),
    ).toEqual({ ok: true });
  });

  test("touches no data: nothing is read from users or loans, nothing is recorded", async () => {
    const t = setup();
    const world = await seedWorld(t);
    await drain(t);
    sent = [];

    await t.action(internal.notifications.ping, {});

    const wire = JSON.stringify(sent);
    expect(wire).not.toMatch(/alice|bob|carol|dana|example\.com/i);
    expect(wire).not.toContain(world.drillId);
    expect(await events(t)).toEqual([]);
  });

  test("explains a rejected signature without retrying", async () => {
    const t = setup();
    respond = () => new Response("no", { status: 401 });

    const result = await t.action(internal.notifications.ping, {});

    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/^HTTP_401\..*secret/);
    expect(sent).toHaveLength(1);
  });

  test("reports missing or unusable configuration and sends nothing", async () => {
    const t = setup();

    vi.stubEnv("N8N_WEBHOOK_URL", "");
    expect(await t.action(internal.notifications.ping, {})).toMatchObject({
      ok: false,
      detail: expect.stringMatching(/^NOT_CONFIGURED/),
    });

    vi.stubEnv("N8N_WEBHOOK_URL", "http://n8n.example.test/webhook/x");
    expect(await t.action(internal.notifications.ping, {})).toMatchObject({
      ok: false,
      detail: expect.stringMatching(/^INVALID_CONFIG/),
    });
    expect(sent).toEqual([]);
  });

  test("never echoes the secret or the URL back", async () => {
    const t = setup();
    respond = () => {
      throw new TypeError("fetch failed");
    };

    const result = await t.action(internal.notifications.ping, {});

    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/^NETWORK_ERROR/);
    expect(result.detail).not.toContain(SECRET);
    expect(result.detail).not.toContain("n8n.example.test");
  });
});
