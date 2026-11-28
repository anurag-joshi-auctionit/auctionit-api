/**
 * Guards against SILENT MESSAGE MERGES during the zod 3 -> 4 migration.
 *
 * 13 sites had different required_error and invalid_type_error messages. The
 * correct v4 form keeps both via a function; a naive collapse to a single
 * `error` would be type-correct and invisible to tsc, losing one of the two
 * strings. So compare, per file, the SET of message constants referenced
 * before and after. Any file whose set shrank lost a message.
 *
 *   pnpm rules:msgdiff <git-ref>
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { schemaModuleFiles } from "./schema-oracle.js";

const ref = process.argv[2] ?? "HEAD";
const RE = /\b([A-Z][A-Za-z]*Messages)\.([A-Z0-9_]+)/g;
const setOf = (src: string) => new Set([...src.matchAll(RE)].map((m) => `${m[1]}.${m[2]}`));

let shrank = 0, grew = 0, same = 0, missingBefore = 0;
for (const f of schemaModuleFiles()) {
  const rel = path.relative(process.cwd(), f).split(path.sep).join("/");
  let before: string;
  try {
    before = execSync(`git show ${ref}:${rel}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch { missingBefore++; continue; }
  const a = setOf(before), b = setOf(fs.readFileSync(f, "utf8"));
  const lost = [...a].filter((x) => !b.has(x));
  const gained = [...b].filter((x) => !a.has(x));
  if (lost.length) {
    shrank++;
    console.log(`  LOST in ${rel}:`);
    for (const l of lost) console.log(`      - ${l}`);
  } else if (gained.length) { grew++; } else { same++; }
}
console.log(`\n  files unchanged: ${same}  gained: ${grew}  SHRANK: ${shrank}  (not in ${ref}: ${missingBefore})`);
console.log(shrank === 0
  ? "  ✅ no file lost a message constant - no silent merge"
  : "  ❌ a file lost a message constant; a required/invalid pair was probably collapsed");
process.exit(shrank === 0 ? 0 : 1);
