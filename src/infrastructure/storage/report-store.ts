import { type LinkReport, type StoredReport, reportKey } from "../../application/link-report.js";
import { JsonFile } from "./json-file.js";

/**
 * At most this many distinct cases are kept. A new one past it drops the case reported
 * longest ago (a case reported again counts as new, so it stays).
 */
export const MAX_CASES = 100;

/**
 * Reviewers' linking reports, in one JSON file in the data folder. Identical reports
 * (the same shape) are one case with a count, so a pattern many people hit shows as one.
 */
export class FileReportStore {
  private readonly file: JsonFile<StoredReport[]>;

  constructor(path: string) {
    this.file = new JsonFile<StoredReport[]>(path, []);
  }

  add(report: LinkReport, now = Date.now()): StoredReport {
    const all = this.file.read();
    const key = reportKey(report);
    const had = all.find((r) => reportKey(r) === key);
    let stored: StoredReport;
    if (had) {
      had.count += 1;
      had.last = now;
      stored = had;
    } else {
      stored = { ...report, count: 1, first: now, last: now };
      all.push(stored);
    }
    all.sort((a, b) => b.last - a.last);
    this.file.write(all.slice(0, MAX_CASES));
    return stored;
  }

  /** Newest first. */
  list(): StoredReport[] {
    return this.file.read();
  }

  clear(): void {
    this.file.write([]);
  }
}
