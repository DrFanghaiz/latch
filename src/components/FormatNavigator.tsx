import { Fragment, useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowLeftRight,
  AudioLines,
  Bookmark,
  Check,
  Code2,
  FileArchive,
  FileQuestion,
  FileText,
  FileX2,
  Film,
  FolderHeart,
  Globe,
  Images,
  Layers,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { AssocCategory, AssocSummary, DiffItem } from "../types";
import { Switch } from "./ui";

export type LatchFilter = "all" | "latched" | "free";
export type Category = AssocCategory | "all" | "missing";

const categories = {
  all: Layers,
  missing: FileX2,
  documents: FileText,
  images: Images,
  video: Film,
  audio: AudioLines,
  archives: FileArchive,
  code: Code2,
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
  reviewing: boolean;
  changes: number;
  onReview: () => void;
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
  reviewing,
  changes,
  onReview,
  counts,
  selectedCat,
  onSelectCat,
  hasOther,
  hasMissing,
  latchFilter,
  onLatchFilterChange,
  includeAllUser,
  onToggleIncludeAllUser,
}: NavigatorProps) {
  const { tr, categoryLabel } = useI18n();
  const trackRef = useRef<HTMLDivElement>(null);
  const lensRef = useRef<HTMLElement>(null);
  const prevTopRef = useRef<{ top: number; key: string } | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    source: HTMLButtonElement;
    startY: number;
    mid: number;
    visualTop: number;
    active: boolean;
    choice: HTMLButtonElement;
    points: Array<{ el: HTMLButtonElement; mid: number }>;
  } | null>(null);
  const swallowClick = useRef(false);

  // Determine which single nav row holds the liquid glass lens.
  const lensKey = reviewing
    ? "diff"
    : selectedCat === "all" && latchFilter && latchFilter !== "all"
    ? `filter:${latchFilter}`
    : `cat:${selectedCat}`;

  const resetDrag = () => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    const track = trackRef.current;
    const lens = lensRef.current;
    if (track?.hasPointerCapture(d.pointerId)) track.releasePointerCapture(d.pointerId);
    if (!d.active) return;
    track?.classList.remove("dragging");
    if (lens) {
      lens.getAnimations().forEach((a) => a.cancel());
      lens.style.removeProperty("transform");
    }
  };

  useEffect(() => {
    const cancelOnGlobalEnd = (e: Event) => {
      const d = dragRef.current;
      if (!d) return;
      if (e instanceof PointerEvent && e.pointerId !== d.pointerId) return;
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
  }, []);

  useLayoutEffect(() => {
    const track = trackRef.current;
    const lens = lensRef.current;
    if (!track || !lens) return;

    const place = (animate: boolean) => {
      const active = track.querySelector<HTMLButtonElement>('[data-lens-active="true"]');
      if (!active || !active.offsetWidth) {
        lens.style.opacity = "0";
        return;
      }
      lens.style.opacity = "";
      const nextTop = active.offsetTop;
      const nextHeight = active.offsetHeight;
      const prev = prevTopRef.current;
      prevTopRef.current = { top: nextTop, key: lensKey };

      track.style.setProperty("--active-y", `${nextTop}px`);
      track.style.setProperty("--active-height", `${nextHeight}px`);
      lens.style.top = `${nextTop}px`;
      lens.style.height = `${nextHeight}px`;
      lens.style.removeProperty("transform");

      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const isLiquid = document.documentElement.hasAttribute("data-liquid");
      if (!animate || !prev || prev.key === lensKey || !isLiquid || reduced) return;

      const delta = prev.top - nextTop;
      if (Math.abs(delta) < 0.5) return;
      lens.getAnimations().forEach((a) => a.cancel());
      const stretch = Math.min(0.23, Math.abs(delta) / 430);
      const pose = (d: number, z: number) =>
        `translateY(${d}px) scale(${1 - z * 0.22}, ${1 + z})`;
      lens.animate(
        [
          { transform: pose(delta, 0), easing: "ease-in" },
          { offset: 0.22, transform: pose(delta * 0.65, stretch), easing: "cubic-bezier(.15,.66,.29,1)" },
          { offset: 0.72, transform: pose(-Math.sign(delta) * Math.min(3, Math.abs(delta) * 0.045), -0.02), easing: "ease-out" },
          { transform: pose(0, 0) },
        ],
        { duration: Math.min(365, 230 + Math.abs(delta) * 0.52) }
      );
    };

    place(true);
    const observer = new ResizeObserver(() => place(false));
    observer.observe(track);
    return () => observer.disconnect();
  }, [lensKey, hasOther, hasMissing, latchFilter !== null]);

  const activateTarget = (button: HTMLButtonElement) => {
    const scope = button.dataset.navScope;
    if (!scope) return;
    if (scope === "diff") {
      onReview();
    } else if (scope === "filter:latched" || scope === "filter:free") {
      const next = scope.slice(7) as "latched" | "free";
      onLatchFilterChange(latchFilter === next ? "all" : next);
    } else if (scope.startsWith("cat:")) {
      onSelectCat(scope.slice(4) as Category);
    }
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const isLiquid = document.documentElement.hasAttribute("data-liquid");
    if (!isLiquid) return;
    const source = (e.target as Element).closest<HTMLButtonElement>('button[data-lens-active="true"]');
    const track = trackRef.current;
    if (!source || !track) return;
    const buttons = Array.from(track.querySelectorAll<HTMLButtonElement>("button.lt-navrow:not(:disabled)"));
    if (buttons.length < 2) return;
    const center = (b: HTMLButtonElement) => {
      const r = b.getBoundingClientRect();
      return r.top + r.height / 2;
    };
    const points = buttons.map((el) => ({ el, mid: center(el) }));
    dragRef.current = {
      pointerId: e.pointerId,
      source,
      startY: e.clientY,
      mid: center(source),
      visualTop: source.offsetTop,
      active: false,
      choice: source,
      points,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const track = trackRef.current;
    const lens = lensRef.current;
    if (!d || d.pointerId !== e.pointerId || !track || !lens) return;
    // Guard against stale drag if primary button was released outside the track.
    if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
      resetDrag();
      return;
    }
    const delta = e.clientY - d.startY;
    if (!d.active) {
      if (Math.abs(delta) < 4) return;
      if (!d.source.isConnected) {
        resetDrag();
        return;
      }
      d.active = true;
      track.setPointerCapture(e.pointerId);
      lens.getAnimations().forEach((a) => a.cancel());
      track.classList.add("dragging");
    }
    const pos = Math.max(d.points[0].mid, Math.min(d.mid + delta, d.points[d.points.length - 1].mid));
    const target = d.points.reduce((a, b) => (Math.abs(a.mid - pos) < Math.abs(b.mid - pos) ? a : b));
    d.choice = target.el;
    const offset = pos - d.mid;
    d.visualTop = d.source.offsetTop + offset;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      lens.style.transform = `translateY(${offset}px)`;
    } else {
      const scale = 1 + Math.min(0.15, Math.abs(target.mid - pos) * 0.005);
      lens.style.transform = `translateY(${offset}px) scale(1.01, ${scale})`;
    }
  };

  const finishDrag = (e: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const wasActive = d.active;
    const { source, choice, visualTop } = d;
    resetDrag();
    if (!wasActive) return;
    if (commit && source.isConnected) {
      swallowClick.current = true;
      window.setTimeout(() => { swallowClick.current = false; }, 0);
      if (choice !== source) {
        prevTopRef.current = { top: visualTop, key: lensKey };
        activateTarget(choice);
      }
    }
  };

  const allActive = !reviewing && selectedCat === "all" && (!latchFilter || latchFilter === "all");

  return (
    <>
      <nav className="lt-filters" aria-label={tr("筛选格式", "Filter formats")}>
        <div
          ref={trackRef}
          className="lt-nav-group lt-categories lt-navrows"
          role="group"
          aria-label={tr("文件分类", "Categories")}
          onClickCapture={(e) => {
            if (swallowClick.current && e.detail) {
              e.stopPropagation();
              e.preventDefault();
              swallowClick.current = false;
            }
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishDrag(e, true)}
          onPointerCancel={(e) => finishDrag(e, false)}
          onLostPointerCapture={(e) => finishDrag(e, false)}
        >
          <i ref={lensRef} className="lt-lens" aria-hidden="true" />
          {(Object.keys(categories) as Category[]).map((cat) => {
            if (cat === "other" && !hasOther && selectedCat !== cat) return null;
            if (cat === "missing" && !hasMissing && selectedCat !== cat) return null;
            const Icon = categories[cat];
            const label = cat === "all"
              ? tr("全部格式", "All formats")
              : cat === "missing"
              ? tr("失效关联", "Missing apps")
              : categoryLabel(cat);
            const isActive = cat === "all" ? allActive : !reviewing && cat === selectedCat;
            const holdsLens = lensKey === `cat:${cat}`;
            return (
              <Fragment key={cat}>
                <button
                  type="button"
                  className={`lt-navrow${isActive ? " chosen" : ""}`}
                  data-nav-scope={`cat:${cat}`}
                  data-lens-active={holdsLens ? "true" : undefined}
                  aria-label={label}
                  aria-pressed={isActive}
                  title={cat === "missing" ? tr("默认应用的程序文件已找不到，按格式计数", "Formats whose default program file is missing") : undefined}
                  onClick={() => onSelectCat(cat)}
                >
                  <Icon size={17} aria-hidden="true" />
                  <span className="lt-navrow-label">{label}</span>
                  <small className="lt-navrow-count">{counts ? counts.get(cat) ?? 0 : "—"}</small>
                </button>
                {cat === "all" && (
                  <>
                    {latchFilter !== null && (
                      <button
                        type="button"
                        className={`lt-navrow${reviewing ? " chosen" : ""}`}
                        data-nav-scope="diff"
                        data-lens-active={lensKey === "diff" ? "true" : undefined}
                        aria-pressed={reviewing}
                        onClick={onReview}
                      >
                        <ArrowLeftRight size={17} aria-hidden="true" />
                        <span className="lt-navrow-label">{tr("打开方式变化", "Changes")}</span>
                        <small className="lt-navrow-count">{changes}</small>
                      </button>
                    )}
                    <h2 className="lt-nav-caption">{tr("文件类型", "File types")}</h2>
                  </>
                )}
              </Fragment>
            );
          })}

          {latchFilter !== null && (
            <>
              <hr className="lt-nav-sep" />
              {(["latched", "free"] as const).map((filter) => {
                const active = !reviewing && latchFilter === filter;
                const holdsLens = lensKey === `filter:${filter}`;
                const combined = active && !holdsLens;
                const Icon = combined ? Check : filter === "latched" ? Bookmark : FolderHeart;
                const label = filter === "latched" ? tr("已加入配置", "In profile") : tr("未加入配置", "Not in profile");
                return (
                  <button
                    type="button"
                    key={filter}
                    className={`lt-navrow${holdsLens ? " chosen" : combined ? " sub-chosen" : ""}`}
                    data-nav-scope={`filter:${filter}`}
                    data-lens-active={holdsLens ? "true" : undefined}
                    aria-label={label}
                    aria-pressed={active}
                    onClick={() => onLatchFilterChange(latchFilter === filter ? "all" : filter)}
                  >
                    <Icon size={17} aria-hidden="true" />
                    <span className="lt-navrow-label">{label}</span>
                    <small className="lt-navrow-count">{counts ? counts.get(filter) ?? 0 : "—"}</small>
                  </button>
                );
              })}
            </>
          )}
        </div>
      </nav>
      <label className="lt-inline-switch" title={tr("同时显示 Windows 中已设置的其他格式", "Include other formats with Windows defaults")}>
        <span>{tr("全部后缀", "All extensions")}</span>
        <Switch
          checked={includeAllUser}
          onChange={onToggleIncludeAllUser}
          ariaLabel={tr("显示系统全部已配置后缀", "Show all user extensions")}
        />
      </label>
    </>
  );
}
