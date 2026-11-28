/**
 * Builds the validation-rule inventory: docs/contracts/validation-rules.{json,md}
 *
 * The API's Zod schemas are the only executable record of these rules. A Go
 * rewrite is planned, nothing crosses the repo boundary any more, and
 * openapi.json does not carry refinements - so this inventory is the artifact
 * that has to outlive the TypeScript.
 *
 * Keyed by message constant name, not schema path: src/messages/<domain>/
 * messages.ts already names every rule, a Go port will re-express that file as
 * a constants block, and the key stays stable where schema paths will not.
 *
 * Three tiers, and the split is honest:
 *   Tier 1  structural facts, introspected from each schema
 *   Tier 1b (schema, path) pairs OBSERVED firing in the oracle baseline -
 *           empirical, not guessed
 *   Tier 2  refinement sites located by static scan; `condition` is left for a
 *           human, because .refine bodies are closures and not introspectable
 *
 * Run: pnpm rules:extract
 */
import fs from "node:fs";
import path from "node:path";
import { BASELINE_PATH, schemaModuleFiles, isZodSchema, type ProbeResult } from "./schema-oracle.js";

process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:5432/t";
const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "docs/contracts");

// ── message index: literal -> candidate constant names ──────────────────────
function messageIndex() {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      // skip the barrel: it re-exports every domain and would double-count
      else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) && p !== path.join(d, "index.ts")) files.push(p);
    }
  };
  walk(path.join(ROOT, "src/messages"));
  return files.filter((f) => path.basename(f) !== "index.ts");
}

const literalToConsts = new Map<string, Set<string>>();
const templateConsts = new Set<string>();
const constToLiteral = new Map<string, string>();
for (const f of messageIndex()) {
  const mod = await import(f);
  for (const [objName, val] of Object.entries(mod)) {
    if (!val || typeof val !== "object" || Array.isArray(val)) continue;
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const id = `${objName}.${k}`;
      if (typeof v === "string") {
        constToLiteral.set(id, v);
        if (!literalToConsts.has(v)) literalToConsts.set(v, new Set());
        literalToConsts.get(v)!.add(id);
      } else if (typeof v === "function") {
        // Template messages, e.g. BID_STEP_MUST_BE_POSITIVE: (label) => ...
        // The produced string varies, so these can never be reverse-mapped
        // from an observed issue; they still need an inventory row.
        templateConsts.add(id);
        const arity = (v as Function).length;
        constToLiteral.set(id, `(template, ${arity} arg${arity === 1 ? "" : "s"})`);
      }
    }
  }
}

