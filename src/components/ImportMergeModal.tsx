import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Download } from "lucide-react";
import { useI18n } from "../i18n";
import type { AssocProfile, AssociationRule } from "../types";
import { Button, Modal, SegmentedControl, Switch } from "./ui";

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
    auto_restore: tr("自动按配置改回", "Auto-restore"),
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
  const changedCount = rows.filter((r) => r.status === "changed").length;
  const sameCount = rows.filter((r) => r.status === "same").length;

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

  const handleConfirm = async () => {
    if (!incoming) return;
    if (mode === "merge" && targetProfile) {
      const picked: Record<string, AssociationRule> = {};
      for (const row of actionableRows) {
        if (selected.has(row.target)) {
          picked[row.target] = row.incoming;
        }
      }
      if (Object.keys(picked).length === 0) return;
      await onMergeIntoTarget(picked);
    } else {
      await onSaveAsNew(activateNew);
    }
  };

  const totalIncoming = rows.length;
  const selectedCount = actionableRows.filter((row) => selected.has(row.target)).length;
  const allActionableSelected =
    actionableRows.length > 0 && selectedCount === actionableRows.length;

  return (
    <Modal
      open={open && Boolean(incoming)}
      wide
      onClose={() => !busy && onClose()}
      title={
        incoming
          ? isConflictCopy
            ? tr(`对比冲突副本「${incoming.name}」`, `Review conflict copy "${incoming.name}"`)
            : tr(`导入配置「${incoming.name}」`, `Import "${incoming.name}"`)
          : tr("导入配置", "Import Profile")
      }
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {tr("取消", "Cancel")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={
              totalIncoming === 0 || (mode === "merge" && targetProfile !== null && selectedCount === 0)
            }
            icon={<Download size={13} />}
            onClick={handleConfirm}
          >
            {mode === "merge" && targetProfile
              ? tr(`合并所选 (${selectedCount})`, `Merge selected (${selectedCount})`)
              : activateNew
                ? tr(`另存并启用 (${totalIncoming})`, `Save & activate (${totalIncoming})`)
                : tr(`另存为新配置 (${totalIncoming})`, `Save as profile (${totalIncoming})`)}
          </Button>
        </>
      }
    >
      {incoming && (
        <>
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
                    : tr(`合并到「${targetProfile.name}」`, `Merge into “${targetProfile.name}”`),
                },
                {
                  value: "new",
                  label: tr("另存为新配置", "Save as new"),
                },
              ]}
            />
          )}

          {mode === "merge" && targetProfile ? (
            <>
              <div className="lt-metric-strip">
                <div className="lt-metric-cell">
                  <span className="lt-metric-label">{tr("可新增", "New")}</span>
                  <span className="lt-metric-val-row">
                    <span className="lt-metric-num accent das-tabular">{addedCount}</span>
                    <span className="lt-metric-unit">{tr("项", "")}</span>
                  </span>
                </div>
                <div className="lt-metric-cell">
                  <span className="lt-metric-label">{tr("有差异", "Different")}</span>
                  <span className="lt-metric-val-row">
                    <span className="lt-metric-num alert das-tabular">{changedCount}</span>
                    <span className="lt-metric-unit">{tr("项", "")}</span>
                  </span>
                </div>
                <div className="lt-metric-cell">
                  <span className="lt-metric-label">{tr("已一致", "Unchanged")}</span>
                  <span className="lt-metric-val-row">
                    <span className="lt-metric-num das-tabular">{sameCount}</span>
                    <span className="lt-metric-unit">{tr("项", "")}</span>
                  </span>
                </div>
              </div>

              {actionableRows.length === 0 ? (
                <div className="das-card">
                  <div className="das-empty" style={{ padding: "24px 16px" }}>
                    <div className="das-empty-title">
                      {tr(`所有规则已与「${targetProfile.name}」一致`, `All rules already match “${targetProfile.name}”`)}
                    </div>
                    <div className="das-empty-desc">
                      {tr("无需合并，或可切换为「另存为新配置」。", "Nothing to merge, or switch to Save as new.")}
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      {tr(`用文件中的应用和保护方式更新「${targetProfile.name}」`, `Update “${targetProfile.name}” with imported apps and protection modes`)}
                    </span>
                    <div style={{ display: "inline-flex", gap: 4 }}>
                      {addedCount > 0 && changedCount > 0 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            setSelected(
                              new Set(
                                actionableRows
                                  .filter((r) => r.status === "added")
                                  .map((r) => r.target)
                              )
                            )
                          }
                        >
                          {tr(`仅选新增 (${addedCount})`, `New only (${addedCount})`)}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          setSelected(
                            allActionableSelected
                              ? new Set()
                              : new Set(actionableRows.map((r) => r.target))
                          )
                        }
                      >
                        {allActionableSelected
                          ? tr("取消全选", "Clear all")
                          : tr(`全选 (${actionableRows.length})`, `Select all (${actionableRows.length})`)}
                      </Button>
                    </div>
                  </div>

                  <div className="lt-preview-list">
                    {actionableRows.map((row) => {
                      const checked = selected.has(row.target);
                      const changedApp = row.existing &&
                        row.existing.prog_id.toLowerCase() !== row.incoming.prog_id.toLowerCase();
                      return (
                        <label key={row.target} className="lt-preview-row">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={busy}
                            onChange={() => toggle(row.target)}
                          />
                          <span
                            className="lt-preview-ext"
                            style={{
                              color:
                                row.status === "changed"
                                  ? "var(--danger)"
                                  : "var(--accent-text)",
                            }}
                          >
                            {row.target}
                          </span>
                          <span style={{ display: "grid", minWidth: 0, gap: 4 }}>
                            {changedApp && row.existing ? (
                              <span className="lt-preview-diff">
                                <span className="lt-preview-old" title={row.existing.display_name}>
                                  {row.existing.display_name}
                                </span>
                                <ArrowRight size={12} color="var(--text-muted)" />
                                <span className="lt-preview-new" title={row.incoming.display_name}>
                                  {row.incoming.display_name}
                                </span>
                              </span>
                            ) : (
                              <span className="lt-preview-new" title={row.incoming.display_name}>
                                {row.incoming.display_name}
                              </span>
                            )}
                            {row.existing && row.existing.guard_mode !== row.incoming.guard_mode && (
                              <span className="lt-preview-diff">
                                <span className="lt-preview-old">{guardLabels[row.existing.guard_mode]}</span>
                                <ArrowRight size={12} color="var(--text-muted)" />
                                <span className="lt-preview-new">{guardLabels[row.incoming.guard_mode]}</span>
                              </span>
                            )}
                            {!row.existing && (
                              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                                {guardLabels[row.incoming.guard_mode]}
                              </span>
                            )}
                          </span>
                          <span
                            className={`das-pill ${row.status === "changed" ? "danger" : "accent"}`}
                          >
                            {row.status === "changed"
                              ? tr("覆盖", "Replace")
                              : tr("新增", "New")}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                {tr(
                  `将文件中的全部 ${totalIncoming} 条规则另存为新配置，保留原有配置。`,
                  `Save all ${totalIncoming} rules from this file as a new profile. Existing profiles stay unchanged.`
                )}
              </div>

              <div className="lt-preview-list">
                {rows.map((row) => (
                  <div
                    key={row.target}
                    className="lt-preview-row"
                    style={{ gridTemplateColumns: "68px minmax(0, 1fr) auto", cursor: "default" }}
                  >
                    <span className="lt-missing-ext">{row.target}</span>
                    <span className="lt-preview-new" title={row.incoming.display_name}>
                      {row.incoming.display_name}
                    </span>
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      {guardLabels[row.incoming.guard_mode]}
                    </span>
                  </div>
                ))}
              </div>

              <label className="lt-inline-switch" style={{ justifyContent: "space-between" }}>
                <span>{tr("导入后立即启用此配置", "Activate immediately after import")}</span>
                <Switch
                  checked={activateNew}
                  disabled={busy}
                  onChange={setActivateNew}
                  ariaLabel={tr("导入后立即启用此配置", "Activate immediately after import")}
                />
              </label>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
