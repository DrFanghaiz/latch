import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronUp, Pause, ShieldCheck, Undo2, X } from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type { DiffReport, SingleApplyResult } from "../types";
import { useChanges } from "./ChangeHistory";
import { Button, toast } from "./ui";
import "./GuardActions.css";

interface GuardNotice {
  id: string;
  target: string;
  profile_id: string;
  limited: boolean;
  previous_app: string | null;
  previous_prog_id: string | null;
  previous_missing: boolean;
}

interface Props {
  diff: DiffReport & { guard_actions?: GuardNotice[] };
  onHistory: () => void;
  onAdjust: (target: string) => void;
  onRefresh: () => Promise<void>;
}

export function GuardActions({ diff, onHistory, onAdjust, onRefresh }: Props) {
  const { tr } = useI18n();
  const { noteDefaults, notePending } = useChanges();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState<{ id: string; save: boolean } | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const notices = diff.guard_actions?.filter((a) => !hidden.includes(a.id));
  if (!notices?.length) return null;
  const multiple = notices.length > 1;
  const limited = notices.filter((a) => a.limited).length;
  const restored = notices.length - limited;

  const dismiss = async (ids: string[]) => {
    try {
      if (isTauriRuntime()) await invoke("dismiss_guard_actions", { ids });
      setHidden((prev) => prev.concat(ids));
    } catch (e) {
      toast.error(tr(`无法关闭提醒，${e}`, `Could not dismiss. ${e}`));
    }
  };

  const undo = async (notice: GuardNotice, save: boolean) => {
    const { target, previous_prog_id: progId, previous_app, profile_id } = notice;
    if (!progId || busy) return;
    setBusy({ id: notice.id, save });
    const name = previous_app || progId;
    try {
      let result: SingleApplyResult;
      if (isTauriRuntime()) {
        result = await invoke("apply_single", {
          target, progId, alsoUpdateActiveProfile: save,
          expectedProfileId: profile_id, guardActionId: notice.id,
        });
      } else {
        result = await api.applySingle(target, progId, save ? profile_id : null);
        if (!result.updated_active_profile && result.outcome.kind !== "target_prog_id_missing") {
          await api.setTargetPaused(profile_id, target, true);
        }
      }
      const { outcome } = result;
      if (outcome.kind === "target_prog_id_missing") {
        toast.warning(tr(`找不到 ${name}，请另选应用`, `${name} is unavailable. Choose another app.`));
        onAdjust(target);
        return;
      }
      setHidden((prev) => [...prev, notice.id]);
      if (outcome.kind === "ucpd_protected" || outcome.kind === "unsupported_hash_version") {
        notePending([{ target, expected_prog_id: progId, previous_prog_id: null, outcome: { Ok: outcome } }]);
        toast.info(save
          ? tr(`请在 Windows 中选择 ${name}，再回到 Latch 点「将当前存入配置」`, `Choose ${name} in Windows, then select Save current in Latch.`)
          : tr(`已暂停保护 15 分钟，请在 Windows 中选择 ${name}`, `Paused for 15 min. Choose ${name} in Windows.`));
        try {
          await api.openSettingsDeeplink(outcome.deeplink.uri);
        } catch (e) {
          toast.error(tr(`打开 Windows 设置失败，${e}`, `Could not open Windows Settings. ${e}`));
        }
      } else if (outcome.kind !== "applied" || !outcome.verified_match) {
        toast.warning(tr("未确认更改，已暂停保护 15 分钟，请核对默认应用", "Change unverified. Protection paused for 15 min. Check the default app."));
      } else if (result.profile_sync_error) {
        noteDefaults(result);
        toast.warning(tr(`已暂停保护 15 分钟，配置未保存，${result.profile_sync_error}`,
          `Paused for 15 min. Could not save profile. ${result.profile_sync_error}`));
      } else {
        noteDefaults(result, result.updated_active_profile
          ? tr(`${target} 以后使用 ${name}，已更新配置`, `${target} now uses ${name}. Profile updated.`)
          : tr(`${target} 已切换为 ${name}，保护暂停 15 分钟`, `${target} now uses ${name}. Protection paused for 15 min.`));
      }
    } catch (e) {
      toast.error(tr(`无法撤销自动改回，${e}`, `Could not undo auto-restore. ${e}`));
    } finally {
      await onRefresh();
      setBusy(null);
    }
  };

  const close = (ids: string[]) => <Button size="sm" variant="ghost" disabled={!!busy}
    aria-label={tr("关闭提醒", "Dismiss")} title={tr("关闭提醒", "Dismiss")}
    icon={<X size={14} />} onClick={() => dismiss(ids)} />;

  return <section className="lt-stage lt-guard-actions" aria-label={tr("自动改回记录", "Auto-restore actions")}>
    {multiple && <div className="lt-guard-row">
      {limited ? <Pause size={16} aria-hidden /> : <ShieldCheck size={16} aria-hidden />}
      <div className="lt-guard-text" role="status">
        <strong>{[
          restored ? tr(`已自动改回 ${restored} 项`, `${restored} auto-restored`) : "",
          limited ? tr(`${limited} 项暂缓自动改回`, `${limited} on hold`) : "",
        ].filter(Boolean).join(" · ")}</strong>
        {!expanded && <span>{notices.map((a) => a.target).join("  ")}</span>}
      </div>
      <Button size="sm" variant="ghost" onClick={onHistory}>{tr("查看记录", "View history")}</Button>
      <Button size="sm" variant="soft" icon={expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? tr("收起", "Collapse") : tr("逐项查看", "Review changes")}
      </Button>
      {close(notices.map((a) => a.id))}
    </div>}
    {(!multiple || expanded) && notices.map((a) => {
      const saved = diff.items.find((item) => item.target === a.target)!.expected_display_name;
      const previous = a.previous_prog_id ? a.previous_app || a.previous_prog_id : null;
      const title = a.limited
        ? tr(`${a.target} 已暂缓自动改回`, `Auto-restore on hold for ${a.target}`)
        : tr(`已将 ${a.target} 自动改回 ${saved}`, `Auto-restored ${a.target} to ${saved}`);
      const subtitle = a.limited
        ? tr("1 分钟内已尝试改回 3 次", "3 attempts in one minute")
        : !previous ? tr("之前未设置默认应用", "No previous default")
        : a.previous_missing ? tr(`找不到之前的 ${previous}`, `${previous} is unavailable`)
        : tr(`之前使用 ${previous}`, `Previously ${previous}`);
      const always = tr(`以后使用 ${previous}`, `Always use ${previous}`);
      return <div key={a.id} className="lt-guard-row">
        {a.limited ? <Pause size={16} aria-hidden /> : <ShieldCheck size={16} aria-hidden />}
        <div className="lt-guard-text" role="status">
          <strong title={title}>{title}</strong>
          <span title={subtitle}>{subtitle}</span>
        </div>
        {a.limited || !previous || a.previous_missing ? <>
          {!multiple && <Button size="sm" variant="ghost" onClick={onHistory}>{tr("查看记录", "View history")}</Button>}
          <Button size="sm" variant="soft" onClick={() => onAdjust(a.target)}>
            {a.limited ? tr("调整保护", "Adjust protection") : tr("选择其他应用", "Choose another app")}
          </Button>
        </> : <>
          <Button size="sm" variant="secondary" className="lt-guard-save" title={tr(`${always}，并更新「${diff.profile_name}」`, `${always} and update “${diff.profile_name}”`)}
            disabled={!!busy} loading={busy?.id === a.id && busy.save} onClick={() => undo(a, true)}>
            <span>{always}</span>
          </Button>
          <Button size="sm" variant="soft" icon={<Undo2 size={13} />} disabled={!!busy}
            title={tr(`改为 ${previous}，只暂停 ${a.target} 的保护`, `Use ${previous} and pause protection for ${a.target} only`)}
            loading={busy?.id === a.id && !busy.save} onClick={() => undo(a, false)}>
            {tr("撤销并暂停保护 15 分钟", "Undo & pause 15 min")}
          </Button>
        </>}
        {close([a.id])}
      </div>;
    })}
  </section>;
}
