import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Info,
  Loader2,
  X,
  XCircle,
} from "lucide-react";

/* ==========================================================================
   Toast Store (Sonner-inspired floating notification)
   ========================================================================== */

type ToastKind = "success" | "error" | "warning" | "info";

interface ToastEntry {
  id: number;
  kind: ToastKind;
  message: string;
  leaving?: boolean;
}

type ToastListener = (items: ToastEntry[]) => void;

let toastSeq = 1;
let toastList: ToastEntry[] = [];
const listeners = new Set<ToastListener>();

function emitToasts() {
  const snapshot = [...toastList];
  listeners.forEach((fn) => fn(snapshot));
}

function dismissToast(id: number) {
  toastList = toastList.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  emitToasts();
  window.setTimeout(() => {
    toastList = toastList.filter((t) => t.id !== id);
    emitToasts();
  }, 170);
}

function pushToast(kind: ToastKind, message: string, duration = 3200) {
  const id = toastSeq++;
  toastList = [...toastList.slice(-2), { id, kind, message }];
  emitToasts();
  window.setTimeout(() => dismissToast(id), duration);
}

export const toast = {
  success: (msg: string) => pushToast("success", msg, 2800),
  error: (msg: string) => pushToast("error", msg, 4200),
  warning: (msg: string) => pushToast("warning", msg, 3800),
  info: (msg: string) => pushToast("info", msg, 2800),
};

export function Toaster() {
  const [items, setItems] = useState<ToastEntry[]>(toastList);

  useEffect(() => {
    listeners.add(setItems);
    return () => {
      listeners.delete(setItems);
    };
  }, []);

  if (items.length === 0) return null;

  return createPortal(
    <div className="das-toast-region" role="status" aria-live="polite">
      {items.map((item) => (
        <div
          key={item.id}
          className={`das-toast ${item.leaving ? "leaving" : ""}`}
          onClick={() => dismissToast(item.id)}
        >
          {item.kind === "success" && (
            <CheckCircle2 size={15} color="var(--success-dot)" style={{ flexShrink: 0 }} />
          )}
          {item.kind === "error" && (
            <XCircle size={15} color="var(--danger-dot)" style={{ flexShrink: 0 }} />
          )}
          {item.kind === "warning" && (
            <AlertTriangle size={15} color="var(--warning-dot)" style={{ flexShrink: 0 }} />
          )}
          {item.kind === "info" && (
            <Info size={15} color="var(--accent-text)" style={{ flexShrink: 0 }} />
          )}
          <span>{item.message}</span>
        </div>
      ))}
    </div>,
    document.body
  );
}

/* ==========================================================================
   Button
   ========================================================================== */

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "soft" | "ghost" | "danger" | "danger-soft";
  size?: "sm" | "md";
  loading?: boolean;
  icon?: React.ReactNode;
}

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  icon,
  children,
  className = "",
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  const iconOnly = !children && Boolean(icon || loading);
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`das-btn ${variant} ${size} ${iconOnly ? "icon-only" : ""} ${className}`}
      {...rest}
    >
      {loading ? <Loader2 size={14} className="das-spin" /> : icon}
      {children}
    </button>
  );
}

/* ==========================================================================
   Switch
   ========================================================================== */

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}

export function Switch({ checked, onChange, disabled, ariaLabel }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      className="das-switch"
      onClick={() => onChange(!checked)}
    >
      <span className="das-switch-thumb" />
    </button>
  );
}

/* ==========================================================================
   SegmentedControl (Smooth sliding GPU indicator)
   ========================================================================== */

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

