import { useEffect, useState } from "react";
import {
  Check,
  ExternalLink,
  FolderPlus,
  Loader2,
  Pause,
  Play,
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
  pausedSeconds: number;
  onPauseChange: () => Promise<unknown>;
  onClose: () => void;
  onChanged: () => void;
  restoring: boolean;
  onRestoreOne: (item: DiffItem) => void;
  onOpenPortableRegister: (ext: string) => void;
}

type PolicyChoice = "off" | GuardMode;

function shortSub(cand: ProgIdCandidate, storeLabel: string): string {
  if (cand.executable) {
    const parts = cand.executable.split(/[\\/]/);
    return parts[parts.length - 1] || cand.executable;
  }
  if (cand.is_uwp) return storeLabel;
  return cand.prog_id;
}

export function LatchInspector({
  target,
  summary,
  diff,
  activeProfile,
  stateVersion,
  pausedSeconds,
  onPauseChange,
  onClose,
  onChanged,
  restoring,
  onRestoreOne,
  onOpenPortableRegister,
}: LatchInspectorProps) {
  const { tr, categoryLabel } = useI18n();
  const [loading, setLoading] = useState(false);
  const [candidates, setCandidates] = useState<ProgIdCandidate[]>([]);
  const [candidateError, setCandidateError] = useState(false);
  const [liveSummary, setLiveSummary] = useState<AssocSummary | null>(null);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const [iconResetTick, setIconResetTick] = useState(0);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api.onIconsReset(() => {
      if (disposed) return;
      setIcons({});
      setIconResetTick((n) => n + 1);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  const [applyingProgId, setApplyingProgId] = useState<string | null>(null);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [ucpdBlock, setUcpdBlock] = useState<{
    progId: string;
    displayName: string;
    executable: string | null;
    deeplink: DeepLinkResult;
  } | null>(null);

  useEffect(() => {
    setUcpdBlock(null);
  }, [target, activeProfile?.id]);

  const needsSummary = !summary ||
    (summary.likely_ucpd_protected && Boolean(summary.effective_prog_id) && !summary.deeplink);
  useEffect(() => {
    setCandidates([]);
    setCandidateError(false);
    setLiveSummary(null);
    if (!target) return;
    let cancelled = false;
    setLoading(true);

    if (needsSummary) {
      api
        .inspectTarget(target)
        .then((res) => {
          if (!cancelled) setLiveSummary(res);
        })
        .catch((err) => {
          if (!cancelled) toast.error(tr(`无法读取 ${target} 的默认应用，${err}`, `Could not read the default for ${target}. ${err}`));
        });
    }

    api
      .getCandidates(target)
      .then((list) => {
        if (cancelled) return;
        setCandidates(list);
        setUcpdBlock((prev) => prev && list.some((c) =>
          !c.is_current && c.prog_id.toLowerCase() === prev.progId.toLowerCase()
        ) ? prev : null);
        setLoading(false);
        const specs = list
          .map((c) => c.resolved_icon)
          .filter((s): s is string => Boolean(s));
        if (specs.length > 0) {
          api.getIconsBatch(specs).then((map) => {
            if (!cancelled) setIcons((prev) => ({ ...prev, ...map }));
          }).catch((err) => console.warn("无法加载软件图标", err));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoading(false);
          setCandidateError(true);
          toast.error(tr(`无法读取可选应用，${err}`, `Could not load available apps. ${err}`));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [target, needsSummary, stateVersion, iconResetTick, tr]);

  const effectiveSummary = needsSummary && liveSummary?.target === target ? liveSummary : summary;

  const currentRule = target && activeProfile ? activeProfile.rules[target] ?? null : null;
  const currentPolicy: PolicyChoice = currentRule ? currentRule.guard_mode : "off";
  const isBroken = diff?.status === "drifted" || diff?.status === "unset";

  const paused = pausedSeconds > 0;
  const togglePause = async () => {
    if (!activeProfile || !target || policyBusy) return;
    setPolicyBusy(true);
    try {
      await api.setTargetPaused(activeProfile.id, target, !paused);
      await onPauseChange();
    } catch (err) {
      toast.error(tr(`无法更改暂停状态，${err}`, `Could not change pause status. ${err}`));
    } finally {
      setPolicyBusy(false);
    }
  };

  const handlePolicyChange = async (choice: PolicyChoice) => {
    if (!target || policyBusy) return;
    setPolicyBusy(true);
    try {
      if (choice === "off") {
        if (activeProfile && currentRule) {
          await api.removeRuleFromProfile(activeProfile.id, target);
          toast.info(tr(`已从「${activeProfile.name}」移除 ${target}，默认应用保持不变`, `Removed ${target} from “${activeProfile.name}”. The default app is unchanged.`));
          onChanged();
        }
        return;
      }

      if (!activeProfile) {
        if (!effectiveSummary?.effective_prog_id) {
          toast.warning(tr(`请先为 ${target} 选择默认应用`, `Choose a default app for ${target} first`));
          return;
        }
        const created = await api.captureProfile(tr("我的配置", "My profile"), "", [target], true);
        if (choice !== "notify") {
          const rule = created.rules[target];
          if (rule) {
            await api.upsertRuleInProfile(created.id, target, {
              ...rule,
              guard_mode: choice,
            });
          }
        }
        toast.success(tr(`已启用「${created.name}」并保存 ${target} 的打开方式`, `Activated “${created.name}” and saved the default for ${target}`));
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
          toast.warning(tr(`请先为 ${target} 选择默认应用`, `Choose a default app for ${target} first`));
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
        toast.info(tr("此格式可能需要在 Windows 设置中手动确认", "Windows may ask you to confirm this format in Settings"));
      }
      onChanged();
    } catch (err) {
      toast.error(tr(`无法更新保护规则，${err}`, `Could not update the rule. ${err}`));
    } finally {
      setPolicyBusy(false);
    }
  };

  const handleAcceptActual = async () => {
    if (!activeProfile || !target || !diff?.actual_prog_id) return;
    setPolicyBusy(true);
    try {
      await api.upsertRuleInProfile(activeProfile.id, target, {
        ...currentRule,
        prog_id: diff.actual_prog_id,
        display_name: diff.actual_display_name ?? diff.actual_prog_id,
        executable_hint: effectiveSummary?.executable
          ? effectiveSummary.executable.split(/[\\/]/).pop() ?? null
          : null,
        guard_mode: diff.guard_mode,
      });
      const name = diff.actual_display_name ?? diff.actual_prog_id;
      toast.success(tr(`已将 ${target} 当前使用的 ${name} 存入「${activeProfile.name}」`, `Saved ${name} for ${target} in “${activeProfile.name}”`));
      onChanged();
    } catch (err) {
      toast.error(tr(`无法更新配置，${err}`, `Could not update the profile. ${err}`));
    } finally {
      setPolicyBusy(false);
    }
  };

  const handleSelectCandidate = async (cand: ProgIdCandidate) => {
    if (!target || cand.is_current) return;
    setApplyingProgId(cand.prog_id);
    setUcpdBlock(null);
    const syncProfileId = activeProfile && currentRule && !paused ? activeProfile.id : null;
    try {
      const res = await api.applySingle(target, cand.prog_id, syncProfileId);
      if (res.outcome.kind === "applied") {
        if (res.outcome.verified_match) {
          toast.success(
            res.updated_active_profile
              ? tr(`${target} 已改用 ${cand.display_name}，并更新当前配置`, `${target} now uses ${cand.display_name}. Profile updated.`)
              : tr(`${target} 已改用 ${cand.display_name}`, `${target} now uses ${cand.display_name}`)
          );
          onChanged();
        } else {
          toast.warning(tr(`尚未确认 ${target} 已改用 ${cand.display_name}，请刷新核对`, `Could not verify ${cand.display_name} for ${target}. Refresh to check.`));
          onChanged();
        }
      } else if (res.outcome.kind === "already_matched") {
        toast.info(tr("当前已使用此软件", "Already using this app"));
        onChanged();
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
        toast.error(tr("找不到此应用，请重新选择", "App unavailable. Choose another app."));
      }
    } catch (err) {
      toast.error(tr(`无法更改默认应用，${err}`, `Could not change the default app. ${err}`));
    } finally {
      setApplyingProgId(null);
    }
  };

  const handleOpenUcpdSettings = async () => {
    if (!ucpdBlock || !target) return;
    if (activeProfile && currentRule && !paused) {
      try {
        await api.upsertRuleInProfile(activeProfile.id, target, {
          ...currentRule,
          prog_id: ucpdBlock.progId,
          display_name: ucpdBlock.displayName,
          executable_hint: ucpdBlock.executable
            ? ucpdBlock.executable.split(/[\\/]/).pop() ?? null
            : null,
          guard_mode: currentRule.guard_mode,
        });
        toast.info(tr(`配置已更新，请在 Windows 设置中选择 ${ucpdBlock.displayName}`, `Profile updated. Choose ${ucpdBlock.displayName} in Windows Settings.`));
        onChanged();
      } catch (err) {
        toast.error(tr(`无法更新配置，${err}`, `Could not update the profile. ${err}`));
        return;
      }
    }
    try {
      await api.openSettingsDeeplink(ucpdBlock.deeplink.uri);
    } catch (err) {
      toast.error(tr(`无法打开 Windows 设置，${err}`, `Could not open Windows Settings. ${err}`));
    }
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
            {diff.status === "unset"
              ? tr("尚未设置默认应用", "No default app")
              : tr(`当前使用 ${diff.actual_display_name ?? diff.actual_prog_id}`, `Currently using ${diff.actual_display_name ?? diff.actual_prog_id}`)}
            {tr(`，配置「${activeProfile?.name}」中使用 `, `. “${activeProfile?.name}” uses `)}
            <strong>{diff.expected_display_name}</strong>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Button
              size="sm"
              variant="primary"
              loading={restoring}
              icon={<RotateCcw size={12} />}
              disabled={policyBusy}
              onClick={() => onRestoreOne(diff)}
            >
              {diff.status === "unset" ? tr("按配置设置", "Use saved app") : tr("按配置改回", "Use saved app")}
            </Button>
            {diff.status === "drifted" && diff.actual_prog_id && (
              <Button
                size="sm"
                variant="secondary"
                disabled={policyBusy || restoring}
                onClick={handleAcceptActual}
              >
                {tr("用当前应用更新配置", "Save current to profile")}
              </Button>
            )}
          </div>
        </div>
      )}

      {/* UCPD guidance when direct switch is blocked */}
      {ucpdBlock && !candidateError && (
        <div className="das-banner warning">
          <div className="das-banner-main">
            <ShieldAlert size={15} style={{ flexShrink: 0 }} />
            <span>{tr(`请在 Windows 设置中为 ${target} 选择 ${ucpdBlock.displayName}`, `Choose ${ucpdBlock.displayName} for ${target} in Windows Settings`)}</span>
          </div>
          <div>
            <Button
              variant="secondary"
              size="sm"
              icon={<ExternalLink size={13} />}
              disabled={loading}
              onClick={handleOpenUcpdSettings}
            >
              {activeProfile && currentRule && !paused
                ? tr("先更新配置，再打开设置", "Update profile and open Settings")
                : tr("打开 Windows 设置", "Open Windows Settings")}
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
            {paused ? tr("临时更换，配置不变", "Temporary switch · profile unchanged") : currentRule ? tr("更换后同时更新配置", "Switching also updates the profile") : tr(`${candidates.length} 个可选`, `${candidates.length} available`)}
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
        ) : candidateError ? (
          <div className="das-empty" role="alert">
            {tr("读取可选软件失败，请重新打开此格式", "Could not load apps. Reopen this format to retry.")}
          </div>
        ) : candidates.length === 0 ? (
          <div className="das-empty" style={{ padding: "24px 16px" }}>
            <div className="das-empty-title">{tr("暂无可选应用", "No available apps")}</div>
            <div className="das-empty-desc">{tr("可在下方添加本地 .exe 程序。", "Add a local .exe below.")}</div>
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
                  disabled={applyingProgId !== null || policyBusy}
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
                        {shortSub(cand, tr("Microsoft Store 应用", "Microsoft Store app"))}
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
            <span className="das-pill danger" title={activeProfile?.name}>
              {tr("与配置不同 · ", "Mismatch · ")}
              <span className="lt-profile-name">{activeProfile?.name}</span>
            </span>
          ) : currentPolicy !== "off" ? (
            <span className="das-pill accent" title={activeProfile?.name}>
              <Shield size={10} /> {tr("已加入 · ", "In profile · ")}
              <span className="lt-profile-name">{activeProfile?.name}</span>
            </span>
          ) : (
            <span className="das-pill neutral">
              <ShieldOff size={10} /> {tr("未加入配置", "Not in profile")}
            </span>
          )}
        </div>

        <div className="lt-policy-grid" role="group" aria-label={tr("防篡改保护方式", "Protection mode")}>
          {(
            [
              { value: "off", label: currentRule ? tr("移出配置", "Remove") : tr("不保护", "Off") },
              { value: "notify", label: tr("仅提醒", "Notify") },
              { value: "auto_restore", label: tr("自动改回", "Auto-restore") },
              { value: "record_only", label: tr("仅记录", "Log") },
            ] as { value: PolicyChoice; label: string }[]
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              disabled={policyBusy}
              className={`lt-policy-btn ${currentPolicy === opt.value ? "active" : ""}`}
              aria-pressed={currentPolicy === opt.value}
              onClick={() => handlePolicyChange(opt.value)}
            >
              <span>{opt.label}</span>
            </button>
          ))}
        </div>

        <div style={{ fontSize: 11.5, color: "var(--text-muted)", lineHeight: 1.45 }}>
          {paused ? (currentPolicy === "auto_restore"
            ? tr(`暂停结束后，将尝试自动改回 ${currentRule?.display_name}。`, `When the pause ends, Latch will try to restore ${currentRule?.display_name}.`)
            : tr("暂停期间不提醒、不记录。暂停结束后按原规则检查。", "Alerts and logging resume with the saved rule when the pause ends."))
            : currentPolicy === "off"
            ? tr("选择保护方式后，会将当前默认应用存入配置。", "Choose a protection mode to save the current app in a profile.")
            : currentPolicy === "auto_restore"
            ? tr(`默认应用变化时，自动改回配置中的 ${currentRule?.display_name}。`, `When the default changes, restore ${currentRule?.display_name} from the profile.`)
            : currentPolicy === "record_only"
            ? tr("只记录差异，不提醒，也不更改默认应用。", "Log differences without alerts or changes to defaults.")
            : tr("发现差异时提醒你，由你决定是否按配置改回。", "Get an alert and decide whether to use the saved app.")}
        </div>
        {currentRule && (
          <Button size="sm" variant="secondary" onClick={togglePause} disabled={policyBusy || applyingProgId !== null}
            icon={paused ? <Play size={13} /> : <Pause size={13} />}>
            {paused
              ? tr(`结束暂停 · 还剩 ${Math.ceil(pausedSeconds / 60)} 分钟`, `Resume now · ${Math.ceil(pausedSeconds / 60)} min left`)
              : tr(`仅暂停 ${target} 的保护 15 分钟`, `Pause protection for ${target} for 15 min`)}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
