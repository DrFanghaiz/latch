import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  ChevronRight,
  ExternalLink,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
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

function shortExe(path: string | null, fallback: string | null): string {
  if (path) {
    const parts = path.split(/[\\/]/);
    return parts[parts.length - 1] || path;
  }
  return fallback ?? "";
}

export function DefaultsPage({
  associations,
  loading,
  includeAllUser,
  onToggleIncludeAllUser,
  icons,
  activeProfile,
  activeDiff,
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
  const [captureName, setCaptureName] = useState("我的配置");
  const [captureDesc, setCaptureDesc] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [restoringOne, setRestoringOne] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);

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
        if (!d || d.status !== "drifted") return false;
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

  const handleCaptureSubmit = async () => {
    if (!captureName.trim()) {
      toast.warning("请输入配置名称");
      return;
    }
    setCapturing(true);
    try {
      const targets =
        selectedCat === "all"
          ? associations.map((a) => a.target)
          : associations.filter((a) => a.category === selectedCat).map((a) => a.target);
      const created = await api.captureProfile(
        captureName.trim(),
        captureDesc.trim(),
        targets,
        true
      );
      toast.success(`已保存配置「${created.name}」并设为守护`);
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
        await onProfileChanged();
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

  const driftedCount = activeDiff?.drifted_count ?? 0;
  const driftedTargets =
    activeDiff?.items
      .filter((i) => i.status === "drifted")
      .slice(0, 5)
      .map((i) => i.target)
      .join(" · ") ?? "";

  const captureScopeCount =
    selectedCat === "all"
      ? associations.length
      : associations.filter((a) => a.category === selectedCat).length;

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
              variant="primary"
              icon={<BookmarkPlus size={14} />}
              onClick={() => setCaptureOpen(true)}
            >
              保存配置
            </Button>
          </div>
        </div>
      </header>

      <div className="das-scroll">
        <div className="das-stack">
          {driftedCount > 0 && activeProfile && (
            <div className="das-banner">
              <div className="das-banner-main">
                <AlertTriangle size={15} style={{ flexShrink: 0 }} />
                <span style={{ fontWeight: 600 }}>
                  <span className="das-tabular">{driftedCount}</span> 项已变更
                </span>
                <span className="das-banner-targets">{driftedTargets}</span>
              </div>
              <div className="das-banner-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  style={{ color: "var(--danger)" }}
                  onClick={() => setOnlyDrifted((v) => !v)}
                >
                  {onlyDrifted ? "显示全部" : "仅看变更"}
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

          <div className="das-card">
            <div className="das-list-head das-grid-defaults">
              <span>类型</span>
              <span>当前默认</span>
              <span>状态</span>
              <span style={{ textAlign: "right" }}>操作</span>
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
              filtered.map((row) => {
                const diff = diffMap.get(row.target);
                const isDrifted = diff?.status === "drifted";
                const exeSub = shortExe(row.executable, row.effective_prog_id);

                return (
                  <div
                    key={row.target}
                    className={`das-list-row das-grid-defaults clickable ${
                      isDrifted ? "drifted" : ""
                    }`}
                    onClick={() => onSelectTarget(row.target)}
                  >
                    <div>
                      <span className="das-ext">{row.target}</span>
                    </div>

                    <div className="das-app">
                      <AppIcon
                        dataUrl={row.resolved_icon ? icons[row.resolved_icon] : undefined}
                        alt={row.display_name ?? ""}
                      />
                      <div className="das-app-info">
                        <span className="das-app-name">
                          {row.display_name ?? (
                            <span style={{ color: "var(--text-muted)" }}>未设置</span>
                          )}
                        </span>
                        {exeSub && (
                          <span
                            className="das-app-sub das-mono"
                            title={row.executable ?? row.effective_prog_id ?? ""}
                          >
                            {exeSub}
                          </span>
                        )}
                      </div>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                        {isDrifted && (
                          <span className="das-pill danger">
                            <AlertTriangle size={11} /> 已变更
                          </span>
                        )}
                        {diff?.status === "matched" && (
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              fontSize: 12,
                              color: "var(--success)",
                            }}
                          >
                            <Check size={13} strokeWidth={2.2} /> 已守护
                          </span>
                        )}
                        {diff?.status === "target_missing" && (
                          <span className="das-pill warning">程序缺失</span>
                        )}
                        {!diff && (
                          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                            {CATEGORY_LABELS[row.category]}
                          </span>
                        )}
                        {row.likely_ucpd_protected && (
                          <span
                            className="das-pill warning"
                            title="Windows UCPD 保护项，需在系统设置确认"
                          >
                            <Shield size={11} /> 系统保护
                          </span>
                        )}
                      </div>

                      {isDrifted && diff && (
                        <span
                          className="das-app-sub"
                          style={{ color: "var(--danger)" }}
                          title={`期望：${diff.expected_display_name}`}
                        >
                          期望 {diff.expected_display_name}
                        </span>
                      )}
                    </div>

                    <div className="das-row-ops" onClick={(e) => e.stopPropagation()}>
                      {isDrifted && diff ? (
                        <Button
                          size="sm"
                          variant="danger-soft"
                          loading={restoringOne === row.target}
                          icon={<RotateCcw size={12} />}
                          onClick={() => handleRestoreSingle(row, diff)}
                        >
                          恢复
                        </Button>
                      ) : !diff && activeProfile ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Plus size={13} />}
                          onClick={() => handleAddRuleToActive(row)}
                          title={`加入「${activeProfile.name}」守护`}
                        >
                          守护
                        </Button>
                      ) : null}

                      {row.likely_ucpd_protected && row.deeplink && (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<ExternalLink size={13} />}
                          onClick={() => api.openSettingsDeeplink(row.deeplink!.uri)}
                          title="在 Windows 设置中打开"
                          aria-label="打开 Windows 设置"
                        />
                      )}

                      <span
                        className="das-row-chevron"
                        onClick={() => onSelectTarget(row.target)}
                        aria-hidden="true"
                      >
                        <ChevronRight size={15} />
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      <Modal
        open={captureOpen}
        onClose={() => setCaptureOpen(false)}
        title="保存当前为配置"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCaptureOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={capturing} onClick={handleCaptureSubmit}>
              保存并守护
            </Button>
          </>
        }
      >
        <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
          保存当前视图中的 <strong className="das-tabular">{captureScopeCount}</strong> 项关联，用于备份或防止更改。
        </div>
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
      </Modal>
    </>
  );
}
