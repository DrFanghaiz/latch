import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  History,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import { AuditEvidence } from "./AuditEvidence";
import { HistoryRestoreModal, type HistorySource } from "./HistoryRestoreModal";
import { useI18n } from "../i18n";
import type { AssocProfile, AuditEvent, CleanupBackupMeta, SnapshotMeta } from "../types";
import { Button, ConfirmPopover, SegmentedControl, Sheet, toast } from "./ui";

interface RecordsSheetProps {
  open: boolean;
  guardedProfile: AssocProfile | null;
  stateVersion: number;
  onClose: () => void;
  onRollbackDone: () => void;
}

type RecordTab = "snapshots" | "cleanup" | "audit";

interface CulpritStat {
  appName: string;
  count: number;
  autoRestoredCount: number;
  targets: string[];
  latestTimestamp: string;
}

function formatLocalTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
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
  guardedProfile,
  stateVersion,
  onClose,
  onRollbackDone,
}: RecordsSheetProps) {
  const { tr } = useI18n();
  const [tab, setTab] = useState<RecordTab>("snapshots");
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [source, setSource] = useState<HistorySource | null>(null);
  const [cleanups, setCleanups] = useState<CleanupBackupMeta[]>([]);
  const [filterTarget, setFilterTarget] = useState<string | null>(null);
  const [expandedSnapId, setExpandedSnapId] = useState<string | null>(null);
  const [filterApp, setFilterApp] = useState<string | null>(null);
  const [showAllCulprits, setShowAllCulprits] = useState(false);

  const request = useRef(0);
  const [loadErrors, setLoadErrors] = useState<Partial<Record<RecordTab, string>>>({});
  const loadAll = async () => {
    const id = ++request.current;
    setLoading(true);
    const [snaps, logs, cleanup] = await Promise.allSettled([
      api.listSnapshots(),
      api.getAuditLog(),
      tab === "cleanup" ? api.listCleanupHistory() : null,
    ]);
    if (request.current !== id) return;
    const errors: Partial<Record<RecordTab, string>> = {};
    if (snaps.status === "rejected") errors.snapshots = String(snaps.reason);
    if (logs.status === "rejected") errors.audit = String(logs.reason);
    setSnapshots(snaps.status === "fulfilled" ? snaps.value : []);
    setAudit(logs.status === "fulfilled" ? logs.value : []);
    if (cleanup.status === "rejected") errors.cleanup = String(cleanup.reason);
    else if (cleanup.value) setCleanups(cleanup.value);
    setLoadErrors(errors);
    setLoading(false);
  };

  useEffect(() => {
    if (open) void loadAll();
    else setSource(null);
    return () => { request.current += 1; };
  }, [open, stateVersion, tab === "cleanup"]);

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

  const maxCulpritCount = culpritStats[0]?.count ?? 1;
  const visibleCulprits = showAllCulprits ? culpritStats : culpritStats.slice(0, 4);

  return (
    <Sheet
      open={open}
      wide
      onClose={onClose}
      title={
        <>
          <History size={16} color="var(--text-secondary)" />
          <span>{tr("历史与日志", "History & Logs")}</span>
        </>
      }
    >
      <div
        className="lt-record-toolbar"
      >
        <SegmentedControl<RecordTab>
          value={tab}
          ariaLabel={tr("记录分类", "Record tabs")}
          onChange={setTab}
          options={[
            { value: "snapshots", label: tr("历史备份", "Snapshots"), count: snapshots.length },
            { value: "cleanup", label: tr("清理备份", "Cleanup") },
            { value: "audit", label: tr("变更日志", "Log"), count: audit.length },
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
            onClick={loadAll}
            title={tr("刷新", "Refresh")}
            aria-label={tr("刷新", "Refresh")}
          />
        </div>
      </div>

      {loadErrors[tab] ? (
        <div className="das-card das-empty" role="alert">
          <div className="das-empty-title">{tr("读取失败，请刷新重试", "Could not load records. Refresh to retry.")}</div>
          <div className="das-empty-desc">{loadErrors[tab]}</div>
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
                  <span className="das-mono">{formatLocalTime(record.created_at)}</span>
                </div>
                {record.labels.length > 0 && <span className="das-app-sub">{record.labels.join(" · ")}</span>}
                {record.unavailable_reason && <div className="lt-review-note">{record.unavailable_reason}</div>}
              </div>
              {!record.unavailable_reason && <Button size="sm" disabled={loading} icon={<RotateCcw size={12} />}
                onClick={() => setSource({ kind: "cleanup", path: record.path, time: formatLocalTime(record.created_at) })}>
                {tr("撤销清理", "Undo cleanup")}
              </Button>}
            </div>
          ))}
        </div>
      ) : tab === "snapshots" ? (
        snapshots.length === 0 ? (
          <div className="das-card">
            <div className="das-empty">
              <div className="das-empty-icon">
                <History size={18} />
              </div>
              <div className="das-empty-title">{tr("暂无默认应用备份", "No default app backups")}</div>
              <div className="das-empty-desc">
                {tr("在 Latch 中更改默认应用后，可在这里找回更改前的打开方式。", "Find previous defaults here after changing them in Latch.")}
              </div>
            </div>
          </div>
        ) : (
          <div className="das-card">
            {snapshots.map((snap) => {
              const entries = snap.entries ?? [];
              const expanded = expandedSnapId === snap.id;
              const visibleEntries = expanded ? entries : entries.slice(0, 4);
              return (
                <div key={snap.id} className="lt-sheet-row">
                  <div className="das-app-info" style={{ gap: 4, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="das-app-name" title={snap.source_profile_name}>{snap.source_profile_name}</span>
                      <span
                        className="das-mono das-tabular"
                        style={{ fontSize: 11.5, color: "var(--text-muted)", flexShrink: 0 }}
                      >
                        {formatLocalTime(snap.created_at)}
                      </span>
                    </div>
                    <span className="das-app-sub">{snap.reason === `Pre-apply backup for profile '${snap.source_profile_name}'`
                      ? tr("按此配置更改之前的默认应用", "Defaults before applying this profile") : snap.reason}</span>
                    {visibleEntries.length > 0 && (
                      <div className="lt-snap-chips">
                        {visibleEntries.map((e) => (
                          <span key={e.target} className="lt-snap-chip">
                            <span className="lt-snap-chip-ext">{e.target}</span>
                            <span>{e.display_name ?? e.prog_id ?? tr("未设置", "Not set")}</span>
                          </span>
                        ))}
                        {entries.length > 4 && (
                          <button
                            type="button"
                            className="lt-link-toggle"
                            style={{ color: "var(--accent-text)", fontSize: 11.5 }}
                            onClick={() => setExpandedSnapId(expanded ? null : snap.id)}
                          >
                            {expanded ? (
                              <>
                                {tr("收起", "Show less")} <ChevronUp size={12} />
                              </>
                            ) : (
                              <>
                                {tr(`其余 ${entries.length - 4} 项`, `${entries.length - 4} more`)} <ChevronDown size={12} />
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <Button
                    size="sm" variant="secondary" icon={<RotateCcw size={12} />}
                    disabled={loading || snap.entry_count === 0}
                    onClick={() => setSource({ kind: "snapshot", path: snap.path, time: formatLocalTime(snap.created_at) })}
                  >
                    {tr("对比并还原…", "Compare & restore…")}
                  </Button>
                </div>
              );
            })}
          </div>
        )
      ) : audit.length === 0 ? (
        <div className="das-card">
          <div className="das-empty">
            <div className="das-empty-icon">
              <History size={18} />
            </div>
            <div className="das-empty-title">{tr("暂无变更日志", "No changes logged")}</div>
            <div className="das-empty-desc">
              {tr("这里会显示检测到的差异和更改默认应用的记录。", "Detected differences and changes to defaults appear here.")}
            </div>
          </div>
        </div>
      ) : (
        <>
          {culpritStats.length > 0 && (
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
                  {filterApp && (
                    <button
                      type="button"
                      className="lt-culprit-reset"
                      onClick={() => setFilterApp(null)}
                    >
                      {tr("查看全部", "Show all")}
                    </button>
                  )}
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
                      {formatLocalTime(ev.timestamp)}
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
