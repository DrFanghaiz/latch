import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldCheck,
  X,
} from "lucide-react";
import { api } from "../api";
import {
  CATEGORY_LABELS,
  type AssocCategory,
  type AssocProfile,
  type AssocSummary,
  type DiffItem,
  type DiffReport,
} from "../types";
import { AppIcon } from "../components/AppIcon";
import { CategoryBatchSheet } from "../components/CategoryBatchSheet";
import {
  Button,
  Modal,
  SegmentedControl,
  Switch,
  toast,
} from "../components/ui";

interface DefaultsPageProps {
  associations: AssocSummary[];
  loading: boolean;
  includeAllUser: boolean;
  onToggleIncludeAllUser: (val: boolean) => void;
  icons: Record<string, string>;
  activeProfile: AssocProfile | null;
  activeDiff: DiffReport | null;
  stateVersion: number;
  openCaptureSignal: number;
  onRefresh: () => void;
  onSelectTarget: (target: string) => void;
  onQuickRestoreAll: () => Promise<void>;
  restoringAll: boolean;
  onProfileChanged: () => Promise<void>;
}

const FILTER_CATEGORIES: (AssocCategory | "all")[] = [
  "all",
  "documents",
  "images",
  "video",
  "audio",
  "archives",
  "code",
  "web_protocols",
];

