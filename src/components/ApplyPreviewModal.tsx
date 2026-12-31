import { useLayoutEffect, useMemo, useState } from "react";
import { ArrowRight, BookmarkPlus, RotateCcw } from "lucide-react";
import { useI18n } from "../i18n";
import type { DiffItem } from "../types";
import { Button, Modal } from "./ui";

interface ApplyPreviewModalProps {
  open: boolean;
  profileName: string;
  items: DiffItem[];
  scopeLabel?: string;
  applying: boolean;
  saveCurrent?: boolean;
  onClose: () => void;
  onConfirm: (selectedTargets: string[]) => void;
}

export function ApplyPreviewModal({
  open,
  profileName,
  items,
  scopeLabel,
  applying,
  saveCurrent = false,
  onClose,
  onConfirm,
}: ApplyPreviewModalProps) {
  const { tr } = useI18n();
  const restorable = useMemo(
    () => items.filter((i) => i.status === "drifted" || i.status === "unset"),
    [items]
  );

  const [selected, setSelected] = useState<Map<string, DiffItem> | null>(null);

  useLayoutEffect(() => {
    // Commit the initial selection before the first frame becomes interactive.
    // A refresh can remove obsolete choices but must not opt in a new app or target.
    setSelected((prev) =>
      open
        ? new Map(restorable.filter((item) => !prev || isSelected(prev, item)).map((item) => [item.target, item]))
        : null
    );
  }, [open, restorable]);

  const selectedTargets = restorable.filter((item) => isSelected(selected, item)).map((item) => item.target);
  const directCount = restorable.filter((i) => !i.likely_ucpd_protected).length;
  const hasUcpd = !saveCurrent && restorable.some((i) => i.likely_ucpd_protected);

  const toggle = (item: DiffItem) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (isSelected(prev, item)) next.delete(item.target);
      else next.set(item.target, item);
      return next;
    });
  };

  return (
    <Modal
      open={open}
      wide
      onClose={() => !applying && onClose()}
      title={saveCurrent ? tr(`保留当前应用，更新「${profileName}」`, `Keep current apps in “${profileName}”`)
        : tr(`按「${profileName}」更改默认应用`, `Apply defaults from “${profileName}”`)}
      footer={
        <>
          <Button variant="ghost" disabled={applying} onClick={onClose}>
            {tr("取消", "Cancel")}
          </Button>
          <Button
            variant="primary"
            loading={applying}
            disabled={selectedTargets.length === 0}
            icon={saveCurrent ? <BookmarkPlus size={13} /> : <RotateCcw size={13} />}
            onClick={() => onConfirm(selectedTargets)}
          >
            {saveCurrent ? tr(`更新配置 (${selectedTargets.length})`, `Update profile (${selectedTargets.length})`)
              : tr(`按配置更改所选项 (${selectedTargets.length})`, `Apply to selected (${selectedTargets.length})`)}
          </Button>
        </>
      }
    >
      {scopeLabel && (
        <div className="lt-preview-scope">
          <span title={scopeLabel}>{scopeLabel}</span>
          <span>{tr(`已选 ${selectedTargets.length} / ${restorable.length} 项`, `${selectedTargets.length} of ${restorable.length} selected`)}</span>
        </div>
      )}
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
          {saveCurrent ? tr("配置中的应用 → 当前默认应用", "Saved app → Current app")
            : tr("当前默认应用 → 配置中的应用", "Current app → Saved app")}
        </span>
        <div style={{ display: "inline-flex", gap: 4 }}>
          <Button
            size="sm"
            variant="ghost"
            disabled={applying || restorable.length === 0}
            onClick={() =>
              setSelected(
                selectedTargets.length === restorable.length
                  ? new Map()
                  : new Map(restorable.map((item) => [item.target, item]))
              )
            }
          >
            {selectedTargets.length === restorable.length
              ? tr("取消全选", "Clear all")
              : tr(`全选 (${restorable.length})`, `Select all (${restorable.length})`)}
          </Button>
          {hasUcpd && directCount > 0 && (
            <Button
              size="sm"
              variant="ghost"
              disabled={applying}
              onClick={() =>
                setSelected(
                  new Map(
                    restorable
                      .filter((i) => !i.likely_ucpd_protected)
                      .map((i) => [i.target, i])
                  )
                )
              }
            >
              {tr(`仅选预计无需确认的项 (${directCount})`, `Likely no prompt (${directCount})`)}
            </Button>
          )}
        </div>
      </div>

      <div className="lt-preview-list">
        {restorable.length === 0 && (
          <div className="das-empty" style={{ padding: 16 }}>
            {tr("没有可按配置更改的格式", "No formats to apply")}
          </div>
        )}
        {restorable.map((item) => {
          const checked = isSelected(selected, item);
          const actual = item.status === "unset"
            ? tr("未设置", "Unset")
            : item.actual_display_name ?? item.actual_prog_id ?? tr("未知", "Unknown");
          const [from, to] = saveCurrent ? [item.expected_display_name, actual] : [actual, item.expected_display_name];
          return (
            <label key={item.target} className="lt-preview-row">
              <input
                type="checkbox"
                aria-label={item.target}
                checked={checked}
                disabled={applying}
                onChange={() => toggle(item)}
              />
              <span className="lt-preview-ext">{item.target}</span>
              <span className="lt-preview-diff">
                <span className="lt-preview-old" title={from}>
                  {from}
                </span>
                <ArrowRight size={12} color="var(--text-muted)" />
                <span className="lt-preview-new" title={to}>
                  {to}
                </span>
              </span>
              {!saveCurrent && item.likely_ucpd_protected ? (
                <span className="lt-stage-note">{tr("可能需确认", "May prompt")}</span>
              ) : (
                <span />
              )}
            </label>
          );
        })}
      </div>
      <div className="lt-review-note">
        {saveCurrent ? tr("只更新勾选的保护规则，Windows 默认应用保持不变。", "Only selected rules change. Windows defaults stay as they are.")
          : tr("只更改勾选的格式。更改前自动备份，可在「历史」中还原。", "Only checked formats change. Find the backup in History to undo changes.")}
      </div>
    </Modal>
  );
}

function isSelected(selection: Map<string, DiffItem> | null, item: DiffItem) {
  const prior = selection?.get(item.target);
  return prior?.expected_prog_id === item.expected_prog_id && prior.actual_prog_id === item.actual_prog_id;
}
