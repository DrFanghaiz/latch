import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileCode2,
  FolderPlus,
  HeartPulse,
  Pencil,
  Shield,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { AssocProfile, GuardMode } from "../types";
import "./ProfilePopover.css";

type PopoverView = "root" | "batch_guard" | "export";
type SlideDir = "none" | "forward" | "back";

export interface ProfilePopoverProps {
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
  onOpenPortable: () => void;
  onOpenHealth: () => void;
}

interface PopoverPos {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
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
  onOpenPortable,
  onOpenHealth,
}: ProfilePopoverProps) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<PopoverView>("root");
  const [slideDir, setSlideDir] = useState<SlideDir>("none");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<
    | { kind: "first" }
    | { kind: "last" }
    | { kind: "first-option" }
    | { kind: "submenu"; target: Exclude<PopoverView, "root"> }
    | null
  >(null);
  const [pos, setPos] = useState<PopoverPos | null>(null);

  const activeRuleCount = activeProfile ? Object.keys(activeProfile.rules).length : 0;

  const uniformGuardMode = useMemo<GuardMode | null>(() => {
    if (!activeProfile) return null;
    const rules = Object.values(activeProfile.rules);
    if (rules.length === 0) return null;
    const first = rules[0].guard_mode;
    return rules.every((r) => r.guard_mode === first) ? first : null;
  }, [activeProfile]);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const width = Math.min(256, Math.max(200, window.innerWidth - 20));
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - width - 10));
    const top = Math.min(rect.bottom + 6, Math.max(10, window.innerHeight - 160));
    const maxHeight = Math.max(160, window.innerHeight - top - 12);
    setPos({ top, left, width, maxHeight });
  }, []);

  const closeMenu = useCallback((restoreTriggerFocus = false) => {
    setOpen(false);
    setView("root");
    setSlideDir("none");
    pendingFocusRef.current = null;
    if (restoreTriggerFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  const openMenu = useCallback((initialFocus: "first" | "last" | null = null) => {
    setView("root");
    setSlideDir("none");
    pendingFocusRef.current = initialFocus ? { kind: initialFocus } : null;
    setOpen(true);
  }, []);

  const enterSubmenu = useCallback((next: Exclude<PopoverView, "root">) => {
    setSlideDir("forward");
    pendingFocusRef.current = { kind: "first-option" };
    if (menuRef.current) {
      menuRef.current.scrollTop = 0;
    }
    setView(next);
  }, []);

  const goBackToRoot = useCallback((from: Exclude<PopoverView, "root">) => {
    setSlideDir("back");
    pendingFocusRef.current = { kind: "submenu", target: from };
    setView("root");
  }, []);

  useEffect(() => {
    if (!activeProfile && view !== "root") {
      setSlideDir("none");
      setView("root");
    }
  }, [activeProfile, view]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open || !pos) return;
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;

    const frame = requestAnimationFrame(() => {
      const container = menuRef.current;
      if (!container) return;
      if (pending.kind === "submenu") {
        const el = container.querySelector<HTMLButtonElement>(
          `button[data-pp-submenu="${pending.target}"]`
        );
        el?.focus();
        return;
      }
      if (pending.kind === "first-option") {
        const el =
          container.querySelector<HTMLButtonElement>("button[data-pp-option]") ??
          container.querySelector<HTMLButtonElement>("button[data-pp-item]");
        el?.focus({ preventScroll: true });
        return;
      }
      const items = Array.from(
        container.querySelectorAll<HTMLButtonElement>("button[data-pp-item]:not(:disabled)")
      );
      if (items.length === 0) return;
      if (pending.kind === "last") {
        items[items.length - 1].focus();
      } else {
        items[0].focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open, pos, view]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (
        !triggerRef.current?.contains(e.target as Node) &&
        !menuRef.current?.contains(e.target as Node)
      ) {
        closeMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (view !== "root") {
          goBackToRoot(view);
        } else {
          closeMenu(true);
        }
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, view, closeMenu, goBackToRoot]);

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        openMenu("first");
      } else {
        const first = menuRef.current?.querySelector<HTMLButtonElement>(
          "button[data-pp-item]:not(:disabled)"
        );
        first?.focus();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        openMenu("last");
      } else {
        const items = menuRef.current?.querySelectorAll<HTMLButtonElement>(
          "button[data-pp-item]:not(:disabled)"
        );
        if (items && items.length > 0) {
          items[items.length - 1].focus();
        }
      }
    }
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const container = menuRef.current;
    if (!container) return;

    if (e.key === "Tab") {
      closeMenu(false);
      return;
    }

    if (view !== "root" && (e.key === "ArrowLeft" || e.key === "Backspace")) {
      e.preventDefault();
      goBackToRoot(view);
      return;
    }

    const items = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[data-pp-item]:not(:disabled)")
    );
    if (items.length === 0) return;

    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
      items[nextIdx].focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
      items[prevIdx].focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0].focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1].focus();
    } else if (e.key === "ArrowRight" && view === "root" && currentIdx >= 0) {
      const submenu = items[currentIdx].dataset.ppSubmenu;
      if (submenu === "batch_guard" || submenu === "export") {
        e.preventDefault();
        enterSubmenu(submenu);
      }
    }
  };

  const run = (fn: () => void) => {
    closeMenu(false);
    fn();
  };

  const viewClass =
    slideDir === "forward"
      ? "pp-view pp-enter-forward"
      : slideDir === "back"
        ? "pp-view pp-enter-back"
        : "pp-view";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="lt-profile-trigger"
        onClick={() => (open ? closeMenu(false) : openMenu(null))}
        onKeyDown={handleTriggerKeyDown}
        aria-haspopup="menu"
        aria-expanded={open}
        title={
          activeProfile
            ? tr(`当前配置 · ${activeProfile.name}`, `Active profile · ${activeProfile.name}`)
            : tr("选择或新建配置", "Choose or create a profile")
        }
      >
        <span className={`lt-status-dot ${statusTone}`} />
        <span className="lt-profile-name">
          {activeProfile ? activeProfile.name : tr("我的配置", "Profiles")}
        </span>
        <ChevronDown size={14} className={`pp-trigger-chevron ${open ? "open" : ""}`} />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={
              view === "batch_guard"
                ? tr("批量设置保护方式", "Batch protection mode")
                : view === "export"
                  ? tr("导出配置", "Export profile")
                  : tr("我的配置", "Profiles")
            }
            className="das-popover pp-popover"
            onKeyDown={handleMenuKeyDown}
            style={{
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
            }}
          >
            {view === "root" && (
              <div key="root" className={viewClass}>
                {profiles.length > 0 && (
                  <>
                    <div className="das-menu-heading">{tr("我的配置", "Profiles")}</div>
                    {profiles.map((p) => {
                      const isActive = p.id === activeProfile?.id;
                      const count = Object.keys(p.rules).length;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isActive}
                          data-pp-item=""
                          title={p.name}
                          className={`das-menu-item ${isActive ? "selected" : ""}`}
                          onClick={() => run(() => onSelectProfile(p.id))}
                        >
                          <span className="das-menu-left">
                            <span className="pp-item-label">{p.name}</span>
                          </span>
                          <span className="pp-item-right">
                            <span className="das-tabular pp-item-count">
                              {tr(`${count} 项`, `${count}`)}
                            </span>
                            {isActive && <Check size={14} />}
                          </span>
                        </button>
                      );
                    })}
                    {activeProfile && (
                      <button
                        type="button"
                        role="menuitem"
                        data-pp-item=""
                        className="das-menu-item"
                        onClick={() => run(() => onSelectProfile(null))}
                      >
                        <span className="das-menu-left pp-muted-left">
                          <Unlock size={13} className="pp-item-icon" />
                          <span className="pp-item-label">
                            {tr("停用当前配置", "Deactivate profile")}
                          </span>
                        </span>
                      </button>
                    )}
                    <div className="das-menu-sep" role="separator" />
                  </>
                )}

                <button
                  type="button"
                  role="menuitem"
                  data-pp-item=""
                  className="das-menu-item"
                  onClick={() => run(onOpenCapture)}
                >
                  <span className="das-menu-left">
                    <BookmarkPlus size={14} className="pp-item-icon" />
                    <span className="pp-item-label">
                      {tr("保存当前打开方式…", "Save current defaults…")}
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-pp-item=""
                  className="das-menu-item"
                  onClick={() => run(onOpenPreset)}
                >
                  <span className="das-menu-left">
                    <Sparkles size={14} className="pp-item-icon" />
                    <span className="pp-item-label">
                      {tr("选择推荐配置…", "Choose a preset…")}
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-pp-item=""
                  className="das-menu-item"
                  onClick={() => run(onImportJson)}
                >
                  <span className="das-menu-left">
                    <Upload size={14} className="pp-item-icon" />
                    <span className="pp-item-label">
                      {tr("导入或合并配置（JSON）", "Import or merge (JSON)")}
                    </span>
                  </span>
                </button>

                {activeProfile && (
                  <>
                    <div className="das-menu-sep" role="separator" />
                    <div className="das-menu-heading">
                      {tr(`管理「${activeProfile.name}」`, `Manage "${activeProfile.name}"`)}
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      data-pp-item=""
                      className="das-menu-item"
                      onClick={() => run(onOpenRename)}
                    >
                      <span className="das-menu-left">
                        <Pencil size={13} className="pp-item-icon" />
                        <span className="pp-item-label">
                          {tr("编辑名称和备注", "Edit name and notes")}
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      aria-haspopup="menu"
                      data-pp-item=""
                      data-pp-submenu="batch_guard"
                      className="das-menu-item"
                      onClick={() => enterSubmenu("batch_guard")}
                    >
                      <span className="das-menu-left">
                        <Shield size={13} className="pp-item-icon" />
                        <span className="pp-item-label">
                          {tr("批量设置保护方式", "Batch protection mode")}
                        </span>
                      </span>
                      <ChevronRight size={13} className="pp-chevron" />
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      aria-haspopup="menu"
                      data-pp-item=""
                      data-pp-submenu="export"
                      className="das-menu-item"
                      onClick={() => enterSubmenu("export")}
                    >
                      <span className="das-menu-left">
                        <Download size={13} className="pp-item-icon" />
                        <span className="pp-item-label">
                          {tr("导出配置…", "Export profile…")}
                        </span>
                      </span>
                      <ChevronRight size={13} className="pp-chevron" />
                    </button>

                    <div className="das-menu-sep" role="separator" />

                    <button
                      type="button"
                      role="menuitem"
                      data-pp-item=""
                      className="das-menu-item danger"
                      onClick={() => run(onOpenDelete)}
                    >
                      <span className="das-menu-left">
                        <Trash2 size={13} className="pp-item-icon" />
                        <span className="pp-item-label">
                          {tr("删除此配置", "Delete profile")}
                        </span>
                      </span>
                    </button>
                  </>
                )}

                <div className="das-menu-sep" role="separator" />
                <div className="das-menu-heading">{tr("更多", "More")}</div>

                <button
                  type="button"
                  role="menuitem"
                  data-pp-item=""
                  className="das-menu-item"
                  title={tr("管理免安装便携 .exe", "Manage portable .exe apps")}
                  onClick={() => run(onOpenPortable)}
                >
                  <span className="das-menu-left">
                    <FolderPlus size={13} className="pp-item-icon" />
                    <span className="pp-item-label">{tr("便携软件", "Portable apps")}</span>
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-pp-item=""
                  className="das-menu-item"
                  title={tr("检查损坏配置、缺失软件、便携路径与同步冲突", "Inspect broken files, missing apps, portable paths and sync conflicts")}
                  onClick={() => run(onOpenHealth)}
                >
                  <span className="das-menu-left">
                    <HeartPulse size={13} className="pp-item-icon" />
                    <span className="pp-item-label">{tr("配置健康检查", "Config health")}</span>
                  </span>
                </button>
              </div>
            )}

            {view === "batch_guard" && activeProfile && (
              <div key="batch_guard" className={viewClass}>
                <button
                  type="button"
                  role="menuitem"
                  data-pp-item=""
                  className="pp-back-btn"
                  onClick={() => goBackToRoot("batch_guard")}
                >
                  <ChevronLeft size={14} className="pp-back-icon" />
                  <span className="pp-item-label">
                    {tr("批量设置保护方式", "Batch protection mode")}
                  </span>
                </button>

                <div className="das-menu-sep" role="separator" />
                <div className="das-menu-heading">
                  {activeRuleCount > 0
                    ? tr(
                        `应用于全部 ${activeRuleCount} 项格式`,
                        `Apply to all ${activeRuleCount} rules`
                      )
                    : tr("应用于全部格式", "Apply to all rules")}
                </div>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={uniformGuardMode === "notify"}
                  data-pp-item=""
                  data-pp-option=""
                  className={`das-menu-item ${uniformGuardMode === "notify" ? "selected" : ""}`}
                  onClick={() => run(() => onBatchGuardMode("notify"))}
                >
                  <span className="das-menu-left">
                    <span className="pp-dot-slot">
                      <span className="lt-clasp protected" />
                    </span>
                    <span className="pp-item-label">{tr("仅提醒", "Notify")}</span>
                  </span>
                  {uniformGuardMode === "notify" && <Check size={14} />}
                </button>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={uniformGuardMode === "auto_restore"}
                  data-pp-item=""
                  data-pp-option=""
                  className={`das-menu-item ${uniformGuardMode === "auto_restore" ? "selected" : ""}`}
                  onClick={() => run(() => onBatchGuardMode("auto_restore"))}
                >
                  <span className="das-menu-left">
                    <span className="pp-dot-slot">
                      <span className="lt-clasp protected" />
                    </span>
                    <span className="pp-item-label">
                      {tr("自动按配置改回", "Auto-restore")}
                    </span>
                  </span>
                  {uniformGuardMode === "auto_restore" && <Check size={14} />}
                </button>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={uniformGuardMode === "record_only"}
                  data-pp-item=""
                  data-pp-option=""
                  className={`das-menu-item ${uniformGuardMode === "record_only" ? "selected" : ""}`}
                  onClick={() => run(() => onBatchGuardMode("record_only"))}
                >
                  <span className="das-menu-left">
                    <span className="pp-dot-slot">
                      <span className="lt-clasp record" />
                    </span>
                    <span className="pp-item-label">{tr("仅记录", "Log only")}</span>
                  </span>
                  {uniformGuardMode === "record_only" && <Check size={14} />}
                </button>
              </div>
            )}

            {view === "export" && activeProfile && (
              <div key="export" className={viewClass}>
                <button
                  type="button"
                  role="menuitem"
                  data-pp-item=""
                  className="pp-back-btn"
                  onClick={() => goBackToRoot("export")}
                >
                  <ChevronLeft size={14} className="pp-back-icon" />
                  <span className="pp-item-label">{tr("导出配置", "Export profile")}</span>
                </button>

                <div className="das-menu-sep" role="separator" />

                <button
                  type="button"
                  role="menuitem"
                  data-pp-item=""
                  data-pp-option=""
                  className="das-menu-item"
                  title={tr("导出此配置为 JSON 文件", "Export this profile as a JSON file")}
                  onClick={() => run(onExportJson)}
                >
                  <span className="das-menu-left">
                    <Download size={13} className="pp-item-icon" />
                    <span className="pp-item-label">
                      {tr("配置文件（JSON）", "Profile (JSON)")}
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-pp-item=""
                  data-pp-option=""
                  className="das-menu-item"
                  title={tr(
                    "导出 Windows 部署用默认应用 XML",
                    "Export Windows default apps XML for deployment"
                  )}
                  onClick={() => run(onExportXml)}
                >
                  <span className="das-menu-left">
                    <FileCode2 size={13} className="pp-item-icon" />
                    <span className="pp-item-label">Windows XML</span>
                  </span>
                  <span className="pp-tag">{tr("部署用途", "Deployment")}</span>
                </button>
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
