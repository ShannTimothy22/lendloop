// What happens AFTER something failed.
//
//   - A message that failed and was then delivered says so ("delivered on
//     retry") instead of looking like either a clean send or an open problem.
//   - A failed n8n run can name the notification it was handling. It is then
//     linked to that loan, and counts as settled once the notification went
//     out after all.
//   - The admin's list puts what still needs attention first and everything
//     else under history.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { FIXED_NOW, expectCode, june, seedWorld, setup } from "./test.setup";

const SECRET = "test-webhook-secret-".padEnd(48, "s");
/** How many requests the fake n8n has had, and what it answers to each. */
let calls: number;
let respond: (call: number) => Response;

const ok = () => new Response("ok", { status: 200 });
const unavailable = () => new Response("later", { status: 503 });
/** n8n is down for the next `count` requests, then works again. */
function failNext(count: number) {
  calls = 0;
  respond = (call) => (call <= count ? unavailable() : ok());
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_NOW);
  vi.stubEnv("N8N_WEBHOOK_URL", "https://n8n.example.test/webhook/x");
  vi.stubEnv("N8N_WEBHOOK_SECRET", SECRET);
  calls = 0;
  respond = ok;
  vi.stubGlobal("fetch", vi.fn(async () => respond(++calls)));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type T = ReturnType<typeof setup>;
type Person = { as: ReturnType<T["withIdentity"]> };
const drain = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
const at = (day: number, hourUtc: number, minute = 0) =>
  vi.setSystemTime(Date.UTC(2026, 5, day, hourUtc, minute));

const events = (t: T) =>
  t.run((ctx) => ctx.db.query("automationEvents").collect());
const eventsOfType = async (t: T, type: string) =>
  (await events(t)).filter((event) => event.type === type);

const borrowerSees = async (who: Person) =>
  (await who.as.query(api.loans.myRequests, {}))[0].activity;
const ownerSees = async (who: Person) =>
  (await who.as.query(api.loans.incoming, {}))[0].activity;
const adminSees = async (who: Person) =>
  (await who.as.query(api.loans.listAll, {}))[0].activity;
const problemsFor = (who: Person) =>
  who.as.query(api.automationEvents.recentEvents, {});

/** Bob asked for Alice's drill (June 16-17); the "new request" email is out. */
async function requested() {
  const t = setup();
  const world = await seedWorld(t);
  const loanId = await world.bob.as.mutation(api.loans.request, {
    toolId: world.drillId,
    ...june(16, 17),
  });
  await drain(t);
  return { t, ...world, loanId };
}

/** The approval email fails once, then goes out on the retry. */
async function approvedOnRetry() {
  const world = await requested();
  failNext(1);
  await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
  await drain(world.t);
  return world;
}

/** A failed run of workflow 1, as the error workflow reports it. */
const failedRun = (t: T, executionId: string, eventId?: string) =>
  t.mutation(internal.automationEvents.recordWorkflowError, {
    workflowId: "lendloopRequestNotif1",
    workflowName: "LendLoop 1: Request notification",
    executionId,
    node: "Email could not be sent",
    ...(eventId === undefined ? {} : { eventId }),
  });

const remind = (
  t: T,
  loanId: Id<"loans">,
  reminderDate: string,
  status: "sent" | "failed",
) =>
  t.mutation(internal.reminders.recordResult, {
    loanId,
    reminderDate,
    status,
    reason: status === "failed" ? "EMAIL_SEND_FAILED" : undefined,
  });

// ---------------------------------------------------------------------------

