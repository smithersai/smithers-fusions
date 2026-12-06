/** Seeded PRNG (mulberry32) shared by the differential fuzzer, the fuzz targets and the benchmarks. */
export type Rng = {
  next(): number;
  int(n: number): number;
  bool(p?: number): boolean;
  pick<T>(xs: readonly T[]): T;
};

export function rng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number): number => Math.floor(next() * n);
  return {
    next,
    int,
    bool: (p = 0.5) => next() < p,
    pick: <T>(xs: readonly T[]): T => xs[int(xs.length)]!,
  };
}

/** `--name value` / `--name=value` from argv, else the env var, else the default. */
export function numberArg(name: string, envVar: string, fallback: number): number {
  const argv = process.argv.slice(2);
  const flag = `--${name}`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === flag && argv[i + 1] !== undefined) return Number(argv[i + 1]);
    if (arg.startsWith(`${flag}=`)) return Number(arg.slice(flag.length + 1));
  }
  const fromEnv = process.env[envVar];
  return fromEnv !== undefined && fromEnv !== "" ? Number(fromEnv) : fallback;
}
