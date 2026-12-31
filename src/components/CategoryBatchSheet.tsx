import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import { applyIssueSummary } from "../utils/applyFeedback";
import { BatchProfileSync, BatchSettingsPanel, type BatchSettingsReport } from "./BatchSettingsPanel";
import type {
  AssocCategory,
  AssocProfile,
  AssocSummary,
  CategoryAppOption,
} from "../types";
import { AppIcon } from "./AppIcon";
import { useChanges } from "./ChangeHistory";
import { Button, Sheet, SheetTabs, toast } from "./ui";
import "./CategoryBatchSheet.css";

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
  scopedTargets?: string[];
  associations: AssocSummary[];
  activeProfile: AssocProfile | null;
  stateVersion: number;
  onClose: () => void;
  onApplied: () => void;
}

function pendingTargets(app: CategoryAppOption) {
  return Object.keys(app.target_prog_ids).filter((t) => !app.already_current_targets.includes(t));
}

export function CategoryBatchSheet({
  open,
  initialCategory,
  scopedTargets,
  associations,
  activeProfile,
  stateVersion,
  onClose,
  onApplied,
}: CategoryBatchSheetProps) {
  const { tr, categoryLabel } = useI18n();
  const { noteDefaults, notePending } = useChanges();
  // Keep the opening filter even when a system refresh changes the search results.
  const [session, setSession] = useState({ open, category: initialCategory, targets: scopedTargets });
  const { category, targets } = session;
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [apps, setApps] = useState<CategoryAppOption[]>([]);
  const [icons, setIcons] = useState<Record<string, string>>({});
  // null is a fresh session. A missing key after a refresh needs a new user choice.
  const [selection, setSelection] = useState<{ key: string | null; checked: Set<string> } | null>(null);
  const selectedAppKey = selection?.key;
  const checkedTargets = selection?.checked ?? new Set<string>();
  const [syncProfileId, setSyncProfileId] = useState<string | null>(null);
  const syncActiveProfile = activeProfile?.id === syncProfileId;
  const [applying, setApplying] = useState(false);
  const [lastReport, setLastReport] = useState<BatchSettingsReport | null>(null);

  const prevContextRef = useRef<{ open: boolean; category: AssocCategory } | null>(null);
  const reqSeqRef = useRef(0);
  const iconResetGenRef = useRef(0);
  const iconsRef = useRef<Record<string, string>>({});
  const lastStateVersionRef = useRef(stateVersion);

  if (open !== session.open) {
    setSession(open ? { open, category: initialCategory, targets: scopedTargets } : { ...session, open });
  }

  const visibleCategories = useMemo<AssocCategory[]>(
    () =>
      category === "other" || associations.some((a) => a.category === "other")
        ? [...BATCH_CATEGORIES, "other"]
        : BATCH_CATEGORIES,
    [associations, category]
  );

  const categoryTargets = useMemo(() => {
    return targets ?? associations.filter((a) => a.category === category).map((a) => a.target);
  }, [associations, category, targets]);

  const targetsKey = useMemo(() => categoryTargets.join("|"), [categoryTargets]);

  const fetchCandidates = useCallback(
    async (targets: string[], preserveSelection: boolean) => {
      const seq = ++reqSeqRef.current;
      setLoading(targets.length > 0);
      setLoadFailed(false);
      if (!preserveSelection || !targets.length) {
        setApps([]);
        setLastReport(null);
        setSelection(null);
        setSyncProfileId(null);
      }
      if (!targets.length) return;
      try {
        const list = await api.getCategoryCandidates(targets);
        if (seq !== reqSeqRef.current) return;
        setApps(list);
        setLoading(false);

        setSelection((prev) => {
          if (!prev) return null;
          const app = list.find((a) => a.app_key === prev.key);
          const pending = app ? pendingTargets(app) : [];
          return {
            key: app?.app_key ?? null,
            checked: new Set(pending.filter((t) => prev.checked.has(t))),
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
          setLoadFailed(true);
          toast.error(tr(`读取分类应用失败：${String(err)}`, `Failed to load apps: ${String(err)}`));
        }
      }
    },
    [tr]
  );

  useLayoutEffect(() => {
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
    setSyncProfileId(null);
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

  const scopeLabel = targets
    ? targets.length === 1 ? targets[0] : tr(`筛选结果 · ${targets.length} 项`, `Filtered formats · ${targets.length}`)
    : categoryLabel(category);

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
        `${scopeLabel} → ${selectedApp.display_name}`,
        mappings,
        syncActiveProfile ? syncProfileId : null
      );
      notePending(rep.items, { saveTo: syncActiveProfile ? syncProfileId : null });
      const issues = applyIssueSummary(rep, tr);
      if (issues) {
        setLastReport({ ...rep, app: selectedApp });
        if (rep.applied_count > 0) noteDefaults(rep);
        toast.warning(rep.applied_count ? tr(`已切换 ${rep.applied_count} 项，${issues}`, `Updated ${rep.applied_count}. ${issues}`) : issues);
        onApplied();
      } else if (rep.applied_count > 0) {
        noteDefaults(rep, tr(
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

  const currentApps = new Map(associations.map((a) => [a.target, a]));
  const currentGroups = new Map<string, string[]>();
  const unsupported: string[] = [];
  for (const target of categoryTargets) {
    if (selectedApp) {
      if (!selectedApp.target_prog_ids[target]) unsupported.push(target);
      continue;
    }
    const row = currentApps.get(target);
    const name = row?.display_name ?? row?.effective_prog_id ?? tr("未设置", "Not set");
    const label = row?.executable_missing ? tr(`${name}（程序缺失）`, `${name} (app missing)`) : name;
    const group = currentGroups.get(label);
    if (group) group.push(target);
    else currentGroups.set(label, [target]);
  }
  const targetsByStatus = selectedApp ? [
    {
      title: tr("选择要更改的格式", "Choose formats"),
      targets: selectableTargets.filter((t) => !selectedApp.ucpd_targets.includes(t)),
    },
    {
      title: tr("可能需在 Windows 设置中确认", "May need confirmation in Windows Settings"),
      targets: selectableTargets.filter((t) => selectedApp.ucpd_targets.includes(t)),
    },
    {
      title: tr("已是默认应用", "Already default"),
      targets: selectedApp.already_current_targets,
      already: true,
    },
  ] : [];
  const nameCounts = new Map<string, number>();
  for (const app of apps) {
    nameCounts.set(app.display_name, (nameCounts.get(app.display_name) ?? 0) + 1);
  }

  return (
    <Sheet
      open={open}
      wide
      className="lt-category-batch"
      onClose={() => !applying && onClose()}
      title={<>
        {tr("批量修改默认应用", "Change default apps")}
        {targets && <span className={`lt-category-scope${targets.length === 1 ? " das-mono" : ""}`} title={scopeLabel}>{scopeLabel}</span>}
      </>}
      sectionKey={targets ? undefined : category}
      toolbar={!targets && (
        <SheetTabs<AssocCategory>
          value={category}
          ariaLabel={tr("选择分类", "Category")}
          onChange={(next) => !applying && setSession({ ...session, category: next })}
          options={visibleCategories.map((cat) => ({ value: cat, label: categoryLabel(cat) }))}
        />
      )}
      footer={(selectedApp || (lastReport && activeProfile)) && (
        <>
          <BatchProfileSync profile={activeProfile} app={selectedApp} targets={actionableTargets}
            busy={applying} checked={syncActiveProfile}
            onChange={(checked) => setSyncProfileId(checked ? activeProfile!.id : null)} />
          {selectedApp && (
            <Button
              variant="primary"
              size="sm"
              loading={applying}
              disabled={loading || actionableTargets.length === 0}
              onClick={handleApply}
            >
              {actionableTargets.length > 0
                ? tr(`设为默认应用 (${actionableTargets.length})`, `Set as default (${actionableTargets.length})`)
                : selectableTargets.length > 0
                  ? tr("请选择格式", "Select formats")
                  : tr("已是默认应用", "Already default")}
            </Button>
          )}
        </>
      )}
    >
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
        <div aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="das-skeleton-row">
              <div className="das-skel" style={{ width: 22, height: 22 }} />
              <div className="das-skel" style={{ width: "38%", height: 12 }} />
            </div>
          ))}
        </div>
      ) : loadFailed ? (
        <div className="das-empty" role="alert">
          <div className="das-empty-title">{tr("无法读取可选应用", "Could not load apps")}</div>
          <Button size="sm" onClick={() => fetchCandidates(categoryTargets, true)}>
            {tr("重试", "Retry")}
          </Button>
        </div>
      ) : apps.length === 0 ? (
        <div className="das-empty" role="status">
          {!categoryTargets.length
            ? tr("没有可修改的格式", "No formats to change")
            : tr("这些格式暂无可选应用", "No apps available for these formats")}
        </div>
      ) : (
        <div className="lt-category-panes" aria-busy={loading}>
          <section className="lt-category-apps">
            <div className="lt-category-head">
              <h3>{tr("选择新应用", "Choose an app")} <span className="lt-count-quiet">{apps.length}</span></h3>
              <span className="lt-count-quiet">{tr("支持格式", "Formats")}</span>
            </div>
            <div className="das-cand-list" key={category}>
              {apps.map((app) => {
                const selected = app.app_key === selectedAppKey;
                const detail = nameCounts.get(app.display_name) !== 1
                  ? app.executable || Object.values(app.target_prog_ids)[0]
                  : app.is_custom ? tr("便携软件", "Portable app")
                  : app.is_uwp ? tr("Microsoft Store 应用", "Microsoft Store app") : null;
                const count = Object.keys(app.target_prog_ids).length;
                return (
                  <button
                    key={app.app_key}
                    type="button"
                    disabled={loading || applying}
                    aria-pressed={selected}
                    className={`das-cand-item ${selected ? "current" : ""}`}
                    title={app.executable ? `${app.display_name}\n${app.executable}` : detail || app.display_name}
                    onClick={() => handleSelectApp(app)}
                  >
                    <AppIcon size={22} name={app.display_name} dataUrl={app.resolved_icon ? icons[app.resolved_icon] : undefined} />
                    <span className="das-app-info">
                      <span className="das-app-name">{app.display_name}</span>
                      {detail && <span className="das-app-sub">{detail}</span>}
                    </span>
                    {selected && <Check size={14} aria-hidden />}
                    <span className="lt-count-quiet">{count}</span>
                  </button>
                );
              })}
            </div>
          </section>
          {selectedApp ? (
            <section className="lt-category-formats" key={selectedApp.app_key}>
              <div className="lt-category-head">
                <h3 title={selectedApp.display_name}>
                  {tr(`使用 ${selectedApp.display_name}`, `Use ${selectedApp.display_name}`)}
                </h3>
                {selectableTargets.length > 0 && (
                  <button type="button" className="lt-link-toggle" disabled={applying} onClick={handleToggleAll}>
                    {allSelected ? tr("取消全选", "Clear all") : tr("全选", "Select all")}
                  </button>
                )}
              </div>
              {targetsByStatus.map(({ title, targets, already }) => targets.length > 0 && (
                <div role="group" aria-label={title} className="lt-category-group" key={title}>
                  <div>{title}</div>
                  <div className="das-chip-grid">
                    {targets.map((target) => {
                      const checked = checkedTargets.has(target);
                      const row = currentApps.get(target);
                      const current = row?.display_name ?? row?.effective_prog_id ?? tr("未设置", "Not set");
                      return (
                        <button
                          type="button"
                          key={target}
                          disabled={applying || already}
                          aria-pressed={already ? undefined : checked}
                          className={`das-ext-chip ${already ? "already" : checked ? "checked" : ""}`}
                          onClick={() => toggleTarget(target)}
                          title={row?.executable_missing ? target + " · " + current + tr("（程序缺失）", " (app missing)")
                            : tr(`${target} 当前使用 ${current}`, `${target} currently uses ${current}`)}
                        >
                          {!already && <Check size={12} strokeWidth={2.5} aria-hidden />}
                          <span>{target}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              {unsupported.length > 0 && (
                <details className="lt-category-group lt-category-unsupported">
                  <summary>{tr(`不支持的格式 (${unsupported.length})`, `Unsupported formats (${unsupported.length})`)}</summary>
                  <span>{unsupported.join(" ")}</span>
                </details>
              )}
            </section>
          ) : (
            <section className="lt-category-formats">
              <div className="lt-category-head">
                <h3>{tr("当前默认应用", "Current defaults")}</h3>
                <span className="lt-count-quiet">{tr(`${categoryTargets.length} 项`, `Formats · ${categoryTargets.length}`)}</span>
              </div>
              {selection && <p role="status">{tr("所选应用已不可用，请重新选择。", "App unavailable. Choose another app.")}</p>}
              <dl className="lt-category-current">
                {[...currentGroups].map(([name, formats]) => (
                  <div key={name}>
                    <dt title={name}>{name}</dt>
                    <dd>{formats.join(" ")}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>
      )}
    </Sheet>
  );
}
