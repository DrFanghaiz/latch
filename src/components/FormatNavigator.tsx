import { useLayoutEffect, useRef } from "react";
import {
  Files, FileText, Image, Film, Music, FileArchive, FileCode2, Globe,
  FileQuestion, FileX2, BookMarked, BookmarkMinus,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { AssocCategory, AssocSummary, DiffItem } from "../types";
import { Switch } from "./ui";

export type LatchFilter = "all" | "latched" | "free";
export type Category = AssocCategory | "all" | "missing";
const categories = {
  all: Files,
  missing: FileX2,
  documents: FileText,
  images: Image,
  video: Film,
  audio: Music,
  archives: FileArchive,
  code: FileCode2,
  web_protocols: Globe,
  other: FileQuestion,
};

export function matchesSearch(q: string, row?: AssocSummary, diff?: DiffItem) {
  return !q || [
    row?.target, row?.display_name, row?.effective_prog_id, row?.executable,
    diff?.target, diff?.expected_display_name, diff?.expected_prog_id,
    diff?.actual_display_name, diff?.actual_prog_id,
  ].some((value) => value?.toLowerCase().includes(q));
}

export function filterAssociations(
  associations: AssocSummary[],
  diffMap: Map<string, DiffItem>,
  selectedCat: Category,
  latchFilter: LatchFilter,
  search: string
) {
  const q = search.trim().toLowerCase();
  const counts = new Map<Category | LatchFilter, number>();
  const count = (key: Category | LatchFilter) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const filtered = associations.filter((row) => {
    const diff = diffMap.get(row.target);
    if (!matchesSearch(q, row, diff)) return false;
    const inCategory = selectedCat === "missing"
      ? row.executable_missing
      : selectedCat === "all" || row.category === selectedCat;
    const membership = diff ? "latched" : "free";
    // Each count previews the result of switching just that filter.
    if (inCategory) count(membership);
    if (latchFilter !== "all" && latchFilter !== membership) return false;
    count("all");
    if (row.executable_missing) count("missing");
    count(row.category);
    return Boolean(inCategory);
  });
  return { filtered, counts };
}

interface NavigatorProps {
  counts: Map<Category | LatchFilter, number> | null;
  selectedCat: Category;
  onSelectCat: (cat: Category) => void;
  hasOther: boolean;
  hasMissing: boolean;
  latchFilter: LatchFilter | null;
  onLatchFilterChange: (filter: LatchFilter) => void;
  includeAllUser: boolean;
  onToggleIncludeAllUser: (value: boolean) => void;
}

export function FormatNavigator({
  counts, selectedCat, onSelectCat, hasOther, hasMissing, latchFilter, onLatchFilterChange,
  includeAllUser, onToggleIncludeAllUser,
}: NavigatorProps) {
  const { tr, categoryLabel } = useI18n();
  const categoriesRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const group = categoriesRef.current!;
    const update = () => {
      const button = group.querySelector<HTMLButtonElement>('[aria-pressed="true"]')!;
      group.style.setProperty("--active-y", button.offsetTop + "px");
      group.style.setProperty("--active-height", button.offsetHeight + "px");
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(group);
    return () => observer.disconnect();
  }, [selectedCat, hasOther, hasMissing]);
  return (
    <nav className="lt-nav" aria-label={tr("筛选格式", "Filter formats")}>
      <div ref={categoriesRef} className="lt-nav-group lt-categories" role="group" aria-label={tr("文件分类", "Categories")}>
        {(Object.keys(categories) as Category[]).map((cat) => {
          if (cat === "other" && !hasOther && selectedCat !== cat) return null;
          if (cat === "missing" && !hasMissing && selectedCat !== cat) return null;
          const Icon = categories[cat];
          const label = cat === "all" ? tr("全部格式", "All formats")
            : cat === "missing" ? tr("失效关联", "Missing apps") : categoryLabel(cat);
          return (
            <button type="button" key={cat} aria-label={label} aria-pressed={cat === selectedCat}
              title={cat === "missing" ? tr("默认应用的程序文件已找不到，按格式计数", "Formats whose default program file is missing") : undefined}
              onClick={() => onSelectCat(cat)}>
              <Icon size={16} aria-hidden="true" />
              {label}
              <span>{counts ? counts.get(cat) ?? 0 : "—"}</span>
            </button>
          );
        })}
      </div>

      {latchFilter !== null && (
        <div className="lt-nav-group" role="group" aria-label={tr("按配置筛选", "Profile filters")}>
          {(["latched", "free"] as const).map((filter) => {
            const Icon = filter === "latched" ? BookMarked : BookmarkMinus;
            const label = filter === "latched" ? tr("已加入配置", "In profile") : tr("未加入配置", "Not in profile");
            return (
              <button type="button" key={filter} aria-label={label} aria-pressed={latchFilter === filter}
                onClick={() => onLatchFilterChange(latchFilter === filter ? "all" : filter)}>
                <Icon size={16} aria-hidden="true" />
                {label}
                <span>{counts ? counts.get(filter) ?? 0 : "—"}</span>
              </button>
            );
          })}
        </div>
      )}
      <label className="lt-inline-switch" title={tr("同时显示 Windows 中已设置的其他格式", "Include other formats with Windows defaults")}>
        {tr("全部后缀", "All extensions")}
        <Switch checked={includeAllUser} onChange={onToggleIncludeAllUser}
          ariaLabel={tr("显示系统全部已配置后缀", "Show all user extensions")} />
      </label>
    </nav>
  );
}
