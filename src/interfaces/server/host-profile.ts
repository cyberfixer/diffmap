/**
 * Everything the web service says or matches about GitLab: names, URL shapes,
 * wording and token help, kept in one place.
 */
export interface HostProfile {
  name: string; // "GitLab"
  url: string; // web address, e.g. https://gitlab.company.com
  reviewName: string; // "merge request"
  refPrefix: string; // "!" as in !42
  /** Find "<project>" and "<number>" in a path of a merge request page on GitLab (or on diffmap). */
  parsePath(path: string): { projectPath: string; number: number } | null;
  /** Find "<project>" in a path of a project's merge request list, e.g. /team/api/-/merge_requests. */
  parseProjectPath(path: string): string | null;
  /** diffmap path of a merge request, mirroring GitLab's own URL. */
  pathFor(projectPath: string, number: number): string;
  /** diffmap path of a project's list of merge requests, mirroring GitLab's own URL. */
  projectPathFor(projectPath: string): string;
  /** Find "<group>" in a path of a group's page, e.g. /groups/team/backend. */
  parseGroupPath(path: string): string | null;
  /** diffmap path of a group's page (its subgroups and projects), mirroring GitLab's /groups/ URL. */
  groupPathFor(groupPath: string): string;
  /** Find "<project>" in the path of its "New merge request" page, e.g. /team/api/-/merge_requests/new. */
  parseNewPath(path: string): string | null;
  /** diffmap path of a project's "New merge request" page, with the branches picked so far (GitLab's own query names). */
  newPathFor(projectPath: string, source?: string, target?: string): string;
  /** Find "<group>" in the path of its "New merge request" page, where a project is picked first. */
  parseGroupNewPath(path: string): string | null;
  /** Find "<group>" in a path of a group's list of merge requests, e.g. /groups/team/-/merge_requests. */
  parseGroupListPath(path: string): string | null;
  /** diffmap path of a group's merge requests (all its projects'), mirroring GitLab's URL. */
  groupListPathFor(groupPath: string): string;
  example: string; // an example link, for the start page
  token: {
    createUrl: string; // where to make a personal token
    howTo: string; // what to pick there (HTML-safe text)
  };
}

const decodePath = (p: string): string => p.split("/").map(decodeURIComponent).join("/");
const encodePath = (p: string): string => p.split("/").map(encodeURIComponent).join("/");

export function gitlabProfile(url: string): HostProfile {
  return {
    name: "GitLab",
    url,
    reviewName: "merge request",
    refPrefix: "!",
    parsePath(path) {
      const m = path.match(/^\/(.+?)\/-\/merge_requests\/(\d+)/);
      return m ? { projectPath: decodePath(m[1]), number: Number(m[2]) } : null;
    },
    parseProjectPath(path) {
      const m = path.match(/^\/(.+?)\/-\/merge_requests\/?$/);
      return m ? decodePath(m[1]) : null;
    },
    pathFor: (p, n) => `/${encodePath(p)}/-/merge_requests/${n}`,
    projectPathFor: (p) => `/${encodePath(p)}/-/merge_requests`,
    parseGroupPath(path) {
      const m = path.match(/^\/groups\/(.+?)\/?$/);
      if (!m || m[1].includes("/-/")) return null; // group paths never hold "/-/"
      try {
        return decodePath(m[1]);
      } catch {
        return null;
      }
    },
    groupPathFor: (p) => `/groups/${encodePath(p)}`,
    parseNewPath(path) {
      const m = path.match(/^\/(.+?)\/-\/merge_requests\/new\/?$/);
      if (!m || m[1].startsWith("groups/")) return null;
      try {
        return decodePath(m[1]);
      } catch {
        return null;
      }
    },
    newPathFor(p, source, target) {
      const q = new URLSearchParams();
      if (source) q.set("merge_request[source_branch]", source);
      if (target) q.set("merge_request[target_branch]", target);
      const query = q.toString();
      return `/${encodePath(p)}/-/merge_requests/new${query ? `?${query}` : ""}`;
    },
    parseGroupNewPath(path) {
      const m = path.match(/^\/groups\/(.+?)\/-\/merge_requests\/new\/?$/);
      if (!m || m[1].includes("/-/")) return null;
      try {
        return decodePath(m[1]);
      } catch {
        return null;
      }
    },
    parseGroupListPath(path) {
      const m = path.match(/^\/groups\/(.+?)\/-\/merge_requests\/?$/);
      if (!m || m[1].includes("/-/")) return null;
      try {
        return decodePath(m[1]);
      } catch {
        return null;
      }
    },
    groupListPathFor: (p) => `/groups/${encodePath(p)}/-/merge_requests`,
    example: `${url}/group/project/-/merge_requests/42`,
    token: {
      createUrl: `${url}/-/user_settings/personal_access_tokens?name=diffmap&scopes=read_api,read_repository`,
      howTo: "opens with the right settings: scopes read_api and read_repository",
    },
  };
}
