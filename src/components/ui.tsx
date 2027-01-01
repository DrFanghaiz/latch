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
  undo?: () => void;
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

function pushToast(kind: ToastKind, message: string, duration = 3200, undo?: () => void) {
  const id = toastSeq++;
  toastList = [...toastList.filter((t) => !undo || !t.undo).slice(-2), { id, kind, message, undo }];
  emitToasts();
  window.setTimeout(() => dismissToast(id), duration);
}

export const toast = {
  changed: (msg: string, undo: () => void) => pushToast("success", msg, 6500, undo),
  clearUndo: () => {
    toastList = toastList.filter((t) => !t.undo);
    emitToasts();
  },
  success: (msg: string) => pushToast("success", msg, 2800),
  error: (msg: string) => pushToast("error", msg, 4200),
  warning: (msg: string) => pushToast("warning", msg, 3800),
  info: (msg: string) => pushToast("info", msg, 2800),
};

export function Toaster() {
  const { tr } = useI18n();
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
          {item.undo && <button type="button" className="lt-undo-link" onClick={item.undo}>
            {tr("撤销…", "Undo…")}
          </button>}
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

function navigateTabs(event: React.KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const index = tabs.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  let next;
  switch (event.key) {
    case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
    case "ArrowRight": next = (index + 1) % tabs.length; break;
    case "Home": next = 0; break;
    case "End": next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next].focus();
  if (next !== index) tabs[next].click();
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: SegmentedControlProps<T>) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  const prevThumb = useRef<{ left: number; width: number; value: T } | null>(null);
  const drag = useRef<{
    pointer: number;
    startX: number;
    mid: number;
    baseLeft: number;
    visualLeft: number;
    active: boolean;
    choice: T;
    points: Array<{ value: T; mid: number; left: number; width: number }>;
  } | null>(null);
  const swallowClick = useRef(false);

  const measure = () => {
    const wrap = wrapRef.current;
    const activeEl = itemRefs.current[value];
    if (!wrap || !activeEl) return;
    setThumb({
      left: activeEl.offsetLeft,
      width: activeEl.offsetWidth,
    });
  };

  const resetDrag = () => {
    const grip = drag.current;
    if (!grip) return;
    drag.current = null;
    const track = wrapRef.current;
    if (track?.hasPointerCapture(grip.pointer)) track.releasePointerCapture(grip.pointer);
    if (!grip.active) return;
    if (track) delete track.dataset.dragging;
    const activeEl = itemRefs.current[value];
    if (thumbRef.current) {
      thumbRef.current.getAnimations().forEach((a) => a.cancel());
      const left = activeEl?.offsetLeft ?? grip.baseLeft;
      thumbRef.current.style.transform = `translateX(${left}px)`;
    }
  };

  useEffect(() => {
    const cancelOnGlobalEnd = (e: Event) => {
      const grip = drag.current;
      if (!grip) return;
      if (e instanceof PointerEvent && e.pointerId !== grip.pointer) return;
      resetDrag();
    };
    window.addEventListener("pointerup", cancelOnGlobalEnd);
    window.addEventListener("pointercancel", cancelOnGlobalEnd);
    window.addEventListener("blur", cancelOnGlobalEnd);
    return () => {
      window.removeEventListener("pointerup", cancelOnGlobalEnd);
      window.removeEventListener("pointercancel", cancelOnGlobalEnd);
      window.removeEventListener("blur", cancelOnGlobalEnd);
      resetDrag();
    };
  }, [value]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const activeEl = itemRefs.current[value];
    if (!wrap || !activeEl) return;
    const next = { left: activeEl.offsetLeft, width: activeEl.offsetWidth };
    const prev = prevThumb.current;
    prevThumb.current = { ...next, value };
    setThumb(next);

    const thumbEl = thumbRef.current;
    if (thumbEl) thumbEl.style.transform = `translateX(${next.left}px)`;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isLiquid = document.documentElement.hasAttribute("data-liquid");
    if (!thumbEl || !prev || prev.value === value || !isLiquid || reduced) return;
    const delta = prev.left - next.left;
    if (Math.abs(delta) < 0.5) return;
    thumbEl.getAnimations().forEach((a) => a.cancel());
    const stretch = Math.min(0.23, Math.abs(delta) / 430);
    const pose = (d: number, z: number) =>
      `translateX(${next.left + d}px) scale(${1 + z}, ${1 - z * 0.34})`;
    thumbEl.animate(
      [
        { transform: pose(delta, 0), easing: "ease-in" },
        { offset: 0.22, transform: pose(delta * 0.65, stretch), easing: "cubic-bezier(.15,.66,.29,1)" },
        { offset: 0.72, transform: pose(-Math.sign(delta) * Math.min(3, Math.abs(delta) * 0.045), -0.02), easing: "ease-out" },
        { transform: pose(0, 0) },
      ],
      { duration: Math.min(365, 230 + Math.abs(delta) * 0.52) }
    );
  }, [value, options.length]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [value]);

  return (
    <div ref={wrapRef} className="das-seg" role="tablist" aria-label={ariaLabel} onKeyDown={navigateTabs}
      onClickCapture={(e) => {
        if (swallowClick.current && e.detail) {
          e.stopPropagation();
          e.preventDefault();
          swallowClick.current = false;
        }
      }}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || !thumb || !itemRefs.current[value]?.contains(e.target as Node)) return;
        const points = options
          .map((opt) => {
            const el = itemRefs.current[opt.value];
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { value: opt.value, mid: r.left + r.width / 2, left: el.offsetLeft, width: el.offsetWidth };
          })
          .filter((p): p is NonNullable<typeof p> => p !== null);
        const current = points.find((p) => p.value === value);
        if (!current || points.length < 2) return;
        drag.current = {
          pointer: e.pointerId,
          startX: e.clientX,
          mid: current.mid,
          baseLeft: current.left,
          visualLeft: current.left,
          active: false,
          choice: value,
          points,
        };
      }}
      onPointerMove={(e) => {
        const grip = drag.current;
        if (!grip || grip.pointer !== e.pointerId || !thumb) return;
        if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
          resetDrag();
          return;
        }
        const track = e.currentTarget;
        const delta = e.clientX - grip.startX;
        if (!grip.active) {
          if (Math.abs(delta) < 4) return;
          grip.active = true;
          track.setPointerCapture(e.pointerId);
          thumbRef.current?.getAnimations().forEach((a) => a.cancel());
          track.dataset.dragging = "true";
        }
        const firstMid = grip.points[0].mid;
        const lastMid = grip.points[grip.points.length - 1].mid;
        const pos = Math.max(firstMid, Math.min(grip.mid + delta, lastMid));
        const target = grip.points.reduce((a, b) =>
          Math.abs(a.mid - pos) < Math.abs(b.mid - pos) ? a : b
        );
        grip.choice = target.value;
        const tx = grip.baseLeft + (pos - grip.mid);
        grip.visualLeft = tx;
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (thumbRef.current) {
          if (reduced) {
            thumbRef.current.style.transform = `translateX(${tx}px)`;
          } else {
            const scale = 1 + Math.min(0.15, Math.abs(target.mid - pos) * 0.005);
            thumbRef.current.style.transform = `translateX(${tx}px) scale(${scale}, 1.06)`;
          }
        }
      }}
      onPointerUp={(e) => {
        const grip = drag.current;
        if (!grip || grip.pointer !== e.pointerId) return;
        const wasActive = grip.active;
        const { choice, visualLeft } = grip;
        resetDrag();
        if (!wasActive) return;
        swallowClick.current = true;
        window.setTimeout(() => { swallowClick.current = false; }, 0);
        if (choice !== value) {
          prevThumb.current = {
            left: visualLeft,
            width: thumb?.width ?? 0,
            value,
          };
          itemRefs.current[choice]?.focus({ preventScroll: true });
          onChange(choice);
        } else {
          measure();
        }
      }}
      onPointerCancel={(e) => {
        if (drag.current?.pointer !== e.pointerId) return;
        resetDrag();
        measure();
      }}
      onLostPointerCapture={(e) => {
        if (drag.current?.pointer !== e.pointerId) return;
        resetDrag();
        measure();
      }}>
      {thumb && (
        <div
          ref={thumbRef}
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
            tabIndex={active ? 0 : -1}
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

// Mount immediately. Only keep a closing panel around while it fades out.
function usePanelPresence(open: boolean) {
  const [retained, setRetained] = useState(open);
  useLayoutEffect(() => {
    if (open || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setRetained(open);
      return;
    }
    if (!retained) return;
    const timer = window.setTimeout(() => setRetained(false), 120);
    return () => window.clearTimeout(timer);
  }, [open, retained]);
  return open || retained;
}

function tabStops(dialog: HTMLElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>(
    "button, input, select, textarea, a[href], [tabindex]"
  )).filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
}

export function useDialog(open: boolean, onClose: () => void, kind: "sheet" | "modal") {
  const dialogRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current!;
    const trigger = document.activeElement;
    const behind = document.querySelectorAll<HTMLElement>(
      kind === "modal" ? "#root:not([inert]), .das-sheet:not([inert])" : "#root:not([inert])"
    );
    behind.forEach((el) => { el.inert = true; });
    dialog.inert = false;
    const initial = kind === "modal" ? dialog.querySelector<HTMLElement>("[data-initial-focus],button") : dialog;
    initial?.focus({ preventScroll: true });
    return () => {
      // The closing dialog remains mounted during its exit transition.
      // Keep React's focus restoration from moving focus back inside it.
      dialog.inert = true;
      behind.forEach((el) => { el.inert = false; });
      if (!(trigger instanceof HTMLElement)) return;
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
      else if (trigger.dataset.ledgerId) {
        // A changed app can move the format to another group while the inspector is open.
        queueMicrotask(() => {
          if (document.activeElement === document.body || dialog.contains(document.activeElement)) {
            document.querySelector<HTMLButtonElement>('.lt-sections button[tabindex="0"]')?.focus();
          }
        });
      }
    };
  }, [open, kind]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || (e.key !== "Escape" && e.key !== "Tab") ||
          document.querySelector(".das-popover")) return;
      // A nested review dialog owns Escape even during its opening animation.
      const dialogs = document.querySelectorAll('[role="dialog"]:not([inert])');
      if (dialogRef.current !== dialogs[dialogs.length - 1]) return;
      if (e.key === "Tab") {
        const dialog = dialogRef.current!;
        const stops = tabStops(dialog);
        const first = stops[0];
        const last = stops[stops.length - 1];
        if (e.shiftKey ? e.target === first || e.target === dialog : e.target === last) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        }
        return;
      }
      // Closing a nested modal can unmount it before the sheet handles this same event.
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  return dialogRef;
}

