import { ExternalLink, RotateCcw } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, AssocSummary, BatchApplyReport, CategoryAppOption } from "../types";
import { applyIssueSummary, failedToApply, pendingSettingsItems } from "../utils/applyFeedback";
import { Button, toast } from "./ui";

export type BatchSettingsReport = Pick<BatchApplyReport, "profile_name" | "items"> & { app: CategoryAppOption };

interface BatchSettingsPanelProps {
  report: BatchSettingsReport;
  associations: AssocSummary[];
  syncTo: AssocProfile | null;
  onChanged: () => void;
  busy: boolean;
  setApplying: (busy: boolean) => void;
  onReport: (report: BatchSettingsReport | null) => void;
}

export function BatchSettingsPanel({
  report, associations, syncTo, onChanged, busy, setApplying, onReport,
}: BatchSettingsPanelProps) {
  const { tr } = useI18n();
  const items = pendingSettingsItems(report, associations);
  const current = new Map(associations.map((a) => [a.target, a.effective_prog_id]));
  const unresolved = report.items.filter((item) =>
    current.get(item.target)?.toLowerCase() !== item.expected_prog_id.toLowerCase()
  );
  const failed = unresolved.filter(failedToApply);
  const missing = unresolved.filter(({ outcome }) =>
    "Ok" in outcome && outcome.Ok.kind === "target_prog_id_missing"
  );
  const retryable = failed.filter((item) => current.has(item.target)
    && current.get(item.target)?.toLowerCase() === item.previous_prog_id?.toLowerCase());
  if (!items.length && !failed.length && !missing.length) return null;

  const retry = async () => {
    if (!retryable.length || busy) return;
    setApplying(true);
    try {
      const mappings = Object.fromEntries(retryable.map((item) => [item.target, item.expected_prog_id]));
      const result = await api.applyCategoryBatch(report.profile_name, mappings, syncTo?.id ?? null);
      const remaining = unresolved.filter((item) => !retryable.includes(item));
      onReport({ ...report, items: [...remaining, ...result.items] });
      const issues = applyIssueSummary(result, tr);
      if (issues) toast.warning(issues);
      else toast.success(tr(`已确认重试的格式都使用 ${report.app.display_name}`, `Retried formats now use ${report.app.display_name}`));
      onChanged();
    } catch (e) {
      toast.error(tr(`重试失败，${e}`, `Retry failed. ${e}`));
    } finally {
      setApplying(false);
    }
  };

  const openSettings = async ({ target, progId, uri }: (typeof items)[number]) => {
    if (syncTo) {
      const { app } = report;
      const rule = syncTo.rules[target];
      try {
        await api.upsertRuleInProfile(syncTo.id, target, {
          ...rule,
          prog_id: progId,
          display_name: app.display_name,
          executable_hint: app.executable
            ? app.executable.split(/[\\/]/).pop() ?? null
            : null,
          guard_mode: rule?.guard_mode ?? "notify",
        });
        toast.info(tr(`已更新 ${target} 的配置，请在 Windows 设置中选择 ${app.display_name}`, `Profile updated for ${target}. Choose ${app.display_name} in Windows Settings.`));
        onChanged();
      } catch (err) {
        toast.error(tr(`配置未同步：${String(err)}`, `Profile sync failed: ${String(err)}`));
        return;
      }
    }
    try {
      await api.openSettingsDeeplink(uri);
    } catch (err) {
      toast.error(tr(`打开设置失败：${String(err)}`, `Could not open Settings: ${String(err)}`));
    }
  };

  return (
    <div className="lt-panel-card">
      {failed.length > 0 && (
        <div className="lt-review-bar">
          <div className="lt-batch-pending">
            <span>{tr("未确认生效", "Not verified")}</span>
            {failed.map((item) => (
              <span className="lt-snap-chip" key={item.target}
                title={"Err" in item.outcome ? item.outcome.Err : undefined}>
                {item.target}
                {!retryable.includes(item) && tr(" · 请重新核对", " · Recheck")}
              </span>
            ))}
          </div>
          {retryable.length > 0 && (
            <Button size="sm" variant="soft" disabled={busy} onClick={retry} icon={<RotateCcw size={12} />}>
              {tr(`重试 (${retryable.length})`, `Retry (${retryable.length})`)}
            </Button>
          )}
        </div>
      )}
      {missing.length > 0 && (
        <div className="lt-batch-pending">
          {tr("找不到指定应用，请重新选择", "App unavailable. Choose another app.")}
          {missing.map(({ target }) => <span key={target} className="lt-snap-chip">{target}</span>)}
        </div>
      )}
      {items.length > 0 && <>
        <div className="lt-review-bar">
          {syncTo
            ? tr(
                `点击格式会先更新「${syncTo.name}」。随后请在 Windows 设置中选择 ${report.app.display_name}。`,
                `Click a format to update “${syncTo.name}” first. Then choose ${report.app.display_name} in Windows Settings.`
              )
            : tr(
                `点击格式，在 Windows 设置中选择 ${report.app.display_name}。`,
                `Click a format and choose ${report.app.display_name} in Windows Settings.`
              )}
        </div>
        <div className="lt-batch-pending">
          {items.map((item) => (
            <Button key={item.target} size="sm" variant="secondary" disabled={busy}
              icon={<ExternalLink size={12} />} onClick={() => openSettings(item)}>
              {item.target}
            </Button>
          ))}
        </div>
      </>}
    </div>
  );
}
