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

1. **Parity gate, zero tolerance.** Before any timing, every function runs over
   a seeded corpus and its answer is compared with an independent reference in
   [`reference.ts`](reference.ts) (or with the known canonical value). The
   `fuse` benchmark is compared on every sample. One mismatch exits 1 and no
   timing is printed.
2. **Cold.** The first sample of each benchmark, before warm-up.
3. **Warm, interleaved.** Each round samples every benchmark once in turn, so
   machine drift is shared instead of landing on the last benchmark.
4. **Statistics.** min, median, p95, p99 and interquartile range of the warm
   samples, in time per operation.

The `fuse` number is orchestration overhead only: stub agents answer
instantly. A real fusion is dominated by model latency.

Measured results are in the root [`README.md`](../README.md); they are copied
from a Cloudflare container run, never estimated.