describe("a message that failed and was then delivered says so", () => {
  test("failed once, delivered on the second attempt: one record, sent, marked as delivered on retry", async () => {
    const { t } = await approvedOnRetry();

    const [approval, ...others] = await eventsOfType(t, "request_approved");

    expect(others).toEqual([]);
    expect(approval).toMatchObject({
      status: "sent",
      attempts: 2,
      deliveredOnRetry: true,
    });
    // The reason of the failed attempt is not kept on a delivered message.
    expect(approval).not.toHaveProperty("reason");
  });

  test("a message delivered first time carries no such mark", async () => {
    const { t } = await requested();

    const [created] = await eventsOfType(t, "request_created");

    expect(created.status).toBe("sent");
    expect(created).not.toHaveProperty("deliveredOnRetry");
  });

  test("while every attempt fails, nothing claims a delivery", async () => {
    const world = await requested();
    failNext(99);

    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });
    await drain(world.t);

    const [approval] = await eventsOfType(world.t, "request_approved");
    expect(approval).toMatchObject({ status: "failed", reason: "HTTP_503" });
    expect(approval).not.toHaveProperty("deliveredOnRetry");
  });

  test("the recipient and the admin see it on the loan; the item gains one field and nothing else", async () => {
    const { bob, dana } = await approvedOnRetry();

    const [forBob] = await borrowerSees(bob);

    expect(forBob).toMatchObject({
      type: "request_approved",
      status: "sent",
      deliveredOnRetry: true,
    });
    expect(Object.keys(forBob).sort()).toEqual([
      "at",
      "deliveredOnRetry",
      "status",
      "type",
    ]);
    expect((await adminSees(dana))[0]).toMatchObject({
      type: "request_approved",
      deliveredOnRetry: true,
    });
  });

  test("the other party still sees only their own events", async () => {
    const { alice } = await approvedOnRetry();

    // Alice got the "new request" email first time. The approval notice was
    // for Bob, so its retry is not hers to see.
    const forAlice = await ownerSees(alice);
    expect(forAlice.map((item) => item.type)).toEqual(["request_created"]);
    expect(forAlice[0]).not.toHaveProperty("deliveredOnRetry");
  });

  test("a reminder that failed and went out on a second run the same day is marked too", async () => {
    const { t, alice, bob, loanId } = await approvedOnRetry();
    at(20, 8);
    await remind(t, loanId, "2026-06-20", "failed");
    at(20, 9);

    await remind(t, loanId, "2026-06-20", "sent");

    const reminders = await eventsOfType(t, "overdue_reminder");
    expect(reminders).toMatchObject([{ status: "sent", deliveredOnRetry: true }]);
    expect(reminders[0]).not.toHaveProperty("reason");
    expect((await borrowerSees(bob))[0]).toMatchObject({
      type: "overdue_reminder",
      deliveredOnRetry: true,
    });
    // The owner is told the reminder went out, and that it took a retry.
    expect((await ownerSees(alice))[0]).toMatchObject({
      type: "overdue_reminder",
      status: "sent",
      deliveredOnRetry: true,
    });
  });

  test("skipped and then sent is a plain send: nothing had failed", async () => {
    const { t, loanId } = await requested();
    const key = `reminder:${loanId}:2026-06-15`;
    const write = (status: "skipped" | "sent") =>
      t.mutation(internal.automationEvents.record, {
        loanId,
        type: "overdue_reminder",
        idempotencyKey: key,
        recipient: "borrower",
        status,
        reason: status === "skipped" ? "NO_VERIFIED_EMAIL" : undefined,
        attempt: 1,
      });

    await write("skipped");
    await write("sent");

    const [reminder] = await eventsOfType(t, "overdue_reminder");
    expect(reminder.status).toBe("sent");
    expect(reminder).not.toHaveProperty("deliveredOnRetry");
  });

  test("a stray late failure report cannot undo it", async () => {
    const { t, loanId } = await approvedOnRetry();
    const before = await eventsOfType(t, "request_approved");

    await t.mutation(internal.automationEvents.record, {
      loanId,
      type: "request_approved",
      idempotencyKey: `loan:${loanId}:request_approved`,
      recipient: "borrower",
      status: "failed",
      reason: "HTTP_503",
      attempt: 1,
    });

    expect(await eventsOfType(t, "request_approved")).toEqual(before);
  });
});

// ---------------------------------------------------------------------------

