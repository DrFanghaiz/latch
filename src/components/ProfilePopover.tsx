import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BookmarkPlus, Check, ChevronDown, FolderPlus, HeartPulse, ListFilter, SlidersHorizontal, Upload, Archive,
  type LucideIcon,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { AssocProfile } from "../types";
import { useAnchoredPosition } from "./ui";
import "./ProfilePopover.css";

export interface ProfilePopoverProps {
  loading: boolean;
  profiles: AssocProfile[];
  activeProfile: AssocProfile | null;
  statusTone: "ok" | "alert" | "idle";
  onSelectProfile: (id: string) => void;
  onManage: () => void;
  onOpenCapture: () => void;
  onBackup: () => void;
  onOpenPreset: () => void;
  onImportJson: () => void;
  onOpenPortable: () => void;
  onOpenHealth: () => void;
}

export function ProfilePopover({
  loading, profiles, activeProfile, statusTone, onSelectProfile, onManage, onOpenCapture,
  onOpenPreset, onImportJson, onOpenPortable, onOpenHealth, onBackup,
}: ProfilePopoverProps) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const focusLast = useRef(false);
  const pos = useAnchoredPosition(trigger, open, "left", 268);
  const visible = open && pos !== null;

  useLayoutEffect(() => {
    if (!visible) return;
    const anchor = trigger.current!;
    const panel = menu.current!;
    const items = panel.querySelectorAll("button");
    items[focusLast.current ? items.length - 1 : 0].focus();
    const dismiss = (e: PointerEvent) => {
      if (!panel.contains(e.target as Node) && !anchor.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", dismiss);
    return () => window.removeEventListener("pointerdown", dismiss);
  }, [visible]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const action = (Icon: LucideIcon, label: string, onClick: () => void) => (
    <button type="button" role="menuitem" tabIndex={-1} className="das-menu-item"
      onClick={() => { close(); onClick(); }}>
      <Icon size={15} aria-hidden />{label}
    </button>
  );

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="lt-profile-trigger"
        disabled={loading}
        aria-busy={loading}
        onClick={() => { focusLast.current = false; setOpen(!open); }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          focusLast.current = e.key === "ArrowUp";
          setOpen(true);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        title={activeProfile
          ? tr(`当前配置 · ${activeProfile.name}`, `Active profile · ${activeProfile.name}`)
          : tr("选择或新建配置", "Choose or create a profile")}
      >
        <span className={`lt-status-dot ${statusTone}`} />
        <span className="lt-profile-name">{activeProfile?.name ?? tr("我的配置", "Profiles")}</span>
        <ChevronDown size={14} aria-hidden />
      </button>
      {visible && createPortal(
        <div
          ref={menu}
          style={{ ...pos, width: pos.minWidth }}
          role="menu"
          className="das-popover pp-popover"
          aria-label={tr("我的配置", "Profiles")}
          onKeyDown={(e) => {
            if (e.key === "Escape" || e.key === "Tab") {
              if (e.key === "Escape") e.preventDefault();
              e.stopPropagation();
              close();
              return;
            }
            if (!["Home", "End", "ArrowUp", "ArrowDown"].includes(e.key)) return;
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll("button"));
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            const step = e.key === "ArrowDown" ? 1 : -1;
            const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
              : (index + step + items.length) % items.length;
            items[next].focus();
          }}
        >
          {profiles.length > 0 && (
            <>
              {(profiles.length > 1 || !activeProfile) && (
                <div className="das-menu-heading">{tr("选择配置", "Choose profile")}</div>
              )}
              <div className="pp-list" role="group">
                {profiles.map((p) => {
                  const selected = p.id === activeProfile?.id;
                  const count = Object.keys(p.rules).length;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      tabIndex={-1}
                      className={`das-menu-item ${selected ? "selected" : ""}`}
                      title={p.description ? `${p.name} · ${p.description}` : p.name}
                      onClick={() => { close(); if (!selected) onSelectProfile(p.id); }}
                    >
                      <span className="pp-check">{selected && <Check size={14} />}</span>
                      <span className="pp-name">{p.name}</span>
                      <span className="pp-count">{tr(`${count} 种格式`, `${count} ${count === 1 ? "format" : "formats"}`)}</span>
                    </button>
                  );
                })}
              </div>
              {activeProfile && action(SlidersHorizontal, tr("管理当前配置…", "Manage current profile…"), onManage)}
              <div className="das-menu-sep" role="separator" />
            </>
          )}
          {action(BookmarkPlus, tr("保存当前打开方式…", "Save current defaults…"), onOpenCapture)}
          {action(Archive, tr("安装软件前备份", "Back up before installing"), onBackup)}
          {action(ListFilter, tr("选择推荐配置…", "Choose a preset…"), onOpenPreset)}
          {action(Upload, tr("导入或合并配置…", "Import or merge…"), onImportJson)}
          <div className="das-menu-sep" role="separator" />
          {action(FolderPlus, tr("便携软件", "Portable apps"), onOpenPortable)}
          {action(HeartPulse, tr("配置健康检查", "Profile health"), onOpenHealth)}
        </div>,
        document.body
      )}
    </>
  );
}
