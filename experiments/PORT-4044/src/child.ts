// Runs ONE check in its own process. argv: <check file> <completion token>.
// The token is printed only after the check's function returns, so a process
// that exits early (even with status 0) is never mistaken for a pass.
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, inspect } from "node:util";

const [file, token] = process.argv.slice(2) as [string, string];
let assertions = 0;
class AssertionFailed extends Error {}
const show = (v: unknown): string => inspect(v, { depth: 4, breakLength: Infinity }).slice(0, 300);

const t = {
  ok(value: unknown, message = "expected a truthy value"): void {
    assertions += 1;
    if (!value) throw new AssertionFailed(message);
  },
  equal(actual: unknown, expected: unknown, message = "values differ"): void {
    assertions += 1;
    if (!isDeepStrictEqual(actual, expected)) {
      throw new AssertionFailed(`${message}: got ${show(actual)}, expected ${show(expected)}`);
    }
  },
  async throws(fn: () => unknown, message = "expected a throw"): Promise<void> {
    assertions += 1;
    let threw = false;
    try {
      await fn();
    } catch {
      threw = true;
    }
    if (!threw) throw new AssertionFailed(message);
  },
};
export type CheckApi = typeof t;

let result: { status: "pass" | "fail"; assertions: number; message: string };
try {
  const mod = (await import(pathToFileURL(file).href)) as { default?: (api: CheckApi) => unknown };
  if (typeof mod.default !== "function") throw new Error("check has no default export function");
  await mod.default(t);
  result = { status: "pass", assertions, message: "" };
} catch (error) {
  const text = error instanceof Error ? `${error.name === "Error" ? "" : `${error.name}: `}${error.message}` : show(error);
  result = { status: "fail", assertions, message: text.slice(0, 600) };
}
process.stdout.write(`\n${token} ${JSON.stringify(result)}\n`, () => process.exit(0));
