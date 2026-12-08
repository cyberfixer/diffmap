import { randomBytes } from "node:crypto";
import type { Person } from "../../application/ports/merge-request.port.js";
import type { OAuthTokens } from "../../infrastructure/gitlab/gitlab-oauth.js";

export interface Session {
  id: string;
  user: Person;
  tokens: OAuthTokens;
  lastSeen: number;
}

export interface PendingLogin {
  verifier: string;
  returnTo: string;
  at: number;
}

const IDLE_MS = 7 * 24 * 3600 * 1000; // forget sessions unused for a week
const PENDING_MS = 10 * 60 * 1000; // a sign-in must finish within 10 minutes
/** "Last seen" only decides when a week of not using diffmap ends, so it is saved now and then. */
const SEEN_SAVE_MS = 10 * 60 * 1000;

/** What is saved so sign-ins outlive a restart. */
export interface StoredSessions {
  sessions: Session[];
  pending: [string, PendingLogin][];
}

/** Where sign-ins are saved (encrypted: they hold GitLab tokens). */
export interface SavedSessions {
  load(): StoredSessions | null;
  save(data: StoredSessions): void;
}

/**
 * Signed-in users. In memory only, unless `saved` is given: then they are saved
 * (encrypted, see EncryptedJsonFile) so restarting or updating the service signs
 * nobody out. Sign-ins, sign-outs and new tokens are saved at once (GitLab's
 * refresh tokens work once, so a stale saved one would sign the person out);
 * "last seen" times are saved within a few minutes, and all of it on `flush()`.
 */
export class SessionStore {
  private sessions = new Map<string, Session>();
  private pending = new Map<string, PendingLogin>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly saved?: SavedSessions,
    private readonly onError: (err: unknown) => void = () => {},
  ) {
    const data = saved?.load();
    if (!data) return;
    const now = Date.now();
    for (const x of data.sessions ?? []) if (x?.id && now - x.lastSeen <= IDLE_MS) this.sessions.set(x.id, x);
    for (const [k, p] of data.pending ?? []) if (now - p.at <= PENDING_MS) this.pending.set(k, p);
  }

  /** Save now. A failed save is reported, never thrown: the person stays signed in until the next restart. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.saved) return;
    try {
      this.saved.save({ sessions: [...this.sessions.values()], pending: [...this.pending.entries()] });
    } catch (err) {
      this.onError(err);
    }
  }

  /** Save within a few minutes. */
  private saveSoon(): void {
    if (!this.saved || this.timer) return;
    this.timer = setTimeout(() => this.flush(), SEEN_SAVE_MS);
    this.timer.unref?.();
  }

  create(user: Person, tokens: OAuthTokens): Session {
    const s: Session = { id: randomBytes(32).toString("base64url"), user, tokens, lastSeen: Date.now() };
    this.sessions.set(s.id, s);
    this.flush();
    return s;
  }

  /** The session's GitLab tokens were renewed. */
  setTokens(s: Session, tokens: OAuthTokens): void {
    s.tokens = tokens;
    if (this.sessions.get(s.id) === s) this.flush();
  }

  get(id: string | undefined): Session | null {
    if (!id) return null;
    const s = this.sessions.get(id);
    if (!s) return null;
    if (Date.now() - s.lastSeen > IDLE_MS) {
      this.sessions.delete(id);
      this.saveSoon();
      return null;
    }
    if (Date.now() - s.lastSeen > 60_000) this.saveSoon();
    s.lastSeen = Date.now();
    return s;
  }

  /** How many people are signed in (sessions not yet forgotten). */
  get size(): number {
    return this.sessions.size;
  }

  delete(id: string | undefined): void {
    if (id && this.sessions.delete(id)) this.flush();
  }

  startLogin(verifier: string, returnTo: string): string {
    const state = randomBytes(24).toString("base64url");
    this.pending.set(state, { verifier, returnTo, at: Date.now() });
    this.flush();
    return state;
  }

  finishLogin(state: string): PendingLogin | null {
    const p = this.pending.get(state);
    if (this.pending.delete(state)) this.saveSoon(); // the session it becomes is saved at once
    return p && Date.now() - p.at < PENDING_MS ? p : null;
  }

  /** Drop expired entries; call now and then. */
  sweep(): void {
    const now = Date.now();
    for (const [k, s] of this.sessions) if (now - s.lastSeen > IDLE_MS) this.sessions.delete(k);
    for (const [k, p] of this.pending) if (now - p.at > PENDING_MS) this.pending.delete(k);
    this.saveSoon();
  }
}
