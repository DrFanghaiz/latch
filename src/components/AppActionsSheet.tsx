import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Check, ExternalLink, Layers, Shield } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  AssocCategory,
  AssocProfile,
  AssocSummary,
  BatchApplyReport,
  CategoryAppOption,
  GuardMode,
} from "../types";
import { AppIcon } from "./AppIcon";
import { Button, SegmentedControl, Sheet, Switch, toast } from "./ui";

export interface AppGroupRef {
  key: string;
  displayName: string;
  executable: string | null;
  resolvedIcon: string | null;
  category: AssocCategory;
  currentTargets: string[];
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
  const { tr, isEn, categoryLabel } = useI18n();
  const hasActiveProfile = Boolean(activeProfile);

  const [tab, setTab] = useState<SheetTab>("replace");
  const [loading, setLoading] = useState(false);
  const [categoryOptions, setCategoryOptions] = useState<CategoryAppOption[]>([]);
  const [extraIcons, setExtraIcons] = useState<Record<string, string>>({});

  const [replaceTargets, setReplaceTargets] = useState<Set<string>>(new Set());
  const [selectedReplacementKey, setSelectedReplacementKey] = useState<string | null>(null);
  const [takeoverChecked, setTakeoverChecked] = useState<Set<string>>(new Set());

  const [syncProfile, setSyncProfile] = useState(true);
  const [applying, setApplying] = useState(false);
  const [guardBusy, setGuardBusy] = useState(false);
  const [ucpdReport, setUcpdReport] = useState<BatchApplyReport | null>(null);

  const categoryTargets = useMemo(() => {
    if (!app) return [];
    const set = new Set<string>(app.currentTargets);
    for (const a of associations) {
      if (a.category === app.category) set.add(a.target);
    }
    return Array.from(set);
  }, [app, associations]);

