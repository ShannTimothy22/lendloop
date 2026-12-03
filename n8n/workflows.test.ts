/// <reference types="vite/client" />
// Guards what gets committed under n8n/ and in docker-compose.yml: no secret,
// no captured personal data, nothing tied to one machine. It fails the build
// if an exported workflow (or a hand edit) ever contains such a value.
//
// Secrets live in exactly two places: n8n/.env (gitignored) and the Convex
// deployment's environment variables. A workflow refers to them by NAME, as
// $env.NAME, and refers to credentials by id.
import { describe, expect, test } from "vitest";
import composeFile from "../docker-compose.yml?raw";
import caddyfile from "./Caddyfile?raw";
import envExample from "./.env.example?raw";

const workflowFiles = import.meta.glob<string>("./workflows/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
});
const credentialFiles = import.meta.glob<string>("./credentials/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Environment variables a workflow may read, all documented in .env.example. */
const ALLOWED_ENV = [
  "N8N_WEBHOOK_SECRET",
  "CONVEX_HTTP_SECRET",
  "CONVEX_SITE_URL",
];

/** The only email address that belongs in these files: the sender. */
const ALLOWED_EMAILS = ["notifications@lendloop.local"];

// ---------------------------------------------------------------------------
// The detector
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Bits per character: random keys score high, words and identifiers low. */
function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

const KNOWN_SHAPES: [string, RegExp][] = [
  ["a private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["a JSON Web Token", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./],
  ["a bearer token", /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i],
  ["a provider API key", /\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{8,}/],
  ["a webhook signing secret", /\bwhsec_[A-Za-z0-9]{8,}/],
  ["a Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["a GitHub token", /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ["an AWS access key id", /\bAKIA[0-9A-Z]{16}\b/],
  ["a URL with credentials in it", /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i],
  // Not secrets, but they belong to one machine or one deployment and must
  // come from configuration, not from a committed file.
  ["a tunnel address", /[a-z0-9-]+\.trycloudflare\.com|ngrok(-free)?\.(app|io|dev)/i],
  ["a Convex deployment address", /[a-z0-9-]+\.convex\.(cloud|site)/i],
];

/** Why this text looks like it holds a secret, or null. */
function secretLooking(text: string): string | null {
  for (const [what, pattern] of KNOWN_SHAPES) {
    if (pattern.test(text)) return what;
  }
  // A long unbroken token that is too random to be a word or an identifier:
  // hex or base64 key material. Node ids are UUIDs and are skipped.
  for (const token of text.match(/[A-Za-z0-9+/=_-]{32,}/g) ?? []) {
    if (UUID.test(token)) continue;
    if (/^[0-9a-f]+$/i.test(token) || entropy(token) > 4) {
      return `a long random-looking value (${token.length} characters)`;
    }
  }
  return null;
}

const SECRET_KEY_NAME =
  /secret|passw(or)?d|token|api[-_]?key|authorization|private[-_]?key|client[-_]?secret/i;

type Finding = { path: string; problem: string };

/** Walks any JSON value and reports everything that should not be there. */
function scan(value: unknown, path = "$"): Finding[] {
  if (typeof value === "string") {
    const findings: Finding[] = [];
    const secret = secretLooking(value);
    if (secret) findings.push({ path, problem: `contains ${secret}` });
    for (const email of value.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []) {
      if (!ALLOWED_EMAILS.includes(email)) {
        findings.push({ path, problem: `contains the email address ${email}` });
      }
    }
    for (const [, name] of value.matchAll(/\$env\.([A-Za-z0-9_]+)/g)) {
      if (!ALLOWED_ENV.includes(name)) {
        findings.push({ path, problem: `reads undocumented env var ${name}` });
      }
    }
    return findings;
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => scan(item, `${path}[${i}]`));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, child]) => {
      const childPath = `${path}.${key}`;
      const findings = scan(child, childPath);
      // A field named like a secret may only hold a reference to one.
      if (
        SECRET_KEY_NAME.test(key) &&
        typeof child === "string" &&
        child !== "" &&
        !/\$env\.|\$credentials/.test(child)
      ) {
        findings.push({ path: childPath, problem: "is a secret-named field with a literal value" });
      }
      return findings;
    });
  }
  return [];
}

