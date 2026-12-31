import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Search, X } from "lucide-react";
import { useChanges } from "./ChangeHistory";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, AssocSummary } from "../types";
import { AppIcon } from "./AppIcon";
import { Button, Modal, SegmentedControl, Switch, toast } from "./ui";
import "./CaptureProfileModal.css";

interface CaptureProfileModalProps {
  associations: AssocSummary[];
  initialTargets: string[];
  activeProfile: AssocProfile | null;
  icons: Record<string, string>;
  onClose: () => void;
  onSaved: () => void;
}

type View = "initial" | "all" | "selected";

export function CaptureProfileModal({
  associations, initialTargets, activeProfile, icons, onClose, onSaved,
}: CaptureProfileModalProps) {
  const { noteRules } = useChanges();
  const { tr } = useI18n();
  const [mode, setMode] = useState<"update" | "new">(activeProfile ? "update" : "new");
  const [name, setName] = useState(activeProfile
    ? tr(`${activeProfile.name}（当前）`, `${activeProfile.name} (current)`)
    : tr("日常配置", "Everyday"));
  const [notes, setNotes] = useState("");
  const [activate, setActivate] = useState(!activeProfile);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const destination = mode === "update" ? activeProfile : null;
  const rows = useMemo(() => associations.flatMap((a) => {
    const id = a.effective_prog_id;
    if (!id || a.executable_missing) return [];
    const previous = destination?.rules[a.target];
    const changed = previous && previous.prog_id.toLowerCase() !== id.toLowerCase();
    const app = a.display_name || id;
    return [{
      target: a.target, id, app, icon: a.resolved_icon, executable: a.executable,
      before: changed ? previous.display_name || previous.prog_id : null,
    }];
  }).sort((a, b) => Number(!!b.before) - Number(!!a.before)), [associations, destination]);

  const [initial] = useState(() => new Set(initialTargets));
  const [scoped] = useState(() => associations.some((a) => a.effective_prog_id && !initial.has(a.target)));
  const [view, setView] = useState<View>(scoped ? "initial" : "all");
  const initialRows = rows.filter((r) => initial.has(r.target));
  const missing = associations
    .filter((a) => a.executable_missing && (view === "all" || initial.has(a.target)))
    .map((a) => a.target);
  const [selected, setSelected] = useState(() => new Map(initialRows.map((r) => [r.target, r.id])));
  const checked = useMemo(
    () => rows.filter((r) => selected.get(r.target) === r.id),
    [rows, selected]
  );
  const changes = checked.filter((r) => r.before).length;

  // A focus refresh must never select a replacement app on the user's behalf.
  useEffect(() => {
    if (checked.length === selected.size) return;
    setSelected(new Map(checked.map((r) => [r.target, r.id])));
    toast.warning(tr("部分默认应用已变化，已取消勾选，请重新核对。", "Changed defaults were unchecked. Review them before saving."));
  }, [checked, selected.size, tr]);

  const source = view === "initial" ? initialRows : view === "selected" ? checked : rows;
  const q = query.trim().toLowerCase();
  const visible = q ? source.filter((r) =>
    [r.target, r.app, r.before, r.id, r.executable].some((value) => value?.toLowerCase().includes(q))
  ) : source;
  const visibleChecked = visible.filter((r) => selected.get(r.target) === r.id).length;
  const hidden = checked.length - visibleChecked;
  function select(items: typeof rows, value: boolean) {
    const next = new Map(selected);
    for (const row of items) {
      if (value) next.set(row.target, row.id);
      else next.delete(row.target);
    }
    setSelected(next);
  }

  async function save() {
    // An empty targets array means all common formats to the capture commands.
    const targets = checked.map((r) => r.target);
    if (saving || !targets.length || (!destination && !name.trim())) return;
    setSaving(true);
    try {
      if (destination) {
        const updated = await api.mergeCaptureIntoProfile(destination.id, targets);
        noteRules(destination, updated, targets, tr(`已用当前打开方式更新「${destination.name}」`, `Updated “${destination.name}” with current defaults`));
      } else {
        const created = await api.captureProfile(name.trim(), notes.trim(), targets, activate);
        toast.success(activate
          ? tr(`已保存并启用「${created.name}」`, `Saved and activated “${created.name}”`)
          : tr(`已保存「${created.name}」`, `Saved “${created.name}”`));
      }
    } catch (err) {
      setSaving(false);
      toast.error(tr(`无法保存配置，${err}`, `Could not save the profile. ${err}`));
      return;
    }
    onSaved();
  }

  return (
    <Modal open wide onClose={() => !saving && onClose()}
      title={tr("保存当前打开方式", "Save current defaults")}
      footer={
        <>
          <span className="lt-capture-note">
            {destination
              ? tr("保留原有保护方式，不更改 Windows 默认应用。", "Keeps existing protection and Windows defaults.")
              : tr("新配置仅提醒，不更改 Windows 默认应用。", "Notify only. Windows defaults stay unchanged.")}
          </span>
          <Button variant="ghost" disabled={saving} onClick={onClose}>{tr("取消", "Cancel")}</Button>
          <Button variant="primary" loading={saving} disabled={!checked.length || (!destination && !name.trim())} onClick={save}>
            {destination ? tr("更新配置", "Update profile") : activate
              ? tr("保存并启用", "Save & activate") : tr("保存配置", "Save profile")} ({checked.length})
          </Button>
        </>
      }
    >
      {activeProfile && (
        <div className="lt-capture-bar">
          <SegmentedControl<"update" | "new"> ariaLabel={tr("保存方式", "Action")} value={mode}
            onChange={(next) => !saving && setMode(next)}
            options={[
              { value: "update", label: tr("更新当前配置", "Update active profile") },
              { value: "new", label: tr("另存为新配置", "Save as new") },
            ]}
          />
          {destination && <span className="lt-capture-name" title={destination.name}>{destination.name}</span>}
        </div>
      )}
      {!destination && (
        <div className="lt-capture-fields">
          <label className="das-field">
            <span className="das-field-label">{tr("配置名称", "Profile name")}</span>
            <input className="das-input" id="lt-capture-name" value={name} disabled={saving}
              onChange={(e) => setName(e.target.value)} placeholder={tr("输入配置名称", "Enter a name")} />
          </label>
          <label className="das-field">
            <span className="das-field-label">{tr("备注（可选）", "Notes (optional)")}</span>
            <input className="das-input" id="lt-capture-desc" value={notes} disabled={saving}
              onChange={(e) => setNotes(e.target.value)} placeholder={tr("简短说明用途", "Short note")} />
          </label>
          <label className="lt-inline-switch">
            {tr("保存后启用", "Activate after saving")}
            <Switch checked={activate} onChange={setActivate} disabled={saving} ariaLabel={tr("保存后启用", "Activate after saving")} />
          </label>
        </div>
      )}
      <div className="lt-capture-bar">
        <SegmentedControl<View> ariaLabel={tr("查看格式", "Show formats")} value={view}
          onChange={(next) => {
            setView(next);
            setQuery("");
          }}
          options={[
            ...(scoped ? [{ value: "initial" as const, label: tr("主界面筛选", "Filtered"), count: initialRows.length }] : []),
            { value: "all", label: tr("全部格式", "All formats"), count: rows.length },
            { value: "selected", label: tr("仅看已选", "Selected"), count: checked.length },
          ]}
        />
        <div className="das-search">
          <span className="das-search-icon"><Search size={14} /></span>
          <input className="das-search-input" aria-label={tr("搜索格式或应用", "Search formats or apps")}
            placeholder={tr("搜索格式或应用", "Search formats or apps")} value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && <button type="button" className="das-search-clear" onClick={() => setQuery("")}
            aria-label={tr("清空搜索", "Clear search")}><X size={13} /></button>}
        </div>
      </div>
      <div className="lt-capture-picker">
        <div className="lt-capture-tools">
          <span className="das-tabular" aria-live="polite">
            {tr(`已选 ${checked.length} 项`, `${checked.length} selected`)}
            {hidden > 0 && tr(`（${hidden} 项未显示）`, ` · ${hidden} hidden`)}
            {changes > 0 && tr(`，将替换 ${changes} 项`, ` · ${changes} changes`)}
          </span>
          {changes > 0 && (
            <Button size="sm" variant="ghost" disabled={saving}
              title={tr("取消勾选所有与配置不同的格式，保留原配置中的应用", "Deselect all differences to keep the apps saved in the profile")}
              onClick={() => select(checked.filter((row) => row.before), false)}>
              {tr("跳过差异", "Skip changes")}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={saving || !visible.length}
            onClick={() => select(visible, visibleChecked !== visible.length)}>
            {visible.length && visibleChecked === visible.length
              ? tr("取消勾选", "Deselect visible")
              : tr("全选结果", "Select visible")} ({visible.length})
          </Button>
          {q ? (
            <Button size="sm" variant="ghost" disabled={saving || !visible.length || (!hidden && visibleChecked === visible.length)}
              onClick={() => setSelected(new Map(visible.map((r) => [r.target, r.id])))}>
              {tr("只选搜索结果", "Select only results")}
            </Button>
          ) : (
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => {
              setSelected(new Map(initialRows.map((r) => [r.target, r.id])));
              setView(scoped ? "initial" : "all");
              setQuery("");
            }}>{tr("重置选择", "Reset selection")}</Button>
          )}
        </div>
        {missing.length > 0 && (
          <div className="lt-capture-missing" role="status">
            <span>{tr(`找不到程序，已跳过 ${missing.length} 项`, `Missing apps · ${missing.length} skipped`)}</span>
            <span className="lt-capture-name" title={missing.join("  ")}>{missing.join("  ")}</span>
          </div>
        )}
        <div className="lt-capture-list" key={view + ":" + q}>
          {!visible.length && (
            <div className="lt-capture-empty">
              {q ? tr("没有匹配的格式或应用", "No matching formats or apps")
                : view === "selected" ? tr("还没有勾选格式", "No formats selected")
                : missing.length ? tr("请先更换默认应用", "Choose another default app first")
                : tr("此范围内没有已设置默认应用的格式", "No default apps in this view")}
            </div>
          )}
          {visible.map((row) => (
            <label key={row.target} className={`lt-capture-row${row.before ? " changed" : ""}`}>
              <input type="checkbox" checked={selected.get(row.target) === row.id} disabled={saving}
                aria-label={row.target} onChange={(e) => select([row], e.target.checked)} />
              <span className="lt-capture-ext" title={row.target}>{row.target}</span>
              {row.before && <>
                <span className="lt-capture-old" title={row.before}>{row.before}</span>
                <ArrowRight size={14} aria-label={tr("改为", "Change to")} />
              </>}
              <AppIcon size={16} name={row.app} dataUrl={row.icon ? icons[row.icon] : undefined} />
              <span title={row.executable || row.app}>{row.app}</span>
            </label>
          ))}
        </div>
      </div>
    </Modal>
  );
}