  useEffect(() => {
    if (!app) return;
    let cancelled = false;
    setLoading(true);
    setUcpdReport(null);
    setReplaceTargets(new Set(app.currentTargets));
    setSelectedReplacementKey(null);
    setTab("replace");

    api
      .getCategoryCandidates(categoryTargets)
      .then(async (list) => {
        if (cancelled) return;
        setCategoryOptions(list);
        setLoading(false);

        const selfOpt = list.find((opt) => sameApp(app, opt));
        const claimable = selfOpt
          ? Object.keys(selfOpt.target_prog_ids).filter(
              (t) => !selfOpt.already_current_targets.includes(t)
            )
          : [];
        setTakeoverChecked(new Set(claimable));

        const otherCandidates = list.filter(
          (opt) =>
            !sameApp(app, opt) &&
            app.currentTargets.some((t) => t in opt.target_prog_ids)
        );
        if (otherCandidates.length > 0) {
          setSelectedReplacementKey(otherCandidates[0].app_key);
        } else if (claimable.length > 0) {
          setTab("takeover");
        }

        const missingSpecs = list
          .map((o) => o.resolved_icon)
          .filter((s): s is string => Boolean(s && !icons[s]));
        if (missingSpecs.length > 0) {
          const loaded = await api.getIconsBatch(missingSpecs);
          if (!cancelled) setExtraIcons((prev) => ({ ...prev, ...loaded }));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoading(false);
          toast.error(tr(`读取可用软件失败：${String(err)}`, `Failed to load apps: ${String(err)}`));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [app, categoryTargets, stateVersion]);

  const selfOption = useMemo(
    () => (app ? categoryOptions.find((opt) => sameApp(app, opt)) ?? null : null),
    [app, categoryOptions]
  );

  const claimableTargets = useMemo(() => {
    if (!selfOption) return [];
    return Object.keys(selfOption.target_prog_ids).filter(
      (t) => !selfOption.already_current_targets.includes(t)
    );
  }, [selfOption]);

  const replacementOptions = useMemo(() => {
    if (!app) return [];
    const activeSet = replaceTargets;
    return categoryOptions
      .filter((opt) => !sameApp(app, opt))
      .map((opt) => {
        const covered = Array.from(activeSet).filter((t) => t in opt.target_prog_ids);
        return { opt, covered };
      })
      .filter((x) => x.covered.length > 0)
      .sort((a, b) => b.covered.length - a.covered.length);
  }, [app, categoryOptions, replaceTargets]);

  const activeReplacement = useMemo(
    () =>
      replacementOptions.find((x) => x.opt.app_key === selectedReplacementKey) ??
      replacementOptions[0] ??
      null,
    [replacementOptions, selectedReplacementKey]
  );

  // Detect uniform protection state across all current targets of this app
  const uniformPolicy = useMemo<PolicyChoice | "mixed">(() => {
    if (!app || !activeProfile || app.currentTargets.length === 0) return "off";
    const states = new Set<PolicyChoice>(
      app.currentTargets.map((t) => activeProfile.rules[t]?.guard_mode ?? "off")
    );
    return states.size === 1 ? Array.from(states)[0] : "mixed";
  }, [app, activeProfile]);

  const handleBatchAppGuard = async (choice: PolicyChoice) => {
    if (!app || !activeProfile || guardBusy) return;
    setGuardBusy(true);
    try {
      await api.setTargetsGuardMode(
        activeProfile.id,
        app.currentTargets,
        choice === "off" ? null : choice
      );
      const label =
        choice === "off"
          ? tr("已取消保护", "Protection removed")
          : choice === "auto_restore"
            ? tr("已设为自动恢复", "Set to Auto restore")
            : choice === "record_only"
              ? tr("已设为仅记录", "Set to Record only")
              : tr("已设为仅提醒", "Set to Notify");
      toast.success(
        tr(
          `「${app.displayName}」${app.currentTargets.length} 项格式${label}`,
          `${label} for ${app.currentTargets.length} formats of ${app.displayName}`
        )
      );
      onChanged();
    } catch (err) {
      toast.error(tr(`更新保护失败：${String(err)}`, `Update failed: ${String(err)}`));
    } finally {
      setGuardBusy(false);
    }
  };

  const handleApplyReplace = async () => {
    if (!app || !activeReplacement || activeReplacement.covered.length === 0) return;
    setApplying(true);
    setUcpdReport(null);
    try {
      const mappings: Record<string, string> = {};
      for (const t of activeReplacement.covered) {
        const pid = activeReplacement.opt.target_prog_ids[t];
        if (pid) mappings[t] = pid;
      }
      const rep = await api.applyCategoryBatch(
        `${app.displayName} → ${activeReplacement.opt.display_name}`,
        mappings,
        hasActiveProfile && syncProfile
      );
      if (rep.applied_count > 0 && rep.ucpd_protected_count === 0) {
        toast.success(
          tr(
            `已将 ${rep.applied_count} 项格式改用 ${activeReplacement.opt.display_name}`,
            `Switched ${rep.applied_count} formats to ${activeReplacement.opt.display_name}`
          )
        );
        onChanged();
        onClose();
      } else if (rep.ucpd_protected_count > 0) {
        toast.warning(
          tr(
            `已替换 ${rep.applied_count} 项，另有 ${rep.ucpd_protected_count} 项需在系统设置确认`,
            `Switched ${rep.applied_count}; ${rep.ucpd_protected_count} need Windows Settings`
          )
        );
        setUcpdReport(rep);
        onChanged();
      } else {
        toast.info(tr("所选格式无需变更", "Selected formats already matched"));
      }
    } catch (err) {
      toast.error(tr(`批量替换失败：${String(err)}`, `Replace failed: ${String(err)}`));
    } finally {
      setApplying(false);
    }
  };

  const handleApplyTakeover = async () => {
    if (!app || !selfOption) return;
    const targets = claimableTargets.filter((t) => takeoverChecked.has(t));
    if (targets.length === 0) return;
    setApplying(true);
    setUcpdReport(null);
    try {
      const mappings: Record<string, string> = {};
      for (const t of targets) {
        const pid = selfOption.target_prog_ids[t];
        if (pid) mappings[t] = pid;
      }
      const rep = await api.applyCategoryBatch(
        `${app.displayName} (${categoryLabel(app.category)})`,
        mappings,
        hasActiveProfile && syncProfile
      );
      if (rep.applied_count > 0 && rep.ucpd_protected_count === 0) {
        toast.success(
          tr(
            `已由 ${app.displayName} 接管 ${rep.applied_count} 项格式`,
            `${app.displayName} now handles ${rep.applied_count} more formats`
          )
        );
        onChanged();
        onClose();
      } else if (rep.ucpd_protected_count > 0) {
        toast.warning(
          tr(
            `已接管 ${rep.applied_count} 项，另有 ${rep.ucpd_protected_count} 项需在系统设置确认`,
            `Updated ${rep.applied_count}; ${rep.ucpd_protected_count} need Windows Settings`
          )
        );
        setUcpdReport(rep);
        onChanged();
      } else {
        toast.info(tr("所选格式已由当前软件打开", "Already handled by this app"));
      }
    } catch (err) {
      toast.error(tr(`批量接管失败：${String(err)}`, `Takeover failed: ${String(err)}`));
    } finally {
      setApplying(false);
    }
  };

  const ucpdItems =
    ucpdReport?.items.filter(
      (i) => "Ok" in i.outcome && i.outcome.Ok.kind === "ucpd_protected"
    ) ?? [];

  const allIcons = { ...icons, ...extraIcons };
  const selectedTakeoverCount = claimableTargets.filter((t) => takeoverChecked.has(t)).length;

  return (
    <Sheet
      open={Boolean(app)}
      wide
      onClose={onClose}
      title={
        app && (
          <div className="das-app">
            <AppIcon
              size={24}
              dataUrl={app.resolvedIcon ? allIcons[app.resolvedIcon] : undefined}
              alt={app.displayName}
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
          {hasActiveProfile ? (
            <label className="lt-inline-switch">
              <span>{tr("同步更新当前配置", "Sync to active profile")}</span>
              <Switch
                checked={syncProfile}
                onChange={setSyncProfile}
                ariaLabel={tr("同步更新当前配置", "Sync to active profile")}
              />
            </label>
          ) : (
            <span />
          )}

          {tab === "replace" ? (
            <Button
              variant="primary"
              size="sm"
              loading={applying}
              disabled={!activeReplacement || activeReplacement.covered.length === 0}
              icon={<ArrowRight size={13} />}
              onClick={handleApplyReplace}
            >
              {activeReplacement
                ? tr(
                    `改用 ${activeReplacement.opt.display_name} (${activeReplacement.covered.length})`,
                    `Use ${activeReplacement.opt.display_name} (${activeReplacement.covered.length})`
                  )
                : tr("选择替代软件", "Select replacement")}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              loading={applying}
              disabled={selectedTakeoverCount === 0}
              icon={<Layers size={13} />}
              onClick={handleApplyTakeover}
            >
              {tr(`接管所选格式 (${selectedTakeoverCount})`, `Claim selected (${selectedTakeoverCount})`)}
            </Button>
          )}
        </>
      }
    >
      {app && (
        <>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <SegmentedControl<SheetTab>
              value={tab}
              ariaLabel={tr("软件批量操作", "App actions")}
              onChange={setTab}
              options={[
                { value: "replace", label: tr("批量替换掉此软件", "Replace app"), count: app.currentTargets.length },
                { value: "takeover", label: tr("让此软件接管更多", "Claim more"), count: claimableTargets.length },
              ]}
            />
            <span className="das-pill neutral">{categoryLabel(app.category)}</span>
          </div>

          {ucpdItems.length > 0 && (
            <div className="lt-panel-card">
              <div style={{ fontSize: 12.5, color: "var(--text-primary)", fontWeight: 500 }}>
                {tr(
                  `以下 ${ucpdItems.length} 项受 Windows 系统保护，请点击直达系统设置确认：`,
                  `${ucpdItems.length} protected formats need confirmation in Windows Settings:`
                )}
              </div>
              <div className="lt-strip-ops">
                {ucpdItems.map((it) => {
                  if (!("Ok" in it.outcome) || it.outcome.Ok.kind !== "ucpd_protected") return null;
                  const uri = it.outcome.Ok.deeplink.uri;
                  return (
                    <Button
                      key={it.target}
                      size="sm"
                      variant="secondary"
                      icon={<ExternalLink size={12} />}
                      onClick={() => api.openSettingsDeeplink(uri)}
                    >
                      {it.target}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}

          {loading ? (
            <div className="das-card">
              {[0, 1, 2].map((i) => (
                <div key={i} className="das-skeleton-row">
                  <div className="das-skel" style={{ width: 26, height: 26, borderRadius: 6 }} />
                  <div className="das-skel" style={{ width: "45%", height: 14 }} />
                </div>
              ))}
            </div>
          ) : tab === "replace" ? (
            <>
              <div>
                <div className="lt-audit-section-head">
                  <span className="das-section-label" style={{ marginBottom: 0 }}>
                    {tr("选择要替换的格式", "Formats to replace")}
                  </span>
                  <span className="lt-count-quiet">
                    {tr(
                      `已选 ${replaceTargets.size} / ${app.currentTargets.length}`,
                      `${replaceTargets.size} / ${app.currentTargets.length} selected`
                    )}
                  </span>
                </div>
                <div className="lt-panel-card">
                  <div className="das-chip-grid">
                    {app.currentTargets.map((ext) => {
                      const checked = replaceTargets.has(ext);
                      return (
                        <button
                          key={ext}
                          type="button"
                          className={`das-ext-chip ${checked ? "checked" : ""}`}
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
                    {tr("选择替代软件", "Replacement app")}
                  </span>
                  <span className="lt-count-quiet">
                    {tr(`${replacementOptions.length} 个可用`, `${replacementOptions.length} available`)}
                  </span>
                </div>
                {replacementOptions.length === 0 ? (
                  <div className="das-card">
                    <div className="das-empty" style={{ padding: "24px 16px" }}>
                      <div className="das-empty-title">
                        {tr("暂无可用替代软件", "No alternative apps found")}
                      </div>
                      <div className="das-empty-desc">
                        {tr("可点下方格式单独修改，或先添加便携 .exe。", "Click a format below or register a portable .exe.")}
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                        {app.currentTargets.slice(0, 6).map((ext) => (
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
                          className={`das-cand-item ${active ? "current" : ""}`}
                          onClick={() => setSelectedReplacementKey(opt.app_key)}
                        >
                          <div className="das-app" style={{ flex: 1 }}>
                            <AppIcon
                              size={26}
                              dataUrl={opt.resolved_icon ? allIcons[opt.resolved_icon] : undefined}
                              alt={opt.display_name}
                            />
                            <div className="das-app-info">
                              <span className="das-app-name">{opt.display_name}</span>
                              <span className="das-app-sub das-mono">
                                {tr("可接替 ", "Supports ")}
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
                    `可接管的${categoryLabel(app.category)}格式`,
                    `Claimable ${categoryLabel(app.category)} formats`
                  )}
                </span>
                {claimableTargets.length > 0 && (
                  <button
                    type="button"
                    className="lt-link-toggle"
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
                      {tr("已接管全部支持格式", "Already owns all supported formats")}
                    </div>
                    <div className="das-empty-desc">
                      {tr(
                        `该分类支持的格式均已由「${app.displayName}」打开。`,
                        `${app.displayName} already handles every supported format in this category.`
                      )}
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
                          className={`das-ext-chip ${checked ? "checked" : ""}`}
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
          {activeProfile && (
            <div>
              <div className="lt-audit-section-head">
                <span className="das-section-label" style={{ marginBottom: 0 }}>
                  {tr("批量防篡改保护", "App-level protection")}
                </span>
                <span className="das-pill neutral">
                  <Shield size={10} />
                  {uniformPolicy === "mixed"
                    ? tr("混合策略", "Mixed")
                    : tr(`${app.currentTargets.length} 项`, `${app.currentTargets.length} formats`)}
                </span>
              </div>
              <div className="lt-panel-card" style={{ gap: 8 }}>
                <div className="lt-policy-grid" role="group" aria-label={tr("批量保护策略", "Batch guard mode")}>
                  {(
                    [
                      { value: "off", label: tr("不保护", "Off") },
                      { value: "notify", label: tr("仅提醒", "Notify") },
                      { value: "auto_restore", label: tr("自动恢复", "Auto") },
                      { value: "record_only", label: tr("仅记录", "Log") },
                    ] as { value: PolicyChoice; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={guardBusy}
                      className={`lt-policy-btn ${uniformPolicy === opt.value ? "active" : ""}`}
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
