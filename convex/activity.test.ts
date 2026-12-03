// Automation activity shown on a loan: who gets to see which events.
//
// An event is about a message to ONE party. Showing all of them to everyone
// on the loan would tell each side things about the other's account (for
// example that their neighbor has no verified email). So:
//
//   borrower  events addressed to the borrower
//   owner     events addressed to the owner, plus the overdue reminders sent
//             to the borrower, but only whether they went out, not why not
//   admin     everything, with reasons
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  FIXED_NOW,
  expectCode,
  june,
  seedWorld,
  setup,
  signIn,
} from "./test.setup";

const SECRET = "test-webhook-secret-".padEnd(48, "s");
/** What the fake n8n answers; replaced per test. */
let respond: () => Response;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_NOW);
  vi.stubEnv("N8N_WEBHOOK_URL", "https://n8n.example.test/webhook/x");
  vi.stubEnv("N8N_WEBHOOK_SECRET", SECRET);
  respond = () => new Response("ok", { status: 200 });
  vi.stubGlobal("fetch", vi.fn(async () => respond()));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type T = ReturnType<typeof setup>;
type Person = { as: ReturnType<T["withIdentity"]> };
const drain = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

const borrowerSees = async (who: Person) =>
  (await who.as.query(api.loans.myRequests, {}))[0].activity;
const ownerSees = async (who: Person) =>
  (await who.as.query(api.loans.incoming, {}))[0].activity;
const adminSees = async (who: Person) =>
  (await who.as.query(api.loans.listAll, {}))[0].activity;
const summary = (activity: { type: string; status: string; reason?: string }[]) =>
  activity.map((item) =>
    [item.type, item.status, item.reason].filter(Boolean).join(" / "),
  );

/** Bob asked for Alice's drill and Alice approved; both emails went out. */
async function approvedLoan() {
  const t = setup();
  const world = await seedWorld(t);
  const loanId = await world.bob.as.mutation(api.loans.request, {
    toolId: world.drillId,
    ...june(16, 17),
  });
  await drain(t);
  vi.setSystemTime(FIXED_NOW + 60_000);
  await world.alice.as.mutation(api.loans.approve, { loanId });
  await drain(t);
  return { t, ...world, loanId };
}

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

describe("each party sees the activity that concerns them", () => {
  test("the borrower sees what was sent to the borrower, the owner what was sent to the owner", async () => {
    const { alice, bob } = await approvedLoan();

    // Bob was told about the approval; the "new request" email went to Alice.
    expect(summary(await borrowerSees(bob))).toEqual(["request_approved / sent"]);
    expect(summary(await ownerSees(alice))).toEqual(["request_created / sent"]);
  });

  test("an admin sees all of it, newest first", async () => {
    const { dana } = await approvedLoan();

    expect(summary(await adminSees(dana))).toEqual([
      "request_approved / sent",
      "request_created / sent",
    ]);
  });

  test("an item is a type, a status and a time, plus a reason only when there is one", async () => {
    const { bob } = await approvedLoan();

    const [item] = await borrowerSees(bob);

    expect(Object.keys(item).sort()).toEqual(["at", "status", "type"]);
    expect(item.at).toBeGreaterThanOrEqual(FIXED_NOW + 60_000);
  });

  test("an overdue reminder is shown to both: the borrower got it, the owner is waiting on it", async () => {
    const { t, alice, bob, loanId } = await approvedLoan();
    vi.setSystemTime(Date.UTC(2026, 5, 20, 8));

    await remind(t, loanId, "2026-06-20", "sent");

    expect(summary(await borrowerSees(bob))[0]).toBe("overdue_reminder / sent");
    expect(summary(await ownerSees(alice))[0]).toBe("overdue_reminder / sent");
  });

  test("only the three most recent are returned", async () => {
    const { t, bob, dana, loanId } = await approvedLoan();
    for (const day of [20, 21, 22, 23]) {
      vi.setSystemTime(Date.UTC(2026, 5, day, 8));
      await remind(t, loanId, `2026-06-${day}`, "sent");
    }

    const forBob = await borrowerSees(bob);

    expect(summary(forBob)).toEqual([
      "overdue_reminder / sent",
      "overdue_reminder / sent",
      "overdue_reminder / sent",
    ]);
    // Newest first: the 23rd, 22nd and 21st.
    expect(forBob.map((item) => new Date(item.at).getUTCDate())).toEqual([23, 22, 21]);
    expect(await adminSees(dana)).toHaveLength(3);
  });
});

