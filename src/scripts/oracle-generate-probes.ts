/**
 * One-off probe generator. Run on zod 3, BEFORE the migration; the output is
 * committed and never regenerated (zod 4 introspects differently, which would
 * create false diffs). See src/scripts/schema-oracle.ts for the rationale.
 */
import fs from "node:fs";
import path from "node:path";
import {
  ORACLE_DIR, PROBES_PATH, isZodSchema, schemaModuleFiles, runProbe,
  type SchemaProbes, type Probe,
} from "./schema-oracle.js";

process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:5432/t";

/**
 * Values tried against a leaf schema; the first that parses wins.
 *
 * Ordering is key-aware because several schemas carry cross-field rules that
 * per-field synthesis cannot see: `end`/`to`/`due` fields must sort after
 * `start`/`from` ones, and a number of date fields are rejected if in the
 * future. Defaulting to past dates satisfies the "not a future date" rules;
 * the early/late split satisfies the ordering rules.
 */
function candidatesFor(key?: string): unknown[] {
  const k = key ?? "";
  const isLate = /(end|_to$|^to$|due|until|expiry|valid_?to)/i.test(k);
  const isStart = /(start|_from$|^from$|since|valid_?from)/i.test(k);
  const EARLY = ["2020-01-01", "00:00:01", "2020-01-01T00:00:01.000Z"];
  const LATE = ["2020-12-31", "23:59:59", "2020-12-31T23:59:59.000Z"];
  const dates = isLate ? [...LATE, ...EARLY] : isStart ? [...EARLY, ...LATE] : [...EARLY, ...LATE];
  return [
    "ABCDE1234F",                    // PAN
    "22AAAAA0000A1Z5",               // GSTIN
    "ABCD12345E",                    // TAN
    "HDFC0001234",                   // IFSC
    "Passw0rd!x",                    // password complexity
    "9876543210",                    // Indian mobile
    "560001",                        // pincode
    "a@b.com",                       // email
    ...dates,
    "2030-01-01", "2030-12-31",      // future, for rules that require it
    "https://example.com",
    "x", "1", "0",
    1, 0, -1, 1.5,
    true, false,
    [], [1], ["x"],
    {},
  ];
}

const tn = (s: any): string => s?._def?.typeName ?? "";

const STRUCTURAL = new Set([
  "ZodObject", "ZodArray", "ZodDiscriminatedUnion", "ZodRecord", "ZodLazy", "ZodTuple",
]);

/** Unwrap optional/nullable/effects/pipeline to find the underlying type. */
function coreType(s: any, guard = 0): any {
  if (!s || guard > 10) return s;
  const t = tn(s);
  if (t === "ZodOptional" || t === "ZodNullable") return coreType(s._def.innerType, guard + 1);
  if (t === "ZodEffects") return coreType(s._def.schema, guard + 1);
  if (t === "ZodPipeline") return coreType(s._def.in, guard + 1);
  return s;
}

function synth(schema: any, depth = 0, key?: string): unknown {
  if (depth > 8 || !schema) return undefined;
  // Omit defaulted values entirely so the default itself is exercised.
  if (tn(schema) === "ZodDefault") return undefined;

  const core = coreType(schema);
  const ct = tn(core);

  // Composite shapes must be built structurally; candidates cannot invent them.
  if (STRUCTURAL.has(ct)) {
    if (ct === "ZodObject") {
      const shape = typeof core._def.shape === "function" ? core._def.shape() : core._def.shape;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(shape ?? {})) {
        const val = synth(v, depth + 1, k);
        if (val !== undefined) out[k] = val;
      }
      return out;
    }
    if (ct === "ZodArray") {
      const el = synth(core._def.type, depth + 1, key);
      return el === undefined ? [] : [el];
    }
    if (ct === "ZodTuple") {
      return (core._def.items ?? []).map((i: any) => synth(i, depth + 1, key));
    }
    if (ct === "ZodDiscriminatedUnion") {
      const opts = [...(core._def.options?.values?.() ?? core._def.options ?? [])];
      return opts.length ? synth(opts[0], depth + 1, key) : undefined;
    }
    if (ct === "ZodRecord") return {};
    if (ct === "ZodLazy") { try { return synth(core._def.getter(), depth + 1, key); } catch { return undefined; } }
  }

  // Leaf (possibly wrapped in refine/transform): try candidates against the
  // OUTER schema, so a value must satisfy the wrapper's checks too.
  for (const c of candidatesFor(key)) {
    try { if (schema.safeParse(c).success) return c; } catch { /* keep trying */ }
  }
  // Fall back to the inner type's shape for unions/enums/literals.
  if (ct === "ZodUnion") {
    for (const o of core._def.options ?? []) {
      const v = synth(o, depth + 1, key);
      if (v !== undefined) { try { if (schema.safeParse(v).success) return v; } catch {} }
    }
    return synth((core._def.options ?? [])[0], depth + 1, key);
  }
  if (ct === "ZodLiteral") return core._def.value;
  if (ct === "ZodEnum") return (core._def.values ?? [])[0];
  if (ct === "ZodNativeEnum") return Object.values(core._def.values ?? {})[0];
  if (ct === "ZodString") return "x";
  if (ct === "ZodNumber") return 1;
  if (ct === "ZodBoolean") return true;
  return undefined;
}

