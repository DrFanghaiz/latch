import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, Layers, Shield } from "lucide-react";
import { useChanges } from "./ChangeHistory";
import { api } from "../api";
import { useI18n } from "../i18n";
import { applyIssueSummary } from "../utils/applyFeedback";
import { BatchProfileSync, BatchSettingsPanel, type BatchSettingsReport } from "./BatchSettingsPanel";
import type {
  AssocCategory,
  AssocProfile,
  AssocSummary,
  CategoryAppOption,
  GuardMode,
} from "../types";
import { AppIcon } from "./AppIcon";
import { Button, ConfirmPopover, SegmentedControl, Sheet, toast } from "./ui";

export interface AppGroupRef {
  key: string;
  displayName: string;
  executable: string | null;
  resolvedIcon: string | null;
  category: AssocCategory | "all";
  currentTargets: string[];
  scope?: string[];
}

interface AppActionsSheetProps {
  app: AppGroupRef | null;
  associations: AssocSummary[];
  icons: Record<string, string>;
  activeProfile: AssocProfile | null;
  stateVersion: number;
  onClose: () => void;
  onChanged: () => void;
  onSelectTarget: (target: string) => void;
}

type SheetTab = "replace" | "takeover";
type PolicyChoice = "off" | GuardMode;

function sameApp(a: AppGroupRef, opt: CategoryAppOption): boolean {
  if (a.executable && opt.executable) {
    return a.executable.trim().toLowerCase() === opt.executable.trim().toLowerCase();
  }
  return a.displayName.trim().toLowerCase() === opt.display_name.trim().toLowerCase();
}

function shortExe(executable: string | null, isUwp: boolean, isEn: boolean): string {
  if (executable) {
    const parts = executable.split(/[\\/]/);
    return parts[parts.length - 1] || executable;
  }
  return isUwp ? (isEn ? "Microsoft Store App" : "Microsoft Store 应用") : "";
}

