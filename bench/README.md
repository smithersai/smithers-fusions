# Benchmarks

```sh
bun bench/run.ts                       # 30 interleaved warm rounds
bun bench/run.ts --rounds 15 --json bench-results.json
```

`bench/run.ts` measures the pure decision functions a CLI call runs
(`deriveStateFromOutputs`, `resolveModelSpec`, `assignPanelIds`, `tableNameFor`,
`coerceToSchema`) and one end-to-end `fuse()` through the real smithers runtime
with stub agents.

## Method

1. **Parity gate.** Before timing, compare the pure functions against
   [independent references](reference.ts) on seeded inputs or, for
   `coerceToSchema`, against fixed expected values. Check `fuse` during
   every sample. A mismatch exits with status 1 and suppresses the timings.
2. **Cold.** This column reports the first timed sample after the parity
   gate and before five warm-up passes. The gate has already exercised the
   pure functions, so the sample does not measure process startup.
3. **Warm, interleaved.** Each round samples every benchmark once in turn, so
   machine drift is shared instead of landing on the last benchmark.
4. **Statistics.** min, median, p95, p99 and interquartile range of the warm
   samples, in time per operation.

The `fuse` number is orchestration overhead only: stub agents answer
instantly. A real fusion is dominated by model latency.

Measured results are in the root [`README.md`](../README.md); they are copied
from a Cloudflare container run, never estimated.
