/**
 * GitLab's quick actions for merge requests: lines such as `/approve` or `/label ~bug`
 * in a comment, which GitLab runs when the comment is posted (and takes out of its text).
 * The comment box offers them as you type `/`; the server uses the names to tell a
 * comment that holds quick actions, so it is posted where GitLab runs them.
 */

export interface QuickAction {
  /** The name after the slash, e.g. "assign_reviewer". */
  name: string;
  /** What follows it, e.g. "@user", or "" for none. */
  hint: string;
  /** What it does, in a few words. */
  text: string;
  /** Other names GitLab knows it by. */
  aliases?: string[];
}

/** The ones offered in the comment box, in GitLab's order of use. */
export const QUICK_ACTIONS: QuickAction[] = [
  { name: "approve", hint: "", text: "Approve the merge request" },
  { name: "unapprove", hint: "", text: "Revoke your approval" },
  { name: "assign", hint: "@user", text: "Assign people" },
  { name: "unassign", hint: "@user", text: "Remove assignees (all of them with no name)" },
  { name: "assign_reviewer", hint: "@user", text: "Ask people to review", aliases: ["reviewer"] },
  { name: "request_review", hint: "@user", text: "Ask people to review" },
  { name: "unassign_reviewer", hint: "@user", text: "Remove reviewers (all of them with no name)", aliases: ["remove_reviewer"] },
  { name: "label", hint: "~label", text: "Add labels", aliases: ["labels"] },
  { name: "unlabel", hint: "~label", text: "Remove labels (all of them with none named)", aliases: ["remove_label"] },
  { name: "relabel", hint: "~label", text: "Replace all labels with these" },
  { name: "milestone", hint: "%milestone", text: "Set the milestone" },
  { name: "remove_milestone", hint: "", text: "Remove the milestone" },
  { name: "draft", hint: "", text: "Mark as draft", aliases: ["wip"] },
  { name: "ready", hint: "", text: "Mark as ready" },
  { name: "close", hint: "", text: "Close the merge request" },
  { name: "reopen", hint: "", text: "Reopen the merge request" },
  { name: "merge", hint: "", text: "Merge (when the pipeline succeeds, if it is running)" },
  { name: "title", hint: "<text>", text: "Change the title" },
  { name: "rebase", hint: "", text: "Rebase the source branch on the target branch" },
  { name: "submit_review", hint: "", text: "Submit your pending review" },
  { name: "estimate", hint: "<time>", text: "Set the time estimate, e.g. 1d 2h", aliases: ["estimate_time"] },
  { name: "spend", hint: "<time>", text: "Add time spent, e.g. 30m (or -30m)", aliases: ["spent", "spend_time"] },
  { name: "due", hint: "<date>", text: "Set the due date" },
  { name: "lock", hint: "", text: "Lock the discussion" },
  { name: "unlock", hint: "", text: "Unlock the discussion" },
  { name: "cc", hint: "@user", text: "Mention people" },
  { name: "react", hint: ":emoji:", text: "React with an emoji", aliases: ["award"] },
  { name: "copy_metadata", hint: "!mr", text: "Copy labels and milestone from another merge request" },
  { name: "target_branch", hint: "<branch>", text: "Change the target branch" },
];

/** Others GitLab runs on a merge request, not offered but known, so a comment that holds them is handled alike. */
const MORE = [
  "remove_estimate", "remove_time_estimate", "remove_time_spent", "remove_due_date", "todo", "done",
  "subscribe", "unsubscribe", "shrug", "tableflip",
];

const NAMES = new Set([...QUICK_ACTIONS.flatMap((a) => [a.name, ...(a.aliases ?? [])]), ...MORE]);

/**
 * The quick-action lines of a comment, as GitLab finds them: at the start of a line,
 * not in a code block or a quote. Each is the line, e.g. "/label ~bug".
 */
export function quickActionLines(body: string): string[] {
  const out: string[] = [];
  let fence = "";
  for (const line of body.split("\n")) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = "";
      continue;
    }
    if (fence || line.startsWith(">")) continue;
    const m = /^\/([a-z_]+)(?:\s|$)/.exec(line);
    if (m && NAMES.has(m[1])) out.push(line.trim());
  }
  return out;
}

/** Whether the comment is nothing but quick actions: GitLab runs them and keeps no comment. */
export function onlyQuickActions(body: string): boolean {
  const lines = body.split("\n").filter((l) => l.trim());
  return lines.length > 0 && quickActionLines(body).length === lines.length;
}