/** Prefer the constant whose domain matches the schema module that produced it. */
function resolveConst(message: string, moduleRel: string): string | null {
  // never resolve to a template constant: its rendered text is not its value
  const cands = [...(literalToConsts.get(message) ?? [])].filter((c) => !templateConsts.has(c));
  if (cands.length === 0) return null;
  if (cands.length === 1) return cands[0]!;
  const domain = (moduleRel.match(/src\/lib\/([^/]+)\//)?.[1] ?? "").replace(/-/g, "");
  const scored = cands
    .map((c) => ({ c, score: domain && c.toLowerCase().startsWith(domain.toLowerCase()) ? 2 : 0 }))
    .sort((a, b) => b.score - a.score || a.c.localeCompare(b.c));
  return scored[0]!.c;
}

// ── Tier 1: structural facts per schema ─────────────────────────────────────
// zod 4 moved the internals: `_def.typeName` ("ZodOptional") is gone, replaced
// by `_zod.def.type` ("optional"), with `element` for arrays, `in`/`out` for
// pipes and `checks` carrying `_zod.def.check` names. The pre-migration walk
// read `_def.typeName`, so after the flip every schema described as "" and the
// whole structural section regenerated EMPTY - 967 field facts silently lost,
// the same `_def` hazard that made the oracle probes replay-only.
const def = (s: any) => s?._zod?.def;
const tn = (s: any) => def(s)?.type ?? "";

type FieldFact = { path: string; type: string; required: boolean; nullable: boolean; hasDefault: boolean; hasTransform: boolean; checks: string[] };

function describe(schema: any, prefix = "", depth = 0, out: FieldFact[] = []): FieldFact[] {
  if (!schema || depth > 6) return out;
  let cur = schema, required = true, nullable = false, hasDefault = false, hasTransform = false, guard = 0;
  while (cur && guard++ < 12) {
    const d = def(cur);
    const t = tn(cur);
    if (t === "optional") { required = false; cur = d.innerType; }
    else if (t === "nullable") { nullable = true; cur = d.innerType; }
    else if (t === "default" || t === "prefault") { hasDefault = true; required = false; cur = d.innerType; }
    else if (t === "nonoptional" || t === "readonly" || t === "catch") { cur = d.innerType; }
    // A `.transform()` is a pipe whose `out` is a transform; `.pipe(x)` is one
    // whose `out` is a real schema. Describe the INPUT side either way, since
    // that is the shape a caller has to send.
    else if (t === "pipe") {
      if (tn(d.out) === "transform") hasTransform = true;
      cur = d.in;
    }
    else break;
  }
  const d = def(cur);
  const t = tn(cur);
  if (t === "object") {
    const shape = typeof d.shape === "function" ? d.shape() : d.shape;
    for (const [k, v] of Object.entries(shape ?? {})) describe(v, prefix ? `${prefix}.${k}` : k, depth + 1, out);
    return out;
  }
  if (t === "array") return describe(d.element, `${prefix}.N`, depth + 1, out);
  const checks: string[] = [];
  for (const c of d?.checks ?? []) checks.push(def(c)?.check ?? (c as any)?.kind ?? String(c));
  if (t === "enum") checks.push(`enum(${Object.keys(d.entries ?? d.values ?? {}).length})`);
  if (prefix) out.push({ path: prefix, type: t, required, nullable, hasDefault, hasTransform, checks });
  return out;
}

// ── Tier 2: locate refinement sites statically ──────────────────────────────
const MSG_RE = /\b([A-Z][A-Za-z]*(?:Messages|ValidationMessages))\.([A-Z0-9_]+)/g;
type RefSite = { module: string; line: number; kind: string; constants: string[]; path: string | null };
function refinementSites(): RefSite[] {
  const sites: RefSite[] = [];
  for (const f of schemaModuleFiles(ROOT)) {
    const rel = path.relative(ROOT, f).split(path.sep).join("/");
    const lines = fs.readFileSync(f, "utf8").split("\n");
    lines.forEach((ln, i) => {
      const kind = /\.superRefine\(/.test(ln) ? "superRefine" : /\.refine\(/.test(ln) ? "refine"
        : /addIssue\(/.test(ln) ? "addIssue" : null;
      if (!kind) return;
      const window = lines.slice(i, i + 14).join("\n");
      const constants = [...new Set([...window.matchAll(MSG_RE)].map((m) => `${m[1]}.${m[2]}`))];
      const pathMatch = window.match(/path:\s*\[([^\]]*)\]/);
      sites.push({ module: rel, line: i + 1, kind, constants, path: pathMatch ? pathMatch[1]!.replace(/["'\s]/g, "") : null });
    });
  }
  return sites;
}

// ── Tier 1b: observed (constant -> schema/path) from the oracle baseline ────
const baseline: Record<string, Record<string, ProbeResult>> = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
type Rule = {
  constant: string; copy: string;
  observedAt: { schema: string; path: string; code: string }[];
  refinementSites: { module: string; line: number; kind: string; path: string | null }[];
  /** Modules that reference this constant, when no probe ever triggered it. */
  referencedIn: string[];
  clientCheckable: string;   // filled by a human
  condition: string;         // filled by a human for refinements
};
const rules = new Map<string, Rule>();
const unmapped = new Map<string, Set<string>>();

for (const [schemaKey, probeResults] of Object.entries(baseline)) {
  const moduleRel = schemaKey.split("#")[0]!;
  for (const res of Object.values(probeResults)) {
    if (res.ok) continue;
    for (const issue of res.issues) {
      const id = resolveConst(issue.message, moduleRel);
      if (!id) {
        if (!unmapped.has(issue.message)) unmapped.set(issue.message, new Set());
        unmapped.get(issue.message)!.add(schemaKey);
        continue;
      }
      if (!rules.has(id)) rules.set(id, { constant: id, copy: constToLiteral.get(id)!, observedAt: [], refinementSites: [], referencedIn: [], clientCheckable: "", condition: "" });
      const r = rules.get(id)!;
      if (!r.observedAt.some((o) => o.schema === schemaKey && o.path === issue.path && o.code === issue.code)) {
        r.observedAt.push({ schema: schemaKey, path: issue.path, code: issue.code });
      }
    }
  }
}

// attach refinement sites to their constants; collect sites whose constant never fired
const sites = refinementSites();
const refOnly: RefSite[] = [];
for (const s of sites) {
  if (s.constants.length === 0) { refOnly.push(s); continue; }
  for (const c of s.constants) {
    if (!rules.has(c)) {
      const copy = constToLiteral.get(c);
      if (!copy) continue;
      rules.set(c, { constant: c, copy, observedAt: [], refinementSites: [], referencedIn: [], clientCheckable: "", condition: "" });
    }
    rules.get(c)!.refinementSites.push({ module: s.module, line: s.line, kind: s.kind, path: s.path });
  }
}

// Every constant referenced by a schema module gets a row, even when no probe
// triggered it - several rules need a specific *combination* of fields that
// generic probing cannot reach. That keeps the inventory complete with respect
// to the source, so adding a rule to a schema forces a row here, and the
// observedAt column shows which rows the oracle actually verifies.
{
  const REF_RE = /\b([A-Z][A-Za-z]*Messages)\.([A-Z0-9_]+)/g;
  for (const f of schemaModuleFiles(ROOT)) {
    const rel = path.relative(ROOT, f).split(path.sep).join("/");
    for (const m of fs.readFileSync(f, "utf8").matchAll(REF_RE)) {
      const id = `${m[1]}.${m[2]}`;
      const copy = constToLiteral.get(id);
      if (!copy) continue;
      if (!rules.has(id)) {
        rules.set(id, { constant: id, copy, observedAt: [], refinementSites: [], referencedIn: [], clientCheckable: "", condition: "" });
      }
      const r = rules.get(id)!;
      if (!r.referencedIn.includes(rel)) r.referencedIn.push(rel);
    }
  }
}

// ── structural facts, for the markdown appendix ─────────────────────────────
const structural: Record<string, FieldFact[]> = {};
for (const f of schemaModuleFiles(ROOT)) {
  const rel = path.relative(ROOT, f).split(path.sep).join("/");
  const mod = await import(f);
  for (const [name, val] of Object.entries(mod)) {
    if (!isZodSchema(val)) continue;
    const facts = describe(val);
    if (facts.length) structural[`${rel}#${name}`] = facts;
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// ── carry forward the two hand-authored columns ─────────────────────────────
// Without this the script silently destroyed every `clientCheckable` and
// `condition` ever written, since it rebuilds the file from scratch. That is
// why the columns sat empty: filling them in was pointless by construction.
// Now a regeneration only ever ADDS derived facts.
const JSON_PATH = path.join(OUT_DIR, "validation-rules.json");
if (fs.existsSync(JSON_PATH)) {
  const previous = JSON.parse(fs.readFileSync(JSON_PATH, "utf8")) as {
    rules?: { constant: string; clientCheckable?: string; condition?: string }[];
  };
  for (const old of previous.rules ?? []) {
    const current = rules.get(old.constant);
    if (!current) continue;
    if (old.clientCheckable) current.clientCheckable = old.clientCheckable;
    if (old.condition) current.condition = old.condition;
  }
}

const sorted = [...rules.values()].sort((a, b) => a.constant.localeCompare(b.constant));
fs.writeFileSync(path.join(OUT_DIR, "validation-rules.json"),
  JSON.stringify({
    generatedFrom: "src/__oracle__/baseline.json + static scan of src/lib/**/schemas.ts",
    note: "clientCheckable and condition are hand-authored and are CARRIED FORWARD across regenerations; everything else is derived. Regenerate with `pnpm rules:extract`.",
    rules: sorted,
    structural,
  }, null, 1) + "\n");

// Classify the messages that map to no constant: zod's own built-ins are
// expected and are not "rules"; anything else is validation copy hardcoded in
// a schema, which AGENTS.md forbids.
const ZOD_BUILTIN = [
  /^Expected /, /^Required$/, /^Invalid input/, /^Invalid enum value/, /^Invalid literal/,
  /^Number must be/, /^String must contain/, /^Array must contain/, /^Invalid date/,
  /^Invalid discriminator/, /^Unrecognized key/, /^Invalid$/, /^Invalid email/, /^Invalid url/,
  /^Invalid uuid/, /^Invalid cuid/, /^Invalid regex/, /^Invalid datetime/, /^Too big/, /^Too small/,
  /^Custom$/, /^Invalid function/, /^Invalid intersection/, /^Invalid union/,
];
const hardcoded: { message: string; where: string[] }[] = [];
for (const [m, where] of unmapped) {
  if (ZOD_BUILTIN.some((re) => re.test(m))) continue;
  hardcoded.push({ message: m, where: [...where] });
}
hardcoded.sort((a, b) => a.message.localeCompare(b.message));

// ── markdown ────────────────────────────────────────────────────────────────
const md: string[] = [];
md.push("# Validation rule inventory");
md.push("");
md.push("Generated by `pnpm rules:extract`. **Do not hand-edit the derived columns** —");
md.push("only `client-checkable?` and `condition` are human-authored, and they live in");
md.push("`validation-rules.json`.");
md.push("");
md.push("The API is authoritative. This inventory exists because the Zod schemas are the");
md.push("only executable record of these rules, nothing crosses the repo boundary any more,");
md.push("and `openapi.json` does not carry refinements. Keyed by message constant name");
md.push("because `src/messages/<domain>/messages.ts` already names every rule and that name");
md.push("survives a port to another language, where schema paths will not.");
md.push("");
md.push("| # | constant | copy | observed at (schema → path) | refinement site | verified |");
md.push("|---|---|---|---|---|---|");
sorted.forEach((r, i) => {
  const obs = r.observedAt.slice(0, 3).map((o) => `\`${o.schema.split("#")[1]}\` → \`${o.path}\``).join("<br>")
    + (r.observedAt.length > 3 ? `<br>…+${r.observedAt.length - 3}` : "");
  const ref = r.refinementSites.slice(0, 2).map((x) => `${x.module.replace("src/lib/", "")}:${x.line} (${x.kind})`).join("<br>")
    + (r.refinementSites.length > 2 ? `<br>…+${r.refinementSites.length - 2}` : "");
  md.push(`| ${i + 1} | \`${r.constant}\` | ${r.copy.replace(/\|/g, "\\|").slice(0, 90)} | ${obs || "—"} | ${ref || "—"} | ${r.observedAt.length ? "oracle" : "ref only"} |`);
});
md.push("");
md.push("## Refinement sites with no message constant nearby");
md.push("");
md.push("These carry cross-field logic whose message is built inline or via a variable, so");
md.push("the scan cannot attribute them. They need a hand-written `condition`.");
md.push("");
md.push("| module | line | kind | path |");
md.push("|---|---|---|---|");
for (const s2 of refOnly) md.push(`| ${s2.module.replace("src/lib/", "")} | ${s2.line} | ${s2.kind} | ${s2.path ?? "—"} |`);
md.push("");
md.push("## Validation copy hardcoded in schemas (AGENTS.md violations)");
md.push("");
if (hardcoded.length === 0) md.push("None.");
else {
  md.push("AGENTS.md requires validation copy to live in `src/messages/<domain>/messages.ts`.");
  md.push("These strings are written inline in a schema instead.");
  md.push("");
  md.push("| message | first seen in |");
  md.push("|---|---|");
  for (const h of hardcoded) md.push(`| ${h.message.replace(/\|/g, "\\|").slice(0, 100)} | \`${h.where[0]}\` |`);
}
md.push("");
fs.writeFileSync(path.join(OUT_DIR, "validation-rules.md"), md.join("\n"));

const observed = sorted.filter((r) => r.observedAt.length).length;
const refs = sorted.filter((r) => r.refinementSites.length).length;
console.log(`rules: ${sorted.length}`);
console.log(`  with an observed (schema, path) firing: ${observed}`);
console.log(`  attached to a refinement site:          ${refs}`);
console.log(`  reference-only (no probe triggered it):  ${sorted.filter((r) => !r.observedAt.length).length}`);
console.log(`  template messages (arity > 0):           ${sorted.filter((r) => r.copy.startsWith("(template")).length}`);
console.log(`refinement sites found: ${sites.length} (${refOnly.length} with no message constant on nearby lines)`);
console.log(`issue messages mapping to no constant: ${unmapped.size} (${unmapped.size - hardcoded.length} zod built-ins, ${hardcoded.length} HARDCODED in schemas)`);
for (const h of hardcoded) console.log(`  HARDCODED: "${h.message.slice(0, 64)}"  <- ${h.where[0]}`);
console.log(`structural: ${Object.keys(structural).length} schemas, ${Object.values(structural).reduce((n, f) => n + f.length, 0)} fields`);
