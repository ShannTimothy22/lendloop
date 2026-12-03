import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  MAX_AGE_SECONDS,
  MAX_FUTURE_SKEW_SECONDS,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  signRequest,
  verifyRequest,
} from "./hmac";

// Two different secrets, as in the app: one per direction.
const N8N_WEBHOOK_SECRET = "convex-to-n8n-".padEnd(48, "a");
const CONVEX_HTTP_SECRET = "n8n-to-convex-".padEnd(48, "b");

const NOW = Date.UTC(2026, 5, 15, 12); // ms
const NOW_SECONDS = NOW / 1000;
const BODY = JSON.stringify({ event: "request_created", loanId: "abc123" });
// Where the request is going. Both are part of what is signed.
const METHOD = "POST";
const PATH = "/webhook/lendloop-loan-events";

/** A correctly signed request, made "now", as the receiver sees it. */
async function signed(
  body = BODY,
  secret = N8N_WEBHOOK_SECRET,
  nowMs = NOW,
  target: { method: string; path: string } = { method: METHOD, path: PATH },
) {
  const headers = await signRequest(secret, { ...target, rawBody: body }, nowMs);
  return {
    secret,
    ...target,
    rawBody: body,
    headers: new Headers(headers),
    nowMs: NOW,
  };
}

describe("signRequest", () => {
  test("produces the two headers: a Unix timestamp in seconds and a hex HMAC-SHA256", async () => {
    const headers = await signRequest(
      N8N_WEBHOOK_SECRET,
      { method: METHOD, path: PATH, rawBody: BODY },
      NOW,
    );

    expect(Object.keys(headers).sort()).toEqual(
      [SIGNATURE_HEADER, TIMESTAMP_HEADER].sort(),
    );
    expect(headers[TIMESTAMP_HEADER]).toBe(String(NOW_SECONDS));
    expect(headers[SIGNATURE_HEADER]).toMatch(/^[0-9a-f]{64}$/);
  });

  test("the signature is HMAC-SHA256(secret, timestamp.method.path.rawBody), as any other implementation computes it", async () => {
    const headers = await signRequest(
      N8N_WEBHOOK_SECRET,
      { method: METHOD, path: PATH, rawBody: BODY },
      NOW,
    );

    // Node's own crypto, which is what the n8n side uses. If these two ever
    // disagree, the two ends cannot talk to each other.
    const expected = createHmac("sha256", N8N_WEBHOOK_SECRET)
      .update(`${NOW_SECONDS}.POST./webhook/lendloop-loan-events.${BODY}`)
      .digest("hex");
    expect(headers[SIGNATURE_HEADER]).toBe(expected);
  });

  test("refuses to sign with a missing or short secret", async () => {
    const request = { method: METHOD, path: PATH, rawBody: BODY };

    await expect(signRequest("", request, NOW)).rejects.toThrow(/secret/i);
    await expect(signRequest("short", request, NOW)).rejects.toThrow(/secret/i);
    await expect(
      signRequest(undefined as unknown as string, request, NOW),
    ).rejects.toThrow(/secret/i);
  });
});

describe("verifyRequest accepts", () => {
  test("a request signed with the same secret, method, path, body and a current timestamp", async () => {
    expect(await verifyRequest(await signed())).toEqual({ ok: true });
  });

  test("a body with non-ASCII text (signed as UTF-8 bytes)", async () => {
    const body = JSON.stringify({ toolName: "電動ドリル 🔧 مثقاب" });

    expect(await verifyRequest(await signed(body))).toEqual({ ok: true });
  });

  test("an empty body, which the overdue-loans request has", async () => {
    expect(await verifyRequest(await signed(""))).toEqual({ ok: true });
  });

  test("a timestamp exactly at the age limit, and one slightly ahead (clock skew)", async () => {
    const oldest = await signed(BODY, N8N_WEBHOOK_SECRET, NOW - MAX_AGE_SECONDS * 1000);
    expect(await verifyRequest(oldest)).toEqual({ ok: true });

    const ahead = await signed(
      BODY,
      N8N_WEBHOOK_SECRET,
      NOW + MAX_FUTURE_SKEW_SECONDS * 1000,
    );
    expect(await verifyRequest(ahead)).toEqual({ ok: true });
  });
});

