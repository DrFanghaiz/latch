import { useMemo } from "react";
import { ChevronRight, Pause, Plus } from "lucide-react";
import { useI18n } from "../i18n";
import type {
  AssocCategory,
  AssocProfile,
  AssocSummary,
  DiffItem,
} from "../types";
import { AppIcon } from "./AppIcon";
import type { AppGroupRef } from "./AppActionsSheet";
import { Button, Switch } from "./ui";

export type LatchFilter = "all" | "latched" | "free";

export function filterAssociations(
  associations: AssocSummary[],
  diffMap: Map<string, DiffItem>,
  selectedCat: AssocCategory | "all",
  latchFilter: LatchFilter,
  search: string
): AssocSummary[] {
  const q = search.trim().toLowerCase();
  if (selectedCat === "all" && latchFilter === "all" && !q) return associations;
  return associations.filter((a) => {
    if (selectedCat !== "all" && a.category !== selectedCat) return false;
    const diff = diffMap.get(a.target);
    if (latchFilter === "latched" && !diff) return false;
    if (latchFilter === "free" && diff) return false;
    return !q || (
      a.target.toLowerCase().includes(q) ||
      a.display_name?.toLowerCase().includes(q) ||
      a.effective_prog_id?.toLowerCase().includes(q) ||
      a.executable?.toLowerCase().includes(q) ||
      diff?.expected_display_name.toLowerCase().includes(q)
    );
  });
}

