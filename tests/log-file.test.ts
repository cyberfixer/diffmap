import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LogFile } from "../src/infrastructure/storage/log-file.js";

let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

describe("log file", () => {
  it("keeps entries across restarts, newest last", async () => {
    dir = mkdtempSync(join(tmpdir(), "diffmap-log-"));
    const path = join(dir, "logs", "diffmap.log"); // the folder is made when needed
    const first = new LogFile(path);
    expect(first.recent(10)).toEqual([]);
    first.append({ at: 1, text: "sign-in: @ali" });
    first.append({ at: 2, text: "map: team/api!42" });
    await first.close();
    expect(statSync(path).mode & 0o777).toBe(0o600); // project names and users: not for everyone on the machine

    const second = new LogFile(path); // after a restart
    expect(second.recent(10)).toEqual([{ at: 1, text: "sign-in: @ali" }, { at: 2, text: "map: team/api!42" }]);
    expect(second.recent(1)).toEqual([{ at: 2, text: "map: team/api!42" }]);
    second.append({ at: 3, text: "error: x" });
    await second.close();
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(3);
  });

  it("starts a new file past its size, keeping one older file, and reads across both", async () => {
    dir = mkdtempSync(join(tmpdir(), "diffmap-log-"));
    const path = join(dir, "diffmap.log");
    const log = new LogFile(path, 200);
    for (let i = 1; i <= 12; i++) log.append({ at: i, text: `line ${i}` });
    await log.close();
    expect(statSync(path).size).toBeLessThanOrEqual(200);
    expect(statSync(`${path}.1`).size).toBeLessThanOrEqual(200);
    const back = new LogFile(path, 200).recent(6).map((e) => e.at);
    expect(back).toEqual([7, 8, 9, 10, 11, 12]);
  });

  it("skips a line cut short by a crash", () => {
    dir = mkdtempSync(join(tmpdir(), "diffmap-log-"));
    const path = join(dir, "diffmap.log");
    writeFileSync(path, '{"at":1,"text":"ok"}\n{"at":2,"te');
    expect(new LogFile(path).recent(10)).toEqual([{ at: 1, text: "ok" }]);
  });
});