interface SegmentedControlProps<T extends string> {
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string;
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: SegmentedControlProps<T>) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);

  const measure = () => {
    const wrap = wrapRef.current;
    const activeEl = itemRefs.current[value];
    if (!wrap || !activeEl) return;
    setThumb({
      left: activeEl.offsetLeft,
      width: activeEl.offsetWidth,
    });
  };

  useLayoutEffect(() => {
    measure();
  }, [value, options.length]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [value]);

  return (
    <div ref={wrapRef} className="das-seg" role="tablist" aria-label={ariaLabel}>
      {thumb && (
        <div
          className="das-seg-thumb"
          style={{
            width: thumb.width,
            transform: `translateX(${thumb.left}px)`,
          }}
        />
      )}
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              itemRefs.current[opt.value] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            className={`das-seg-item ${active ? "active" : ""}`}
            onClick={() => onChange(opt.value)}
          >
            <span>{opt.label}</span>
            {typeof opt.count === "number" && (
              <span
                className="das-tabular"
                style={{
                  fontSize: 11,
                  color: "var(--text-muted)",
                  fontWeight: 500,
                }}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ==========================================================================
   Right Inspector Sheet (Portal + symmetric slide + Esc close)
   ========================================================================== */

function useDialogEscape(open: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".das-popover")) return;
      // A nested review dialog owns Escape even during its opening animation.
      const dialogs = document.querySelectorAll('[role="dialog"]:not([inert])');
      if (dialogRef.current !== dialogs[dialogs.length - 1]) return;
      // Closing a nested modal can unmount it before the sheet handles this same event.
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  return dialogRef;
}

interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
  children: React.ReactNode;
}

export function Sheet({ open, onClose, title, footer, wide = false, children }: SheetProps) {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      const raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => setVisible(true));
      });
      return () => cancelAnimationFrame(raf);
    }
    setVisible(false);
    const t = window.setTimeout(() => setRendered(false), 210);
    return () => window.clearTimeout(t);
  }, [open]);

  const { tr } = useI18n();
  const dialogRef = useDialogEscape(open, onClose);

  if (!rendered) return null;

  return createPortal(
    <>
      <div className={`das-backdrop ${visible ? "open" : ""}`} onClick={onClose} />
      <aside
        ref={dialogRef}
        className={`das-sheet ${wide ? "wide" : ""} ${visible ? "open" : ""}`}
        role="dialog"
        aria-modal="true"
      >
        <div className="das-sheet-head">
          <div className="das-sheet-title">{title}</div>
          <Button variant="ghost" size="sm" icon={<X size={15} />} onClick={onClose} aria-label={tr("关闭", "Close")} />
        </div>
        <div className="das-sheet-body">{children}</div>
        {footer && <div className="das-sheet-foot">{footer}</div>}
      </aside>
    </>,
    document.body
  );
}

/* ==========================================================================
   Modal (Portal + scale(0.96) entry + Esc close)
   ========================================================================== */

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  wide?: boolean;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export function Modal({ open, onClose, title, wide = false, footer, children }: ModalProps) {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      const raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => setVisible(true));
      });
      return () => cancelAnimationFrame(raf);
    }
    setVisible(false);
    const t = window.setTimeout(() => setRendered(false), 190);
    return () => window.clearTimeout(t);
  }, [open]);

  const { tr } = useI18n();
  const dialogRef = useDialogEscape(open, onClose);
  useLayoutEffect(() => {
    if (!open || !rendered) return;
    const trigger = document.activeElement;
    const behind = document.querySelectorAll<HTMLElement>("#root:not([inert]), .das-sheet.open:not([inert])");
    behind.forEach((el) => { el.inert = true; });
    dialogRef.current?.querySelector("button")?.focus({ preventScroll: true });
    return () => {
      behind.forEach((el) => { el.inert = false; });
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  }, [open, rendered, dialogRef]);

  if (!rendered) return null;

  return createPortal(
    <>
      <div className={`das-backdrop ${visible ? "open" : ""}`} onClick={onClose} />
      <div className="das-modal-wrap">
        <div
          ref={dialogRef}
          className={`das-modal ${wide ? "wide" : ""} ${visible ? "open" : ""}`}
          role="dialog"
          aria-modal="true"
        >
          <div className="das-modal-head">
            <span className="das-modal-title">{title}</span>
            <Button variant="ghost" size="sm" icon={<X size={15} />} onClick={onClose} aria-label={tr("关闭", "Close")} />
          </div>
          <div className="das-modal-body">{children}</div>
          {footer && <div className="das-modal-foot">{footer}</div>}
        </div>
      </div>
    </>,
    document.body
  );
}

/* ==========================================================================
   Floating Popover Helper (escapes overflow containers via portal)
   ========================================================================== */

