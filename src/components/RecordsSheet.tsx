import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ChevronDown,
  ChevronUp,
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
import { useChanges } from "./ChangeHistory";
import { AuditEvidence } from "./AuditEvidence";
import { AuditGroup, groupAudit } from "./AuditGroup";
import { HistoryRestoreModal, type HistorySource } from "./HistoryRestoreModal";
import { useI18n } from "../i18n";
import type {
  AssocProfile,
  AuditEvent,
  DiffItem,
  CleanupBackupMeta,
  SnapshotEntryPreview,
  SnapshotMeta,
  SnapshotPage,
  SnapshotPruneReport,
  SnapshotRetentionMode,
  SnapshotStorageStats,
} from "../types";
import { Button, ConfirmPopover, SelectMenu, Sheet, SheetTabs, toast } from "./ui";
import "./RecordsSheet.css";

interface RecordsSheetProps {
  open: boolean;
  activeProfile: AssocProfile | null;
  showAudit: boolean;
  diffMap: Map<string, DiffItem>;
  backingUp: boolean;
  onBackup: () => void;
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
    drifted: tr("与配置不同", "Mismatch"),
    auto_restored: tr("已自动改回", "Auto-restored"),
    batch_restore: tr("按配置更改", "Applied profile"),
    manual_apply: tr("手动切换", "Manual"),
    rollback: tr("从备份还原", "Restored backup"),
    cleanup: tr("清理", "Cleanup"),
    cleanup_undo: tr("撤销清理", "Undo cleanup"),
  };
  return <span className="lt-audit-kind">{labels[kind] ?? kind}</span>;
}