const SheetPanelId = React.createContext("");

export function SheetTabs<T extends string>({
  value, options, onChange, ariaLabel, actions,
}: SegmentedControlProps<T> & { actions?: React.ReactNode }) {
  const panelId = React.useContext(SheetPanelId);
  return (
    <div className="das-sheet-nav">
      <div className="das-sheet-tabs" role="tablist" aria-label={ariaLabel} onKeyDown={navigateTabs}>
        {options.map(({ value: key, label, count }) => (
          <button
            key={key}
            id={`${panelId}-tab-${key}`}
            type="button"
            role="tab"
            tabIndex={key === value ? 0 : -1}
            aria-selected={key === value}
            aria-controls={panelId}
            onClick={() => onChange(key)}
          >
            {label}
            {count !== undefined && <span className="das-tabular">{count}</span>}
          </button>
        ))}
      </div>
      {actions}
    </div>
  );
}

interface SheetProps {
  className?: string;
  toolbar?: React.ReactNode;
  sectionKey?: string;
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
  children: React.ReactNode;
}

export function Sheet({
  open, onClose, title, footer, wide = false, children, className = "", toolbar, sectionKey,
}: SheetProps) {
  const panelId = React.useId();
  const rendered = usePanelPresence(open);
  const { tr } = useI18n();
  const dialogRef = useDialog(open, onClose, "sheet");
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (sectionKey) bodyRef.current?.scrollTo(0, 0);
  }, [sectionKey]);

  if (!rendered) return null;

  return createPortal(
    <>
      <div className={`das-backdrop ${open ? "open" : ""}`} onClick={onClose} />
      <aside
        ref={dialogRef}
        className={`das-sheet ${wide ? "wide" : ""} ${open ? "open" : ""} ${className}`}
        tabIndex={-1}
        aria-labelledby={`${panelId}-title`}
        role="dialog"
        aria-modal="true"
      >
        <div className="das-sheet-head">
          <div className="das-sheet-title" id={`${panelId}-title`}>{title}</div>
          <Button variant="ghost" size="sm" icon={<X size={15} />} onClick={onClose} aria-label={tr("关闭", "Close")} />
        </div>
        {toolbar && <SheetPanelId.Provider value={panelId}>{toolbar}</SheetPanelId.Provider>}
        <div
          className="das-sheet-body"
          id={panelId}
          ref={bodyRef}
          role={sectionKey ? "tabpanel" : undefined}
          aria-labelledby={sectionKey ? `${panelId}-tab-${sectionKey}` : undefined}
        >
          {children}
        </div>
        {footer && <div className="das-sheet-foot">{footer}</div>}
      </aside>
    </>,
    document.body
  );
}

