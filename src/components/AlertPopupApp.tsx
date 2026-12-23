import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { PendingAlertPayload } from "../types";

const THEME_STORAGE_KEY = "latch-theme-mode";
const AUTO_DISMISS_MS = 8_500;

function isNativeTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function resolveAndSyncTheme(): boolean {
  let mode = "system";
  try {
    mode = localStorage.getItem(THEME_STORAGE_KEY) ?? "system";
  } catch {
    // ignore
  }
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const isDark = mode === "system" ? mq.matches : mode === "dark";
  const root = document.documentElement;
  root.dataset.theme = isDark ? "dark" : "light";
  root.dataset.windowMode = "alert";
  if (isNativeTauriRuntime()) {
    root.dataset.nativeAcrylic = "1";
  } else {
    delete root.dataset.nativeAcrylic;
  }
  void api.setAlertTheme(isDark);
  return isDark;
}

export function AlertPopupApp() {
  const { tr } = useI18n();
  const [payload, setPayload] = useState<PendingAlertPayload | null>(null);
  const [busy, setBusy] = useState<"restore" | "keep" | null>(null);
  const [hovered, setHovered] = useState(false);
  const [remainingMs, setRemainingMs] = useState(AUTO_DISMISS_MS);

  useEffect(() => {
    resolveAndSyncTheme();
    let disposed = false;
    let unlisten: (() => void) | null = null;

    const load = () => {
      resolveAndSyncTheme();
      api.getPendingAlert().then((data) => {
        if (!disposed) {
          setPayload(data);
          setRemainingMs(AUTO_DISMISS_MS);
        }
      });
    };
    load();

    api.onAlertUpdated(load).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        void api.dismissAlertWindow();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (!payload || hovered || busy !== null) return;
    if (remainingMs <= 0) {
      void api.dismissAlertWindow();
      return;
    }
    const timer = window.setInterval(() => {
      setRemainingMs((prev) => {
        const next = prev - 100;
        if (next <= 0) {
          void api.dismissAlertWindow();
          return 0;
        }
        return next;
      });
    }, 100);
    return () => window.clearInterval(timer);
  }, [payload, hovered, busy, remainingMs <= 0]);

  if (!payload || payload.items.length === 0) {
    return null;
  }

  const first = payload.items[0];
  const count = payload.items.length;

  const targetText = first.target;
  const suffixText =
    count === 1
      ? first.actual_display_name
        ? tr(`被 ${first.actual_display_name} 接管`, `→ ${first.actual_display_name}`)
        : tr("打开方式已清空", "cleared")
      : tr(`等 ${count} 项被修改`, `+${count - 1} changed`);

  const owners = Array.from(new Set(payload.items.map((i) => i.expected_display_name)));
  const ownerSummary =
    owners.length <= 1
      ? tr(`原 ${owners[0]}`, `Was ${owners[0]}`)
      : tr(`原 ${owners[0]} 等`, `Was ${owners[0]}…`);

  const fullTitle = payload.items
    .map(
      (i) =>
        `${i.target}：${i.actual_display_name ?? "已清空"} → ${i.expected_display_name}`
    )
    .join("\n");

  const handleRestore = async () => {
    setBusy("restore");
    try {
      await api.alertRestoreAll();
    } finally {
      setBusy(null);
    }
  };

  const handleKeep = async () => {
    setBusy("keep");
    try {
      await api.alertKeepCurrent();
    } finally {
      setBusy(null);
    }
  };

  const progressPct = Math.max(0, Math.min(100, (remainingMs / AUTO_DISMISS_MS) * 100));

  return (
    <div
      className="lt-hud"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="lt-hud-body" data-tauri-drag-region>
        <button
          type="button"
          className="lt-hud-headline"
          onClick={() => api.alertOpenMain()}
          title={`${fullTitle}\n点击打开 Latch 查看详情`}
        >
          <span className="lt-hud-dot" aria-hidden="true" />
          <span className="lt-hud-title">
            <span className="lt-hud-ext">{targetText}</span>
            <span className="lt-hud-suffix">{suffixText}</span>
          </span>
          {payload.is_preview && <span className="lt-hud-tag">{tr("预览", "Demo")}</span>}
        </button>

        <div className="lt-hud-meta">
          <button
            type="button"
            className="lt-hud-owner"
            onClick={() => api.alertOpenMain()}
            title={`${fullTitle}\n点击打开 Latch 查看详情`}
          >
            {ownerSummary}
          </button>
          <span className="lt-hud-sep" aria-hidden="true">·</span>
          <button
            type="button"
            className="lt-hud-keep"
            disabled={busy !== null}
            onClick={handleKeep}
            title="认可此次修改并更新配置"
          >
            {busy === "keep" ? "…" : tr("保留", "Keep")}
          </button>
        </div>
      </div>

      <div className="lt-hud-actions">
        <button
          type="button"
          className="lt-hud-restore"
          disabled={busy !== null}
          onClick={handleRestore}
          title={tr("一键恢复原默认软件", "Restore previous defaults")}
        >
          {busy === "restore" ? "…" : tr("恢复", "Restore")}
        </button>

        <button
          type="button"
          className="lt-hud-close"
          onClick={() => api.dismissAlertWindow()}
          aria-label="忽略并关闭"
          title="忽略"
        >
          <X size={11.5} strokeWidth={2} />
        </button>
      </div>

      <div className="lt-hud-life" aria-hidden="true">
        <div className="lt-hud-life-fill" style={{ width: `${progressPct}%` }} />
      </div>
    </div>
  );
}