describe("what is withheld", () => {
  /** Nora borrows from Alice; Nora has no verified email. */
  async function borrowerWithoutEmail() {
    const t = setup();
    const alice = await signIn(t, "Alice");
    const dana = await signIn(t, "Dana");
    await t.mutation(internal.users.setRole, { userId: dana.userId, role: "admin" });
    const drillId = await alice.as.mutation(api.tools.create, {
      name: "Drill",
      category: "power_tools",
      condition: "good",
      description: "",
    });
    const nora = {
      as: t.withIdentity({
        name: "Nora",
        subject: "clerk|Nora",
        email: "nora@example.com",
        emailVerified: false,
      }),
    };
    await nora.as.mutation(api.users.store, {});
    const loanId = await nora.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(16, 17),
    });
    await alice.as.mutation(api.loans.approve, { loanId });
    await drain(t);
    return { t, alice, dana, nora, loanId };
  }

  test("a party's own missing email is explained to them", async () => {
    const { nora } = await borrowerWithoutEmail();

    // The approval could not be emailed to Nora, and she is told why: it is
    // about her own account and she can fix it.
    expect(summary(await borrowerSees(nora))).toEqual([
      "request_approved / skipped / NO_VERIFIED_EMAIL",
    ]);
  });

  test("the other party is not told about it", async () => {
    const { t, alice } = await borrowerWithoutEmail();

    // Alice sees her own "new request" email, and nothing about the approval
    // notice that could not reach Nora.
    expect(summary(await ownerSees(alice))).toEqual(["request_created / sent"]);

    // A reminder that could not be delivered does concern the owner, so its
    // status is shown, but not the reason, which is about Nora's account.
    vi.setSystemTime(Date.UTC(2026, 5, 20, 8));
    await t.mutation(internal.reminders.collectOverdue, {});

    const forAlice = await ownerSees(alice);
    expect(summary(forAlice)[0]).toBe("overdue_reminder / skipped");
    expect(forAlice[0]).not.toHaveProperty("reason");
  });

  test("the admin sees the reasons", async () => {
    const { t, dana } = await borrowerWithoutEmail();
    vi.setSystemTime(Date.UTC(2026, 5, 20, 8));
    await t.mutation(internal.reminders.collectOverdue, {});

    expect(summary(await adminSees(dana))).toEqual([
      "overdue_reminder / skipped / NO_VERIFIED_EMAIL",
      "request_approved / skipped / NO_VERIFIED_EMAIL",
      "request_created / sent",
    ]);
  });

  test("a delivery failure is shown to its recipient without the technical reason", async () => {
    const t = setup();
    const world = await seedWorld(t);
    respond = () => new Response("no", { status: 401 });
    await world.bob.as.mutation(api.loans.request, {
      toolId: world.drillId,
      ...june(16, 17),
    });
    await drain(t);

    const forAlice = await ownerSees(world.alice);
    expect(summary(forAlice)).toEqual(["request_created / failed"]);
    expect(forAlice[0]).not.toHaveProperty("reason");
    // The admin gets the code to act on.
    expect(summary(await adminSees(world.dana))).toEqual([
      "request_created / failed / HTTP_401",
    ]);
  });

  test("'notifications are not set up' is the operator's problem: only the admin sees it", async () => {
    vi.stubEnv("N8N_WEBHOOK_URL", "");
    const t = setup();
    const world = await seedWorld(t);
    await world.bob.as.mutation(api.loans.request, {
      toolId: world.drillId,
      ...june(16, 17),
    });
    await drain(t);

    expect(await ownerSees(world.alice)).toEqual([]);
    expect(await borrowerSees(world.bob)).toEqual([]);
    expect(summary(await adminSees(world.dana))).toEqual([
      "request_created / skipped / NOT_CONFIGURED",
    ]);
  });

  test("activity never contains a name, an email or an id", async () => {
    const { t, alice, bob, dana, loanId } = await approvedLoan();
    vi.setSystemTime(Date.UTC(2026, 5, 20, 8));
    await remind(t, loanId, "2026-06-20", "failed");

    for (const activity of [
      await borrowerSees(bob),
      await ownerSees(alice),
      await adminSees(dana),
    ]) {
      const wire = JSON.stringify(activity);
      expect(wire).not.toMatch(/@|Alice|Bob|Drill|loan:|reminder:/);
      expect(wire).not.toContain(loanId);
    }
  });

  test("a third user has no way to read a loan's activity", async () => {
    const { carol } = await approvedLoan();

    // Carol is in no loan: the two "mine" queries are empty for her, and the
    // admin list refuses her.
    expect(await carol.as.query(api.loans.myRequests, {})).toEqual([]);
    expect(await carol.as.query(api.loans.incoming, {})).toEqual([]);
    await expectCode(carol.as.query(api.loans.listAll, {}), "FORBIDDEN");
  });
});

