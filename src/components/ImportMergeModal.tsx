import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Download } from "lucide-react";
import { useI18n } from "../i18n";
import type { AssocProfile, AssociationRule } from "../types";
import { Button, Modal, SegmentedControl, Switch } from "./ui";

interface ImportMergeModalProps {
  open: boolean;
  incoming: AssocProfile | null;
  activeProfile: AssocProfile | null;
  busy: boolean;
  onClose: () => void;
  onMergeIntoActive: (selectedRules: Record<string, AssociationRule>) => Promise<void>;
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
  activeProfile,
  busy,
  onClose,
  onMergeIntoActive,
  onSaveAsNew,
}: ImportMergeModalProps) {
  const { tr } = useI18n();
  const [mode, setMode] = useState<ImportMode>(activeProfile ? "merge" : "new");
  const [activateNew, setActivateNew] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const rows = useMemo<RuleDiffRow[]>(() => {
    if (!incoming) return [];
    const list: RuleDiffRow[] = [];
    for (const [target, rule] of Object.entries(incoming.rules)) {
      const existing = activeProfile?.rules[target] ?? null;
      let status: RuleDiffRow["status"] = "added";
      if (existing) {
        status =
          existing.prog_id.toLowerCase() === rule.prog_id.toLowerCase()
            ? "same"
            : "changed";
      }
      list.push({ target, incoming: rule, existing, status });
    }
    const order = { changed: 0, added: 1, same: 2 };
    list.sort((a, b) => order[a.status] - order[b.status] || a.target.localeCompare(b.target));
    return list;
  }, [incoming, activeProfile]);

  const actionableRows = useMemo(
    () => rows.filter((r) => r.status !== "same"),
    [rows]
  );

  const addedCount = rows.filter((r) => r.status === "added").length;
  const changedCount = rows.filter((r) => r.status === "changed").length;
  const sameCount = rows.filter((r) => r.status === "same").length;

  useEffect(() => {
    if (!open || !incoming) return;
    setMode(activeProfile ? "merge" : "new");
    setActivateNew(!activeProfile);
    setSelected(new Set(actionableRows.map((r) => r.target)));
  }, [open, incoming, activeProfile, actionableRows]);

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
    if (mode === "merge" && activeProfile) {
      const picked: Record<string, AssociationRule> = {};
      for (const row of actionableRows) {
        if (selected.has(row.target)) {
          picked[row.target] = row.incoming;
        }
      }
      if (Object.keys(picked).length === 0) return;
      await onMergeIntoActive(picked);
    } else {
      await onSaveAsNew(activateNew);
    }
  };

  const totalIncoming = rows.length;
  const allActionableSelected =
    actionableRows.length > 0 && actionableRows.every((r) => selected.has(r.target));

  return (
    <Modal
      open={open && Boolean(incoming)}
      wide
      onClose={() => !busy && onClose()}
      title={
        incoming
          ? tr(`导入配置「${incoming.name}」`, `Import "${incoming.name}"`)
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
              totalIncoming === 0 || (mode === "merge" && activeProfile !== null && selected.size === 0)
            }
            icon={<Download size={13} />}
            onClick={handleConfirm}
          >
            {mode === "merge" && activeProfile
              ? tr(`合并所选 (${selected.size})`, `Merge selected (${selected.size})`)
              : activateNew
                ? tr(`另存并启用 (${totalIncoming})`, `Save & activate (${totalIncoming})`)
                : tr(`另存为新配置 (${totalIncoming})`, `Save as profile (${totalIncoming})`)}
          </Button>
        </>
      }
    >
      {incoming && (
        <>
          {activeProfile && (
            <SegmentedControl<ImportMode>
              value={mode}
              ariaLabel={tr("导入方式", "Import mode")}
              onChange={setMode}
              options={[
                {
                  value: "merge",
                  label: tr(`合并至「${activeProfile.name}」`, `Merge into "${activeProfile.name}"`),
                },
                {
                  value: "new",
                  label: tr("另存为新配置", "Save as new"),
                },
              ]}
            />
          )}

          {mode === "merge" && activeProfile ? (
            <>
              <div className="lt-metric-strip">
                <div className="lt-metric-cell">
                  <span className="lt-metric-label">{tr("新增规则", "New rules")}</span>
                  <span className="lt-metric-val-row">
                    <span className="lt-metric-num accent das-tabular">{addedCount}</span>
                    <span className="lt-metric-unit">{tr("项", "")}</span>
                  </span>
                </div>
                <div className="lt-metric-cell">
                  <span className="lt-metric-label">{tr("覆盖变更", "Will replace")}</span>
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
                      {tr("所有规则已与当前配置一致", "All rules already match current profile")}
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
                      {tr("仅更新配置规则，不会自动改写系统默认", "Updates profile rules only; system defaults stay unchanged")}
                    </span>
                    <div style={{ display: "inline-flex", gap: 4 }}>
                      {addedCount > 0 && changedCount > 0 && (
                        <Button
                          size="sm"
                          variant="ghost"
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
                      return (
                        <label key={row.target} className="lt-preview-row">
                          <input
                            type="checkbox"
                            checked={checked}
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
                          {row.status === "changed" && row.existing ? (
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
                  `共包含 ${totalIncoming} 条关联规则，保存为独立配置档案。`,
                  `Contains ${totalIncoming} association rules to save as an independent profile.`
                )}
              </div>

              <div className="lt-preview-list">
                {rows.map((row) => (
                  <div
                    key={row.target}
                    className="lt-preview-row"
                    style={{ gridTemplateColumns: "68px minmax(0, 1fr)", cursor: "default" }}
                  >
                    <span className="lt-missing-ext">{row.target}</span>
                    <span className="lt-preview-new" title={row.incoming.display_name}>
                      {row.incoming.display_name}
                    </span>
                  </div>
                ))}
              </div>

              <label className="lt-inline-switch" style={{ justifyContent: "space-between" }}>
                <span>{tr("导入后立即启用此配置", "Activate immediately after import")}</span>
                <Switch
                  checked={activateNew}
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
