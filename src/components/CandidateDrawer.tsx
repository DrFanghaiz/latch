import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  ExternalLink,
  FolderPlus,
  Loader2,
  ShieldAlert,
} from "lucide-react";
import { api } from "../api";
import type { DeepLinkResult, ProgIdCandidate } from "../types";
import { AppIcon } from "./AppIcon";
import { Button, Sheet, Switch, toast } from "./ui";

interface CandidateDrawerProps {
  target: string | null;
  activeProfileId: string | null;
  hasActiveProfile: boolean;
  stateVersion: number;
  onClose: () => void;
  onApplied: () => void;
  onOpenPortableRegister: (ext: string) => void;
}

function shortSub(cand: ProgIdCandidate): string {
  if (cand.executable) {
    const parts = cand.executable.split(/[\\/]/);
    return parts[parts.length - 1] || cand.executable;
  }
  if (cand.is_uwp) return "Microsoft Store 应用";
  return cand.prog_id;
}

export function CandidateDrawer({
  target,
  activeProfileId,
  hasActiveProfile,
  stateVersion,
  onClose,
  onApplied,
  onOpenPortableRegister,
}: CandidateDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [candidates, setCandidates] = useState<ProgIdCandidate[]>([]);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const [applyingProgId, setApplyingProgId] = useState<string | null>(null);
  const [syncActiveProfile, setSyncActiveProfile] = useState(true);
  const [ucpdBlock, setUcpdBlock] = useState<{
    progId: string;
    displayName: string;
    executable: string | null;
    deeplink: DeepLinkResult;
  } | null>(null);

  const reqSeqRef = useRef(0);
  const iconsRef = useRef<Record<string, string>>({});
  const lastStateVersionRef = useRef(stateVersion);

  const loadCandidates = useCallback(async (targetName: string, silent: boolean) => {
    const seq = ++reqSeqRef.current;
    if (!silent) {
      setLoading(true);
      setUcpdBlock(null);
    }
    try {
      const list = await api.getCandidates(targetName);
      if (seq !== reqSeqRef.current) return;
      setCandidates(list);
      setLoading(false);
      setUcpdBlock((prev) => {
        if (!prev) return null;
        const nowCurrent = list.find(
          (c) => c.is_current && c.prog_id.toLowerCase() === prev.progId.toLowerCase()
        );
        return nowCurrent ? null : prev;
      });
      const missingSpecs = Array.from(
        new Set(
          list
            .map((c) => c.resolved_icon)
            .filter(
              (s): s is string =>
                typeof s === "string" && s.length > 0 && !(s in iconsRef.current)
            )
        )
      );
      if (missingSpecs.length > 0) {
        const map = await api.getIconsBatch(missingSpecs);
        if (Object.keys(map).length > 0) {
          setIcons((prev) => {
            const next = { ...prev, ...map };
            iconsRef.current = next;
            return next;
          });
        }
      }
    } catch (err) {
      if (seq === reqSeqRef.current) {
        setLoading(false);
        toast.error(`加载候选失败：${String(err)}`);
      }
    }
  }, []);

  useEffect(() => {
    if (!target) {
      reqSeqRef.current += 1;
      setLoading(false);
      return;
    }
    lastStateVersionRef.current = stateVersion;
    void loadCandidates(target, false);
  }, [target, loadCandidates]);

  useEffect(() => {
    if (!target) return;
    if (stateVersion !== lastStateVersionRef.current) {
      lastStateVersionRef.current = stateVersion;
      void loadCandidates(target, true);
    }
  }, [stateVersion, target, loadCandidates]);

  const handleSelect = async (cand: ProgIdCandidate) => {
    if (!target || cand.is_current) return;
    setApplyingProgId(cand.prog_id);
    setUcpdBlock(null);
    try {
      const res = await api.applySingle(
        target,
        cand.prog_id,
        hasActiveProfile && syncActiveProfile
      );
      if (res.outcome.kind === "applied") {
        if (res.outcome.verified_match) {
          toast.success(`${target} 已切换为 ${cand.display_name}`);
          onApplied();
          onClose();
        } else {
          toast.warning("已写入，但系统未生效");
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
        toast.error("该程序当前不可用");
      }
    } catch (err) {
      toast.error(`切换失败：${String(err)}`);
    } finally {
      setApplyingProgId(null);
    }
  };

  const handleOpenUcpdSettings = async (updateRuleFirst: boolean) => {
    if (!ucpdBlock || !target) return;
    if (updateRuleFirst && activeProfileId) {
      try {
        await api.upsertRuleInProfile(activeProfileId, target, {
          prog_id: ucpdBlock.progId,
          display_name: ucpdBlock.displayName,
          executable_hint: ucpdBlock.executable
            ? ucpdBlock.executable.split(/[\\/]/).pop() ?? null
            : null,
          guard_mode: "notify",
        });
        toast.info(`已先更新配置期望为 ${ucpdBlock.displayName}，请在系统设置中确认`);
        onApplied();
      } catch (err) {
        toast.error(`更新配置失败：${String(err)}`);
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
          <span>选择默认应用</span>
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
              添加本地程序
            </Button>
          ) : (
            <span />
          )}

          {hasActiveProfile && (
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                fontSize: 12.5,
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
            >
              <span>同步到配置</span>
              <Switch
                checked={syncActiveProfile}
                onChange={setSyncActiveProfile}
                ariaLabel="同步到配置"
              />
            </label>
          )}
        </>
      }
    >
      {ucpdBlock && (
        <div className="das-banner warning">
          <div className="das-banner-main">
            <ShieldAlert size={15} style={{ flexShrink: 0 }} />
            <span>此项受 Windows 保护，需在系统设置中确认。</span>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Button
              variant="secondary"
              size="sm"
              icon={<ExternalLink size={13} />}
              onClick={() => handleOpenUcpdSettings(Boolean(hasActiveProfile && syncActiveProfile))}
            >
              {hasActiveProfile && syncActiveProfile
                ? `更新期望并打开系统设置 · ${ucpdBlock.displayName}`
                : `打开系统设置 · ${ucpdBlock.displayName}`}
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="das-card">
          {[0, 1, 2].map((i) => (
            <div key={i} className="das-skeleton-row">
              <div className="das-skel" style={{ width: 28, height: 28, borderRadius: 7 }} />
              <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="das-skel" style={{ width: "52%", height: 13 }} />
                <div className="das-skel" style={{ width: "36%", height: 10 }} />
              </div>
            </div>
          ))}
        </div>
      ) : candidates.length === 0 ? (
        <div className="das-empty">
          <div className="das-empty-title">暂无可选应用</div>
          <div className="das-empty-desc">可在左下角添加本地 .exe 程序。</div>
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
                onClick={() => handleSelect(cand)}
              >
                <div className="das-app" style={{ flex: 1 }}>
                  <AppIcon
                    dataUrl={cand.resolved_icon ? icons[cand.resolved_icon] : undefined}
                    alt={cand.display_name}
                    size={28}
                  />
                  <div className="das-app-info">
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span className="das-app-name">{cand.display_name}</span>
                      {cand.is_uwp && <span className="das-pill neutral">商店</span>}
                      {cand.is_custom && <span className="das-pill accent">便携</span>}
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
                    <Loader2 size={15} className="das-spin" color="var(--accent-text)" />
                  ) : cand.is_current ? (
                    <span className="das-pill accent">
                      <Check size={12} strokeWidth={2.4} /> 当前
                    </span>
                  ) : (
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>设为默认</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}
