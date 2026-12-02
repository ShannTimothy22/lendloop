// Request signing shared by both directions of the n8n integration.
//
//   signature = hex( HMAC-SHA256( secret, timestamp + "." + rawBody ) )
//
// sent in two headers next to the body. Pure functions on Web Crypto, with no
// Convex imports, so the same file signs outgoing webhooks (Convex -> n8n,
// N8N_WEBHOOK_SECRET) and verifies incoming calls (n8n -> Convex,
// CONVEX_HTTP_SECRET). The n8n side implements the same three lines with
// Node's crypto; hmac.test.ts checks the two agree.
//
// What this gives:
//   - Authenticity: only someone holding the secret can produce the signature.
//   - Integrity: the signature covers the exact bytes of the body.
//   - A replay limit: the timestamp is signed too, and a request is refused
//     once it is more than MAX_AGE_SECONDS old. Within that window a captured
//     request could still be replayed, which is why the write-backs are also
//     idempotent.
//
// What it does not give is secrecy: the body is readable in transit, so the
// transport must be HTTPS.

export const TIMESTAMP_HEADER = "x-lendloop-timestamp";
export const SIGNATURE_HEADER = "x-lendloop-signature";

/** A request older than this is refused: five minutes. */
export const MAX_AGE_SECONDS = 5 * 60;

/**
 * How far ahead of our clock a timestamp may be. In principle none: a
 * timestamp from the future is wrong. In practice the two ends are different
 * machines (Convex's cloud and a Docker VM on a laptop, whose clock drifts),
 * and refusing a request that is two seconds "early" would make the
 * integration fail at random. One minute absorbs that; anything further ahead
 * is refused, so a far-future timestamp cannot be used to mint a signature
 * that stays valid for hours.
 */
export const MAX_FUTURE_SKEW_SECONDS = 60;

/**
 * Shorter secrets are refused outright, on both sides. HMAC is only as strong
 * as its key, and this stops a placeholder such as "secret" or an empty env
 * var from quietly becoming the key. Generate one with `openssl rand -hex 32`.
 */
export const MIN_SECRET_LENGTH = 32;

export type VerifyFailure =
  | "NO_SECRET" // our own configuration is missing: refuse everything
  | "MISSING_HEADERS"
  | "BAD_TIMESTAMP" // not a plain number of seconds
  | "STALE_TIMESTAMP"
  | "FUTURE_TIMESTAMP"
  | "BAD_SIGNATURE";

export type VerifyResult = { ok: true } | { ok: false; reason: VerifyFailure };

function usableSecret(secret: unknown): secret is string {
  return typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(mac), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Compares two strings without stopping at the first difference.
 *
 * A normal `a === b` returns as soon as a character differs, so how long it
 * takes leaks how many leading characters were right, and an attacker who can
 * measure that can guess a signature one character at a time. This always
 * looks at every position and only then answers. The length check may return
 * early: the length of a SHA-256 hex digest is not a secret.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let difference = 0;
  for (let i = 0; i < a.length; i++) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return difference === 0;
}

/**
 * The headers to send with `rawBody`. The body that goes on the wire must be
 * exactly this string: signing an object and letting something else serialize
 * it again would produce different bytes and a signature that does not match.
 */
export async function signRequest(
  secret: string,
  rawBody: string,
  nowMs: number,
): Promise<Record<string, string>> {
  if (!usableSecret(secret)) {
    throw new Error(
      `Signing secret is missing or shorter than ${MIN_SECRET_LENGTH} characters.`,
    );
  }
  const timestamp = String(Math.floor(nowMs / 1000));
  return {
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: await hmacHex(secret, `${timestamp}.${rawBody}`),
  };
}

/**
 * Checks a received request. Returns the reason for a refusal so the caller
 * can log it; the caller must NOT send that reason back, because telling a
 * forger which part was wrong helps them. The answer to the outside is the
 * same 401 for all of them.
 *
 * `rawBody` must be the bytes as received, before any JSON parsing.
 */
export async function verifyRequest(input: {
  secret: string;
  rawBody: string;
  headers: Headers;
  nowMs: number;
}): Promise<VerifyResult> {
  const refuse = (reason: VerifyFailure): VerifyResult => ({
    ok: false,
    reason,
  });

  // Fail closed: with no secret of our own there is nothing to check against,
  // and "no secret" must never mean "no check".
  if (!usableSecret(input.secret)) {
    return refuse("NO_SECRET");
  }
  const timestamp = input.headers.get(TIMESTAMP_HEADER);
  const signature = input.headers.get(SIGNATURE_HEADER);
  if (!timestamp || !signature) {
    return refuse("MISSING_HEADERS");
  }
  // Digits only: Number() would also accept "1e9", " 12", "0x10" and "1.5".
  if (!/^\d{1,12}$/.test(timestamp)) {
    return refuse("BAD_TIMESTAMP");
  }
  const ageSeconds = Math.floor(input.nowMs / 1000) - Number(timestamp);
  if (ageSeconds > MAX_AGE_SECONDS) {
    return refuse("STALE_TIMESTAMP");
  }
  if (ageSeconds < -MAX_FUTURE_SKEW_SECONDS) {
    return refuse("FUTURE_TIMESTAMP");
  }
  // The timestamp is inside the signed message, so it cannot be swapped for a
  // fresh one without the secret.
  const expected = await hmacHex(input.secret, `${timestamp}.${input.rawBody}`);
  if (!constantTimeEqual(signature, expected)) {
    return refuse("BAD_SIGNATURE");
  }
  return { ok: true };
}
