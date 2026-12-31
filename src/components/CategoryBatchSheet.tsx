import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Layers } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import { applyIssueSummary } from "../utils/applyFeedback";
import { BatchSettingsPanel, type BatchSettingsReport } from "./BatchSettingsPanel";
import type {
  AssocCategory,
  AssocProfile,
  AssocSummary,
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
  activeProfile: AssocProfile | null;
  stateVersion: number;
  onClose: () => void;
  onApplied: () => void;
}

function pendingTargets(app: CategoryAppOption) {
  return Object.keys(app.target_prog_ids).filter((t) => !app.already_current_targets.includes(t));
}

function shortExeSub(opt: CategoryAppOption, storeLabel: string): string {
  if (opt.executable) {
    const parts = opt.executable.split(/[\\/]/);
    return parts[parts.length - 1] || opt.executable;
  }
  return opt.is_uwp ? storeLabel : "";
}

export function CategoryBatchSheet({
  open,
  initialCategory,
  associations,
  activeProfile,
  stateVersion,
  onClose,
  onApplied,
}: CategoryBatchSheetProps) {
  const { tr, categoryLabel } = useI18n();
  const [category, setCategory] = useState<AssocCategory>(initialCategory);
  const [loading, setLoading] = useState(false);
  const [apps, setApps] = useState<CategoryAppOption[]>([]);
  const [icons, setIcons] = useState<Record<string, string>>({});
  // null is a fresh session. A missing key after a refresh needs a new user choice.
  const [selection, setSelection] = useState<{ key: string | null; checked: Set<string> } | null>(null);
  const selectedAppKey = selection?.key;
  const checkedTargets = selection?.checked ?? new Set<string>();
  const [syncActiveProfile, setSyncActiveProfile] = useState(true);
  const [applying, setApplying] = useState(false);
  const [lastReport, setLastReport] = useState<BatchSettingsReport | null>(null);

  const prevContextRef = useRef<{ open: boolean; category: AssocCategory } | null>(null);
  const reqSeqRef = useRef(0);
  const iconResetGenRef = useRef(0);
  const iconsRef = useRef<Record<string, string>>({});
  const lastStateVersionRef = useRef(stateVersion);

  useEffect(() => {
    if (open) {
      setCategory(initialCategory);
      setLastReport(null);
    }
  }, [open, initialCategory]);

  const visibleCategories = useMemo<AssocCategory[]>(
    () =>
      category === "other" || associations.some((a) => a.category === "other")
        ? [...BATCH_CATEGORIES, "other"]
        : BATCH_CATEGORIES,
    [associations, category]
  );

  const categoryTargets = useMemo(() => {
    return associations.filter((a) => a.category === category).map((a) => a.target);
  }, [associations, category]);

  const targetsKey = useMemo(() => categoryTargets.join("|"), [categoryTargets]);

  const fetchCandidates = useCallback(
    async (targets: string[], preserveSelection: boolean) => {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      if (!preserveSelection) {
        setApps([]);
        setLastReport(null);
        setSelection(null);
      }
      try {
        const list = await api.getCategoryCandidates(targets);
        if (seq !== reqSeqRef.current) return;
        setApps(list);
        setLoading(false);

        setSelection((prev) => {
          const app = prev ? list.find((a) => a.app_key === prev.key) : list[0];
          const pending = app ? pendingTargets(app) : [];
          return {
            key: app?.app_key ?? null,
            checked: new Set(pending.filter((t) => !prev || prev.checked.has(t))),
          };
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
          const iconGen = iconResetGenRef.current;
          const map = await api.getIconsBatch(missingSpecs).catch((err) => {
            if (seq === reqSeqRef.current) {
              toast.error(tr(`读取图标失败：${String(err)}`, `Failed to load icons: ${String(err)}`));
            }
            return null;
          });
          if (map && iconGen === iconResetGenRef.current) {
            setIcons((prev) => {
              const next = { ...prev, ...map };
              for (const spec of missingSpecs) {
                if (!(spec in next)) next[spec] = "";
              }
              iconsRef.current = next;
              return next;
            });
          }
        }
      } catch (err) {
        if (seq === reqSeqRef.current) {
          setApps([]);
          setLoading(false);
          toast.error(tr(`读取分类应用失败：${String(err)}`, `Failed to load apps: ${String(err)}`));
        }
      }
    },
    [tr]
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

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api.onIconsReset(() => {
      if (disposed) return;
      iconResetGenRef.current += 1;
      iconsRef.current = {};
      setIcons({});
      if (open) void fetchCandidates(categoryTargets, true);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [open, categoryTargets, fetchCandidates]);

  const selectedApp = useMemo(
    () => apps.find((a) => a.app_key === selectedAppKey) ?? null,
    [apps, selectedAppKey]
  );

  const handleSelectApp = (app: CategoryAppOption) => {
    if (app.app_key === selectedAppKey) return;
    setSelection({ key: app.app_key, checked: new Set(pendingTargets(app)) });
    setLastReport(null);
  };

  const toggleTarget = (target: string) => {
    setSelection((prev) => {
      if (!prev) return prev;
      const next = new Set(prev.checked);
      if (next.has(target)) {
        next.delete(target);
      } else {
        next.add(target);
      }
      return { ...prev, checked: next };
    });
  };

  const supportedTargets = useMemo(
    () => (selectedApp ? Object.keys(selectedApp.target_prog_ids) : []),
    [selectedApp]
  );

  const selectableTargets = useMemo(() => selectedApp ? pendingTargets(selectedApp) : [], [selectedApp]);

  const actionableTargets = useMemo(
    () => selectableTargets.filter((t) => checkedTargets.has(t)),
    [selectableTargets, checkedTargets]
  );

  const allSelected =
    selectableTargets.length > 0 &&
    selectableTargets.every((t) => checkedTargets.has(t));

  const handleToggleAll = () => {
    if (!selection) return;
    setSelection({ ...selection, checked: new Set(allSelected ? [] : selectableTargets) });
  };

  const handleApply = async () => {
    if (loading || !selectedApp || actionableTargets.length === 0) return;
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
        activeProfile && syncActiveProfile ? activeProfile.id : null
      );
      const issues = applyIssueSummary(rep, tr);
      if (issues) {
        setLastReport({ ...rep, app: selectedApp });
        toast.warning(rep.applied_count ? tr(`已切换 ${rep.applied_count} 项，${issues}`, `Updated ${rep.applied_count}. ${issues}`) : issues);
        onApplied();
      } else if (rep.applied_count > 0) {
        toast.success(tr(
          `已将 ${rep.applied_count} 项设为 ${selectedApp.display_name}`,
          `Switched ${rep.applied_count} formats to ${selectedApp.display_name}`
        ));
        onApplied();
        onClose();
      } else {
        toast.info(tr("所选格式都已使用此应用", "Selected formats already use this app"));
      }
    } catch (err) {
      toast.error(tr(`批量应用失败：${String(err)}`, `Batch update failed: ${String(err)}`));
    } finally {
      setApplying(false);
    }
  };

  const hasProtectedTargets = Boolean(
    selectedApp &&
      actionableTargets.some((t) => selectedApp.ucpd_targets.includes(t))
  );

  return (
    <Sheet
      open={open}
      wide
      onClose={() => !applying && onClose()}
      title={
        <>
          <Layers size={16} color="var(--text-secondary)" />
          <span>{tr("按分类批量修改", "Batch Switch by Category")}</span>
        </>
      }
      footer={
        <>
          {activeProfile ? (
            <label className="lt-inline-switch">
              <span>{tr("同时更新当前配置", "Also update profile")}</span>
              <Switch
                checked={syncActiveProfile}
                disabled={applying}
                onChange={setSyncActiveProfile}
                ariaLabel={tr("同时更新当前配置", "Also update profile")}
              />
            </label>
          ) : (
            <span />
          )}
          <Button
            variant="primary"
            size="sm"
            loading={applying}
            disabled={loading || actionableTargets.length === 0}
            onClick={handleApply}
          >
            {actionableTargets.length > 0
              ? tr(`设为默认应用 (${actionableTargets.length})`, `Set as default (${actionableTargets.length})`)
              : !selectedApp
                ? tr("选择默认应用", "Choose app")
                : selectableTargets.length > 0
                  ? tr("请选择格式", "Select formats")
                  : tr("已是默认", "Already default")}
          </Button>
        </>
      }
    >
      <div>
        <SegmentedControl<AssocCategory>
          value={category}
          ariaLabel={tr("选择分类", "Category")}
          onChange={(next) => !applying && setCategory(next)}
          options={visibleCategories.map((cat) => ({
            value: cat,
            label: categoryLabel(cat),
          }))}
        />
      </div>

      {lastReport && (
        <BatchSettingsPanel
          report={lastReport}
          busy={loading || applying}
          setApplying={setApplying}
          onReport={setLastReport}
          associations={associations}
          syncTo={syncActiveProfile ? activeProfile : null}
          onChanged={onApplied}
        />
      )}

      {loading && apps.length === 0 ? (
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
            <div className="das-empty-title">{tr("暂无可选应用", "No apps available")}</div>
            <div className="das-empty-desc">
              {tr("该分类下未检测到已注册的程序。", "No registered apps found in this category.")}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div>
            <div className="lt-audit-section-head">
              <span className="das-section-label" style={{ marginBottom: 0 }}>
                {tr("选择默认应用", "Choose app")}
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
                const sub = shortExeSub(app, tr("Microsoft Store 应用", "Microsoft Store app"));

                return (
                  <button
                    key={app.app_key}
                    type="button"
                    disabled={applying}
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
                          {app.is_custom && <span className="das-pill accent">{tr("便携", "Portable")}</span>}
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
                        ? tr(`全部已设置 (${total})`, `All set (${total})`)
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
                  {tr("选择要更改的格式", "Choose formats to change")}
                </span>
                {selectableTargets.length > 0 && (
                  <button
                    type="button"
                    className="lt-link-toggle"
                    disabled={applying}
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
                        disabled={applying || isAlready}
                        className={`das-ext-chip ${
                          isAlready ? "already" : isChecked ? "checked" : ""
                        }`}
                        onClick={() => !isAlready && toggleTarget(target)}
                        title={
                          isAlready
                              ? tr("当前已由该软件打开", "Already handled by this app")
                              : isUcpd
                                ? tr("可能需要在 Windows 设置中确认", "May need confirmation in Windows Settings")
                                : tr("点击勾选或取消", "Select or clear")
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
                        ? tr("灰色格式已使用此应用", "Dimmed formats already use this app")
                        : null,
                      hasProtectedTargets
                        ? tr("部分格式可能需要在 Windows 设置中确认", "Some formats may need confirmation in Windows Settings")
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
