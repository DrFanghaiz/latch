import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, RefreshCw } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import { allRecommendedTargets, buildNotifyProfile, checkDefaultApps } from "../recommended";
import type { AssocProfile, AssocSummary, CategoryAppOption } from "../types";
import { Button, Modal } from "./ui";
import "./DefaultCheckModal.css";

interface DefaultCheckModalProps {
  open: boolean;
  onClose: () => void;
  associations: AssocSummary[];
  activeProfile: AssocProfile | null;
  profiles: AssocProfile[];
  onSave: (profile: AssocProfile, activate: boolean, targets: string[]) => Promise<void>;
  busy: boolean;
}

type CheckGroup = ReturnType<typeof checkDefaultApps>["groups"][number] & {
  choice?: CategoryAppOption;
  selected: string[];
};

interface Report {
  groups: CheckGroup[];
  unavailable: string[];
  needsReview: boolean;
  preview?: AssocProfile;
}

function checkedCount(groups: CheckGroup[]) {
  return groups.reduce((n, g) => n + g.selected.length, 0);
}

export function DefaultCheckModal({
  open, onClose, associations, activeProfile, profiles, onSave, busy,
}: DefaultCheckModalProps) {
  const { tr } = useI18n();
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [activating, setActivating] = useState(false);
  const [reload, setReload] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const editScroll = useRef(0);
  const preview = report?.preview;

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = preview ? 0 : editScroll.current;
  }, [preview]);

  useEffect(() => {
    if (!open) {
      setReport(null);
      setError("");
      setSaveError("");
      editScroll.current = 0;
      return;
    }
    let live = true;
    const formats = associations.filter((row) => allRecommendedTargets.includes(row.target));
    setLoading(true);
    setError("");
    const read = formats.length
      ? api.getCategoryCandidates(formats.map((row) => row.target))
      : Promise.resolve([]);
    read.then((apps) => {
      if (!live) return;
      const result = checkDefaultApps(formats, apps);
      setReport((prev) => {
        // A refresh can narrow a selection, never extend it to new formats.
        const groups = result.groups.map((group) => {
          const old = prev?.groups.find((g) => g.key === group.key);
          const choice = group.options.find((app) => app.app_key === old?.choice?.app_key)
            ?? group.suggested ?? group.current;
          const selected = old?.selected.filter((target) =>
            group.targets.includes(target)
            && group.current?.target_prog_ids[target] === old.current?.target_prog_ids[target]
            && choice?.target_prog_ids[target] === old.choice?.target_prog_ids[target]
          ) ?? [];
          return { ...group, choice, selected };
        });
        const needsReview = checkedCount(groups) < checkedCount(prev?.groups ?? []);
        return { groups, unavailable: result.unavailable, needsReview, preview: needsReview ? undefined : prev?.preview };
      });
    }).catch((err) => {
      if (!live) return;
      setReport((prev) => prev && { ...prev, preview: undefined });
      setError(tr(`无法读取本机应用，${err}`, `Could not read installed apps. ${err}`));
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => { live = false; };
  }, [open, associations, reload, tr]);

  const groups = report?.groups ?? [];
  const count = checkedCount(groups);
  const selectedGroups = groups.filter((g) => g.selected.length);
  const changes = selectedGroups.filter((g) => g.choice !== g.current);
  const changedTargets = changes.flatMap((g) => g.selected);
  const mayPrompt = changes.flatMap((g) => g.selected.filter((t) => g.choice?.ucpd_targets.includes(t)));
  const different = groups.reduce((sum, g) => sum + (g.differs ? g.targets.length : 0), 0);
  const missing = groups.reduce((sum, g) => sum + (g.missingName ? g.targets.length : 0), 0);
  const disabled = busy || loading;
  const close = () => { if (!busy) onClose(); };

  function update(next: CheckGroup[]) {
    if (report) setReport({ ...report, groups: next, needsReview: false });
  }

  function review() {
    if (!report) return;
    const base = tr("我的常用应用", "My preferred apps");
    let name = base;
    for (let i = 2; profiles.some((p) => p.name === name); i++) name = `${base} (${i})`;
    const picks = selectedGroups.flatMap(({ choice, selected }) => choice ? [{ app: choice, targets: selected }] : []);
    editScroll.current = list.current!.scrollTop;
    setSaveError("");
    setReport({ ...report, preview: buildNotifyProfile(
      picks, "check", name, tr("默认应用体检 · 仅提醒", "Default app check · Notify only")
    ) });
  }

  async function save(activate: boolean) {
    if (!preview) return;
    setActivating(activate);
    setSaveError("");
    try {
      await onSave(preview, activate, activate ? changedTargets : []);
    } catch (err) {
      setSaveError(tr(`无法保存配置，${err}`, `Could not save the profile. ${err}`));
    }
  }

  return (
    <Modal
      open={open} wide title={preview ? tr("预览新配置", "Review new profile") : tr("默认应用体检", "Default app check")} onClose={close}
      footer={report && preview ? (
        <>
          <Button key="back" autoFocus className="lt-review-refresh" variant="ghost" icon={<ArrowLeft size={14} />}
            disabled={busy} onClick={() => setReport({ ...report, preview: undefined })}>
            {tr("返回修改", "Back")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={close}>{tr("取消", "Cancel")}</Button>
          <Button disabled={disabled} loading={busy && !activating} onClick={() => save(false)}>
            {tr("仅保存配置", "Save only")}
          </Button>
          <Button variant="primary" disabled={disabled} loading={busy && activating} onClick={() => save(true)}>
            {changedTargets.length
              ? tr(`保存、启用并更改 ${changedTargets.length} 项`, `Save, activate & apply (${changedTargets.length})`)
              : tr("保存并启用", "Save & activate")}
          </Button>
        </>
      ) : (
        <>
          <Button className="lt-review-refresh" variant="ghost" size="sm" icon={<RefreshCw size={13} />}
            disabled={disabled} onClick={() => setReload((v) => v + 1)}>
            {tr("重新检查", "Recheck")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {tr("取消", "Cancel")}
          </Button>
          <Button key="review" autoFocus variant="primary" disabled={disabled || !!error || !count} onClick={review}>
            {tr(`预览配置 (${count})`, `Review profile (${count})`)}
          </Button>
        </>
      )}
    >
      {error ? (
        <div className="lt-check-message" role="alert">
          {error}
        </div>
      ) : !report || (loading && !groups.length) ? (
        <div className="lt-check-message" role="status">
          {tr("正在检查常用格式和本机应用…", "Checking common formats and installed apps…")}
        </div>
      ) : !groups.length ? (
        <div className="lt-check-message" role="status">
          {report.unavailable.length
            ? tr("未找到可用应用。安装软件后可重新检查。", "No apps found. Install an app and recheck.")
            : tr("还没有可检查的格式，请先刷新主窗口。", "No formats to check. Refresh the main window first.")}
        </div>
      ) : (
        <>
          {preview ? (
            <div className="lt-check-bar" role="status">
              <strong>{preview.name}</strong>
              <span>{loading ? tr("正在核对…", "Checking…")
                : tr(`${count} 种格式 · 仅提醒`, `${count} ${count === 1 ? "format" : "formats"} · Notify only`)}</span>
            </div>
          ) : (
            <div className="lt-check-bar">
              <span role="status">
                {loading ? tr("正在更新…", "Updating…")
                  : missing || different ? [
                    missing && tr(`${missing} 项找不到默认应用`, `Missing default apps for ${missing} ${missing === 1 ? "format" : "formats"}`),
                    different && tr(`${different} 项与建议不同`, different === 1 ? "1 differs from suggestions" : `${different} differ from suggestions`),
                  ].filter(Boolean).join(" · ")
                  : groups.some((g) => g.suggested) ? tr("当前应用与建议一致", "Current apps match the suggestions")
                  : tr("没有匹配的建议，可自行选择应用", "No suggestions. Choose your preferred apps.")}
              </span>
              {(count > 0 || different > 0) && (
                <Button size="sm" variant="ghost" disabled={disabled} onClick={() =>
                  update(groups.map((g) => ({
                    ...g, selected: count || !g.differs ? [] : g.targets,
                  })))}>
                  {count ? tr("清空选择", "Clear selection") : tr("勾选不同项", "Select differences")}
                </Button>
              )}
            </div>
          )}
          <div className={`lt-check-list${preview ? " review" : ""}`} ref={list} aria-busy={loading}>
            <div className="lt-check-row lt-check-head">
              <span>{preview ? tr("格式", "Formats") : tr("选入配置", "Include")}</span>
              <span>{tr("当前默认应用", "Current default")}</span>
              <span />
              <span>{tr("新配置中的应用", "App to save")}</span>
            </div>
            {(preview ? selectedGroups : groups).map((group) => {
              const { targets, options, choice, current, suggested, selected, missingName } = group;
              const label = (app: CategoryAppOption) => {
                if (!options.some((opt) => opt !== app && opt.display_name === app.display_name)) return app.display_name;
                return `${app.display_name} · ${app.executable ?? app.target_prog_ids[targets[0]]}`;
              };
              const name = current ? label(current) : missingName ?? tr("未设置", "Not set");
              return (
                <div key={group.key} className="lt-check-row">
                  <div className="lt-check-types">
                    {preview ? selected.map((t) => <span key={t}>{t}</span>) : targets.map((target) => (
                      <label key={target}>
                        <input
                          type="checkbox" aria-label={target}
                          disabled={disabled || !choice} checked={selected.includes(target)}
                          onChange={() => update(groups.map((g) => g !== group ? g : {
                            ...g, selected: selected.includes(target)
                              ? selected.filter((t) => t !== target) : [...selected, target],
                          }))}
                        />
                        {target}
                      </label>
                    ))}
                  </div>
                  <span className="lt-check-current" title={name}>
                    {name}
                    {missingName && <span className="das-app-sub">{tr("程序文件缺失", "Program file missing")}</span>}
                  </span>
                  {preview && current === choice ? <span /> : <ArrowRight size={13} color="var(--text-muted)" />}
                  {preview && choice ? (
                    current === choice
                      ? <span>{tr("保持不变", "No change")}</span>
                      : <span className="lt-check-proposed" title={label(choice)}>{label(choice)}</span>
                  ) : !options.length ? (
                    <span className="lt-review-note">{tr("没有可用的替代应用", "No alternative apps found")}</span>
                  ) : (
                    <div className="lt-check-app">
                      <select
                        className="das-select-btn sm"
                        aria-label={tr(`${targets.join(" ")} 的配置应用`, `App to save for ${targets.join(" ")}`)}
                        title={choice ? label(choice) : undefined}
                        disabled={disabled || (options.length === 1 && !!choice)}
                        value={choice?.app_key ?? ""}
                        onChange={(event) => {
                          const app = options.find((o) => o.app_key === event.target.value);
                          update(groups.map((g) => g === group ? { ...g, choice: app } : g));
                        }}
                      >
                        {!choice && <option value="" disabled>{tr("选择应用", "Choose an app")}</option>}
                        {options.map((app) => (
                          <option key={app.app_key} value={app.app_key}>
                            {label(app)}{suggested === app && current !== app ? tr("（建议）", " (suggested)") : ""}
                          </option>
                        ))}
                      </select>
                      {(options.length > 1 || !choice) && <ChevronDown size={13} />}
                    </div>
                  )}
                </div>
              );
            })}
            {!preview && report.unavailable.length > 0 && (
              <div className="lt-check-unavailable">
                {tr("未找到可用应用", "No apps found")} · {report.unavailable.join("  ")}
              </div>
            )}
          </div>
          {preview ? (
            <div className="lt-check-impact">
              {saveError && <div role="alert">{saveError}</div>}
              <div>{tr("仅保存不会切换配置或更改 Windows 默认应用。", "Saving alone keeps your active profile and Windows defaults unchanged.")}</div>
              {activeProfile && <div>
                {tr(`启用后，「${activeProfile.name}」不再生效，原有 ${Object.keys(activeProfile.rules).length} 条规则仍保留。`,
                  `Activating this profile turns off “${activeProfile.name}” but keeps its rules saved.`)}
              </div>}
              {mayPrompt.length > 0 && <div>{tr(`${mayPrompt.join("、")} 可能需要在 Windows 设置中确认。`,
                `${mayPrompt.join(", ")} may need confirmation in Windows Settings.`)}</div>}
            </div>
          ) : (
            <div className="lt-review-note" role="status">
              {report.needsReview
                ? tr("部分选项已变化，已取消勾选，请重新核对。", "Some choices changed and were unchecked. Review them again.")
                : tr("勾选要保存的格式，下一步预览更改。", "Select formats to save. Review changes before saving.")}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
