// n8n -> Convex: the signed HTTP endpoints the overdue-reminder workflow uses.
// Requests are made the way n8n makes them, over HTTP, through the router.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { isSignedHttpAction } from "./functions";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signRequest } from "./hmac";
import http from "./http";
import { expectCode, june, pinClock, seedWorld, setup, signIn } from "./test.setup";

// "Now" starts as 2026-06-15 12:00 UTC.
pinClock();

const CONVEX_HTTP_SECRET = "n8n-to-convex-secret-".padEnd(48, "h");
// The secret of the OTHER direction. It must not open these endpoints.
const N8N_WEBHOOK_SECRET = "convex-to-n8n-secret-".padEnd(48, "w");

beforeEach(() => {
  vi.stubEnv("CONVEX_HTTP_SECRET", CONVEX_HTTP_SECRET);
  vi.stubEnv("N8N_WEBHOOK_SECRET", N8N_WEBHOOK_SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const at = (day: number, hourUtc: number, minute = 0) =>
  vi.setSystemTime(Date.UTC(2026, 5, day, hourUtc, minute));

type T = ReturnType<typeof setup>;
const OVERDUE = "/automation/overdue-loans";
const RESULT = "/automation/reminder-result";

const events = (t: T) =>
  t.run((ctx) => ctx.db.query("automationEvents").collect());
const reminderEvents = async (t: T) =>
  (await events(t)).filter((event) => event.type === "overdue_reminder");

/** A request signed the way the n8n workflow signs it. */
async function signed(
  t: T,
  path: string,
  options: { method?: string; body?: string; secret?: string; signedAtMs?: number } = {},
) {
  const body = options.body ?? "";
  // Every endpoint is a POST, including the one that sends no body.
  const method = options.method ?? "POST";
  const headers = await signRequest(
    options.secret ?? CONVEX_HTTP_SECRET,
    { method, path, rawBody: body },
    options.signedAtMs ?? Date.now(),
  );
  return await t.fetch(path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(method === "GET" ? {} : { body }),
  });
}

const getOverdue = async (t: T) => {
  const response = await signed(t, OVERDUE);
  expect(response.status).toBe(200);
  return await response.json();
};

const postResult = (t: T, body: unknown) =>
  signed(t, RESULT, { body: JSON.stringify(body) });

/**
 * Bob has Alice's drill, approved for June 16-17, and has not returned it.
 * The clock is left on June 20: the loan is overdue.
 */
async function drillOverdue() {
  const t = setup();
  const world = await seedWorld(t);
  const loanId = await world.bob.as.mutation(api.loans.request, {
    toolId: world.drillId,
    ...june(16, 17),
  });
  await world.alice.as.mutation(api.loans.approve, { loanId });
  at(20, 8);
  return { t, ...world, loanId };
}

// ---------------------------------------------------------------------------

describe("every HTTP route is behind the signature check", () => {
  const routes = http.getRoutes();

  test("there are routes, and each handler was built with signedHttpAction", () => {
    expect(routes.length).toBeGreaterThan(0);
    for (const [path, method, handler] of routes) {
      expect(
        isSignedHttpAction(handler),
        `${method} ${path} is not wrapped in signedHttpAction`,
      ).toBe(true);
    }
  });

  test("the routes are exactly the documented ones", () => {
    expect(routes.map(([path, method]) => `${method} ${path}`).sort()).toEqual([
      "POST /automation/overdue-loans",
      "POST /automation/reminder-result",
      "POST /automation/workflow-error",
    ]);
  });
});

describe("a request that is not correctly signed is refused before the handler runs", () => {
  const validBody = (loanId: Id<"loans">) =>
    JSON.stringify({ loanId, reminderDate: "2026-06-20", status: "sent" });

  /** Every way of getting it wrong, for both routes. */
  async function badRequests(t: T, loanId: Id<"loans">) {
    const body = validBody(loanId);
    const good = await signRequest(CONVEX_HTTP_SECRET, { method: "POST", path: RESULT, rawBody: body }, Date.now());
    const goodList = await signRequest(CONVEX_HTTP_SECRET, { method: "POST", path: OVERDUE, rawBody: "" }, Date.now());
    const post = (headers: Record<string, string>, sentBody = body) =>
      t.fetch(RESULT, { method: "POST", headers, body: sentBody });
    const list = (headers: Record<string, string>) =>
      t.fetch(OVERDUE, { method: "POST", headers });

    return {
      "list, no signature headers": () => list({}),
      "list, signature header only": () =>
        list({ [SIGNATURE_HEADER]: goodList[SIGNATURE_HEADER] }),
      "list, timestamp header only": () =>
        list({ [TIMESTAMP_HEADER]: goodList[TIMESTAMP_HEADER] }),
      "list, signed with the other direction's secret": async () =>
        list(await signRequest(N8N_WEBHOOK_SECRET, { method: "POST", path: OVERDUE, rawBody: "" }, Date.now())),
      "list, six minutes old": async () =>
        list(await signRequest(CONVEX_HTTP_SECRET, { method: "POST", path: OVERDUE, rawBody: "" }, Date.now() - 6 * 60_000)),
      "list, ten minutes in the future": async () =>
        list(await signRequest(CONVEX_HTTP_SECRET, { method: "POST", path: OVERDUE, rawBody: "" }, Date.now() + 10 * 60_000)),
      "list, a result's signature reused": () => list(good),
      "result, no signature headers": () => post({}),
      "result, signed with the other direction's secret": async () =>
        post(await signRequest(N8N_WEBHOOK_SECRET, { method: "POST", path: RESULT, rawBody: body }, Date.now())),
      "result, body changed after signing": () =>
        post(good, body.replace('"sent"', '"failed"')),
      "result, six minutes old": async () =>
        post(await signRequest(CONVEX_HTTP_SECRET, { method: "POST", path: RESULT, rawBody: body }, Date.now() - 6 * 60_000)),
      "result, fresh timestamp on an old signature": async () => {
        const old = await signRequest(CONVEX_HTTP_SECRET, { method: "POST", path: RESULT, rawBody: body }, Date.now() - 3_600_000);
        return post({ ...old, [TIMESTAMP_HEADER]: good[TIMESTAMP_HEADER] });
      },
      "result, a garbage signature": () =>
        post({ ...good, [SIGNATURE_HEADER]: "f".repeat(64) }),
    };
  }

  test("each one gets the same 401 and nothing is read out or written", async () => {
    const { t, loanId } = await drillOverdue();
    const answers = new Set<string>();

    for (const [label, send] of Object.entries(await badRequests(t, loanId))) {
      const response = await send();
      expect(response.status, label).toBe(401);
      const text = await response.text();
      answers.add(text);
      // No loan data in a refusal.
      expect(text, label).not.toMatch(/Drill|Bob|bob@|loanId/);
    }

    // One answer for all of them: a forger is not told which check failed.
    expect([...answers]).toEqual(['{"error":"unauthorized"}']);
    // Neither handler ran: no reminder was recorded.
    expect(await reminderEvents(t)).toEqual([]);
  });

  test("a valid signature replayed to another endpoint is refused: it is bound to the method and the path", async () => {
    const { t, loanId } = await drillOverdue();
    await t.finishAllScheduledFunctions(() => {});
    const ERROR = "/automation/workflow-error";
    const body = validBody(loanId);
    const send = (path: string, headers: Record<string, string>, sentBody: string) =>
      t.fetch(path, {
        method: "POST",
        headers,
        ...(sentBody === "" ? {} : { body: sentBody }),
      });
    const refused = async (response: Response, label: string) => {
      expect(response.status, label).toBe(401);
      expect(await response.text(), label).toBe('{"error":"unauthorized"}');
    };

    // A genuine, fresh request for the reminder-result endpoint is accepted
    // there...
    const forResult = await signRequest(
      CONVEX_HTTP_SECRET,
      { method: "POST", path: RESULT, rawBody: body },
      Date.now(),
    );
    expect((await send(RESULT, forResult, body)).status).toBe(200);
    // ...and nowhere else, byte for byte.
    await refused(await send(ERROR, forResult, body), "result -> workflow-error");
    await refused(await send(OVERDUE, forResult, body), "result -> overdue-loans");

    // The list request has no body at all; it is bound just the same.
    const forList = await signRequest(
      CONVEX_HTTP_SECRET,
      { method: "POST", path: OVERDUE, rawBody: "" },
      Date.now(),
    );
    await refused(await send(RESULT, forList, ""), "list -> reminder-result");
    await refused(await send(ERROR, forList, ""), "list -> workflow-error");

    // And the other way round: something signed for the error endpoint
    // cannot be presented as a reminder result, even with a body that
    // endpoint would accept.
    const forError = await signRequest(
      CONVEX_HTTP_SECRET,
      { method: "POST", path: ERROR, rawBody: body },
      Date.now(),
    );
    await refused(await send(RESULT, forError, body), "workflow-error -> result");

    // Only the one genuine request left a trace.
    const recorded = await events(t);
    expect(recorded.filter((e) => e.type === "overdue_reminder")).toHaveLength(1);
    expect(recorded.filter((e) => e.type === "workflow_error")).toEqual([]);
  });

  test("a signature made the old way, over timestamp and body only, is refused", async () => {
    const { t, loanId } = await drillOverdue();
    const body = validBody(loanId);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const oldStyle = createHmac("sha256", CONVEX_HTTP_SECRET)
      .update(`${timestamp}.${body}`)
      .digest("hex");

    const response = await t.fetch(RESULT, {
      method: "POST",
      headers: { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: oldStyle },
      body,
    });

    expect(response.status).toBe(401);
    expect(await reminderEvents(t)).toEqual([]);
  });

  test("a query string is refused: nothing unsigned rides along with a signed request", async () => {
    const { t, loanId } = await drillOverdue();
    const body = validBody(loanId);
    // The path is right and so is the signature; the extra part is not
    // covered by it, and no endpoint takes one.
    const headers = await signRequest(
      CONVEX_HTTP_SECRET,
      { method: "POST", path: RESULT, rawBody: body },
      Date.now(),
    );

    for (const extra of ["?status=failed", "?", "?loanId=x&reminderDate=y"]) {
      const response = await t.fetch(RESULT + extra, { method: "POST", headers, body });
      expect(response.status, extra).toBe(401);
    }
    expect(await reminderEvents(t)).toEqual([]);
  });

  test("with no secret configured on the deployment, nothing gets in", async () => {
    const { t, loanId } = await drillOverdue();

    for (const unset of ["", "short"]) {
      vi.stubEnv("CONVEX_HTTP_SECRET", unset);
      // Signed correctly with the real secret, which the deployment lacks...
      expect((await signed(t, OVERDUE)).status).toBe(401);
      expect(
        (await signed(t, RESULT, { body: validBody(loanId) })).status,
      ).toBe(401);
      // ...and "signed" with the same empty or weak value it has.
      const weak = await signRequest(unset.padEnd(32, "x"), { method: "POST", path: OVERDUE, rawBody: "" }, Date.now(),
      );
      expect(
        (await t.fetch(OVERDUE, { method: "POST", headers: weak })).status,
      ).toBe(401);
    }
    expect(await reminderEvents(t)).toEqual([]);
  });

  test("a correctly signed request is let through", async () => {
    const { t, loanId } = await drillOverdue();

    expect((await signed(t, OVERDUE)).status).toBe(200);
    expect((await signed(t, RESULT, { body: validBody(loanId) })).status).toBe(200);
  });

  test("an oversized body is refused whatever its signature", async () => {
    const { t } = await drillOverdue();
    const huge = JSON.stringify({ padding: "x".repeat(70_000) });

    const response = await signed(t, RESULT, { body: huge });

    expect(response.status).toBe(413);
    expect(await reminderEvents(t)).toEqual([]);
  });

  test("the app's signed-in users cannot use these: there is no session involved", async () => {
    const { alice, dana } = await drillOverdue();

    // An owner's or an admin's identity is not a signature.
    for (const person of [alice, dana]) {
      const response = await person.as.fetch(OVERDUE, { method: "POST" });
      expect(response.status).toBe(401);
    }
  });
});

describe("POST /automation/overdue-loans", () => {
  /** Alice lent her drill to Nora, who has no verified email; it is overdue. */
  async function noraOverdue() {
    const t = setup();
    const alice = await signIn(t, "Alice");
    const drillId = await alice.as.mutation(api.tools.create, {
      name: "Drill",
      category: "power_tools",
      condition: "good",
      description: "",
    });
    const nora = t.withIdentity({
      name: "Nora",
      subject: "clerk|Nora",
      email: "nora@example.com",
      emailVerified: false,
    });
    await nora.mutation(api.users.store, {});
    const loanId = await nora.mutation(api.loans.request, {
      toolId: drillId,
      ...june(16, 17),
    });
    await alice.as.mutation(api.loans.approve, { loanId });
    at(20, 8);
    return { t, loanId };
  }

  test("it writes (it records who could not be reminded), so it is not a GET: a signed GET finds no endpoint and writes nothing", async () => {
    const { t } = await noraOverdue();

    // Correctly signed, so this is not the signature check refusing it.
    const response = await signed(t, OVERDUE, { method: "GET" });

    expect(response.status).toBe(404);
    // (The 404 text names the path, so "loans" alone would match.)
    expect(await response.text()).not.toMatch(/reminderDate|"loans"|Nora|nora@/);
    expect(await reminderEvents(t)).toEqual([]);
    // The same request as a POST is the one that does the work.
    expect((await signed(t, OVERDUE)).status).toBe(200);
    expect(await reminderEvents(t)).toHaveLength(1);
  });

  test("no other method reaches it either", async () => {
    const { t } = await noraOverdue();

    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const response = await signed(t, OVERDUE, { method });
      expect(response.status, method).toBe(404);
    }
    expect(await reminderEvents(t)).toEqual([]);
  });

  test("it takes no input: a signed request with a body is refused, lists nothing and writes nothing", async () => {
    const { t } = await noraOverdue();

    for (const body of ["{}", '{"reminderDate":"2026-01-01"}', "null", " "]) {
      const response = await signed(t, OVERDUE, { body });
      expect(response.status, body).toBe(400);
      expect(await response.text(), body).toBe('{"error":"invalid request"}');
    }
    expect(await reminderEvents(t)).toEqual([]);
  });

  test("returns each overdue loan with exactly the fields a reminder needs", async () => {
    const { t, loanId } = await drillOverdue();

    // toEqual is exact: one more field anywhere fails this test.
    expect(await getOverdue(t)).toEqual({
      reminderDate: "2026-06-20",
      loans: [
        {
          loanId,
          toolName: "Drill",
          endDate: "2026-06-17",
          borrower: { name: "Bob", email: "bob@example.com" },
          ownerName: "Alice",
        },
      ],
    });
  });

  test("carries no user ids, no owner email and nothing else about the people", async () => {
    const { t, alice, bob } = await drillOverdue();

    const wire = JSON.stringify(await getOverdue(t));

    expect(wire).not.toContain(alice.userId);
    expect(wire).not.toContain(bob.userId);
    expect(wire).not.toContain("alice@example.com");
    expect(wire).not.toMatch(/clerk\||tokenIdentifier|role|trusted|description/i);
  });

  test("overdue means the end date is over in every time zone, as everywhere else in the app", async () => {
    const { t } = await drillOverdue();

    at(17, 23, 59); // Bob's last day
    expect((await getOverdue(t)).loans).toEqual([]);
    at(18, 11, 59); // still June 17 in UTC-12
    expect((await getOverdue(t)).loans).toEqual([]);
    at(18, 12, 0); // over everywhere
    expect((await getOverdue(t)).loans).toHaveLength(1);
  });

  test("lists only approved loans: not pending, declined, cancelled or returned ones", async () => {
    const t = setup();
    const { alice, bob, carol, drillId } = await seedWorld(t);
    const tool = (name: string) =>
      alice.as.mutation(api.tools.create, {
        name,
        category: "other",
        condition: "good",
        description: "",
      });
    const ask = (who: typeof bob, toolId: Id<"tools">) =>
      who.as.mutation(api.loans.request, { toolId, ...june(16, 17) });

    const pending = await ask(bob, drillId);
    const declined = await ask(bob, await tool("Saw"));
    await alice.as.mutation(api.loans.decline, { loanId: declined });
    const cancelled = await ask(bob, await tool("Rake"));
    await bob.as.mutation(api.loans.cancel, { loanId: cancelled });
    const returned = await ask(carol, await tool("Tent"));
    await alice.as.mutation(api.loans.approve, { loanId: returned });
    at(16, 12);
    await alice.as.mutation(api.loans.markReturned, { loanId: returned });
    const stillOut = await ask(carol, await tool("Ladder"));
    await alice.as.mutation(api.loans.approve, { loanId: stillOut });

    at(20, 8);
    const { loans } = await getOverdue(t);

    expect(loans.map((loan: { loanId: string }) => loan.loanId)).toEqual([stillOut]);
    expect(pending).not.toBe(stillOut);
  });

  test("a borrower with no verified email is not listed; that is recorded as skipped, once", async () => {
    const t = setup();
    const alice = await signIn(t, "Alice");
    const drillId = await alice.as.mutation(api.tools.create, {
      name: "Drill",
      category: "power_tools",
      condition: "good",
      description: "",
    });
    const nora = t.withIdentity({
      name: "Nora",
      subject: "clerk|Nora",
      email: "nora@example.com",
      emailVerified: false,
    });
    await nora.mutation(api.users.store, {});
    const loanId = await nora.mutation(api.loans.request, {
      toolId: drillId,
      ...june(16, 17),
    });
    await alice.as.mutation(api.loans.approve, { loanId });
    at(20, 8);

    const first = await getOverdue(t);
    await getOverdue(t); // the workflow runs again the same day

    expect(first.loans).toEqual([]);
    expect(JSON.stringify(first)).not.toContain("nora@example.com");
    expect(await reminderEvents(t)).toMatchObject([
      {
        loanId,
        status: "skipped",
        reason: "NO_VERIFIED_EMAIL",
        idempotencyKey: `reminder:${loanId}:2026-06-20`,
      },
    ]);
  });

  test("a loan already reminded today is not listed again; tomorrow it is", async () => {
    const { t, loanId } = await drillOverdue();
    expect((await getOverdue(t)).loans).toHaveLength(1);

    await postResult(t, { loanId, reminderDate: "2026-06-20", status: "sent" });

    // A second run of the workflow the same day sends nothing twice.
    expect((await getOverdue(t)).loans).toEqual([]);

    at(21, 8);
    expect(await getOverdue(t)).toMatchObject({
      reminderDate: "2026-06-21",
      loans: [{ loanId }],
    });
  });

  test("a reminder that failed today is listed again, so a later run can retry it", async () => {
    const { t, loanId } = await drillOverdue();

    await postResult(t, {
      loanId,
      reminderDate: "2026-06-20",
      status: "failed",
      reason: "EMAIL_SEND_FAILED",
    });

    expect((await getOverdue(t)).loans).toHaveLength(1);
  });

  test("returning the tool takes the loan off the list", async () => {
    const { t, alice, loanId } = await drillOverdue();

    await alice.as.mutation(api.loans.markReturned, { loanId });

    expect((await getOverdue(t)).loans).toEqual([]);
  });
});

describe("POST /automation/reminder-result", () => {
  test("records the reminder as an automation event for that loan and day", async () => {
    const { t, loanId } = await drillOverdue();

    const response = await postResult(t, {
      loanId,
      reminderDate: "2026-06-20",
      status: "sent",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const recorded = await reminderEvents(t);
    expect(recorded).toMatchObject([
      {
        loanId,
        type: "overdue_reminder",
        status: "sent",
        idempotencyKey: `reminder:${loanId}:2026-06-20`,
      },
    ]);
    expect(recorded[0]).not.toHaveProperty("reason");
  });

  test("is idempotent: the same result sent twice creates one record", async () => {
    const { t, loanId } = await drillOverdue();
    const result = { loanId, reminderDate: "2026-06-20", status: "sent" };

    expect((await postResult(t, result)).status).toBe(200);
    // n8n did not see our answer and retries.
    expect((await postResult(t, result)).status).toBe(200);
    expect((await postResult(t, result)).status).toBe(200);

    expect(await reminderEvents(t)).toHaveLength(1);
  });

  test("the same body replayed byte for byte also creates no second record", async () => {
    const { t, loanId } = await drillOverdue();
    const body = JSON.stringify({ loanId, reminderDate: "2026-06-20", status: "sent" });
    const headers = await signRequest(CONVEX_HTTP_SECRET, { method: "POST", path: RESULT, rawBody: body }, Date.now());
    const replay = () => t.fetch(RESULT, { method: "POST", headers, body });

    expect((await replay()).status).toBe(200);
    expect((await replay()).status).toBe(200);

    expect(await reminderEvents(t)).toHaveLength(1);
  });

  test("failed then sent on the same day is one record that ends as sent, and stays sent", async () => {
    const { t, loanId } = await drillOverdue();
    const base = { loanId, reminderDate: "2026-06-20" };

    await postResult(t, { ...base, status: "failed", reason: "EMAIL_SEND_FAILED" });
    expect(await reminderEvents(t)).toMatchObject([
      { status: "failed", reason: "EMAIL_SEND_FAILED" },
    ]);

    await postResult(t, { ...base, status: "sent" });
    await postResult(t, { ...base, status: "failed", reason: "EMAIL_SEND_FAILED" });

    const recorded = await reminderEvents(t);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].status).toBe("sent");
    expect(recorded[0]).not.toHaveProperty("reason");
  });

  test("another day is another record", async () => {
    const { t, loanId } = await drillOverdue();

    await postResult(t, { loanId, reminderDate: "2026-06-20", status: "sent" });
    at(21, 8);
    await postResult(t, { loanId, reminderDate: "2026-06-21", status: "sent" });

    expect(
      (await reminderEvents(t)).map((event) => event.idempotencyKey).sort(),
    ).toEqual([
      `reminder:${loanId}:2026-06-20`,
      `reminder:${loanId}:2026-06-21`,
    ]);
  });

  test("signed but invalid results are refused and record nothing", async () => {
    const { t, alice, bob, drillId, loanId } = await drillOverdue();
    const good = { loanId, reminderDate: "2026-06-20", status: "sent" };
    // A loan id that was real and is gone. (On another tool: the overdue
    // drill cannot be requested.)
    const ladderId = await alice.as.mutation(api.tools.create, {
      name: "Ladder",
      category: "other",
      condition: "good",
      description: "",
    });
    const gone = await bob.as.mutation(api.loans.request, {
      toolId: ladderId,
      ...june(27, 28),
    });
    await t.run((ctx) => ctx.db.delete("loans", gone));

    const cases: [string, number, unknown][] = [
      ["a loan that does not exist", 404, { ...good, loanId: gone }],
      ["an id from another table", 404, { ...good, loanId: drillId }],
      ["something that is not an id", 404, { ...good, loanId: "nope" }],
      ["a date that does not exist", 400, { ...good, reminderDate: "2026-06-31" }],
      ["a date in another format", 400, { ...good, reminderDate: "20/06/2026" }],
      ["a date long past", 400, { ...good, reminderDate: "2026-06-10" }],
      ["a date in the future", 400, { ...good, reminderDate: "2026-06-25" }],
      ["a status n8n may not report", 400, { ...good, status: "skipped" }],
      ["an unknown status", 400, { ...good, status: "delivered" }],
      ["a free-text reason", 400, { ...good, status: "failed", reason: "bob@example.com bounced" }],
      ["a reason on a success", 400, { ...good, reason: "EMAIL_SEND_FAILED" }],
      ["a failure with no reason", 400, { ...good, status: "failed" }],
      ["an extra field", 400, { ...good, type: "request_approved" }],
      ["a missing field", 400, { loanId, status: "sent" }],
      ["a wrong type", 400, { ...good, loanId: 42 }],
      ["an array", 400, [good]],
      ["null", 400, null],
    ];
    for (const [label, expected, body] of cases) {
      const response = await postResult(t, body);
      expect(response.status, label).toBe(expected);
    }
    // Not JSON at all (still correctly signed).
    expect((await signed(t, RESULT, { body: "not json" })).status).toBe(400);

    expect(await reminderEvents(t)).toEqual([]);
  });

  test("it can only write reminder events: it cannot forge or overwrite a notification record", async () => {
    const { t, loanId } = await drillOverdue();
    // Let the notifications queued by the request and the approval finish, so
    // the "before" picture is complete.
    await t.finishAllScheduledFunctions(() => {});
    const before = (await events(t)).filter((e) => e.type !== "overdue_reminder");
    expect(before.length).toBeGreaterThan(0);

    await postResult(t, { loanId, reminderDate: "2026-06-20", status: "sent" });

    const after = (await events(t)).filter((e) => e.type !== "overdue_reminder");
    expect(after).toEqual(before);
    // And the key namespace differs from the notifications' ("loan:...").
    expect((await reminderEvents(t))[0].idempotencyKey).toMatch(/^reminder:/);
  });
});

describe("POST /automation/workflow-error", () => {
  const ERROR = "/automation/workflow-error";
  const report = {
    workflowId: "lendloopRequestNotif1",
    workflowName: "LendLoop 1: Request notification",
    executionId: "41",
    node: "Send email",
  };
  const postError = (t: T, body: unknown) =>
    signed(t, ERROR, { body: JSON.stringify(body) });
  const errorEvents = async (t: T) =>
    (await events(t)).filter((event) => event.type === "workflow_error");

  test("records a failed n8n run as a failed automation event, so it is visible in the app", async () => {
    const t = setup();

    const response = await postError(t, report);

    expect(response.status).toBe(200);
    const recorded = await errorEvents(t);
    expect(recorded).toMatchObject([
      {
        type: "workflow_error",
        status: "failed",
        reason: "WORKFLOW_ERROR",
        detail: "LendLoop 1: Request notification · Send email · execution 41",
        idempotencyKey: "error:lendloopRequestNotif1:41",
        attempts: 1,
      },
    ]);
    // A failed run is not about one particular loan.
    expect(recorded[0]).not.toHaveProperty("loanId");
  });

  test("is idempotent: the error workflow retrying its report creates one record", async () => {
    const t = setup();

    await postError(t, report);
    await postError(t, report);
    await postError(t, report);

    expect(await errorEvents(t)).toHaveLength(1);
  });

  test("another execution, or another workflow, is another record", async () => {
    const t = setup();

    await postError(t, report);
    await postError(t, { ...report, executionId: "42" });
    await postError(t, {
      ...report,
      workflowId: "lendloopOverdueRemind1",
      workflowName: "LendLoop 2: Overdue reminders",
      node: "Fetch overdue loans",
    });

    expect(
      (await errorEvents(t)).map((event) => event.idempotencyKey).sort(),
    ).toEqual([
      "error:lendloopOverdueRemind1:41",
      "error:lendloopRequestNotif1:41",
      "error:lendloopRequestNotif1:42",
    ]);
  });

  test("an unsigned or wrongly signed report is refused and records nothing", async () => {
    const t = setup();
    const body = JSON.stringify(report);

    const unsigned = await t.fetch(ERROR, { method: "POST", body });
    const otherSecret = await signed(t, ERROR, { body, secret: N8N_WEBHOOK_SECRET });
    const stale = await signed(t, ERROR, { body, signedAtMs: Date.now() - 6 * 60_000 });

    for (const response of [unsigned, otherSecret, stale]) {
      expect(response.status).toBe(401);
      expect(await response.text()).toBe('{"error":"unauthorized"}');
    }
    expect(await errorEvents(t)).toEqual([]);
  });

  test("signed but malformed reports are refused: no free text gets into the log", async () => {
    const t = setup();

    const cases: [string, unknown][] = [
      ["a missing field", { workflowId: "w", workflowName: "W", executionId: "1" }],
      ["an extra field", { ...report, message: "bob@example.com rejected" }],
      ["an error message smuggled in as the node name", { ...report, node: "550 mailbox <bob@example.com> unavailable" }],
      ["a workflow id with a separator in it", { ...report, workflowId: "a:b" }],
      ["an execution id with a separator in it", { ...report, executionId: "1:2" }],
      ["an over-long name", { ...report, workflowName: "x".repeat(101) }],
      ["an empty id", { ...report, executionId: "" }],
      ["a wrong type", { ...report, executionId: 41 }],
      ["markup in a name", { ...report, workflowName: "<img src=x onerror=alert(1)>" }],
      ["an array", [report]],
    ];
    for (const [label, body] of cases) {
      const response = await postError(t, body);
      expect(response.status, label).toBe(400);
    }
    expect((await signed(t, ERROR, { body: "not json" })).status).toBe(400);

    expect(await errorEvents(t)).toEqual([]);
  });

  test("a report may name the notification the run was handling; it is then linked to that loan", async () => {
    const { t, loanId } = await drillOverdue();
    await t.finishAllScheduledFunctions(() => {});

    const response = await postError(t, {
      ...report,
      eventId: `loan:${loanId}:request_approved`,
    });

    expect(response.status).toBe(200);
    expect(await errorEvents(t)).toMatchObject([
      { loanId, relatedKey: `loan:${loanId}:request_approved` },
    ]);
  });

  test("an event id that is not exactly a notification's id is refused with 400", async () => {
    const { t, loanId } = await drillOverdue();
    await t.finishAllScheduledFunctions(() => {});

    const cases: [string, unknown][] = [
      ["a reminder's key", `reminder:${loanId}:2026-06-20`],
      ["another run's key", "error:lendloopRequestNotif1:41"],
      ["an event that is not a notification", `loan:${loanId}:workflow_error`],
      ["an error message", "550 mailbox <bob@example.com> unavailable"],
      ["an empty string", ""],
      ["a wrong type", 41],
      ["an object", { loanId }],
    ];
    for (const [label, eventId] of cases) {
      const response = await postError(t, { ...report, eventId });
      expect(response.status, label).toBe(400);
      expect(await response.text(), label).toBe('{"error":"invalid request"}');
    }

    expect(await errorEvents(t)).toEqual([]);
  });

  test("it can only write workflow-error records: it cannot touch a loan's notification or reminder records", async () => {
    const { t, loanId } = await drillOverdue();
    await t.finishAllScheduledFunctions(() => {});
    await postResult(t, { loanId, reminderDate: "2026-06-20", status: "sent" });
    const before = (await events(t)).filter((e) => e.type !== "workflow_error");

    // Ids shaped like the other records' keys cannot be expressed: ":" is
    // not allowed in either id, and the "error:" prefix is added by the server.
    expect(
      (await postError(t, { ...report, workflowId: `reminder:${loanId}`, executionId: "2026-06-20" })).status,
    ).toBe(400);
    await postError(t, report);

    const after = (await events(t)).filter((e) => e.type !== "workflow_error");
    expect(after).toEqual(before);
    expect((await errorEvents(t))[0].idempotencyKey).toMatch(/^error:/);
  });
});

describe("the internal functions behind the endpoints are not callable by clients", () => {
  test("they are not on the public API", async () => {
    const t = setup();
    const { bob } = await seedWorld(t);

    // @ts-expect-error reminders is internal only.
    void api.reminders;
    // Public mutations still require what they always did.
    await expectCode(
      t.mutation(api.loans.markRequestsSeen, {}),
      "UNAUTHENTICATED",
    );
    expect(bob.userId).toBeDefined();
  });
});
