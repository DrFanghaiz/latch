import { Fragment, useEffect, useState } from "react";
import {
  ArrowRight,
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Pause,
  RotateCcw,
  Shield,
  Sparkles,
  Stethoscope,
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
  loading: boolean;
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
  validAllCount: number;
  presetBusy: boolean;
  onSelectTarget: (target: string) => void;
  onClearScope: () => void;
  onRestoreAll: (targets: string[], scopeLabel?: string) => void;
  onRestoreOne: (item: DiffItem) => void;
  onAcceptActual: (item: DiffItem) => void;
  onOpenMissingWizard: (targets: string[]) => void;
  onOpenCheck: () => void;
  onOpenPreset: () => void;
  onOpenCaptureAll: () => void;
}

export function InterceptionStage({
  activeProfile,
  loading,
  associations,
  icons,
  abnormalItems,
  scopedItems,
  filtered,
  pausedTargets = {},
  restoringAll,
  restoringTarget,
  pending = {},
  onRetry,
  validAllCount,
  presetBusy,
  onSelectTarget,
  onClearScope,
  onRestoreAll,
  onRestoreOne,
  onAcceptActual,
  onOpenMissingWizard,
  onOpenCheck,
  onOpenPreset,
  onOpenCaptureAll,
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
  const iconByAppName = new Map<string, string>();
  for (const a of associations) {
    byTarget.set(a.target, a);
    const url = a.resolved_icon ? icons[a.resolved_icon] : undefined;
    if (url && a.display_name) iconByAppName.set(a.display_name, url);
  }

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
      {!activeProfile && !loading && associations.length > 0 && (
        <section className="lt-guide" aria-label={tr("快速上手", "Quick start")}>
          <div className="lt-guide-head">
            <div className="lt-guide-heading">
              <span className="lt-guide-title">{tr("保存你常用的打开方式", "Save your preferred defaults")}</span>
            </div>
            <div className="lt-strip-ops">
              <Button
                size="sm"
                variant="secondary"
                icon={<Stethoscope size={13} />}
                onClick={onOpenCheck}
              >
                {tr("默认应用体检", "Check defaults")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                loading={presetBusy}
                icon={<Sparkles size={13} />}
                onClick={onOpenPreset}
              >
                {tr("推荐配置", "Presets")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                icon={<BookmarkPlus size={13} />}
                onClick={onOpenCaptureAll}
              >
                {tr(`保存当前打开方式 (${validAllCount})`, `Save defaults (${validAllCount})`)}
              </Button>
            </div>
          </div>

          <div className="lt-guide-grid">
            <div className="lt-guide-col">
              <span className="lt-step-num">1</span>
              <div className="lt-guide-col-text">
                <span className="lt-guide-col-title">{tr("检查打开方式", "Check apps")}</span>
                <span className="lt-guide-col-desc">
                  {tr("点击格式或拖入文件，选好默认应用", "Click a format or drop a file to choose an app")}
                </span>
              </div>
            </div>
            <div className="lt-guide-col">
              <span className="lt-step-num">2</span>
              <div className="lt-guide-col-text">
                <span className="lt-guide-col-title">{tr("保存为配置", "Save a profile")}</span>
                <span className="lt-guide-col-desc">
                  {tr("以后打开方式变了，可按配置改回", "Use it to restore your defaults later")}
                </span>
              </div>
            </div>
          </div>
        </section>
      )}

      {activeProfile && abnormalItems.length > 0 && (
        <section
          className={`lt-stage ${collapsed || !scopedItems.length ? "collapsed" : ""}`}
          aria-label={tr("与当前配置不一致的默认应用", "Defaults that differ from the active profile")}
        >
          <div className="lt-stage-head">
            {unfinished.length ? (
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
                {filtered
                  ? scopedItems.length > 0
                    ? tr(`筛选内 ${scopedItems.length} 项不一致`, scopedItems.length === 1 ? "1 filtered difference" : `${scopedItems.length} filtered differences`)
                    : tr("筛选内没有差异", "No differences in this filter")
                  : tr(`${scopedItems.length} 项与配置不一致`, scopedItems.length === 1 ? "1 differs from profile" : `${scopedItems.length} differ from profile`)}
              </div>
            )}
            {filtered ? (
              <Button className="lt-clear-scope" size="sm" variant="ghost" onClick={onClearScope}>
                {abnormalItems.some((item) => pending[item.target])
                  ? tr(`清除筛选（共 ${abnormalItems.length} 项差异）`, `Clear filters · ${abnormalItems.length} differences`)
                  : tr(`清除筛选，查看全部 (${abnormalItems.length})`, `Clear filters · Show all (${abnormalItems.length})`)}
              </Button>
            ) : !collapsed && (
              <span className="lt-stage-sub">{tr("当前默认应用 → 配置中的应用", "Current app → Saved app")}</span>
            )}
            {scopedItems.length > 0 && (
              <div className="lt-stage-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  icon={collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                  onClick={() => setCollapsed((v) => !v)}
                >
                  {collapsed ? tr("展开", "Expand") : tr("收起", "Collapse")}
                </Button>
                {missing.length > 0 && !focusPending && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Wrench size={12} />}
                    onClick={() => onOpenMissingWizard(missing)}
                  >
                    {tr(`替换配置中的应用 (${missing.length})`, `Replace missing (${missing.length})`)}
                  </Button>
                )}
                {focusPending && retry.length > 0 && (
                  <Button size="sm" variant="primary" icon={<RotateCcw size={12} />}
                    loading={restoringAll} disabled={busyRestoring} onClick={() => onRetry(retry)}>
                    {tr(`按配置重试 (${retry.length})`, `Retry failed (${retry.length})`)}
                  </Button>
                )}
                {!focusPending && restorable.length > 0 && (
                  <Button
                    size="sm"
                    variant="primary"
                    loading={restoringAll}
                    disabled={busyRestoring}
                    icon={<RotateCcw size={12} />}
                    title={tr(`选择哪些格式要使用「${activeProfile.name}」中的应用`, `Review defaults before applying “${activeProfile.name}”`)}
                    onClick={() => onRestoreAll(restorable, filtered ? tr("当前筛选", "Current filter") : tr("全部差异", "All differences"))}
                  >
                    {tr(`按配置恢复 (${restorable.length})…`, `Apply profile (${restorable.length})…`)}
                  </Button>
                )}
              </div>
            )}
          </div>

          {!collapsed && scopedItems.length > 0 && (
            <div className="lt-stage-list">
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
                        <span>{tr(`${group.length} 项不同`, `${group.length} differences`)}</span>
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
                      const actualName = item.actual_display_name ?? item.actual_prog_id ?? tr("未设置", "Not set");
                      const assoc = byTarget.get(item.target);
                      const actualIcon = assoc?.effective_prog_id === item.actual_prog_id && assoc.resolved_icon
                        ? icons[assoc.resolved_icon] : undefined;
                      const expectedIcon = iconByAppName.get(item.expected_display_name);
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

                          <div className="lt-stage-flow">
                            <span className="lt-stage-side current" title={actualName}>
                              {item.actual_prog_id && actualIcon && (
                                <AppIcon dataUrl={actualIcon} alt="" size={18} />
                              )}
                              <span>{actualName}</span>
                            </span>

                            <span className="lt-stage-arrow" aria-hidden="true">
                              <ArrowRight size={13} />
                            </span>

                            <div className="lt-stage-owner-wrap">
                              <span
                                className="lt-stage-side owner"
                                title={item.expected_display_name}
                              >
                                {expectedIcon && (
                                  <AppIcon dataUrl={expectedIcon} alt="" size={18} />
                                )}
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
                          </div>

                          <div className="lt-stage-ops">
                            {requiresSettings ? (
                              <Button size="sm" variant="soft" icon={<ExternalLink size={12} />}
                                onClick={() => openSettings(item)} disabled={busyRestoring}>
                                {tr("打开设置", "Open Settings")}
                              </Button>
                            ) : (isDrifted || isUnset) && (
                              <Button
                                size="sm"
                                variant="soft"
                                loading={busy}
                                disabled={busyRestoring}
                                icon={<RotateCcw size={12} />}
                                title={tr(`按「${activeProfile.name}」将 ${item.target} 的默认应用改为 ${item.expected_display_name}`, `Set ${item.target} to ${item.expected_display_name} from “${activeProfile.name}”`)}
                                onClick={() => onRestoreOne(item)}
                              >
                                {issue?.action === "retry" ? tr("按配置重试", "Retry") : isUnset ? tr("按配置设置", "Use saved app") : tr("按配置改回", "Use saved app")}
                              </Button>
                            )}

                            {isDrifted && item.actual_prog_id && (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busyRestoring}
                                onClick={() => onAcceptActual(item)}
                                title={tr(`把 ${item.target} 当前使用的 ${actualName} 存入「${activeProfile.name}」，不改 Windows 默认应用`, `Save ${actualName} for ${item.target} in “${activeProfile.name}”. Windows defaults stay unchanged.`)}
                              >
                                {tr("用当前应用更新配置", "Save current to profile")}
                              </Button>
                            )}

                            {isMissing && (
                              <Button
                                size="sm"
                                variant="soft"
                                onClick={() => onOpenMissingWizard(missing)}
                              >
                                {tr("查看替代应用…", "Review alternatives…")}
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