describe("a failed n8n run that names its event is linked to that loan", () => {
  test("the record points at the loan and at the notification's own key, both built by the server", async () => {
    const { t, loanId } = await requested();

    await failedRun(t, "41", `loan:${loanId}:request_created`);

    expect(await eventsOfType(t, "workflow_error")).toMatchObject([
      {
        status: "failed",
        loanId,
        relatedKey: `loan:${loanId}:request_created`,
        idempotencyKey: "error:lendloopRequestNotif1:41",
      },
    ]);
  });

  test("the admin's list says which loan: the tool and the dates", async () => {
    const { t, dana, loanId } = await requested();
    failNext(99);
    await failedRun(t, "41", `loan:${loanId}:request_created`);
    await failedRun(t, "42");

    const [unlinked, linked] = await problemsFor(dana);

    expect(linked).toMatchObject({
      type: "workflow_error",
      toolName: "Drill",
      dates: june(16, 17),
    });
    // A run that named no event still belongs to no loan.
    expect(unlinked).toMatchObject({ toolName: null, dates: null });
  });

  test("without an event id nothing changes: the run belongs to no loan", async () => {
    const { t } = await requested();

    await failedRun(t, "41");

    const [run] = await eventsOfType(t, "workflow_error");
    expect(run).not.toHaveProperty("loanId");
    expect(run).not.toHaveProperty("relatedKey");
  });

  test("an event id that is not exactly a notification's id is refused, and nothing is recorded", async () => {
    const { t, loanId } = await requested();

    const refused: [string, string][] = [
      ["no event type", `loan:${loanId}`],
      ["an extra part", `loan:${loanId}:request_approved:extra`],
      ["a reminder's key", `reminder:${loanId}:2026-06-20`],
      ["a failed run's key", "error:lendloopRequestNotif1:41"],
      ["an event that is not a notification", `loan:${loanId}:overdue_reminder`],
      ["an unknown event", `loan:${loanId}:request_exploded`],
      ["leading whitespace", ` loan:${loanId}:request_approved`],
      ["a trailing line break", `loan:${loanId}:request_approved\n`],
      ["whitespace inside the id", `loan:a b:request_approved`],
      ["an over-long id", `loan:${"x".repeat(65)}:request_approved`],
      ["free text", "550 mailbox <bob@example.com> unavailable"],
      ["nothing", ""],
    ];
    for (const [label, eventId] of refused) {
      const data = await expectCode(failedRun(t, "41", eventId), "INVALID_INPUT");
      expect(data.message, label).not.toContain("@");
    }

    expect(await eventsOfType(t, "workflow_error")).toEqual([]);
  });

  test("a well-formed id that is no loan (made up, or an id from another table) is recorded without a link", async () => {
    const { t, drillId, alice } = await requested();

    // The failure itself is still worth knowing about; only the link is dropped.
    await failedRun(t, "41", "loan:nosuchloan:request_approved");
    await failedRun(t, "42", `loan:${drillId}:request_approved`);
    await failedRun(t, "43", `loan:${alice.userId}:request_approved`);

    const runs = await eventsOfType(t, "workflow_error");
    expect(runs).toHaveLength(3);
    for (const run of runs) {
      expect(run).not.toHaveProperty("loanId");
      expect(run).not.toHaveProperty("relatedKey");
    }
  });

  test("it still cannot touch the notification's own record", async () => {
    const { t, loanId } = await approvedOnRetry();
    const before = (await events(t)).filter((e) => e.type !== "workflow_error");

    await failedRun(t, "41", `loan:${loanId}:request_approved`);
    await failedRun(t, "41", `loan:${loanId}:request_approved`);

    const after = await events(t);
    expect(after.filter((e) => e.type !== "workflow_error")).toEqual(before);
    // Reported twice, recorded once.
    expect(after.filter((e) => e.type === "workflow_error")).toHaveLength(1);
  });

  test("a linked run is not shown on the loan to anyone: not to the parties, not on the admin's loan card", async () => {
    const { t, alice, bob, dana, loanId } = await approvedOnRetry();
    const seen = async () => ({
      bob: await borrowerSees(bob),
      alice: await ownerSees(alice),
      dana: await adminSees(dana),
    });
    const before = await seen();

    await failedRun(t, "41", `loan:${loanId}:request_approved`);
    await failedRun(t, "42", `loan:${loanId}:request_created`);

    // The run is in the row's index for this loan now, so this is the test
    // that it does not leak out through the loan queries.
    expect(await seen()).toEqual(before);
    expect(JSON.stringify(await seen())).not.toContain("workflow_error");
  });
});

// ---------------------------------------------------------------------------

