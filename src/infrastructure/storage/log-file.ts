import { createWriteStream, mkdirSync, openSync, readFileSync, renameSync, statSync, type WriteStream } from "node:fs";
import { dirname } from "node:path";

export interface LogEntry {
  at: number; // ms since epoch
  text: string;
}

/**
 * The service log kept on disk, so it outlives a restart: one JSON line per
 * entry, appended. When the file passes `maxBytes` it becomes `<path>.1`
 * (replacing an older one) and a new file starts, so the log takes at most
 * about twice `maxBytes`.
 */
export class LogFile {
  private stream: WriteStream | null = null;
  private size = 0;

  constructor(
    private readonly path: string,
    private readonly maxBytes = 5 * 1024 * 1024,
  ) {}

  /** The newest `n` entries, oldest first (from the previous file too, when needed). */
  recent(n: number): LogEntry[] {
    const read = (p: string): LogEntry[] => {
      let text: string;
      try {
        text = readFileSync(p, "utf8");
      } catch {
        return [];
      }
      const out: LogEntry[] = [];
      for (const line of text.split("\n")) {
        if (!line) continue;
        try {
          const e = JSON.parse(line) as LogEntry;
          if (typeof e.at === "number" && typeof e.text === "string") out.push({ at: e.at, text: e.text });
        } catch {
          /* a line cut short by a crash */
        }
      }
      return out;
    };
    let entries = read(this.path);
    if (entries.length < n) entries = [...read(`${this.path}.1`), ...entries];
    return entries.slice(-n);
  }

  append(entry: LogEntry): void {
    const line = `${JSON.stringify(entry)}\n`;
    try {
      if (!this.stream) this.open();
      if (this.size + Buffer.byteLength(line) > this.maxBytes && this.size > 0) this.rotate();
      this.stream!.write(line);
      this.size += Buffer.byteLength(line);
    } catch (err) {
      // A full or read-only disk must not stop the service; the log still goes to stdout.
      console.error(`diffmap: could not write the log file: ${err instanceof Error ? err.message : err}`);
    }
  }

  /** Finish writing what is queued. */
  close(): Promise<void> {
    const s = this.stream;
    this.stream = null;
    return new Promise((resolve) => (s ? s.end(resolve) : resolve()));
  }

  private open(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    try {
      this.size = statSync(this.path).size;
    } catch {
      this.size = 0;
    }
    this.stream = this.openStream();
  }

  /** Opened at once (not in the background), so the file exists before anything else touches it. */
  private openStream(): WriteStream {
    const s = createWriteStream(this.path, { fd: openSync(this.path, "a", 0o600) });
    s.on("error", (err) => console.error(`diffmap: could not write the log file: ${err.message}`));
    return s;
  }

  private rotate(): void {
    // Lines still queued on the old stream land in the renamed file: it keeps the same file open.
    this.stream?.end();
    renameSync(this.path, `${this.path}.1`);
    this.stream = this.openStream();
    this.size = 0;
  }
}
