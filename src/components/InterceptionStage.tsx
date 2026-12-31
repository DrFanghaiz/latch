import { Fragment, useEffect, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Pause,
  RotateCcw,
  Shield,
  Wrench,
  X,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, AssocSummary, DiffItem, RestoreIssue } from "../types";
import { AppIcon } from "./AppIcon";
import { Button, SegmentedControl, toast } from "./ui";
import "./RecoveryScope.css";

const canRestore = (item: DiffItem) => item.status === "drifted" || item.status === "unset";

interface InterceptionStageProps {
  activeProfile: AssocProfile | null;
  associations: AssocSummary[];
  icons: Record<string, string>;
  abnormalItems: DiffItem[];
  scopedItems: DiffItem[];
  filtered: boolean;
  direct: boolean;
  pausedTargets?: Record<string, number>;
  restoringAll: boolean;
  restoringTarget: string | null;
  pending?: Record<string, RestoreIssue>;
  onRetry: (targets: string[]) => void;
  onSelectTarget: (target: string) => void;
  onRestoreAll: (targets: string[], scopeLabel?: string) => void;
  onRestoreOne: (item: DiffItem) => void;
  onAcceptActual: (item: DiffItem) => void;
  onOpenMissingWizard: (targets: string[]) => void;
}

export function InterceptionStage({
  activeProfile,
  associations,
  icons,
  abnormalItems,
  scopedItems,
  filtered,
  direct,
  pausedTargets = {},
  restoringAll,
  restoringTarget,
  pending = {},
  onRetry,
  onSelectTarget,
  onRestoreAll,
  onRestoreOne,
  onAcceptActual,
  onOpenMissingWizard,
}: InterceptionStageProps) {
  const { tr } = useI18n();
  const [collapsed, setCollapsed] = useState(false);

  const [showAll, setShowAll] = useState(false);
  const [hideGuide, setHideGuide] = useState(false);
  const [settingsTotal, setSettingsTotal] = useState(0);
  const unfinished = scopedItems.filter((item) => pending[item.target]);
  const focusPending = unfinished.length > 0 && !showAll;
  const visibleItems = focusPending ? unfinished : scopedItems;
  const retry = unfinished.filter((i) => pending[i.target].action === "retry").map((i) => i.target);
  const settingsSteps = unfinished.filter((i) => pending[i.target].action === "settings");
  const nextStep = settingsSteps[0];
  const busyRestoring = restoringAll || !!restoringTarget;

  useEffect(() => {
    if (unfinished.length === 0) setShowAll(false);
    else setCollapsed(false);
  }, [unfinished.length]);

  useEffect(() => {
    setSettingsTotal((prev) => settingsSteps.length ? Math.max(prev, settingsSteps.length) : 0);
    if (!settingsSteps.length) setHideGuide(false);
  }, [settingsSteps.length]);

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

  const groups = new Map<string, DiffItem[]>();
  for (const item of visibleItems) {
    const row = byTarget.get(item.target);
    // A scan and a profile comparison can finish at different times.
    const app = row?.effective_prog_id === item.actual_prog_id ? row.executable : null;
    const key = item.actual_prog_id
      ? (app || item.actual_display_name || item.actual_prog_id).toLowerCase()
      : `unset:${item.target}`;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const restorable = visibleItems.filter(canRestore).map((item) => item.target);
  const missing = visibleItems.filter((item) => item.status === "target_missing").map((item) => item.target);
  const hasAnyUcpdInStage = visibleItems.some((i) => i.status !== "target_missing" && i.likely_ucpd_protected);

  return (
    <>
      {activeProfile && abnormalItems.length > 0 && (
        <section
          className={`lt-stage ${collapsed || !scopedItems.length ? "collapsed" : ""}`}
          aria-label={tr("与当前配置不一致的默认应用", "Defaults that differ from the active profile")}
        >
          <div className="lt-stage-head">
            {direct ? (
              <div className="lt-stage-title">{tr("当前默认应用 → 配置中的应用", "Current app → Saved app")}</div>
            ) : unfinished.length ? (
              <SegmentedControl<"pending" | "all">
                ariaLabel={tr("显示哪些差异", "Filter differences")}
                value={focusPending ? "pending" : "all"}
                onChange={(v) => setShowAll(v === "all")}
                options={[
                  { value: "pending", label: tr("待处理", "Pending"), count: unfinished.length },
                  { value: "all", label: filtered ? tr("筛选内差异", "Filtered") : tr("全部差异", "All differences"), count: scopedItems.length },
                ]}
              />
            ) : (
              <div className="lt-stage-title">
                {scopedItems.length > 0 && <span className="lt-status-dot alert" aria-hidden="true" />}
                {missing.length > 0
                  ? tr(scopedItems.length + " 项待处理", scopedItems.length + " to review")
                  : filtered
                  ? scopedItems.length > 0
                    ? tr(`筛选内 ${scopedItems.length} 项不一致`, scopedItems.length === 1 ? "1 filtered difference" : `${scopedItems.length} filtered differences`)
                    : tr("筛选内没有差异", "No differences in this filter")
                  : tr(`${scopedItems.length} 项与配置不一致`, scopedItems.length === 1 ? "1 differs from profile" : `${scopedItems.length} differ from profile`)}
              </div>
            )}
            {!direct && !collapsed && restorable.length > 0 && (
              <span className="lt-stage-sub">{tr("当前默认应用 → 配置中的应用", "Current app → Saved app")}</span>
            )}
            {scopedItems.length > 0 && (
              <div className="lt-stage-actions">
                {direct ? (
                  <Button size="sm" onClick={() => onSelectTarget(scopedItems[0].target)}>
                    {tr("选择其他应用…", "Choose another app…")}
                  </Button>
                ) : <Button
                  size="sm"
                  variant="ghost"
                  icon={collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                  onClick={() => setCollapsed((v) => !v)}
                >
                  {collapsed ? tr("展开", "Expand") : tr("收起", "Collapse")}
                </Button>}
                {missing.length > 0 && !focusPending && (!direct || scopedItems[0].actual_executable_missing) && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Wrench size={12} />}
                    onClick={() => onOpenMissingWizard(missing)}
                  >
                    {tr(`替换配置中的应用 (${missing.length})`, `Replace missing (${missing.length})`)}
                  </Button>
                )}
                {focusPending && retry.length > 1 && (
                  <Button size="sm" variant="primary" icon={<RotateCcw size={12} />}
                    loading={restoringAll} disabled={busyRestoring} onClick={() => onRetry(retry)}>
                    {tr(`按配置重试 (${retry.length})`, `Retry failed (${retry.length})`)}
                  </Button>
                )}
                {!focusPending && restorable.length > 1 && (
                  <Button
                    size="sm"
                    variant="primary"
                    loading={restoringAll}
                    disabled={busyRestoring}
                    icon={<RotateCcw size={12} />}
                    title={tr(`选择哪些格式要使用「${activeProfile.name}」中的应用`, `Review defaults before applying “${activeProfile.name}”`)}
                    onClick={() => onRestoreAll(restorable, filtered ? tr("当前筛选", "Current filter") : tr("全部差异", "All differences"))}
                  >
                    {tr(`批量改回 (${restorable.length})…`, `Restore (${restorable.length})…`)}
                  </Button>
                )}
              </div>
            )}
          </div>

          {!collapsed && scopedItems.length > 0 && (
            <div className={visibleItems.length > 5 ? "lt-stage-list scrollable" : "lt-stage-list"}>
              {Array.from(groups, ([key, group]) => {
                const appName = group[0].actual_display_name ?? group[0].actual_prog_id;
                const targets = group.filter((item) =>
                  focusPending ? pending[item.target]?.action === "retry" : canRestore(item)
                ).map((item) => item.target);
                return (
                  <Fragment key={key}>
                    {group.length > 1 && appName && (
                      <div className="lt-stage-group">
                        <span className="lt-stage-group-name" title={appName}>{appName}</span>
                        <span>{group.some((i) => i.status === "target_missing")
                          ? tr(group.length + " 项待处理", group.length + " to review")
                          : tr(`${group.length} 项不同`, `${group.length} differences`)}</span>
                        {groups.size > 1 && targets.length > 0 && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busyRestoring}
                            onClick={() => focusPending
                              ? onRetry(targets)
                              : onRestoreAll(targets, tr(`当前使用 ${appName}`, `Currently using ${appName}`))}
                          >
                            {focusPending
                              ? tr(`重试这组 (${targets.length})`, `Retry group (${targets.length})`)
                              : tr(`仅恢复这组 (${targets.length})…`, `Apply to group (${targets.length})…`)}
                          </Button>
                        )}
                      </div>
                    )}
                    {group.map((item) => {
                      const issue = pending[item.target];
                      const requiresSettings = issue?.action === "settings";
                      const isDrifted = item.status === "drifted";
                      const isUnset = item.status === "unset";
                      const isMissing = item.status === "target_missing";
                      const busy = restoringTarget === item.target;
                      const savedName = item.expected_display_name.replace(/^Microsoft (Word|Excel|PowerPoint)$/, "$1");
                      const restoreLabel = isUnset ? tr(`设为 ${savedName}`, `Use ${savedName}`) : tr(`改回 ${savedName}`, `Use ${savedName}`);
                      const actualName = item.actual_display_name ?? item.actual_prog_id ?? tr("未设置", "Not set");
                      const assoc = byTarget.get(item.target);
                      const currentMissing = item.actual_executable_missing ?? assoc?.executable_missing;
                      const sameMissing = isMissing && currentMissing &&
                        item.actual_prog_id?.toLowerCase() === item.expected_prog_id.toLowerCase();
                      const actualIcon = assoc?.effective_prog_id === item.actual_prog_id && assoc.resolved_icon
                        ? icons[assoc.resolved_icon] : undefined;
                      const expectedIcon = savedIcon(item);
                      const mins = pausedTargets[item.target] > 0 ? Math.ceil(pausedTargets[item.target] / 60) : 0;
                      const paused = mins > 0 ? tr(`保护已暂停，约剩 ${mins} 分钟`, `Protection paused · ${mins}m left`) : "";

                      return (
                        <div key={item.target} className="lt-stage-row">
                          <button
                            type="button"
                            className="lt-stage-ext"
                            onClick={() => onSelectTarget(item.target)}
                            title={paused || tr("点击查看所有可选应用", "Inspect available apps")}
                            aria-label={paused ? `${item.target} · ${paused}` : undefined}
                          >
                            <span>{item.target}</span>
                            {paused && <Pause size={11} fill="currentColor" aria-hidden="true" />}
                          </button>

                          {sameMissing ? (
                            <div className="lt-stage-owner-wrap">
                              <span className="lt-stage-side owner" title={actualName}><span>{actualName}</span></span>
                              <span className="lt-stage-note">{tr("程序文件缺失", "Program file missing")}</span>
                            </div>
                          ) : <div className="lt-stage-flow">
                            <span className="lt-stage-side current" title={actualName}>
                              {item.actual_prog_id && (
                                <AppIcon name={actualName} dataUrl={actualIcon} size={18} />
                              )}
                              <span>{currentMissing ? tr("程序缺失", "Missing") + " · " + actualName : actualName}</span>
                            </span>

                            <span className="lt-stage-arrow" aria-hidden="true">
                              <ArrowRight size={13} />
                            </span>

                            <div className="lt-stage-owner-wrap">
                              <span
                                className="lt-stage-side owner"
                                title={item.expected_display_name}
                              >
                                <AppIcon name={item.expected_display_name} dataUrl={expectedIcon} size={18} />
                                <span>{item.expected_display_name}</span>
                              </span>

                              {isMissing ? (
                                <span className="lt-stage-note">{tr("找不到应用", "App unavailable")}</span>
                              ) : issue?.action === "retry" ? (
                                <span className="lt-stage-note" title={issue.error ?? undefined}>
                                  {issue.error ? tr("更改失败", "Failed") : tr("未确认生效", "Not verified")}
                                </span>
                              ) : (requiresSettings || item.likely_ucpd_protected) && (
                                <span className="lt-stage-note">
                                  {requiresSettings ? tr("需在 Windows 确认", "Confirm in Windows") : tr("可能需确认", "May prompt")}
                                </span>
                              )}
                            </div>
                          </div>}

                          <div className="lt-stage-ops">
                            {requiresSettings ? (
                              <Button size="sm" variant="soft" icon={<ExternalLink size={12} />}
                                onClick={() => openSettings(item)} disabled={busyRestoring}>
                                {tr("打开设置", "Open Settings")}
                              </Button>
                            ) : (isDrifted || isUnset) && (
                              <Button
                                size="sm"
                                variant={restorable.length === 1 ? "primary" : "soft"}
                                className="lt-revert-app"
                                loading={busy}
                                disabled={busyRestoring}
                                icon={<RotateCcw size={12} />}
                                title={tr(`按「${activeProfile.name}」将 ${item.target} 的默认应用改为 ${item.expected_display_name}`, `Set ${item.target} to ${item.expected_display_name} from “${activeProfile.name}”`)}
                                onClick={() => onRestoreOne(item)}
                              >
                                <span>{issue?.action === "retry" ? tr("按配置重试", "Retry") : restoreLabel}</span>
                              </Button>
                            )}

                            {isDrifted && item.actual_prog_id && !currentMissing && (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busyRestoring}
                                aria-label={tr(`保留 ${actualName} 并更新配置`, `Keep ${actualName} and update the profile`)}
                                onClick={() => onAcceptActual(item)}
                                title={tr(`把 ${item.target} 当前使用的 ${actualName} 存入「${activeProfile.name}」，不改 Windows 默认应用`, `Save ${actualName} for ${item.target} in “${activeProfile.name}”. Windows defaults stay unchanged.`)}
                              >
                                {tr("将当前存入配置", "Save current")}
                              </Button>
                            )}

                            {isMissing && (
                              <Button
                                size="sm"
                                variant="soft"
                                onClick={() => currentMissing ? onSelectTarget(item.target) : onOpenMissingWizard(missing)}
                              >
                                {currentMissing ? tr("更换默认应用…", "Change default…") : tr("查看替代应用…", "Review alternatives…")}
                              </Button>
                            )}

                            {!isMissing && item.likely_ucpd_protected && !requiresSettings ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<ExternalLink size={13} />}
                                onClick={() => openSettings(item)}
                                title={tr("在 Windows 设置中打开", "Open Windows Settings")}
                                aria-label={tr(`在 Windows 设置中打开 ${item.target}`, `Open Windows Settings for ${item.target}`)}
                              />
                            ) : hasAnyUcpdInStage ? (
                              <span style={{ width: 27, display: "inline-block" }} aria-hidden="true" />
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </Fragment>
                );
              })}
            </div>
          )}
        </section>
      )}

      {nextStep && !hideGuide && !collapsed && (
        <section className="lt-wizard" aria-label={tr("在 Windows 设置中确认", "Confirm in Windows Settings")}>
          <div className="lt-wizard-head">
            <div className="lt-wizard-title">
              <Shield size={15} color="var(--accent-text)" />
              {tr(`还需在 Windows 设置中确认 ${settingsSteps.length} 项`, `${settingsSteps.length} left in Windows Settings`)}
            </div>
            <Button size="sm" variant="ghost" icon={<X size={13} />}
              onClick={() => setHideGuide(true)} aria-label={tr("关闭向导", "Close wizard")} />
          </div>
          {settingsTotal > 1 && (
            <div className="lt-wizard-bar" aria-hidden="true">
              <div className="lt-wizard-bar-fill" style={{ width: `${Math.max(0, 1 - settingsSteps.length / settingsTotal) * 100}%` }} />
            </div>
          )}
          <div className="lt-wizard-foot">
            <span className="lt-wizard-hint">
              {tr("将 ", "Set ")}<strong className="das-mono">{nextStep.target}</strong>
              {tr(" 设为 ", " to ")}<strong>{nextStep.expected_display_name}</strong>
              {tr("，返回后自动核对", " — checked on return")}
            </span>
            <Button size="sm" variant="primary" icon={<ExternalLink size={12} />}
              onClick={() => openSettings(nextStep)}>
              {tr(`打开设置 · ${nextStep.target}`, `Open Settings · ${nextStep.target}`)}
            </Button>
          </div>
        </section>
      )}
    </>
  );
}
