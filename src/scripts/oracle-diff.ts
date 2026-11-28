/**
 * Classifies every difference between the committed baseline and current
 * behaviour. Used to review the zod 3 -> 4 migration: the question is not
 * "did anything change" (zod rewrote its own default messages) but "did any of
 * OUR messages, paths, codes or parsed outputs change".
 */
import fs from "node:fs";
import { BASELINE_PATH } from "./schema-oracle.js";
import { computeBaseline } from "./oracle-generate-baseline.js";

process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:5432/t";

const before = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
const after = await computeBaseline();

// Every message literal defined in src/messages (our copy, as opposed to zod's)
const ours = new Set<string>();
{
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(`${d}/${e.name}`) : e.name.endsWith(".ts") && e.name !== "index.ts" ? [`${d}/${e.name}`] : []);
  for (const f of walk(`${process.cwd()}/src/messages`)) {
    const mod = await import(f);
    for (const v of Object.values(mod)) {
      if (!v || typeof v !== "object") continue;
      for (const m of Object.values(v as Record<string, unknown>)) if (typeof m === "string") ours.add(m);
    }
  }
}

/**
 * zod's own default messages, v3 and v4 wordings. Checked BEFORE "is it one of
 * ours", because a few of our constants collide with zod 3 defaults verbatim
 * (notably "Required"), which would otherwise mis-attribute the change.
 */
const ZOD_DEFAULT = [
  /^Required$/, /^Expected /, /^Invalid input/, /^Invalid enum value/, /^Invalid literal/,
  /^Number must be/, /^String must contain/, /^Array must contain/, /^Invalid date/,
  /^Invalid discriminator/, /^Unrecognized key/, /^Invalid$/, /^Too big/, /^Too small/,
  /^Invalid option/, /^Invalid length/, /^Invalid key/, /^Invalid element/, /^Invalid value/,
  /^Custom$/, /^Invalid union/, /^Invalid email/, /^Invalid URL/, /^Invalid string/,
];
const isZodDefault = (m: string) => ZOD_DEFAULT.some((re) => re.test(m));

type Bucket = "ourMessageChanged" | "zodBuiltinChanged" | "pathChanged" | "codeChanged" | "okFlagChanged" | "dataChanged" | "issueCountChanged";
const counts: Record<Bucket, number> = { ourMessageChanged: 0, zodBuiltinChanged: 0, pathChanged: 0, codeChanged: 0, okFlagChanged: 0, dataChanged: 0, issueCountChanged: 0 };
const samples: Record<Bucket, string[]> = { ourMessageChanged: [], zodBuiltinChanged: [], pathChanged: [], codeChanged: [], okFlagChanged: [], dataChanged: [], issueCountChanged: [] };
const add = (b: Bucket, s: string) => { counts[b]++; if (samples[b].length < 8) samples[b].push(s); };

for (const key of Object.keys(before)) {
  for (const label of Object.keys(before[key])) {
    const a = before[key][label], b = after[key]?.[label];
    if (!b) continue;
    if (a.ok !== b.ok) { add("okFlagChanged", `${key} [${label}] ${a.ok ? "passed->failed" : "failed->passed"}`); continue; }
    if (a.ok && b.ok) {
      if (JSON.stringify(a.data) !== JSON.stringify(b.data))
        add("dataChanged", `${key} [${label}]\n        before: ${JSON.stringify(a.data).slice(0, 110)}\n        after:  ${JSON.stringify(b.data).slice(0, 110)}`);
      continue;
    }
    if (a.ok || b.ok) continue;   // both are failures past this point
    const ai = a.issues, bi = b.issues;
    if (ai.length !== bi.length) { add("issueCountChanged", `${key} [${label}] ${ai.length} -> ${bi.length}`); }
    const n = Math.min(ai.length, bi.length);
    for (let i = 0; i < n; i++) {
      const x = ai[i]!, y = bi[i]!;
      if (x.path !== y.path) add("pathChanged", `${key} [${label}] "${x.path}" -> "${y.path}"`);
      if (x.code !== y.code) add("codeChanged", `${key} [${label}] ${x.code} -> ${y.code}`);
      if (x.message !== y.message) {
        // a change is "ours" only if neither side looks like a zod default
        const wasOurs = ours.has(x.message) && !isZodDefault(x.message) && !isZodDefault(y.message);
        add(wasOurs ? "ourMessageChanged" : "zodBuiltinChanged",
          `${key} [${label}] @${x.path}\n        before: "${x.message.slice(0, 90)}"\n        after:  "${y.message.slice(0, 90)}"`);
      }
    }
  }
}

console.log("=== classification of every baseline difference ===");
for (const [b, n] of Object.entries(counts)) console.log(`  ${b.padEnd(20)} ${n}`);
for (const b of ["ourMessageChanged", "dataChanged", "okFlagChanged", "pathChanged", "codeChanged"] as Bucket[]) {
  if (!counts[b]) continue;
  console.log(`\n--- ${b} (${counts[b]}) ---`);
  for (const s of samples[b]) console.log("      " + s);
}
console.log(`\n--- zodBuiltinChanged samples (${counts.zodBuiltinChanged}) ---`);
for (const s of samples.zodBuiltinChanged.slice(0, 5)) console.log("      " + s);

// Distinct before -> after pairs among zod's own defaults, to size a restoration map.
{
  const pairs = new Map<string, number>();
  for (const key of Object.keys(before)) {
    for (const label of Object.keys(before[key])) {
      const a = before[key][label], b = after[key]?.[label];
      if (!b || a.ok || b.ok) continue;
      const n2 = Math.min(a.issues.length, b.issues.length);
      for (let i = 0; i < n2; i++) {
        const x = a.issues[i], y = b.issues[i]!;
        if (x.message === y.message) continue;
        if (ours.has(x.message) && !isZodDefault(x.message) && !isZodDefault(y.message)) continue;
        const k = `${x.code}\t${x.message}\t->\t${y.message}`;
        pairs.set(k, (pairs.get(k) ?? 0) + 1);
      }
    }
  }
  console.log(`\n=== distinct zod-default message changes: ${pairs.size} ===`);
  for (const [k, n2] of [...pairs.entries()].sort((p, q) => q[1] - p[1]).slice(0, 30)) {
    const [code, bef, , aft] = k.split("\t");
    console.log(`  ${String(n2).padStart(4)}x [${code}]  "${bef}"  ->  "${aft}"`);
  }
}
