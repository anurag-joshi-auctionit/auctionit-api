/**
 * Replays the committed probes through every schema and writes baseline.json.
 *
 * Run this only when a behaviour change is intended; the diff is the review
 * artifact. During the zod 3 -> 4 migration the baseline must NOT be
 * regenerated until the diff has been read and each entry justified.
 */
import fs from "node:fs";
import {
  BASELINE_PATH, ORACLE_DIR, PROBES_PATH, runProbe, type ProbeResult, type SchemaProbes,
} from "./schema-oracle.js";

process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:5432/t";

export async function computeBaseline(): Promise<Record<string, Record<string, ProbeResult>>> {
  const probes: SchemaProbes[] = JSON.parse(fs.readFileSync(PROBES_PATH, "utf8"));
  const mods = new Map<string, Record<string, unknown>>();
  const out: Record<string, Record<string, ProbeResult>> = {};
  for (const sp of probes) {
    if (!mods.has(sp.module)) {
      mods.set(sp.module, await import(`${process.cwd()}/${sp.module.replace(/\.ts$/, ".js")}`));
    }
    const schema = mods.get(sp.module)![sp.name] as any;
    const key = `${sp.module}#${sp.name}`;
    out[key] = {};
    for (const p of sp.probes) out[key][p.label] = runProbe(schema, p.input);
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const baseline = await computeBaseline();
  fs.mkdirSync(ORACLE_DIR, { recursive: true });
  fs.writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 1) + "\n");
  const schemas = Object.keys(baseline).length;
  const results = Object.values(baseline).reduce((n, r) => n + Object.keys(r).length, 0);
  const ok = Object.values(baseline).reduce((n, r) => n + Object.values(r).filter((x) => x.ok).length, 0);
  const issues = Object.values(baseline).reduce(
    (n, r) => n + Object.values(r).reduce((m, x) => m + (x.ok ? 0 : x.issues.length), 0), 0);
  console.log(`baseline written: ${schemas} schemas, ${results} probe results`);
  console.log(`  ${ok} success results, ${results - ok} failure results, ${issues} frozen issues (message + path)`);
  console.log(`  ${(fs.statSync(BASELINE_PATH).size / 1024).toFixed(0)} KB`);
}
