import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, CornerDownLeft, Search, X, XCircle } from "lucide-react";
import { useI18n } from "../i18n";
import type { AssocSummary, DiffItem } from "../types";
import { matchesSearch } from "./FormatNavigator";
import { parseCustomTargetQuery } from "./LatchLedger";
import { compactAppName, FileMark, formatName } from "./FormatRows";
import { AppIcon } from "./AppIcon";
import { Button, useDialog } from "./ui";

const appIcon = new URL("../assets/app-icon.svg", import.meta.url).href;

export function QuickSearch({ rows, diffMap, icons, busy, initial, onClose, onSelect, onRestore }: {
  rows: AssocSummary[];
  diffMap: Map<string, DiffItem>;
  icons: Record<string, string>;
  busy: boolean;
  initial: string;
  onClose: () => void;
  onSelect: (target: string) => void;
  onRestore: (item: DiffItem) => void;
}) {
  const { tr } = useI18n();
  const [query, setQuery] = useState(initial);
  const [cursor, setCursor] = useState<string>();
  const dialog = useDialog(true, onClose, "modal");
  const field = useRef<HTMLInputElement>(null);
  const q = query.trim().toLowerCase().replace(/:$/, "");

  const iconByProgId = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of rows) {
      const url = a.resolved_icon ? icons[a.resolved_icon] : undefined;
      if (url && a.effective_prog_id) map.set(a.effective_prog_id.toLowerCase(), url);
    }
    return map;
  }, [rows, icons]);

  const results = useMemo(() => {
    const changed: AssocSummary[] = [], other: AssocSummary[] = [], exact: AssocSummary[] = [];
    for (const row of rows) {
      const diff = diffMap.get(row.target);
      if (row.target === q || row.target === "." + q) exact.push(row);
      else if (matchesSearch(q, row, diff) || formatName(row.target, tr).toLowerCase().includes(q)) {
        if (diff && diff.status !== "matched") changed.push(row);
        else other.push(row);
      }
    }
    return { list: [...exact, ...changed, ...other], split: changed.length };
  }, [rows, diffMap, q, tr]);

  const index = Math.max(0, results.list.findIndex(r => r.target === cursor));
  const row = results.list[index];
  const custom = !row && parseCustomTargetQuery(query, true);
  const diff = row && diffMap.get(row.target);
  const canRestore = diff && (diff.status === "drifted" || diff.status === "unset");
  const id = "quick-result-" + index;

  useLayoutEffect(() => { field.current?.select(); }, []);
  useLayoutEffect(() => {
    document.getElementById(id)?.scrollIntoView({ block: "nearest" });
  }, [id, q]);

  const name = (r: AssocSummary) => r.display_name ?? r.effective_prog_id ?? tr("未设置", "Not set");
  const savedIconUrl = diff && diff.status !== "target_missing"
    ? iconByProgId.get(diff.expected_prog_id.toLowerCase())
    : undefined;
  const select = () => { if (!row) return; onClose(); onSelect(row.target); };
  const primary = () => {
    if (busy || !row) return;
    if (canRestore) { onClose(); onRestore(diff); }
    else select();
  };

  return createPortal(<>
    <div className="das-backdrop open lt-quick-veil" onClick={onClose} />
    <div className="das-modal-wrap lt-quick-wrap">
      <div className="das-modal open lt-quick" ref={dialog} role="dialog" aria-modal="true"
        aria-label={tr("快速查找", "Quick search")}>
        <div className="lt-quick-input">
          <Search size={22} aria-hidden="true" />
          <input ref={field} data-initial-focus role="combobox" aria-expanded="true"
            aria-controls="quick-options" aria-activedescendant={row || custom ? id : undefined}
            aria-label={tr("快速查找", "Quick search")} placeholder={tr("输入格式、应用名，或拖入文件", "Type a format, an app or drop a file")}
            spellCheck={false} value={query} onChange={e => { setQuery(e.target.value); setCursor(undefined); }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
              if (e.key === "Escape" && query) {
                e.preventDefault(); setQuery(""); setCursor(undefined);
              }
              if (!row) {
                if (custom && e.key === "Enter" && !e.repeat) {
                  e.preventDefault(); onClose(); onSelect(custom);
                }
                return;
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const count = results.list.length;
                setCursor(results.list[(index + (e.key === "ArrowDown" ? 1 : -1) + count) % count].target);
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (!e.repeat) primary();
              } else if (e.key === "ArrowRight" && e.currentTarget.selectionStart === query.length) {
                e.preventDefault(); select();
              }
            }} />
          {query && (
            <Button variant="ghost" icon={<XCircle size={16} />} aria-label={tr("清空搜索", "Clear search")}
              onClick={() => { setQuery(""); setCursor(undefined); field.current?.focus(); }} />
          )}
          <Button variant="ghost" icon={<X size={17} />} aria-label={tr("关闭", "Close")} onClick={onClose} />
        </div>
        <div className={`lt-quick-body${!row ? " nohits" : ""}`}>
          <div className="lt-quick-list" role="listbox" id="quick-options" aria-label={tr("匹配的格式", "Matching formats")}>
            {results.list.map((r, i) => <div key={r.target} role="presentation">
              {(i === 0 || (!q && i === results.split)) &&
                <h3>{q ? tr("搜索结果", "Results") : i < results.split ? tr("有变化", "Changes") : results.split ? tr("其他格式", "Other formats") : tr("所有格式", "All formats")}</h3>}
              <button type="button" id={`quick-result-${i}`} role="option" tabIndex={-1}
                aria-selected={i === index} onClick={() => { setCursor(r.target); field.current?.focus(); }}
                onDoubleClick={() => { onClose(); onSelect(r.target); }}>
                <FileMark target={r.target} size={26} /><b>{r.target}</b>
                <span title={name(r)}>{compactAppName(name(r))}</span>{i === index && <ChevronRight size={14} />}
              </button>
            </div>)}
            {custom ? <button type="button" id={id} role="option" aria-selected onClick={() => { onClose(); onSelect(custom); }}>
              <FileMark target={custom} /><b>{custom}</b><span>{tr("查看默认应用", "Check default app")}</span><CornerDownLeft size={14} />
            </button> : !row && <p className="lt-quick-empty">{tr("没有匹配的格式", "No matching formats")}</p>}
          </div>
          {row && <div className="lt-quick-detail" aria-live="polite">
            <FileMark target={row.target} size={66} />
            <h2>{formatName(row.target, tr)}</h2><small>{row.target}</small>
            <div className="lt-quick-pair">
              <span>{tr("当前", "Current")}</span>
              <AppIcon name={name(row)} size={18} dataUrl={row.resolved_icon ? icons[row.resolved_icon] : undefined} />
              <b title={name(row)}>{row.executable_missing ? tr("程序缺失", "App missing") : compactAppName(name(row))}</b>
            </div>
            <div className={`lt-quick-pair${!diff || diff.status === "matched" ? " fine" : ""}`}>
              {!diff ? tr("未加入配置", "Not in profile") : diff.status === "matched"
                ? <><Check size={15} />{tr("与配置一致", "Matches profile")}</>
                : <>
                    <span>{tr("配置", "Saved")}</span>
                    <AppIcon name={diff.expected_display_name} size={18} dataUrl={savedIconUrl} />
                    <b title={diff.expected_display_name}>
                      {diff.status === "target_missing" ? tr("应用缺失", "App missing") : compactAppName(diff.expected_display_name)}
                    </b>
                  </>}
            </div>
            <div className="lt-quick-actions">
              <Button variant="primary" disabled={busy} onClick={primary}>
                <span title={canRestore ? diff.expected_display_name : undefined}>
                  {canRestore ? tr("改回 ", "Restore ") + compactAppName(diff.expected_display_name) : tr("更换应用…", "Change app…")}
                </span>
                <CornerDownLeft size={14}/>
              </Button>
              {canRestore && <Button variant="ghost" onClick={select}>{tr("更换应用…", "Change app…")}</Button>}
            </div>
          </div>}
        </div>
        <div className="lt-quick-foot">
          <div className="lt-quick-brand">
            <img src={appIcon} width={17} height={17} alt="" draggable={false} />
            <span>Latch</span>
          </div>
          <div className="lt-quick-spacer" />
          <span className="lt-quick-hint"><kbd>↑</kbd><kbd>↓</kbd>{tr("选择", "Select")}</span>
          <span className="lt-quick-hint"><kbd>→</kbd>{tr("更换应用", "Change app")}</span>
          <span className="lt-quick-hint"><kbd>↵</kbd>{tr("确认", "Confirm")}</span>
        </div>
      </div>
    </div>
  </>, document.body);
}
