import { useEffect, useRef, useState } from "react";
import { ArrowRight, ExternalLink, RefreshCw, RotateCcw } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, BatchApplyItem, CleanupUndoRow, SnapshotComparison } from "../types";
import { applyIssueSummary, failedToApply, pendingSettingsItems } from "../utils/applyFeedback";
import { Button, Modal, toast } from "./ui";
import { useChanges } from "./ChangeHistory";

export type HistorySource =
  | { kind: "snapshot"; path: string; time?: string; targets?: string[]; install?: boolean }
  | { kind: "cleanup"; path: string; time?: string };

interface Props {
  source: HistorySource;
  guardedProfile?: AssocProfile | null;
  stateVersion: number;
  onClose: () => void;
  onChanged: () => void;
}

type Row = SnapshotComparison | CleanupUndoRow;
const keyOf = (row: Row) => "status" in row ? row.target : row.id;
const enabled = (row: Row) => "status" in row
  ? row.status === "ready" || row.status === "changed" || row.status === "unknown"
  : !row.blocked_reason;
function conflictsWithGuard(row: Row, profile?: AssocProfile | null) {
  if (!("status" in row) || !enabled(row)) return false;
  const edit = row.profile_change;
  const rule = edit?.can_restore && edit.profile_id === profile?.id ? edit.before : profile?.rules[row.target];
  return rule?.guard_mode === "auto_restore" && rule.prog_id.toLowerCase() !== row.prog_id?.toLowerCase();
}

