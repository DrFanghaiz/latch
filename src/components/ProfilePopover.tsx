import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  Download,
  FileCode2,
  Pencil,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { AssocProfile, GuardMode } from "../types";

interface ProfilePopoverProps {
  profiles: AssocProfile[];
  activeProfile: AssocProfile | null;
  statusTone: "ok" | "alert" | "idle";
  onSelectProfile: (id: string | null) => void;
  onOpenCapture: () => void;
  onOpenPreset: () => void;
  onImportJson: () => void;
  onOpenRename: () => void;
  onBatchGuardMode: (mode: GuardMode) => void;
  onExportJson: () => void;
  onExportXml: () => void;
  onOpenDelete: () => void;
}

export function ProfilePopover({
  profiles,
  activeProfile,
  statusTone,
  onSelectProfile,
  onOpenCapture,
  onOpenPreset,
  onImportJson,
  onOpenRename,
  onBatchGuardMode,
  onExportJson,
  onExportXml,
  onOpenDelete,
}: ProfilePopoverProps) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const width = 248;
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - width - 10));
    setPos({ top: rect.bottom + 6, left });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (
        !triggerRef.current?.contains(e.target as Node) &&
        !menuRef.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const run = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="lt-profile-trigger"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={activeProfile ? `当前配置：${activeProfile.name}` : "选择或新建配置"}
      >
        <span className={`lt-status-dot ${statusTone}`} />
        <span className="lt-profile-name">
          {activeProfile ? activeProfile.name : tr("未启用配置", "No Profile")}
        </span>
        <ChevronDown
          size={14}
          color="var(--text-muted)"
          style={{
            flexShrink: 0,
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 160ms var(--ease-out)",
          }}
        />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            className="das-popover"
            style={{
              top: pos.top,
              left: pos.left,
              width: 248,
              maxHeight: "calc(100vh - 80px)",
              overflowY: "auto",
            }}
          >
            {profiles.length > 0 && (
              <>
                <div className="das-menu-heading">{tr("我的配置", "Profiles")}</div>
                {profiles.map((p) => {
                  const isActive = p.id === activeProfile?.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`das-menu-item ${isActive ? "selected" : ""}`}
                      onClick={() => run(() => onSelectProfile(p.id))}
                    >
                      <span className="das-menu-left">
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {p.name}
                        </span>
                      </span>
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          flexShrink: 0,
                        }}
                      >
                        <span
                          className="das-tabular"
                          style={{ fontSize: 11, color: "var(--text-muted)", fontWeight: 400 }}
                        >
                          {tr(`${Object.keys(p.rules).length} 项`, `${Object.keys(p.rules).length}`)}
                        </span>
                        {isActive && <Check size={14} />}
                      </span>
                    </button>
                  );
                })}
                {activeProfile && (
                  <button
                    type="button"
                    className="das-menu-item"
                    onClick={() => run(() => onSelectProfile(null))}
                  >
                    <span className="das-menu-left" style={{ color: "var(--text-muted)" }}>
                      <Unlock size={13} />
                      <span>{tr("暂不启用配置", "Deactivate profile")}</span>
                    </span>
                  </button>
                )}
                <div className="das-menu-sep" />
              </>
            )}

            <button
              type="button"
              className="das-menu-item"
              onClick={() => run(onOpenCapture)}
            >
              <span className="das-menu-left">
                <BookmarkPlus size={14} />
                <span>
                  {activeProfile
                    ? tr("保存 / 更新当前配置", "Save / Update profile")
                    : tr("保存当前打开方式", "Save current defaults")}
                </span>
              </span>
            </button>

            <button
              type="button"
              className="das-menu-item"
              onClick={() => run(onOpenPreset)}
            >
              <span className="das-menu-left">
                <Sparkles size={14} />
                <span>{tr("选择内置推荐配置", "Built-in presets")}</span>
              </span>
            </button>

            <button
              type="button"
              className="das-menu-item"
              onClick={() => run(onImportJson)}
            >
              <span className="das-menu-left">
                <Upload size={14} />
                <span>{tr("导入 / 合并配置 JSON", "Import / Merge JSON")}</span>
              </span>
            </button>

            {activeProfile && (
              <>
                <div className="das-menu-sep" />
                <div className="das-menu-heading">
                  {tr(`管理「${activeProfile.name}」`, `Manage "${activeProfile.name}"`)}
                </div>

                <button
                  type="button"
                  className="das-menu-item"
                  onClick={() => run(onOpenRename)}
                >
                  <span className="das-menu-left">
                    <Pencil size={13} />
                    <span>{tr("重命名 / 备注", "Rename / Notes")}</span>
                  </span>
                </button>

                <button
                  type="button"
                  className="das-menu-item"
                  onClick={() => run(() => onBatchGuardMode("notify"))}
                >
                  <span className="das-menu-left">
                    <span
                      style={{
                        width: 13,
                        display: "inline-flex",
                        justifyContent: "center",
                      }}
                    >
                      <span className="lt-clasp protected" />
                    </span>
                    <span>{tr("全部保护 → 仅提醒", "All rules → Notify")}</span>
                  </span>
                </button>

                <button
                  type="button"
                  className="das-menu-item"
                  onClick={() => run(() => onBatchGuardMode("auto_restore"))}
                >
                  <span className="das-menu-left">
                    <span
                      style={{
                        width: 13,
                        display: "inline-flex",
                        justifyContent: "center",
                      }}
                    >
                      <span className="lt-clasp protected" />
                    </span>
                    <span>{tr("全部保护 → 自动恢复", "All rules → Auto restore")}</span>
                  </span>
                </button>

                <button
                  type="button"
                  className="das-menu-item"
                  onClick={() => run(() => onBatchGuardMode("record_only"))}
                >
                  <span className="das-menu-left">
                    <span
                      style={{
                        width: 13,
                        display: "inline-flex",
                        justifyContent: "center",
                      }}
                    >
                      <span className="lt-clasp record" />
                    </span>
                    <span>{tr("全部保护 → 仅记录", "All rules → Log only")}</span>
                  </span>
                </button>

                <div className="das-menu-sep" />

                <button
                  type="button"
                  className="das-menu-item"
                  onClick={() => run(onExportJson)}
                >
                  <span className="das-menu-left">
                    <Download size={13} />
                    <span>{tr("导出 JSON", "Export JSON")}</span>
                  </span>
                </button>

                <button
                  type="button"
                  className="das-menu-item"
                  onClick={() => run(onExportXml)}
                >
                  <span className="das-menu-left">
                    <FileCode2 size={13} />
                    <span>{tr("导出系统配置 XML", "Export DISM XML")}</span>
                  </span>
                </button>

                <div className="das-menu-sep" />

                <button
                  type="button"
                  className="das-menu-item danger"
                  onClick={() => run(onOpenDelete)}
                >
                  <span className="das-menu-left">
                    <Trash2 size={13} />
                    <span>{tr("删除此配置", "Delete profile")}</span>
                  </span>
                </button>
              </>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
