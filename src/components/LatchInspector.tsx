import { useEffect, useState } from "react";
import {
  Check,
  ExternalLink,
  FolderPlus,
  Loader2,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldOff,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  AssocProfile,
  AssocSummary,
  DeepLinkResult,
  DiffItem,
  GuardMode,
  ProgIdCandidate,
} from "../types";
import { AppIcon } from "./AppIcon";
import { Button, Sheet, toast } from "./ui";

interface LatchInspectorProps {
  target: string | null;
  summary: AssocSummary | null;
  diff: DiffItem | null;
  activeProfile: AssocProfile | null;
  stateVersion: number;
  onClose: () => void;
  onChanged: () => void;
  onOpenPortableRegister: (ext: string) => void;
}

type PolicyChoice = "off" | GuardMode;

function shortSub(cand: ProgIdCandidate): string {
  if (cand.executable) {
    const parts = cand.executable.split(/[\\/]/);
    return parts[parts.length - 1] || cand.executable;
  }
  if (cand.is_uwp) return "Microsoft Store 应用";
  return cand.prog_id;
}

export function LatchInspector({
  target,
  summary,
  diff,
  activeProfile,
  stateVersion,
  onClose,
  onChanged,
  onOpenPortableRegister,
}: LatchInspectorProps) {
  const { tr, categoryLabel } = useI18n();
  const [loading, setLoading] = useState(false);
  const [candidates, setCandidates] = useState<ProgIdCandidate[]>([]);
  const [liveSummary, setLiveSummary] = useState<AssocSummary | null>(null);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const [applyingProgId, setApplyingProgId] = useState<string | null>(null);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [ucpdBlock, setUcpdBlock] = useState<{
    progId: string;
    displayName: string;
    executable: string | null;
    deeplink: DeepLinkResult;
  } | null>(null);

  useEffect(() => {
    if (!target) {
      setLiveSummary(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setUcpdBlock(null);

    if (summary) {
      setLiveSummary(summary);
    } else {
      api
        .inspectTarget(target)
        .then((res) => {
          if (!cancelled) setLiveSummary(res);
        })
        .catch(() => {
          if (!cancelled) setLiveSummary(null);
        });
    }

    api
      .getCandidates(target)
      .then(async (list) => {
        if (cancelled) return;
        setCandidates(list);
        setLoading(false);
        const specs = list
          .map((c) => c.resolved_icon)
          .filter((s): s is string => Boolean(s));
        if (specs.length > 0) {
          const map = await api.getIconsBatch(specs);
          if (!cancelled) setIcons((prev) => ({ ...prev, ...map }));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoading(false);
          toast.error(`读取可选软件失败：${String(err)}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [target, summary, stateVersion]);

  const effectiveSummary = summary ?? liveSummary;

  const currentRule = target && activeProfile ? activeProfile.rules[target] ?? null : null;
  const currentPolicy: PolicyChoice = currentRule ? currentRule.guard_mode : "off";
  const isBroken = diff?.status === "drifted" || diff?.status === "unset";

  const handlePolicyChange = async (choice: PolicyChoice) => {
    if (!target || policyBusy) return;
    setPolicyBusy(true);
    try {
      if (choice === "off") {
        if (activeProfile && currentRule) {
          await api.removeRuleFromProfile(activeProfile.id, target);
          toast.info(`已取消 ${target} 的防篡改保护`);
          onChanged();
        }
        return;
      }

      if (!activeProfile) {
        if (!effectiveSummary?.effective_prog_id) {
          toast.warning(`${target} 尚未设置默认软件，请先在上方选择一个软件`);
          return;
        }
        const created = await api.captureProfile("我的配置", "", [target], true);
        if (choice !== "notify") {
          const rule = created.rules[target];
          if (rule) {
            await api.upsertRuleInProfile(created.id, target, {
              ...rule,
              guard_mode: choice,
            });
          }
        }
        toast.success(`已创建「我的配置」并保护 ${target}`);
        onChanged();
        return;
      }

      if (currentRule) {
        await api.upsertRuleInProfile(activeProfile.id, target, {
          ...currentRule,
          guard_mode: choice,
        });
      } else {
        if (!effectiveSummary?.effective_prog_id) {
          toast.warning(`${target} 尚未设置默认软件，请先在上方选择一个软件`);
          return;
        }
        await api.upsertRuleInProfile(activeProfile.id, target, {
          prog_id: effectiveSummary.effective_prog_id,
          display_name: effectiveSummary.display_name ?? effectiveSummary.effective_prog_id,
          executable_hint: effectiveSummary.executable
            ? effectiveSummary.executable.split(/[\\/]/).pop() ?? null
            : null,
          guard_mode: choice,
        });
      }

      if (effectiveSummary?.likely_ucpd_protected && choice === "auto_restore") {
        toast.info("此格式受 Windows 保护，被改写时将转为提醒并引导系统设置");
      }
      onChanged();
    } catch (err) {
      toast.error(`更新保护规则失败：${String(err)}`);
    } finally {
      setPolicyBusy(false);
    }
  };

  const handleRestoreOwner = async () => {
    if (!activeProfile || !target || !diff) return;
    setRestoring(true);
    try {
      const rep = await api.applyProfileById(activeProfile.id, true, [target]);
      if (rep.applied_count > 0) {
        toast.success(`${target} 已恢复为 ${diff.expected_display_name}`);
        onChanged();
      } else if (rep.ucpd_protected_count > 0) {
        toast.warning(`${target} 需在 Windows 设置确认，正在打开系统设置`);
        await api.openSettingsDeeplink(diff.deeplink.uri);
      } else {
        toast.info("当前已一致");
      }
    } catch (err) {
      toast.error(`恢复失败：${String(err)}`);
    } finally {
      setRestoring(false);
    }
  };

  const handleAcceptActual = async () => {
    if (!activeProfile || !target || !diff?.actual_prog_id) return;
    setPolicyBusy(true);
    try {
      await api.upsertRuleInProfile(activeProfile.id, target, {
        prog_id: diff.actual_prog_id,
        display_name: diff.actual_display_name ?? diff.actual_prog_id,
        executable_hint: effectiveSummary?.executable
          ? effectiveSummary.executable.split(/[\\/]/).pop() ?? null
          : null,
        guard_mode: diff.guard_mode,
      });
      toast.success(`已将 ${target} 的配置更新为 ${diff.actual_display_name ?? diff.actual_prog_id}`);
      onChanged();
    } catch (err) {
      toast.error(`更新失败：${String(err)}`);
    } finally {
      setPolicyBusy(false);
    }
  };

  const handleSelectCandidate = async (cand: ProgIdCandidate) => {
    if (!target || cand.is_current) return;
    setApplyingProgId(cand.prog_id);
    setUcpdBlock(null);
    const shouldSync = Boolean(activeProfile && currentRule);
    try {
      const res = await api.applySingle(target, cand.prog_id, shouldSync);
      if (res.outcome.kind === "applied") {
        if (res.outcome.verified_match) {
          toast.success(
            shouldSync
              ? `${target} 已切换为 ${cand.display_name}，并同步更新配置`
              : `${target} 已切换为 ${cand.display_name}`
          );
          onChanged();
        } else {
          toast.warning("已写入设置，但系统未立即生效");
        }
      } else if (
        res.outcome.kind === "ucpd_protected" ||
        res.outcome.kind === "unsupported_hash_version"
      ) {
        setUcpdBlock({
          progId: cand.prog_id,
          displayName: cand.display_name,
          executable: cand.executable,
          deeplink: res.outcome.deeplink,
        });
      } else if (res.outcome.kind === "target_prog_id_missing") {
        toast.error("该软件当前不可用");
      }
    } catch (err) {
      toast.error(`切换失败：${String(err)}`);
    } finally {
      setApplyingProgId(null);
    }
  };

  const handleOpenUcpdSettings = async () => {
    if (!ucpdBlock || !target) return;
    if (activeProfile && currentRule) {
      try {
        await api.upsertRuleInProfile(activeProfile.id, target, {
          prog_id: ucpdBlock.progId,
          display_name: ucpdBlock.displayName,
          executable_hint: ucpdBlock.executable
            ? ucpdBlock.executable.split(/[\\/]/).pop() ?? null
            : null,
          guard_mode: currentRule.guard_mode,
        });
        toast.info(`已同步配置目标为 ${ucpdBlock.displayName}，请在系统设置中确认`);
        onChanged();
      } catch {
        // still open settings
      }
    }
    await api.openSettingsDeeplink(ucpdBlock.deeplink.uri);
  };

  return (
    <Sheet
      open={Boolean(target)}
      onClose={onClose}
      title={
        <>
          {target && <span className="das-ext">{target}</span>}
          {effectiveSummary ? (
            <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-muted)" }}>
              {categoryLabel(effectiveSummary.category)}
            </span>
          ) : (
            <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-muted)" }}>
              {tr("自定义格式", "Custom")}
            </span>
          )}
        </>
      }
      footer={
        <>
          {target && target.startsWith(".") ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<FolderPlus size={14} />}
              onClick={() => {
                const ext = target;
                onClose();
                onOpenPortableRegister(ext);
              }}
            >
              {tr("添加本地便携 .exe", "Add portable .exe")}
            </Button>
          ) : (
            <span />
          )}

          {effectiveSummary?.likely_ucpd_protected && effectiveSummary.deeplink && (
            <Button
              variant="secondary"
              size="sm"
              icon={<ExternalLink size={13} />}
              onClick={() => api.openSettingsDeeplink(effectiveSummary.deeplink!.uri)}
            >
              {tr("Windows 设置", "Windows Settings")}
            </Button>
          )}
        </>
      }
    >
      {/* Top Recovery Strip (only when drifted/unset) */}
      {isBroken && diff && (
        <div className="lt-inspector-drift">
          <div style={{ fontSize: 12.5, color: "var(--text-primary)", lineHeight: 1.5 }}>
            {tr("配置为 ", "Expected ")}
            <strong>{diff.expected_display_name}</strong>
            {diff.status === "unset"
              ? tr("，当前关联已清空", " — currently cleared")
              : tr(
                  `，现被 ${diff.actual_display_name ?? "其他软件"} 接管`,
                  `, currently ${diff.actual_display_name ?? "another app"}`
                )}
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Button
              size="sm"
              variant="primary"
              loading={restoring}
              icon={<RotateCcw size={12} />}
              onClick={handleRestoreOwner}
            >
              {tr(`恢复为 ${diff.expected_display_name}`, `Restore ${diff.expected_display_name}`)}
            </Button>
            {diff.status === "drifted" && diff.actual_prog_id && (
              <Button
                size="sm"
                variant="secondary"
                disabled={policyBusy}
                onClick={handleAcceptActual}
              >
                {tr("保留当前应用", "Keep current")}
              </Button>
            )}
          </div>
        </div>
      )}

      {/* UCPD guidance when direct switch is blocked */}
      {ucpdBlock && (
        <div className="das-banner warning">
          <div className="das-banner-main">
            <ShieldAlert size={15} style={{ flexShrink: 0 }} />
            <span>{tr("受系统保护，请在 Windows 设置中确认", "OS-protected format — confirm in Windows Settings")}</span>
          </div>
          <div>
            <Button
              variant="secondary"
              size="sm"
              icon={<ExternalLink size={13} />}
              onClick={handleOpenUcpdSettings}
            >
              {activeProfile && currentRule
                ? tr(`同步配置并打开设置 · ${ucpdBlock.displayName}`, `Sync & open Settings · ${ucpdBlock.displayName}`)
                : tr(`打开系统设置 · ${ucpdBlock.displayName}`, `Open Settings · ${ucpdBlock.displayName}`)}
            </Button>
          </div>
        </div>
      )}

      {/* Zone 1: Default App Switcher (Primary User Intent FIRST) */}
      <div className="lt-inspector-block">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span className="lt-inspector-label">{tr("默认打开方式", "Default app")}</span>
          <span style={{ fontSize: 11.5, color: "var(--text-muted)" }} className="das-tabular">
            {tr(`${candidates.length} 个可选`, `${candidates.length} available`)}
          </span>
        </div>

        {loading ? (
          <div className="das-card">
            {[0, 1, 2].map((i) => (
              <div key={i} className="das-skeleton-row">
                <div className="das-skel" style={{ width: 26, height: 26, borderRadius: 6 }} />
                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 5 }}>
                  <div className="das-skel" style={{ width: "52%", height: 13 }} />
                  <div className="das-skel" style={{ width: "36%", height: 10 }} />
                </div>
              </div>
            ))}
          </div>
        ) : candidates.length === 0 ? (
          <div className="das-empty" style={{ padding: "24px 16px" }}>
            <div className="das-empty-title">暂无可选软件</div>
            <div className="das-empty-desc">可点击左下角添加本地 .exe 程序。</div>
          </div>
        ) : (
          <div className="das-cand-list">
            {candidates.map((cand) => {
              const busy = applyingProgId === cand.prog_id;
              return (
                <button
                  key={cand.prog_id}
                  type="button"
                  className={`das-cand-item ${cand.is_current ? "current" : ""}`}
                  disabled={applyingProgId !== null}
                  onClick={() => handleSelectCandidate(cand)}
                >
                  <div className="das-app" style={{ flex: 1 }}>
                    <AppIcon
                      dataUrl={cand.resolved_icon ? icons[cand.resolved_icon] : undefined}
                      alt={cand.display_name}
                      size={26}
                    />
                    <div className="das-app-info">
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span className="das-app-name">{cand.display_name}</span>
                        {cand.is_uwp && <span className="das-pill neutral">{tr("商店", "Store")}</span>}
                        {cand.is_custom && <span className="das-pill accent">{tr("便携", "Portable")}</span>}
                      </div>
                      <span
                        className={`das-app-sub ${cand.executable ? "das-mono" : ""}`}
                        title={cand.executable ?? cand.prog_id}
                      >
                        {shortSub(cand)}
                      </span>
                    </div>
                  </div>

                  <div style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
                    {busy ? (
                      <Loader2 size={14} className="das-spin" color="var(--accent-text)" />
                    ) : cand.is_current ? (
                      <span className="das-pill accent">
                        <Check size={11} strokeWidth={2.4} /> {tr("当前", "Current")}
                      </span>
                    ) : (
                      <span style={{ fontSize: 12, color: "var(--accent-text)", fontWeight: 500 }}>
                        {tr("切换", "Use")}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Zone 2: Anti-Tamper Protection */}
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <span className="lt-inspector-label">{tr("防篡改保护", "Tamper protection")}</span>
          {isBroken ? (
            <span className="das-pill danger">
              {tr("已被修改 · ", "Modified · ")}
              {activeProfile?.name}
            </span>
          ) : currentPolicy !== "off" ? (
            <span className="das-pill accent">
              <Shield size={10} /> {tr("已保护 · ", "Guarded · ")}
              {activeProfile?.name}
            </span>
          ) : (
            <span className="das-pill neutral">
              <ShieldOff size={10} /> {tr("未保护", "Off")}
            </span>
          )}
        </div>

        <div className="lt-policy-grid" role="group" aria-label={tr("防篡改保护方式", "Protection mode")}>
          {(
            [
              { value: "off", label: tr("不保护", "Off") },
              { value: "notify", label: tr("仅提醒", "Notify") },
              { value: "auto_restore", label: tr("自动恢复", "Auto") },
              { value: "record_only", label: tr("仅记录", "Log") },
            ] as { value: PolicyChoice; label: string }[]
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              disabled={policyBusy}
              className={`lt-policy-btn ${currentPolicy === opt.value ? "active" : ""}`}
              onClick={() => handlePolicyChange(opt.value)}
            >
              <span>{opt.label}</span>
            </button>
          ))}
        </div>

        <div style={{ fontSize: 11.5, color: "var(--text-muted)", lineHeight: 1.45 }}>
          {currentPolicy === "off"
            ? tr("不监控此格式", "Not monitored")
            : currentPolicy === "auto_restore"
            ? tr("被修改时自动恢复（高频冲突时自动转为提醒）", "Auto-restore when changed (falls back to notify on rapid loops)")
            : currentPolicy === "record_only"
            ? tr("仅记入日志，不弹窗", "Log changes silently without alerts")
            : tr("被修改时提醒并支持一键恢复", "Alert when changed with 1-click restore")}
        </div>
      </div>
    </Sheet>
  );
}
