import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  History,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { api } from "../api";
import { AuditEvidence } from "./AuditEvidence";
import { HistoryRestoreModal, type HistorySource } from "./HistoryRestoreModal";
import { useI18n } from "../i18n";
import type {
  AssocProfile,
  AuditEvent,
  CleanupBackupMeta,
  SnapshotEntryPreview,
  SnapshotMeta,
  SnapshotPage,
  SnapshotPruneReport,
  SnapshotRetentionMode,
  SnapshotStorageStats,
} from "../types";
import { Button, ConfirmPopover, SegmentedControl, SelectMenu, Sheet, toast } from "./ui";
import "./RecordsSheet.css";

interface RecordsSheetProps {
  open: boolean;
  undoLatest?: boolean;
  guardedProfile: AssocProfile | null;
  retentionMode: SnapshotRetentionMode;
  stateVersion: number;
  onClose: () => void;
  onRollbackDone: () => void;
  onRetentionModeChange: (mode: SnapshotRetentionMode) => Promise<void>;
}

type RecordTab = "snapshots" | "cleanup" | "audit";

interface CulpritStat {
  appName: string;
  count: number;
  autoRestoredCount: number;
  targets: string[];
  latestTimestamp: string;
}

function formatLocalTime(iso: string, locale: "zh" | "en"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale === "en" ? "en-US" : "zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function extractActualApp(ev: AuditEvent): string | null {
  if (ev.actual_app?.startsWith("未设置")) return null;
  if (ev.actual_app && ev.actual_app.trim()) {
    return ev.actual_app.trim();
  }
  if (ev.kind !== "drifted" && ev.kind !== "auto_restored") {
    return null;
  }
  const m1 = ev.detail.match(/当前(?:被修改为|为)\s*([^（()，,\n]+)/);
  if (m1?.[1]) return m1[1].trim();
  const m2 = ev.detail.match(/检测到变更为\s*([^，,\n]+?)，/);
  if (m2?.[1]) return m2[1].trim();
  return null;
}

function AuditKind({ kind }: { kind: string }) {
  const { tr } = useI18n();
  const labels: Record<string, string> = {
    drifted: tr("与配置不一致", "Mismatch"),
    auto_restored: tr("自动按配置改回", "Auto-restored"),
    batch_restore: tr("按配置更改", "Applied profile"),
    manual_apply: tr("手动切换", "Manual"),
    rollback: tr("从备份还原", "Restored backup"),
    cleanup: tr("清理", "Cleanup"),
    cleanup_undo: tr("撤销清理", "Undo cleanup"),
  };
  const color = kind === "auto_restored" || kind === "cleanup_undo" ? "accent" : "neutral";
  return <span className={`das-pill ${color}`}>{labels[kind] ?? kind}</span>;
}