describe("automationEvents.recentEvents: the automation log, for admins", () => {
  async function withProblems() {
    const world = await approvedLoan();
    const { t, loanId } = world;
    vi.setSystemTime(Date.UTC(2026, 5, 20, 8));
    await remind(t, loanId, "2026-06-20", "failed");
    vi.setSystemTime(Date.UTC(2026, 5, 20, 9));
    await t.mutation(internal.automationEvents.recordWorkflowError, {
      workflowId: "lendloopRequestNotif1",
      workflowName: "LendLoop 1: Request notification",
      executionId: "41",
      node: "Send email",
    });
    return world;
  }

  test("lists what did not work first, newest first, then what was sent", async () => {
    const { dana } = await withProblems();

    const problems = await dana.as.query(api.automationEvents.recentEvents, {});

    expect(
      problems.map((problem) => [problem.type, problem.status, problem.reason]),
    ).toEqual([
      ["workflow_error", "failed", "WORKFLOW_ERROR"],
      ["overdue_reminder", "failed", "EMAIL_SEND_FAILED"],
      // The two emails of the loan itself, which simply worked.
      ["request_approved", "sent", undefined],
      ["request_created", "sent", undefined],
    ]);
  });

  test("a failed run says where to look in n8n; a loan event says which tool", async () => {
    const { dana } = await withProblems();

    const [run, reminder] = await dana.as.query(
      api.automationEvents.recentEvents,
      {},
    );

    expect(run.detail).toBe(
      "LendLoop 1: Request notification · Send email · execution 41",
    );
    expect(run.toolName).toBeNull();
    expect(reminder.toolName).toBe("Drill");
    expect(reminder).not.toHaveProperty("detail");
    // `dates` and `state` were added with the needs-attention / history
    // split (see recovery.test.ts); the list is still exact.
    expect(Object.keys(reminder).sort()).toEqual([
      "_id",
      "at",
      "dates",
      "reason",
      "state",
      "status",
      "toolName",
      "type",
    ]);
  });

  test("holds no names, emails or keys", async () => {
    const { dana, loanId } = await withProblems();

    const wire = JSON.stringify(
      await dana.as.query(api.automationEvents.recentEvents, {}),
    );

    expect(wire).not.toMatch(/@|Alice|Bob|idempotencyKey|reminder:/);
    expect(wire).not.toContain(loanId);
  });

  test("is admin only", async () => {
    const { t, alice, bob } = await withProblems();

    for (const person of [alice, bob]) {
      await expectCode(
        person.as.query(api.automationEvents.recentEvents, {}),
        "FORBIDDEN",
      );
    }
    await expectCode(
      t.query(api.automationEvents.recentEvents, {}),
      "UNAUTHENTICATED",
    );
  });
});