function useAnchoredPosition(
  triggerRef: React.RefObject<HTMLElement | null>,
  open: boolean,
  align: "left" | "right" = "left",
  width?: number
) {
  const [pos, setPos] = useState<React.CSSProperties | null>(null);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const trigger = triggerRef.current;
    const update = () => {
      const rect = trigger.getBoundingClientRect();
      const popWidth = width ?? Math.max(rect.width, 176);
      const left = align === "right" ? rect.right - popWidth : rect.left;
      const below = window.innerHeight - rect.bottom - 16;
      const above = rect.top - 16;
      const up = below < 220 && above > below;
      setPos({
        ...(up ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
        left: Math.max(10, Math.min(left, window.innerWidth - popWidth - 10)),
        minWidth: popWidth,
        maxHeight: up ? above : below,
        overflowY: "auto",
        transformOrigin: `${up ? "bottom" : "top"} ${align}`,
      });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, align, width, triggerRef]);

  return pos;
}

/* ==========================================================================
   SelectMenu
   ========================================================================== */

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

interface SelectMenuProps<T extends string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  size?: "sm" | "md";
  width?: number;
  align?: "left" | "right";
}

export function SelectMenu<T extends string>({
  value,
  options,
  onChange,
  size = "md",
  width,
  align = "left",
}: SelectMenuProps<T>) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPosition(triggerRef, open, align, width);
  const current = options.find((o) => o.value === value);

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

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`das-select-btn ${size}`}
        style={width ? { width } : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-expanded={open}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {current?.label ?? value}
        </span>
        <ChevronDown
          size={13}
          style={{
            color: "var(--text-muted)",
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
            style={pos}
          >
            {options.map((opt) => {
              const selected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={`das-menu-item ${selected ? "selected" : ""}`}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                >
                  <span className="das-menu-left">
                    <span>{opt.label}</span>
                    {opt.hint && (
                      <span style={{ fontSize: 11.5, color: "var(--text-muted)", fontWeight: 400 }}>
                        {opt.hint}
                      </span>
                    )}
                  </span>
                  {selected && <Check size={14} />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}

/* ==========================================================================
   ActionMenu (compact "..." overflow menu)
   ========================================================================== */

export interface ActionMenuItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  separatorBefore?: boolean;
  onClick: () => void;
}

interface ActionMenuProps {
  trigger: React.ReactNode;
  items: ActionMenuItem[];
  align?: "left" | "right";
}

export function ActionMenu({ trigger, items, align = "right" }: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPosition(triggerRef, open, align, 184);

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

  return (
    <>
      <span
        ref={triggerRef}
        style={{ display: "inline-flex" }}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {trigger}
      </span>

      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            className="das-popover"
            style={{
              ...pos,
              width: 184,
            }}
          >
            {items.map((item) => (
              <React.Fragment key={item.key}>
                {item.separatorBefore && <div className="das-menu-sep" />}
                <button
                  type="button"
                  className={`das-menu-item ${item.danger ? "danger" : ""}`}
                  onClick={() => {
                    setOpen(false);
                    item.onClick();
                  }}
                >
                  <span className="das-menu-left">
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                </button>
              </React.Fragment>
            ))}
          </div>,
          document.body
        )}
    </>
  );
}

/* ==========================================================================
   ConfirmPopover (non-intrusive inline confirmation for destructive actions)
   ========================================================================== */

interface ConfirmPopoverProps {
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  children: React.ReactElement;
}

export function ConfirmPopover({
  message,
  confirmLabel,
  danger = true,
  onConfirm,
  children,
}: ConfirmPopoverProps) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPosition(triggerRef, open, "right", 240);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (
        !triggerRef.current?.contains(e.target as Node) &&
        !boxRef.current?.contains(e.target as Node)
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

  return (
    <>
      <span
        ref={triggerRef}
        style={{ display: "inline-flex" }}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {children}
      </span>

      {open &&
        pos &&
        createPortal(
          <div
            ref={boxRef}
            className="das-popover das-confirm-box"
            style={pos}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="das-confirm-text">{message}</div>
            <div className="das-confirm-ops">
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                {tr("取消", "Cancel")}
              </Button>
              <Button
                size="sm"
                variant={danger ? "danger" : "primary"}
                onClick={() => {
                  setOpen(false);
                  onConfirm();
                }}
              >
                {confirmLabel ?? tr("确认", "Confirm")}
              </Button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
