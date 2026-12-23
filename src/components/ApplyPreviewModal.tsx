import { useEffect, useMemo, useState } from "react";
import { ArrowRight, RotateCcw } from "lucide-react";
import { useI18n } from "../i18n";
import type { DiffItem } from "../types";
import { Button, Modal } from "./ui";

interface ApplyPreviewModalProps {
  open: boolean;
  profileName: string;
  items: DiffItem[];
  applying: boolean;
  onClose: () => void;
  onConfirm: (selectedTargets: string[]) => void;
}

export function ApplyPreviewModal({
  open,
  profileName,
  items,
  applying,
  onClose,
  onConfirm,
}: ApplyPreviewModalProps) {
  const { tr } = useI18n();
  const restorable = useMemo(
    () => items.filter((i) => i.status === "drifted" || i.status === "unset"),
    [items]
  );

  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (open) {
      setSelected(new Set(restorable.map((i) => i.target)));
    }
  }, [open, restorable]);

  const directCount = restorable.filter((i) => !i.likely_ucpd_protected).length;
  const hasUcpd = restorable.some((i) => i.likely_ucpd_protected);

  const toggle = (target: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(target)) next.delete(target);
      else next.add(target);
      return next;
    });
  };

  return (
    <Modal
      open={open}
      wide
      onClose={() => !applying && onClose()}
      title={tr(`确认恢复至「${profileName}」`, `Restore "${profileName}"`)}
      footer={
        <>
          <Button variant="ghost" disabled={applying} onClick={onClose}>
            {tr("取消", "Cancel")}
          </Button>
          <Button
            variant="primary"
            loading={applying}
            disabled={selected.size === 0}
            icon={<RotateCcw size={13} />}
            onClick={() => onConfirm(Array.from(selected))}
          >
            {tr(`确认恢复所选 (${selected.size})`, `Restore selected (${selected.size})`)}
          </Button>
        </>
      }
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
          {tr("恢复前自动备份，未勾选项保持不变。", "Snapshot created before restore. Unchecked items stay as-is.")}
        </span>
        <div style={{ display: "inline-flex", gap: 4 }}>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              setSelected(
                selected.size === restorable.length
                  ? new Set()
                  : new Set(restorable.map((i) => i.target))
              )
            }
          >
            {selected.size === restorable.length
              ? tr("取消全选", "Clear all")
              : tr(`全选 (${restorable.length})`, `Select all (${restorable.length})`)}
          </Button>
          {hasUcpd && directCount > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setSelected(
                  new Set(
                    restorable
                      .filter((i) => !i.likely_ucpd_protected)
                      .map((i) => i.target)
                  )
                )
              }
            >
              {tr(`仅选可直写 (${directCount})`, `Direct only (${directCount})`)}
            </Button>
          )}
        </div>
      </div>

      <div className="lt-preview-list">
        {restorable.map((item) => {
          const checked = selected.has(item.target);
          return (
            <label key={item.target} className="lt-preview-row">
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggle(item.target)}
              />
              <span className="lt-preview-ext">{item.target}</span>
              <span className="lt-preview-diff">
                <span
                  className="lt-preview-old"
                  title={item.status === "unset" ? "未设置" : item.actual_display_name ?? "未知"}
                >
                  {item.status === "unset" ? "未设置" : item.actual_display_name ?? "未知"}
                </span>
                <ArrowRight size={12} color="var(--text-muted)" />
                <span className="lt-preview-new" title={item.expected_display_name}>
                  {item.expected_display_name}
                </span>
              </span>
              {item.likely_ucpd_protected ? (
                <span className="lt-stage-note">{tr("需系统确认", "Windows Settings")}</span>
              ) : (
                <span />
              )}
            </label>
          );
        })}
      </div>
    </Modal>
  );
}
