import { useLayoutEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { ChevronRight, FileX2, Pause, Plus } from "lucide-react";
import { useI18n } from "../i18n";
import type {
  AssocProfile,
  AssocSummary,
  DiffItem,
} from "../types";
import { AppIcon } from "./AppIcon";
import type { AppGroupRef } from "./AppActionsSheet";
import { FormatRows, type FormatActions } from "./FormatRows";
import { Button } from "./ui";

export type LedgerView = "category" | "app";

// Both columns and wrapped lines can change when the window is resized.
function verticalNeighbor(list: HTMLElement, current: HTMLButtonElement, step: number) {
  const row = current.closest(".lt-format-row");
  if (row) {
    const rows = [...list.querySelectorAll(".lt-format-row")];
    const next = rows[rows.indexOf(row) + step];
    return next?.querySelector<HTMLButtonElement>(current.classList.contains("lt-app-pull") ? ".lt-app-pull" : ".lt-key");
  }
  const cells = Array.from(list.querySelectorAll<HTMLElement>(".lt-app-cell"));
  const cell = current.closest<HTMLElement>(".lt-app-cell")!;
  const from = current.getBoundingClientRect();
  const x = from.left + from.width / 2;
  // A format in a full-width row can sit over the gap in the next row.
  const halfGap = parseFloat(getComputedStyle(cell.parentElement!).columnGap) / 2;
  const onApp = current.classList.contains("lt-app-trigger");
  for (let i = cells.indexOf(cell); cells[i]; i += step) {
    const next = cells[i];
    if (next !== cell) {
      const rect = next.getBoundingClientRect();
      if (x < rect.left - halfGap || x > rect.right + halfGap) continue;
      if (onApp) return next.querySelector("button");
    } else if (onApp) continue;

    let closest: HTMLButtonElement | undefined;
    let line = Infinity;
    let distance = Infinity;
    for (const key of next.querySelectorAll<HTMLButtonElement>(".lt-key")) {
      const rect = key.getBoundingClientRect();
      const dy = step * (rect.top - from.top);
      if (dy <= 0 || dy > line) continue;
      const dx = Math.abs(rect.left + rect.width / 2 - x);
      if (dy < line || dx < distance) {
        line = dy;
        distance = dx;
        closest = key;
      }
    }
    if (closest) return closest;
  }
}

function navigateLedger(event: KeyboardEvent<HTMLDivElement>) {
  const { target, currentTarget: list, key } = event;
  if (!(target instanceof HTMLButtonElement) || event.altKey || event.metaKey ||
    event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing) return;
  let next: HTMLButtonElement | null | undefined;
  if (key === "ArrowUp" || key === "ArrowDown") {
    next = verticalNeighbor(list, target, key === "ArrowUp" ? -1 : 1);
  } else if (key === "ArrowLeft" || key === "ArrowRight") {
    const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>("button:enabled"));
    next = buttons[buttons.indexOf(target) + (key === "ArrowLeft" ? -1 : 1)];
  } else if (key === "Home" || key === "End") {
    const formats = list.querySelectorAll<HTMLButtonElement>(".lt-key");
    next = formats[key === "Home" ? 0 : formats.length - 1];
  } else return;
  event.preventDefault();
  next?.focus();
}

export function parseCustomTargetQuery(raw: string, allowBareExtension: boolean): string | null {
  const q = raw.trim().toLowerCase();
  if (!q) return null;
  // Explicit extension e.g. ".toml", ".dwg", ".c++"
  if (/^\.[a-z0-9][a-z0-9+_.-]{0,15}$/.test(q)) return q;
  // Explicit URI protocol e.g. "magnet:", "obsidian:"
  if (/^[a-z][a-z0-9+.-]{1,18}:$/.test(q)) return q.slice(0, -1);
  // Don't suggest ".wps" when the user has found WPS by name.
  if (allowBareExtension && /^[a-z0-9]{2,8}$/.test(q)) return `.${q}`;
  return null;
}

