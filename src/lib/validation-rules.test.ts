/**
 * Keeps docs/contracts/validation-rules.json honest.
 *
 * The inventory is the artifact meant to outlive this TypeScript (a Go rewrite
 * is planned and nothing crosses the repo boundary any more), so a rule added
 * to a schema must not be able to slip past it. Two guards:
 *
 *   1. every message constant referenced by a schema module has a row
 *   2. every row's recorded copy still matches the constant's current value
 *
 * Regenerate with `pnpm rules:extract` when either fails.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { schemaModuleFiles } from "../scripts/schema-oracle.js";

type Rule = { constant: string; copy: string; observedAt: unknown[]; referencedIn: string[] };
const inventory: { rules: Rule[] } = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), "docs/contracts/validation-rules.json"), "utf8"),
);
const byConstant = new Map(inventory.rules.map((r) => [r.constant, r]));

const REF_RE = /\b([A-Z][A-Za-z]*Messages)\.([A-Z0-9_]+)/g;

/** Constants referenced from any schema module, with where they were seen. */
function referencedConstants(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of schemaModuleFiles()) {
    const rel = path.relative(process.cwd(), f).split(path.sep).join("/");
    for (const m of fs.readFileSync(f, "utf8").matchAll(REF_RE)) {
      const id = `${m[1]}.${m[2]}`;
      out.set(id, [...new Set([...(out.get(id) ?? []), rel])]);
    }
  }
  return out;
}

describe("validation rule inventory", () => {
  it("has a row for every message constant referenced by a schema", () => {
    const missing: string[] = [];
    for (const [id, where] of referencedConstants()) {
      if (!byConstant.has(id)) missing.push(`${id}  (referenced in ${where.join(", ")})`);
    }
    expect(
      missing,
      `docs/contracts/validation-rules.json is stale. Run \`pnpm rules:extract\`.\nMissing:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("records the current copy for every constant", async () => {
    // Load every message module except the barrel, which would double-count.
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) && e.name !== "index.ts") files.push(p);
      }
    };
    walk(path.join(process.cwd(), "src/messages"));

    const current = new Map<string, string>();
    for (const f of files) {
      const mod = await import(f);
      for (const [objName, val] of Object.entries(mod)) {
        if (!val || typeof val !== "object" || Array.isArray(val)) continue;
        for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
          if (typeof v === "string") current.set(`${objName}.${k}`, v);
          else if (typeof v === "function") current.set(`${objName}.${k}`, `(template, ${(v as Function).length} arg${(v as Function).length === 1 ? "" : "s"})`);
        }
      }
    }

    const drifted: string[] = [];
    for (const rule of inventory.rules) {
      const now = current.get(rule.constant);
      if (now === undefined) { drifted.push(`${rule.constant}: no longer defined`); continue; }
      if (now !== rule.copy) drifted.push(`${rule.constant}: inventory "${rule.copy}" vs current "${now}"`);
    }
    expect(
      drifted,
      `Validation copy changed without regenerating the inventory. Run \`pnpm rules:extract\`.\n  ${drifted.join("\n  ")}`,
    ).toEqual([]);
  });
});
