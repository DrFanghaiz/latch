import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { StaleEntryKind, StaleOpenWithItem } from "../types";
import { Button, ConfirmPopover, Sheet, toast } from "./ui";

interface CleanupSheetProps {
  open: boolean;
  onClose: () => void;
  onCleaned: () => void;
}

export function CleanupSheet({ open, onClose, onCleaned }: CleanupSheetProps) {
  const { tr } = useI18n();
  const [items, setItems] = useState<StaleOpenWithItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const kindLabel = (kind: StaleEntryKind) => {
    switch (kind) {
      case "file_ext_open_with":
        return tr("打开方式", "Open With");
      case "classes_open_with":
        return tr("扩展名注册", "Extension Class");
      case "user_application":
        return tr("应用残留", "App Entry");
    }
  };

  const scan = async () => {
    setScanning(true);
    try {
      const list = await api.scanStaleOpenWith();
      setItems(list);
      setSelectedIds(new Set(list.map((i) => i.id)));
    } catch (err) {
      toast.error(tr(`扫描失败：${String(err)}`, `Scan failed: ${String(err)}`));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (open) {
      void scan();
    }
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
    if (selectedItems.length === 0) return;
    setCleaning(true);
    try {
      const rep = await api.cleanStaleOpenWith(selectedItems);
      if (rep.removed_count > 0 && rep.failed_count === 0) {
        toast.success(
          tr(
            `已清理 ${rep.removed_count} 项残留并自动备份`,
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
        toast.error(tr("未成功清理所选项", "Failed to clean selected items"));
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
      onClose={onClose}
      title={
        <>
          <Sparkles size={16} color="var(--text-secondary)" />
          <span>{tr("失效打开方式清理", "Stale Open-With Cleanup")}</span>
        </>
      }
      footer={
        <>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {tr("仅限当前用户 · 清理前自动备份", "User-scope only · Auto-backup before delete")}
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
                  `清理所选 ${selectedItems.length} 项失效残留？（不影响当前默认软件）`,
                  `Remove ${selectedItems.length} stale entries? Active defaults stay untouched.`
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
      <div className="lt-metric-strip">
        <div className="lt-metric-cell">
          <span className="lt-metric-label">{tr("失效残留", "Stale entries")}</span>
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
            <span className="lt-metric-num das-mono" style={{ fontSize: 15 }}>
              HKCU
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
      ) : items.length === 0 ? (
        <div className="das-card">
          <div className="das-empty">
            <div className="das-empty-icon">
              <CheckCircle2 size={18} color="var(--ok)" />
            </div>
            <div className="das-empty-title">
              {tr("未发现失效打开方式残留", "No stale Open-With entries found")}
            </div>
            <div className="das-empty-desc">
              {tr(
                "当前用户的右键「打开方式」候选程序路径均有效，跳过未挂载移动盘与网络路径。",
                "All per-user Open-With executable paths are valid. Unplugged drives and network paths are safely skipped."
              )}
            </div>
          </div>
        </div>
      ) : (
        <div>
          <div className="lt-audit-section-head">
            <span className="das-section-label" style={{ marginBottom: 0 }}>
              {tr("已失效候选程序", "Missing executable entries")}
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
