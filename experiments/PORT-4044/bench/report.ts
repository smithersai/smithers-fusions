// bun experiments/PORT-4044/bench/report.ts <out.json>...   Confusion counts per arm.
type Row = {
  name: string; good: boolean;
  a: { lgtm: boolean; promptHash: string; calls: number };
  b: { promptHash: string; calls: number; suite: boolean };
  c: { lgtm: boolean; calls: number; byPanel: boolean[] };
};
const files = await Promise.all(process.argv.slice(2).map(async (f) => (await Bun.file(f).json()) as { task: string; rows: Row[] }));
const all = files.flatMap((f) => f.rows);
const good = all.filter((r) => r.good).length;
const bad = all.length - good;
console.log(`trees ${all.length}: ${good} behave like the reference, ${bad} do not`);
const line = (label: string, says: (r: Row) => boolean): void => {
  const falseLgtm = all.filter((r) => !r.good && says(r)).length;
  const falseReject = all.filter((r) => r.good && !says(r)).length;
  const balanced = 100 - (50 * falseLgtm) / bad - (50 * falseReject) / good;
  console.log(`${label.padEnd(44)} false LGTM ${falseLgtm}/${bad}  false reject ${falseReject}/${good}  balanced accuracy ${balanced.toFixed(1)}%`);
};
line("A original, stub reviewer says yes", (r) => r.a.lgtm);
line("B existing test suite as the gate", (r) => r.b.suite);
for (const n of [1, 2, 3]) line(`C evidence, panel of ${n}`, (r) => r.c.byPanel[n - 1]!);
for (const f of files) {
  const distinct = (pick: (r: Row) => string): number => new Set(f.rows.map(pick)).size;
  console.log(`${f.task}: ${f.rows.length} trees; distinct review prompt sets: A ${distinct((r) => r.a.promptHash)}, B ${distinct((r) => r.b.promptHash)}; model calls per review A ${f.rows[0]!.a.calls} B ${f.rows[0]!.b.calls} C ${f.rows[0]!.c.calls}`);
  for (const r of f.rows) if (r.good !== r.c.lgtm) console.log(`   C wrong (${r.good ? "false reject" : "false LGTM"}): ${r.name}`);
}
