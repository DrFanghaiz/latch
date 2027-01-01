import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ExternalLink,
  FileX2,
  FolderPlus,
  Loader2,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import { useChanges } from "./ChangeHistory";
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
import { Button, Sheet, toast, useAnchoredPosition, useDialog } from "./ui";
import "./LatchInspector.css";

interface LatchInspectorProps {
  anchor: HTMLButtonElement | null;
  onExpand: () => void;
  target: string | null;
  summary: AssocSummary | null;
  diff: DiffItem | null;
  activeProfile: AssocProfile | null;
  stateVersion: number;
  pausedSeconds: number;
  background: "off" | "paused" | "active";
  onPauseChange: () => Promise<unknown>;
  onClose: () => void;
  onChanged: () => void;
  restoring: boolean;
  onRestoreOne: (item: DiffItem) => void;
  onAcceptActual: (item: DiffItem) => void;
  onOpenPortableRegister: (ext: string) => void;
}

type PolicyChoice = "off" | GuardMode;

export function LatchInspector({
  anchor,
  onExpand,
  target,
  summary,
  diff,
  activeProfile,
  stateVersion,
  pausedSeconds,
  background,
  onPauseChange,
  onClose,
  onChanged,
  restoring,
  onRestoreOne,
  onAcceptActual,
  onOpenPortableRegister,
}: LatchInspectorProps) {
  const { noteDefaults, noteRules, notePending } = useChanges();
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
  const guideRef = useRef<HTMLDivElement>(null);
  const [ucpdBlock, setUcpdBlock] = useState<{
    progId: string;
    displayName: string;
    executable: string | null;
    deeplink: DeepLinkResult;
  } | null>(null);

  useEffect(() => {
    setUcpdBlock(null);
  }, [target, activeProfile?.id]);

  useEffect(() => {
    if (ucpdBlock) guideRef.current?.scrollIntoView({ block: "nearest" });
  }, [ucpdBlock]);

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

  const currentMissing = effectiveSummary?.executable_missing ?? diff?.actual_executable_missing;
  const missingName = effectiveSummary?.display_name ?? effectiveSummary?.effective_prog_id ?? diff?.actual_display_name;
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
    if (!target || policyBusy || choice === currentPolicy) return;
    setPolicyBusy(true);
    try {
      if (choice === "off") {
        if (activeProfile && currentRule) {
          const updated = await api.removeRuleFromProfile(activeProfile.id, target);
          noteRules(activeProfile, updated, [target], tr(`已从「${activeProfile.name}」移除 ${target}，默认应用保持不变`, `Removed ${target} from “${activeProfile.name}”. The default app is unchanged.`));
          onChanged();
        }
        return;
      }

      if (!activeProfile) {
        if (!effectiveSummary?.effective_prog_id || currentMissing) {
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

      let updated: AssocProfile;
      if (currentRule) {
        updated = await api.upsertRuleInProfile(activeProfile.id, target, {
          ...currentRule,
          guard_mode: choice,
        });
      } else {
        if (!effectiveSummary?.effective_prog_id || currentMissing) {
          toast.warning(tr(`请先为 ${target} 选择默认应用`, `Choose a default app for ${target} first`));
          return;
        }
        updated = await api.upsertRuleInProfile(activeProfile.id, target, {
          prog_id: effectiveSummary.effective_prog_id,
          display_name: effectiveSummary.display_name ?? effectiveSummary.effective_prog_id,
          executable_hint: effectiveSummary.executable
            ? effectiveSummary.executable.split(/[\\/]/).pop() ?? null
            : null,
          guard_mode: choice,
        });
      }

      noteRules(activeProfile, updated, [target], tr(`已更新 ${target} 的保护方式`, `Updated protection for ${target}`));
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

  const handleSelectCandidate = async (cand: ProgIdCandidate) => {
    if (!target || cand.is_current) return;
    setApplyingProgId(cand.prog_id);
    setUcpdBlock(null);
    const syncProfileId = activeProfile && currentRule && !paused ? activeProfile.id : null;
    try {
      const res = await api.applySingle(target, cand.prog_id, syncProfileId);
      notePending([{
        target,
        expected_prog_id: cand.prog_id,
        previous_prog_id: effectiveSummary?.effective_prog_id ?? null,
        outcome: { Ok: res.outcome },
      }]);
      if (res.outcome.kind === "applied") {
        if (res.outcome.verified_match) {
          if (res.profile_sync_error) {
            noteDefaults(res);
            toast.warning(tr(`${target} 已改用 ${cand.display_name}，配置同步失败。${res.profile_sync_error}`,
              `${target} now uses ${cand.display_name}. Profile sync failed. ${res.profile_sync_error}`));
          } else noteDefaults(res,
            res.updated_active_profile
              ? tr(`${target} 已改用 ${cand.display_name}，并更新当前配置`, `${target} now uses ${cand.display_name}. Profile updated.`)
              : tr(`${target} 已改用 ${cand.display_name}`, `${target} now uses ${cand.display_name}`)
          );
          if (anchor) onClose();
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
        onExpand();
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
        const updated = await api.upsertRuleInProfile(activeProfile.id, target, {
          ...currentRule,
          prog_id: ucpdBlock.progId,
          display_name: ucpdBlock.displayName,
          executable_hint: ucpdBlock.executable
            ? ucpdBlock.executable.split(/[\\/]/).pop() ?? null
            : null,
          guard_mode: currentRule.guard_mode,
        });
        noteRules(activeProfile, updated, [target], tr(`配置已更新，请在 Windows 设置中选择 ${ucpdBlock.displayName}`, `Profile updated. Choose ${ucpdBlock.displayName} in Windows Settings.`));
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

  const canAddApp = target?.startsWith(".");
  const settingsUri = currentMissing ? "ms-settings:defaultapps"
    : effectiveSummary?.likely_ucpd_protected && effectiveSummary.deeplink?.uri;
  const current = candidates.find((c) => c.is_current && c.prog_id.toLowerCase() === diff?.actual_prog_id?.toLowerCase());
  const saved = candidates.find((c) => c.prog_id.toLowerCase() === diff?.expected_prog_id.toLowerCase());
  // Keep a missing program visible as diagnostic information, never as a choice.
  const choices = candidates.filter((c) => c.is_current ? !currentMissing && !(isBroken && current)
    : c.is_valid !== false && !(isBroken && c === saved));
  const nameCounts = new Map<string, number>();
  for (const { display_name } of candidates) {
    nameCounts.set(display_name, (nameCounts.get(display_name) ?? 0) + 1);
  }
  const profile = activeProfile?.name;
  const busy = applyingProgId !== null || policyBusy || restoring;
  const syncNote = paused
    ? tr("临时更换，配置不变", "Temporary change · profile unchanged")
    : currentRule
    ? tr(`同时更新配置「${profile}」`, `Also updates “${profile}”`)
    : null;
  const pauseLabel = paused
    ? tr(`结束暂停 · 剩 ${Math.ceil(pausedSeconds / 60)} 分钟`, `Resume now · ${Math.ceil(pausedSeconds / 60)} min left`)
    : tr(`仅暂停 ${target} 的保护 15 分钟`, `Pause protection for ${target} for 15 min`);

  const candidateList = (
    <>
        {loading ? (
          <div aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="das-skeleton-row">
                <div className="das-skel" style={{ width: 24, height: 24 }} />
                <div className="das-skel" style={{ width: "48%", height: 12 }} />
              </div>
            ))}
          </div>
        ) : candidateError ? (
          <div className="lt-format-empty" role="alert">
            {tr("读取可选软件失败，请重新打开此格式。", "Could not load apps. Reopen this format to retry.")}
          </div>
        ) : choices.length === 0 ? (
          <div className="lt-format-empty">
            {canAddApp && !anchor
              ? tr("暂无其他应用，可在下方添加便携软件。", "No other apps found. Add a portable app below.")
              : tr("暂无其他可选应用。", "No other apps available.")}
          </div>
        ) : (
          <div className="das-cand-list">
            {choices.map((cand) => {
              const path = cand.executable ?? cand.prog_id;
              const duplicate = nameCounts.get(cand.display_name) !== 1;
              return (
                <button
                  key={cand.prog_id}
                  type="button"
                  className={`das-cand-item ${cand.is_current ? "current" : ""}`}
                  disabled={busy || cand.is_current}
                  aria-current={cand.is_current || undefined}
                  title={`${cand.display_name}\n${path}`}
                  aria-label={cand.is_current ? tr(`当前使用 ${cand.display_name}`, `Current · ${cand.display_name}`) : tr(`改用 ${cand.display_name} 打开 ${target}`, `Use ${cand.display_name} for ${target}`)}
                  onClick={() => handleSelectCandidate(cand)}
                >
                  <span className="das-app">
                    <AppIcon size={24} name={cand.display_name} dataUrl={cand.resolved_icon ? icons[cand.resolved_icon] : undefined} />
                    <span className="das-app-info">
                      <span className="das-app-name">{cand.display_name}</span>
                      {duplicate && <span className="das-app-sub">{path}</span>}
                    </span>
                    {(cand.is_custom || cand.is_uwp) && (
                      <span className="lt-app-origin">{cand.is_custom ? tr("便携", "Portable") : tr("商店", "Store")}</span>
                    )}
                  </span>
                  <span className="lt-app-action">
                    {applyingProgId === cand.prog_id ? (
                      <Loader2 size={14} className="das-spin" aria-label={tr("正在更换", "Switching")} />
                    ) : cand.is_current ? (
                      <><Check size={14} />{tr("当前", "Current")}</>
                    ) : tr("设为默认", "Set default")}
                  </span>
                </button>
              );
            })}
          </div>
        )}
    </>
  );
  if (anchor && target) {
    return <InlineChooser anchor={anchor} busy={busy} onClose={onClose}>
      <div className="lt-choice-caption">
        <strong>{target}</strong>{syncNote && <span>{syncNote}</span>}
      </div>
      {isBroken && current && !currentMissing && <div className="lt-choice-current">
        <Check size={14} />{tr(`当前使用 ${current.display_name}`, `Currently using ${current.display_name}`)}
      </div>}
      {isBroken && diff && <Button variant="ghost" size="sm" icon={<RotateCcw size={14} />}
        disabled={busy} onClick={() => { onClose(); onRestoreOne(diff); }}>
        {tr(`改回 ${diff.expected_display_name}`, `Restore ${diff.expected_display_name}`)}
      </Button>}
      {candidateList}
      <Button size="sm" variant="ghost" disabled={busy} onClick={onExpand}>
        {tr("更多选项与保护设置…", "More options and protection…")}
      </Button>
    </InlineChooser>;
  }

  return (
    <Sheet
      open={Boolean(target)}
      onClose={() => !busy && onClose()}
      className="lt-inspector"
      title={
        <>
          <span className="lt-format-name" title={target ?? undefined}>{target}</span>
          <span className="lt-format-category">
            {effectiveSummary ? categoryLabel(effectiveSummary.category) : tr("自定义格式", "Custom")}
          </span>
          {isBroken && (
            <span className="lt-format-status">
              <span className="lt-status-dot alert" aria-hidden="true" />
              {tr("与配置不同", "Differs from profile")}
            </span>
          )}
        </>
      }
      footer={(canAddApp || settingsUri) && (
        <>
          {canAddApp && target ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<FolderPlus size={14} />}
              title={tr(`为 ${target} 添加本地 .exe 文件`, `Add a local .exe for ${target}`)}
              onClick={() => {
                onClose();
                onOpenPortableRegister(target);
              }}
            >
              {tr("添加便携软件…", "Add portable app…")}
            </Button>
          ) : <span />}
          {settingsUri && (
            <Button
              variant="secondary"
              size="sm"
              icon={<ExternalLink size={13} />}
              onClick={() => api.openSettingsDeeplink(settingsUri).catch((err) =>
                toast.error(tr(`无法打开 Windows 设置，${err}`, `Could not open Windows Settings. ${err}`))
              )}
            >
              {tr("Windows 设置", "Windows Settings")}
            </Button>
          )}
        </>
      )}
    >
      {isBroken && diff && (
        <section className="lt-compare-apps">
          <div>
            <span className="lt-compare-label">{tr("当前默认应用", "Current default")}</span>
            <div className="das-app" title={current?.executable ?? diff.actual_display_name ?? diff.actual_prog_id ?? undefined}>
              {diff.actual_prog_id && (
                <AppIcon size={22} name={diff.actual_display_name ?? diff.actual_prog_id}
                  dataUrl={current?.resolved_icon ? icons[current.resolved_icon] : undefined} />
              )}
              <span className="das-app-name">
                {diff.actual_display_name ?? diff.actual_prog_id ?? tr("未设置", "Not set")}
              </span>
            </div>
            {currentMissing && <span className="lt-format-note">{tr("程序文件缺失", "Program file missing")}</span>}
            {diff.status === "drifted" && diff.actual_prog_id && !currentMissing && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => onAcceptActual(diff)}
                title={tr(`将当前应用存入「${profile}」，不更改 Windows 默认应用`, `Save this app to “${profile}” without changing Windows defaults`)}
              >
                {tr("将当前应用存入配置", "Save to profile")}
              </Button>
            )}
          </div>
          <div>
            <span className="lt-compare-label" title={profile}>
              {tr(`配置 · ${profile}`, `Profile · ${profile}`)}
            </span>
            <div className="das-app" title={saved?.executable ?? diff.expected_display_name}>
              <AppIcon size={22} name={diff.expected_display_name}
                dataUrl={saved?.resolved_icon ? icons[saved.resolved_icon] : undefined} />
              <span className="das-app-name">{diff.expected_display_name}</span>
            </div>
            <Button
              size="sm"
              variant="primary"
              loading={restoring}
              icon={<RotateCcw size={13} />}
              disabled={busy}
              onClick={() => onRestoreOne(diff)}
              title={tr(`用 ${diff.expected_display_name} 打开 ${target}`, `Use ${diff.expected_display_name} for ${target}`)}
            >
              {diff.status === "unset" ? tr("按配置设置", "Use saved app") : tr("按配置改回", "Use saved app")}
            </Button>
          </div>
        </section>
      )}

      {ucpdBlock && !candidateError && (
        <div ref={guideRef} className="lt-format-confirm" role="status">
          <span>
            {tr(`请在 Windows 设置中为 ${target} 选择 ${ucpdBlock.displayName}。`, `Choose ${ucpdBlock.displayName} for ${target} in Windows Settings.`)}
          </span>
          <Button
            variant="secondary"
            size="sm"
            icon={<ExternalLink size={13} />}
            disabled={loading || busy}
            onClick={handleOpenUcpdSettings}
          >
            {currentRule && !paused
              ? tr("先更新配置，再打开设置", "Update profile and open Settings")
              : tr("打开 Windows 设置", "Open Windows Settings")}
          </Button>
        </div>
      )}

      <section className="lt-inspector-block">
        <div className="lt-format-heading">
          <h2>{isBroken || currentMissing ? tr("更换默认应用", "Change default app") : tr("默认打开方式", "Default app")}</h2>
          {syncNote && <span title={syncNote}>{syncNote}</span>}
        </div>
        {currentMissing && (
          <div className="lt-missing-file" role="status">
            <FileX2 size={17} aria-hidden="true" />
            <div>
              {!isBroken && <strong>{tr("找不到程序文件", "Program file missing")} · {missingName}</strong>}
              <span>{effectiveSummary?.executable}</span>
            </div>
          </div>
        )}
        {diff?.status === "target_missing" && !(currentMissing && diff.expected_prog_id.toLowerCase() === diff.actual_prog_id?.toLowerCase()) && (
          <p className="lt-format-note">
            {tr(`找不到配置中的 ${diff.expected_display_name}，请另选应用。`, `Can’t find ${diff.expected_display_name}. Choose another app.`)}
          </p>
        )}

        {candidateList}
      </section>

      <section className="lt-format-guard">
        <div className="lt-format-heading">
          <h2>{tr("防篡改保护", "Tamper protection")}</h2>
          {currentRule ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={togglePause}
              disabled={busy}
              title={pauseLabel}
              aria-label={pauseLabel}
              icon={paused ? <Play size={13} /> : <Pause size={13} />}
            >
              {paused ? pauseLabel : tr("暂停 15 分钟", "Pause for 15 min")}
            </Button>
          ) : (
            <span>{tr("未加入配置", "Not in profile")}</span>
          )}
        </div>
        <div className="lt-policy-grid" role="group" aria-label={tr("防篡改保护方式", "Protection mode")}>
          {(
            [
              { value: "off", label: currentRule ? tr("移出配置", "Remove") : tr("不保护", "Off") },
              { value: "notify", label: tr("仅提醒", "Notify") },
              { value: "auto_restore", label: tr("自动改回", "Auto-restore") },
              { value: "record_only", label: tr("仅记录", "Log only") },
            ] as { value: PolicyChoice; label: string }[]
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              disabled={busy || (!currentRule && currentMissing)}
              className={`lt-policy-btn ${currentPolicy === opt.value ? "active" : ""}`}
              aria-pressed={currentPolicy === opt.value}
              onClick={() => handlePolicyChange(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <p className="lt-format-note">
          {!currentRule && currentMissing
            ? tr("更换默认应用后可开启保护。", "Choose a new default to enable protection.")
            : currentRule && background === "off"
            ? tr("后台保护已关闭。重新开启后，此规则才会生效。", "Background protection is off. Turn it on to use this rule.")
            : currentRule && background === "paused"
            ? tr("全部保护已暂停。恢复后按配置检查。", "Protection is paused for all formats. Checks will resume when the pause ends.")
            : paused ? (currentPolicy === "auto_restore"
              ? tr(`暂停结束后，将尝试改回 ${currentRule?.display_name}。`, `When the pause ends, Latch will try to restore ${currentRule?.display_name}.`)
              : tr("暂停期间不提醒、不记录，到期后按原规则检查。", "No alerts or logging until the saved rule resumes."))
            : !currentRule
            ? activeProfile
              ? tr(`选择保护方式即可将当前应用存入「${profile}」。`, `Choose a mode to save the current app in “${profile}”.`)
              : tr("选择保护方式将新建并启用「我的配置」。", "Choose a mode to create and activate “My profile”.")
            : currentPolicy === "auto_restore" && diff?.status === "target_missing"
            ? tr("应用不可用，暂时无法自动改回。", "Auto-restore is unavailable until the app is found.")
            : currentPolicy === "auto_restore" && effectiveSummary?.likely_ucpd_protected
            ? tr("Windows 可能要求你在系统设置中确认更改。", "Windows may ask you to confirm changes in Settings.")
            : currentPolicy === "auto_restore"
            ? tr(`默认应用变化后，自动改回 ${currentRule.display_name}。`, `Restore ${currentRule.display_name} if the default changes.`)
            : currentPolicy === "record_only"
            ? tr("只记录变化，不提醒、不改回。", "Log changes without alerts or automatic restores.")
            : tr("默认应用变化时提醒你，由你决定是否改回。", "Get an alert and decide whether to restore the saved app.")}
        </p>
      </section>
    </Sheet>
  );
}

function InlineChooser({ anchor, busy, onClose, children }: {
  anchor: HTMLButtonElement;
  busy: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { tr } = useI18n();
  const ref = useRef(anchor);
  const pos = useAnchoredPosition(ref, true, "right", 322);
  const dialog = useDialog(true, () => { if (!busy) onClose(); }, "modal");
  useLayoutEffect(() => {
    if (pos) dialog.current?.focus({ preventScroll: true });
  }, [pos, dialog]);
  return createPortal(<>
    <div className="lt-choice-cover" onClick={() => { if (!busy) onClose(); }} />
    <div ref={dialog} role="dialog" aria-modal="true" className="lt-choice-menu das-modal open"
      aria-label={tr("更换默认应用", "Change default app")} style={pos ?? { visibility: "hidden" }}
      tabIndex={-1} onKeyDown={e => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
        if (!buttons.length) return;
        const index = buttons.indexOf(e.target as HTMLButtonElement);
        e.preventDefault();
        const start = index === -1 && e.key === "ArrowUp" ? 0 : index;
        buttons[(start + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
      }}>
      {children}
    </div>
  </>, document.body);
}
