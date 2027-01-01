import { useMemo, type CSSProperties } from "react";
import { ChevronsUpDown, Pause, Undo2 } from "lucide-react";
import { useI18n } from "../i18n";
import type { AssocSummary, DiffItem } from "../types";
import { AppIcon } from "./AppIcon";

const families = [
  ["doc docx docm dot dotx", "Word 文档", "Word documents", "#3778dd"],
  ["xls xlsx xlsm xlsb", "Excel 工作簿", "Excel workbooks", "#2e9867"],
  ["ppt pptx pps ppsx pptm", "演示文稿", "Presentations", "#e46e41"],
  ["pdf", "PDF 文档", "PDF documents", "#e44743"],
  ["txt", "纯文本", "Plain text", "#4280dc"],
  ["rtf", "富文本", "Rich text", "#3778dd"],
  ["csv tsv", "表格数据", "Tabular data", "#2e9867"],
  ["jpg jpeg png heic heif bmp tif tiff", "常用图片", "Images", "#1a9a90"],
  ["webp gif svg avif", "网页图片", "Web images", "#1a9a90"],
  ["mp4 mkv mov avi wmv flv webm m4v ts m2ts", "视频文件", "Videos", "#7562ce"],
  ["mp3 wav flac ogg aac m4a wma opus", "音频文件", "Audio", "#d75065"],
  ["zip rar 7z tar gz xz bz2", "压缩文件", "Archives", "#9b6b2f"],
  ["json js ts css jsx tsx", "代码文件", "Code files", "#647285"],
  ["html htm", "网页文件", "Web documents", "#2488c6"],
  ["http https", "网页链接", "Web links", "#2488c6"],
  ["mailto", "邮件链接", "Email links", "#2488c6"],
  ["md markdown", "Markdown 文档", "Markdown documents", "#647285"],
];
const familyByTarget = new Map(families.flatMap(family =>
  family[0].split(" ").map(x => [x, family] as const)
));
const suffix = (target: string) => target.replace(/^\./, "").toLowerCase();

export function compactAppName(name: string) {
  return name.replace(/^Microsoft (Word|Excel|PowerPoint)$/, "$1");
}

export function FileMark({ target, size = 29 }: { target: string; size?: number }) {
  const ext = suffix(target);
  const tint = familyByTarget.get(ext)?.[3] ?? "#536a8d";
  return <span className="lt-file-mark" style={{ "--ink": tint, fontSize: size } as CSSProperties} aria-hidden>
    <i /><b>{ext.length > 5 ? ext.slice(0, 4).toUpperCase() + "…" : ext.toUpperCase()}</b>
  </span>;
}

export function formatName(target: string, tr: (zh: string, en: string) => string) {
  const ext = suffix(target);
  const f = familyByTarget.get(ext);
  if (f) return tr(f[1], f[2]);
  const name = ext.toUpperCase();
  return target.startsWith(".") ? tr(`${name} 文件`, `${name} file`) : tr(`${name} 链接`, `${name} link`);
}

export interface FormatActions {
  onChoose: (row: AssocSummary, anchor: HTMLButtonElement) => void;
  onBatch: (targets: string[]) => void;
  onRestore: (item: DiffItem) => void;
  busy: boolean;
  expandedTarget?: string | null;
}

