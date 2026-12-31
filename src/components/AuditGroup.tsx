import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, AuditEvent, DiffItem } from "../types";
import { applyIssueSummary } from "../utils/applyFeedback";
import { ApplyPreviewModal } from "./ApplyPreviewModal";
import { useChanges } from "./ChangeHistory";
import { Button, toast } from "./ui";

// The log is newest first. Limit the whole group to one minute, even during a long sequence.
export function groupAudit(events: AuditEvent[]) {
  const groups: AuditEvent[][] = [];
  const recent = new Map<string, AuditEvent[]>();
  for (const event of events) {
    if (!event.actual_app || event.actual_app.startsWith("未设置") || !["drifted", "auto_restored"].includes(event.kind)) {
      groups.push([event]);
      continue;
    }
    const key = JSON.stringify([event.profile_id, event.kind, event.actual_app, event.actual_executable?.toLowerCase()]);
    const group = recent.get(key);
    if (group && Math.abs(Date.parse(group[0].timestamp) - Date.parse(event.timestamp)) <= 60_000 &&
      !group.some((row) => row.target === event.target)) {
      group.push(event);
    } else {
      const next = [event];
      groups.push(next);
      recent.set(key, next);
    }
  }
  return groups;
}

export function AuditGroup({ events, time, activeProfile, diffMap, latest, onChanged, children }: {
  events: AuditEvent[];
  time: string;
  activeProfile: AssocProfile | null;
  diffMap: Map<string, DiffItem>;
  latest: Map<string, string>;
  onChanged: () => void;
  children: ReactNode;
}) {
  const { tr } = useI18n();
  const { noteRules, noteDefaults, notePending } = useChanges();
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<"restore" | "keep" | null>(null);
  const [busy, setBusy] = useState(false);
  const first = events[0];
  const app = first.actual_app;
  const changed = useMemo(() => events.flatMap((ev) => {
    const item = diffMap.get(ev.target);
    if (ev.kind !== "drifted" || !activeProfile || ev.profile_id !== activeProfile.id ||
      latest.get(ev.target) !== ev.id || !ev.actual_prog_id || !ev.expected_prog_id ||
      !item || item.status !== "drifted" ||
      item.actual_prog_id?.toLowerCase() !== ev.actual_prog_id.toLowerCase() ||
      item.expected_prog_id.toLowerCase() !== ev.expected_prog_id.toLowerCase() ||
      activeProfile.rules[ev.target]?.prog_id !== item.expected_prog_id) return [];
    return [item];
  }), [events, activeProfile, diffMap, latest]);
  const canKeep = useMemo(() => changed.filter((item) => !item.actual_executable_missing), [changed]);
  const confirm = async (targets: string[]) => {
    if (!activeProfile || !mode || busy) return;
    setBusy(true);
    try {
      const observed = Object.fromEntries(targets.map((t) => [t, diffMap.get(t)!.actual_prog_id!]));
      if (mode === "keep") {
        const previous = Object.fromEntries(targets.map((t) => [t, activeProfile.rules[t]]));
        const updated = await api.keepDetectedDefaults(activeProfile.id, previous, observed);
        noteRules(activeProfile, updated, targets, tr(`已更新「${updated.name}」中的 ${targets.length} 条规则`,
          `Updated ${targets.length} rules in “${updated.name}”`));
      } else {
        const expected = Object.fromEntries(targets.map((t) => [t, activeProfile.rules[t].prog_id]));
        const report = await api.applyProfileById(activeProfile.id, true, targets, expected, observed);
        const issue = applyIssueSummary(report, tr);
        notePending(report.items, activeProfile.id);
        if (report.applied_count) noteDefaults(report, issue ? undefined : tr(
          `已按配置改回 ${report.applied_count} 项`, `Restored ${report.applied_count} defaults`));
        if (issue) toast.warning(issue);
      }
      setMode(null);
    } catch (err) {
      toast.error(tr(`未完成，${err}`, `Could not finish. ${err}`));
    } finally {
      onChanged();
      setBusy(false);
    }
  };

  return <div className="lt-sheet-row lt-audit-item lt-event">
    <div className="lt-audit-top">
      <strong>{first.kind === "auto_restored"
        ? tr(`已从 ${app} 自动改回 ${events.length} 种格式`, `Auto-restored ${events.length} defaults from ${app}`)
        : tr(`${events.length} 种格式改用 ${app}`, `${events.length} formats switched to ${app}`)}</strong>
      <time className="das-tabular" dateTime={first.timestamp}>{time}</time>
    </div>
    <div className="lt-event-targets">{events.map((ev) => ev.target).join("  ")}</div>
    <div className="lt-event-actions">
      <button type="button" className="lt-link-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? tr("收起", "Collapse") : tr("查看变化", "Details")} <ChevronDown size={13} />
      </button>
      {changed.length > 0 && <>
        {canKeep.length > 0 && <Button size="sm" variant="ghost" onClick={() => setMode("keep")}>
          {tr("保留当前…", "Keep current…")}
        </Button>}
        <Button size="sm" variant="soft" onClick={() => setMode("restore")}>
          {tr(`按配置改回 (${changed.length})…`, `Restore (${changed.length})…`)}
        </Button>
      </>}
    </div>
    {expanded && <div className="lt-event-details">{children}</div>}
    {mode && activeProfile && <ApplyPreviewModal open profileName={activeProfile.name}
      scopeLabel={tr(`${time} · 仍与记录一致的格式`, `${time} · Still matches log`)}
      items={mode === "keep" ? canKeep : changed} applying={busy} saveCurrent={mode === "keep"}
      onClose={() => setMode(null)} onConfirm={confirm} />}
  </div>;
}
