import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeReport, readReport, reportsText } from "../src/application/link-report.js";
import { FileReportStore, MAX_CASES } from "../src/infrastructure/storage/report-store.js";

const dir = mkdtempSync(join(tmpdir(), "diffmap-reports-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** What the review page sends for "this call that leaves out the optional argument is not listed". */
const MISSING = {
  kind: "missing",
  calls: "exact",
  target: { ext: ".ts", kind: "method", status: "modified", inType: true, exported: true, isStatic: false, isAsync: false, params: { total: 2, optional: 1, rest: false }, usages: 1 },
  site: { ext: ".ts", place: "other-folder", form: "this-field", shape: "call", args: 1, imported: "not-imported", inDiff: true, tag: null },
};

describe("linking reports", () => {
  it("keep only the listed fields and values: no code, names or paths can be stored", () => {
    const sneaky = {
      ...MISSING,
      code: "const secret = process.env.TOKEN",
      target: { ...MISSING.target, kind: "save(id: number, force?: boolean)", name: "OrderService.save", path: "src/orders/order.service.ts" },
      site: { ...MISSING.site, ext: "src/x.ts", form: "this.orders.save(1)", text: "this.orders.save(1)" },
    };
    expect(readReport(sneaky)).toBeNull(); // the site's "extension" is a path: not a report
    const r = readReport({ ...sneaky, site: { ...sneaky.site, ext: ".ts" } })!;
    const stored = JSON.stringify(r);
    for (const bit of ["secret", "TOKEN", "OrderService", "order.service", "save", "src/", "orders"]) expect(stored).not.toContain(bit);
    expect(r.target.kind).toBe("other"); // an unknown kind becomes "other"
    expect(r.site.form).toBe("other");
    expect(Object.keys(r).sort()).toEqual(["calls", "kind", "site", "target"]);
  });

  it("reject what is not a report, and bound the numbers", () => {
    expect(readReport(null)).toBeNull();
    expect(readReport({ ...MISSING, kind: "spam" })).toBeNull();
    expect(readReport({ ...MISSING, target: { ...MISSING.target, ext: "ts" } })).toBeNull();
    const r = readReport({ ...MISSING, target: { ...MISSING.target, params: { total: 1, optional: 3 } }, site: { ...MISSING.site, args: -1 } })!;
    expect(r.target.params).toBeNull(); // more optional than total: not believed
    expect(r.site.args).toBeNull();
    expect(readReport({ ...MISSING, kind: "wrong", site: { ...MISSING.site, tag: "type" } })!.site.tag).toBe("type");
  });

  it("read as a case in words, and all of them as one text to copy", () => {
    const r = readReport(MISSING)!;
    expect(describeReport(r, 1)).toBe([
      "1. Missing usage (a real use that is not listed) — calls found exactly (TypeScript compiler)",
      "   Symbol: method in TypeScript (.ts), modified, member of a type, exported; 2 parameters, 1 optional or with a default; diffmap listed 1 usage.",
      "   Use: a call on a field `this.field.name(…)` with 1 argument, in TypeScript (.ts), in another folder; no import of the name in that file (DI, global, injected or a member).",
    ].join("\n"));
    const text = reportsText([{ ...r, count: 3, first: 1, last: 2 }], "0.1.0");
    expect(text).toContain("diffmap 0.1.0: 3 linking reports from reviewers, 1 distinct case.");
    expect(text).toContain("1. Missing usage (a real use that is not listed) ×3");
  });

  it("are kept once per shape, with how many times, newest first", () => {
    const path = join(dir, "link-reports.json");
    const store = new FileReportStore(path);
    store.add(readReport(MISSING)!, 1000);
    store.add(readReport({ ...MISSING, kind: "wrong", site: { ...MISSING.site, tag: "call" } })!, 2000);
    store.add(readReport(MISSING)!, 3000);
    const list = new FileReportStore(path).list(); // read back from the file
    expect(list.map((c) => [c.kind, c.count, c.first, c.last])).toEqual([["missing", 2, 1000, 3000], ["wrong", 1, 2000, 2000]]);
    expect(readFileSync(path, "utf8")).not.toMatch(/save|order/i);
    store.clear();
    expect(store.list()).toEqual([]);
  });

  it("keep at most 100 cases, dropping the one reported longest ago", () => {
    expect(MAX_CASES).toBe(100);
    const store = new FileReportStore(join(dir, "capped.json"));
    // 101 different cases (diffmap listed a different number of usages for each), case 0 first.
    const nth = (i: number) => readReport({ ...MISSING, target: { ...MISSING.target, usages: i } })!;
    for (let i = 0; i < 100; i++) store.add(nth(i), 1000 + i);
    store.add(nth(1), 5000); // case 1 is reported again: it is kept
    store.add(nth(100), 6000);
    const kept = store.list().map((c) => c.target.usages);
    expect(kept).toHaveLength(100);
    expect(kept).not.toContain(0); // the oldest went
    expect(kept.slice(0, 2)).toEqual([100, 1]);
  });
});