export function FormatRows({
  filtered,
  icons,
  diffMap,
  pausedTargets,
  onSelectTarget,
  onChoose,
  onBatch,
  onRestore,
  busy,
  expandedTarget,
}: FormatActions & {
  filtered: AssocSummary[];
  diffMap: Map<string, DiffItem>;
  icons: Record<string, string>;
  pausedTargets: Record<string, number>;
  onSelectTarget: (target: string) => void;
}) {
  const { tr, categoryLabel } = useI18n();
  const sections = useMemo(() => {
    const groups = new Map<AssocSummary["category"], Map<string, AssocSummary[]>>();
    for (const row of filtered) {
      const group = groups.get(row.category) ?? new Map<string, AssocSummary[]>();
      const item = diffMap.get(row.target);
      const family = familyByTarget.get(suffix(row.target));
      // A change, unavailable app or unknown owner always gets its own action.
      const key = family && row.effective_prog_id && !row.executable_missing && (!item || item.status === "matched")
        ? JSON.stringify([family[0], row.executable?.toLowerCase() || row.effective_prog_id, row.display_name])
        : row.target;
      const rows = group.get(key) ?? [];
      rows.push(row);
      group.set(key, rows);
      groups.set(row.category, group);
    }
    return [...groups];
  }, [filtered, diffMap]);

  return sections.map(([category, group]) => (
    <section className="lt-format-group" key={category}>
      {sections.length > 1 && <h2>{categoryLabel(category)}</h2>}
      <div className="lt-format-rows">
        {Array.from(group, ([key, rows]) => {
          const row = rows[0], diff = diffMap.get(row.target);
          const name = row.display_name ?? row.effective_prog_id ?? tr("选择应用", "Choose app");
          const targets = rows.map(r => r.target);
          const change = diff && (diff.status === "drifted" || diff.status === "unset");
          const isExpanded = rows.length === 1 && expandedTarget === row.target;
          const label = rows.length > 1
            ? tr(`一起更换 ${targets.join("、")} 的默认应用`, `Change defaults for ${targets.join(", ")}`)
            : tr(`更换 ${row.target} 的默认应用`, `Change default for ${row.target}`);
          return <div className={`lt-format-row${change ? " diffrow" : ""}`} key={key} data-icon-spec={row.resolved_icon || undefined}>
            <FileMark target={row.target} />
            <div className="lt-format-info">
              <span>{formatName(row.target, tr)}</span>
              <div>
                {rows.map(r => {
                  const rule = diffMap.get(r.target);
                  const paused = pausedTargets[r.target];
                  const note = paused ? tr(`保护已暂停，约剩 ${Math.ceil(paused / 60)} 分钟`, `Protection paused · ${Math.ceil(paused / 60)}m left`)
                    : rule?.guard_mode === "auto_restore" ? tr("自动按配置改回", "Auto-restore")
                    : rule?.guard_mode === "record_only" ? tr("仅记录", "Log only")
                    : rule ? tr("仅提醒", "Notify only") : tr("更换应用与保护设置", "Default app and protection");
                  return <button type="button" className="lt-key" data-ledger-id={r.target} tabIndex={-1}
                    data-saved={rule?.status === "matched" ? "true" : undefined} key={r.target} title={`${r.target} · ${note}`} aria-label={`${r.target} · ${note}`}
                    onClick={() => onSelectTarget(r.target)}>
                    {paused > 0 && <Pause size={10} />}{r.target}
                  </button>;
                })}
              </div>
            </div>
            {diff?.status === "target_missing" || row.executable_missing
              ? <span className="lt-row-warning">{row.executable_missing ? tr("程序缺失", "Missing program") : tr("配置的应用缺失", "Saved app missing")}</span>
              : null}
            {change && <button type="button" className="lt-format-restore" tabIndex={-1}
              title={tr(`按配置将 ${row.target} 改回 ${diff.expected_display_name}`, `Restore ${row.target} to ${diff.expected_display_name}`)}
              disabled={busy} onClick={() => onRestore(diff)}>
              <Undo2 size={14} /><span>{tr("改回 ", "Restore ")}{compactAppName(diff.expected_display_name)}</span>
            </button>}
            <button type="button" className="lt-app-pull" tabIndex={-1} title={`${label} · ${name}`}
              aria-label={`${label} · ${name}`} aria-haspopup="dialog" aria-expanded={isExpanded || undefined}
              onClick={(e) => rows.length > 1 ? onBatch(targets) : onChoose(row, e.currentTarget)}>
              <AppIcon size={18} name={name} dataUrl={row.resolved_icon ? icons[row.resolved_icon] : undefined}/>
              <span>{compactAppName(name)}</span>
              <i className="lt-pull-caret" aria-hidden="true"><ChevronsUpDown size={13} /></i>
            </button>
          </div>;
        })}
      </div>
    </section>
  ));
}
