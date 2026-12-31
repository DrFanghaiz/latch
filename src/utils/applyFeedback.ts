import type { AssocSummary, BatchApplyItem, BatchApplyReport } from "../types";

export function failedToApply({ outcome }: BatchApplyItem) {
  return "Err" in outcome || (outcome.Ok.kind === "applied" && !outcome.Ok.verified_match);
}

export function applyIssueSummary(
  rep: Pick<BatchApplyReport, "profile_sync_error" | "failed_count" | "missing_target_count" | "ucpd_protected_count">,
  tr: (zh: string, en: string) => string
): string {
  const { failed_count: failed, missing_target_count: missing, ucpd_protected_count: protectedCount } = rep;
  const parts: string[] = [];
  if (failed) parts.push(tr(`${failed} 项未确认生效`, `${failed} not verified`));
  if (missing) parts.push(tr(`${missing} 项找不到指定应用`, `apps unavailable for ${missing} formats`));
  if (protectedCount) parts.push(tr(`${protectedCount} 项需在 Windows 设置中确认`, `${protectedCount} need confirmation in Windows Settings`));
  if (rep.profile_sync_error) parts.push(tr(`配置同步失败，${rep.profile_sync_error}`, `Profile sync failed. ${rep.profile_sync_error}`));
  return parts.join(tr("，", ", "));
}

export function pendingSettingsItems(report: Pick<BatchApplyReport, "items"> | null, associations: AssocSummary[]) {
  if (!report) return [];
  const current = new Map(associations.map((a) => [a.target.toLowerCase(), a.effective_prog_id]));
  return report.items.flatMap((item) => {
    if (!("Ok" in item.outcome)) return [];
    const result = item.outcome.Ok;
    if (result.kind !== "ucpd_protected" && result.kind !== "unsupported_hash_version") return [];
    if (current.get(item.target.toLowerCase())?.toLowerCase() === item.expected_prog_id.toLowerCase()) {
      return [];
    }
    return [{ target: item.target, progId: item.expected_prog_id, uri: result.deeplink.uri }];
  });
}
