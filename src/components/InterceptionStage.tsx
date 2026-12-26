import { useEffect, useState } from "react";
import {
  ArrowRight,
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  RotateCcw,
  Shield,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, AssocSummary, DiffItem, RestoreIssue } from "../types";
import { AppIcon } from "./AppIcon";
import { Button, SegmentedControl, toast } from "./ui";

interface InterceptionStageProps {
  activeProfile: AssocProfile | null;
  loading: boolean;
  associations: AssocSummary[];
  icons: Record<string, string>;
  abnormalItems: DiffItem[];
  restoringAll: boolean;
  restoringTarget: string | null;
  pending?: Record<string, RestoreIssue>;
  onRetry: (targets: string[]) => void;
  validAllCount: number;
  presetBusy: boolean;
  onSelectTarget: (target: string) => void;
  onRestoreAll: () => void;
  onRestoreOne: (item: DiffItem) => void;
  onAcceptActual: (item: DiffItem) => void;
  onOpenMissingWizard: () => void;
  onOpenPreset: () => void;
  onOpenCaptureAll: () => void;
}

export function InterceptionStage({
  activeProfile,
  loading,
  associations,
  icons,
  abnormalItems,
  restoringAll,
  restoringTarget,
  pending = {},
  onRetry,
  validAllCount,
  presetBusy,
  onSelectTarget,
  onRestoreAll,
  onRestoreOne,
  onAcceptActual,
  onOpenMissingWizard,
  onOpenPreset,
  onOpenCaptureAll,
}: InterceptionStageProps) {
  const { tr } = useI18n();
  const [collapsed, setCollapsed] = useState(false);

  const [showAll, setShowAll] = useState(false);
  const [hideGuide, setHideGuide] = useState(false);
  const [settingsTotal, setSettingsTotal] = useState(0);
  const unfinished = abnormalItems.filter((item) => pending[item.target]);
  const focusPending = unfinished.length > 0 && !showAll;
  const visibleItems = focusPending ? unfinished : abnormalItems;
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

  const iconByTarget = new Map<string, string>();
  const iconByAppName = new Map<string, string>();
  for (const a of associations) {
    const url = a.resolved_icon ? icons[a.resolved_icon] : undefined;
    if (!url) continue;
    iconByTarget.set(a.target, url);
    if (a.display_name) iconByAppName.set(a.display_name, url);
  }

  const restorableCount = abnormalItems.filter(
    (i) => i.status === "drifted" || i.status === "unset"
  ).length;
  const missingCount = visibleItems.filter((i) => i.status === "target_missing").length;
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
          className={`lt-stage ${collapsed ? "collapsed" : ""}`}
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
                  { value: "all", label: tr("全部差异", "All differences"), count: abnormalItems.length },
                ]}
              />
            ) : (
              <div className="lt-stage-title">
                <span className="lt-status-dot alert" aria-hidden="true" />
                <span>
                  <span className="das-tabular">{abnormalItems.length}</span>{" "}
                  {tr("项与配置不一致", "differ from profile")}
                </span>
              </div>
            )}
            {!collapsed && (
              <span className="lt-stage-sub">{tr("当前默认应用 → 配置中的应用", "Current app → Saved app")}</span>
            )}
            <div className="lt-stage-actions">
              <Button
                size="sm"
                variant="ghost"
                icon={collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                onClick={() => setCollapsed((v) => !v)}
              >
                {collapsed ? tr("展开", "Expand") : tr("收起", "Collapse")}
              </Button>
              {missingCount > 0 && !focusPending && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Wrench size={12} />}
                  onClick={onOpenMissingWizard}
                >
                  {tr(`替换配置中的应用 (${missingCount})`, `Replace missing (${missingCount})`)}
                </Button>
              )}
              {focusPending && retry.length > 0 && (
                <Button size="sm" variant="primary" icon={<RotateCcw size={12} />}
                  loading={restoringAll} disabled={busyRestoring} onClick={() => onRetry(retry)}>
                  {tr(`按配置重试 (${retry.length})`, `Retry failed (${retry.length})`)}
                </Button>
              )}
              {!focusPending && restorableCount > 0 && (
                <Button
                  size="sm"
                  variant="primary"
                  loading={restoringAll}
                  disabled={busyRestoring}
                  icon={<RotateCcw size={12} />}
                  title={tr(`选择哪些格式要使用「${activeProfile.name}」中的应用`, `Review defaults before applying “${activeProfile.name}”`)}
                  onClick={onRestoreAll}
                >
                  {tr(`按配置恢复 (${restorableCount})…`, `Apply profile (${restorableCount})…`)}
                </Button>
              )}
            </div>
          </div>

          {!collapsed && (
            <div className="lt-stage-list">
              {visibleItems.map((item) => {
                const issue = pending[item.target];
                const requiresSettings = issue?.action === "settings";
                const isDrifted = item.status === "drifted";
                const isUnset = item.status === "unset";
                const isMissing = item.status === "target_missing";
                const busy = restoringTarget === item.target;
                const actualName = item.actual_display_name ?? item.actual_prog_id ?? tr("未设置", "Not set");
                const actualIcon = iconByTarget.get(item.target);
                const expectedIcon = iconByAppName.get(item.expected_display_name);

                return (
                  <div key={item.target} className="lt-stage-row">
                    <button
                      type="button"
                      className="lt-stage-ext"
                      onClick={() => onSelectTarget(item.target)}
                      title={tr("点击查看所有可选应用", "Inspect available apps")}
                    >
                      {item.target}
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
                          onClick={onOpenMissingWizard}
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
