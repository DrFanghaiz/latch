import { useMemo } from "react";
import { ChevronRight, Plus } from "lucide-react";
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

function parseCustomTargetQuery(raw: string): string | null {
  const q = raw.trim().toLowerCase();
  if (!q) return null;
  // Explicit extension e.g. ".toml", ".dwg", ".c++"
  if (/^\.[a-z0-9][a-z0-9+_.-]{0,15}$/.test(q)) return q;
  // Explicit URI protocol e.g. "magnet:", "obsidian:"
  if (/^[a-z][a-z0-9+.-]{1,18}:$/.test(q)) return q.slice(0, -1);
  // Short bare extension name e.g. "toml", "epub", "dwg", "heic"
  if (/^[a-z0-9]{2,8}$/.test(q)) return `.${q}`;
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
  const customTargetOffer = useMemo(() => {
    const parsed = parseCustomTargetQuery(search);
    if (!parsed) return null;
    const alreadyExists = associations.some((a) => a.target.toLowerCase() === parsed);
    return alreadyExists ? null : parsed;
  }, [search, associations]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return associations.filter((a) => {
      if (selectedCat !== "all" && a.category !== selectedCat) return false;
      const diff = diffMap.get(a.target);
      if (latchFilter === "latched" && !diff) return false;
      if (latchFilter === "free" && diff) return false;
      if (!q) return true;
      return (
        a.target.toLowerCase().includes(q) ||
        (a.display_name ?? "").toLowerCase().includes(q) ||
        (a.effective_prog_id ?? "").toLowerCase().includes(q) ||
        (a.executable ?? "").toLowerCase().includes(q) ||
        (diff?.expected_display_name ?? "").toLowerCase().includes(q)
      );
    });
  }, [associations, selectedCat, latchFilter, search, diffMap]);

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
          {CATEGORIES.map((cat) => (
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
                onClick={() =>
                  onLatchFilterChange(latchFilter === "latched" ? "all" : "latched")
                }
              >
                {tr("已保护", "Guarded")}
              </button>
              <button
                type="button"
                className={`lt-filter-pill ${latchFilter === "free" ? "active" : ""}`}
                onClick={() =>
                  onLatchFilterChange(latchFilter === "free" ? "all" : "free")
                }
              >
                {tr("未纳入", "Unlisted")}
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
          <span>
            {tr(
              "点扩展名切换 · 点软件名批量替换 · 可拖入文件",
              "Click format to switch · Click app for batch actions · Drop any file"
            )}
          </span>
          <div className="lt-legend-items" aria-label={tr("状态说明", "Legend")}>
            <span className="lt-legend-item">
              <span className="lt-clasp protected" /> {tr("已保护", "Guarded")}
            </span>
            <span className="lt-legend-item">
              <span className="lt-clasp broken" /> {tr("已被修改", "Modified")}
            </span>
          </div>
        </div>
      )}

      {customTargetOffer && (
        <div className="lt-custom-entry">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span className="das-ext">{customTargetOffer}</span>
            <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
              {tr("未收录格式，可直接设置默认软件", "Custom format — inspect & set default")}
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
                      const name = first.display_name ?? first.effective_prog_id ?? "未设置";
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
                            title={`${first.executable ?? name}\n点击批量替换或让「${name}」接管更多格式`}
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

                            const tipLines = [`${row.target} · 当前打开方式：${name}`];
                            if (isBroken && diff) {
                              tipLines.push(`已被修改 · 原配置为 ${diff.expected_display_name}`);
                            } else if (isMissing && diff) {
                              tipLines.push(`原配置程序未安装 (${diff.expected_display_name})`);
                            } else if (diff) {
                              const modeText =
                                diff.guard_mode === "auto_restore"
                                  ? "自动恢复"
                                  : diff.guard_mode === "record_only"
                                  ? "仅记录"
                                  : "被改时提醒";
                              tipLines.push(`已保护 · ${modeText}`);
                            } else {
                              tipLines.push("点击更换默认软件");
                            }

                            return (
                              <button
                                key={row.target}
                                type="button"
                                className={`lt-key ${keyStateClass} ${
                                  selectedTarget === row.target ? "selected" : ""
                                }`}
                                title={tipLines.join("\n")}
                                onClick={() => onSelectTarget(row.target)}
                              >
                                {claspClass && (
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
