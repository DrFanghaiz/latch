import { memo, useLayoutEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../api";
import type { GlassMode } from "../App";

export const GlassOptics = memo(function GlassOptics({ mode }: { mode: GlassMode }) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.glass = mode;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const reducedTransparency = window.matchMedia("(prefers-reduced-transparency: reduce)");
    const highContrast = window.matchMedia("(forced-colors: active), (prefers-contrast: more)");
    const shell = document.querySelector<HTMLElement>(".lt-shell");
    let frame = 0;
    let pending: PointerEvent | null = null;

    const reflect = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      pending = event;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const pos = pending;
        if (!pos || !shell) return;
        const bounds = shell.getBoundingClientRect();
        const px = `${Math.round(pos.clientX - bounds.left)}px`;
        const py = `${Math.round(pos.clientY - bounds.top)}px`;
        if (shell.style.getPropertyValue("--px") !== px) shell.style.setProperty("--px", px);
        if (shell.style.getPropertyValue("--py") !== py) shell.style.setProperty("--py", py);
        const target = pos.target instanceof Element ? pos.target : null;
        const track = target?.closest<HTMLElement>(".lt-navrows, .das-seg");
        const lens = track?.querySelector<HTMLElement>(".lt-lens, .das-seg-thumb");
        if (lens) {
          const lx = `${Math.round(pos.clientX - lens.getBoundingClientRect().left)}px`;
          if (lens.style.getPropertyValue("--lx") !== lx) lens.style.setProperty("--lx", lx);
        }
      });
    };

    const leave = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      pending = null;
      shell?.style.removeProperty("--px");
      shell?.style.removeProperty("--py");
    };

    const stop = () => {
      leave();
      shell?.removeEventListener("pointermove", reflect);
      shell?.removeEventListener("pointerleave", leave);
    };

    let nativeRequest = 0;
    let requested: boolean | undefined;
    const sync = () => {
      const liquid = !highContrast.matches &&
        (mode === "glass" || (mode === "system" && !reducedTransparency.matches));
      root.toggleAttribute("data-liquid", liquid);
      // Keep the opaque glass palette until the OS has accepted the backdrop.
      const native = liquid && !reducedTransparency.matches;
      if (isTauriRuntime() && requested !== native) {
        requested = native;
        const request = ++nativeRequest;
        root.removeAttribute("data-main-backdrop");
        invoke<boolean>("set_main_glass", { enabled: native }).then((applied) => {
          if (request === nativeRequest) root.toggleAttribute("data-main-backdrop", applied);
        }).catch((error) => console.warn("系统背景效果不可用，已保留窗口底色", error));
      }
      if (!liquid || motion.matches || !shell) return stop();
      shell.addEventListener("pointermove", reflect);
      shell.addEventListener("pointerleave", leave);
    };

    sync();
    motion.addEventListener("change", sync);
    reducedTransparency.addEventListener("change", sync);
    highContrast.addEventListener("change", sync);
    return () => {
      ++nativeRequest;
      root.removeAttribute("data-main-backdrop");
      motion.removeEventListener("change", sync);
      reducedTransparency.removeEventListener("change", sync);
      highContrast.removeEventListener("change", sync);
      stop();
    };
  }, [mode]);

  return null;
});