export function HistoryRestoreModal({ source, guardedProfile, stateVersion, onClose, onChanged }: Props) {
  const { tr } = useI18n();
  const cleanup = source.kind === "cleanup";
  const install = !cleanup && source.install;
  const { notePending } = useChanges();
  const scope = source.kind === "snapshot" ? source.targets : undefined;
  const [rows, setRows] = useState<Row[]>([]);
  const [selected, setSelected] = useState(new Set<string>());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [reload, setReload] = useState(0);
  const [attempted, setAttempted] = useState<BatchApplyItem[]>([]);
  const previous = useRef<{ rows: Row[]; profile?: AssocProfile | null } | null>(null);
  const suggested = (row: Row) => "status" in row
    ? row.status === "ready" && row.prog_id !== null && !conflictsWithGuard(row, guardedProfile)
    : !row.blocked_reason;

  useEffect(() => {
    if (busy) return;
    let live = true;
    setLoading(true);
    setError("");
    const read = cleanup ? api.previewCleanupBackup(source.path) : api.previewSnapshot(source.path);
    read.then((allRows) => {
      if (!live) return;
      const next = scope ? allRows.filter((row) => scope.includes(row.target)) : allRows;
      const prior = previous.current;
      previous.current = { rows: next, profile: guardedProfile };
      // A focus refresh may drop obsolete choices. Never opt back in after a manual deselection.
      const before = new Map(prior?.rows.map((r) => [keyOf(r), r]));
      const unchanged = next.filter((row) => {
        const old = before.get(keyOf(row));
        if (!old || !enabled(row)) return false;
        if ("status" in row) {
          return "status" in old && old.current_prog_id === row.current_prog_id
            && old.prog_id === row.prog_id && old.status === row.status
            && JSON.stringify(old.profile_change) === JSON.stringify(row.profile_change)
            && conflictsWithGuard(old, prior?.profile) === conflictsWithGuard(row, guardedProfile);
        }
        return !("status" in old) && old.missing_path === row.missing_path;
      });
      setSelected((current) => new Set((prior ? unchanged.filter((r) => current.has(keyOf(r))) : next.filter(suggested)).map(keyOf)));
      setRows(next);
    }).catch((e) => {
      if (live) setError(String(e));
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => { live = false; };
  }, [source.path, scope, cleanup, stateVersion, reload, busy, guardedProfile]);

  const byId = new Map(rows.map((row) => [keyOf(row), row]));
  const visibleRows = install ? rows.filter((row) => "status" in row && row.status !== "same") : rows;
  const outstanding = attempted.filter((item) => {
    const row = byId.get(item.target);
    return !row || !("status" in row) || row.status !== "same";
  });
  const links = new Map(pendingSettingsItems({ items: outstanding }, []).map((it) => [it.target, it.uri]));
  const failed = new Map(outstanding.filter(failedToApply).map((it) => [it.target, it]));
  const checked = rows.filter((r) => enabled(r) && selected.has(keyOf(r)));
  const defaults = rows.filter((r) => (suggested(r) || (install && "status" in r && r.status === "unknown" &&
    r.prog_id !== null && !conflictsWithGuard(r, guardedProfile))) && !links.has(keyOf(r)));
  const hasLinkedRules = rows.some((r) => "status" in r && enabled(r) && r.profile_change?.can_restore);
  const hasGuardConflict = rows.some((r) => conflictsWithGuard(r, guardedProfile));
  const hasCaution = rows.some((r) => enabled(r) && !suggested(r));
  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const restore = async () => {
    if (!checked.length || busy || loading || error) return;
    setBusy(true);
    setFeedback("");
    try {
      let complete = false;
      if (cleanup) {
        const result = await api.undoCleanupBackup(source.path, checked.map(keyOf));
        const count = result.restored_ids.length;
        const errors = Object.values(result.errors);
        complete = !errors.length && count === checked.length;
        if (complete) {
          toast.success(tr(`已放回 ${count} 条打开方式记录`, `Restored ${count} Open with entries`));
        } else {
          setFeedback(tr(`已放回 ${count} 条记录，跳过 ${errors.length} 条。`, `Restored ${count}, skipped ${errors.length}. `) + (errors[0] ?? ""));
        }
      } else {
        const result = await api.rollbackSnapshot(source.path, checked.filter((r): r is SnapshotComparison => "status" in r));
        notePending(result.items);
        const issues = applyIssueSummary(result, tr);
        // Keep other unresolved formats visible when only one failed format is retried.
        const remaining = outstanding.filter((item) => !selected.has(item.target));
        complete = !issues && !remaining.length;
        if (!complete) {
          setAttempted([...remaining, ...result.items]);
          if (issues && (!result.items.length || result.profile_sync_error)) setFeedback(issues);
        } else {
          toast.success(result.applied_count
            ? tr(`已还原 ${result.applied_count} 项默认应用`, `Restored ${result.applied_count} defaults`)
            : tr("当前与备份一致", "Already matches this backup"));
        }
      }
      setSelected(new Set());
      if (complete) onClose();
      onChanged();
    } catch (e) {
      setFeedback(tr(`操作未完成，${e}`, `Could not finish. ${e}`));
    } finally {
      setBusy(false);
    }
  };

  const label = (r: SnapshotComparison) => {
    if (conflictsWithGuard(r, guardedProfile)) return tr("与保护规则冲突", "Guard conflict");
    switch (r.status) {
      case "same": return tr("已一致", "Matches");
      case "changed": return tr("需核对", "Review");
      case "unknown": return install ? null : tr("记录不全", "Incomplete record");
      case "missing": return tr("找不到应用", "App unavailable");
      case "error": return tr("读取失败", "Read failed");
      default: return null;
    }
  };
  const disabled = busy || loading || !!error;
  const status = feedback || (!disabled && attempted.length
    ? outstanding.length
      ? tr(`仍有 ${outstanding.length} 项待处理`, `${outstanding.length} pending`)
      : tr("已核对，所选格式与备份一致", "Checked. Selected formats now match.")
    : "");
  return (
    <Modal
      open wide onClose={() => !busy && onClose()}
      title={install ? tr(`与安装前备份对比 · ${source.time}`, `Before installation · ${source.time}`) : cleanup
        ? source.time ? tr(`撤销 ${source.time} 的清理`, `Undo cleanup from ${source.time}`) : tr("撤销本次清理", "Undo last cleanup")
        : source.time ? tr(`从 ${source.time} 的备份还原`, `Restore from the ${source.time} backup`)
        : tr("撤销默认应用更改", "Undo default app changes")}
      footer={
        <>
          <Button variant="ghost" size="sm" disabled={busy || loading} icon={<RefreshCw size={13} className={loading ? "das-spin" : ""} />}
            onClick={() => setReload((n) => n + 1)} className="lt-review-refresh">
            {tr("重新核对", "Recheck")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{tr("关闭", "Close")}</Button>
          <Button variant="primary" loading={busy} disabled={disabled || !checked.length} onClick={restore} icon={<RotateCcw size={13} />}>
            {cleanup
              ? tr(`放回所选记录 (${checked.length})`, `Restore entries (${checked.length})`)
              : tr(`从备份还原所选项 (${checked.length})`, `Restore from backup (${checked.length})`)}
          </Button>
        </>
      }
    >
      <div className="lt-review-bar">
        <span>{install ? tr("当前默认应用 → 安装前的应用", "Current app → Before installation") : cleanup
          ? tr("只放回「打开方式」记录，不会重新安装应用。", "Restores Open with entries without reinstalling apps.")
          : hasLinkedRules ? tr("当前 → 修改前。下方标出的配置也会一起还原。", "Current → Previous. Marked profile edits will also be undone.")
          : tr("当前 → 修改前。仅更改 Windows 默认应用。", "Current → Previous. Only Windows defaults will change.")}</span>
        {(checked.length > 0 || defaults.length > 0) && !error && (
          <Button size="sm" variant="ghost" disabled={disabled}
            onClick={() => setSelected(checked.length ? new Set() : new Set(defaults.map(keyOf)))}>
            {checked.length ? tr("清空选择", "Clear selection") : tr("选择建议项", "Select suggested")}
          </Button>
        )}
      </div>
      {error ? <div className="lt-review-message" role="alert">{error}</div>
        : !visibleRows.length ? <div className="lt-review-message">
          {loading ? tr("正在核对…", "Checking…") : install
            ? tr(`已核对 ${rows.length} 种格式，打开方式与备份一致`, `All ${rows.length} formats match this backup`)
            : tr("此备份没有可还原的项目", "No entries in this backup")}
        </div> : (
          <div className="lt-preview-list lt-review-rows" aria-busy={loading}>
            {visibleRows.map((row) => {
              const id = keyOf(row);
              const active = enabled(row);
              const uri = active && links.get(id);
              const failure = active && failed.get(id)?.outcome;
              const distinguish = "status" in row && row.current_name && row.current_name === row.display_name &&
                row.current_prog_id?.toLowerCase() !== row.prog_id?.toLowerCase();
              const note = failure ? tr("未确认生效", "Not verified") : "status" in row ? label(row) : null;
              return (
                <div key={id} className={`lt-review-row${!active ? " inactive" : ""}`}>
                  <label className="lt-preview-row">
                    <input type="checkbox" aria-label={"status" in row ? row.target : `${row.target} ${row.entry_name}`}
                      checked={active && selected.has(id)} disabled={disabled || !active} onChange={() => toggle(id)} />
                    {"status" in row ? (
                      <>
                        <span className="lt-preview-ext" title={row.target}>{row.target}</span>
                        <span className="lt-preview-diff">
                          <span className="lt-preview-old" title={[row.current_name, row.current_prog_id].filter(Boolean).join(" · ")}>
                            {row.error ? tr("未知", "Unknown") : row.current_name ?? row.current_prog_id ?? tr("未设置", "Unset")}
                            {distinguish && <small>{row.current_prog_id}</small>}
                          </span>
                          <ArrowRight size={12} />
                          <span className="lt-preview-new" title={[row.display_name, row.prog_id].filter(Boolean).join(" · ")}>
                            {row.display_name ?? row.prog_id ?? tr("清除个人选择", "Clear your default")}
                            {distinguish && <small>{row.prog_id}</small>}
                          </span>
                        </span>
                        {note && <span className="lt-review-state"
                          title={failure && "Err" in failure ? failure.Err : row.error ?? (row.status === "changed"
                            ? tr("当前应用与备份后要设置的应用不同，请确认是否覆盖", "The current app differs from the one the original action was meant to set. Check before replacing it.")
                            : undefined)}>{note}</span>}
                        {active && row.profile_change && <span className="lt-review-profile">
                          {row.profile_change.can_restore
                            ? row.profile_change.before
                              ? tr(`「${row.profile_change.profile_name}」也改回 ${row.profile_change.before.display_name}`, `Also restore ${row.profile_change.before.display_name} in “${row.profile_change.profile_name}”`)
                              : tr(`同时从「${row.profile_change.profile_name}」移除这条新规则`, `Also remove the new rule from “${row.profile_change.profile_name}”`)
                            : tr("配置已切换或规则已变化，保留现有配置", "Profile or rule changed. Keeping the current rule.")}
                        </span>}
                      </>
                    ) : (
                      <>
                        <span className="lt-preview-ext" title={row.target}>
                          {row.kind === "user_application" ? tr("应用", "App") : row.target}
                        </span>
                        <span className="lt-review-info">
                          <span title={row.entry_name}>{row.display_name}
                            {row.kind === "user_application" && row.display_name !== row.entry_name && ` · ${row.entry_name}`}
                          </span>
                          <small title={row.missing_path ?? row.entry_name}>{row.missing_path ?? row.entry_name}</small>
                          {row.blocked_reason && <small>{row.blocked_reason}</small>}
                        </span>
                      </>
                    )}
                  </label>
                  {uri && <Button size="sm" variant="soft" disabled={disabled} icon={<ExternalLink size={12} />}
                    onClick={() => api.openSettingsDeeplink(uri).catch((e) => setFeedback(String(e)))}>
                    {tr("系统设置", "Settings")}
                  </Button>}
                </div>
              );
            })}
          </div>
        )}
      {status && !error && <div className="lt-review-message" role="status">{status}</div>}
      {!error && hasGuardConflict && (
        <div className="lt-review-note">{tr(`「${guardedProfile?.name}」可能会自动改回有冲突的格式。建议先在设置中暂停保护。`, `“${guardedProfile?.name}” may override conflicting defaults. Consider pausing protection in Settings first.`)}</div>
      )}
      {!install && !status && !error && !hasGuardConflict && hasCaution && (
        <div className="lt-review-note">{tr("请先核对未预选的格式，确认要替换当前打开方式后再勾选。", "Review unchecked formats before selecting them to replace their current defaults.")}</div>
      )}
    </Modal>
  );
}