/** Same shape as synth-valid but every leaf replaced by a type-mismatched value. */
function synthWrong(schema: any, depth = 0): unknown {
  const t = tn(schema);
  if (t === "ZodObject") {
    const shape = typeof schema._def.shape === "function" ? schema._def.shape() : schema._def.shape;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(shape ?? {})) out[k] = Symbol.iterator in Object(0) ? { unexpected: true } : 0;
    return out;
  }
  return { unexpected: true };
}

const files = schemaModuleFiles();
const all: SchemaProbes[] = [];
let synthOk = 0, synthFail = 0;
const failures: string[] = [];

for (const f of files) {
  const rel = path.relative(process.cwd(), f).split(path.sep).join("/");
  const mod = await import(f);
  for (const [name, val] of Object.entries(mod)) {
    if (!isZodSchema(val)) continue;
    const s = val as any;
    const probes: Probe[] = [
      { label: "undefined", input: undefined },
      { label: "null", input: null },
    ];
    if (tn(s) === "ZodObject" || tn(s) === "ZodEffects" || tn(s) === "ZodDiscriminatedUnion") {
      probes.push({ label: "empty-object", input: {} });
    }
    const valid = synth(s);
    probes.push({ label: "synth-valid", input: valid });
    const validOk = runProbe(s, valid).ok;
    if (validOk) synthOk++; else { synthFail++; failures.push(`${rel}#${name}`); }
    probes.push({ label: "wrong-types", input: synthWrong(s) });

    // Per-field degradations, derived from a base-valid payload.
    //
    // This matters because zod skips .superRefine when the base object parse
    // fails, so the `{}` probe only ever surfaces base-level messages. Every
    // cross-field rule needs a payload that is valid except for one field.
    if (validOk && valid && typeof valid === "object" && !Array.isArray(valid)) {
      for (const field of Object.keys(valid as Record<string, unknown>).sort()) {
        const omitted = { ...(valid as Record<string, unknown>) };
        delete omitted[field];
        probes.push({ label: `omit:${field}`, input: omitted });

        const cur = (valid as Record<string, unknown>)[field];
        let degraded: unknown = null;
        if (typeof cur === "string") degraded = "";
        else if (typeof cur === "number") degraded = 0;
        else if (typeof cur === "boolean") degraded = !cur;
        else if (Array.isArray(cur)) degraded = [];
        probes.push({ label: `degrade:${field}`, input: { ...(valid as Record<string, unknown>), [field]: degraded } });
      }
    }
    all.push({ module: rel, name, probes });
  }
}

fs.mkdirSync(ORACLE_DIR, { recursive: true });
all.sort((a, b) => a.module.localeCompare(b.module) || a.name.localeCompare(b.name));
fs.writeFileSync(PROBES_PATH, JSON.stringify(all, null, 1) + "\n");

const totalProbes = all.reduce((n, s) => n + s.probes.length, 0);
console.log(`modules: ${files.length}  schemas: ${all.length}  probes: ${totalProbes}`);
console.log(`synth-valid parses: ${synthOk} ok / ${synthFail} fail (${Math.round((100 * synthOk) / (synthOk + synthFail))}% exercise a success path)`);
if (failures.length) {
  console.log(`\nschemas with no synthesized success path (${failures.length}) — their probes still freeze the failure messages:`);
  for (const x of failures.slice(0, 25)) console.log("  " + x);
  if (failures.length > 25) console.log(`  ... and ${failures.length - 25} more`);
}
