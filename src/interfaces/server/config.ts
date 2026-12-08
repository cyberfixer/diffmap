import { gitlabProfile, type HostProfile } from "./host-profile.js";

export interface ServerConfig {
  hostUrl: string; // web address of GitLab, e.g. https://gitlab.company.com
  host: HostProfile; // names, URL shapes and wording of GitLab
  /**
   * "full": sign in through a GitLab OAuth application; comment and approve.
   * "view": no application needed; each person signs in with their own
   * personal access token and can only look (no comments, no approvals).
   */
  mode: "full" | "view";
  clientId: string; // OAuth application id ("" in view mode)
  clientSecret: string; // "" in view mode
  publicUrl: string; // where this service is reached, e.g. https://map.company.com
  port: number;
  cacheDir: string; // where project git copies are kept
  cacheMaxBytes: number; // above this, least recently used projects are removed
  /** Projects whose code is bigger than this are refused (never downloaded). */
  maxRepoBytes: number;
  dataDir: string; // "viewed" marks (and the repo cache by default)
  analysisWorkers: number; // analyses that may run at the same time
  analysisMemoryMb: number; // heap limit of each analysis
  adminUsers: string[]; // GitLab usernames who may open /dashboard
  indexJob: string; // CI job with the exact index
  indexArtifact: string; // the index file inside it
  /**
   * Key for the saved sign-ins (SESSION_SECRET): with it, sign-ins are kept,
   * encrypted, in DATA_DIR and outlive restarts and updates; without it, a
   * restart signs everyone out.
   */
  sessionSecret: string | null;
}

/**
 * Read settings from environment variables; throws with a clear list of what is missing.
 * GITLAB_URL is required; without GITLAB_CLIENT_ID and GITLAB_CLIENT_SECRET the
 * service runs in view mode.
 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  if (env.CODE_HOST && env.CODE_HOST.toLowerCase() !== "gitlab") {
    throw new Error(`diffmap works with GitLab only; remove CODE_HOST=${env.CODE_HOST} from the settings.`);
  }
  const hostUrl = (env.GITLAB_URL ?? "").replace(/\/$/, "");
  const missing = [...(hostUrl ? [] : ["GITLAB_URL"]), ...(env.PUBLIC_URL ? [] : ["PUBLIC_URL"])];
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(", ")}`);

  const id = env.GITLAB_CLIENT_ID ?? "";
  const secret = env.GITLAB_CLIENT_SECRET ?? "";
  if (!!id !== !!secret) {
    throw new Error("Set both GITLAB_CLIENT_ID and GITLAB_CLIENT_SECRET (full mode), or neither (view-only mode).");
  }
  const sessionSecret = (env.SESSION_SECRET ?? "").trim() || null;
  if (sessionSecret && sessionSecret.length < 32) {
    throw new Error("SESSION_SECRET must be at least 32 characters; make one with: openssl rand -base64 32");
  }
  return {
    hostUrl,
    host: gitlabProfile(hostUrl),
    mode: id ? "full" : "view",
    clientId: id,
    clientSecret: secret,
    publicUrl: env.PUBLIC_URL!.replace(/\/$/, ""),
    port: Number(env.PORT ?? 8080),
    dataDir: env.DATA_DIR ?? "/data",
    cacheDir: env.CACHE_DIR ?? `${env.DATA_DIR ?? "/data"}/repos`,
    cacheMaxBytes: gigabytes("CACHE_MAX_GB", env.CACHE_MAX_GB, 15),
    maxRepoBytes: gigabytes("MAX_REPO_GB", env.MAX_REPO_GB, 10),
    analysisWorkers: Math.max(1, Number(env.ANALYSIS_WORKERS ?? 2) || 2),
    analysisMemoryMb: Math.max(256, Number(env.ANALYSIS_MEMORY_MB ?? 2048) || 2048),
    adminUsers: (env.ADMIN_USERS ?? "").split(",").map((u) => u.trim().replace(/^@/, "").toLowerCase()).filter(Boolean),
    indexJob: env.INDEX_JOB ?? "diffmap-index",
    indexArtifact: env.INDEX_ARTIFACT ?? "index.scip",
    sessionSecret,
  };
}

/** A size in GB from the environment ("0" or "off" means no limit). */
function gigabytes(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback * 1024 ** 3;
  if (/^(0|off|none)$/i.test(value.trim())) return Infinity;
  const n = Number(value);
  if (!(n > 0)) throw new Error(`${name} must be a number of GB (e.g. ${fallback}), or 0 for no limit; got "${value}".`);
  return n * 1024 ** 3;
}
