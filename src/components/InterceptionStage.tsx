import { useMemo, useState } from "react";
import {
  ArrowRight,
  BookmarkPlus,
  Check,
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
import type { AssocProfile, AssocSummary, BatchApplyReport, DiffItem } from "../types";
import { AppIcon } from "./AppIcon";
import { Button } from "./ui";

interface InterceptionStageProps {
  activeProfile: AssocProfile | null;
  loading: boolean;
  associations: AssocSummary[];
  icons: Record<string, string>;
  abnormalItems: DiffItem[];
  restoringAll: boolean;
  restoringTarget: string | null;
  ucpdReport: BatchApplyReport | null;
  validAllCount: number;
  presetBusy: boolean;
  onSelectTarget: (target: string) => void;
  onRestoreAll: () => void;
  onRestoreOne: (item: DiffItem) => void;
  onAcceptActual: (item: DiffItem) => void;
  onAcceptFallback: (item: DiffItem, fallbackProgId: string) => void;
  onOpenMissingWizard: () => void;
  onDismissUcpdReport: () => void;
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
  ucpdReport,
  validAllCount,
  presetBusy,
  onSelectTarget,
  onRestoreAll,
  onRestoreOne,
  onAcceptActual,
  onAcceptFallback,
  onOpenMissingWizard,
  onDismissUcpdReport,
  onOpenPreset,
  onOpenCaptureAll,
}: InterceptionStageProps) {
  const { tr } = useI18n();
  const [collapsed, setCollapsed] = useState(false);

  const assocByTarget = useMemo(() => {
    const m = new Map<string, AssocSummary>();
    for (const a of associations) m.set(a.target.toLowerCase(), a);
    return m;
  }, [associations]);

  const iconByTarget = new Map<string, string>();
  const iconByAppName = new Map<string, string>();
  for (const a of associations) {
    const url = a.resolved_icon ? icons[a.resolved_icon] : undefined;
    if (!url) continue;
    iconByTarget.set(a.target, url);
    if (a.display_name) iconByAppName.set(a.display_name, url);
  }

  // Live step-by-step progress for Windows-protected (UCPD) items
  const ucpdSteps = useMemo(() => {
    const raw =
      ucpdReport?.items.filter(
        (i) => "Ok" in i.outcome && i.outcome.Ok.kind === "ucpd_protected"
      ) ?? [];
    return raw.map((it) => {
      const outcome = "Ok" in it.outcome ? it.outcome.Ok : null;
      const uri =
        outcome && outcome.kind === "ucpd_protected"
          ? outcome.deeplink.uri
          : "ms-settings:defaultapps";
      const curAssoc = assocByTarget.get(it.target.toLowerCase());
      const done = Boolean(
        curAssoc?.effective_prog_id &&
          curAssoc.effective_prog_id.toLowerCase() === it.expected_prog_id.toLowerCase()
      );
      const expectedLabel =
        activeProfile?.rules[it.target]?.display_name ?? it.expected_prog_id;
      return {
        target: it.target,
        expectedLabel,
        uri,
        done,
      };
    });
  }, [ucpdReport, assocByTarget, activeProfile]);

  const ucpdDoneCount = ucpdSteps.filter((s) => s.done).length;
  const activeUcpdStep = ucpdSteps.find((s) => !s.done) ?? null;

  const restorableCount = abnormalItems.filter(
    (i) => i.status === "drifted" || i.status === "unset"
  ).length;
  const missingCount = abnormalItems.filter((i) => i.status === "target_missing").length;
  const hasAnyUcpdInStage = abnormalItems.some((i) => i.likely_ucpd_protected);

  return (
    <>
      {!activeProfile && !loading && associations.length > 0 && (
        <section className="lt-guide" aria-label={tr("快速上手", "Quick start")}>
          <div className="lt-guide-head">
            <div className="lt-guide-heading">
              <span className="lt-guide-title">{tr("两步开始使用 Latch", "Get started with Latch")}</span>
              <span className="lt-guide-sub">{tr("尚未启用保护配置", "No active profile")}</span>
            </div>
            <div className="lt-strip-ops">
              <Button
                size="sm"
                variant="secondary"
                loading={presetBusy}
                icon={<Sparkles size={13} />}
                onClick={onOpenPreset}
              >
                {tr("内置推荐", "Presets")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                icon={<BookmarkPlus size={13} />}
                onClick={onOpenCaptureAll}
              >
                {tr(`保存当前配置 (${validAllCount})`, `Save defaults (${validAllCount})`)}
              </Button>
            </div>
          </div>

          <div className="lt-guide-grid">
            <div className="lt-guide-col">
              <span className="lt-step-num">1</span>
              <div className="lt-guide-col-text">
                <span className="lt-guide-col-title">{tr("切换默认", "Switch defaults")}</span>
                <span className="lt-guide-col-desc">
                  {tr("点击扩展名更换，或直接拖入文件", "Click any extension, or drop a file")}
                </span>
              </div>
            </div>
            <div className="lt-guide-col">
              <span className="lt-step-num">2</span>
              <div className="lt-guide-col-text">
                <span className="lt-guide-col-title">{tr("保存保护", "Save & guard")}</span>
                <span className="lt-guide-col-desc">
                  {tr("存为配置，被其他软件改写时一键恢复", "Save as a profile to restore with one click")}
                </span>
              </div>
            </div>
          </div>
        </section>
      )}

      {activeProfile && abnormalItems.length > 0 && (
        <section
          className={`lt-stage ${collapsed ? "collapsed" : ""}`}
          aria-label={tr("已修改项恢复列表", "Modified items")}
        >
          <div className="lt-stage-head">
            <div className="lt-stage-title">
              <span className="lt-status-dot alert" aria-hidden="true" />
              <span>
                <span className="das-tabular">{abnormalItems.length}</span>{" "}
                {tr("项与配置不一致", "differ from profile")}
              </span>
            </div>
            <div className="lt-stage-actions">
              <Button
                size="sm"
                variant="ghost"
                icon={collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                onClick={() => setCollapsed((v) => !v)}
              >
                {collapsed ? tr("展开", "Expand") : tr("收起", "Collapse")}
              </Button>
              {missingCount > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Wrench size={12} />}
                  onClick={onOpenMissingWizard}
                >
                  {tr(`替换缺失软件 (${missingCount})`, `Replace missing (${missingCount})`)}
                </Button>
              )}
              {restorableCount > 0 && (
                <Button
                  size="sm"
                  variant="primary"
                  loading={restoringAll}
                  icon={<RotateCcw size={12} />}
                  onClick={onRestoreAll}
                >
                  {tr(`一键恢复全部 (${restorableCount})`, `Restore all (${restorableCount})`)}
                </Button>
              )}
            </div>
          </div>

          {!collapsed && (
            <div className="lt-stage-list">
              {abnormalItems.map((item) => {
                const isDrifted = item.status === "drifted";
                const isUnset = item.status === "unset";
                const isMissing = item.status === "target_missing";
                const busy = restoringTarget === item.target;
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
                      <span className="lt-stage-side intruder">
                        {isDrifted && actualIcon && (
                          <AppIcon dataUrl={actualIcon} alt="" size={18} />
                        )}
                        <span>
                          {isUnset
                            ? tr("关联已清空", "Cleared")
                            : isMissing
                            ? tr("原软件未安装", "Not installed")
                            : item.actual_display_name ?? tr("未知应用", "Unknown")}
                        </span>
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

                        {item.likely_ucpd_protected && (
                          <span className="lt-stage-note">
                            {tr("需系统设置确认", "Windows Settings")}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="lt-stage-ops">
                      {(isDrifted || isUnset) && (
                        <Button
                          size="sm"
                          variant="soft"
                          loading={busy}
                          icon={<RotateCcw size={12} />}
                          onClick={() => onRestoreOne(item)}
                        >
                          {tr("恢复", "Restore")}
                        </Button>
                      )}

                      {isDrifted && item.actual_prog_id && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => onAcceptActual(item)}
                          title={tr("将当前软件更新为配置默认", "Keep current app in profile")}
                        >
                          {tr("保留当前", "Keep")}
                        </Button>
                      )}

                      {isMissing && (
                        <Button
                          size="sm"
                          variant="soft"
                          onClick={() =>
                            item.fallback_suggestions.length > 0
                              ? onAcceptFallback(item, item.fallback_suggestions[0])
                              : onOpenMissingWizard()
                          }
                        >
                          {tr("替换软件", "Replace")}
                        </Button>
                      )}

                      {item.likely_ucpd_protected ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<ExternalLink size={13} />}
                          onClick={() => api.openSettingsDeeplink(item.deeplink.uri)}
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

      {/* Step-by-Step Windows Settings Confirmation Wizard */}
      {ucpdSteps.length > 0 && (
        <section className="lt-wizard" aria-label={tr("系统设置连续确认向导", "Windows Settings confirmation")}>
          <div className="lt-wizard-head">
            <div className="lt-wizard-title">
              <Shield size={15} color="var(--accent-text)" style={{ flexShrink: 0 }} />
              {activeUcpdStep ? (
                <span>
                  {tr("Windows 设置确认 · ", "Windows Settings · ")}
                  <strong className="das-tabular">
                    {ucpdDoneCount}/{ucpdSteps.length}
                  </strong>
                </span>
              ) : (
                <span>
                  {tr(`全部 ${ucpdSteps.length} 项已确认完成`, `All ${ucpdSteps.length} items confirmed`)}
                </span>
              )}
            </div>
            <Button
              size="sm"
              variant="ghost"
              icon={<X size={13} />}
              onClick={onDismissUcpdReport}
              aria-label={tr("关闭向导", "Close wizard")}
            />
          </div>

          <div className="lt-wizard-bar" aria-hidden="true">
            <div
              className="lt-wizard-bar-fill"
              style={{ width: `${Math.round((ucpdDoneCount / ucpdSteps.length) * 100)}%` }}
            />
          </div>

          <div className="lt-wizard-steps">
            {ucpdSteps.map((step, idx) => {
              const isCurrent = activeUcpdStep?.target === step.target;
              return (
                <button
                  key={step.target}
                  type="button"
                  className={`lt-wizard-chip ${step.done ? "done" : isCurrent ? "current" : ""}`}
                  onClick={() => api.openSettingsDeeplink(step.uri)}
                >
                  {step.done ? (
                    <Check size={12} strokeWidth={2.6} />
                  ) : (
                    <span className="das-tabular">{idx + 1}.</span>
                  )}
                  <span className="das-mono">{step.target}</span>
                  <span className="lt-wizard-app">→ {step.expectedLabel}</span>
                </button>
              );
            })}
          </div>

          {activeUcpdStep && (
            <div className="lt-wizard-foot">
              <span className="lt-wizard-hint">
                {tr("将 ", "Set ")}
                <strong className="das-mono">{activeUcpdStep.target}</strong>
                {tr(" 设为 ", " to ")}
                <strong>{activeUcpdStep.expectedLabel}</strong>
                {tr("，切回后自动继续", " — advances automatically when you return")}
              </span>
              <Button
                size="sm"
                variant="primary"
                icon={<ExternalLink size={12} />}
                onClick={() => api.openSettingsDeeplink(activeUcpdStep.uri)}
              >
                {tr(`打开设置 · ${activeUcpdStep.target}`, `Open Settings · ${activeUcpdStep.target}`)}
              </Button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
