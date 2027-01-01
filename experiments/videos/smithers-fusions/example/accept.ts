/**
 * Acceptance checks for the tutorial's rate limiter: capacity 5, refill 1/s.
 *   bun accept.ts <path-to-limiter.ts>     exits 1 when any check fails
 * The scripted reviewers in panel.ts run these same checks.
 */
import { resolve } from "node:path";

export type Check = { id: string; want: number; got: number; ok: boolean };
type Factory = (capacity: number, perSecond: number) => (nowSeconds: number) => boolean;

function admitted(limiter: (now: number) => boolean, at: number, requests: number): number {
  let n = 0;
  for (let i = 0; i < requests; i++) if (limiter(at)) n++;
  return n;
}

export async function runChecks(path: string): Promise<Check[]> {
  // The query defeats the module cache: the panel server outlives several edits.
  const { createLimiter } = (await import(`${resolve(path)}?at=${performance.now()}`)) as { createLimiter: Factory };
  const burst = admitted(createLimiter(5, 1), 0, 100);
  const refill = createLimiter(5, 1);
  admitted(refill, 0, 100);
  const refilled = admitted(refill, 2, 100);
  const idle = admitted(createLimiter(5, 1), 60, 100);
  return [
    { id: "burst", want: 5, got: burst },
    { id: "refill", want: 2, got: refilled },
    { id: "idle", want: 5, got: idle },
  ].map((c) => ({ ...c, ok: c.want === c.got }));
}

if (import.meta.main) {
  const checks = await runChecks(process.argv[2]!);
  for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.id} want=${c.want} got=${c.got}`);
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}
