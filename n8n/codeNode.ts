// Test helper: runs the JavaScript of an n8n Code node outside n8n.
//
// n8n runs a Code node's text as the body of an async function, with a few
// globals in scope ($env, $input, $(...), ...). This does the same with
// stand-ins for those globals, so a test can feed a node an input and look at
// its real output instead of matching strings in its source.
//
// Only for tests that opt into the Node environment (`@vitest-environment
// node`): it needs `new Function` and node:crypto.
import * as nodeCrypto from "node:crypto";

type Json = Record<string, unknown>;

export type CodeNodeScope = {
  /** The container's environment, as `$env`. */
  env?: Record<string, string>;
  /** The first input item's json, as `$input.first().json`. */
  input?: unknown;
  /** Other nodes' output, as `$('Name').item.json` and `.first().json`. */
  nodes?: Record<string, unknown>;
  /** The request body, as `this.helpers.getBinaryDataBuffer(0, 'data')`. */
  rawBody?: Buffer;
  /** The workflow's saved state, as `$getWorkflowStaticData('global')`. */
  staticData?: Json;
};

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...args: unknown[]) => Promise<unknown>;

/** Runs the node and returns the json of its (first) output item. */
export async function runCodeNode(code: string, scope: CodeNodeScope = {}): Promise<Json> {
  const body = new AsyncFunction(
    "require",
    "$env",
    "$input",
    "$",
    "$getWorkflowStaticData",
    code,
  );
  const item = (json: unknown) => ({ json });
  const context = {
    helpers: {
      getBinaryDataBuffer: async () => {
        if (scope.rawBody === undefined) throw new Error("no binary data");
        return scope.rawBody;
      },
    },
  };
  const output = await body.call(
    context,
    (name: string) => {
      // The only built-in the container allows (NODE_FUNCTION_ALLOW_BUILTIN).
      if (name !== "crypto") throw new Error(`unexpected require: ${name}`);
      return nodeCrypto;
    },
    scope.env ?? {},
    { first: () => item(scope.input) },
    (name: string) => {
      if (!(name in (scope.nodes ?? {}))) throw new Error(`unknown node: ${name}`);
      const found = item(scope.nodes![name]);
      return { item: found, first: () => found };
    },
    () => scope.staticData ?? {},
  );
  const first = Array.isArray(output) ? output[0] : output;
  return (first as { json: Json }).json;
}