export function RecordsSheet({
  open,
  undoLatest = false,
  guardedProfile,
  retentionMode,
  stateVersion,
  onClose,
  onRollbackDone,
  onRetentionModeChange,
}: RecordsSheetProps) {
  const { tr, locale } = useI18n();
  const [tab, setTab] = useState<RecordTab>("snapshots");
  const [snapshots, setSnapshots] = useState<SnapshotPage | null>(null);
  const [storageStats, setStorageStats] = useState<SnapshotStorageStats | null>(null);
  const [storageError, setStorageError] = useState("");
  const [prunePreviewError, setPrunePreviewError] = useState("");
  const [prunePreview, setPrunePreview] = useState<{ mode: SnapshotRetentionMode; report: SnapshotPruneReport } | null>(null);
  const [savingRetention, setSavingRetention] = useState(false);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [pruning, setPruning] = useState(false);
  const [format, setFormat] = useState("");
  const [page, setPage] = useState(0);
  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  const [detail, setDetail] = useState<SnapshotEntryPreview[] | null>(null);
  const [detailError, setDetailError] = useState("");
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState("");
  const undoPending = useRef(false);
  const toolbar = useRef<HTMLDivElement>(null);
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [source, setSource] = useState<HistorySource | null>(null);
  const [cleanups, setCleanups] = useState<CleanupBackupMeta[]>([]);
  const [filterTarget, setFilterTarget] = useState<string | null>(null);
  const [filterApp, setFilterApp] = useState<string | null>(null);
  const [showStats, setShowStats] = useState(false);
  const [showAllCulprits, setShowAllCulprits] = useState(false);

  const query = format.trim();
  const fmtTime = (iso: string) => formatLocalTime(iso, locale);
  const openSnapshot = (snap: SnapshotMeta) => setSource({
    kind: "snapshot", path: snap.path, time: fmtTime(snap.created_at),
    targets: query ? snap.entries.map((entry) => entry.target) : undefined,
  });
  const searchSnapshots = (value: string) => {
    undoPending.current = false;
    setFormat(value);
    if (value.trim() !== query) {
      setSnapshots(null);
      setPage(0);
    }
  };

  useEffect(() => {
    undoPending.current = open && undoLatest;
    if (!open) {
      setSource(null);
      setLoadError("");
      setSnapshots(null);
      setStorageStats(null);
      setStorageError("");
      setPrunePreviewError("");
      setPrunePreview(null);
      setCleanups([]);
      setAudit([]);
      setShowStats(false);
      setShowAllCulprits(false);
      setTab("snapshots");
      setFormat("");
      setPage(0);
    }
  }, [open, undoLatest]);

  useEffect(() => {
    setExpandedPath(null);
    toolbar.current?.parentElement?.scrollTo(0, 0);
  }, [tab, query, page, open]);

  // Invalidate any stale prune preview immediately whenever retentionMode changes.
  useEffect(() => {
    setPrunePreview(null);
    setPrunePreviewError("");
  }, [retentionMode]);

  // Load only the selected tab. Each new search invalidates the previous response.
  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    setLoadError("");
    setStorageError("");
    setPrunePreviewError("");
    const load = async () => {
      try {
        if (tab === "snapshots") {
          const [result, statsRes, previewRes] = await Promise.all([
            api.listSnapshots(query, page),
            api.getSnapshotStorageStats().then(
              (ok) => ({ ok }),
              (err) => ({ err: String(err) })
            ),
            retentionMode !== "unlimited"
              ? api.pruneOldSnapshots(retentionMode, true).then(
                  (ok) => ({ ok }),
                  (err) => ({ err: String(err) })
                )
              : Promise.resolve({ ok: null as SnapshotPruneReport | null }),
          ]);
          if (!live) return;
          setSnapshots(result);
          if (result.page !== page) {
            setPage(result.page);
          }
          if ("ok" in statsRes) {
            setStorageStats(statsRes.ok);
          } else {
            setStorageStats(null);
            setStorageError(statsRes.err);
          }
          if ("ok" in previewRes) {
            setPrunePreview(previewRes.ok ? { mode: retentionMode, report: previewRes.ok } : null);
          } else {
            setPrunePreview(null);
            setPrunePreviewError(previewRes.err);
          }
          if (undoPending.current) {
            undoPending.current = false;
            if (!query && !result.page && !result.unreadable && result.items[0]?.entry_count) {
              openSnapshot(result.items[0]);
            }
          }
        } else if (tab === "cleanup") {
          const rows = await api.listCleanupHistory();
          if (live) {
            setCleanups(rows);
          }
        } else {
          const rows = await api.getAuditLog();
          if (live) setAudit(rows);
        }
      } catch (err) {
        if (live) setLoadError(String(err));
      } finally {
        if (live) setLoading(false);
      }
    };
    const timer = window.setTimeout(load, tab === "snapshots" && query ? 170 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [open, tab, query, page, reload, stateVersion, retentionMode]);

  useEffect(() => {
    setDetail(null);
    setDetailError("");
    if (!expandedPath) return;
    let live = true;
    api.snapshotEntries(expandedPath).then((rows) => {
      if (live) setDetail(rows);
    }).catch((err) => {
      if (live) setDetailError(String(err));
    });
    return () => { live = false; };
  }, [expandedPath, stateVersion, reload]);

  const handleTogglePin = async (snap: SnapshotMeta) => {
    if (busyPath || pruning || savingRetention) return;
    setBusyPath(snap.path);
    setPrunePreview(null);
    try {
      const next = await api.toggleSnapshotPinned(snap.path, !snap.pinned);
      toast.success(
        next
          ? tr("已锁定该备份，自动清理时会保留", "Backup pinned. Automatic cleanup will keep it.")
          : tr("已取消锁定", "Backup unpinned")
      );
      setReload((n) => n + 1);
    } catch (err) {
      toast.error(tr(`更新锁定状态失败：${err}`, `Failed to update pin: ${err}`));
    } finally {
      setBusyPath(null);
    }
  };

  const handleDeleteSnapshot = async (snap: SnapshotMeta) => {
    if (busyPath || pruning || savingRetention) return;
    setBusyPath(snap.path);
    setPrunePreview(null);
    try {
      await api.deleteSnapshotBackup(snap.path);
      if (expandedPath === snap.path) setExpandedPath(null);
      toast.success(tr("已删除该历史备份", "Backup deleted"));
      setReload((n) => n + 1);
    } catch (err) {
      toast.error(tr(`删除备份失败：${err}`, `Failed to delete backup: ${err}`));
    } finally {
      setBusyPath(null);
    }
  };

  const handleDeleteCleanup = async (record: CleanupBackupMeta) => {
    if (busyPath || pruning || savingRetention) return;
    setBusyPath(record.path);
    try {
      await api.deleteCleanupBackup(record.path);
      toast.success(tr("已删除该清理备份", "Cleanup backup deleted"));
      setReload((n) => n + 1);
    } catch (err) {
      toast.error(tr(`删除清理备份失败：${err}`, `Failed to delete cleanup backup: ${err}`));
    } finally {
      setBusyPath(null);
    }
  };

  const handleRetentionChange = async (nextMode: SnapshotRetentionMode) => {
    if (savingRetention || pruning) return;
    setSavingRetention(true);
    setPrunePreview(null);
    try {
      await onRetentionModeChange(nextMode);
      setReload((n) => n + 1);
    } catch (err) {
      toast.error(tr(`保存保留策略失败：${err}`, `Failed to save retention policy: ${err}`));
    } finally {
      setSavingRetention(false);
    }
  };

  const handlePruneNow = async () => {
    if (
      retentionMode === "unlimited" ||
      loading ||
      pruning ||
      savingRetention ||
      busyPath !== null ||
      !prunePreview ||
      prunePreview.mode !== retentionMode ||
      prunePreview.report.target_paths.length === 0
    ) {
      return;
    }
    setPruning(true);
    try {
      const report = await api.pruneOldSnapshots(
        retentionMode,
        false,
        prunePreview.report.target_paths
      );
      if (report.deleted_count > 0) {
        toast.success(
          tr(
            `已清理 ${report.deleted_count} 份旧备份，释放 ${formatBytes(report.freed_bytes)}`,
            `Removed ${report.deleted_count} old backups (${formatBytes(report.freed_bytes)} freed)`
          )
        );
      } else {
        toast.info(tr("当前没有超出保留策略的旧备份", "No backups exceeded the retention limit"));
      }
      setPrunePreview(null);
      setReload((n) => n + 1);
    } catch (err) {
      toast.error(tr(`清理旧备份失败：${err}`, `Failed to prune backups: ${err}`));
      setPrunePreview(null);
      setReload((n) => n + 1);
    } finally {
      setPruning(false);
    }
  };

  const { culpritStats, totalTamperEvents, totalAutoRestored } = useMemo(() => {
    const map = new Map<string, CulpritStat>();
    let total = 0;
    let restored = 0;

    for (const ev of audit) {
      if (ev.kind !== "drifted" && ev.kind !== "auto_restored") continue;
      total += 1;
      if (ev.kind === "auto_restored") restored += 1;
      const appName = extractActualApp(ev);
      if (!appName) continue;

      const existing = map.get(appName);
      if (existing) {
        existing.count += 1;
        if (ev.kind === "auto_restored") existing.autoRestoredCount += 1;
        if (!existing.targets.includes(ev.target)) existing.targets.push(ev.target);
        if (ev.timestamp > existing.latestTimestamp) {
          existing.latestTimestamp = ev.timestamp;
        }
      } else {
        map.set(appName, {
          appName,
          count: 1,
          autoRestoredCount: ev.kind === "auto_restored" ? 1 : 0,
          targets: [ev.target],
          latestTimestamp: ev.timestamp,
        });
      }
    }

    const sorted = Array.from(map.values()).sort(
      (a, b) => b.count - a.count || b.latestTimestamp.localeCompare(a.latestTimestamp)
    );
    return {
      culpritStats: sorted,
      totalTamperEvents: total,
      totalAutoRestored: restored,
    };
  }, [audit]);

  const filteredAudit = useMemo(() => {
    return audit.filter((ev) => (!filterApp || extractActualApp(ev) === filterApp)
      && (!filterTarget || ev.target === filterTarget));
  }, [audit, filterApp, filterTarget]);

  useEffect(() => {
    if (filterApp && !culpritStats.some((s) => s.appName === filterApp)) {
      setFilterApp(null);
    }
  }, [culpritStats, filterApp]);

  useEffect(() => {
    if (filterTarget && !audit.some((ev) => ev.target === filterTarget)) setFilterTarget(null);
  }, [audit, filterTarget]);

  const handleClearAudit = async () => {
    try {
      await api.clearAuditLog();
      setAudit([]);
      setFilterApp(null);
      toast.success(tr("已清空变更日志，备份仍保留", "Log cleared. Backups kept."));
    } catch (err) {
      toast.error(tr(`无法清空日志，${err}`, `Could not clear the log. ${err}`));
    }
  };

  const retentionOptions: Array<{ value: SnapshotRetentionMode; label: string }> = [
    { value: "unlimited", label: tr("自动保留：不限制", "Keep: Unlimited") },
    { value: "keep_50", label: tr("保留最近 50 份", "Keep latest 50") },
    { value: "keep_30", label: tr("保留最近 30 份", "Keep latest 30") },
    { value: "keep_100", label: tr("保留最近 100 份", "Keep latest 100") },
    { value: "days_30", label: tr("保留 30 天内", "Keep last 30 days") },
  ];

  const maxCulpritCount = culpritStats[0]?.count ?? 1;
  const visibleCulprits = showAllCulprits ? culpritStats : culpritStats.slice(0, 4);
  const latest = snapshots && !query && snapshots.page === 0 && snapshots.unreadable === 0
    ? snapshots.items[0] : undefined;

  return (
    <Sheet
      open={open}
      wide
      onClose={onClose}
      footer={tab === "snapshots" && !loadError && snapshots && snapshots.page_count > 1 && (
        <div className="lt-history-pages">
          <span className="das-tabular">
            {tr(`共 ${snapshots.total} 份备份`, `${snapshots.total} backups`)}
          </span>
          <Button size="sm" disabled={loading || snapshots.page === 0}
            onClick={() => setPage(snapshots.page - 1)}>{tr("上一页", "Previous")}</Button>
          <span className="das-tabular" aria-live="polite">{snapshots.page + 1} / {snapshots.page_count}</span>
          <Button size="sm" disabled={loading || snapshots.page + 1 >= snapshots.page_count}
            onClick={() => setPage(snapshots.page + 1)}>{tr("下一页", "Next")}</Button>
        </div>
      )}
      title={
        <>
          <History size={16} color="var(--text-secondary)" />
          <span>{tr("历史与日志", "History & Logs")}</span>
        </>
      }
    >
      <div
        ref={toolbar}
        className="lt-record-toolbar"
      >
        <SegmentedControl<RecordTab>
          value={tab}
          ariaLabel={tr("记录分类", "Record tabs")}
          onChange={(next) => { undoPending.current = false; setTab(next); }}
          options={[
            { value: "snapshots", label: tr("历史备份", "Snapshots"), count: tab === "snapshots" ? snapshots?.total : undefined },
            { value: "cleanup", label: tr("清理备份", "Cleanup"), count: tab === "cleanup" ? cleanups.length : undefined },
            { value: "audit", label: tr("变更日志", "Log"), count: tab === "audit" ? audit.length : undefined },
          ]}
        />
        <div style={{ display: "flex", gap: 6 }}>
          {tab === "audit" && audit.length > 0 && (
            <ConfirmPopover
              message={tr("清空全部变更日志？备份会保留。", "Clear all log entries? Backups will be kept.")}
              confirmLabel={tr("清空", "Clear")}
              onConfirm={handleClearAudit}
            >
              <Button size="sm" variant="ghost" disabled={loading} icon={<Trash2 size={13} />}
                aria-label={tr("清空日志", "Clear log")} title={tr("清空日志", "Clear log")} />
            </ConfirmPopover>
          )}
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCw size={13} className={loading ? "das-spin" : ""} />}
            onClick={() => setReload((n) => n + 1)}
            title={tr("刷新", "Refresh")}
            aria-label={tr("刷新", "Refresh")}
          />
        </div>
      </div>

      {tab === "snapshots" && (
        <>
          {(storageStats || storageError || prunePreviewError) && (
            <div className="lt-backup-storage-bar">
              <div className="lt-backup-storage-meta das-tabular">
                {storageStats ? (
                  <>
                    <span>
                      {tr(
                        `占用 ${formatBytes(storageStats.snapshot_bytes)}`,
                        `${formatBytes(storageStats.snapshot_bytes)} used`
                      )}
                    </span>
                    {storageStats.pinned_count > 0 && (
                      <span>
                        {tr(`· ${storageStats.pinned_count} 份已锁定`, `· ${storageStats.pinned_count} pinned`)}
                      </span>
                    )}
                  </>
                ) : storageError ? (
                  <span title={storageError}>
                    {tr("无法读取备份占用信息，请刷新重试", "Could not read backup size. Refresh to retry.")}
                  </span>
                ) : null}
                {prunePreviewError && (
                  <span title={prunePreviewError}>
                    {tr(
                      `${storageStats || storageError ? "· " : ""}清理预览失败，请刷新重试`,
                      `${storageStats || storageError ? "· " : ""}Prune preview failed. Refresh to retry.`
                    )}
                  </span>
                )}
              </div>
              <div className="lt-backup-storage-controls">
                <SelectMenu<SnapshotRetentionMode>
                  size="sm"
                  align="right"
                  width={156}
                  value={retentionMode}
                  options={retentionOptions}
                  onChange={handleRetentionChange}
                />
                {prunePreview &&
                  prunePreview.mode === retentionMode &&
                  prunePreview.report.deleted_count > 0 &&
                  !loading &&
                  !savingRetention && (
                    <ConfirmPopover
                      message={tr(
                        `按当前策略清理 ${prunePreview.report.deleted_count} 份旧备份（释放 ${formatBytes(prunePreview.report.freed_bytes)}）？已锁定的备份会保留。`,
                        `Remove ${prunePreview.report.deleted_count} older backups (${formatBytes(prunePreview.report.freed_bytes)})? Pinned backups will be kept.`
                      )}
                      confirmLabel={tr("清理旧备份", "Prune")}
                      onConfirm={handlePruneNow}
                    >
                      <Button size="sm" variant="soft" loading={pruning} disabled={busyPath !== null}>
                        {tr(`清理 ${prunePreview.report.deleted_count} 份`, `Prune ${prunePreview.report.deleted_count}`)}
                      </Button>
                    </ConfirmPopover>
                  )}
              </div>
            </div>
          )}

          <div className="lt-backup-tools">
            <div className="das-search">
              <Search className="das-search-icon" size={14} />
              <input
                className="das-search-input"
                aria-label={tr("按格式查找备份", "Find backups by format")}
                placeholder={tr("按格式查找，如 .pdf", "Find a format, e.g. .pdf")}
                value={format} spellCheck={false}
                onChange={(e) => searchSnapshots(e.target.value)}
              />
              {format && (
                <button type="button" className="das-search-clear"
                  aria-label={tr("清空格式", "Clear format")}
                  onClick={() => searchSnapshots("")}>
                  <X size={13} />
                </button>
              )}
            </div>
            {latest && latest.entry_count > 0 && !loadError && (
              <Button size="sm" variant="soft" disabled={loading} icon={<Undo2 size={14} />}
                onClick={() => openSnapshot(latest)}
                title={tr(`先核对 ${fmtTime(latest.created_at)} 的备份`, `Review the ${fmtTime(latest.created_at)} backup first`)}>
                {tr("撤销上次修改…", "Undo last change…")}
              </Button>
            )}
            {query && <span>{tr("仅核对所查格式", "Review this format only")}</span>}
          </div>
        </>
      )}
      {loadError ? (
        <div className="das-card das-empty" role="alert">
          <div className="das-empty-title">{tr("读取失败，请刷新重试", "Could not load records. Refresh to retry.")}</div>
          <div className="das-empty-desc">{loadError}</div>
        </div>
      ) : tab === "cleanup" ? (
        <div className="das-card">
          {cleanups.length === 0 ? (
            <div className="das-empty">
              <div className="das-empty-icon"><RotateCcw size={18} /></div>
              <div className="das-empty-title">{loading ? tr("正在读取…", "Loading…") : tr("暂无清理备份", "No cleanup backups")}</div>
              {!loading && <div className="das-empty-desc">{tr("清理失效打开方式后，可在这里按项撤销。", "Undo removed Open With entries here.")}</div>}
            </div>
          ) : cleanups.map((record) => (
            <div key={record.path} className="lt-sheet-row lt-cleanup-record">
              <div className="das-app-info">
                <div className="lt-cleanup-title">
                  <span>{tr(`清理备份 · ${record.entry_count} 项`, `Backup · ${record.entry_count} entries`)}</span>
                  <span className="das-mono">{fmtTime(record.created_at)}</span>
                </div>
                {record.labels.length > 0 && <span className="das-app-sub">{record.labels.join(" · ")}</span>}
                {record.unavailable_reason && <div className="lt-review-note">{record.unavailable_reason}</div>}
              </div>
              <div className="lt-backup-row-actions">
                {!record.unavailable_reason && <Button size="sm" disabled={loading || busyPath === record.path} icon={<RotateCcw size={12} />}
                  onClick={() => setSource({ kind: "cleanup", path: record.path, time: fmtTime(record.created_at) })}>
                  {tr("撤销清理", "Undo cleanup")}
                </Button>}
                <ConfirmPopover
                  message={tr("删除这份清理备份？删除后将无法再撤销该次清理。", "Delete this cleanup backup? You will not be able to undo that cleanup afterward.")}
                  confirmLabel={tr("删除", "Delete")}
                  onConfirm={() => handleDeleteCleanup(record)}
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={loading || busyPath === record.path}
                    icon={<Trash2 size={12} />}
                    aria-label={tr("删除清理备份", "Delete cleanup backup")}
                    title={tr("删除此清理备份", "Delete cleanup backup")}
                  />
                </ConfirmPopover>
              </div>
            </div>
          ))}
        </div>
      ) : tab === "snapshots" ? (
        <>
          {!!snapshots?.unreadable && (
            <div className="lt-review-message" role="status">
              {tr(`有 ${snapshots.unreadable} 份备份无法读取，请按时间核对其他备份。`,
                `${snapshots.unreadable} backups could not be read. Check the dates before restoring.`)}
            </div>
          )}
          {!snapshots?.items.length ? (
            <div className="das-card das-empty">
              <div className="das-empty-title">{loading || !snapshots ? tr("正在读取…", "Loading…")
                : query ? tr("没有这个格式的备份", "No backups for this format")
                : tr("暂无默认应用备份", "No default app backups")}</div>
              {!loading && snapshots && <div className="das-empty-desc">
                {query ? tr("输入完整后缀或协议，如 .docx 或 https。", "Enter an extension or protocol such as .docx or https.")
                  : tr("在 Latch 中更改默认应用后，可在这里找回更改前的打开方式。", "Find previous defaults here after changing them in Latch.")}
              </div>}
            </div>
          ) : (
            <div className="das-card lt-backup-list" aria-busy={loading}>
              {snapshots.items.map((snap) => {
                const expanded = expandedPath === snap.path;
                const visibleEntries = expanded && detail ? detail : snap.entries;
                const time = fmtTime(snap.created_at);
                const reason = snap.reason === `Pre-apply backup for profile '${snap.source_profile_name}'`
                  ? tr("按此配置更改之前的默认应用", "Defaults before applying this profile") : snap.reason;
                const rowBusy = busyPath === snap.path;
                return (
                  <div key={snap.path} className="lt-sheet-row">
                    <div className="das-app-info">
                      <div className="lt-backup-title">
                        <span className="das-app-name" title={snap.source_profile_name}>{snap.source_profile_name}</span>
                        {snap.pinned && (
                          <span className="das-pill accent">{tr("已锁定", "Pinned")}</span>
                        )}
                      </div>
                      <div className="lt-backup-meta das-mono das-tabular">
                        <span>{time}</span>
                        {typeof snap.size_bytes === "number" && snap.size_bytes > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{formatBytes(snap.size_bytes)}</span>
                          </>
                        )}
                      </div>
                      <span className="das-app-sub" title={reason}>{reason}</span>
                      <div className="lt-snap-chips">
                        {visibleEntries.map((entry) => {
                          const app = entry.display_name ?? entry.prog_id ?? tr("未设置", "Not set");
                          return (
                            <span key={entry.target} className="lt-snap-chip" title={`${entry.target} · ${app}`}>
                              <span className="lt-snap-chip-ext">{entry.target}</span>
                              <span>{app}</span>
                            </span>
                          );
                        })}
                        {!query && snap.entry_count > snap.entries.length && (
                          <button type="button" className="lt-link-toggle" aria-expanded={expanded}
                            onClick={() => { setDetail(null); setExpandedPath(expanded ? null : snap.path); }}>
                            {expanded ? <>{tr("收起", "Show less")} <ChevronUp size={12} /></>
                              : <>{tr(`全部 ${snap.entry_count} 项`, `All ${snap.entry_count}`)} <ChevronDown size={12} /></>}
                          </button>
                        )}
                      </div>
                      {expanded && !detail && <span className="lt-backup-detail-status" role="status">
                        {detailError || tr("正在读取…", "Loading…")}
                      </span>}
                    </div>
                    <div className="lt-backup-row-actions">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={loading || rowBusy}
                        icon={snap.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                        onClick={() => handleTogglePin(snap)}
                        aria-label={snap.pinned ? tr("取消锁定备份", "Unpin backup") : tr("锁定备份", "Pin backup")}
                        title={
                          snap.pinned
                            ? tr("取消锁定（允许自动清理或删除）", "Unpin backup")
                            : tr("锁定备份，防止被自动清理或误删", "Pin backup to protect from cleanup")
                        }
                      />
                      {snap.pinned ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled
                          icon={<Trash2 size={12} />}
                          aria-label={tr("已锁定不可删除", "Pinned backup cannot be deleted")}
                          title={tr("已锁定的备份不可删除，请先取消锁定", "Unpin first before deleting")}
                        />
                      ) : (
                        <ConfirmPopover
                          message={tr("删除这份历史备份？此操作不可撤销。", "Delete this backup? This cannot be undone.")}
                          confirmLabel={tr("删除", "Delete")}
                          onConfirm={() => handleDeleteSnapshot(snap)}
                        >
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={loading || rowBusy}
                            icon={<Trash2 size={12} />}
                            aria-label={tr("删除备份", "Delete backup")}
                            title={tr("删除此备份", "Delete backup")}
                          />
                        </ConfirmPopover>
                      )}
                      <Button size="sm" variant="secondary" icon={<RotateCcw size={12} />}
                        disabled={loading || rowBusy || snap.entry_count === 0} onClick={() => openSnapshot(snap)}>
                        {tr("对比并还原…", "Compare & restore…")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : audit.length === 0 ? (
        <div className="das-card">
          <div className="das-empty">
            <div className="das-empty-icon">
              <History size={18} />
            </div>
            <div className="das-empty-title">{loading ? tr("正在读取…", "Loading…") : tr("暂无变更日志", "No changes logged")}</div>
            {!loading && <div className="das-empty-desc">
              {tr("这里会显示检测到的差异和更改默认应用的记录。", "Detected differences and changes to defaults appear here.")}
            </div>}
          </div>
        </div>
      ) : (
        <>
          {culpritStats.length > 0 && (
            <button type="button" className="lt-app-stats-toggle" aria-expanded={showStats}
              aria-label={tr("按应用查看", "View by app")}
              onClick={() => setShowStats((shown) => !shown)}>
              <span>{tr("按应用查看", "View by app")}</span>
              <span>{tr(`${culpritStats.length} 款应用 · ${totalTamperEvents} 次变更`, `${culpritStats.length} apps · ${totalTamperEvents} changes`)}</span>
              {showStats ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
          )}
          {showStats && culpritStats.length > 0 && (
            <>
              <div className="lt-metric-strip" aria-label={tr("变更摘要统计", "Change summary")}>
                <div className="lt-metric-cell">
                  <span className="lt-metric-label">{tr("检测到变更", "Changes")}</span>
                  <span className="lt-metric-val-row">
                    <span className="lt-metric-num das-tabular">
                      {totalTamperEvents}
                    </span>
                    <span className="lt-metric-unit">{tr("次", "")}</span>
                  </span>
                </div>
                <div className="lt-metric-cell">
                  <span className="lt-metric-label">{tr("自动改回", "Auto-restored")}</span>
                  <span className="lt-metric-val-row">
                    <span className="lt-metric-num accent das-tabular">
                      {totalAutoRestored}
                    </span>
                    <span className="lt-metric-unit">{tr("次", "")}</span>
                  </span>
                </div>
                <div className="lt-metric-cell">
                  <span className="lt-metric-label">{tr("涉及软件", "Apps")}</span>
                  <span className="lt-metric-val-row">
                    <span className="lt-metric-num das-tabular">
                      {culpritStats.length}
                    </span>
                    <span className="lt-metric-unit">{tr("款", "")}</span>
                  </span>
                </div>
              </div>

              <div className="lt-culprit-box">
                <div className="lt-culprit-head">
                  <div className="lt-culprit-head-left">
                    <span className="lt-culprit-title">{tr("与配置不一致的应用", "Apps that differed from the profile")}</span>
                    <span className="lt-culprit-summary">{tr("点击筛选", "Click to filter")}</span>
                  </div>
                </div>

                <div className="lt-culprit-list">
                  {visibleCulprits.map((stat) => {
                    const selected = filterApp === stat.appName;
                    const pct = Math.max(10, Math.round((stat.count / maxCulpritCount) * 100));
                    return (
                      <button
                        key={stat.appName}
                        type="button"
                        className={`lt-culprit-row${selected ? " active" : ""}`}
                        onClick={() => { setFilterTarget(null); setFilterApp(selected ? null : stat.appName); }}
                        title={tr(`只看「${stat.appName}」的记录`, `Show only ${stat.appName}`)}
                      >
                        <div className="lt-culprit-top">
                          <div className="lt-culprit-name-wrap">
                            <span className="lt-culprit-name">{stat.appName}</span>
                            <div className="lt-culprit-targets">
                              {stat.targets.slice(0, 4).map((t) => (
                                <span key={t} className="lt-culprit-ext">
                                  {t}
                                </span>
                              ))}
                              {stat.targets.length > 4 && (
                                <span className="lt-culprit-more">
                                  +{stat.targets.length - 4}
                                </span>
                              )}
                            </div>
                          </div>
                          <span className="lt-culprit-count das-tabular">
                            {tr(`${stat.count} 次`, `${stat.count}`)}
                            {stat.autoRestoredCount > 0 && (
                              <span className="lt-culprit-auto">
                                {tr(`· 自动改回 ${stat.autoRestoredCount}`, `· Auto-restored ${stat.autoRestoredCount}`)}
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="lt-culprit-bar-track" aria-hidden="true">
                          <div className="lt-culprit-bar-fill" style={{ width: `${pct}%` }} />
                        </div>
                      </button>
                    );
                  })}
                </div>

                {culpritStats.length > 4 && (
                  <button
                    type="button"
                    className="lt-culprit-toggle"
                    onClick={() => setShowAllCulprits((v) => !v)}
                  >
                    {showAllCulprits ? (
                      <>
                        {tr("收起", "Show less")} <ChevronUp size={12} />
                      </>
                    ) : (
                      <>
                        {tr(`展开其余 ${culpritStats.length - 4} 款软件`, `Show ${culpritStats.length - 4} more apps`)} <ChevronDown size={12} />
                      </>
                    )}
                  </button>
                )}
              </div>
            </>
          )}

          <div>
            <div className="lt-audit-section-head">
              <span className="das-section-label" style={{ marginBottom: 0 }}>
                {filterApp
                  ? tr(`「${filterApp}」变更时间轴`, `"${filterApp}" timeline`)
                  : tr("变更时间轴", "Timeline")}
              </span>
              {filterApp && <button type="button" className="lt-culprit-reset" onClick={() => setFilterApp(null)}>
                {tr("查看全部", "Show all")}
              </button>}
              {filterTarget && <button type="button" className="lt-culprit-reset" onClick={() => setFilterTarget(null)}>
                {tr(`${filterTarget} · 查看全部`, `${filterTarget} · Show all`)}
              </button>}
              <span className="das-tabular" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                {tr(`${filteredAudit.length} 条记录`, `${filteredAudit.length} events`)}
              </span>
            </div>

            <div className="das-card">
              {filteredAudit.map((ev) => (
                <div key={ev.id} className="lt-sheet-row lt-audit-item">
                  <div className="lt-audit-top">
                    <div className="lt-audit-left">
                      <AuditKind kind={ev.kind} />
                      {ev.kind === "drifted" || ev.kind === "auto_restored" ? (
                        <button type="button" className="lt-audit-ext lt-target-filter"
                          title={tr(`只看 ${ev.target}`, `Filter by ${ev.target}`)}
                          aria-pressed={filterTarget === ev.target}
                          onClick={() => { setFilterApp(null); setFilterTarget(filterTarget === ev.target ? null : ev.target); }}>
                          {ev.target}
                        </button>
                      ) : <span className="lt-audit-ext" title={ev.target}>{ev.target}</span>}
                    </div>
                    <span
                      className="das-mono das-tabular"
                      style={{ fontSize: 11.5, color: "var(--text-muted)" }}
                    >
                      {fmtTime(ev.timestamp)}
                    </span>
                  </div>

                  {ev.expected_app && ev.actual_app ? (
                    <div className="lt-audit-diff">
                      <span className="lt-audit-from">{tr("检测到", "Detected")} · {ev.actual_app}</span>
                      {ev.kind === "auto_restored" ? (
                        <>
                          <ArrowRight size={12} className="lt-audit-arrow" />
                          <span className="lt-audit-note">{tr("已按配置改回", "Restored from profile")} · {ev.expected_app}</span>
                        </>
                      ) : (
                        <span className="lt-audit-to">{tr("配置中", "Saved")} · {ev.expected_app}</span>
                      )}
                    </div>
                  ) : (
                    <span className="lt-audit-detail">{ev.detail}</span>
                  )}

                  {(ev.kind === "drifted" || ev.kind === "auto_restored") && <AuditEvidence event={ev} />}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      {source && open && <HistoryRestoreModal
        key={source.path} source={source} stateVersion={stateVersion}
        guardedProfile={source.kind === "snapshot" ? guardedProfile : null}
        onClose={() => setSource(null)} onChanged={onRollbackDone}
      />}
    </Sheet>
  );
}