interface LatchLedgerProps extends FormatActions {
  associations: AssocSummary[];
  filtered: AssocSummary[];
  pausedTargets?: Record<string, number>;
  loading: boolean;
  missingOnly: boolean;
  hasMissing: boolean;
  icons: Record<string, string>;
  requestIcons?: (specs: string[]) => void;
  activeProfile: AssocProfile | null;
  diffMap: Map<string, DiffItem>;
  view: LedgerView;
  search: string;
  selectedTarget: string | null;
  onSelectTarget: (target: string) => void;
  onSelectApp: (app: AppGroupRef) => void;
}

export function LatchLedger({
  associations,
  filtered,
  pausedTargets = {},
  loading,
  missingOnly,
  hasMissing,
  icons,
  requestIcons,
  activeProfile,
  diffMap,
  view,
  search,
  selectedTarget,
  onSelectTarget,
  onSelectApp,
  ...formatActions
}: LatchLedgerProps) {
  const { tr } = useI18n();
  const customTargetOffer = useMemo(() => {
    if (missingOnly) return null;
    const parsed = parseCustomTargetQuery(search, filtered.length === 0);
    if (!parsed) return null;
    const alreadyExists = associations.some((a) => a.target.toLowerCase() === parsed);
    return alreadyExists ? null : parsed;
  }, [search, associations, filtered.length, missingOnly]);

  const entries = useMemo(() => {
    const apps = new Map<string, AssocSummary[]>();
    if (view !== "app") return [];
    for (const row of filtered) {
      const key = row.executable?.toLowerCase() ?? row.display_name ?? row.effective_prog_id ?? "__unset__";
      const list = apps.get(key) ?? [];
      list.push(row);
      apps.set(key, list);
    }
    return Array.from(apps).sort(([, a], [, b]) =>
      Number(!a[0].effective_prog_id) - Number(!b[0].effective_prog_id) ||
      b.length - a.length ||
      (a[0].display_name ?? "").localeCompare(b[0].display_name ?? "")
    );
  }, [filtered, view]);

  // Keep one Tab stop without re-rendering the whole list on each arrow press.
  const listRef = useRef<HTMLDivElement>(null);
  // Keep every format in the browser's tab/search tree. Offscreen groups skip
  // layout and painting, and the native icon extractor only works one screen ahead.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!requestIcons || !list) return;
    const observer = new IntersectionObserver((entries) => {
      const batch: string[] = [];
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        batch.push((entry.target as HTMLElement).dataset.iconSpec!);
      }
      requestIcons(batch);
    }, { root: list.closest(".lt-stream, .lt-canvas"), rootMargin: "480px 0px" });
    list.querySelectorAll("[data-icon-spec]").forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [entries, requestIcons, loading, filtered, diffMap]);
  const cursor = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (cursor.current?.isConnected) return;
    const id = cursor.current?.dataset.ledgerId;
    cursor.current = (id && list?.querySelector<HTMLButtonElement>(`[data-ledger-id="${CSS.escape(id)}"]`))
      || list?.querySelector<HTMLButtonElement>(".lt-key") || null;
    if (cursor.current) cursor.current.tabIndex = 0;
  }, [entries, filtered, diffMap, loading]);

  // Compare owners instead of positions so filtering and resizing never replay a change.
  const previousOwners = useRef(new Map<string, string | null>());
  useLayoutEffect(() => {
    const previous = previousOwners.current;
    previousOwners.current = new Map(associations.map((a) => [a.target, a.effective_prog_id]));
    if (!listRef.current || !previous.size || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const changed = associations.filter((a) => previous.has(a.target) && previous.get(a.target) !== a.effective_prog_id);
    for (const { target } of changed) {
      const button = listRef.current.querySelector<HTMLElement>(`[data-ledger-id="${CSS.escape(target)}"]`);
      button?.animate([
        { translate: "-6px 0", backgroundColor: "var(--accent-soft-hover)", boxShadow: "0 0 0 2px var(--accent-ring)" },
        { translate: "0 0", offset: .36, backgroundColor: "var(--accent-soft)" },
        { translate: "0 0" },
      ], { duration: 540, easing: "ease-out" });
    }
  }, [associations]);

  if (loading) {
    return (
      <div className="lt-sections lt-loading" role="status">
        <span>{tr("正在读取默认应用…", "Reading default apps…")}</span>
        {[0, 1].map((group) => (
          <div key={group} className="lt-ledger" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="lt-app-cell">
                <div className="lt-app-meta">
                  <span className="das-skel lt-loading-icon" />
                  <span className="das-skel lt-loading-name" />
                </div>
                <span className="das-skel lt-loading-format" />
              </div>
            ))}
          </div>
        ))}
      </div>
    );
  }

  if (view === "app" && search.trim() && filtered.length === 1 && !missingOnly) {
    const row = filtered[0];
    const name = row.display_name ?? row.effective_prog_id ?? tr("未设置", "Not set");
    return (
      <div ref={listRef} className="lt-sections">
        <button className="lt-key lt-direct-result" type="button" data-ledger-id={row.target}
          onClick={() => onSelectTarget(row.target)}>
          <span>{row.target}</span>
          <AppIcon size={26} name={name} dataUrl={row.resolved_icon ? icons[row.resolved_icon] : undefined} />
          <span title={name}>{name}<small>{row.executable_missing ? tr("程序文件缺失", "Program file missing") : tr("当前默认应用", "Current default app")}</small></span>
          <strong>{tr("更换应用", "Change app")} <ChevronRight size={14} /></strong>
        </button>
      </div>
    );
  }

  const legend = new Set<DiffItem["status"] | "paused">();
  if (view === "app" && activeProfile && !missingOnly) {
    for (const { target } of filtered) {
      const diff = diffMap.get(target);
      if (diff) legend.add(pausedTargets[target] > 0 ? "paused" : diff.status);
    }
  }

  return (
    <>
      {customTargetOffer && (
        <div className="lt-custom-entry">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span className="das-ext">{customTargetOffer}</span>
            <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
              {tr("列表中没有此格式，可单独查看", "This format is outside the list. Check its default app.")}
            </span>
          </div>
          <Button
            size="sm"
            variant="primary"
            icon={<Plus size={13} />}
            onClick={() => onSelectTarget(customTargetOffer)}
          >
            {tr(`管理 ${customTargetOffer}`, `Manage ${customTargetOffer}`)}
          </Button>
        </div>
      )}

      {filtered.length === 0 ? (
        !customTargetOffer && (
          <div className="das-card">
            {missingOnly ? (
              <div className="das-empty">
                <div className="das-empty-title">{hasMissing
                  ? tr("筛选范围内没有失效关联", "No missing apps match your filters")
                  : tr("未发现失效关联", "No missing apps found")}</div>
              </div>
            ) : <div className="das-empty">
              <div className="das-empty-title">{tr("没有匹配的格式", "No matching formats")}</div>
              <div className="das-empty-desc">
                {tr(
                  "可切换分类、直接输入如 .toml 扩展名，或开启「全部后缀」。",
                  "Switch category, type an extension like .toml, or turn on All extensions."
                )}
              </div>
            </div>}
          </div>
        )
      ) : (
        <div
          ref={listRef}
          className={missingOnly ? "lt-sections lt-missing-list" : requestIcons ? "lt-sections lt-all-extensions" : "lt-sections"}
          role="toolbar"
          aria-label={tr("默认应用和格式，按方向键移动，回车查看", "Default apps and formats. Use arrow keys to move and Enter to open.")}
          onKeyDown={navigateLedger}
          onFocus={({ target }) => {
            if (!(target instanceof HTMLButtonElement) || cursor.current === target) return;
            if (cursor.current) cursor.current.tabIndex = -1;
            cursor.current = target;
            target.tabIndex = 0;
          }}
        >
          {view === "category" && <FormatRows filtered={filtered} icons={icons} diffMap={diffMap}
            pausedTargets={pausedTargets} onSelectTarget={onSelectTarget} {...formatActions} />}
          {view === "app" && (
            <section className="lt-section">
              <div className="lt-section-head">
                <h2 className="lt-section-title">
                  {missingOnly ? tr("找不到以下程序文件", "Program files not found")
                    : tr("当前默认应用", "Current default apps")}
                </h2>
                {missingOnly && <span className="lt-guide-tip">{tr("点击格式可单独更换", "Select a format to change it individually")}</span>}
                {legend.size > 0 && (
                  <div className="lt-legend-items" aria-label={tr("状态说明", "Legend")}>
                    {legend.has("matched") && <span className="lt-legend-item">
                      <span className="lt-clasp protected" /> {tr("与配置一致", "Matches profile")}
                    </span>}
                    {(legend.has("drifted") || legend.has("unset")) && <span className="lt-legend-item">
                      <span className="lt-clasp broken" /> {tr("与配置不同", "Differs from profile")}
                    </span>}
                    {legend.has("target_missing") && <span className="lt-legend-item">
                      <span className="lt-clasp missing" /> {tr("找不到配置中的应用", "Saved app unavailable")}
                    </span>}
                    {legend.has("paused") && (
                      <span className="lt-legend-item">
                        <Pause size={11} fill="currentColor" aria-hidden="true" /> {tr("已暂停保护", "Protection paused")}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className="lt-ledger by-app">
                {entries.map(([key, rows]) => {
                  const first = rows[0];
                  const isUnset = !first.effective_prog_id;
                  const missing = first.executable_missing;
                  const name = first.display_name ?? first.effective_prog_id ?? tr("未设置", "Not set");
                  const category = rows.every((r) => r.category === first.category) ? first.category : "all";
                  const wide = !missingOnly && (rows.length >= 5 || entries.length <= 3);
                  const appLabel = first.executable ? `${name}\n${first.executable}` : name;
                  const openAppSheet = () => (missing || search.trim()) && rows.length === 1
                    ? onSelectTarget(first.target)
                    : onSelectApp({
                      key,
                      displayName: name,
                      executable: first.executable,
                      resolvedIcon: first.resolved_icon,
                      category,
                      currentTargets: rows.map((r) => r.target),
                    });
                  return (
                    <div key={key} className={wide ? "lt-app-cell wide" : "lt-app-cell"}
                      data-icon-spec={requestIcons && !missing ? first.resolved_icon ?? undefined : undefined}>
                      {isUnset ? (
                        <div className="lt-app-meta" title={name}>
                          <AppIcon size={28} alt="" />
                          <span className="lt-owner-name">
                            <span className="lt-app-title unset">{name}</span>
                            <small>{tr(`${rows.length} 种格式`, `${rows.length} ${rows.length === 1 ? "format" : "formats"}`)}</small>
                          </span>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="lt-app-meta lt-app-trigger"
                          data-ledger-id={`app:${first.target}`}
                          tabIndex={-1}
                          title={missing ? tr(`${name}\n找不到程序文件，点击更换默认应用`, `${name}\nProgram file missing. Choose another app`)
                            : category === "all"
                            ? tr(`${appLabel}\n为这组格式更换默认应用`, `${appLabel}\nSwitch apps for this group`)
                            : tr(`${appLabel}\n更换默认应用，或让更多格式用「${name}」打开`, `${appLabel}\nSwitch apps or use ${name} for more formats`)}
                          onClick={openAppSheet}
                        >
                          {missing ? (
                            <>
                              <FileX2 size={20} className="lt-missing-icon" aria-hidden="true" />
                              <span className="lt-missing-name">
                                <span className="lt-app-title">{name}</span>
                                <span className="lt-missing-path" title={first.executable ?? undefined}>
                                  {missingOnly ? first.executable : tr("程序缺失", "App missing")}
                                </span>
                              </span>
                              {missingOnly && <span className="lt-replace-link">
                                {rows.length === 1 ? tr("更换应用…", "Change app…")
                                  : tr("批量更换…", "Change apps…")}
                              </span>}
                            </>
                          ) : (
                            <>
                              <AppIcon size={28} name={name} dataUrl={first.resolved_icon ? icons[first.resolved_icon] : undefined} />
                              <span className="lt-owner-name">
                                <span className="lt-app-title">{name}</span>
                                <small>{tr(`${rows.length} 种格式`, `${rows.length} ${rows.length === 1 ? "format" : "formats"}`)}</small>
                              </span>
                            </>
                          )}
                        </button>
                      )}

                      <div className="lt-keys">
                        {rows.map((row) => {
                          const diff = diffMap.get(row.target);
                          const pausedMinutes = diff && pausedTargets[row.target] > 0
                            ? Math.ceil(pausedTargets[row.target] / 60) : 0;
                          const isBroken =
                            diff?.status === "drifted" || diff?.status === "unset";
                          const isMissing = diff?.status === "target_missing";
                          const isLatched = Boolean(diff && !isBroken && !isMissing);

                          const keyStateClass = isBroken
                            ? "unlatched"
                            : isMissing
                            ? "missing"
                            : isLatched
                            ? "latched"
                            : activeProfile
                            ? "free"
                            : "";

                          const claspClass = isBroken
                            ? "broken"
                            : isMissing
                            ? "missing"
                            : diff?.guard_mode === "record_only"
                            ? "record"
                            : diff
                            ? "protected"
                            : null;

                          const appName = row.display_name ?? row.effective_prog_id ?? name;
                          const tipLines = [tr(`${row.target} · 当前使用 ${appName}`, `${row.target} · Currently using ${appName}`)];
                          if (row.executable_missing) {
                            tipLines.push(tr("找不到程序文件，点击更换应用", "Program file missing. Choose another app"));
                          }
                          if (isBroken && diff) {
                            tipLines.push(tr(`配置中使用 ${diff.expected_display_name}`, `Saved app · ${diff.expected_display_name}`));
                          } else if (isMissing && diff) {
                            tipLines.push(tr(`找不到配置中的 ${diff.expected_display_name}`, `Saved app unavailable · ${diff.expected_display_name}`));
                          } else if (diff && !pausedMinutes) {
                            tipLines.push(diff.guard_mode === "auto_restore"
                              ? tr("自动按配置改回", "Auto-restore from profile")
                              : diff.guard_mode === "record_only"
                              ? tr("仅记录", "Log only")
                              : tr("仅提醒", "Notify only"));
                          } else if (!diff && !row.executable_missing) {
                            tipLines.push(tr("点击更换默认应用", "Click to change the default app"));
                          }
                          const pausedLabel = tr(`保护已暂停，约剩 ${pausedMinutes} 分钟`, `Protection paused · ${pausedMinutes}m left`);
                          if (pausedMinutes) tipLines.push(pausedLabel);

                          const keyClass = [
                            "lt-key",
                            keyStateClass,
                            pausedMinutes > 0 ? "paused" : "",
                            selectedTarget === row.target ? "selected" : "",
                          ].filter(Boolean).join(" ");

                          return (
                            <button
                              key={row.target}
                              type="button"
                              data-ledger-id={row.target}
                              tabIndex={-1}
                              className={keyClass}
                              title={tipLines.join("\n")}
                              aria-label={pausedMinutes ? `${row.target} · ${pausedLabel}` : undefined}
                              onClick={() => onSelectTarget(row.target)}
                            >
                              {pausedMinutes > 0 ? (
                                <Pause size={10} fill="currentColor" aria-hidden="true" />
                              ) : claspClass && (
                                <span
                                  className={`lt-clasp ${claspClass}`}
                                  aria-hidden="true"
                                />
                              )}
                              <span>{row.target}</span>
                            </button>
                          );
                        })}
                      </div>

                      {!isUnset && !missingOnly && (
                        <button
                          type="button"
                          className="lt-owner-more"
                          tabIndex={-1}
                          aria-label={tr(`更换 ${name} 这组格式的默认应用`, `Change defaults for ${name}`)}
                          title={tr(`更换 ${name} 这组格式的默认应用`, `Change defaults for ${name}`)}
                          onClick={openAppSheet}
                        >
                          <ChevronRight size={16} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}
    </>
  );
}
