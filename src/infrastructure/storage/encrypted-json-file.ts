import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { JsonFile } from "./json-file.js";

interface Sealed {
  v: 1;
  iv: string; // base64
  tag: string; // base64
  data: string; // base64
}

/**
 * A JSON value kept in one file encrypted with AES-256-GCM (used for sign-ins, so
 * they outlive a restart). The key is derived from a secret that is never written
 * to disk: without it the file is useless. A file that can't be opened (another
 * secret, or damaged) reads as no file. `purpose` ties a file to its use.
 */
export class EncryptedJsonFile<T> {
  private readonly key: Buffer;
  private readonly aad: Buffer;
  private readonly file: JsonFile<Sealed | null>;

  constructor(
    private readonly path: string,
    secret: string,
    purpose: string,
    private readonly onUnreadable: () => void = () => {},
  ) {
    this.key = Buffer.from(hkdfSync("sha256", secret, "diffmap", purpose, 32));
    this.aad = Buffer.from(`diffmap ${purpose}`);
    this.file = new JsonFile<Sealed | null>(path, null);
  }

  load(): T | null {
    if (!existsSync(this.path)) return null;
    const sealed = this.file.read();
    try {
      if (!sealed || sealed.v !== 1) throw new Error("not an encrypted diffmap file");
      const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(sealed.iv, "base64"));
      d.setAAD(this.aad);
      d.setAuthTag(Buffer.from(sealed.tag, "base64"));
      const text = Buffer.concat([d.update(Buffer.from(sealed.data, "base64")), d.final()]).toString("utf8");
      return JSON.parse(text) as T;
    } catch {
      this.onUnreadable();
      return null;
    }
  }

  save(data: T): void {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    c.setAAD(this.aad);
    const body = Buffer.concat([c.update(JSON.stringify(data), "utf8"), c.final()]);
    // JsonFile writes a temp file (readable by this user only) and renames it over the old one.
    this.file.write({ v: 1, iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: body.toString("base64") });
  }
}
