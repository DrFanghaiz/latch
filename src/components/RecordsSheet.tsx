import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  History,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AuditEvent, SnapshotMeta } from "../types";
import { Button, ConfirmPopover, SegmentedControl, Sheet, toast } from "./ui";

interface RecordsSheetProps {
  open: boolean;
  stateVersion: number;
  onClose: () => void;
  onRollbackDone: () => void;
}

type RecordTab = "snapshots" | "audit";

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
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function extractActualApp(ev: AuditEvent): string | null {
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

function auditKindBadge(kind: string) {
  switch (kind) {
    case "drifted":
      return <span className="das-pill danger">被修改</span>;
    case "auto_restored":
      return <span className="das-pill accent">自动恢复</span>;
    case "batch_restore":
      return <span className="das-pill accent">批量恢复</span>;
    case "manual_apply":
      return <span className="das-pill neutral">手动切换</span>;
    case "rollback":
      return <span className="das-pill warning">还原快照</span>;
    default:
      return <span className="das-pill neutral">{kind}</span>;
  }
}

export function RecordsSheet({
  open,
  stateVersion,
  onClose,
  onRollbackDone,
}: RecordsSheetProps) {
  const { tr } = useI18n();
  const [tab, setTab] = useState<RecordTab>("snapshots");
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [rollingBack, setRollingBack] = useState<string | null>(null);
  const [expandedSnapId, setExpandedSnapId] = useState<string | null>(null);
  const [filterApp, setFilterApp] = useState<string | null>(null);
  const [showAllCulprits, setShowAllCulprits] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [snaps, logs] = await Promise.all([api.listSnapshots(), api.getAuditLog()]);
      setSnapshots(snaps);
      setAudit(logs);
    } catch (err) {
      toast.error(`加载记录失败：${String(err)}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadAll();
    }
  }, [open, stateVersion]);

  const { culpritStats, totalTamperEvents, totalAutoRestored } = useMemo(() => {
    const map = new Map<string, CulpritStat>();
    let total = 0;
    let restored = 0;

    for (const ev of audit) {
      if (ev.kind !== "drifted" && ev.kind !== "auto_restored") continue;
      const appName = extractActualApp(ev);
      if (!appName) continue;
      total += 1;
      if (ev.kind === "auto_restored") restored += 1;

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
    if (!filterApp) return audit;
    return audit.filter((ev) => extractActualApp(ev) === filterApp);
  }, [audit, filterApp]);

  useEffect(() => {
    if (filterApp && !culpritStats.some((s) => s.appName === filterApp)) {
      setFilterApp(null);
    }
  }, [culpritStats, filterApp]);

  const handleRollback = async (snap: SnapshotMeta) => {
    setRollingBack(snap.id);
    try {
      const rep = await api.rollbackSnapshot(snap.path);
      if (rep.applied_count > 0 && rep.ucpd_protected_count === 0) {
        toast.success(`已还原 ${rep.applied_count} 项`);
      } else if (rep.ucpd_protected_count > 0) {
        toast.warning(
          `已还原 ${rep.applied_count} 项，另有 ${rep.ucpd_protected_count} 项受系统保护`
        );
      } else {
        toast.info("当前已与该还原点一致");
      }
      onRollbackDone();
      await loadAll();
    } catch (err) {
      toast.error(`还原失败：${String(err)}`);
    } finally {
      setRollingBack(null);
    }
  };

  const handleClearAudit = async () => {
    try {
      await api.clearAuditLog();
      setAudit([]);
      setFilterApp(null);
      toast.success("已清空变更日志");
    } catch (err) {
      toast.error(`清空失败：${String(err)}`);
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
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <SegmentedControl<RecordTab>
          value={tab}
          ariaLabel={tr("记录分类", "Record tabs")}
          onChange={setTab}
          options={[
            { value: "snapshots", label: tr("历史备份", "Snapshots"), count: snapshots.length },
            { value: "audit", label: tr("变更日志", "Audit Log"), count: audit.length },
          ]}
        />
        <div style={{ display: "flex", gap: 6 }}>
          {tab === "audit" && audit.length > 0 && (
            <ConfirmPopover
              message={tr("确定清空全部变更日志？", "Clear all audit log entries?")}
              confirmLabel={tr("清空", "Clear")}
              onConfirm={handleClearAudit}
            >
              <Button size="sm" variant="ghost" icon={<Trash2 size={13} />}>
                {tr("清空", "Clear")}
              </Button>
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

      {tab === "snapshots" ? (
        snapshots.length === 0 ? (
          <div className="das-card">
            <div className="das-empty">
              <div className="das-empty-icon">
                <History size={18} />
              </div>
              <div className="das-empty-title">暂无还原点</div>
              <div className="das-empty-desc">
                切换或恢复前会自动备份，可随时还原。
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
                      <span className="das-app-name">{snap.source_profile_name}</span>
                      <span
                        className="das-mono das-tabular"
                        style={{ fontSize: 11.5, color: "var(--text-muted)" }}
                      >
                        {formatLocalTime(snap.created_at)}
                      </span>
                    </div>
                    <span className="das-app-sub">{snap.reason}</span>
                    {visibleEntries.length > 0 && (
                      <div className="lt-snap-chips">
                        {visibleEntries.map((e) => (
                          <span key={e.target} className="lt-snap-chip">
                            <span className="lt-snap-chip-ext">{e.target}</span>
                            <span>{e.display_name ?? "未设置"}</span>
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
                                收起 <ChevronUp size={12} />
                              </>
                            ) : (
                              <>
                                其余 {entries.length - 4} 项 <ChevronDown size={12} />
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <ConfirmPopover
                    message={`将这 ${snap.entry_count} 项还原到修改前状态？`}
                    confirmLabel="还原"
                    danger={false}
                    onConfirm={() => handleRollback(snap)}
                  >
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={rollingBack === snap.id}
                      icon={<RotateCcw size={12} />}
                    >
                      {tr("还原", "Restore")}
                    </Button>
                  </ConfirmPopover>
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
            <div className="das-empty-title">暂无变更日志</div>
            <div className="das-empty-desc">
              启用配置后，默认应用变更与恢复记录将显示在此。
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
                    <span className="lt-metric-num alert das-tabular">
                      {totalTamperEvents}
                    </span>
                    <span className="lt-metric-unit">{tr("次", "")}</span>
                  </span>
                </div>
                <div className="lt-metric-cell">
                  <span className="lt-metric-label">{tr("自动恢复", "Auto-restored")}</span>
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
                    <span className="lt-culprit-title">{tr("高频改写软件", "Top modifiers")}</span>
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
                        onClick={() => setFilterApp(selected ? null : stat.appName)}
                        title={`点击筛选「${stat.appName}」的相关记录`}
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
                            {stat.count} 次
                            {stat.autoRestoredCount > 0 && (
                              <span className="lt-culprit-auto">
                                · 自动恢复 {stat.autoRestoredCount}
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
                        收起榜单 <ChevronUp size={12} />
                      </>
                    ) : (
                      <>
                        展开其余 {culpritStats.length - 4} 款软件 <ChevronDown size={12} />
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
              <span className="das-tabular" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                {tr(`${filteredAudit.length} 条记录`, `${filteredAudit.length} events`)}
              </span>
            </div>

            <div className="das-card">
              {filteredAudit.map((ev) => (
                <div key={ev.id} className="lt-sheet-row lt-audit-item">
                  <div className="lt-audit-top">
                    <div className="lt-audit-left">
                      {auditKindBadge(ev.kind)}
                      <span className="lt-audit-ext">{ev.target}</span>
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
                      <span className="lt-audit-from">{ev.expected_app}</span>
                      <ArrowRight size={12} className="lt-audit-arrow" />
                      <span
                        className={`lt-audit-to${ev.kind === "drifted" ? " drifted" : ""}`}
                      >
                        {ev.actual_app}
                      </span>
                      {ev.kind === "auto_restored" && (
                        <span className="lt-audit-note">· 已自动恢复</span>
                      )}
                    </div>
                  ) : (
                    <span className="lt-audit-detail">{ev.detail}</span>
                  )}

                  {ev.source_clue && (
                    <div
                      className="lt-audit-clue"
                      title={ev.actual_executable ?? ev.source_clue}
                    >
                      <Activity size={11.5} />
                      <span>{ev.source_clue}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </Sheet>
  );
}