describe("recentEvents: what needs attention comes first, the rest is history", () => {
  /**
   * One of everything, each at its own time:
   *
   *   June 15  approval email failed, then delivered on retry        history
   *            the n8n run behind that failure, linked to the loan   history
   *   June 20  08:00  overdue reminder failed                        open
   *            09:00  an n8n run failed, not about any loan          open
   *            10:00  an email skipped: no verified address          history
   *            11:00  an email skipped: notifications not set up     open
   *            12:00  cancellation email failed, never delivered     open
   *            12:30  the n8n run behind that failure                open
   */
  async function oneOfEverything() {
    const world = await approvedOnRetry();
    const { t, loanId } = world;
    const write = (
      type: "request_declined" | "request_cancelled" | "loan_returned",
      status: "failed" | "skipped",
      reason: string,
    ) =>
      t.mutation(internal.automationEvents.record, {
        loanId,
        type,
        idempotencyKey: `loan:${loanId}:${type}`,
        recipient: "borrower",
        status,
        reason,
        attempt: 1,
      });

    vi.setSystemTime(FIXED_NOW + 10 * 60_000);
    await failedRun(t, "41", `loan:${loanId}:request_approved`);
    at(20, 8);
    await remind(t, loanId, "2026-06-20", "failed");
    at(20, 9);
    await failedRun(t, "50");
    at(20, 10);
    await write("request_declined", "skipped", "NO_VERIFIED_EMAIL");
    at(20, 11);
    await write("loan_returned", "skipped", "NOT_CONFIGURED");
    at(20, 12);
    await write("request_cancelled", "failed", "HTTP_500");
    at(20, 12, 30);
    await failedRun(t, "60", `loan:${loanId}:request_cancelled`);
    return world;
  }

  test("open problems first, newest first; then history, newest first", async () => {
    const { dana } = await oneOfEverything();

    const problems = await problemsFor(dana);

    expect(
      problems.map((problem) => [problem.type, problem.status, problem.state]),
    ).toEqual([
      ["workflow_error", "failed", "needs_attention"], // 12:30
      ["request_cancelled", "failed", "needs_attention"], // 12:00
      ["loan_returned", "skipped", "needs_attention"], // 11:00
      ["workflow_error", "failed", "needs_attention"], // 09:00
      ["overdue_reminder", "failed", "needs_attention"], // 08:00
      ["request_declined", "skipped", "nothing_to_do"], // June 20, 10:00
      ["workflow_error", "failed", "delivered_on_retry"], // June 15
      ["request_approved", "sent", "delivered_on_retry"], // June 15
      ["request_created", "sent", "sent"], // June 15, the first event of all
    ]);
  });

  test("an email that simply worked is listed too, as sent, and never as a problem", async () => {
    const { dana } = await oneOfEverything();

    const rows = await problemsFor(dana);
    const created = rows.filter((row) => row.type === "request_created");

    // The "new request" email to Alice went out first time.
    expect(created).toMatchObject([{ status: "sent", state: "sent" }]);
    expect(created[0]).not.toHaveProperty("reason");
    // It comes after everything that needs attention.
    const lastOpen = rows.map((row) => row.state).lastIndexOf("needs_attention");
    expect(rows.indexOf(created[0])).toBeGreaterThan(lastOpen);
    // And it is the same handful of fields as any other row.
    expect(Object.keys(created[0]).sort()).toEqual([
      "_id",
      "at",
      "dates",
      "state",
      "status",
      "toolName",
      "type",
    ]);
  });

  test("a failed run counts as settled exactly when its notification was delivered after all", async () => {
    const world = await requested();
    const { t, dana, alice, loanId } = world;
    failNext(99);
    await alice.as.mutation(api.loans.approve, { loanId });
    await drain(t);
    await failedRun(t, "41", `loan:${loanId}:request_approved`);
    const stateOfRun = async () =>
      (await problemsFor(dana)).find((p) => p.type === "workflow_error")?.state;

    // Every attempt failed: the run is still an open problem.
    expect(await stateOfRun()).toBe("needs_attention");

    // The notification goes out after all (same key, now sent).
    await t.mutation(internal.automationEvents.record, {
      loanId,
      type: "request_approved",
      idempotencyKey: `loan:${loanId}:request_approved`,
      recipient: "borrower",
      status: "sent",
      attempt: 5,
    });

    expect(await stateOfRun()).toBe("delivered_on_retry");
  });

  test("a failed run reported AFTER its notification was already redelivered is history from the start", async () => {
    const { t, dana, loanId } = await approvedOnRetry();

    await failedRun(t, "41", `loan:${loanId}:request_approved`);

    const states = (await problemsFor(dana)).map((p) => [p.type, p.state]);
    expect(states).toEqual([
      ["workflow_error", "delivered_on_retry"],
      ["request_approved", "delivered_on_retry"],
      ["request_created", "sent"],
    ]);
  });

  test("each row is these fields and no others", async () => {
    const { dana } = await oneOfEverything();

    const problems = await problemsFor(dana);
    const run = problems[0];
    const cancellation = problems[1];
    const delivered = problems[7];

    expect(Object.keys(run).sort()).toEqual([
      "_id",
      "at",
      "dates",
      "detail",
      "reason",
      "state",
      "status",
      "toolName",
      "type",
    ]);
    expect(Object.keys(cancellation).sort()).toEqual([
      "_id",
      "at",
      "dates",
      "reason",
      "state",
      "status",
      "toolName",
      "type",
    ]);
    // Delivered: no reason is left.
    expect(Object.keys(delivered).sort()).toEqual([
      "_id",
      "at",
      "dates",
      "state",
      "status",
      "toolName",
      "type",
    ]);
  });

  test("holds no names, emails, loan ids or keys", async () => {
    const { dana, loanId } = await oneOfEverything();

    const wire = JSON.stringify(await problemsFor(dana));

    expect(wire).not.toMatch(/@|Alice|Bob|idempotencyKey|relatedKey|loan:|reminder:|error:/);
    expect(wire).not.toContain(loanId);
  });

  /** Writes one reminder record under its own key. */
  const writeReminder = (
    t: T,
    loanId: Id<"loans">,
    index: number,
    status: "failed" | "sent",
  ) =>
    t.mutation(internal.automationEvents.record, {
      loanId,
      type: "overdue_reminder",
      idempotencyKey: `reminder:${loanId}:day-${index}`,
      recipient: "borrower",
      status,
      reason: status === "failed" ? "EMAIL_SEND_FAILED" : undefined,
      attempt: 1,
    });

  test("open problems are never pushed out by newer rows: up to 20 of them, first", async () => {
    const { t, dana, loanId } = await requested();
    // 23 runs that stay open, then 12 newer reminders that recovered. The
    // open ones are the OLDER rows here.
    for (let index = 0; index < 23; index++) {
      await failedRun(t, String(100 + index));
    }
    vi.setSystemTime(FIXED_NOW + 60 * 60_000);
    for (let index = 0; index < 12; index++) {
      await writeReminder(t, loanId, index, "failed");
      await writeReminder(t, loanId, index, "sent");
    }

    const states = (await problemsFor(dana)).map((problem) => problem.state);

    expect(states.slice(0, 20)).toEqual(Array(20).fill("needs_attention"));
    expect(states.filter((state) => state === "needs_attention")).toHaveLength(20);
    // Everything else is there too: the 12 recoveries and the one first-time send.
    expect(states.filter((state) => state === "delivered_on_retry")).toHaveLength(12);
    expect(states.filter((state) => state === "sent")).toHaveLength(1);
  });

  test("the list is capped at 200 rows in all, open ones included and first", async () => {
    const { t, dana, loanId } = await requested();
    for (let index = 0; index < 5; index++) {
      await failedRun(t, String(100 + index));
    }
    vi.setSystemTime(FIXED_NOW + 60 * 60_000);
    for (let index = 0; index < 230; index++) {
      await writeReminder(t, loanId, index, "sent");
    }

    const states = (await problemsFor(dana)).map((problem) => problem.state);

    expect(states).toHaveLength(200);
    expect(states.slice(0, 5)).toEqual(Array(5).fill("needs_attention"));
    expect(states.slice(5)).toEqual(Array(195).fill("sent"));
  });

  test("is still admin only", async () => {
    const { t, alice, bob } = await oneOfEverything();

    for (const person of [alice, bob]) {
      await expectCode(problemsFor(person), "FORBIDDEN");
    }
    await expectCode(
      t.query(api.automationEvents.recentEvents, {}),
      "UNAUTHENTICATED",
    );
  });
});
