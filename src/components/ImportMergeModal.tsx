import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { useI18n } from "../i18n";
import type { AssocProfile, AssociationRule } from "../types";
import { Button, Modal, SegmentedControl, Switch } from "./ui";
import "./ImportMergeModal.css";

interface ImportMergeModalProps {
  open: boolean;
  incoming: AssocProfile | null;
  targetProfile: AssocProfile | null;
  targetIsActive?: boolean;
  isConflictCopy?: boolean;
  busy: boolean;
  onClose: () => void;
  onMergeIntoTarget: (selectedRules: Record<string, AssociationRule>) => Promise<void>;
  onSaveAsNew: (activate: boolean) => Promise<void>;
}

type ImportMode = "merge" | "new";

interface RuleDiffRow {
  target: string;
  incoming: AssociationRule;
  existing: AssociationRule | null;
  status: "added" | "changed" | "same";
}

export function ImportMergeModal({
  open,
  incoming,
  targetProfile,
  targetIsActive = true,
  isConflictCopy = false,
  busy,
  onClose,
  onMergeIntoTarget,
  onSaveAsNew,
}: ImportMergeModalProps) {
  const { tr } = useI18n();
  const [mode, setMode] = useState<ImportMode>(targetProfile ? "merge" : "new");
  const [activateNew, setActivateNew] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const session = useRef<{ incoming: AssocProfile; targetId?: string } | null>(null);
  const guardLabels = {
    notify: tr("仅提醒", "Notify"),
    auto_restore: tr("自动改回", "Auto-restore"),
    record_only: tr("仅记录", "Log only"),
  };

  const rows = useMemo<RuleDiffRow[]>(() => {
    if (!incoming) return [];
    const list: RuleDiffRow[] = [];
    for (const [target, rule] of Object.entries(incoming.rules)) {
      const existing = targetProfile?.rules[target] ?? null;
      let status: RuleDiffRow["status"] = "added";
      if (existing) {
        status =
          existing.prog_id.toLowerCase() === rule.prog_id.toLowerCase() &&
          existing.guard_mode === rule.guard_mode
            ? "same"
            : "changed";
      }
      list.push({ target, incoming: rule, existing, status });
    }
    const order = { changed: 0, added: 1, same: 2 };
    list.sort((a, b) => order[a.status] - order[b.status] || a.target.localeCompare(b.target));
    return list;
  }, [incoming, targetProfile]);

  const actionableRows = useMemo(
    () => rows.filter((r) => r.status !== "same"),
    [rows]
  );

  const addedCount = rows.filter((r) => r.status === "added").length;
  const sameCount = rows.length - actionableRows.length;

  useEffect(() => {
    if (!open || !incoming) {
      session.current = null;
      return;
    }
    const targetId = targetProfile?.id;
    const initial = session.current?.incoming !== incoming || session.current.targetId !== targetId;
    if (initial) {
      session.current = { incoming, targetId };
      setMode(targetId ? "merge" : "new");
      setActivateNew(!targetId);
    }
    setSelected((prev) =>
      new Set(actionableRows.map((r) => r.target).filter((t) => initial || prev.has(t)))
    );
  }, [open, incoming, targetProfile?.id, actionableRows]);

  const toggle = (target: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(target)) next.delete(target);
      else next.add(target);
      return next;
    });
  };

  const destination = mode === "merge" ? targetProfile : null;
  const picked = actionableRows.filter((row) => selected.has(row.target));
  const replacing = picked.filter((row) => row.status === "changed").length;
  const allSelected = picked.length === actionableRows.length;
  const toSave = destination ? picked : rows;
  const count = toSave.length;
  const mayRestore = (destination ? targetIsActive : activateNew)
    && toSave.some((row) => row.incoming.guard_mode === "auto_restore");
  const activateLabel = tr("保存后启用", "Activate after saving");

  const handleConfirm = async () => {
    if (destination) {
      await onMergeIntoTarget(Object.fromEntries(picked.map((row) => [row.target, row.incoming])));
    } else {
      await onSaveAsNew(activateNew);
    }
  };

  const ruleCell = (rule: AssociationRule, showId: boolean) => (
    <span className="lt-import-rule">
      <span title={rule.display_name || rule.prog_id}>{rule.display_name || rule.prog_id}</span>
      {showId && <small title={rule.prog_id}>{rule.prog_id}</small>}
      <small>{guardLabels[rule.guard_mode]}</small>
    </span>
  );

  return (
    <Modal
      open={open && Boolean(incoming)}
      wide
      onClose={() => !busy && onClose()}
      title={isConflictCopy ? tr("核对冲突副本", "Review conflict copy") : tr("导入配置", "Import profile")}
      footer={
        <>
          <span className="lt-import-note das-tabular" role="status">
            {destination
              ? tr(
                  `新增 ${picked.length - replacing} · 替换 ${replacing}${sameCount ? ` · 已一致 ${sameCount}` : ""}`,
                  `${picked.length - replacing} new · ${replacing} to replace${sameCount ? ` · ${sameCount} unchanged` : ""}`
                )
              : tr("另存全部规则，已有配置不变", "Save all rules in a separate profile")}
            {mayRestore && <span>{tr("「自动改回」规则可能更改默认应用。", "Auto-restore rules may change your defaults.")}</span>}
          </span>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{tr("取消", "Cancel")}</Button>
          <Button variant="primary" loading={busy} disabled={!count} onClick={handleConfirm}>
            {destination
              ? tr("合并所选", "Merge selected")
              : activateNew ? tr("保存并启用", "Save & activate") : tr("保存新配置", "Save as new")} ({count})
          </Button>
        </>
      }
    >
      {incoming && (
        <>
          <div className="lt-import-tools">
            {targetProfile && (
              <SegmentedControl<ImportMode>
                value={mode}
                ariaLabel={tr("导入方式", "Import mode")}
                onChange={(next) => !busy && setMode(next)}
                options={[
                  {
                    value: "merge",
                    label: targetIsActive
                      ? tr("合并到当前配置", "Merge into active profile")
                      : tr("合并到原配置", "Merge into original"),
                  },
                  { value: "new", label: tr("另存为新配置", "Save as new") },
                ]}
              />
            )}
            {destination ? (
              actionableRows.length > 0 && (
                <div className="lt-import-actions">
                  {addedCount > 0 && addedCount < actionableRows.length && (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() =>
                      setSelected(new Set(actionableRows.filter((r) => r.status === "added").map((r) => r.target)))
                    }>
                      {tr("仅选新增", "New only")}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() =>
                    setSelected(allSelected ? new Set() : new Set(actionableRows.map((r) => r.target)))
                  }>
                    {allSelected ? tr("取消全选", "Clear all") : tr("全选", "Select all")}
                  </Button>
                </div>
              )
            ) : (
              <>
                {!targetProfile && <span>{tr("保存为新配置", "Save as a new profile")}</span>}
                <label className="lt-inline-switch">
                  {activateLabel}
                  <Switch checked={activateNew} disabled={busy} onChange={setActivateNew} ariaLabel={activateLabel} />
                </label>
              </>
            )}
          </div>

          {destination ? (
            <div className="lt-preview-list lt-import-list" key="merge">
              <div className="lt-import-head">
                <span>{tr("格式", "Format")}</span>
                <div>
                  <span>{targetIsActive ? tr("当前配置", "Active profile") : tr("原配置", "Original")}</span>
                  <strong title={destination.name}>{destination.name}</strong>
                </div>
                <span aria-hidden />
                <div>
                  <span>{isConflictCopy ? tr("冲突副本", "Conflict copy") : tr("导入文件", "Import")}</span>
                  <strong title={incoming.name}>{incoming.name}</strong>
                </div>
              </div>
              {actionableRows.length === 0 && (
                <div className="lt-import-empty">
                  {rows.length
                    ? tr("文件中的规则都已一致，无需合并。", "All imported rules already match.")
                    : tr("文件中没有可导入的规则。", "No rules to import.")}
                </div>
              )}
              {actionableRows.map(({ target, existing, incoming: rule }) => {
                const showId = Boolean(existing && existing.display_name === rule.display_name &&
                  existing.prog_id.toLowerCase() !== rule.prog_id.toLowerCase());
                return (
                  <label key={target} className="lt-preview-row">
                    <input type="checkbox" checked={selected.has(target)} disabled={busy} onChange={() => toggle(target)} />
                    <span className="lt-preview-ext" title={target}>{target}</span>
                    {existing ? ruleCell(existing, showId) : <span className="lt-import-new">{tr("新增", "New")}</span>}
                    <ArrowRight size={13} aria-hidden />
                    {ruleCell(rule, showId)}
                  </label>
                );
              })}
            </div>
          ) : (
            <div className="lt-preview-list lt-import-list lt-import-copy" key="new">
              <div className="lt-import-head">
                <span>{tr("格式", "Format")}</span>
                <div>
                  <span>{tr("新配置", "New profile")}</span>
                  <strong title={incoming.name}>{incoming.name}</strong>
                </div>
                <span>{tr("保护方式", "Protection")}</span>
              </div>
              {rows.length === 0 && (
                <div className="lt-import-empty">{tr("文件中没有可导入的规则。", "No rules to import.")}</div>
              )}
              {rows.map(({ target, incoming: rule }) => (
                <div key={target} className="lt-preview-row">
                  <span className="lt-preview-ext" title={target}>{target}</span>
                  <span className="lt-preview-new" title={rule.display_name || rule.prog_id}>{rule.display_name || rule.prog_id}</span>
                  <span>{guardLabels[rule.guard_mode]}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