export function DefaultsPage({
  associations,
  loading,
  includeAllUser,
  onToggleIncludeAllUser,
  icons,
  activeProfile,
  activeDiff,
  stateVersion,
  openCaptureSignal,
  onRefresh,
  onSelectTarget,
  onQuickRestoreAll,
  restoringAll,
  onProfileChanged,
}: DefaultsPageProps) {
  const [selectedCat, setSelectedCat] = useState<AssocCategory | "all">("all");
  const [search, setSearch] = useState("");
  const [onlyDrifted, setOnlyDrifted] = useState(false);

  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureMode, setCaptureMode] = useState<"update" | "new">("new");
  const [captureScope, setCaptureScope] = useState<"all" | "category">("all");
  const [captureSetActive, setCaptureSetActive] = useState(true);
  const [batchOpen, setBatchOpen] = useState(false);
  const [captureName, setCaptureName] = useState("日常配置");
  const [captureDesc, setCaptureDesc] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [restoringOne, setRestoringOne] = useState<string | null>(null);
  const [dismissOnboarding, setDismissOnboarding] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const lastCaptureSignalRef = useRef(openCaptureSignal);

  const openCaptureModal = (forceAll = false) => {
    setCaptureMode(activeProfile ? "update" : "new");
    setCaptureScope(forceAll || selectedCat === "all" ? "all" : "category");
    setCaptureSetActive(!activeProfile);
    setCaptureName(activeProfile ? `${activeProfile.name} 备份` : "日常配置");
    setCaptureDesc("");
    setCaptureOpen(true);
  };

  useEffect(() => {
    if (openCaptureSignal > lastCaptureSignalRef.current) {
      lastCaptureSignalRef.current = openCaptureSignal;
      openCaptureModal(true);
    }
  }, [openCaptureSignal]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (
        e.key === "/" &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const diffMap = useMemo(() => {
    const m = new Map<string, DiffItem>();
    if (activeDiff) {
      for (const it of activeDiff.items) {
        m.set(it.target, it);
      }
    }
    return m;
  }, [activeDiff]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return associations.filter((a) => {
      if (selectedCat !== "all" && a.category !== selectedCat) return false;
      if (onlyDrifted) {
        const d = diffMap.get(a.target);
        if (!d || (d.status !== "drifted" && d.status !== "unset")) return false;
      }
      if (!q) return true;
      return (
        a.target.toLowerCase().includes(q) ||
        (a.display_name ?? "").toLowerCase().includes(q) ||
        (a.effective_prog_id ?? "").toLowerCase().includes(q) ||
        (a.executable ?? "").toLowerCase().includes(q)
      );
    });
  }, [associations, selectedCat, search, onlyDrifted, diffMap]);

  const sections = useMemo(() => {
    const categories = new Map<AssocCategory, Map<string, AssocSummary[]>>();
    for (const row of filtered) {
      const apps = categories.get(row.category) ?? new Map<string, AssocSummary[]>();
      const key = row.executable?.toLowerCase() ?? row.display_name ?? row.effective_prog_id ?? "";
      const formats = apps.get(key) ?? [];
      formats.push(row);
      apps.set(key, formats);
      categories.set(row.category, apps);
    }
    return Array.from(categories);
  }, [filtered]);

  const validAllTargets = useMemo(
    () => associations.filter((a) => Boolean(a.effective_prog_id)).map((a) => a.target),
    [associations]
  );

  const validCategoryTargets = useMemo(
    () =>
      selectedCat === "all"
        ? validAllTargets
        : associations
            .filter((a) => a.category === selectedCat && Boolean(a.effective_prog_id))
            .map((a) => a.target),
    [associations, selectedCat, validAllTargets]
  );

  const handleCaptureSubmit = async () => {
    const targets = captureScope === "all" ? validAllTargets : validCategoryTargets;
    if (targets.length === 0) {
      toast.warning("所选范围内没有已设置的默认应用");
      return;
    }

    if (captureMode === "update" && activeProfile) {
      setCapturing(true);
      try {
        await api.mergeCaptureIntoProfile(activeProfile.id, targets);
        toast.success(`已将 ${targets.length} 项更新至「${activeProfile.name}」`);
        setCaptureOpen(false);
        await onProfileChanged();
      } catch (err) {
        toast.error(`更新失败：${String(err)}`);
      } finally {
        setCapturing(false);
      }
      return;
    }

    if (!captureName.trim()) {
      toast.warning("请输入配置名称");
      return;
    }
    setCapturing(true);
    try {
      const created = await api.captureProfile(
        captureName.trim(),
        captureDesc.trim(),
        targets,
        captureSetActive
      );
      toast.success(
        captureSetActive
          ? `已保存配置「${created.name}」并设为守护`
          : `已另存配置「${created.name}」`
      );
      setCaptureOpen(false);
      await onProfileChanged();
    } catch (err) {
      toast.error(`保存失败：${String(err)}`);
    } finally {
      setCapturing(false);
    }
  };

  const handleAddRuleToActive = async (row: AssocSummary) => {
    if (!activeProfile) {
      setCaptureOpen(true);
      return;
    }
    if (!row.effective_prog_id) {
      toast.warning(`${row.target} 尚未设置默认应用`);
      return;
    }
    try {
      await api.upsertRuleInProfile(activeProfile.id, row.target, {
        prog_id: row.effective_prog_id,
        display_name: row.display_name ?? row.effective_prog_id,
        executable_hint: row.executable
          ? row.executable.split(/[\\/]/).pop() ?? null
          : null,
        guard_mode: "notify",
      });
      toast.success(`已将 ${row.target} 加入守护`);
      await onProfileChanged();
    } catch (err) {
      toast.error(`加入失败：${String(err)}`);
    }
  };

  const handleRestoreSingle = async (row: AssocSummary, diff: DiffItem) => {
    if (!activeProfile) return;
    setRestoringOne(row.target);
    try {
      const report = await api.applyProfileById(activeProfile.id, true, [row.target]);
      if (report.applied_count > 0) {
        toast.success(`${row.target} 已恢复为 ${diff.expected_display_name}`);
        onRefresh();
      } else if (report.ucpd_protected_count > 0) {
        toast.warning(`${row.target} 受系统保护，正在打开 Windows 设置`);
        await api.openSettingsDeeplink(diff.deeplink.uri);
      } else {
        toast.info("无需变更");
      }
    } catch (err) {
      toast.error(`恢复失败：${String(err)}`);
    } finally {
      setRestoringOne(null);
    }
  };

  const abnormalCount = (activeDiff?.drifted_count ?? 0) + (activeDiff?.unset_count ?? 0);
  const abnormalTargets =
    activeDiff?.items
      .filter((i) => i.status === "drifted" || i.status === "unset")
      .slice(0, 5)
      .map((i) => i.target)
      .join(" · ") ?? "";

  const captureScopeCount =
    captureScope === "all" ? validAllTargets.length : validCategoryTargets.length;

  return (
    <>
      <header className="das-header">
        <div className="das-header-inner">
          <div className="das-header-left">
            <h1 className="das-page-title">默认应用</h1>
            <span className="das-page-count">{filtered.length}</span>
          </div>
          <div className="das-header-actions">
            <Button
              variant="secondary"
              icon={<RefreshCw size={14} className={loading ? "das-spin" : ""} />}
              onClick={onRefresh}
              title="刷新"
              aria-label="刷新"
            />
            <Button
              variant="secondary"
              icon={<Layers size={14} />}
              onClick={() => setBatchOpen(true)}
            >
              批量设置
            </Button>
            <Button
              variant="primary"
              icon={<BookmarkPlus size={14} />}
              onClick={() => openCaptureModal(false)}
            >
              {activeProfile ? "保存 / 更新配置" : "保存配置"}
            </Button>
          </div>
        </div>
      </header>

      <div className="das-scroll">
        <div className="das-stack">
          {!activeProfile && !loading && !dismissOnboarding && associations.length > 0 && (
            <div className="das-banner info">
              <div className="das-banner-main">
                <ShieldCheck size={15} style={{ flexShrink: 0 }} />
                <span>
                  尚未开启守护。可在「配置」页预览日常办公推荐，或保存当前打开方式。
                </span>
              </div>
              <div className="das-banner-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setDismissOnboarding(true)}
                >
                  稍后
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<BookmarkPlus size={13} />}
                  onClick={() => openCaptureModal(true)}
                >
                  立即保存全部 ({validAllTargets.length})
                </Button>
              </div>
            </div>
          )}

          {abnormalCount > 0 && activeProfile && (
            <div className="das-banner">
              <div className="das-banner-main">
                <AlertTriangle size={15} style={{ flexShrink: 0 }} />
                <span style={{ fontWeight: 600 }}>
                  <span className="das-tabular">{abnormalCount}</span> 项异常
                </span>
                <span className="das-banner-targets">{abnormalTargets}</span>
              </div>
              <div className="das-banner-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  style={{ color: "var(--danger)" }}
                  onClick={() => setOnlyDrifted((v) => !v)}
                >
                  {onlyDrifted ? "显示全部" : "仅看异常"}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  loading={restoringAll}
                  icon={<RotateCcw size={13} />}
                  onClick={onQuickRestoreAll}
                >
                  全部恢复
                </Button>
              </div>
            </div>
          )}

          <div className="das-toolbar">
            <SegmentedControl
              value={selectedCat}
              ariaLabel="分类"
              onChange={(v) => setSelectedCat(v)}
              options={FILTER_CATEGORIES.map((cat) => ({
                value: cat,
                label: CATEGORY_LABELS[cat],
              }))}
            />

            <div className="das-toolbar-group">
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 7,
                  fontSize: 12.5,
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                  padding: "0 4px",
                }}
              >
                <span>全部后缀</span>
                <Switch
                  checked={includeAllUser}
                  onChange={onToggleIncludeAllUser}
                  ariaLabel="显示全部已配置后缀"
                />
              </label>

              <div className="das-search">
                <span className="das-search-icon">
                  <Search size={14} />
                </span>
                <input
                  ref={searchRef}
                  type="text"
                  className="das-search-input"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索扩展名或应用"
                />
                {search ? (
                  <button
                    type="button"
                    className="das-search-clear"
                    onClick={() => setSearch("")}
                    aria-label="清空"
                  >
                    <X size={12} />
                  </button>
                ) : (
                  <span className="das-kbd">/</span>
                )}
              </div>
            </div>
          </div>

          {loading && associations.length === 0 ? (
            <div>
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="das-skeleton-row">
                  <div className="das-skel" style={{ width: 52, height: 22 }} />
                  <div className="das-skel" style={{ width: 24, height: 24, borderRadius: 6 }} />
                  <div className="das-skel" style={{ width: "32%", height: 14 }} />
                  <div style={{ marginLeft: "auto" }} className="das-skel" />
                </div>
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="das-empty">
              <div className="das-empty-title">无匹配项</div>
              <div className="das-empty-desc">
                调整筛选条件，或开启“全部后缀”查看更多类型。
              </div>
            </div>
          ) : (
            sections.map(([category, apps]) => (
              <section key={category} className="das-format-section">
                <h2>{CATEGORY_LABELS[category]} <span>{Array.from(apps.values()).reduce((n, rows) => n + rows.length, 0)}</span></h2>
                <div className="das-card das-format-grid">
                  {Array.from(apps, ([key, rows]) => {
                    const first = rows[0];
                    const name = first.display_name ?? first.effective_prog_id ?? "未设置";
                    return (
                      <div className={`das-format-group${rows.length >= 5 ? " wide" : ""}`} key={key}>
                        <div className="das-app" title={first.executable ?? name}>
                          <AppIcon size={22} dataUrl={first.resolved_icon ? icons[first.resolved_icon] : undefined} />
                          <span className="das-app-name">{name}</span>
                        </div>
                        <div className="das-formats">
                          {rows.map((row) => {
                            const diff = diffMap.get(row.target);
                            const abnormal = diff?.status === "drifted" || diff?.status === "unset";
                            const missing = diff?.status === "target_missing";
                            const status = abnormal ? `${diff.status === "unset" ? "已清空" : "已变更"}，期望 ${diff.expected_display_name}`
                              : missing ? "程序缺失" : diff ? "已守护" : "";
                            return (
                              <div key={row.target} className={`das-format${abnormal ? " changed" : missing ? " missing" : ""}`}>
                                <button type="button" className="das-format-name"
                                  title={[`${row.target} · ${name}`, status, row.effective_prog_id, "点击更改默认应用"].filter(Boolean).join("\n")}
                                  onClick={() => onSelectTarget(row.target)}>
                                  {diff?.status === "matched" && <Check size={12} aria-label="已守护" />}
                                  {row.target}
                                  {missing && " · 程序缺失"}
                                </button>
                                {abnormal && diff && (
                                  <button type="button" disabled={restoringOne === row.target}
                                    title={status} aria-label={`恢复 ${row.target} 为 ${diff.expected_display_name}`}
                                    onClick={() => handleRestoreSingle(row, diff)}>
                                    <RotateCcw size={12} /> 恢复为 {diff.expected_display_name}
                                  </button>
                                )}
                                {!diff && activeProfile && row.effective_prog_id && (
                                  <button type="button" title={`将 ${row.target} 加入「${activeProfile.name}」守护`}
                                    onClick={() => handleAddRuleToActive(row)}><Plus size={13} /></button>
                                )}
                                {row.likely_ucpd_protected && (
                                  <button type="button" className="das-format-shield" disabled={!row.deeplink}
                                    title={`${row.target} 可能受系统保护${row.deeplink ? "，在 Windows 设置中打开" : ""}`}
                                    onClick={() => row.deeplink && api.openSettingsDeeplink(row.deeplink.uri)}>
                                    <Shield size={12} />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>
      </div>

      <CategoryBatchSheet
        open={batchOpen}
        initialCategory={selectedCat === "all" ? "documents" : selectedCat}
        associations={associations}
        activeProfileId={activeProfile?.id ?? null}
        hasActiveProfile={Boolean(activeProfile)}
        stateVersion={stateVersion}
        onClose={() => setBatchOpen(false)}
        onApplied={onRefresh}
      />

      <Modal
        open={captureOpen}
        onClose={() => setCaptureOpen(false)}
        title={activeProfile ? "保存或更新配置" : "保存当前为守护配置"}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCaptureOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={capturing}
              disabled={captureScopeCount === 0}
              onClick={handleCaptureSubmit}
            >
              {captureMode === "update" && activeProfile
                ? `更新 ${captureScopeCount} 项`
                : captureSetActive
                ? `保存并守护 (${captureScopeCount})`
                : `另存配置 (${captureScopeCount})`}
            </Button>
          </>
        }
      >
        {activeProfile && (
          <div className="das-field">
            <span className="das-field-label">方式</span>
            <SegmentedControl<"update" | "new">
              value={captureMode}
              ariaLabel="保存方式"
              onChange={setCaptureMode}
              options={[
                { value: "update", label: `更新「${activeProfile.name}」` },
                { value: "new", label: "另存为新配置" },
              ]}
            />
          </div>
        )}

        <div className="das-field">
          <span className="das-field-label">范围（仅包含已设置默认应用的格式）</span>
          {selectedCat === "all" ? (
            <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
              全部已配置的 <strong className="das-tabular">{validAllTargets.length}</strong> 项关联（自动跳过未设置项）。
            </div>
          ) : (
            <SegmentedControl<"all" | "category">
              value={captureScope}
              ariaLabel="保存范围"
              onChange={setCaptureScope}
              options={[
                { value: "all", label: "全部常用", count: validAllTargets.length },
                {
                  value: "category",
                  label: `仅${CATEGORY_LABELS[selectedCat]}`,
                  count: validCategoryTargets.length,
                },
              ]}
            />
          )}
        </div>

        {captureMode === "update" && activeProfile ? (
          <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
            将所选范围内的当前系统默认合并写入「<strong>{activeProfile.name}</strong>」，保留其他分类已有规则及守护策略。
          </div>
        ) : (
          <>
            <div className="das-field">
              <label className="das-field-label" htmlFor="das-capture-name">
                名称
              </label>
              <input
                id="das-capture-name"
                className="das-input"
                value={captureName}
                onChange={(e) => setCaptureName(e.target.value)}
                placeholder="例如：日常配置"
              />
            </div>
            <div className="das-field">
              <label className="das-field-label" htmlFor="das-capture-desc">
                备注（可选）
              </label>
              <input
                id="das-capture-desc"
                className="das-input"
                value={captureDesc}
                onChange={(e) => setCaptureDesc(e.target.value)}
                placeholder="简短说明用途"
              />
            </div>
            {activeProfile && (
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  fontSize: 12.5,
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                  paddingTop: 2,
                }}
              >
                <span>保存后切换为当前守护配置</span>
                <Switch
                  checked={captureSetActive}
                  onChange={setCaptureSetActive}
                  ariaLabel="切换为当前守护配置"
                />
              </label>
            )}
          </>
        )}
      </Modal>
    </>
  );
}
