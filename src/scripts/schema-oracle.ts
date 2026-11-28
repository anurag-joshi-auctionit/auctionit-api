/**
 * Characterization harness for every exported Zod schema.
 *
 * Purpose: the zod 3 -> 4 migration must not change behaviour. Hand-written
 * per-field tests cannot cover 215 schemas, and what matters is not whether a
 * rule is *correct* but whether it *changed*. So we freeze (input -> result)
 * pairs and replay them.
 *
 * Probe inputs are generated once, on zod 3, and committed. They are never
 * regenerated: introspection internals differ between zod 3 and 4, so
 * regenerating post-migration would produce false diffs. Replay only.
 *
 *   pnpm oracle:probes    regenerate probes.json   (one-off, pre-migration)
 *   pnpm oracle:baseline  regenerate baseline.json (after an intended change)
 *
 * The matching test (src/lib/schema-oracle.test.ts) replays probes.json and
 * compares against baseline.json.
 */
import fs from "node:fs";
import path from "node:path";
// The server installs this via src/env.ts; the oracle must model the server,
// otherwise it would freeze messages the app never actually produces.
import { installZodErrorMap } from "../zod-setup.js";

installZodErrorMap();

export const ORACLE_DIR = path.join(process.cwd(), "src/__oracle__");
export const PROBES_PATH = path.join(ORACLE_DIR, "probes.json");
export const BASELINE_PATH = path.join(ORACLE_DIR, "baseline.json");

export type Probe = { label: string; input: unknown };
export type SchemaProbes = { module: string; name: string; probes: Probe[] };
export type ProbeResult =
  | { ok: true; data: unknown }
  | { ok: false; issues: { path: string; code: string; message: string }[] };

/** Deterministic, cycle-safe serialization so diffs are readable and stable. */
export function stable(v: unknown, depth = 0): unknown {
  if (depth > 12) return "<max-depth>";
  if (v === undefined) return "<undefined>";
  if (v === null) return null;
  if (v instanceof Date) return `<Date ${v.toISOString()}>`;
  if (v instanceof Set) return { "<Set>": [...v].map((x) => stable(x, depth + 1)).sort() };
  if (v instanceof Map) return { "<Map>": [...v.entries()].map(([k, x]) => [String(k), stable(x, depth + 1)]) };
  if (Array.isArray(v)) return v.map((x) => stable(x, depth + 1));
  if (typeof v === "bigint") return `<BigInt ${v}>`;
  if (typeof v === "function") return "<function>";
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) out[k] = stable((v as any)[k], depth + 1);
    return out;
  }
  return v;
}

export function runProbe(schema: { safeParse: (i: unknown) => any }, input: unknown): ProbeResult {
  let r: any;
  try {
    r = schema.safeParse(input);
  } catch (e: any) {
    return { ok: false, issues: [{ path: "<throw>", code: "throw", message: String(e?.message ?? e) }] };
  }
  if (r.success) return { ok: true, data: stable(r.data) };
  const issues = (r.error?.issues ?? []).map((i: any) => ({
    path: (i.path ?? []).map(String).join(".") || "<root>",
    code: String(i.code ?? ""),
    message: String(i.message ?? ""),
  }));
  issues.sort((a: any, b: any) =>
    a.path.localeCompare(b.path) || a.code.localeCompare(b.code) || a.message.localeCompare(b.message));
  return { ok: false, issues };
}

/** Discover every module under src/lib that builds Zod schemas. */
export function schemaModuleFiles(root = process.cwd()): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!["node_modules", "dist"].includes(e.name)) walk(p); }
      else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) out.push(p);
    }
  };
  walk(path.join(root, "src/lib"));
  return out.filter((f) => /from "zod"/.test(fs.readFileSync(f, "utf8"))).sort();
}

export function isZodSchema(v: unknown): boolean {
  const s = v as any;
  return !!s && typeof s === "object" && typeof s.safeParse === "function" && !!s._def;
}
