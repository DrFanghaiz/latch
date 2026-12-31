import { useState } from "react";
import { Download, Pencil, Search, SlidersHorizontal } from "lucide-react";
import { useChanges } from "./ChangeHistory";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, DiffItem, GuardMode } from "../types";
import { Button, Modal, Sheet, toast } from "./ui";
import "./ProfileSheet.css";

interface ProfileSheetProps {
  profile: AssocProfile;
  diffMap: Map<string, DiffItem>;
  background: "off" | "paused" | "active";
  pausedTargets?: Record<string, number>;
  onClose: () => void;
  onRename: () => void;
  onDeactivate: () => void;
  onDelete: () => void;
  onExportJson: () => void;
  onExportXml: () => void;
  onSelectTarget: (target: string) => void;
  onChanged: () => Promise<unknown>;
}

export function ProfileSheet({
  profile, diffMap, background, pausedTargets = {}, onClose, onRename, onDeactivate, onDelete, onExportJson, onExportXml,
  onSelectTarget, onChanged,
}: ProfileSheetProps) {
  const { noteRules } = useChanges();
  const { tr } = useI18n();
  const [query, setQuery] = useState("");
  const [batch, setBatch] = useState<string[]>([]);
  const [batchOpen, setBatchOpen] = useState(false);
  const [mode, setMode] = useState<GuardMode | null>(null);
  const [saving, setSaving] = useState(false);
  const modes = [
    { id: "notify", label: tr("仅提醒", "Notify"), hint: tr("默认应用变化时提醒我。", "Notify me when a default changes.") },
    { id: "auto_restore", label: tr("自动改回", "Auto-restore"), hint: tr("按配置改回默认应用，部分格式需在 Windows 中确认。", "Restore saved defaults. Windows may ask for confirmation.") },
    { id: "record_only", label: tr("仅记录", "Log only"), hint: tr("只写入变更日志，不提醒。", "Log changes without notifications.") },
  ] as const;

  const rules = Object.entries(profile.rules);
  const differences = rules.filter(([target]) => diffMap.has(target) && diffMap.get(target)?.status !== "matched").length;
  const paused = rules.filter(([target]) => pausedTargets[target] > 0).length;
  const filter = query.trim().toLowerCase();
  const groups = new Map<string, { name: string; mode: GuardMode; targets: string[] }>();
  const targets: string[] = [];
  for (const [target, rule] of rules) {
    const name = rule.display_name || rule.prog_id;
    if (!target.toLowerCase().includes(filter) && !name.toLowerCase().includes(filter)) continue;
    targets.push(target);
    const key = rule.guard_mode + ":" + name;
    const group = groups.get(key);
    if (group) group.targets.push(target);
    else groups.set(key, { name, mode: rule.guard_mode, targets: [target] });
  }

  const saveMode = async () => {
    if (!mode) return;
    setSaving(true);
    try {
      const updated = await api.batchUpdateGuardMode(profile.id, mode, batch);
      setBatchOpen(false);
      noteRules(profile, updated, batch, tr(`已更新 ${batch.length} 种格式的保护方式`, `Updated protection for ${batch.length} ${batch.length === 1 ? "format" : "formats"}`));
      await onChanged();
    } catch (err) {
      toast.error(tr(`无法更新保护方式，${err}`, `Could not update protection. ${err}`));
    } finally {
      setSaving(false);
    }
  };
  const searchLabel = tr("搜索格式或应用", "Search formats or apps");

  return (
    <>
      <Sheet
        open wide className="lt-profile-sheet"
        title={tr("管理当前配置", "Manage current profile")}
        onClose={onClose}
        toolbar={
          <div className="lt-profile-tools">
            <div className="lt-profile-meta">
              <div>
                <strong title={profile.name}>{profile.name}</strong>
                {profile.description && <p title={profile.description}>{profile.description}</p>}
              </div>
              <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={onRename}>
                {tr("编辑", "Edit")}
              </Button>
            </div>
            <div className="lt-profile-summary">
              {tr(`已保存 ${rules.length} 种格式`, `${rules.length} formats saved`)}
              {differences > 0 && tr(` · ${differences} 项待处理`, ` · ${differences} to review`)}
              {" · "}
              {background === "off" ? tr("后台保护已关闭", "Protection off")
                : background === "paused" ? tr("后台保护已暂停", "Protection paused")
                : paused ? tr(`${paused} 项暂停保护`, `${paused} paused`) : tr("保护中", "Protection on")}
            </div>
            <div className="lt-profile-filter">
              <label>
                <Search size={14} aria-hidden />
                <input type="search" className="das-input" placeholder={searchLabel} aria-label={searchLabel}
                  value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
              </label>
              <Button size="sm" disabled={!targets.length} icon={<SlidersHorizontal size={14} />}
                onClick={() => {
                  const first = profile.rules[targets[0]].guard_mode;
                  setMode(targets.every((t) => profile.rules[t].guard_mode === first) ? first : null);
                  setBatch(targets);
                  setBatchOpen(true);
                }}>
                {tr(`批量设置保护 (${targets.length})`, `Edit protection (${targets.length})`)}
              </Button>
            </div>
          </div>
        }
        footer={
          <>
            <div>
              <Button size="sm" variant="ghost" onClick={onDeactivate}
                title={tr("停止使用这套配置，默认应用保持不变", "Stop using this profile without changing Windows defaults")}>
                {tr("停用配置", "Deactivate")}
              </Button>
              <Button size="sm" variant="ghost" onClick={onDelete}>{tr("删除配置…", "Delete…")}</Button>
            </div>
            <div>
              <Button size="sm" icon={<Download size={13} />} onClick={onExportJson}>
                {tr("导出 JSON", "Export JSON")}
              </Button>
              <Button size="sm" onClick={onExportXml} title={tr("导出 Windows 部署文件", "Export for Windows deployment")}>
                {tr("导出部署 XML", "Export XML")}
              </Button>
            </div>
          </>
        }
      >
        {groups.size > 0 ? (
          <table className="lt-profile-rules">
            <thead><tr>
              <th>{tr("已保存的应用", "Saved app")}</th>
              <th>{tr("格式", "Formats")}</th>
              <th>{tr("保护方式", "Protection")}</th>
            </tr></thead>
            <tbody>
              {Array.from(groups, ([key, group]) => (
                <tr key={key}>
                  <th scope="row">{group.name}</th>
                  <td><div className="lt-profile-formats">
                    {group.targets.map((t) => {
                      const item = diffMap.get(t);
                      const changed = item && item.status !== "matched";
                      const state = item?.status === "target_missing" ? tr("找不到已保存的应用", "Saved app missing")
                        : changed ? tr(`当前使用 ${item.actual_display_name ?? item.actual_prog_id ?? "—"}`, `Currently using ${item.actual_display_name ?? item.actual_prog_id ?? "—"}`)
                        : tr("查看打开方式", "Review default");
                      return <button key={t} type="button" className={changed ? "lt-key unlatched" : "lt-key"}
                        title={t + " · " + state} aria-label={t + " · " + state} onClick={() => onSelectTarget(t)}>
                        {changed && <span className="lt-clasp broken" aria-hidden />}
                        <span>{t}</span>
                      </button>;
                    })}
                  </div></td>
                  <td>{modes.find((m) => m.id === group.mode)?.label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="lt-profile-empty" role="status">
            {rules.length ? tr("找不到匹配的格式或应用", "No matching formats or apps")
              : tr("这套配置还没有保存格式", "No formats saved in this profile")}
          </div>
        )}
      </Sheet>
      <Modal
        open={batchOpen} title={tr("批量设置保护", "Edit protection")}
        onClose={() => { if (!saving) setBatchOpen(false); }}
        footer={
          <>
            <Button variant="ghost" disabled={saving} onClick={() => setBatchOpen(false)}>{tr("取消", "Cancel")}</Button>
            <Button variant="primary" disabled={!mode || batch.every((t) => profile.rules[t]?.guard_mode === mode)} loading={saving} onClick={saveMode}>
              {tr(`应用到 ${batch.length} 种格式`, `Apply to ${batch.length} ${batch.length === 1 ? "format" : "formats"}`)}
            </Button>
          </>
        }
      >
        <div className="lt-profile-scope">
          {filter ? tr("仅更改筛选结果", "Filtered formats only") : tr("配置中的全部格式", "All formats in this profile")}
          <div>{batch.join(" ")}</div>
        </div>
        <div className="lt-profile-modes">
          {modes.map((m) => (
            <label key={m.id}>
              <input type="radio" name="profile-mode" value={m.id} checked={mode === m.id}
                onChange={() => setMode(m.id)} disabled={saving} />
              <span><strong>{m.label}</strong>{m.hint}</span>
            </label>
          ))}
        </div>
      </Modal>
    </>
  );
}