describe("the signature is bound to where the request is going", () => {
  const RESULT = "/automation/reminder-result";

  test("a valid signature replayed to another path is refused", async () => {
    const captured = await signed(BODY, CONVEX_HTTP_SECRET, NOW, {
      method: "POST",
      path: RESULT,
    });
    expect(await verifyRequest(captured)).toEqual({ ok: true });

    for (const elsewhere of [
      "/automation/workflow-error",
      "/automation/overdue-loans",
      "/automation/reminder-result/", // a trailing slash is another path
      "/automation/reminder-resul", // so is a prefix
      "/automation/Reminder-Result", // and another spelling
      "/",
    ]) {
      expect(
        await verifyRequest({ ...captured, path: elsewhere }),
        elsewhere,
      ).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
    }
  });

  test("a request with no body is bound too: the two empty-bodied calls cannot stand in for each other", async () => {
    const list = await signed("", CONVEX_HTTP_SECRET, NOW, {
      method: "POST",
      path: "/automation/overdue-loans",
    });

    expect(await verifyRequest({ ...list, path: RESULT })).toEqual({
      ok: false,
      reason: "BAD_SIGNATURE",
    });
  });

  test("a valid signature replayed with another method is refused", async () => {
    const captured = await signed();

    for (const method of ["GET", "PUT", "DELETE", "PATCH"]) {
      expect(await verifyRequest({ ...captured, method }), method).toEqual({
        ok: false,
        reason: "BAD_SIGNATURE",
      });
    }
  });

  test("a signature made the old way, over timestamp and body only, is refused", async () => {
    const request = await signed();
    const old = createHmac("sha256", N8N_WEBHOOK_SECRET)
      .update(`${NOW_SECONDS}.${BODY}`)
      .digest("hex");
    const headers = new Headers(request.headers);
    headers.set(SIGNATURE_HEADER, old);

    expect(await verifyRequest({ ...request, headers })).toEqual({
      ok: false,
      reason: "BAD_SIGNATURE",
    });
  });

  // The four parts are joined with dots. If a method or a path could itself
  // contain a dot, two different requests could produce the same signed text
  // (path "/a" + body ".b" reads the same as path "/a." + body "b"). So
  // neither may: the method is capital letters, the path is letters, digits,
  // "/", "_" and "-". Then the text can only be taken apart one way.
  describe("the signed text can be read only one way", () => {
    const unsignable: [string, { method: string; path: string }][] = [
      ["a dot in the path", { method: "POST", path: "/automation/a.b" }],
      ["a path ending in a dot", { method: "POST", path: "/a." }],
      ["a query string", { method: "POST", path: "/automation/x?y=1" }],
      ["a percent escape", { method: "POST", path: "/automation/%2e" }],
      ["a path that does not start with /", { method: "POST", path: "automation/x" }],
      ["an empty path", { method: "POST", path: "" }],
      ["a full URL as the path", { method: "POST", path: "https://example.test/x" }],
      ["white space in the path", { method: "POST", path: "/a b" }],
      ["a lower-case method", { method: "post", path: PATH }],
      ["a dot in the method", { method: "PO.ST", path: PATH }],
      ["an empty method", { method: "", path: PATH }],
    ];

    test.each(unsignable)("%s cannot be signed", async (_label, target) => {
      await expect(
        signRequest(N8N_WEBHOOK_SECRET, { ...target, rawBody: BODY }, NOW),
      ).rejects.toThrow(/method|path/i);
    });

    test.each(unsignable)("%s is refused on arrival, before any signature is compared", async (_label, target) => {
      const request = await signed();

      expect(await verifyRequest({ ...request, ...target })).toEqual({
        ok: false,
        reason: "BAD_TARGET",
      });
    });

    test("so the same bytes cannot be claimed for two different requests", async () => {
      // What an attacker would need: sign (path "/a", body ".b") and present
      // it as (path "/a.", body "b"). The second half cannot be verified.
      const captured = await signed(".b", N8N_WEBHOOK_SECRET, NOW, {
        method: "POST",
        path: "/a",
      });

      expect(
        await verifyRequest({ ...captured, path: "/a.", rawBody: "b" }),
      ).toEqual({ ok: false, reason: "BAD_TARGET" });
    });
  });
});

