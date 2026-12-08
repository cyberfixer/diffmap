import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileViewedStore } from "../src/infrastructure/storage/file-viewed-store.js";
import { EncryptedJsonFile } from "../src/infrastructure/storage/encrypted-json-file.js";
import { SessionStore, type StoredSessions } from "../src/interfaces/server/sessions.js";
import { configFromEnv } from "../src/interfaces/server/config.js";

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const tmp = () => (dir = mkdtempSync(join(tmpdir(), "diffmap-store-")));

describe("viewed marks", () => {
  it("are kept per user and merge request, across restarts", async () => {
    const d = tmp();
    const a = new FileViewedStore(join(d, "viewed.json"));
    await a.setViewed("ali", "team/api", 42, "file:a.ts", "v1");
    await a.setViewed("ali", "team/api", 42, "file:b.ts", "v1");
    await a.setViewed("ali", "team/api", 42, "file:b.ts", null);
    await a.setViewed("sara", "team/api", 42, "file:c.ts", "v1");

    const b = new FileViewedStore(join(d, "viewed.json"));
    expect(await b.getViewed("ali", "team/api", 42)).toEqual({ "file:a.ts": "v1" });
    expect(await b.getViewed("sara", "team/api", 42)).toEqual({ "file:c.ts": "v1" });
    expect(await b.getViewed("ali", "team/api", 7)).toEqual({});
  });

  it("keep the version that was viewed; viewing again replaces it", async () => {
    const store = new FileViewedStore(join(tmp(), "viewed.json"));
    await store.setViewed("ali", "team/api", 42, "file:a.ts", "v1");
    expect(await store.setViewed("ali", "team/api", 42, "file:a.ts", "v2")).toEqual({ "file:a.ts": "v2" });
  });

  it("read from a file saved before versions were kept match no version", async () => {
    const path = join(tmp(), "viewed.json");
    writeFileSync(path, JSON.stringify({ "ali|team/api!42": ["file:a.ts"] }));
    const store = new FileViewedStore(path);
    expect(await store.getViewed("ali", "team/api", 42)).toEqual({ "file:a.ts": "" });
    expect(await store.setViewed("ali", "team/api", 42, "file:b.ts", "v1")).toEqual({ "file:a.ts": "", "file:b.ts": "v1" });
  });
});

describe("sign-ins kept across restarts", () => {
  const SECRET = "x".repeat(32);
  const tokens = (n: number) => ({ accessToken: `access-${n}`, refreshToken: `refresh-${n}`, expiresAt: Date.now() + 3600_000 });
  const ali = { name: "Ali R", username: "ali" };
  const open = (path: string, secret = SECRET, onUnreadable?: () => void) =>
    new SessionStore(new EncryptedJsonFile<StoredSessions>(path, secret, "sessions v1", onUnreadable));

  it("come back after a restart, with renewed tokens, and without the ones signed out", () => {
    const path = join(tmp(), "sessions.enc");
    const before = open(path);
    const a = before.create(ali, tokens(1));
    const b = before.create({ name: "Sara K", username: "sara" }, tokens(1));
    before.setTokens(a, tokens(2)); // GitLab's refresh tokens work once: the new one must be saved
    before.delete(b.id);
    const state = before.startLogin("verifier", "/team/api"); // a sign-in half done at the restart

    const after = open(path); // the restart
    expect(after.get(a.id)?.user).toEqual(ali);
    expect(after.get(a.id)?.tokens.refreshToken).toBe("refresh-2");
    expect(after.get(b.id)).toBeNull();
    expect(after.finishLogin(state)?.returnTo).toBe("/team/api");
  });

  it("are encrypted, readable only by the service, and useless with another secret or changed", () => {
    const path = join(tmp(), "sessions.enc");
    const s = open(path).create(ali, tokens(1));
    const raw = readFileSync(path, "utf8");
    expect(raw).not.toContain("access-1");
    expect(raw).not.toContain("refresh-1");
    expect(raw).not.toContain("ali");
    expect(statSync(path).mode & 0o777).toBe(0o600);

    let unreadable = 0;
    expect(open(path, "y".repeat(32), () => unreadable++).get(s.id)).toBeNull();
    expect(unreadable).toBe(1);

    const sealed = JSON.parse(raw);
    const data = Buffer.from(sealed.data, "base64");
    data[0] ^= 1;
    writeFileSync(path, JSON.stringify({ ...sealed, data: data.toString("base64") }));
    expect(open(path, SECRET, () => unreadable++).get(s.id)).toBeNull();
    expect(unreadable).toBe(2);
  });

  it("forget sign-ins unused for a week when they are read back", () => {
    const path = join(tmp(), "sessions.enc");
    const store = open(path);
    const s = store.create(ali, tokens(1));
    s.lastSeen = Date.now() - 8 * 24 * 3600_000;
    store.flush();
    expect(open(path).size).toBe(0);
  });

  it("need a long enough SESSION_SECRET", () => {
    const env = { GITLAB_URL: "x", PUBLIC_URL: "y" };
    expect(configFromEnv(env).sessionSecret).toBeNull();
    expect(configFromEnv({ ...env, SESSION_SECRET: SECRET }).sessionSecret).toBe(SECRET);
    expect(() => configFromEnv({ ...env, SESSION_SECRET: "short" })).toThrow(/at least 32 characters/);
  });
});
