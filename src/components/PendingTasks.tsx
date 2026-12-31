import { useEffect, useRef, useState } from "react";
import { ChevronUp, ExternalLink, ListChecks } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, AssocSummary, DiffReport, ProgIdCandidate } from "../types";
import { readProgress, reconcileProgress, type PendingTask, type Progress } from "../utils/pendingTasks";
import { useChanges } from "./ChangeHistory";
import { Button, toast } from "./ui";

interface Props {
  activeProfile: AssocProfile | null;
  diff: DiffReport | null;
  associations: AssocSummary[];
  stateVersion: number;
  ready: boolean;
  onSelectTarget: (target: string) => void;
}

export function PendingTasks({ activeProfile, diff, associations, stateVersion, ready, onSelectTarget }: Props) {
  const { tr } = useI18n();
  const { request, storageVersion, progress, setProgress } = useChanges();
  const profileId = activeProfile?.id ?? null;
  const [storage, setStorage] = useState<{ version: number; key: string }>();
  const [expanded, setExpanded] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [candidate, setCandidate] = useState<{ task: PendingTask; app?: ProgIdCandidate; failed?: boolean }>();
  const previous = useRef<DiffReport["pending"]>();
  const handled = useRef<typeof request>(null);

  useEffect(() => {
    let live = true;
    setExpanded(false);
    previous.current = undefined;
    api.getStorageInfo().then(({ active_dir }) => {
      if (live) setStorage({ version: storageVersion, key: "latch-pending-v1:" + active_dir.toLowerCase() });
    }).catch((err) => {
      if (live) {
        setStorage({ version: storageVersion, key: "" });
        toast.error(tr(`无法读取任务目录，本次进度仅保留到退出。${err}`, `Progress is only available this session. ${err}`));
      }
    });
    return () => { live = false; };
  }, [storageVersion]);

  const currentStorage = storage?.version === storageVersion;
  const verified = ready && currentStorage && (!activeProfile || !!diff);
  useEffect(() => {
    if (!currentStorage || !storage) return;
    const submitted = request && request !== handled.current &&
      (request.profileId === undefined || request.profileId === profileId) ? request : undefined;
    const switching = progress?.profileId !== profileId;
    if (!verified && (switching || !submitted)) return;
    let current: Progress = switching ? { profileId, completed: 0, tasks: [] } : progress;
    if (switching) {
      previous.current = undefined;
      setExpanded(false);
      if (storage.key && !progress) {
        try {
          const saved = localStorage.getItem(storage.key);
          if (saved) current = readProgress(saved, profileId);
        } catch (err) {
          toast.error(tr(`无法读取上次进度。${err}`, `Could not read the last task. ${err}`));
        }
      }
    }
    const { progress: next, startGuide } = reconcileProgress(current, verified ? diff : undefined, associations, previous.current, submitted);
    if (submitted) handled.current = submitted;
    if (verified) previous.current = diff?.pending;
    if (switching || next.completed !== current.completed || next.tasks.length !== current.tasks.length ||
      next.tasks.some((task, i) => task !== current.tasks[i])) setProgress(next);
    if (!next.tasks.length) setExpanded(false);
    else if (startGuide) setExpanded(true);
  }, [verified, currentStorage, storage, profileId, diff?.items, diff?.pending, associations, request]);

  useEffect(() => {
    if (!progress || !currentStorage || !storage.key || progress.profileId !== profileId) return;
    try {
      if (progress.tasks.length) localStorage.setItem(storage.key, JSON.stringify(progress));
      else localStorage.removeItem(storage.key);
    } catch (err) {
      toast.error(tr(`无法保存处理进度。${err}`, `Could not save task progress. ${err}`));
    }
  }, [progress, currentStorage, storage, profileId]);

  // A custom extension might only be listed in “All extensions”. Check it even in the default view.
  useEffect(() => {
    if (!verified || !progress?.tasks.length || progress.profileId !== profileId) return;
    const unseen = progress.tasks.filter((t) => !t.fromProfile && !t.saveToProfile &&
      !associations.some((a) => a.target === t.target));
    if (!unseen.length) return;
    let live = true;
    Promise.all(unseen.map((t) => api.inspectTarget(t.target))).then((rows) => {
      if (!live) return;
      const done = rows.filter((row, i) => !row.executable_missing &&
        (row.effective_prog_id ?? "").toLowerCase() === unseen[i].expected.toLowerCase());
      if (!done.length) return;
      const tasks = progress.tasks.filter((t) => !done.some((r) => r.target === t.target));
      setProgress({ ...progress, tasks, completed: tasks.length ? progress.completed + done.length : 0 });
      if (!tasks.length) setExpanded(false);
    }).catch((err) => {
      if (live) toast.error(tr(`部分格式尚未核对。${err}`, `Some formats could not be checked. ${err}`));
    });
    return () => { live = false; };
  }, [verified, progress, profileId, associations, stateVersion]);

  const task = progress?.tasks[0];
  useEffect(() => {
    if (!verified || !expanded || !task?.expected || task.fromProfile) return;
    let live = true;
    setCandidate(undefined);
    api.getCandidates(task.target).then((apps) => {
      if (live) setCandidate({ task, app: apps.find((a) =>
        a.is_valid !== false && a.prog_id.toLowerCase() === task.expected.toLowerCase()) });
    }).catch((err) => {
      if (live) {
        setCandidate({ task, failed: true });
        toast.error(tr(`无法核对可用应用。${err}`, `Could not verify available apps. ${err}`));
      }
    });
    return () => { live = false; };
  }, [verified, expanded, task, associations, stateVersion]);

  if (!currentStorage || !task || !progress || progress.profileId !== profileId) return null;
  const { tasks, completed } = progress;
  const remaining = tasks.length;
  const total = completed + remaining;
  const saved = task.fromProfile ? diff?.items.find((item) => item.target === task.target) : undefined;
  const lookingUp = !!task.expected && !task.fromProfile && candidate?.task !== task;
  const app = candidate?.task === task ? candidate.app : undefined;
  const name = saved?.expected_display_name ?? app?.display_name;
  const rule = activeProfile?.rules[task.target];
  const checkRule = !task.fromProfile && rule && !diff?.paused_targets?.[task.target] &&
    rule.prog_id.toLowerCase() !== task.expected.toLowerCase();
  const reviewSave = task.saveToProfile && app && (app.is_current || checkRule);
  const uri = task.settings && !checkRule && !reviewSave && saved?.status !== "target_missing"
    ? saved?.deeplink.uri ?? app?.deeplink.uri : undefined;
  const title = tr(`${remaining} 项更改待处理`, `${remaining} pending ${remaining === 1 ? "change" : "changes"}`);
  const targets = tasks.map((t) => t.target).join("  ");
  const dismiss = async () => {
    const rules = tasks.filter((t) => t.fromProfile);
    setDismissing(true);
    try {
      if (profileId && rules.length) {
        await api.dismissPending(profileId, Object.fromEntries(rules.map((t) => [t.target, t.expected])));
      }
      setProgress((latest) => {
        if (!latest || latest.profileId !== profileId) return latest;
        // A refresh may have delivered new tasks while the dismissal was in flight.
        const remaining = latest.tasks.filter((t) => !tasks.includes(t));
        return { profileId, completed: remaining.length ? latest.completed : 0, tasks: remaining };
      });
    } catch (err) {
      toast.error(tr(`未能清除进度，${err}`, `Could not dismiss this task. ${err}`));
    } finally {
      setDismissing(false);
    }
  };
  const open = async () => {
    if (!uri) {
      onSelectTarget(task.target);
      return;
    }
    try {
      await api.openSettingsDeeplink(uri);
    } catch (err) {
      toast.error(tr(`打开设置失败，${err}`, `Could not open Settings. ${err}`));
    }
  };

  return (
    <section className="lt-wizard lt-pending-guide" aria-label={tr("待完成的更改", "Pending changes")}>
      <div className="lt-wizard-head">
        <div className="lt-wizard-title">
          <ListChecks size={16} color="var(--accent-text)" aria-hidden />
          {title}
        </div>
        {!expanded ? <>
          <span className="lt-wizard-hint das-mono" title={targets}>{targets}</span>
          <Button size="sm" variant="ghost" disabled={!verified} loading={dismissing} onClick={dismiss}
            title={tr("清除这次进度，不更改默认应用", "Dismiss this task without changing defaults")}>
            {tr("不再提醒", "Dismiss")}
          </Button>
          <Button size="sm" variant="soft" disabled={!verified || dismissing} onClick={() => setExpanded(true)}>
            {tr("继续上次处理", "Resume")}
          </Button>
        </> : <>
          <span className="lt-pending-count das-tabular">{tr(`已完成 ${completed}/${total}`, `${completed}/${total} done`)}</span>
          <Button size="sm" variant="ghost" icon={<ChevronUp size={14} />}
            onClick={() => setExpanded(false)} aria-label={tr("收起向导", "Collapse guide")} />
        </>}
      </div>
      {expanded && <>
        {total > 1 && <div className="lt-wizard-bar" role="progressbar" aria-valuenow={completed}
          aria-valuemin={0} aria-valuemax={total} aria-label={tr("已完成", "Completed")}>
          <div className="lt-wizard-bar-fill" style={{ width: `${completed / total * 100}%` }} />
        </div>}
        <div className="lt-wizard-foot">
          <span className="lt-wizard-hint" title={name}>
            <strong className="das-mono">{task.target}</strong>
            {lookingUp ? tr(" · 正在核对…", " · Checking…")
              : !task.expected ? tr(" · 备份中未设置默认应用，请核对当前选择", " · No default in the backup. Review the current choice.")
              : candidate?.task === task && candidate.failed ? tr(" · 暂时无法核对，请刷新", " · Check failed. Refresh to retry.")
              : !name || saved?.status === "target_missing" ? tr(" · 找不到上次选择的应用，请重新选择", " · App unavailable. Choose another app.")
              : reviewSave && app.is_current ? (rule
                ? tr(` · 请将当前应用 ${name} 存入配置`, ` · Save the current app, ${name}, to your profile.`)
                : tr(` · 选择保护方式，将 ${name} 存入配置`, ` · Choose a protection mode to save ${name}.`))
              : checkRule ? tr(` · 上次选择的 ${name} 与配置不同，请核对`, ` · ${name} differs from the saved app. Review first.`)
              : task.saveToProfile ? tr(` · 在 Windows 中选择 ${name}，再回来保存配置`, ` · Choose ${name} in Windows, then return to save it.`)
              : uri ? <>{tr(" · 在 Windows 设置中选择 ", " · Choose ")}<strong>{name}</strong>{tr("", " in Windows Settings")}</>
              : tr(` · 尚未确认使用 ${name}`, ` · Not yet verified: ${name}`)}
          </span>
          {remaining > 1 && <Button size="sm" variant="ghost" disabled={!verified} onClick={() =>
            setProgress({ ...progress, tasks: [...tasks.slice(1), task] })}>{tr("下一项", "Next")}</Button>}
          <Button size="sm" variant="primary" disabled={!verified || lookingUp}
            icon={uri ? <ExternalLink size={12} /> : undefined} onClick={open}>
            {reviewSave ? tr("核对配置", "Review profile")
              : uri ? tr(`打开设置 · ${task.target}`, `Open Settings · ${task.target}`) : tr("查看可用应用", "Review apps")}
          </Button>
        </div>
      </>}
    </section>
  );
}