export function RecordsSheet({
  open,
  activeProfile, showAudit, diffMap, backingUp, onBackup,
  guardedProfile,
  retentionMode,
  stateVersion,
  onClose,
  onRollbackDone,
  onRetentionModeChange,
}: RecordsSheetProps) {
  const { tr, locale } = useI18n();
  const [tab, setTab] = useState<RecordTab>(showAudit ? "audit" : "snapshots");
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
  const { recent, setReview, forget } = useChanges();
  const backupTools = useRef<HTMLDivElement>(null);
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
  const snapshotReason = ({ id, source_profile_name: name, reason }: SnapshotMeta) => {
    if (id.startsWith("install-")) return tr("安装前备份", "Before installation");
    if (reason === `Pre-apply backup for profile '${name}'` || reason === `一键应用配置「${name}」前的自动备份`) {
      return tr(`应用配置「${name}」前`, `Before applying “${name}”`);
    }
    const single = reason.match(/^切换 (.+) 默认打开方式前的自动备份$/);
    if (single) return tr(`更改 ${single[1]} 默认应用前`, `Before changing the default for ${single[1]}`);
    const batch = reason.match(/^批量设置「(.+)」前的自动备份$/);
    if (batch) return tr(`批量设置「${batch[1]}」前`, `Before the batch change to “${batch[1]}”`);
    const restore = reason.match(/^还原「(.+)」前的自动备份$/);
    if (restore) return tr(`还原「${restore[1]}」前`, `Before restoring “${restore[1]}”`);
    return [name, reason].filter(Boolean).join(" · ");
  };
  const openSnapshot = (snap: SnapshotMeta) => setSource({
    install: snap.id.startsWith("install-"),
    kind: "snapshot", path: snap.path, time: fmtTime(snap.created_at),
    targets: query ? snap.entries.map((entry) => entry.target) : undefined,
  });
  const searchSnapshots = (value: string) => {
    setFormat(value);
    if (value.trim() !== query) {
      setSnapshots(null);
      setPage(0);
    }
  };

  useEffect(() => {
    if (open && showAudit) setTab("audit");
  }, [open, showAudit]);

  useEffect(() => {
    if (!open) {
      setFilterApp(null);
      setFilterTarget(null);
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
  }, [open]);

  useEffect(() => {
    setExpandedPath(null);
    backupTools.current?.parentElement?.scrollTo(0, 0);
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
      for (const change of recent) if (change.kind === "snapshot" && change.path === snap.path) forget(change);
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
  const groups = useMemo(() => groupAudit(filteredAudit), [filteredAudit]);
  const latestByTarget = useMemo(() => {
    const latest = new Map<string, string>();
    for (const event of audit) if (!latest.has(event.target)) latest.set(event.target, event.id);
    return latest;
  }, [audit]);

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
    { value: "unlimited", label: tr("保留全部备份", "Keep all backups") },
    { value: "keep_30", label: tr("保留最近 30 份", "Keep latest 30") },
    { value: "keep_50", label: tr("保留最近 50 份", "Keep latest 50") },
    { value: "keep_100", label: tr("保留最近 100 份", "Keep latest 100") },
    { value: "days_30", label: tr("保留最近 30 天", "Keep last 30 days") },
  ];

  const maxCulpritCount = culpritStats[0]?.count ?? 1;
  const visibleCulprits = showAllCulprits ? culpritStats : culpritStats.slice(0, 4);
  const latest = snapshots && !query && snapshots.page === 0 && snapshots.unreadable === 0
    ? snapshots.items[0] : undefined;
  const hasStorageInfo = !!(storageStats || storageError || prunePreviewError);
  const hasPages = snapshots && snapshots.page_count > 1;

  return (
    <Sheet
      open={open}
      wide
      onClose={onClose}
      className="lt-records"
      sectionKey={tab}
      title={tr("历史", "History")}
      toolbar={
        <SheetTabs<RecordTab>
          value={tab}
          ariaLabel={tr("记录分类", "Record tabs")}
          onChange={setTab}
          options={[
            { value: "snapshots", label: tr("历史备份", "Snapshots"), count: tab === "snapshots" ? snapshots?.total : undefined },
            { value: "cleanup", label: tr("清理备份", "Cleanup"), count: tab === "cleanup" ? cleanups.length : undefined },
            { value: "audit", label: tr("变更日志", "Log"), count: tab === "audit" ? audit.length : undefined },
          ]}
          actions={
            <div className="lt-record-actions">
              {tab === "audit" && audit.length > 0 && (
                <ConfirmPopover
                  message={tr("清空全部变更日志？备份会保留。", "Clear all log entries? Backups will be kept.")}
                  confirmLabel={tr("清空", "Clear")}
                  onConfirm={handleClearAudit}
                >
                  <Button size="sm" variant="ghost" disabled={loading} icon={<Trash2 size={15} />}
                    aria-label={tr("清空日志", "Clear log")} title={tr("清空日志", "Clear log")} />
                </ConfirmPopover>
              )}
              <Button
                size="sm"
                variant="ghost"
                icon={<RefreshCw size={15} className={loading ? "das-spin" : ""} />}
                onClick={() => setReload((n) => n + 1)}
                title={tr("刷新", "Refresh")}
                aria-label={tr("刷新", "Refresh")}
              />
            </div>
          }
        />
      }
      footer={tab === "snapshots" && !loadError && (hasStorageInfo || hasPages) && (
        <div className="lt-history-footer">
          {hasPages && (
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
          {hasStorageInfo && (
            <div className="lt-backup-storage-bar">
              <div className="lt-backup-storage-meta das-tabular">
                {storageStats ? (
                  <>
                    <span>
                      {tr(
                        `备份占用 ${formatBytes(storageStats.snapshot_bytes)}`,
                        `${formatBytes(storageStats.snapshot_bytes)} in backups`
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
                    {tr("无法读取备份大小，请刷新重试", "Could not read backup size. Refresh to retry.")}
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
              {retentionMode !== "unlimited" && (
                <small>
                  {tr("新建备份时自动清理超出范围的旧备份，已锁定的除外。",
                    "The next backup removes older copies beyond this limit. Pinned copies stay.")}
                </small>
              )}
            </div>
          )}
        </div>
      )}
    >
      {tab === "snapshots" && !query && page === 0 && recent.length > 0 && (
        <div className="lt-recent" role="group" aria-label={tr("本次操作", "Recent changes")}>
          {recent.map((entry, i) => {
            const rules = entry.kind === "rules";
            const targets = rules ? Object.keys(entry.changes) : entry.targets;
            return <button key={i} type="button" onClick={() => setReview(entry)}>
              <span>{rules ? tr("配置修改", "Profile edit") : tr("默认应用", "Defaults")}</span>
              <span title={targets.join(" ")}>{targets.join(" ")}</span>
              <strong>{tr("撤销…", "Undo…")}</strong>
            </button>;
          })}
        </div>
      )}
      {tab === "snapshots" && (
        <div ref={backupTools} className="lt-backup-tools">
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
          {!query && <Button size="sm" variant="secondary" loading={backingUp} icon={<Archive size={14} />}
            onClick={() => { setPage(0); onBackup(); }}
            title={tr("备份常用格式和所有已设置的后缀，安装软件后可对比变化", "Save common formats and all user defaults to compare after installation")}>
            {tr("备份当前打开方式", "Back up defaults")}
          </Button>}
          {latest && !latest.id.startsWith("install-") && latest.entry_count > 0 && !loadError && (
            <Button size="sm" variant="soft" disabled={loading} icon={<Undo2 size={14} />}
              onClick={() => openSnapshot(latest)}
              title={tr(`先核对 ${fmtTime(latest.created_at)} 的备份`, `Review the ${fmtTime(latest.created_at)} backup first`)}>
              {tr("核对最新备份…", "Latest backup…")}
            </Button>
          )}
          {query && <span>{tr("仅核对所查格式", "Review this format only")}</span>}
        </div>
      )}
      {loadError ? (
        <div className="das-empty" role="alert">
          <div className="das-empty-title">{tr("读取失败，请刷新重试", "Could not load records. Refresh to retry.")}</div>
          <div className="das-empty-desc">{loadError}</div>
        </div>
      ) : tab === "cleanup" ? (
        <div className="lt-backup-list">
          {cleanups.length === 0 ? (
            <div className="das-empty">
              <div className="das-empty-title">{loading ? tr("正在读取…", "Loading…") : tr("暂无清理备份", "No cleanup backups")}</div>
              {!loading && <div className="das-empty-desc">{tr("清理失效打开方式后，可在这里逐项撤销。", "You can undo each removal from Open With here.")}</div>}
            </div>
          ) : cleanups.map((record) => (
            <div key={record.path} className="lt-sheet-row lt-cleanup-record">
              <div className="lt-backup-meta das-tabular">
                <time dateTime={record.created_at}>{fmtTime(record.created_at)}</time>
                <span>{tr(`${record.entry_count} 项`, `${record.entry_count} entries`)}</span>
              </div>
              <div className="lt-backup-body">
                {record.labels.length > 0 && <span>{record.labels.join(" · ")}</span>}
                {record.unavailable_reason && <div className="lt-review-note">{record.unavailable_reason}</div>}
              </div>
              <div className="lt-backup-row-actions">
                <ConfirmPopover
                  message={tr(`删除 ${fmtTime(record.created_at)} 的备份？删除后无法撤销这次清理。`,
                    `Delete the ${fmtTime(record.created_at)} backup? You won't be able to undo this cleanup.`)}
                  confirmLabel={tr("删除", "Delete")}
                  onConfirm={() => handleDeleteCleanup(record)}
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={loading || busyPath === record.path}
                    icon={<Trash2 size={14} />}
                    aria-label={tr("删除清理备份", "Delete cleanup backup")}
                    title={tr("删除此清理备份", "Delete cleanup backup")}
                  />
                </ConfirmPopover>
                {!record.unavailable_reason && <Button size="sm" variant="secondary" disabled={loading || busyPath === record.path} icon={<RotateCcw size={13} />}
                  onClick={() => setSource({ kind: "cleanup", path: record.path, time: fmtTime(record.created_at) })}>
                  {tr("撤销清理…", "Undo cleanup…")}
                </Button>}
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
            <div className="das-empty">
              <div className="das-empty-title">{loading || !snapshots ? tr("正在读取…", "Loading…")
                : query ? tr("没有这个格式的备份", "No backups for this format")
                : tr("暂无默认应用备份", "No default app backups")}</div>
              {!loading && snapshots && <div className="das-empty-desc">
                {query ? tr("输入完整后缀或协议，如 .docx 或 https。", "Enter an extension or protocol such as .docx or https.")
                  : tr("可在安装软件前备份，安装后再来查看变化。", "Back up before installing software, then return here to compare.")}
              </div>}
            </div>
          ) : (
            <div className="lt-backup-list" aria-busy={loading}>
              {snapshots.items.map((snap) => {
                const expanded = expandedPath === snap.path;
                const visibleEntries = expanded && detail ? detail : snap.entries;
                const time = fmtTime(snap.created_at);
                const rowBusy = busyPath === snap.path;
                return (
                  <div key={snap.path} className="lt-sheet-row">
                    <div className="lt-backup-meta das-tabular">
                      <time dateTime={snap.created_at}>{time}</time>
                      {typeof snap.size_bytes === "number" && snap.size_bytes > 0 && (
                        <span>{formatBytes(snap.size_bytes)}</span>
                      )}
                      {snap.pinned && <span className="lt-backup-pin">{tr("已锁定", "Pinned")}</span>}
                    </div>
                    <div className="lt-backup-body">
                      <span>{snapshotReason(snap)}</span>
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
                        icon={snap.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                        onClick={() => handleTogglePin(snap)}
                        aria-label={snap.pinned ? tr("取消锁定备份", "Unpin backup") : tr("锁定备份", "Pin backup")}
                        title={
                          snap.pinned
                            ? tr("取消锁定，允许清理或删除", "Unpin to allow cleanup or deletion")
                            : tr("锁定备份，防止清理或误删", "Pin to prevent cleanup or deletion")
                        }
                      />
                      {snap.pinned ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled
                          icon={<Trash2 size={14} />}
                          aria-label={tr("已锁定不可删除", "Pinned backup cannot be deleted")}
                          title={tr("已锁定的备份不可删除，请先取消锁定", "Unpin first before deleting")}
                        />
                      ) : (
                        <ConfirmPopover
                          message={tr(`删除 ${time} 的备份？此操作不可撤销。`, `Delete the ${time} backup? This cannot be undone.`)}
                          confirmLabel={tr("删除", "Delete")}
                          onConfirm={() => handleDeleteSnapshot(snap)}
                        >
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={loading || rowBusy}
                            icon={<Trash2 size={14} />}
                            aria-label={tr("删除备份", "Delete backup")}
                            title={tr("删除此备份", "Delete backup")}
                          />
                        </ConfirmPopover>
                      )}
                      <Button size="sm" variant={snap.id.startsWith("install-") ? "soft" : "secondary"} icon={<RotateCcw size={13} />}
                        title={tr(`与 ${time} 的备份对比，再选择要还原的项目`, `Compare with the ${time} backup and choose what to restore`)}
                        disabled={loading || rowBusy || snap.entry_count === 0} onClick={() => openSnapshot(snap)}>
                        {snap.id.startsWith("install-") ? tr("查看变化…", "See changes…") : tr("对比并还原…", "Compare & restore…")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : audit.length === 0 ? (
        <div className="das-empty">
          <div className="das-empty-title">{loading ? tr("正在读取…", "Loading…") : tr("暂无变更日志", "No changes logged")}</div>
          {!loading && <div className="das-empty-desc">
            {tr("默认应用更改或与配置不一致时会留下记录。", "Changes and differences from your profile appear here.")}
          </div>}
        </div>
      ) : (
        <>
          {culpritStats.length > 0 && (
            <button type="button" className="lt-app-stats-toggle" aria-expanded={showStats}
              aria-label={tr("按应用查看", "View by app")}
              onClick={() => setShowStats((shown) => !shown)}>
              <span>{tr("按应用查看", "View by app")}</span>
              <span className="das-tabular">
                {tr(`${culpritStats.length} 款应用 · ${totalTamperEvents} 次变更 · 自动改回 ${totalAutoRestored} 次`,
                  `${culpritStats.length} ${culpritStats.length === 1 ? "app" : "apps"} · ${totalTamperEvents} ${totalTamperEvents === 1 ? "change" : "changes"} · ${totalAutoRestored} auto-restored`)}
              </span>
              {showStats ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
          )}
          {showStats && culpritStats.length > 0 && (
            <div className="lt-culprit-box">
              <div className="lt-culprit-list">
                {visibleCulprits.map((stat) => {
                  const selected = filterApp === stat.appName;
                  const pct = (stat.count / maxCulpritCount) * 100;
                  return (
                    <button
                      key={stat.appName}
                      type="button"
                      className={`lt-culprit-row${selected ? " active" : ""}`}
                      aria-pressed={selected}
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
          )}

          <div className="lt-audit-list">
            {(filterApp || filterTarget) && (
              <div className="lt-audit-section-head">
                <span>{filterApp || filterTarget}</span>
                <span className="das-tabular">{filteredAudit.length} / {audit.length}</span>
                <button type="button" className="lt-culprit-reset"
                  onClick={() => { setFilterApp(null); setFilterTarget(null); }}>
                  {tr("查看全部", "Show all")}
                </button>
              </div>
            )}
            {groups.map((group) => {
              const rows = group.map((ev) => (
                <div key={ev.id} className="lt-sheet-row lt-audit-item">
                  <div className="lt-audit-top">
                    <div className="lt-audit-left">
                      {ev.kind === "drifted" || ev.kind === "auto_restored" ? (
                        <button type="button" className="lt-audit-ext lt-target-filter"
                          title={tr(`只看 ${ev.target}`, `Filter by ${ev.target}`)}
                          aria-pressed={filterTarget === ev.target}
                          onClick={() => { setFilterApp(null); setFilterTarget(filterTarget === ev.target ? null : ev.target); }}>
                          {ev.target}
                        </button>
                      ) : <span className="lt-audit-ext" title={ev.target}>{ev.target}</span>}
                      <AuditKind kind={ev.kind} />
                    </div>
                    <time className="das-tabular" dateTime={ev.timestamp}>{fmtTime(ev.timestamp)}</time>
                  </div>

                  {ev.expected_app && ev.actual_app ? (
                    <div className="lt-audit-diff">
                      <span><small>{tr("检测到", "Detected")}</small>{ev.actual_app}</span>
                      <span>
                        <small>{ev.kind === "auto_restored" ? tr("已改回", "Restored") : tr("配置为", "Saved")}</small>
                        {ev.expected_app}
                      </span>
                    </div>
                  ) : (
                    <span className="lt-audit-detail">{ev.detail}</span>
                  )}

                  {(ev.kind === "drifted" || ev.kind === "auto_restored") && <AuditEvidence event={ev} />}
                </div>
              ));
              if (group.length === 1) return rows[0];
              return <AuditGroup key={group[0].id} events={group} latest={latestByTarget}
                time={fmtTime(group[0].timestamp)} activeProfile={activeProfile} diffMap={diffMap}
                onChanged={onRollbackDone}>{rows}</AuditGroup>;
            })}
          </div>
        </>
      )}
      {source && open && <HistoryRestoreModal
        key={source.path} source={source} stateVersion={stateVersion}
        guardedProfile={source.kind === "snapshot" ? guardedProfile : null}
        onClose={() => setSource(null)} onChanged={() => {
          for (const change of recent) if (change.kind === "snapshot" && change.path === source.path) forget(change);
          onRollbackDone();
        }}
      />}
    </Sheet>
  );
}
