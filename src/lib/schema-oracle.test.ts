/**
 * Behavioural oracle for all exported Zod schemas.
 *
 * Replays the frozen probes in src/__oracle__/probes.json and asserts the
 * results still match src/__oracle__/baseline.json. Any difference in parsed
 * output, issue message, issue code or issue path fails here.
 *
 * This is what makes the zod 3 -> 4 migration safe: tsc catches the API
 * changes, this catches the behaviour changes - especially the inference
 * shifts around .default(), .transform() and z.preprocess() that tsc cannot
 * see. If a diff is intended, regenerate with `pnpm oracle:baseline` and
 * justify every entry in the review.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { BASELINE_PATH, PROBES_PATH, runProbe, type ProbeResult, type SchemaProbes } from "../scripts/schema-oracle.js";

const probes: SchemaProbes[] = JSON.parse(fs.readFileSync(PROBES_PATH, "utf8"));
const baseline: Record<string, Record<string, ProbeResult>> = JSON.parse(
  fs.readFileSync(BASELINE_PATH, "utf8"),
);

const byModule = new Map<string, SchemaProbes[]>();
for (const sp of probes) {
  const list = byModule.get(sp.module) ?? [];
  list.push(sp);
  byModule.set(sp.module, list);
}

it("probes and baseline cover the same schemas", () => {
  const probeKeys = probes.map((p) => `${p.module}#${p.name}`).sort();
  expect(Object.keys(baseline).sort()).toEqual(probeKeys);
});

for (const [module, schemas] of [...byModule.entries()].sort()) {
  describe(module, () => {
    for (const sp of schemas) {
      const key = `${sp.module}#${sp.name}`;
      it(sp.name, async () => {
        const mod: Record<string, unknown> = await import(
          `${process.cwd()}/${sp.module.replace(/\.ts$/, ".js")}`
        );
        const schema = mod[sp.name] as { safeParse: (i: unknown) => unknown };
        expect(schema, `${key} is no longer exported`).toBeDefined();
        const actual: Record<string, ProbeResult> = {};
        for (const p of sp.probes) actual[p.label] = runProbe(schema as never, p.input);
        expect(actual).toEqual(baseline[key]);
      });
    }
  });
}