describe("verifyRequest rejects", () => {
  test("a wrong secret", async () => {
    const request = await signed();

    expect(
      await verifyRequest({ ...request, secret: "another-secret-".padEnd(48, "c") }),
    ).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });

  test("the other direction's secret: the two are not interchangeable", async () => {
    const fromConvex = await signed(BODY, N8N_WEBHOOK_SECRET);

    expect(
      await verifyRequest({ ...fromConvex, secret: CONVEX_HTTP_SECRET }),
    ).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });

  test("a body that was changed after signing, even by one character", async () => {
    const request = await signed();

    for (const tampered of [
      BODY.replace("abc123", "abc124"),
      BODY + " ",
      BODY.replace("request_created", "request_approved"),
      "",
    ]) {
      expect(await verifyRequest({ ...request, rawBody: tampered })).toEqual({
        ok: false,
        reason: "BAD_SIGNATURE",
      });
    }
  });

  test("a stale timestamp: more than five minutes old", async () => {
    const stale = await signed(
      BODY,
      N8N_WEBHOOK_SECRET,
      NOW - (MAX_AGE_SECONDS + 1) * 1000,
    );

    // The signature itself is valid; it is refused for its age alone. This
    // is what limits how long a captured request can be replayed.
    expect(await verifyRequest(stale)).toEqual({
      ok: false,
      reason: "STALE_TIMESTAMP",
    });
    expect(MAX_AGE_SECONDS).toBe(300);
  });

  test("a timestamp in the future, beyond the allowance for clock skew", async () => {
    const future = await signed(
      BODY,
      N8N_WEBHOOK_SECRET,
      NOW + (MAX_FUTURE_SKEW_SECONDS + 1) * 1000,
    );

    expect(await verifyRequest(future)).toEqual({
      ok: false,
      reason: "FUTURE_TIMESTAMP",
    });
    const farFuture = await signed(BODY, N8N_WEBHOOK_SECRET, NOW + 3_600_000);
    expect(await verifyRequest(farFuture)).toEqual({
      ok: false,
      reason: "FUTURE_TIMESTAMP",
    });
  });

  test("a fresh timestamp swapped onto an old signature: the timestamp is part of what is signed", async () => {
    const old = await signed(BODY, N8N_WEBHOOK_SECRET, NOW - 3_600_000);
    const replayed = new Headers(old.headers);
    replayed.set(TIMESTAMP_HEADER, String(NOW_SECONDS));

    expect(await verifyRequest({ ...old, headers: replayed })).toEqual({
      ok: false,
      reason: "BAD_SIGNATURE",
    });
  });

  test.each([
    ["no headers at all", []],
    ["the signature header only", [SIGNATURE_HEADER]],
    ["the timestamp header only", [TIMESTAMP_HEADER]],
  ])("missing headers: %s", async (_label, kept) => {
    const request = await signed();
    const headers = new Headers();
    for (const name of kept) {
      headers.set(name, request.headers.get(name)!);
    }

    expect(await verifyRequest({ ...request, headers })).toEqual({
      ok: false,
      reason: "MISSING_HEADERS",
    });
  });

  // (Spaces AROUND a header value never arrive: HTTP strips them.)
  test.each(["", "abc", "1.5e9", "-1781524800", "1781524800.5", "17815 24800", "0x6a2f"])(
    "a timestamp that is not a plain number of seconds: %j",
    async (timestamp) => {
      const request = await signed();
      const headers = new Headers(request.headers);
      headers.set(TIMESTAMP_HEADER, timestamp);

      const result = await verifyRequest({ ...request, headers });

      expect(result.ok).toBe(false);
      // An empty header counts as missing; the rest are malformed.
      expect(["MISSING_HEADERS", "BAD_TIMESTAMP"]).toContain(
        result.ok ? "" : result.reason,
      );
    },
  );

  test.each([
    ["not hex", "z".repeat(64)],
    ["too short", "ab".repeat(16)],
    ["too long", "ab".repeat(40)],
    ["a prefix of the right signature", "prefix"],
    ["upper case", "upper"],
  ])("a malformed signature: %s", async (_label, kind) => {
    const request = await signed();
    const right = request.headers.get(SIGNATURE_HEADER)!;
    const value =
      kind === "prefix"
        ? right.slice(0, 32)
        : kind === "upper"
          ? right.toUpperCase()
          : kind;
    const headers = new Headers(request.headers);
    headers.set(SIGNATURE_HEADER, value);

    expect(await verifyRequest({ ...request, headers })).toEqual({
      ok: false,
      reason: "BAD_SIGNATURE",
    });
  });

  test("everything when the verifying side has no secret configured (fails closed)", async () => {
    const request = await signed();

    for (const secret of ["", undefined as unknown as string, "short"]) {
      expect(await verifyRequest({ ...request, secret })).toEqual({
        ok: false,
        reason: "NO_SECRET",
      });
    }
  });
});