/* ==========================================================================
   Modal (Portal + Esc close)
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
  const rendered = usePanelPresence(open);
  const { tr } = useI18n();
  const titleId = React.useId();
  const dialogRef = useDialog(open, onClose, "modal");

  if (!rendered) return null;

  return createPortal(
    <>
      <div className={`das-backdrop ${open ? "open" : ""}`} onClick={onClose} />
      <div className="das-modal-wrap">
        <div
          ref={dialogRef}
          className={`das-modal ${wide ? "wide" : ""} ${open ? "open" : ""}`}
          role="dialog"
          aria-labelledby={titleId}
          aria-modal="true"
        >
          <div className="das-modal-head">
            <span id={titleId} className="das-modal-title">{title}</span>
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

export function useAnchoredPosition(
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
      const popWidth = Math.min(width ?? Math.max(rect.width, 176), window.innerWidth - 20);
      const left = align === "right" ? rect.right - popWidth : rect.left;
      const below = window.innerHeight - rect.bottom - 16;
      const above = rect.top - 16;
      const up = below < 220 && above > below;
      setPos({
        ...(up ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
        left: Math.max(10, Math.min(left, window.innerWidth - popWidth - 10)),
        minWidth: popWidth,
        maxWidth: popWidth,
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

function usePopup(
  triggerRef: React.RefObject<HTMLElement | null>,
  align: "left" | "right",
  width?: number
) {
  const id = React.useId();
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPosition(triggerRef, open, align, width);
  const visible = open && pos !== null;

  const trigger = () => {
    const anchor = triggerRef.current!;
    return anchor instanceof HTMLButtonElement ? anchor : anchor.querySelector("button")!;
  };
  const close = () => {
    setOpen(false);
    trigger().focus({ preventScroll: true });
  };

  // The portal is outside the dialog's tab order. Resume from its trigger, wrapping at either end.
  const tabOut = (event: React.KeyboardEvent) => {
    event.preventDefault();
    const button = trigger();
    const stops = tabStops(button.closest<HTMLElement>('[role="dialog"]')!);
    const index = stops.indexOf(button);
    setOpen(false);
    stops[(index + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
  };

  useLayoutEffect(() => {
    if (!visible) return;
    const anchor = triggerRef.current!;
    const panel = panelRef.current!;
    // A picker opens on its saved choice. A confirmation opens on Cancel.
    const initial = panel.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? panel.querySelector("button");
    initial?.focus();
    const onPointer = (e: PointerEvent) => {
      if (!anchor.contains(e.target as Node) && !panel.contains(e.target as Node)) setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.contains(anchor)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [visible, triggerRef]);

  return { id, setOpen, panelRef, pos: open ? pos : null, close, tabOut };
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
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { id, setOpen, panelRef, pos, close, tabOut } = usePopup(triggerRef, align, width);
  const current = options.find((o) => o.value === value);

  return (
    <>
      <button
        id={`${id}-trigger`}
        ref={triggerRef}
        type="button"
        className={`das-select-btn ${size}`}
        style={width ? { width } : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          setOpen(true);
        }}
        aria-haspopup="listbox"
        aria-controls={pos ? id : undefined}
        aria-expanded={!!pos}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {current?.label ?? value}
        </span>
        <ChevronDown
          size={13}
          style={{
            color: "var(--text-muted)",
            flexShrink: 0,
            transform: pos ? "rotate(180deg)" : "none",
            transition: "transform 160ms var(--ease-out)",
          }}
        />
      </button>

      {pos &&
        createPortal(
          <div
            id={id}
            ref={panelRef}
            className="das-popover"
            role="listbox"
            aria-labelledby={`${id}-trigger`}
            style={pos}
            onKeyDown={(e) => {
              if (e.key === "Tab") return tabOut(e);
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
              e.preventDefault();
              const items = Array.from(e.currentTarget.querySelectorAll("button"));
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
                : (index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
              items[next].focus();
            }}
          >
            {options.map((opt) => {
              const selected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  className={`das-menu-item ${selected ? "selected" : ""}`}
                  onClick={() => {
                    close();
                    onChange(opt.value);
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
  const triggerRef = useRef<HTMLSpanElement>(null);
  const { id, setOpen, panelRef, pos, close, tabOut } = usePopup(triggerRef, "right", 240);

  return (
    <>
      <span ref={triggerRef} style={{ display: "inline-flex" }}>
        {React.cloneElement(children, {
          "aria-haspopup": "dialog",
          "aria-expanded": !!pos,
          "aria-controls": pos ? id : undefined,
          onClick: (e: React.MouseEvent) => {
            children.props.onClick?.(e);
            e.stopPropagation();
            setOpen((v) => !v);
          },
        })}
      </span>

      {pos &&
        createPortal(
          <div
            id={id}
            ref={panelRef}
            role="dialog"
            aria-labelledby={`${id}-message`}
            className="das-popover das-confirm-box"
            style={pos}
            onKeyDown={(e) => {
              if (e.key !== "Tab") return;
              const buttons = e.currentTarget.querySelectorAll("button");
              if (e.target === buttons[e.shiftKey ? 0 : buttons.length - 1]) tabOut(e);
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div id={`${id}-message`} className="das-confirm-text">{message}</div>
            <div className="das-confirm-ops">
              <Button size="sm" variant="ghost" onClick={close}>
                {tr("取消", "Cancel")}
              </Button>
              <Button
                size="sm"
                variant={danger ? "danger" : "primary"}
                onClick={() => {
                  close();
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
