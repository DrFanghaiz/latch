import { createContext, lazy, Suspense, useContext, useState } from "react";
import { ArrowRight, Undo2 } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, AssociationRule, BatchApplyItem, BatchApplyReport, RuleChanges, SingleApplyResult } from "../types";
import { pendingRequest, type PendingRequest, type PendingSource, type Progress } from "../utils/pendingTasks";
import { Button, Modal, toast } from "./ui";

const HistoryRestoreModal = lazy(() => import("./HistoryRestoreModal").then((m) => ({ default: m.HistoryRestoreModal })));

type Change =
  | { kind: "snapshot"; path: string; targets: string[] }
  | { kind: "rules"; profileId: string; name: string; changes: RuleChanges };

const ChangeContext = createContext<ReturnType<typeof useChangeHistory> | null>(null);
export const ChangeProvider = ChangeContext.Provider;
export const useChanges = () => useContext(ChangeContext)!;

// Keep rule edits in this window only. Windows changes always use the exact backup returned by the write.
export function useChangeHistory() {
  const [recent, setRecent] = useState<Change[]>([]);
  const [review, setReview] = useState<Change | null>(null);
  const [request, setRequest] = useState<PendingRequest | null>(null);
  const [progress, setProgress] = useState<Progress>();
  const [storageVersion, setStorageVersion] = useState(0);
  const { tr } = useI18n();

  function notePending(items: BatchApplyItem[], source?: PendingSource) {
    setRequest(pendingRequest(items, source));
  }
  function remember(change: Change, message?: string) {
    setRecent((items) => [change, ...items.slice(0, 9)]);
    if (message) toast.changed(message, () => setReview(change));
    else toast.clearUndo();
  }
  function noteRules(before: AssocProfile, after: AssocProfile, targets: string[], message?: string) {
    const changes: RuleChanges = {};
    for (const t of targets) {
      const previous = before.rules[t] ?? null;
      const expected = after.rules[t] ?? null;
      if (JSON.stringify(previous) !== JSON.stringify(expected)) changes[t] = { previous, expected };
    }
    if (Object.keys(changes).length) remember({ kind: "rules", profileId: before.id, name: before.name, changes }, message);
    else if (message) toast.info(tr("配置未变化", "Profile unchanged"));
  }
  function noteDefaults(report: BatchApplyReport | SingleApplyResult, message?: string) {
    const targets = "items" in report ? report.items.filter(({ outcome }) =>
      "Ok" in outcome && outcome.Ok.kind === "applied" && outcome.Ok.verified_match
    ).map((item) => item.target) : [report.outcome.assoc];
    if (report.snapshot_path && targets.length) remember({ kind: "snapshot", path: report.snapshot_path, targets }, message);
    else if (message) toast.success(message);
  }
  function clear() {
    setRecent([]);
    setReview(null);
    setRequest(null);
    setProgress(undefined);
    setStorageVersion((n) => n + 1);
    toast.clearUndo();
  }
  function forget(change: Change) {
    setRecent((items) => items.filter((item) => item !== change));
    toast.clearUndo();
  }
  return { recent, review, setReview, clear, forget, noteDefaults, noteRules,
    notePending, request, progress, setProgress, storageVersion };
}

export function ChangeReview({ guardedProfile, stateVersion, onChanged }: {
  guardedProfile: AssocProfile | null;
  stateVersion: number;
  onChanged: () => Promise<void>;
}) {
  const { tr } = useI18n();
  const { review, setReview, forget } = useChanges();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!review) return null;

  const close = () => {
    if (!saving) { setReview(null); setError(""); }
  };
  if (review.kind === "snapshot") {
    return <Suspense fallback={null}>
      <HistoryRestoreModal source={review} guardedProfile={guardedProfile} stateVersion={stateVersion}
        onClose={close} onChanged={() => { forget(review); void onChanged(); }} />
    </Suspense>;
  }

  const rows = Object.entries(review.changes);
  const describe = (rule: AssociationRule | null) => !rule ? tr("未加入配置", "Not in profile")
    : (rule.display_name || rule.prog_id) + " · " + (rule.guard_mode === "notify" ? tr("仅提醒", "Notify")
      : rule.guard_mode === "record_only" ? tr("仅记录", "Log only") : tr("自动改回", "Auto-restore"));
  const revert = async () => {
    setSaving(true);
    setError("");
    try {
      await api.undoProfileRules(review.profileId, review.changes);
      forget(review);
      setReview(null);
      toast.success(tr(`已撤销「${review.name}」中的修改`, `Undid edits to “${review.name}”`));
      await onChanged();
    } catch (err) {
      setError(tr(`无法撤销，${err}`, `Could not undo. ${err}`));
    } finally {
      setSaving(false);
    }
  };
  return <Modal wide open onClose={close} title={tr("撤销配置修改", "Undo profile edits")}
    footer={<>
      <Button variant="ghost" disabled={saving} onClick={close}>{tr("取消", "Cancel")}</Button>
      <Button variant="primary" loading={saving} onClick={revert} icon={<Undo2 size={14} />}>
        {tr(`撤销 ${rows.length} 项修改`, `Undo edits (${rows.length})`)}
      </Button>
    </>}>
    <div className="lt-review-bar">
      {tr(`将「${review.name}」改回修改前的配置，不直接更改 Windows 默认应用。`,
        `Revert edits in “${review.name}” without directly changing Windows defaults.`)}
    </div>
    <div className="lt-preview-list lt-rule-review">
      {rows.map(([target, { expected, previous }]) => (
        <div className="lt-preview-row" key={target}>
          <span className="lt-preview-ext" title={target}>{target}</span>
          <span>{describe(expected)}</span><ArrowRight size={14} /><strong>{describe(previous)}</strong>
        </div>
      ))}
    </div>
    {rows.some(([, c]) => c.previous?.guard_mode === "auto_restore") &&
      <span className="lt-review-note">{tr("启用保护后，自动改回规则可能更改默认应用。", "When protection is active, auto-restore rules may change defaults.")}</span>}
    {error && <div role="alert" className="lt-review-message">{error}</div>}
  </Modal>;
}
