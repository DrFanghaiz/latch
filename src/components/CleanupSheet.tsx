import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, RefreshCw, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { api } from "../api";
import { HistoryRestoreModal } from "./HistoryRestoreModal";
import { useI18n } from "../i18n";
import type { StaleEntryKind, StaleOpenWithItem } from "../types";
import { Button, ConfirmPopover, Sheet, toast } from "./ui";

interface CleanupSheetProps {
  open: boolean;
  stateVersion: number;
  onClose: () => void;
  onCleaned: () => void;
}

export function CleanupSheet({ open, stateVersion, onClose, onCleaned }: CleanupSheetProps) {
  const { tr } = useI18n();
  const [items, setItems] = useState<StaleOpenWithItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const scanId = useRef(0);
  const [cleaning, setCleaning] = useState(false);
  const [latest, setLatest] = useState<{ path: string; count: number } | null>(null);
  const [showUndo, setShowUndo] = useState(false);

  const kindLabel = (kind: StaleEntryKind) => {
    switch (kind) {
      case "file_ext_open_with":
        return tr("打开方式", "Open With");
      case "classes_open_with":
        return tr("格式关联", "File association");
      case "user_application":
        return tr("应用记录", "App entry");
    }
  };

  const scan = async () => {
    const id = ++scanId.current;
    setScanning(true);
    setItems([]);
    setSelectedIds(new Set());
    setScanError(null);
    try {
      const list = await api.scanStaleOpenWith();
      if (id !== scanId.current) return;
      setItems(list);
      setSelectedIds(new Set(list.map((i) => i.id)));
    } catch (err) {
      if (id === scanId.current) setScanError(String(err));
    } finally {
      if (id === scanId.current) setScanning(false);
    }
  };

  useEffect(() => {
    if (open) {
      setLatest(null);
      setShowUndo(false);
      void scan();
    }
    return () => { scanId.current += 1; };
  }, [open]);

  const targetCount = useMemo(
    () => new Set(items.map((i) => i.target)).size,
    [items]
  );

  const selectedItems = useMemo(
    () => items.filter((i) => selectedIds.has(i.id)),
    [items, selectedIds]
  );

  const allSelected = items.length > 0 && selectedIds.size === items.length;

  const toggle = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleClean = async () => {
    if (scanning || cleaning || selectedItems.length === 0) return;
    setCleaning(true);
    try {
      const rep = await api.cleanStaleOpenWith(selectedItems);
      setLatest(rep.undo_available && rep.backup_path
        ? { path: rep.backup_path, count: rep.removed_count } : null);
      if (rep.removed_count && !rep.undo_available) {
        toast.warning(tr(`已清理 ${rep.removed_count} 项。`, `Cleaned ${rep.removed_count}. `) + rep.errors[0]);
      } else if (rep.removed_count > 0 && rep.failed_count === 0) {
        toast.success(
          tr(
            `已清理 ${rep.removed_count} 条记录，可在「历史」中撤销`,
            `Cleaned ${rep.removed_count} stale entries with backup`
          )
        );
      } else if (rep.removed_count > 0) {
        toast.warning(
          tr(
            `已清理 ${rep.removed_count} 项，${rep.failed_count} 项跳过`,
            `Cleaned ${rep.removed_count}, ${rep.failed_count} skipped`
          )
        );
      } else {
        toast.error(rep.errors[0] ?? tr("未成功清理所选项", "Failed to clean selected items"));
      }
      onCleaned();
      await scan();
    } catch (err) {
      toast.error(tr(`清理失败：${String(err)}`, `Cleanup failed: ${String(err)}`));
    } finally {
      setCleaning(false);
    }
  };

  return (
    <Sheet
      open={open}
      wide
      onClose={() => !cleaning && onClose()}
      title={
        <>
          <Sparkles size={16} color="var(--text-secondary)" />
          <span>{tr("清理失效的打开方式", "Clean up Open with entries")}</span>
        </>
      }
      footer={
        <>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {tr("清理前自动备份，可在「历史」中撤销", "Backed up first · Undo in History")}
          </span>
          <div style={{ display: "inline-flex", gap: 6 }}>
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw size={12} className={scanning ? "das-spin" : ""} />}
              disabled={scanning || cleaning}
              onClick={scan}
            >
              {tr("重新扫描", "Rescan")}
            </Button>
            {selectedItems.length > 0 && (
              <ConfirmPopover
                message={tr(
                  `移除所选 ${selectedItems.length} 条失效的打开方式记录？不会删除程序文件。`,
                  `Remove ${selectedItems.length} stale entries? Program files will be kept.`
                )}
                confirmLabel={tr("确认清理", "Clean")}
                onConfirm={handleClean}
              >
                <Button
                  size="sm"
                  variant="primary"
                  loading={cleaning}
                  icon={<Trash2 size={12} />}
                >
                  {tr(`清理所选 (${selectedItems.length})`, `Clean selected (${selectedItems.length})`)}
                </Button>
              </ConfirmPopover>
            )}
          </div>
        </>
      }
    >
      {latest && (
        <div className="lt-undo-strip">
          <span>{tr(`最近清理了 ${latest.count} 项`, `${latest.count} entries removed`)}</span>
          <Button size="sm" variant="soft" icon={<RotateCcw size={12} />} disabled={cleaning}
            onClick={() => setShowUndo(true)}>
            {tr("撤销本次清理", "Undo last cleanup")}
          </Button>
        </div>
      )}
      {latest && showUndo && open && (
        <HistoryRestoreModal
          source={{ kind: "cleanup", path: latest.path }} stateVersion={stateVersion}
          onClose={() => setShowUndo(false)}
          onChanged={() => { onCleaned(); void scan(); }}
        />
      )}
      <div className="lt-metric-strip">
        <div className="lt-metric-cell">
          <span className="lt-metric-label">{tr("失效记录", "Stale entries")}</span>
          <span className="lt-metric-val-row">
            <span
              className={`lt-metric-num ${items.length > 0 ? "alert" : "accent"} das-tabular`}
            >
              {items.length}
            </span>
            <span className="lt-metric-unit">{tr("项", "")}</span>
          </span>
        </div>
        <div className="lt-metric-cell">
          <span className="lt-metric-label">{tr("涉及项目", "Targets")}</span>
          <span className="lt-metric-val-row">
            <span className="lt-metric-num das-tabular">{targetCount}</span>
            <span className="lt-metric-unit">{tr("个", "")}</span>
          </span>
        </div>
        <div className="lt-metric-cell">
          <span className="lt-metric-label">{tr("扫描范围", "Scope")}</span>
          <span className="lt-metric-val-row">
            <span className="lt-metric-num" style={{ fontSize: 14 }}>
              {tr("当前用户", "Current user")}
            </span>
          </span>
        </div>
      </div>

      {scanning ? (
        <div className="das-card">
          {[0, 1, 2].map((i) => (
            <div key={i} className="das-skeleton-row">
              <div className="das-skel" style={{ width: 52, height: 20 }} />
              <div className="das-skel" style={{ width: "58%", height: 14 }} />
            </div>
          ))}
        </div>
      ) : scanError !== null ? (
        <div className="das-card das-empty" role="alert">
          <div className="das-empty-title">{tr("扫描失败，请重新扫描", "Scan failed. Please rescan.")}</div>
          <div className="das-empty-desc">{scanError}</div>
        </div>
      ) : items.length === 0 ? (
        <div className="das-card">
          <div className="das-empty">
            <div className="das-empty-icon">
              <CheckCircle2 size={18} color="var(--ok)" />
            </div>
            <div className="das-empty-title">
              {tr("未发现失效的打开方式", "No stale Open with entries found")}
            </div>
            <div className="das-empty-desc">
              {tr(
                "仅检查当前用户的本地程序，跳过未连接的驱动器和网络路径。",
                "Only local programs for this user were checked. Disconnected drives and network paths were skipped."
              )}
            </div>
          </div>
        </div>
      ) : (
        <div>
          <div className="lt-audit-section-head">
            <span className="das-section-label" style={{ marginBottom: 0 }}>
              {tr("找不到程序文件的记录", "Entries with missing program files")}
            </span>
            <button
              type="button"
              className="lt-link-toggle"
              style={{ color: "var(--accent-text)" }}
              onClick={() =>
                setSelectedIds(allSelected ? new Set() : new Set(items.map((i) => i.id)))
              }
            >
              {allSelected ? tr("取消全选", "Clear all") : tr("全选", "Select all")}
            </button>
          </div>

          <div className="das-card">
            {items.map((item) => {
              const checked = selectedIds.has(item.id);
              return (
                <label
                  key={item.id}
                  className="lt-sheet-row"
                  style={{ cursor: "pointer", alignItems: "flex-start" }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(item.id)}
                    style={{ margin: "3px 0 0", accentColor: "var(--accent)", flexShrink: 0 }}
                  />
                  <div className="das-app-info" style={{ gap: 3, flex: 1 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 7,
                        flexWrap: "wrap",
                      }}
                    >
                      <span className="lt-audit-ext">{item.target}</span>
                      <span className="das-app-name" style={{ fontSize: 12.5 }}>
                        {item.display_name}
                      </span>
                      <span className="das-pill neutral">{kindLabel(item.kind)}</span>
                    </div>
                    <span
                      className="das-app-sub das-mono"
                      title={item.missing_path ?? item.registry_path}
                    >
                      {item.missing_path
                        ? tr(`文件缺失：${item.missing_path}`, `Missing: ${item.missing_path}`)
                        : tr("已移除的便携程序残留", "Orphaned portable entry")}
                    </span>
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </Sheet>
  );
}
