// Request signing shared by both directions of the n8n integration.
//
//   signature = hex( HMAC-SHA256( secret,
//                 timestamp + "." + method + "." + path + "." + rawBody ) )
//
// sent in two headers next to the body. Pure functions on Web Crypto, with no
// Convex imports, so the same file signs outgoing webhooks (Convex -> n8n,
// N8N_WEBHOOK_SECRET) and verifies incoming calls (n8n -> Convex,
// CONVEX_HTTP_SECRET). The n8n side implements the same lines with Node's
// crypto; n8n/signing.test.ts runs both and has each check the other.
//
// What this gives:
//   - Authenticity: only someone holding the secret can produce the signature.
//   - Integrity: the signature covers the exact bytes of the body.
//   - Binding to one endpoint: the method and the path are signed too. A
//     captured request is valid only where it was sent; presented at another
//     endpoint, the receiver computes a different signature and refuses it.
//     The receiver always uses the method and path IT was called with (or,
//     in n8n, the ones its webhook is served at), never a value the request
//     states about itself.
//   - A replay limit: the timestamp is signed too, and a request is refused
//     once it is more than MAX_AGE_SECONDS old. Within that window the same
//     request can still be replayed to the same endpoint, which is why every
//     endpoint is also idempotent.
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
  | "BAD_TARGET" // a method or path that can never have been signed
  | "MISSING_HEADERS"
  | "BAD_TIMESTAMP" // not a plain number of seconds
  | "STALE_TIMESTAMP"
  | "FUTURE_TIMESTAMP"
  | "BAD_SIGNATURE";

export type VerifyResult = { ok: true } | { ok: false; reason: VerifyFailure };

function usableSecret(secret: unknown): secret is string {
  return typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH;
}

// The parts of the signed text are joined with dots, so the parts before the
// body must not contain one. Otherwise two different requests could produce
// the same text: path "/a" with body ".b" would read exactly like path "/a."
// with body "b", and a signature for one would pass for the other. With the
// timestamp all digits, the method all capitals and the path free of dots,
// the text can be taken apart in only one way.
//
// The path rule also keeps out a query string and percent escapes, so there
// is one spelling of each path and nothing unsigned travels in it.
const METHOD_PATTERN = /^[A-Z]{1,10}$/;
const PATH_PATTERN = /^\/[A-Za-z0-9/_-]{0,200}$/;

/** Whether a URL path can be signed at all. Used to check configuration. */
export function isSignablePath(path: unknown): path is string {
  return typeof path === "string" && PATH_PATTERN.test(path);
}

function signableTarget(method: unknown, path: unknown): boolean {
  return (
    typeof method === "string" && METHOD_PATTERN.test(method) && isSignablePath(path)
  );
}

/** The exact text the HMAC is computed over. */
function signedText(
  timestamp: string,
  request: { method: string; path: string; rawBody: string },
): string {
  return `${timestamp}.${request.method}.${request.path}.${request.rawBody}`;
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
 * The headers to send with a request.
 *
 * `method` and `path` say where it is going: the HTTP method in capitals and
 * the path of the URL ("/webhook/lendloop-loan-events"), without host or
 * query. `rawBody` must be exactly the string that goes on the wire: signing
 * an object and letting something else serialize it again would produce
 * different bytes and a signature that does not match.
 */
export async function signRequest(
  secret: string,
  request: { method: string; path: string; rawBody: string },
  nowMs: number,
): Promise<Record<string, string>> {
  if (!usableSecret(secret)) {
    throw new Error(
      `Signing secret is missing or shorter than ${MIN_SECRET_LENGTH} characters.`,
    );
  }
  if (!signableTarget(request.method, request.path)) {
    throw new Error("Cannot sign: the method or the path is not a plain one.");
  }
  const timestamp = String(Math.floor(nowMs / 1000));
  return {
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: await hmacHex(secret, signedText(timestamp, request)),
  };
}

/**
 * Checks a received request. Returns the reason for a refusal so the caller
 * can log it; the caller must NOT send that reason back, because telling a
 * forger which part was wrong helps them. The answer to the outside is the
 * same 401 for all of them.
 *
 * `method` and `path` must be the ones this endpoint was actually called
 * with, taken from the request line by the server, not from a header or the
 * body. `rawBody` must be the bytes as received, before any JSON parsing.
 */
export async function verifyRequest(input: {
  secret: string;
  method: string;
  path: string;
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
  // Nothing could have been signed for such a target, so there is nothing to
  // compare. Refused before any signature work.
  if (!signableTarget(input.method, input.path)) {
    return refuse("BAD_TARGET");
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
  // The timestamp, the method and the path are inside the signed message, so
  // none of them can be swapped for another without the secret.
  const expected = await hmacHex(input.secret, signedText(timestamp, input));
  if (!constantTimeEqual(signature, expected)) {
    return refuse("BAD_SIGNATURE");
  }
  return { ok: true };
}
