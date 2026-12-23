import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ExternalLink, Layers } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  AssocCategory,
  AssocSummary,
  BatchApplyReport,
  CategoryAppOption,
} from "../types";
import { AppIcon } from "./AppIcon";
import { Button, SegmentedControl, Sheet, Switch, toast } from "./ui";

const BATCH_CATEGORIES: AssocCategory[] = [
  "documents",
  "images",
  "video",
  "audio",
  "archives",
  "code",
  "web_protocols",
];

interface CategoryBatchSheetProps {
  open: boolean;
  initialCategory: AssocCategory;
  associations: AssocSummary[];
  activeProfileId: string | null;
  hasActiveProfile: boolean;
  stateVersion: number;
  onClose: () => void;
  onApplied: () => void;
}

function shortExeSub(opt: CategoryAppOption): string {
  if (opt.executable) {
    const parts = opt.executable.split(/[\\/]/);
    return parts[parts.length - 1] || opt.executable;
  }
  return opt.is_uwp ? "Microsoft Store 应用" : "";
}

export function CategoryBatchSheet({
  open,
  initialCategory,
  associations,
  activeProfileId,
  hasActiveProfile,
  stateVersion,
  onClose,
  onApplied,
}: CategoryBatchSheetProps) {
  const { tr, categoryLabel } = useI18n();
  const [category, setCategory] = useState<AssocCategory>(initialCategory);
  const [loading, setLoading] = useState(false);
  const [apps, setApps] = useState<CategoryAppOption[]>([]);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const [selectedAppKey, setSelectedAppKey] = useState<string | null>(null);
  const [checkedTargets, setCheckedTargets] = useState<Set<string>>(new Set());
  const [syncActiveProfile, setSyncActiveProfile] = useState(true);
  const [applying, setApplying] = useState(false);
  const [lastReport, setLastReport] = useState<BatchApplyReport | null>(null);

  const prevContextRef = useRef<{ open: boolean; category: AssocCategory } | null>(null);
  const reqSeqRef = useRef(0);
  const iconsRef = useRef<Record<string, string>>({});
  const lastStateVersionRef = useRef(stateVersion);

  useEffect(() => {
    if (open) {
      setCategory(initialCategory);
      setLastReport(null);
    }
  }, [open, initialCategory]);

  const categoryTargets = useMemo(() => {
    return associations.filter((a) => a.category === category).map((a) => a.target);
  }, [associations, category]);

  const targetsKey = useMemo(() => categoryTargets.join("|"), [categoryTargets]);

  const fetchCandidates = useCallback(
    async (targets: string[], preserveSelection: boolean) => {
      const seq = ++reqSeqRef.current;
      if (!preserveSelection) {
        setLoading(true);
        setLastReport(null);
        setSelectedAppKey(null);
        setCheckedTargets(new Set());
      }
      try {
        const list = await api.getCategoryCandidates(targets);
        if (seq !== reqSeqRef.current) return;
        setApps(list);
        setLoading(false);

        setSelectedAppKey((prevKey) => {
          const matched =
            preserveSelection && prevKey
              ? list.find((a) => a.app_key === prevKey)
              : undefined;
          const targetApp = matched ?? list[0] ?? null;
          if (targetApp) {
            const allTargets = Object.keys(targetApp.target_prog_ids);
            const pending = allTargets.filter(
              (t) => !targetApp.already_current_targets.includes(t)
            );
            setCheckedTargets(new Set(pending.length > 0 ? pending : allTargets));
            return targetApp.app_key;
          }
          setCheckedTargets(new Set());
          return null;
        });

        const missingSpecs = Array.from(
          new Set(
            list
              .map((a) => a.resolved_icon)
              .filter(
                (s): s is string =>
                  typeof s === "string" && s.length > 0 && !(s in iconsRef.current)
              )
          )
        );
        if (missingSpecs.length > 0) {
          const map = await api.getIconsBatch(missingSpecs);
          if (Object.keys(map).length > 0) {
            setIcons((prev) => {
              const next = { ...prev, ...map };
              iconsRef.current = next;
              return next;
            });
          }
        }
      } catch (err) {
        if (seq === reqSeqRef.current) {
          setLoading(false);
          toast.error(`读取分类应用失败：${String(err)}`);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!open) {
      reqSeqRef.current += 1;
      prevContextRef.current = { open: false, category };
      return;
    }
    const prev = prevContextRef.current;
    const isSameOpenCategory = Boolean(prev?.open && prev.category === category);
    prevContextRef.current = { open: true, category };
    lastStateVersionRef.current = stateVersion;
    void fetchCandidates(categoryTargets, isSameOpenCategory);
  }, [open, category, targetsKey, fetchCandidates]);

  useEffect(() => {
    if (!open) return;
    if (stateVersion !== lastStateVersionRef.current) {
      lastStateVersionRef.current = stateVersion;
      void fetchCandidates(categoryTargets, true);
    }
  }, [stateVersion, open, categoryTargets, fetchCandidates]);

  const selectedApp = useMemo(
    () => apps.find((a) => a.app_key === selectedAppKey) ?? null,
    [apps, selectedAppKey]
  );

  const handleSelectApp = (app: CategoryAppOption) => {
    setSelectedAppKey(app.app_key);
    setLastReport(null);
    const allTargets = Object.keys(app.target_prog_ids);
    const pending = allTargets.filter((t) => !app.already_current_targets.includes(t));
    setCheckedTargets(new Set(pending.length > 0 ? pending : allTargets));
  };

  const toggleTarget = (target: string) => {
    setCheckedTargets((prev) => {
      const next = new Set(prev);
      if (next.has(target)) {
        next.delete(target);
      } else {
        next.add(target);
      }
      return next;
    });
  };

  const supportedTargets = useMemo(
    () => (selectedApp ? Object.keys(selectedApp.target_prog_ids) : []),
    [selectedApp]
  );

  const selectableTargets = useMemo(() => {
    if (!selectedApp) return [];
    return supportedTargets.filter(
      (t) => !selectedApp.already_current_targets.includes(t)
    );
  }, [selectedApp, supportedTargets]);

  const actionableTargets = useMemo(
    () => selectableTargets.filter((t) => checkedTargets.has(t)),
    [selectableTargets, checkedTargets]
  );

  const allSelected =
    selectableTargets.length > 0 &&
    selectableTargets.every((t) => checkedTargets.has(t));

  const handleToggleAll = () => {
    if (allSelected) {
      setCheckedTargets(new Set());
    } else {
      setCheckedTargets(new Set(selectableTargets));
    }
  };

  const handleApply = async () => {
    if (!selectedApp || actionableTargets.length === 0) return;
    const mappings: Record<string, string> = {};
    for (const target of actionableTargets) {
      const pid = selectedApp.target_prog_ids[target];
      if (pid) mappings[target] = pid;
    }

    setApplying(true);
    setLastReport(null);
    try {
      const rep = await api.applyCategoryBatch(
        `${categoryLabel(category)} → ${selectedApp.display_name}`,
        mappings,
        hasActiveProfile && syncActiveProfile
      );
      setLastReport(rep);
      if (rep.applied_count > 0 && rep.ucpd_protected_count === 0) {
        toast.success(`已将 ${rep.applied_count} 项设为 ${selectedApp.display_name}`);
        onApplied();
        onClose();
      } else if (rep.ucpd_protected_count > 0) {
        toast.warning(
          `已切换 ${rep.applied_count} 项，${rep.ucpd_protected_count} 项需在系统设置确认`
        );
        onApplied();
        fetchCandidates(categoryTargets, true);
      } else {
        toast.info("当前所选项均已是默认");
      }
    } catch (err) {
      toast.error(`批量应用失败：${String(err)}`);
    } finally {
      setApplying(false);
    }
  };

  const handleOpenBatchUcpd = async (target: string, progId: string, uri: string) => {
    if (hasActiveProfile && syncActiveProfile && activeProfileId && selectedApp) {
      try {
        await api.upsertRuleInProfile(activeProfileId, target, {
          prog_id: progId,
          display_name: selectedApp.display_name,
          executable_hint: selectedApp.executable
            ? selectedApp.executable.split(/[\\/]/).pop() ?? null
            : null,
          guard_mode: "notify",
        });
        toast.info(`已更新 ${target} 期望，请在系统设置中确认`);
        onApplied();
      } catch {
        // still open settings
      }
    }
    await api.openSettingsDeeplink(uri);
  };

  const ucpdReportItems =
    lastReport?.items.filter(
      (i) => "Ok" in i.outcome && i.outcome.Ok.kind === "ucpd_protected"
    ) ?? [];

  const hasProtectedTargets = Boolean(
    selectedApp &&
      actionableTargets.some((t) => selectedApp.ucpd_targets.includes(t))
  );

  return (
    <Sheet
      open={open}
      wide
      onClose={onClose}
      title={
        <>
          <Layers size={16} color="var(--text-secondary)" />
          <span>{tr("按分类批量修改", "Batch Switch by Category")}</span>
        </>
      }
      footer={
        <>
          {hasActiveProfile ? (
            <label className="lt-inline-switch">
              <span>{tr("同步更新当前配置", "Sync to active profile")}</span>
              <Switch
                checked={syncActiveProfile}
                onChange={setSyncActiveProfile}
                ariaLabel={tr("同步更新当前配置", "Sync to active profile")}
              />
            </label>
          ) : (
            <span />
          )}
          <Button
            variant="primary"
            size="sm"
            loading={applying}
            disabled={actionableTargets.length === 0}
            onClick={handleApply}
          >
            {actionableTargets.length > 0
              ? tr(`应用到 ${actionableTargets.length} 项`, `Apply to ${actionableTargets.length}`)
              : tr("已是默认", "Already default")}
          </Button>
        </>
      }
    >
      <div>
        <SegmentedControl<AssocCategory>
          value={category}
          ariaLabel={tr("选择分类", "Category")}
          onChange={setCategory}
          options={BATCH_CATEGORIES.map((cat) => ({
            value: cat,
            label: categoryLabel(cat),
          }))}
        />
      </div>

      {ucpdReportItems.length > 0 && (
        <div className="lt-panel-card">
          <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-primary)" }}>
            以下 {ucpdReportItems.length} 项受 Windows 系统保护，请点击直达系统设置确认：
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {ucpdReportItems.map((it) => {
              if (!("Ok" in it.outcome) || it.outcome.Ok.kind !== "ucpd_protected") {
                return null;
              }
              const uri = it.outcome.Ok.deeplink.uri;
              return (
                <Button
                  key={it.target}
                  size="sm"
                  variant="secondary"
                  icon={<ExternalLink size={12} />}
                  onClick={() =>
                    handleOpenBatchUcpd(it.target, it.expected_prog_id, uri)
                  }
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
              <div className="das-skel" style={{ width: 28, height: 28, borderRadius: 7 }} />
              <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="das-skel" style={{ width: "48%", height: 13 }} />
                <div className="das-skel" style={{ width: "32%", height: 10 }} />
              </div>
            </div>
          ))}
        </div>
      ) : apps.length === 0 ? (
        <div className="das-card">
          <div className="das-empty">
            <div className="das-empty-title">暂无可选应用</div>
            <div className="das-empty-desc">
              该分类下未检测到已注册的程序。
            </div>
          </div>
        </div>
      ) : (
        <>
          <div>
            <div className="lt-audit-section-head">
              <span className="das-section-label" style={{ marginBottom: 0 }}>
                {tr("选择目标软件", "Choose app")}
              </span>
              <span className="lt-count-quiet">
                {tr(`共 ${apps.length} 个`, `${apps.length} apps`)}
              </span>
            </div>

            <div className="das-cand-list">
              {apps.map((app) => {
                const selected = app.app_key === selectedAppKey;
                const total = Object.keys(app.target_prog_ids).length;
                const already = app.already_current_targets.length;
                const sub = shortExeSub(app);

                return (
                  <button
                    key={app.app_key}
                    type="button"
                    className={`das-cand-item ${selected ? "current" : ""}`}
                    onClick={() => handleSelectApp(app)}
                  >
                    <div className="das-app" style={{ flex: 1 }}>
                      <AppIcon
                        dataUrl={app.resolved_icon ? icons[app.resolved_icon] : undefined}
                        alt={app.display_name}
                        size={26}
                      />
                      <div className="das-app-info">
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span className="das-app-name">{app.display_name}</span>
                          {app.is_custom && <span className="das-pill accent">便携</span>}
                        </div>
                        {sub && (
                          <span
                            className={`das-app-sub ${app.executable ? "das-mono" : ""}`}
                            title={app.executable ?? ""}
                          >
                            {sub}
                          </span>
                        )}
                      </div>
                    </div>

                    <span
                      className={`das-pill ${
                        selected ? "accent" : "neutral"
                      } das-tabular`}
                    >
                      {already === total
                        ? tr(`全部默认 (${total})`, `All set (${total})`)
                        : tr(`支持 ${total} 项`, `${total} formats`)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {selectedApp && (
            <div>
              <div className="lt-audit-section-head">
                <span className="das-section-label" style={{ marginBottom: 0 }}>
                  {tr("勾选应用格式", "Formats to apply")}
                </span>
                {selectableTargets.length > 0 && (
                  <button
                    type="button"
                    className="lt-link-toggle"
                    style={{ color: "var(--accent-text)" }}
                    onClick={handleToggleAll}
                  >
                    {allSelected ? tr("取消全选", "Clear all") : tr("全选", "Select all")}
                  </button>
                )}
              </div>

              <div className="lt-panel-card">
                <div className="das-chip-grid">
                  {supportedTargets.map((target) => {
                    const isAlready = selectedApp.already_current_targets.includes(target);
                    const isChecked = checkedTargets.has(target);
                    const isUcpd = selectedApp.ucpd_targets.includes(target);

                    return (
                      <button
                        key={target}
                        type="button"
                        className={`das-ext-chip ${
                          isAlready ? "already" : isChecked ? "checked" : ""
                        }`}
                        onClick={() => !isAlready && toggleTarget(target)}
                        title={
                          isAlready
                            ? "当前已由该软件打开"
                            : isUcpd
                            ? "受系统保护，应用后将引导打开 Windows 设置确认"
                            : "点击勾选或取消"
                        }
                      >
                        {isAlready ? (
                          <Check size={11} strokeWidth={2.2} />
                        ) : isChecked ? (
                          <Check size={11} strokeWidth={2.5} />
                        ) : null}
                        <span>{target}</span>
                      </button>
                    );
                  })}
                </div>

                {(selectedApp.already_current_targets.length > 0 || hasProtectedTargets) && (
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    {[
                      selectedApp.already_current_targets.length > 0
                        ? tr("灰显项已是默认", "Muted items are already default")
                        : null,
                      hasProtectedTargets
                        ? tr("部分项需在系统设置确认", "Some require Windows Settings")
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
