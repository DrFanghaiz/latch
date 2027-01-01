import { useEffect, useLayoutEffect, useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  ExternalLink,
  Pause,
  RotateCcw,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, AssocSummary, DiffItem, RestoreIssue } from "../types";
import { compactAppName, FileMark } from "./FormatRows";
import { AppIcon } from "./AppIcon";
import { useChanges } from "./ChangeHistory";
import { Button, SegmentedControl, toast } from "./ui";
import "./RecoveryScope.css";

const canRestore = (item: DiffItem) => item.status === "drifted" || item.status === "unset";

const identity = (item: DiffItem) => JSON.stringify([item.target, item.expected_prog_id, item.actual_prog_id]);

interface InterceptionStageProps {
  activeProfile: AssocProfile | null;
  associations: AssocSummary[];
  icons: Record<string, string>;
  abnormalItems: DiffItem[];
  scopedItems: DiffItem[];
  filtered: boolean;
  pausedTargets?: Record<string, number>;
  restoringAll: boolean;
  restoringTarget: string | null;
  pending?: Record<string, RestoreIssue>;
  onRetry: (targets: string[]) => void;
  onSelectTarget: (target: string) => void;
  onRestoreAll: (targets: string[], scopeLabel?: string) => void;
  onRestoreOne: (item: DiffItem) => void;
  onKeep: (targets: string[]) => void;
  onBrowse: () => void;
  onOpenMissingWizard: (targets: string[]) => void;
}