// ---------------------------------------------------------------------------

describe("the detector itself", () => {
  // Assembled at run time so that this file does not contain the very
  // patterns it looks for.
  const planted: [string, unknown][] = [
    ["a 64-character hex key", { value: "0123456789abcdef".repeat(4) }],
    ["a base64 key", { value: "q9Zr4LmT8xVbN2cKjH7sD1fGwEyUaPo3iR6tXz0QvBnMk5hJ" }],
    ["a JWT", { value: ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "sig"].join(".") }],
    ["a provider key", { value: "sk_" + "live_" + "abcdefgh12345678" }],
    ["a bearer header", { headers: { value: "Bearer " + "abcdefghij1234567890" } }],
    ["a URL with credentials", { url: "https://user:" + "hunter2@example.com/hook" }],
    ["a literal password field", { password: "hunter2" }],
    ["a literal secret in a nested node", { nodes: [{ parameters: { hmacSecret: "hunter2" } }] }],
    ["a tunnel address", { url: "https://some-words-here.try" + "cloudflare.com/webhook" }],
    ["a deployment address", { url: "https://happy-animal-123.convex" + ".site/overdue" }],
    ["a captured email address", { pinData: { node: [{ json: { email: "alice@example.com" } }] } }],
    ["an undocumented env var", { jsCode: "const k = $env.SOME_OTHER_KEY;" }],
  ];

  test.each(planted)("catches %s", (_label, sample) => {
    expect(scan(sample)).not.toEqual([]);
  });

  test("lets through what a workflow legitimately contains", () => {
    const fine = {
      id: "lendloopRequestNotif1",
      nodes: [
        {
          id: "0b1c7c1e-6a40-4f0e-9d5b-1f2a3b4c5d01",
          webhookId: "lendloop-loan-events",
          parameters: {
            path: "lendloop-loan-events",
            jsCode:
              "const secret = $env.N8N_WEBHOOK_SECRET;\nconst MAX_FUTURE_SKEW_SECONDS = 60;\nheaders['x-lendloop-signature'];",
            fromEmail: "LendLoop <notifications@lendloop.local>",
            toEmail: "={{ $json.to }}",
            password: "={{ $env.N8N_WEBHOOK_SECRET }}",
          },
          credentials: { smtp: { id: "lendloopMailpitSmtp1", name: "Mailpit (local mock inbox)" } },
        },
      ],
    };

    expect(scan(fine)).toEqual([]);
  });
});

