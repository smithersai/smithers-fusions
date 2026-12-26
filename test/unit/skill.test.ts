import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createCli } from "../../src/cli";

const root = resolve(import.meta.dir, "..", "..");
const read = (...parts: string[]) => readFileSync(resolve(root, ...parts), "utf8");

function frontmatter(content: string): Record<string, string> {
  const block = content.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  if (block === undefined) throw new Error("missing YAML frontmatter block");
  const entries: Record<string, string> = {};
  for (const line of block.split("\n")) {
    const sep = line.indexOf(":");
    if (sep <= 0) throw new Error(`invalid frontmatter line: ${line}`);
    entries[line.slice(0, sep).trim()] = line.slice(sep + 1).trim();
  }
  return entries;
}

/** The fenced `sh` lines of a skill that invoke the CLI, as `[command, ...args]`. */
function documentedCommands(skill: string): string[] {
  const names = new Set<string>();
  for (const match of skill.matchAll(/^\s*smithers-fusions ([a-z]+)\b/gm)) names.add(match[1]!);
  return [...names].sort();
}

describe("agent skill packaging", () => {
  test("skills/smithers-fusions/SKILL.md is the root SKILL.md, byte for byte", () => {
    // `npx skills add smithersai/smithers-fusions` reads the skills/ copy;
    // `smithers-fusions skills add` (incur) reads the root file.
    expect(read("skills", "smithers-fusions", "SKILL.md")).toBe(read("SKILL.md"));
  });

  test("the skill names the CLI it drives", () => {
    const fm = frontmatter(read("skills", "smithers-fusions", "SKILL.md"));
    expect(fm.name).toBe("smithers-fusions");
    expect(fm.command).toBe("smithers-fusions");
    expect(fm.description!.length).toBeGreaterThan(40);
  });

  test("result describes the current phase output, not a full history", () => {
    const example = read("SKILL.md").split("\n").find((line) => line.startsWith("smithers-fusions result "));
    expect(example).toContain("current phase output");
  });

  test("npm publishes both skill locations", () => {
    const pkg = JSON.parse(read("package.json")) as { files: string[] };
    expect(pkg.files).toContain("SKILL.md");
    expect(pkg.files).toContain("skills");
  });

  test("every command the skill teaches is a command the CLI serves", async () => {
    const taught = documentedCommands(read("SKILL.md"));
    expect(taught).toEqual(
      ["fix", "fuse", "implement", "plan", "result", "resume", "review", "status"],
    );
    let help = "";
    await createCli().serve(["--help"], {
      stdout: (chunk: string) => void (help += chunk),
      exit: () => undefined as never,
    });
    for (const name of taught) expect(help).toMatch(new RegExp(`^\\s+${name}\\b`, "m"));
  });

  test("skills add installs the hand-written skill beside the per-command skills", async () => {
    let listed = "";
    await createCli().serve(["skills", "list"], {
      stdout: (chunk: string) => void (listed += chunk),
      exit: () => undefined as never,
    });
    expect(listed).toMatch(/^\s+\S\s+smithers-fusions\s+Run model fusions/m);
    expect(listed).toMatch(/^\s+\S\s+smithers-fusions-plan\s/m);
  });

  test("the README documents the skill and MCP install for each client", () => {
    const readme = read("README.md");
    for (const needle of [
      "npx skills add smithersai/smithers-fusions",
      "smithers-fusions skills add",
      "smithers-fusions mcp add",
      "claude mcp add smithers-fusions -- smithers-fusions --mcp",
      "[mcp_servers.smithers-fusions]",
      '"mcpServers"',
    ]) {
      expect(readme).toContain(needle);
    }
  });
});
