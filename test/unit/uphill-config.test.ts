import { describe, expect, test } from "bun:test";
import { YAML } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..", "..");
const load = (name: string): Record<string, Record<string, unknown>> =>
  YAML.parse(readFileSync(resolve(root, ".agents", "uphill", name), "utf8")) as Record<
    string,
    Record<string, unknown>
  >;

/** Keys of a category that configure the category itself. Every other key is a metric. */
const CATEGORY_FIELDS = new Set(["title", "description", "run"]);

describe(".agents/uphill configuration", () => {
  // Uphill stops at the first YAML error and scores nothing. An unquoted description that
  // contains ": " is such an error, and it kept the Uphill workflow red from its first run.
  test("uphill.yaml parses, and every description is the sentence that was written", () => {
    const config = load("uphill.yaml");
    expect(Object.keys(config)).toEqual(["safety", "verification", "footprint", "documentation"]);
    for (const [category, body] of Object.entries(config)) {
      expect(`${category}: ${typeof body.description}`).toBe(`${category}: string`);
      for (const [metric, value] of Object.entries(body)) {
        if (CATEGORY_FIELDS.has(metric)) continue;
        const description = (value as { description?: unknown }).description;
        expect(`${category}.${metric}: ${typeof description}`).toBe(`${category}.${metric}: string`);
      }
    }
    expect((config.safety!["ts-any-escapes"] as { description: string }).description).toStartWith(
      "Remove `as any`, `: any` and `<any>`",
    );
    expect(config.footprint!.description).toContain("(AGENTS.md: keep modules small");
  });

  test("every category runs a metric script that exists", () => {
    for (const [category, body] of Object.entries(load("uphill.yaml"))) {
      const script = String(body.run).match(/^bun (\.agents\/uphill\/metrics\/[a-z]+\.ts)$/)?.[1];
      expect(`${category}: ${script !== undefined && existsSync(resolve(root, script))}`).toBe(`${category}: true`);
    }
  });

  test("the baseline file names exactly the metrics uphill.yaml defines", () => {
    const metrics = (file: Record<string, Record<string, unknown>>) =>
      Object.entries(file).flatMap(([category, body]) =>
        Object.keys(body)
          .filter((key) => !CATEGORY_FIELDS.has(key))
          .map((metric) => `${category}.${metric}`),
      );
    expect(metrics(load("uphill.baseline.yaml"))).toEqual(metrics(load("uphill.yaml")));
  });
});
