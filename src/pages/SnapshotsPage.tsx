import { useEffect, useState } from "react";
import { History, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { api } from "../api";
import type { AuditEvent, SnapshotMeta } from "../types";
import {
  Button,
  ConfirmPopover,
  SegmentedControl,
  toast,
} from "../components/ui";

interface SnapshotsPageProps {
  onRollbackDone: () => void;
}

type RecordTab = "snapshots" | "audit";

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

function auditKindBadge(kind: string) {
  switch (kind) {
    case "drifted":
      return <span className="das-pill danger">检测到变更</span>;
    case "auto_restored":
      return <span className="das-pill success">自动恢复</span>;
    case "batch_restore":
      return <span className="das-pill success">批量恢复</span>;
    case "manual_apply":
      return <span className="das-pill neutral">手动切换</span>;
    case "rollback":
      return <span className="das-pill warning">还原快照</span>;
    default:
      return <span className="das-pill neutral">{kind}</span>;
  }
}

export function SnapshotsPage({ onRollbackDone }: SnapshotsPageProps) {
  const [tab, setTab] = useState<RecordTab>("snapshots");
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [rollingBack, setRollingBack] = useState<string | null>(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [snaps, logs] = await Promise.all([api.listSnapshots(), api.getAuditLog()]);
      setSnapshots(snaps);
      setAudit(logs);
    } catch (err) {
      toast.error(`加载失败：${String(err)}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleRollback = async (snap: SnapshotMeta) => {
    setRollingBack(snap.id);
    try {
      const rep = await api.rollbackSnapshot(snap.path);
      toast.success(`已还原 ${rep.applied_count} 项`);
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
      toast.success("已清空日志");
    } catch (err) {
      toast.error(`清空失败：${String(err)}`);
    }
  };

  return (
    <>
      <header className="das-header">
        <div className="das-header-inner">
          <div className="das-header-left">
            <h1 className="das-page-title">记录</h1>
            <SegmentedControl<RecordTab>
              value={tab}
              ariaLabel="记录分类"
              onChange={setTab}
              options={[
                { value: "snapshots", label: "还原点", count: snapshots.length },
                { value: "audit", label: "守护日志", count: audit.length },
              ]}
            />
          </div>
          <div className="das-header-actions">
            {tab === "audit" && audit.length > 0 && (
              <ConfirmPopover
                message="确定清空全部守护日志？"
                confirmLabel="清空"
                onConfirm={handleClearAudit}
              >
                <Button variant="secondary" icon={<Trash2 size={14} />}>
                  清空
                </Button>
              </ConfirmPopover>
            )}
            <Button
              variant="secondary"
              icon={<RefreshCw size={14} className={loading ? "das-spin" : ""} />}
              onClick={loadAll}
              title="刷新"
              aria-label="刷新"
            />
          </div>
        </div>
      </header>

      <div className="das-scroll">
        <div className="das-stack">
          {tab === "snapshots" ? (
            <div className="das-card">
              <div className="das-list-head das-grid-snapshots">
                <span>时间</span>
                <span>说明</span>
                <span style={{ textAlign: "right" }}>项数</span>
                <span style={{ textAlign: "right" }}>操作</span>
              </div>

              {snapshots.length === 0 ? (
                <div className="das-empty">
                  <div className="das-empty-icon">
                    <History size={20} />
                  </div>
                  <div className="das-empty-title">暂无还原点</div>
                  <div className="das-empty-desc">
                    切换或恢复默认应用前会自动保存修改前状态。
                  </div>
                </div>
              ) : (
                snapshots.map((snap) => (
                  <div key={snap.id} className="das-list-row das-grid-snapshots">
                    <span className="das-mono das-tabular" style={{ color: "var(--text-secondary)" }}>
                      {formatLocalTime(snap.created_at)}
                    </span>
                    <div className="das-app-info">
                      <span className="das-app-name">{snap.source_profile_name}</span>
                      <span className="das-app-sub">{snap.reason}</span>
                    </div>
                    <span
                      className="das-tabular"
                      style={{ textAlign: "right", fontSize: 12.5, color: "var(--text-secondary)" }}
                    >
                      {snap.entry_count} 项
                    </span>
                    <div className="das-row-ops" style={{ minWidth: 74 }}>
                      <ConfirmPopover
                        message={`还原这 ${snap.entry_count} 项到修改前的状态？`}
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
                          还原
                        </Button>
                      </ConfirmPopover>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="das-card">
              <div className="das-list-head das-grid-audit">
                <span>时间</span>
                <span>事件</span>
                <span>类型</span>
                <span>详情</span>
              </div>

              {audit.length === 0 ? (
                <div className="das-empty">
                  <div className="das-empty-icon">
                    <History size={20} />
                  </div>
                  <div className="das-empty-title">暂无日志</div>
                  <div className="das-empty-desc">
                    开启守护后，检测到的变更与恢复会显示在这里。
                  </div>
                </div>
              ) : (
                audit.map((ev) => (
                  <div key={ev.id} className="das-list-row das-grid-audit">
                    <span className="das-mono das-tabular" style={{ color: "var(--text-secondary)" }}>
                      {formatLocalTime(ev.timestamp)}
                    </span>
                    <div>{auditKindBadge(ev.kind)}</div>
                    <div>
                      <span className="das-ext">{ev.target}</span>
                    </div>
                    <span style={{ fontSize: 13, color: "var(--text-primary)" }}>{ev.detail}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