export function AppActionsSheet({
  app,
  associations,
  icons,
  activeProfile,
  stateVersion,
  onClose,
  onChanged,
  onSelectTarget,
}: AppActionsSheetProps) {
  const { noteRules, noteDefaults, notePending } = useChanges();
  const { tr, isEn, categoryLabel } = useI18n();

  const [requestedTab, setTab] = useState<SheetTab>("replace");
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [categoryOptions, setCategoryOptions] = useState<CategoryAppOption[]>([]);
  const [extraIcons, setExtraIcons] = useState<Record<string, string>>({});
  const [iconResetTick, setIconResetTick] = useState(0);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api.onIconsReset(() => {
      if (disposed) return;
      setExtraIcons({});
      setIconResetTick((n) => n + 1);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const [replaceTargets, setReplaceTargets] = useState<Set<string>>(new Set());
  const [selectedReplacementKey, setSelectedReplacementKey] = useState<string | null>(null);
  const [takeoverChecked, setTakeoverChecked] = useState<Set<string>>(new Set());

  const [syncProfile, setSyncProfile] = useState(false);
  const [applying, setApplying] = useState(false);
  const [guardBusy, setGuardBusy] = useState(false);
  const [ucpdReport, setUcpdReport] = useState<BatchSettingsReport | null>(null);
  const initialized = useRef(false);

  // A filtered group can shrink after a system change, but must not gain unseen formats.
  const currentRows = useMemo(() => {
    if (!app) return [];
    const originallyShown = new Set(app.currentTargets);
    return associations.filter((a) =>
      originallyShown.has(a.target) &&
      (a.executable?.toLowerCase() ?? a.display_name ?? a.effective_prog_id) === app.key
    );
  }, [app, associations]);
  const currentTargets = useMemo(() => currentRows.map((a) => a.target), [currentRows]);
  const missing = currentRows.some((a) => a.executable_missing);
  const replaceOnly = missing || app?.category === "all";
  const tab = replaceOnly ? "replace" : requestedTab;
  const categoryTargets = useMemo(() => {
    if (!app) return [];
    if (replaceOnly) return currentTargets;
    return associations.filter((a) => a.category === app.category && (!app.scope || app.scope.includes(a.target))).map((a) => a.target);
  }, [app, associations, currentTargets, replaceOnly]);
  // Focus updates stateVersion before the scan returns a new associations array.
  // Only enumerate candidates a second time when the scope actually changed.
  const categoryKey = categoryTargets.join("|");
  const currentKey = currentTargets.join("|");

  useEffect(() => {
    initialized.current = false;
    setSyncProfile(false);
    setUcpdReport(null);
    setCategoryOptions([]);
    setReplaceTargets(new Set());
    setTakeoverChecked(new Set());
    setSelectedReplacementKey(null);
    setTab("replace");
  }, [app?.key, app?.category]);

  useEffect(() => {
    if (!app) return;
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);

    api
      .getCategoryCandidates(categoryTargets)
      .then(async (list) => {
        if (cancelled) return;
        const initial = !initialized.current;
        initialized.current = true;
        setCategoryOptions(list);
        setLoading(false);

        const selfOpt = !replaceOnly && list.find((opt) => sameApp(app, opt));
        const claimable = selfOpt
          ? Object.keys(selfOpt.target_prog_ids).filter(
              (t) => !selfOpt.already_current_targets.includes(t)
            )
          : [];
        setTakeoverChecked((prev) => new Set(claimable.filter((t) => prev.has(t))));
        setReplaceTargets((prev) => new Set(currentTargets.filter((t) => initial || prev.has(t))));

        const otherCandidates = list.filter(
          (opt) =>
            !sameApp(app, opt) &&
            currentTargets.some((t) => t in opt.target_prog_ids)
        );
        setSelectedReplacementKey((prev) => {
          if (initial) return null;
          return otherCandidates.some((opt) => opt.app_key === prev) ? prev : null;
        });
        if (initial && otherCandidates.length === 0 && claimable.length > 0) {
          setTab("takeover");
        }

        const missingSpecs = Array.from(
          new Set(list
            .map((o) => o.resolved_icon)
            .filter((s): s is string => Boolean(s && (iconResetTick > 0 || (!icons[s] && !extraIcons[s]))))
          )
        );
        if (missingSpecs.length > 0) {
          const loaded = await api.getIconsBatch(missingSpecs).catch((err) => {
            if (!cancelled) toast.error(tr(`读取图标失败：${String(err)}`, `Failed to load icons: ${String(err)}`));
            return {};
          });
          if (!cancelled) setExtraIcons((prev) => ({ ...prev, ...loaded }));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setCategoryOptions([]);
          setLoadFailed(true);
          setLoading(false);
          toast.error(tr(`读取可用软件失败：${String(err)}`, `Failed to load apps: ${String(err)}`));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [app, categoryKey, currentKey, missing, replaceOnly, stateVersion, iconResetTick, retry, tr]);

  const selfOption = useMemo(
    () => (app && !replaceOnly ? categoryOptions.find((opt) => sameApp(app, opt)) ?? null : null),
    [app, categoryOptions, replaceOnly]
  );

  const claimableTargets = useMemo(() => {
    if (!selfOption) return [];
    return Object.keys(selfOption.target_prog_ids).filter(
      (t) => !selfOption.already_current_targets.includes(t)
    );
  }, [selfOption]);

  const selectedForReplacement = useMemo(
    () => currentTargets.filter((t) => replaceTargets.has(t)),
    [currentTargets, replaceTargets]
  );

  const replacementOptions = useMemo(() => {
    if (!app) return [];
    return categoryOptions
      .filter((opt) => !sameApp(app, opt))
      .map((opt) => {
        const covered = selectedForReplacement.filter((t) => t in opt.target_prog_ids);
        return { opt, covered };
      })
      .filter((x) => x.covered.length > 0)
      .sort((a, b) => b.covered.length - a.covered.length);
  }, [app, categoryOptions, selectedForReplacement]);

  const activeReplacement = useMemo(
    () => replacementOptions.find((x) => x.opt.app_key === selectedReplacementKey) ?? null,
    [replacementOptions, selectedReplacementKey]
  );

  // Detect uniform protection state across all current targets of this app
  const uniformPolicy = useMemo<PolicyChoice | "mixed">(() => {
    if (!activeProfile || currentTargets.length === 0) return "off";
    const states = new Set<PolicyChoice>(
      currentTargets.map((t) => activeProfile.rules[t]?.guard_mode ?? "off")
    );
    return states.size === 1 ? Array.from(states)[0] : "mixed";
  }, [currentTargets, activeProfile]);

  // Keep any saved alternative: it may still be used to restore the format.
  const guardTargets = missing
    ? currentRows.filter((row) => row.executable_missing && row.effective_prog_id &&
        activeProfile?.rules[row.target]?.prog_id.toLowerCase() === row.effective_prog_id.toLowerCase()
      ).map((row) => row.target)
    : currentTargets;
  const handleBatchAppGuard = async (choice: PolicyChoice) => {
    if (!app || !activeProfile || guardBusy || applying || loading || !guardTargets.length) return;
    if (missing && choice !== "off") return;
    setGuardBusy(true);
    try {
      const updated = await api.setTargetsGuardMode(
        activeProfile.id,
        guardTargets,
        choice === "off" ? null : choice
      );
      const label =
        choice === "off"
          ? tr("已移出配置", "Removed from profile")
          : choice === "auto_restore"
            ? tr("已设为自动按配置改回", "Auto-restore from profile enabled")
            : choice === "record_only"
              ? tr("已设为仅记录", "Set to Record only")
              : tr("已设为仅提醒", "Set to Notify");
      noteRules(activeProfile, updated, guardTargets,
        tr(
          `此组 ${guardTargets.length} 种格式${label}`,
          `${label} for ${guardTargets.length} formats of ${app.displayName}`
        )
      );
      onChanged();
    } catch (err) {
      toast.error(tr(`更新保护失败：${String(err)}`, `Update failed: ${String(err)}`));
    } finally {
      setGuardBusy(false);
    }
  };

  const handleApply = async () => {
    if (!app || loading || guardBusy || applying) return;
    const replacement = tab === "replace";
    const targets = changing;
    if (!destination || targets.length === 0) return;

    setApplying(true);
    setUcpdReport(null);
    try {
      const rep = await api.applyCategoryBatch(
        replacement
          ? `${app.displayName} → ${destination.display_name}`
          : `${app.displayName} (${categoryLabel(app.category)})`,
        Object.fromEntries(targets.map((t) => [t, destination.target_prog_ids[t]])),
        activeProfile && syncProfile ? activeProfile.id : null
      );
      notePending(rep.items, { saveTo: activeProfile && syncProfile ? activeProfile.id : null });
      const issues = applyIssueSummary(rep, tr);
      if (issues) {
        if (rep.applied_count) noteDefaults(rep);
        toast.warning(rep.applied_count ? tr(`已切换 ${rep.applied_count} 项，${issues}`, `Updated ${rep.applied_count}. ${issues}`) : issues);
        setUcpdReport({ ...rep, app: destination });
        onChanged();
      } else if (rep.applied_count > 0) {
        noteDefaults(rep, tr(
          `已将 ${rep.applied_count} 项格式改用 ${destination.display_name}`,
          `Switched ${rep.applied_count} formats to ${destination.display_name}`
        ));
        onChanged();
        onClose();
      } else {
        toast.info(tr("所选格式无需变更", "Selected formats already matched"));
      }
    } catch (err) {
      toast.error(tr(`批量应用失败：${String(err)}`, `Batch update failed: ${String(err)}`));
    } finally {
      setApplying(false);
    }
  };

  const allIcons = { ...icons, ...extraIcons };
  const unsupported = activeReplacement ? selectedForReplacement.length - activeReplacement.covered.length : 0;
  const selectedTakeover = claimableTargets.filter((t) => takeoverChecked.has(t));
  const selectedTakeoverCount = selectedTakeover.length;
  const changing = tab === "replace" ? activeReplacement?.covered ?? [] : selectedTakeover;
  const destination = tab === "replace" ? activeReplacement?.opt ?? null : selfOption;

  return (
    <Sheet
      open={Boolean(app)}
      className="lt-app-actions"
      wide
      onClose={() => !applying && !guardBusy && onClose()}
      title={
        app && (
          <div className="das-app">
            <AppIcon
              size={24}
              dataUrl={app.resolvedIcon ? allIcons[app.resolvedIcon] : undefined}
              name={app.displayName}
            />
            <div className="das-app-info">
              <span className="das-app-name">{app.displayName}</span>
              {app.executable && (
                <span className="das-app-sub das-mono" title={app.executable}>
                  {shortExe(app.executable, false, isEn)}
                </span>
              )}
            </div>
          </div>
        )
      }
      footer={
        <>
          <BatchProfileSync profile={activeProfile} app={destination} targets={changing}
            busy={applying} checked={syncProfile} onChange={setSyncProfile} />

          {tab === "replace" ? (
            <Button
              variant="primary"
              size="sm"
              loading={applying}
              disabled={loading || guardBusy || !activeReplacement}
              icon={<ArrowRight size={13} />}
              onClick={handleApply}
            >
              {activeReplacement
                ? tr(`设为默认应用 (${activeReplacement.covered.length})`, `Set as default (${activeReplacement.covered.length})`)
                : tr("选择替代应用", "Select replacement")}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              loading={applying}
              disabled={loading || guardBusy || selectedTakeoverCount === 0}
              icon={<Layers size={13} />}
              onClick={handleApply}
            >
              {tr(`设为默认应用 (${selectedTakeoverCount})`, `Set as default (${selectedTakeoverCount})`)}
            </Button>
          )}
        </>
      }
    >
      {app && (
        <>
          {missing && (
            <div className="lt-review-bar">
              <span>{tr("找不到程序文件，请改用其他应用。", "Program file missing. Choose another app.")}</span>
              {guardTargets.length > 0 && (
                <ConfirmPopover
                  message={tr(
                    `从当前配置移除 ${guardTargets.length} 项失效规则？默认应用不变。`,
                    `Remove ${guardTargets.length} unavailable ${guardTargets.length === 1 ? "app rule" : "app rules"}? Windows defaults stay unchanged.`
                  )}
                  confirmLabel={tr("移除", "Remove")}
                  onConfirm={() => handleBatchAppGuard("off")}
                >
                  <Button variant="ghost" size="sm" disabled={guardBusy || applying || loading}>
                    {tr("移出配置", "Remove from profile")}
                  </Button>
                </ConfirmPopover>
              )}
            </div>
          )}
          {!replaceOnly && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <SegmentedControl<SheetTab>
                value={tab}
                ariaLabel={tr("软件批量操作", "App actions")}
                onChange={(next) => {
                  if (applying || next === tab) return;
                  setUcpdReport(null);
                  setSyncProfile(false);
                  setTab(next);
                }}
                options={[
                  { value: "replace", label: tr("改用其他应用", "Switch to another app"), count: currentTargets.length },
                  { value: "takeover", label: tr("用此应用打开更多格式", "Use for more formats"), count: claimableTargets.length },
                ]}
              />
              <span className="das-pill neutral">{categoryLabel(app.category)}</span>
            </div>
          )}

          {ucpdReport && !(missing && sameApp(app, ucpdReport.app)) && (
            <BatchSettingsPanel
              report={ucpdReport}
              busy={loading || applying || guardBusy}
              setApplying={setApplying}
              onReport={setUcpdReport}
              associations={associations}
              syncTo={syncProfile ? activeProfile : null}
              onChanged={onChanged}
            />
          )}

          {loading && categoryOptions.length === 0 ? (
            <div className="das-card">
              {[0, 1, 2].map((i) => (
                <div key={i} className="das-skeleton-row">
                  <div className="das-skel" style={{ width: 26, height: 26, borderRadius: 6 }} />
                  <div className="das-skel" style={{ width: "45%", height: 14 }} />
                </div>
              ))}
            </div>
          ) : loadFailed ? (
            <div className="das-empty" role="alert">
              {tr("无法读取可选应用", "Could not load apps")}
              <Button size="sm" onClick={() => setRetry((n) => n + 1)}>{tr("重试", "Retry")}</Button>
            </div>
          ) : tab === "replace" && currentTargets.length === 0 ? (
            <div className="das-card">
              <div className="das-empty" style={{ padding: "24px 16px" }}>
                {tr("原选格式已不再由该软件打开", "This app no longer handles the selected formats")}
              </div>
            </div>
          ) : tab === "replace" ? (
            <>
              <div>
                <div className="lt-audit-section-head">
                  <span className="das-section-label" style={{ marginBottom: 0 }}>
                    {tr("要更换的格式", "Formats to change")}
                  </span>
                  <span className="lt-count-quiet">
                    {tr(
                      `已选 ${selectedForReplacement.length} / ${currentTargets.length}`,
                      `${selectedForReplacement.length} / ${currentTargets.length} selected`
                    )}
                  </span>
                </div>
                <div className="lt-panel-card">
                  <div className="das-chip-grid">
                    {currentTargets.map((ext) => {
                      const checked = replaceTargets.has(ext);
                      return (
                        <button
                          key={ext}
                          type="button"
                          aria-pressed={checked}
                          className={`das-ext-chip ${checked ? "checked" : ""}`}
                          disabled={applying}
                          onClick={() =>
                            setReplaceTargets((prev) => {
                              const next = new Set(prev);
                              if (next.has(ext)) next.delete(ext);
                              else next.add(ext);
                              return next;
                            })
                          }
                        >
                          {checked && <Check size={11} strokeWidth={2.5} />}
                          <span>{ext}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div>
                <div className="lt-audit-section-head">
                  <span className="das-section-label" style={{ marginBottom: 0 }}>
                    {tr("选择替代应用", "Replacement app")}
                  </span>
                  <span className="lt-count-quiet" role="status">
                    {unsupported ? tr("其余 " + unsupported + " 项不变", "Leaving " + unsupported + " unchanged")
                      : tr(replacementOptions.length + " 个可用", replacementOptions.length + " available")}
                  </span>
                </div>
                {selectedForReplacement.length === 0 ? (
                  <span className="lt-count-quiet">{tr("请先勾选格式", "Select formats first")}</span>
                ) : replacementOptions.length === 0 ? (
                  <div className="das-card">
                    <div className="das-empty" style={{ padding: "24px 16px" }}>
                      <div className="das-empty-title">
                        {tr("暂无可用替代软件", "No alternative apps found")}
                      </div>
                      <div className="das-empty-desc">
                        {tr("可点下方格式单独修改，或先添加便携 .exe。", "Click a format below or register a portable .exe.")}
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                        {selectedForReplacement.map((ext) => (
                          <Button
                            key={ext}
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              onClose();
                              onSelectTarget(ext);
                            }}
                          >
                            {tr(`单独修改 ${ext}`, `Edit ${ext}`)}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="das-cand-list">
                    {replacementOptions.map(({ opt, covered }) => {
                      const active = activeReplacement?.opt.app_key === opt.app_key;
                      return (
                        <button
                          key={opt.app_key}
                          type="button"
                          disabled={applying}
                          aria-pressed={active}
                          className={`das-cand-item ${active ? "current" : ""}`}
                          onClick={() => {
                            if (!active) { setUcpdReport(null); setSyncProfile(false); }
                            setSelectedReplacementKey(opt.app_key);
                          }}
                        >
                          <div className="das-app" style={{ flex: 1 }}>
                            <AppIcon
                              size={26}
                              dataUrl={opt.resolved_icon ? allIcons[opt.resolved_icon] : undefined}
                              name={opt.display_name}
                            />
                            <div className="das-app-info">
                              <span className="das-app-name">{opt.display_name}</span>
                              <span className="das-app-sub das-mono">
                                {covered.length === selectedForReplacement.length
                                  ? tr("支持 ", "Supports ")
                                  : tr(`支持 ${covered.length}/${selectedForReplacement.length} 项 · `, `Supports ${covered.length} of ${selectedForReplacement.length} · `)}
                                {covered.join(" ")}
                              </span>
                            </div>
                          </div>
                          {active ? (
                            <span className="das-pill accent">
                              <Check size={11} strokeWidth={2.4} /> {tr("已选", "Selected")}
                            </span>
                          ) : (
                            <span className="das-tabular" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                              {tr(`${covered.length} 项`, `${covered.length}`)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div>
              <div className="lt-audit-section-head">
                <span className="das-section-label" style={{ marginBottom: 0 }}>
                  {tr(
                    `此应用还能打开的${categoryLabel(app.category)}格式`,
                    `More formats in ${categoryLabel(app.category)}`
                  )}
                </span>
                {claimableTargets.length > 0 && (
                  <button
                    type="button"
                    className="lt-link-toggle"
                    disabled={applying}
                    style={{ color: "var(--accent-text)" }}
                    onClick={() =>
                      setTakeoverChecked(
                        selectedTakeoverCount === claimableTargets.length
                          ? new Set()
                          : new Set(claimableTargets)
                      )
                    }
                  >
                    {selectedTakeoverCount === claimableTargets.length
                      ? tr("取消全选", "Clear all")
                      : tr("全选", "Select all")}
                  </button>
                )}
              </div>

              {claimableTargets.length === 0 ? (
                <div className="das-card">
                  <div className="das-empty" style={{ padding: "28px 16px" }}>
                    <div className="das-empty-title">
                      {selfOption
                        ? tr("所有支持的格式都已用此应用打开", "Already the default for all supported formats")
                        : tr("未找到其他支持的格式", "No other supported formats found")}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="lt-panel-card">
                  <div className="das-chip-grid">
                    {claimableTargets.map((ext) => {
                      const checked = takeoverChecked.has(ext);
                      return (
                        <button
                          key={ext}
                          type="button"
                          aria-pressed={checked}
                          className={`das-ext-chip ${checked ? "checked" : ""}`}
                          disabled={applying}
                          onClick={() =>
                            setTakeoverChecked((prev) => {
                              const next = new Set(prev);
                              if (next.has(ext)) next.delete(ext);
                              else next.add(ext);
                              return next;
                            })
                          }
                        >
                          {checked && <Check size={11} strokeWidth={2.5} />}
                          <span>{ext}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Per-App Quick Anti-Tamper Protection Strip */}
          {!missing && activeProfile && currentTargets.length > 0 && (
            <div>
              <div className="lt-audit-section-head">
                <span className="das-section-label" style={{ marginBottom: 0 }}>
                  {tr(`保护此组全部 ${currentTargets.length} 种格式`, `Protection for all ${currentTargets.length} formats in this group`)}
                </span>
                <span className="das-pill neutral">
                  <Shield size={10} />
                  {uniformPolicy === "mixed"
                    ? tr("保护方式不同", "Mixed modes")
                    : tr("保护方式相同", "Same mode")}
                </span>
              </div>
              <div className="lt-panel-card" style={{ gap: 8 }}>
                <span className="lt-review-note">
                  {tr("点击后立即生效，不受上方勾选影响。已有规则保留配置中的应用。", "Changes apply immediately regardless of selection. Existing rules keep their saved apps.")}
                </span>
                <div className="lt-policy-grid" role="group" aria-label={tr("整组保护方式", "Protection for this group")}>
                  {(
                    [
                      { value: "off", label: uniformPolicy === "off" ? tr("不保护", "Off") : tr("移出配置", "Remove rules") },
                      { value: "notify", label: tr("仅提醒", "Notify") },
                      { value: "auto_restore", label: tr("自动按配置改回", "Auto-restore") },
                      { value: "record_only", label: tr("仅记录", "Log") },
                    ] as { value: PolicyChoice; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={guardBusy || applying || loading}
                      className={`lt-policy-btn ${uniformPolicy === opt.value ? "active" : ""}`}
                      aria-pressed={uniformPolicy === opt.value}
                      onClick={() => handleBatchAppGuard(opt.value)}
                    >
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
