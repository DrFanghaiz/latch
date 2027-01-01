import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import { toast } from "./ui";

export function WindowControls() {
  const { tr } = useI18n();
  const [maximized, setMaximized] = useState(false);
  const maximize = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    const button = maximize.current!;
    const unlisten = win.listen<0 | 1 | 2>("latch://maximize-state", ({ payload }) => {
      button.dataset.pointer = (["idle", "hover", "pressed"] as const)[payload];
    });
    let frame = 0;
    const sync = () => {
      frame = 0;
      win.isMaximized().then(setMaximized)
        .catch((error) => console.error("无法读取窗口状态", error));
      // WebView text scaling can differ from the monitor DPI. Send physical edges.
      const { left, right, bottom } = button.getBoundingClientRect();
      const px = (n: number) => Math.round(n * window.devicePixelRatio);
      invoke("position_maximize_button", {
        left: px(left), right: px(right), bottom: px(bottom),
      }).catch((error) => console.error("无法设置窗口贴靠区域", error));
    };
    // Moving between displays can change devicePixelRatio without a CSS resize.
    // Measure after WebView2 has laid out the new caption, once per frame.
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(sync);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(button);
    const scaleChanged = win.onScaleChanged(schedule);
    window.addEventListener("resize", schedule);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      void scaleChanged.then((stop) => stop());
      void unlisten.then((stop) => stop());
    };
  }, []);

  const control = (action: "minimize" | "toggleMaximize" | "close", label: string, glyph: string) => (
    <button type="button" className={action} aria-label={label} title={label}
      ref={action === "toggleMaximize" ? maximize : undefined}
      disabled={!isTauriRuntime()}
      onClick={() => getCurrentWindow()[action]().catch((error) =>
        toast.error(tr(`窗口操作失败，${error}`, `Window action failed. ${error}`)))}>
      <span aria-hidden="true">{glyph}</span>
    </button>
  );

  // Sheets make #root inert. The window itself must still be operable.
  return createPortal(
    <div className="lt-window-controls" data-tauri-drag-region="deep">
      {control("minimize", tr("最小化", "Minimize"), "\uE921")}
      {control("toggleMaximize", maximized ? tr("还原窗口", "Restore window") : tr("最大化", "Maximize"),
        maximized ? "\uE923" : "\uE922")}
      {control("close", tr("关闭窗口", "Close window"), "\uE8BB")}
    </div>,
    document.body
  );
}
