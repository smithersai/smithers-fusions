/**
 * Adversarial routing fuzz of `resolveModelSpec`, `resolveAgent`,
 * `createAgentFromAccount` and `buildPanel` (src/agents.ts).
 *
 * String specs come from the differential generator; this target adds what the
 * Lean model does not cover: OBJECT specs with hostile field values (inherited
 * `Object.prototype` names, wrong types) and `buildPanel` over colliding ids.
 * Every resolution must end in a real agent or one of the documented errors;
 * it must never return something that is not an agent.
 */
import { buildPanel, createAgentFromAccount, resolveAgent, resolveModelSpec } from "../../src/agents";
import type { AgentLike, ModelSpec } from "../../src/types";
import type { Rng } from "../../verify/diff/prng";
import { makeRouteHomes, randomSpec } from "../../verify/diff/vectors";
import { check, type FuzzReport, type FuzzTarget } from "./harness";

const PROVIDERS = new Set(["claude-code", "codex", "gemini", "kimi", "antigravity", "anthropic", "openai", "openrouter", "openai-compatible"]);
const HOSTILE = ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__", "prototype", "", " ", "compat", "CODEX", "codex ", "anthropic-api", "made-up"];
const KNOWN_ERRORS = /^Unknown model |needs a model|needs a base URL|^Unsupported account provider/;

const stub = (id?: string): AgentLike => ({ ...(id === undefined ? {} : { id }), async generate() { return { output: {} }; } });

function hostileValue(r: Rng): unknown {
  return r.pick<unknown>([...HOSTILE, ...PROVIDERS, undefined, "m", "vendor/model", "http://127.0.0.1:1/v1"]);
}

function objectSpec(r: Rng): Record<string, unknown> {
  const spec: Record<string, unknown> = {};
  for (const key of ["id", "account", "provider", "model", "baseURL", "apiKey", "configDir", "instructions"]) {
    if (r.bool(0.4)) spec[key] = hostileValue(r);
  }
  return spec;
}

function expectAgentOrKnownError(what: string, input: unknown, resolve: () => unknown): void {
  let agent: unknown;
  try {
    agent = resolve();
  } catch (e) {
    check(e instanceof Error && KNOWN_ERRORS.test(e.message), `${what} threw an undocumented error: ${String(e)}`, input);
    return;
  }
  check(
    typeof agent === "object" && agent !== null && typeof (agent as { generate?: unknown }).generate === "function",
    `${what} returned something that is not an agent`,
    { input, got: String(agent) },
  );
}

export const target: FuzzTarget = {
  name: "routing-specs",
  attacks: "resolveModelSpec / resolveAgent / createAgentFromAccount / buildPanel: hostile specs",
  iterations: 30_000,
  run(r, iterations): FuzzReport {
    const homes = makeRouteHomes();
    let checks = 0;
    try {
      for (let i = 0; i < iterations; i++) {
        const env: NodeJS.ProcessEnv = { SMITHERS_HOME: r.bool() ? homes.full : homes.empty };
        if (r.bool()) env.OPENAI_BASE_URL = "http://127.0.0.1:1/v1";
        switch (r.int(4)) {
          case 0: {
            const spec = randomSpec(r, homes);
            const n = resolveModelSpec(spec);
            check(n.id === spec, "string spec id is not the spec", { spec, n });
            check(n.provider === undefined || PROVIDERS.has(n.provider as string), "string spec parsed to a non-provider", { spec, provider: String(n.provider) });
            check((n.account === undefined) !== (n.provider === undefined), "string spec is not exactly one of account/provider", { spec, n });
            expectAgentOrKnownError("resolveAgent(string)", spec, () => resolveAgent(spec, env));
            checks += 4;
            break;
          }
          case 1: {
            const spec = objectSpec(r);
            const n = resolveModelSpec(spec as ModelSpec);
            check(typeof n.id === "string" || n.id === spec.id, "object spec id is neither a string nor the given id", { spec, id: String(n.id) });
            expectAgentOrKnownError("resolveAgent(object)", spec, () => resolveAgent(spec as ModelSpec, env));
            checks += 2;
            break;
          }
          case 2: {
            const account = { label: "x", provider: hostileValue(r), model: r.bool() ? "m" : undefined, configDir: "/tmp/none" };
            expectAgentOrKnownError("createAgentFromAccount", account, () => createAgentFromAccount(account as never));
            checks += 1;
            break;
          }
          default: {
            const pool = ["a", "b", "a#2", "a#3", "a#2#2", "", "#2"];
            const specs = Array.from({ length: r.int(9) }, () => stub(r.bool(0.9) ? r.pick(pool) : undefined));
            const panel = buildPanel({ panel: specs, env });
            const ids = panel.map((m) => m.id);
            check(panel.length === specs.length, "buildPanel changed the panel size", ids);
            check(new Set(ids).size === ids.length, "buildPanel produced duplicate ids (duplicate smithers task ids)", ids);
            check(panel.every((m, j) => m.agent === specs[j] && m.spec === specs[j]), "buildPanel reordered or replaced a member", ids);
            check(panel.every((m, j) => m.id.startsWith(resolveModelSpec(specs[j]!).id)), "a panel id lost its base id", ids);
            checks += 4;
          }
        }
      }
    } finally {
      homes.cleanup();
    }
    return { iterations, checks };
  },
};