export function InterceptionStage({
  activeProfile,
  associations,
  icons,
  abnormalItems,
  scopedItems,
  filtered,
  pausedTargets = {},
  restoringAll,
  restoringTarget,
  pending: livePending,
  onRetry,
  onSelectTarget,
  onRestoreAll,
  onRestoreOne,
  onKeep,
  onBrowse,
  onOpenMissingWizard,
}: InterceptionStageProps) {
  const { tr } = useI18n();
  const { progress } = useChanges();
  const [showAll, setShowAll] = useState(false);
  const pending = { ...livePending };
  if (progress && progress.profileId === activeProfile?.id) {
    for (const task of progress.tasks) {
      if (!task.fromProfile || !task.settings || pending[task.target]) continue;
      const item = scopedItems.find((i) => i.target === task.target);
      if (item && canRestore(item) && item.expected_prog_id.toLowerCase() === task.expected.toLowerCase()) {
        pending[task.target] = { action: "settings", expected_prog_id: task.expected, error: null };
      }
    }
  }
  const unfinished = scopedItems.filter((item) => pending[item.target]);
  const focusPending = unfinished.length > 0 && !showAll;
  const visibleItems = focusPending ? unfinished : scopedItems;
  const retry = unfinished.filter((i) => pending[i.target].action === "retry").map((i) => i.target);
  const busyRestoring = restoringAll || !!restoringTarget;

  useEffect(() => {
    if (unfinished.length === 0) setShowAll(false);
  }, [unfinished.length]);

  // Never extend a selection to apps added or replaced while the review is open.
  const selectable = visibleItems.filter(item => canRestore(item) && pending[item.target]?.action !== "settings");
  const [selection, setSelection] = useState(() => new Set(selectable.map(identity)));
  const selected = selectable.filter(item => selection.has(identity(item)));
  useLayoutEffect(() => {
    if (selection.size !== selected.length) setSelection(new Set(selected.map(identity)));
  }, [selection, selected]);

  const openSettings = async (item: DiffItem) => {
    try {
      await api.openSettingsDeeplink(item.deeplink.uri);
    } catch (e) {
      toast.error(tr(`打开设置失败，${e}`, `Failed to open Settings. ${e}`));
    }
  };

  const byTarget = new Map<string, AssocSummary>();
  const iconByProgId = new Map<string, string>();
  for (const a of associations) {
    byTarget.set(a.target, a);
    const url = a.resolved_icon ? icons[a.resolved_icon] : undefined;
    if (url && a.effective_prog_id) iconByProgId.set(a.effective_prog_id.toLowerCase(), url);
  }

  const savedIcon = (item: DiffItem) => {
    if (item.status === "target_missing") return;
    const progId = item.expected_prog_id.toLowerCase();
    const exact = iconByProgId.get(progId);
    if (exact) return exact;

    // One executable can register several ProgIDs. Never infer identity from a display name alone.
    const rule = activeProfile?.rules[item.target];
    if (!rule?.executable_hint || rule.prog_id.toLowerCase() !== progId) return;
    const hint = rule.executable_hint.toLowerCase();
    let path: string | undefined;
    let url: string | undefined;
    for (const a of associations) {
      if (a.display_name !== item.expected_display_name || !a.executable) continue;
      const exe = a.executable.toLowerCase();
      if (exe !== hint && exe.split(/[\\/]/).pop() !== hint) continue;
      if (path && path !== exe) return;
      path = exe;
      if (a.resolved_icon) url ??= icons[a.resolved_icon];
    }
    return url;
  };

  if (!activeProfile) return null;
  if (!abnormalItems.length) return <section className="lt-aligned">
    <ShieldCheck size={44} />
    <h2>{tr("打开方式与配置一致", "Defaults match your profile")}</h2>
    <p>{tr(`已核对「${activeProfile.name}」中的 ${Object.keys(activeProfile.rules).length} 种格式`, `Verified ${Object.keys(activeProfile.rules).length} formats in “${activeProfile.name}”`)}</p>
    <Button variant="secondary" onClick={onBrowse}>{tr("浏览全部格式", "Browse all formats")}</Button>
  </section>;

  const allSelected = selected.length > 0 && selected.length === selectable.length;
  const choose = (item: DiffItem) => {
    const next = new Set(selected.map(identity));
    if (!next.delete(identity(item))) next.add(identity(item));
    setSelection(next);
  };
  const keep = selected.filter(item => item.status === "drifted" && item.actual_prog_id &&
    !(item.actual_executable_missing ?? byTarget.get(item.target)?.executable_missing));
  const missing = visibleItems.filter(item => item.status === "target_missing");
  const groups = new Map<string, DiffItem[]>();
  for (const item of visibleItems) {
    const assoc = byTarget.get(item.target);
    const app = assoc?.effective_prog_id === item.actual_prog_id ? assoc.executable : null;
    const key = (app || item.actual_prog_id || item.target).toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const n = visibleItems.length;
  return <section className="lt-review" aria-label={tr("打开方式变化", "Changes")}>
    <header className="lt-review-intro">
      <div className={`lt-file-stack stack${Math.min(3, visibleItems.length)}`} aria-hidden>
        {visibleItems.slice(0, 3).reverse().map((item, i, arr) => (
          <FileMark key={item.target} target={item.target} size={[54, 48, 45][arr.length - i - 1] ?? 48} />
        ))}
        <span><ArrowLeftRight size={16}/></span>
      </div>
      <div>
        <h2>{tr(`${n} 项打开方式有变化`, `${n} ${n === 1 ? "default" : "defaults"} changed`)}</h2>
        <p>{filtered && tr("当前筛选 · ", "Filtered · ")}{tr(`与「${activeProfile.name}」中的设置对比`, `Compared with “${activeProfile.name}”`)}</p>
      </div>
    </header>
    {unfinished.length > 0 && <div className="lt-review-tabs">
      <SegmentedControl<"pending" | "all">
        ariaLabel={tr("显示哪些差异", "Filter differences")} value={focusPending ? "pending" : "all"}
        onChange={v => { setShowAll(v === "all"); setSelection(new Set()); }}
        options={[
          { value: "pending", label: tr("待处理", "Pending"), count: unfinished.length },
          { value: "all", label: filtered ? tr("筛选内变化", "Filtered") : tr("全部变化", "All changes"), count: scopedItems.length },
        ]} />
      {focusPending && retry.length > 1 &&
        <Button size="sm" variant="secondary" disabled={busyRestoring} onClick={() => onRetry(retry)}>
          {tr(`重试失败项 (${retry.length})`, `Retry failed (${retry.length})`)}
        </Button>}
    </div>}
    <div className="lt-review-table">
      <div className="lt-compare-row lt-compare-head">
        <input type="checkbox" checked={allSelected} disabled={!selectable.length || busyRestoring}
          ref={el => { if (el) el.indeterminate = !allSelected && selected.length > 0; }}
          aria-label={tr("全选可改回的格式", "Select all restorable formats")}
          onChange={() => setSelection(allSelected ? new Set() : new Set(selectable.map(identity)))} />
        <span>{tr("格式", "Format")}</span><span>{tr("当前使用", "Current app")}</span><span />
        <span>{tr("配置中的应用", "Saved app")}</span><span />
      </div>
      {Array.from(groups, ([key, group]) => {
        const inGroup = group.filter(item => selectable.includes(item));
        const appName = group[0].actual_display_name ?? group[0].actual_prog_id;
        return <div key={key}>
          {appName && inGroup.length > 1 && groups.size > 1 && <div className="lt-compare-group">
            <span>{appName}</span>
            <Button variant="ghost" size="sm" disabled={busyRestoring}
              onClick={() => onRestoreAll(inGroup.map(i => i.target), tr(`当前使用 ${appName}`, `Currently using ${appName}`))}>
              {tr(`只改回这组 (${inGroup.length})…`, `Restore group (${inGroup.length})…`)}
            </Button>
          </div>}
          {group.map(item => {
            const row = byTarget.get(item.target);
            const current = item.actual_display_name ?? item.actual_prog_id ?? tr("未设置", "Not set");
            const hasMissing = item.actual_executable_missing ?? row?.executable_missing;
            const currentIcon = row?.effective_prog_id === item.actual_prog_id && row.resolved_icon ? icons[row.resolved_icon] : undefined;
            const issue = pending[item.target];
            const paused = pausedTargets[item.target] > 0;
            const needsSettings = issue?.action === "settings";
            const broken = item.status === "target_missing";
            const note = broken ? tr("找不到应用", "App missing")
              : needsSettings ? tr("需在 Windows 确认", "Confirm in Windows")
              : issue?.action === "retry" ? tr("更改未生效", "Not applied")
              : item.likely_ucpd_protected ? tr("可能需确认", "May need confirmation") : "";
            return <div className="lt-compare-row" key={item.target}>
              <input type="checkbox" checked={selection.has(identity(item)) && !broken && !needsSettings} disabled={broken || needsSettings || busyRestoring}
                aria-label={item.target} onChange={() => choose(item)} />
              <button type="button" className="lt-compare-target" onClick={() => onSelectTarget(item.target)}
                title={paused ? tr("保护已暂停", "Protection paused") : item.target}>
                <FileMark target={item.target} size={26}/><b>{item.target}</b>{paused && <Pause size={11}/>}
              </button>
              <button type="button" className="lt-compare-app" onClick={() => onSelectTarget(item.target)}
                title={tr(`当前使用 ${current}，点击更换`, `Currently using ${current}. Click to change`)}>
                {item.actual_prog_id && <AppIcon size={21} name={current} dataUrl={currentIcon}/>}
                <span>{compactAppName(current)}{hasMissing && <small>{tr("程序缺失", "Program missing")}</small>}</span>
              </button>
              <ArrowRight size={15}/>
              <div className="lt-compare-app" title={issue?.error || item.expected_display_name}>
                <AppIcon size={21} name={item.expected_display_name} dataUrl={savedIcon(item)} />
                <span>{compactAppName(item.expected_display_name)}{note && <small>{note}</small>}</span>
              </div>
              <div className="lt-compare-action">
                {broken ? <Button size="sm" variant="ghost" icon={<Wrench size={13}/>}
                  onClick={() => onOpenMissingWizard([item.target])}>{tr("替换…", "Replace…")}</Button>
                  : needsSettings ? <Button size="sm" variant="ghost" icon={<ExternalLink size={13}/>}
                    onClick={() => openSettings(item)}>{tr("打开设置", "Settings")}</Button>
                  : <>
                    <Button size="sm" variant="ghost" disabled={busyRestoring} loading={restoringTarget === item.target}
                      title={tr(`将 ${item.target} 改回 ${item.expected_display_name}`, `Restore ${item.target} to ${item.expected_display_name}`)}
                      onClick={() => onRestoreOne(item)}>
                      {issue ? tr("重试", "Retry") : tr("改回", "Restore")}
                    </Button>
                    {item.likely_ucpd_protected && <Button size="sm" variant="ghost"
                      aria-label={tr(`在 Windows 设置中打开 ${item.target}`, `Open ${item.target} in Settings`)}
                      icon={<ExternalLink size={13}/>} onClick={() => openSettings(item)} />}
                  </>}
              </div>
            </div>;
          })}
        </div>;
      })}
    </div>
    <footer className="lt-review-actions">
      <span>{selectable.length > 0 && tr(`已选 ${selected.length} 项`, `${selected.length} selected`)}</span>
      {missing.length > 1 && <Button size="sm" variant="ghost" onClick={() => onOpenMissingWizard(missing.map(i => i.target))}>
        {tr("替换缺失应用…", "Replace missing…")}</Button>}
      {selectable.length > 0 && <><Button variant="secondary" disabled={!keep.length || busyRestoring}
        onClick={() => onKeep(keep.map(i => i.target))}>
        {tr("保留当前应用", "Keep current")}{keep.length !== selected.length && ` (${keep.length})`}…
      </Button>
      <Button variant="primary" icon={<RotateCcw size={14}/>} disabled={!selected.length || busyRestoring}
        loading={restoringAll} onClick={() => selected.length === 1 ? onRestoreOne(selected[0]) : onRetry(selected.map(i => i.target))}>
        {tr(`按配置改回 ${selected.length} 项`, `Restore selected (${selected.length})`)}
      </Button></>}
    </footer>
  </section>;
}