describe("exported workflows", () => {
  const workflows = Object.entries(workflowFiles).map(
    ([file, raw]) => [file, JSON.parse(raw)] as const,
  );

  test("there is at least one, so this suite is not checking nothing", () => {
    expect(workflows.length).toBeGreaterThan(0);
  });

  test.each(workflows)("%s contains nothing secret-looking, personal or machine-specific", (_file, workflow) => {
    expect(scan(workflow)).toEqual([]);
  });

  test.each(workflows)("%s carries no captured run data or instance details", (_file, workflow) => {
    // pinData is sample output saved from real executions: the one part of
    // an n8n export that can hold real names and addresses.
    expect(workflow.pinData ?? {}).toEqual({});
    expect(workflow.staticData ?? null).toBeNull();
    for (const instanceField of ["shared", "meta", "versionId", "tags"]) {
      expect(workflow).not.toHaveProperty(instanceField);
    }
  });

  test.each(workflows)("%s refers to credentials by id and name only", (_file, workflow) => {
    for (const node of workflow.nodes) {
      for (const reference of Object.values(node.credentials ?? {})) {
        expect(Object.keys(reference as object).sort()).toEqual(["id", "name"]);
      }
    }
  });

  test.each(workflows)("%s reads its secrets from the environment, by name", (_file, workflow) => {
    const text = JSON.stringify(workflow);
    const read = [...text.matchAll(/\$env\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);

    for (const name of read) {
      expect(ALLOWED_ENV).toContain(name);
      // Every variable a workflow reads is documented for whoever sets it up.
      expect(envExample).toMatch(new RegExp(`^${name}=`, "m"));
    }
  });
});

describe("the request-notification workflow verifies before it acts", () => {
  const workflow = JSON.parse(
    workflowFiles["./workflows/request-notification.json"],
  );
  const node = (name: string) =>
    workflow.nodes.find((candidate: { name: string }) => candidate.name === name);
  const next = (name: string): string[][] =>
    (workflow.connections[name]?.main ?? []).map(
      (branch: { node: string }[]) => branch.map((link) => link.node),
    );

  test("the webhook hands over the raw body and waits for an explicit response", () => {
    const webhook = node("Loan event webhook");

    expect(webhook.parameters).toMatchObject({
      httpMethod: "POST",
      path: "lendloop-loan-events",
      responseMode: "responseNode",
      options: { rawBody: true },
    });
    // No built-in webhook auth is relied on; the HMAC check is the gate.
    expect(next("Loan event webhook")).toEqual([["Verify signature and timestamp"]]);
  });

  test("nothing but the signature check stands between the webhook and the branch", () => {
    expect(next("Verify signature and timestamp")).toEqual([["Signature valid?"]]);
    // true -> continue, false -> 401.
    expect(next("Signature valid?")).toEqual([
      ["Already processed?"],
      ["Respond 401"],
    ]);
  });

  test("the email can only be reached with a valid signature AND a new event id", () => {
    // true (seen before) -> answer 200 without sending; false -> send.
    expect(next("Already processed?")).toEqual([
      ["Respond 200 (already sent)"],
      ["Send email"],
    ]);
    const leadsTo = (target: string) =>
      Object.entries(workflow.connections)
        .filter(([, outputs]) =>
          JSON.stringify(outputs).includes(`"node":"${target}"`),
        )
        .map(([from]) => from);
    expect(leadsTo("Send email")).toEqual(["Already processed?"]);
    expect(leadsTo("Already processed?")).toEqual(["Signature valid?"]);
    expect(next("Respond 200 (already sent)")).toEqual([]);
  });

  test("an event is remembered only after its email went out", () => {
    // If sending fails, the item leaves through the node's error output to a
    // node that stops the run (see errorReport.test.ts), never through the
    // first output. So the id is not recorded and the sender's retry is
    // processed normally.
    expect(next("Send email")).toEqual([
      ["Remember event"],
      ["Email could not be sent"],
    ]);
    expect(next("Email could not be sent")).toEqual([]);
    const leadsToRemember = Object.entries(workflow.connections)
      .filter(([, outputs]) =>
        JSON.stringify(outputs).includes('"node":"Remember event"'),
      )
      .map(([from]) => from);
    expect(leadsToRemember).toEqual(["Send email"]);
    expect(next("Remember event")).toEqual([["Respond 200"]]);
    const remember: string = node("Remember event").parameters.jsCode;
    expect(remember).toContain("$getWorkflowStaticData('global')");
    expect(remember).toContain("processed[eventId] = now");
    // The list cannot grow without bound.
    expect(remember).toMatch(/KEEP_MS/);
    expect(remember).toMatch(/MAX_ENTRIES/);
  });

  test("the duplicate check runs after the signature check, never before", () => {
    const code: string = node("Verify signature and timestamp").parameters.jsCode;

    // An unsigned request must not be able to probe which events were sent.
    expect(code.indexOf("timingSafeEqual")).toBeLessThan(
      code.indexOf("$getWorkflowStaticData"),
    );
    expect(code).toContain("payload.eventId");
    expect(code).toContain("duplicate: true");
  });

  test("a refused request gets 401 with no detail; an accepted one 200 after the email", () => {
    expect(node("Respond 401").parameters).toMatchObject({
      responseBody: '{ "error": "unauthorized" }',
      options: { responseCode: 401 },
    });
    expect(next("Respond 401")).toEqual([]);
    expect(next("Respond 200")).toEqual([]);
    expect(node("Respond 200").parameters.options.responseCode).toBe(200);
    // A repeat of an event already handled is a success for the sender: it
    // must stop retrying.
    expect(
      node("Respond 200 (already sent)").parameters.options.responseCode,
    ).toBe(200);
  });

  test("the check uses HMAC-SHA256 over timestamp.method.path.rawBody, a constant-time compare and both time limits", () => {
    const code: string = node("Verify signature and timestamp").parameters.jsCode;

    // Its own method and path are constants of the node, not something read
    // from the request: the check is "was this signed for ME".
    expect(code).toContain(".update(timestamp + '.' + METHOD + '.' + PATH + '.')");
    expect(code).not.toMatch(/webhookUrl|headers\[['"](host|x-forwarded)/i);

    expect(code).toContain("$env.N8N_WEBHOOK_SECRET");
    expect(code).toContain("createHmac('sha256', secret)");
    expect(code).toContain("timingSafeEqual");
    expect(code).toContain("getBinaryDataBuffer");
    expect(code).toMatch(/MAX_AGE_SECONDS = 5 \* 60/);
    expect(code).toMatch(/MAX_FUTURE_SKEW_SECONDS = 60/);
    // The body is parsed only after the signature check.
    expect(code.indexOf("timingSafeEqual")).toBeLessThan(code.indexOf("JSON.parse"));
  });

  test("the email is plain text and sent through the credential, not inline settings", () => {
    const email = node("Send email");

    expect(email.parameters.emailFormat).toBe("text");
    expect(email.credentials).toEqual({
      smtp: { id: "lendloopMailpitSmtp1", name: "Mailpit (local mock inbox)" },
    });
  });
});

/** Small helpers for reading one workflow file. */
function load(fileName: string) {
  const workflow = JSON.parse(workflowFiles[`./workflows/${fileName}`]);
  return {
    workflow,
    node: (name: string) =>
      workflow.nodes.find((candidate: { name: string }) => candidate.name === name),
    next: (name: string): string[][] =>
      (workflow.connections[name]?.main ?? []).map(
        (branch: { node: string }[]) => branch.map((link) => link.node),
      ),
  };
}

describe("the overdue-reminder workflow", () => {
  const { workflow, node, next } = load("overdue-reminders.json");

  test("runs daily, and can be started by hand, through the same path", () => {
    expect(node("Every day at 08:00 UTC").parameters.rule.interval).toEqual([
      { field: "days", daysInterval: 1, triggerAtHour: 8, triggerAtMinute: 0 },
    ]);
    expect(next("Every day at 08:00 UTC")).toEqual([["Sign the request"]]);
    expect(next("Run now")).toEqual([["Sign the request"]]);
    expect(next("Sign the request")).toEqual([["Fetch overdue loans"]]);
    expect(next("Fetch overdue loans")).toEqual([["One reminder per loan"]]);
    expect(next("One reminder per loan")).toEqual([["Send reminder"]]);
  });

  test("asking for the list is a POST with no body: the call also records who could not be reminded, so it is not a GET", () => {
    const fetchList = node("Fetch overdue loans");

    expect(fetchList.parameters.method).toBe("POST");
    expect(fetchList.parameters.sendBody ?? false).toBe(false);
    // What is signed is the empty body that is sent.
    expect(node("Sign the request").parameters.jsCode).toContain(
      "sign('POST', '/automation/overdue-loans', '')",
    );
  });

  test("every request to Convex is signed with this direction's secret, read by name", () => {
    const signers = ["Sign the request", "Sign result: sent", "Sign result: failed"];
    for (const name of signers) {
      const code: string = node(name).parameters.jsCode;
      expect(code, name).toContain("$env.CONVEX_HTTP_SECRET");
      // Not the secret of the other direction.
      expect(code, name).not.toContain("N8N_WEBHOOK_SECRET");
      expect(code, name).toContain("createHmac('sha256', secret)");
      expect(code, name).toContain("timestamp + '.' + method + '.' + path + '.' + rawBody");
      // The address is built from the same path that is signed.
      expect(code, name).toContain("url: base + path");
      // Refuses to send a signed request over plain http to another machine.
      expect(code, name).toMatch(/https:/);
    }
    // No HTTP node talks to Convex without the two signature headers.
    const httpNodes = workflow.nodes.filter(
      (candidate: { type: string }) => candidate.type === "n8n-nodes-base.httpRequest",
    );
    expect(httpNodes.length).toBe(2);
    for (const http of httpNodes) {
      expect(
        http.parameters.headerParameters.parameters.map((h: { name: string }) => h.name),
      ).toEqual(["x-lendloop-timestamp", "x-lendloop-signature"]);
      // The address comes from the signing node, never typed into the node.
      expect(http.parameters.url).toBe("={{ $json.url }}");
    }
  });

  test("the result is sent as the exact bytes that were signed", () => {
    expect(node("Report result to Convex").parameters).toMatchObject({
      method: "POST",
      sendBody: true,
      contentType: "raw",
      rawContentType: "application/json",
      body: "={{ $json.rawBody }}",
    });
    for (const name of ["Sign result: sent", "Sign result: failed"]) {
      const code: string = node(name).parameters.jsCode;
      // One JSON.stringify, whose result is both signed and sent.
      expect(code.match(/JSON\.stringify\(/g)).toHaveLength(1);
      expect(code).toContain("...sign('POST', '/automation/reminder-result', rawBody)");
      expect(code).toContain("loanId: loan.loanId");
      expect(code).toContain("reminderDate: loan.reminderDate");
    }
  });

  test("one borrower's mail failing is reported as failed and does not stop the others", () => {
    const email = node("Send reminder");

    expect(email.onError).toBe("continueErrorOutput");
    expect(next("Send reminder")).toEqual([
      ["Sign result: sent"],
      ["Sign result: failed"],
    ]);
    expect(next("Sign result: sent")).toEqual([["Report result to Convex"]]);
    expect(next("Sign result: failed")).toEqual([["Report result to Convex"]]);
    const failed: string = node("Sign result: failed").parameters.jsCode;
    expect(failed).toContain("status: 'failed'");
    // A fixed code, never the mail server's own message.
    expect(failed).toContain("reason: 'EMAIL_SEND_FAILED'");
    expect(failed).not.toMatch(/error\.message|\$json\.error/);
    expect(node("Sign result: sent").parameters.jsCode).toContain("status: 'sent'");
  });

  test("the nodes that talk to something else retry before giving up", () => {
    for (const name of ["Fetch overdue loans", "Send reminder", "Report result to Convex"]) {
      const candidate = node(name);
      expect(candidate.retryOnFail, name).toBe(true);
      expect(candidate.maxTries, name).toBeGreaterThanOrEqual(3);
      expect(candidate.waitBetweenTries, name).toBeGreaterThan(0);
    }
  });

  test("reminders are plain text and go through the credential", () => {
    const email = node("Send reminder");

    expect(email.parameters.emailFormat).toBe("text");
    expect(email.credentials).toEqual({
      smtp: { id: "lendloopMailpitSmtp1", name: "Mailpit (local mock inbox)" },
    });
  });
});

describe("the error workflow: no run fails silently", () => {
  const { workflow, node, next } = load("error-report.json");

  test("both working workflows name it as their error workflow", () => {
    for (const file of ["request-notification.json", "overdue-reminders.json"]) {
      expect(load(file).workflow.settings.errorWorkflow, file).toBe(workflow.id);
    }
    // It does not report its own failures to itself.
    expect(workflow.settings.errorWorkflow).toBeUndefined();
    expect(workflow.id).toBe("lendloopErrorReport01");
  });

  test("a failure goes: error trigger -> signed report -> Convex", () => {
    expect(node("A LendLoop workflow failed").type).toBe(
      "n8n-nodes-base.errorTrigger",
    );
    expect(next("A LendLoop workflow failed")).toEqual([["Sign the error report"]]);
    expect(next("Sign the error report")).toEqual([["Report failure to Convex"]]);
    expect(next("Report failure to Convex")).toEqual([]);
  });

  test("the report is signed with the n8n -> Convex secret and sent as the bytes that were signed", () => {
    const code: string = node("Sign the error report").parameters.jsCode;

    expect(code).toContain("$env.CONVEX_HTTP_SECRET");
    expect(code).not.toContain("N8N_WEBHOOK_SECRET");
    expect(code).toContain("createHmac('sha256', secret)");
    expect(code).toContain("timestamp + '.' + method + '.' + path + '.' + rawBody");
    expect(code).toContain("url: base + path");
    expect(code.match(/JSON\.stringify\(/g)).toHaveLength(1);
    expect(node("Report failure to Convex").parameters).toMatchObject({
      method: "POST",
      url: "={{ $json.url }}",
      contentType: "raw",
      rawContentType: "application/json",
      body: "={{ $json.rawBody }}",
    });
  });

  test("it says where the run failed and does not send the error message", () => {
    const code: string = node("Sign the error report").parameters.jsCode;
    // Everything that builds the report: from the object to its one
    // serialization. (errorReport.test.ts runs this code on real-looking
    // failures; this is the cheap structural check.)
    const start = code.indexOf("const report = {");
    const end = code.indexOf("JSON.stringify(report)");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = code.slice(start, end);
    // The message is read in exactly one place, by a pattern that can only
    // yield an event id.
    expect(code.match(/error\?\.message/g)).toHaveLength(1);
    expect(code).toContain("report.eventId = reference[1]");

    expect(body).toContain("workflowId");
    expect(body).toContain("workflowName");
    expect(body).toContain("executionId");
    expect(body).toContain("lastNodeExecuted");
    // An error message can quote an address or other data from the run.
    expect(body).not.toMatch(/message|stack|error\b/);
  });

  test("the report itself is retried", () => {
    const report = node("Report failure to Convex");

    expect(report.retryOnFail).toBe(true);
    expect(report.maxTries).toBeGreaterThanOrEqual(3);
  });
});

describe("the other committed n8n files", () => {
  test("the mock-inbox credential has no username or password", () => {
    const credentials = Object.values(credentialFiles).flatMap((raw) =>
      JSON.parse(raw),
    );

    expect(credentials.length).toBeGreaterThan(0);
    for (const credential of credentials) {
      expect(credential.data.user).toBe("");
      expect(credential.data.password).toBe("");
      expect(credential.data.host).toBe("mailpit");
      expect(scan(credential)).toEqual([]);
    }
  });

  test(".env.example names every secret and gives a value for none", () => {
    const assignments = envExample
      .split(/\r?\n/)
      .filter((line) => /^[A-Z0-9_]+=/.test(line));

    expect(assignments.sort()).toEqual(ALLOWED_ENV.map((name) => `${name}=`).sort());
  });

  test("the gateway lets through one method on one path and answers 404 to everything else", () => {
    // The configuration without comments and layout, compared as a whole:
    // any added route, method or path is a failing test.
    const rules = caddyfile
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"))
      .join(" ");

    expect(rules).toBe(
      "{ admin off auto_https off } " +
        ":8080 { " +
        "@webhook { method POST path /webhook/lendloop-loan-events } " +
        "handle @webhook { request_body { max_size 64KB } reverse_proxy n8n:5678 } " +
        "handle { respond 404 } " +
        "}",
    );
  });

  test("the tunnel points at the gateway, never at n8n, and the gateway has no port on the host", () => {
    expect(composeFile).toContain("--url http://gateway:8080");
    expect(composeFile).not.toMatch(/--url\s+\S*n8n/);
    const gateway = composeFile.slice(
      composeFile.indexOf("\n  gateway:"),
      composeFile.indexOf("\n  tunnel:"),
    );
    expect(gateway).toContain("caddy:");
    expect(gateway).not.toMatch(/^\s+ports:/m);
  });

  test("docker-compose.yml holds no secret and publishes ports on localhost only", () => {
    expect(scan(composeFile)).toEqual([]);
    // The secrets reach the container only through the gitignored env file.
    for (const name of ALLOWED_ENV) {
      expect(composeFile).not.toMatch(new RegExp(`${name}\\s*[:=]`));
    }
    const published = composeFile.match(/^\s+- "[^"]*:\d+"$/gm) ?? [];
    expect(published.length).toBeGreaterThan(0);
    for (const port of published) {
      expect(port).toContain('"127.0.0.1:');
    }
  });
});
