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
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"restore" | "keep" | null>(null);
  const [hovered, setHovered] = useState(false);
  const [remainingMs, setRemainingMs] = useState(AUTO_DISMISS_MS);

  useEffect(() => {
    resolveAndSyncTheme();
    let disposed = false;
    let unlisten: (() => void) | null = null;

    let request = 0;
    const load = () => {
      const id = ++request;
      resolveAndSyncTheme();
      api.getPendingAlert().then((data) => {
        if (!disposed && id === request) {
          setPayload(data);
          setActionError(null);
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
    if (!payload || hovered || busy !== null || actionError) return;
    if (remainingMs <= 0) {
      void api.dismissAlertWindow();
      return;
    }
    const timer = window.setInterval(() => {
      setRemainingMs((prev) => Math.max(0, prev - 100));
    }, 100);
    return () => window.clearInterval(timer);
  }, [payload, hovered, busy, actionError, remainingMs <= 0]);

  if (!payload || payload.items.length === 0) {
    return null;
  }

  const first = payload.items[0];
  const count = payload.items.length;
  const reviewOnly = payload.items.some((item) => !item.actual_prog_id || item.actual_executable_missing) || Boolean(actionError);

  const targetText = first.target;
  const actual = first.actual_display_name ?? first.actual_prog_id;
  const suffixText = count > 1
    ? tr(`等 ${count} 项不同`, `+ ${count - 1} more`)
    : first.actual_executable_missing ? tr("找不到程序", "App missing")
    : actual ? tr(`现用 ${actual}`, `uses ${actual}`) : tr("未设置", "not set");
  const ownerSummary = count > 1
    ? tr(`配置 · ${payload.profile_name}`, `vs ${payload.profile_name}`)
    : tr(`配置 ${first.expected_display_name}`, `→ ${first.expected_display_name}`);
  const fullTitle = payload.items.map((i) =>
    `${i.target} · ${i.actual_display_name ?? i.actual_prog_id ?? tr("未设置", "Not set")} → ${i.expected_display_name}`
  ).join("\n");
  const details = tr(`当前默认应用 →「${payload.profile_name}」\n${fullTitle}\n点击查看详情`, `Current → “${payload.profile_name}”\n${fullTitle}\nClick to review`);
  const previewHint = tr("仅供预览，点击只会关闭提醒", "Preview only. Click to dismiss without making changes.");
  const saveHint = tr(
    `把这 ${count} 项当前的默认应用存入「${payload.profile_name}」，不改 Windows 默认应用`,
    `Save the current defaults shown here to “${payload.profile_name}”. Windows defaults stay unchanged.`
  );
  const applyHint = tr(
    `按「${payload.profile_name}」更改这 ${count} 项默认应用\n${fullTitle}`,
    `Apply “${payload.profile_name}” to the defaults shown here\n${fullTitle}`
  );

  const handleRestore = async () => {
    setBusy("restore");
    try {
      await api.alertRestoreAll(payload);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleKeep = async () => {
    setBusy("keep");
    try {
      if (reviewOnly) await api.alertOpenMain();
      else await api.alertKeepCurrent(payload);
    } catch (err) {
      setActionError(String(err));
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
          title={actionError ?? details}
        >
          <span className="lt-hud-dot" aria-hidden="true" />
          <span className="lt-hud-title">
            <span className="lt-hud-ext">{targetText}</span>
            <span className="lt-hud-suffix">{actionError ? tr("操作未完成", "Action failed") : suffixText}</span>
          </span>
          {payload.is_preview && <span className="lt-hud-tag">{tr("预览", "Demo")}</span>}
        </button>

        <div className="lt-hud-meta">
          <button
            type="button"
            className="lt-hud-owner"
            onClick={() => api.alertOpenMain()}
            title={details}
          >
            {ownerSummary}
          </button>
          <span className="lt-hud-sep" aria-hidden="true">·</span>
          <button
            type="button"
            className="lt-hud-keep"
            disabled={busy !== null}
            onClick={handleKeep}
            title={reviewOnly ? tr("打开主界面核对", "Review in Latch") : payload.is_preview ? previewHint : saveHint}
          >
            {busy === "keep" ? "…" : reviewOnly ? tr("查看", "Review") : tr("更新配置", "Update profile")}
          </button>
        </div>
      </div>

      <div className="lt-hud-actions">
        <button
          type="button"
          className="lt-hud-restore"
          disabled={busy !== null || Boolean(actionError)}
          onClick={handleRestore}
          title={payload.is_preview ? previewHint : applyHint}
        >
          {busy === "restore" ? "…" : actual || count > 1 ? tr("按配置改回", "Use profile") : tr("按配置设置", "Use profile")}
        </button>

        <button
          type="button"
          className="lt-hud-close"
          onClick={() => api.dismissAlertWindow()}
          aria-label={tr("仅关闭提醒", "Dismiss only")}
          title={tr("关闭提醒，不更改默认应用或配置", "Dismiss without changing defaults or the profile")}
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
