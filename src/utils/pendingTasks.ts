import type { AssocSummary, BatchApplyItem, DiffReport } from "../types";

export interface PendingTask {
  target: string;
  expected: string;
  fromProfile: boolean;
  settings: boolean;
  saveToProfile?: true;
}

export interface Progress {
  profileId: string | null;
  completed: number;
  tasks: PendingTask[];
}

// A profile restore starts from a saved rule. A batch may still need to save that rule.
export type PendingSource = string | { saveTo: string | null };

// Never persist commands, paths to executables, deep links, or the result of a registry write.
export function pendingRequest(items: BatchApplyItem[], source?: PendingSource) {
  const batch = typeof source === "object";
  const profileId = batch ? source.saveTo ?? undefined : source;
  const tasks: PendingTask[] = [];
  for (const { target, expected_prog_id: expected, outcome } of items) {
    const ok = "Ok" in outcome ? outcome.Ok : null;
    if (ok?.kind === "already_matched" || (ok?.kind === "applied" && ok.verified_match)) continue;
    const settings = ok?.kind === "ucpd_protected" || ok?.kind === "unsupported_hash_version";
    const task: PendingTask = { target, expected, fromProfile: typeof source === "string", settings };
    if (batch && profileId && settings) task.saveToProfile = true;
    tasks.push(task);
  }
  return { profileId, batch, tasks, targets: items.map(({ target }) => target) };
}

export type PendingRequest = ReturnType<typeof pendingRequest>;

export function readProgress(raw: string, profileId: string | null): Progress {
  const stored = JSON.parse(raw);
  if (!stored || !Number.isSafeInteger(stored.completed) || stored.completed < 0 ||
    !Array.isArray(stored.tasks) || !stored.tasks.every((item: PendingTask) =>
      item && typeof item.target === "string" && item.target && typeof item.expected === "string" &&
      (item.expected || !item.fromProfile) &&
      (item.saveToProfile === undefined || (item.saveToProfile === true && item.settings &&
        !item.fromProfile && item.expected && typeof stored.profileId === "string")) &&
      typeof item.fromProfile === "boolean" && typeof item.settings === "boolean")) {
    throw new Error("Invalid Latch task data");
  }
  return stored.profileId === profileId ? stored : { profileId, completed: 0, tasks: [] };
}

// Use the whole fresh comparison, never the rows selected by category or search.
export function reconcileProgress(
  progress: Progress,
  diff: DiffReport | null | undefined,
  associations: AssocSummary[],
  previous: DiffReport["pending"],
  request?: PendingRequest
) {
  let completed = progress.completed;
  const tasks = new Map(progress.tasks.map((t) => [t.target, t]));
  const pending = diff?.pending ?? {};
  let startGuide = false;
  for (const [target, issue] of Object.entries(pending)) {
    if (tasks.get(target)?.saveToProfile) continue;
    const old = previous?.[target];
    if (old?.expected_prog_id === issue.expected_prog_id && old.action === issue.action) continue;
    const settings = issue.action === "settings";
    tasks.set(target, { target, expected: issue.expected_prog_id, fromProfile: true, settings });
    if (settings) startGuide = true;
  }
  if (request) {
    if (!progress.tasks.length && request.tasks.length) completed = request.targets.length - request.tasks.length;
    const unfinished = new Set(request.tasks.map(({ target }) => target));
    for (const target of request.targets) {
      if (!unfinished.has(target) && tasks.delete(target)) completed++;
    }
    for (const task of request.tasks) {
      // Reopening the same Windows prompt from the inspector does not cancel a batch save.
      const old = tasks.get(task.target);
      if (!request.batch && !task.fromProfile && task.settings && old?.saveToProfile &&
        old.expected.toLowerCase() === task.expected.toLowerCase()) continue;
      tasks.set(task.target, task);
      if (task.fromProfile && task.settings) startGuide = true;
    }
  }
  // During a refresh we can save a just-received result but cannot resolve it from stale rows.
  if (tasks.size && diff !== undefined) {
    const actual = new Map(associations.map((a) => [a.target, a]));
    const rules = new Map(diff?.items.map((a) => [a.target, a]));
    for (const [target, task] of tasks) {
      const rule = rules.get(target);
      const ruleMatches = rule?.expected_prog_id.toLowerCase() === task.expected.toLowerCase();
      if (task.saveToProfile) {
        // Windows may already match even though the batch was closed before the profile edit.
        if (!ruleMatches) continue;
        tasks.set(target, { target, expected: task.expected, settings: true, fromProfile: true });
      }
      if (task.fromProfile && !ruleMatches) {
        // A removed or replaced rule is no longer a request to change this format.
        tasks.delete(target);
        continue;
      }
      const row = actual.get(target);
      const current = rule ? rule.actual_prog_id : row?.effective_prog_id;
      const missing = rule ? rule.actual_executable_missing || (rule.status === "target_missing" && task.fromProfile) : row?.executable_missing;
      // An empty destination is a snapshot of a format that was previously unset.
      if (!missing && current !== undefined && (current ?? "").toLowerCase() === task.expected.toLowerCase()) {
        tasks.delete(target);
        completed++;
      }
    }
  }
  return {
    progress: { profileId: progress.profileId, completed: tasks.size ? completed : 0, tasks: [...tasks.values()] },
    startGuide,
  };
}
