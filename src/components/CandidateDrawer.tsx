import { useEffect, useState } from "react";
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
  hasActiveProfile: boolean;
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
  hasActiveProfile,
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
    deeplink: DeepLinkResult;
  } | null>(null);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setLoading(true);
    setUcpdBlock(null);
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
          if (!cancelled) setIcons(map);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoading(false);
          toast.error(`加载候选失败：${String(err)}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [target]);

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
          <div>
            <Button
              variant="secondary"
              size="sm"
              icon={<ExternalLink size={13} />}
              onClick={() => api.openSettingsDeeplink(ucpdBlock.deeplink.uri)}
            >
              打开系统设置 · {ucpdBlock.displayName}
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