function parseCustomTargetQuery(raw: string, allowBareExtension: boolean): string | null {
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

const CATEGORIES: (AssocCategory | "all")[] = [
  "all",
  "documents",
  "images",
  "video",
  "audio",
  "archives",
  "code",
  "web_protocols",
];

interface LatchLedgerProps {
  associations: AssocSummary[];
  filtered: AssocSummary[];
  pausedTargets?: Record<string, number>;
  loading: boolean;
  icons: Record<string, string>;
  activeProfile: AssocProfile | null;
  diffMap: Map<string, DiffItem>;
  selectedCat: AssocCategory | "all";
  onSelectCat: (cat: AssocCategory | "all") => void;
  latchFilter: LatchFilter;
  onLatchFilterChange: (f: LatchFilter) => void;
  includeAllUser: boolean;
  onToggleIncludeAllUser: (val: boolean) => void;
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
  icons,
  activeProfile,
  diffMap,
  selectedCat,
  onSelectCat,
  latchFilter,
  onLatchFilterChange,
  includeAllUser,
  onToggleIncludeAllUser,
  search,
  selectedTarget,
  onSelectTarget,
  onSelectApp,
}: LatchLedgerProps) {
  const { tr, categoryLabel } = useI18n();
  const visibleCategories = useMemo<(AssocCategory | "all")[]>(
    () =>
      selectedCat === "other" || associations.some((a) => a.category === "other")
        ? [...CATEGORIES, "other"]
        : CATEGORIES,
    [associations, selectedCat]
  );
  const customTargetOffer = useMemo(() => {
    const parsed = parseCustomTargetQuery(search, filtered.length === 0);
    if (!parsed) return null;
    const alreadyExists = associations.some((a) => a.target.toLowerCase() === parsed);
    return alreadyExists ? null : parsed;
  }, [search, associations, filtered.length]);

  const sections = useMemo(() => {
    const byCategory = new Map<AssocCategory, Map<string, AssocSummary[]>>();
    for (const row of filtered) {
      const apps = byCategory.get(row.category) ?? new Map<string, AssocSummary[]>();
      const key =
        row.executable?.toLowerCase() ??
        row.display_name ??
        row.effective_prog_id ??
        "__unset__";
      const list = apps.get(key) ?? [];
      list.push(row);
      apps.set(key, list);
      byCategory.set(row.category, apps);
    }
    return Array.from(byCategory);
  }, [filtered]);

  return (
    <>
      <div className="lt-rail">
        <div className="lt-tabs" role="tablist" aria-label={tr("文件分类", "Categories")}>
          {visibleCategories.map((cat) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={selectedCat === cat}
              className={`lt-tab ${selectedCat === cat ? "active" : ""}`}
              onClick={() => onSelectCat(cat)}
            >
              {categoryLabel(cat)}
            </button>
          ))}
        </div>

        <div className="lt-rail-right">
          {activeProfile && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
              <button
                type="button"
                className={`lt-filter-pill ${latchFilter === "latched" ? "active" : ""}`}
                aria-pressed={latchFilter === "latched"}
                onClick={() =>
                  onLatchFilterChange(latchFilter === "latched" ? "all" : "latched")
                }
              >
                {tr("已加入配置", "In profile")}
              </button>
              <button
                type="button"
                className={`lt-filter-pill ${latchFilter === "free" ? "active" : ""}`}
                aria-pressed={latchFilter === "free"}
                onClick={() =>
                  onLatchFilterChange(latchFilter === "free" ? "all" : "free")
                }
              >
                {tr("未加入配置", "Not in profile")}
              </button>
            </div>
          )}

          <label className="lt-inline-switch">
            <span>{tr("全部后缀", "All formats")}</span>
            <Switch
              checked={includeAllUser}
              onChange={onToggleIncludeAllUser}
              ariaLabel={tr("显示系统全部已配置后缀", "Show all user extensions")}
            />
          </label>

          <span className="lt-count-quiet">
            {tr(`${filtered.length} 项`, `${filtered.length}`)}
          </span>
        </div>
      </div>

      {!loading && filtered.length > 0 && activeProfile && (
        <div className="lt-hint-bar">
          <div className="lt-legend-items" aria-label={tr("状态说明", "Legend")}>
            <span className="lt-legend-item">
              <span className="lt-clasp protected" /> {tr("与配置一致", "Matches profile")}
            </span>
            <span className="lt-legend-item">
              <span className="lt-clasp broken" /> {tr("与配置不同", "Differs from profile")}
            </span>
            {filtered.some((row) => diffMap.has(row.target) && pausedTargets[row.target] > 0) && (
              <span className="lt-legend-item">
                <Pause size={11} fill="currentColor" aria-hidden="true" /> {tr("已暂停保护", "Protection paused")}
              </span>
            )}
          </div>
        </div>
      )}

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

      {loading && associations.length === 0 ? (
        <div className="das-card">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="das-skeleton-row">
              <div className="das-skel" style={{ width: 24, height: 24, borderRadius: 6 }} />
              <div className="das-skel" style={{ width: 120, height: 14 }} />
              <div className="das-skel" style={{ width: 52, height: 24 }} />
              <div className="das-skel" style={{ width: 56, height: 24 }} />
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        !customTargetOffer && (
          <div className="das-card">
            <div className="das-empty">
              <div className="das-empty-title">{tr("没有匹配的格式", "No matching formats")}</div>
              <div className="das-empty-desc">
                {tr(
                  "可切换分类、直接输入如 .toml 扩展名，或开启「全部后缀」。",
                  "Switch category, type an extension like .toml, or toggle All formats."
                )}
              </div>
            </div>
          </div>
        )
      ) : (
        <div className="lt-sections">
          {sections.map(([category, apps]) => {
            const total = Array.from(apps.values()).reduce((n, list) => n + list.length, 0);
            const appEntries = Array.from(apps);
            return (
              <section key={category} className="lt-section">
                <div className="lt-section-head">
                  <h2 className="lt-section-title">
                    <span>{categoryLabel(category)}</span>
                    <span className="lt-section-count">{total}</span>
                  </h2>
                </div>

                <div className="lt-ledger">
                  {(() => {
                    let col = 0;
                    return appEntries.map(([key, rows], idx) => {
                      const first = rows[0];
                      const isUnset = !first.effective_prog_id;
                      const name = first.display_name ?? first.effective_prog_id ?? tr("未设置", "Not set");
                      const isLast = idx === appEntries.length - 1;
                      const naturalWide = appEntries.length === 1 || rows.length >= 6;
                      // Span full width when naturalWide OR when last item would otherwise leave an orphan half-row
                      const wide = naturalWide || (isLast && col === 0);
                      col = wide ? 0 : (col + 1) % 2;

                      return (
                        <div key={key} className={`lt-app-cell ${wide ? "wide" : ""}`}>
                        {isUnset ? (
                          <div className="lt-app-meta" title={name}>
                            <AppIcon size={24} alt={name} />
                            <span className="lt-app-title unset">{name}</span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="lt-app-meta lt-app-trigger"
                            title={tr(`${first.executable ?? name}\n更换默认应用，或让更多格式用「${name}」打开`, `${first.executable ?? name}\nSwitch apps or use ${name} for more formats`)}
                            onClick={() =>
                              onSelectApp({
                                key,
                                displayName: name,
                                executable: first.executable,
                                resolvedIcon: first.resolved_icon,
                                category,
                                currentTargets: rows.map((r) => r.target),
                              })
                            }
                          >
                            <AppIcon
                              size={24}
                              dataUrl={
                                first.resolved_icon ? icons[first.resolved_icon] : undefined
                              }
                              alt={name}
                            />
                            <span className="lt-app-title">{name}</span>
                            <ChevronRight size={13} className="lt-app-chevron" />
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

                            const tipLines = [tr(`${row.target} · 当前使用 ${name}`, `${row.target} · Currently using ${name}`)];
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
                            } else if (!diff) {
                              tipLines.push(tr("点击更换默认应用", "Click to change the default app"));
                            }
                            const pausedLabel = tr(`保护已暂停，约剩 ${pausedMinutes} 分钟`, `Protection paused · ${pausedMinutes}m left`);
                            if (pausedMinutes) tipLines.push(pausedLabel);

                            return (
                              <button
                                key={row.target}
                                type="button"
                                className={`lt-key ${keyStateClass} ${
                                  selectedTarget === row.target ? "selected" : ""
                                }`}
                                title={tipLines.join("\n")}
                                aria-label={pausedMinutes ? `${row.target} · ${pausedLabel}` : undefined}
                                onClick={() => onSelectTarget(row.target)}
                              >
                                {pausedMinutes > 0 ? (
                                  <Pause size={11} fill="currentColor" aria-hidden="true" />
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
                      </div>
                      );
                    });
                  })()}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
