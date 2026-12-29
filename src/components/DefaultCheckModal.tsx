import { useEffect, useState } from "react";
import { ArrowRight, ChevronDown, RefreshCw } from "lucide-react";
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
  onCreate: (profile: AssocProfile) => Promise<void>;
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
}

function checkedCount(groups: CheckGroup[]) {
  return groups.reduce((n, g) => n + g.selected.length, 0);
}

export function DefaultCheckModal({ open, onClose, associations, onCreate, busy }: DefaultCheckModalProps) {
  const { tr } = useI18n();
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!open) {
      setReport(null);
      setError("");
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
        return {
          groups, unavailable: result.unavailable,
          needsReview: checkedCount(groups) < checkedCount(prev?.groups ?? []),
        };
      });
    }).catch((err) => {
      if (live) setError(tr(`无法读取本机应用，${err}`, `Could not read installed apps. ${err}`));
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => { live = false; };
  }, [open, associations, reload, tr]);

  const groups = report?.groups ?? [];
  const count = checkedCount(groups);
  const different = groups.reduce((sum, g) => sum + (g.differs ? g.targets.length : 0), 0);
  const disabled = busy || loading;
  const close = () => { if (!busy) onClose(); };

  function update(next: CheckGroup[]) {
    if (report) setReport({ ...report, groups: next, needsReview: false });
  }

  async function save() {
    const picks = groups.flatMap(({ choice, selected }) =>
      choice && selected.length ? [{ app: choice, targets: selected }] : []
    );
    try {
      await onCreate(buildNotifyProfile(
        picks, "check", tr("我的常用应用", "My preferred apps"),
        tr("从默认应用体检保存，仅在打开方式变化时提醒。", "Saved from the default app check. Notify only.")
      ));
    } catch (err) {
      setError(tr(`无法保存配置，${err}`, `Could not save the profile. ${err}`));
    }
  }

  return (
    <Modal
      open={open} wide title={tr("默认应用体检", "Default app check")} onClose={close}
      footer={
        <>
          <Button className="lt-review-refresh" variant="ghost" size="sm" icon={<RefreshCw size={13} />}
            disabled={disabled} onClick={() => setReload((v) => v + 1)}>
            {tr("重新检查", "Recheck")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {tr("取消", "Cancel")}
          </Button>
          <Button variant="primary" loading={busy} disabled={loading || !!error || !count} onClick={save}>
            {tr(`保存并启用 (${count})`, `Save & activate (${count})`)}
          </Button>
        </>
      }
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
          <div className="lt-check-bar">
            <span role="status">
              {loading ? tr("正在更新…", "Updating…")
                : different ? tr(`${different} 项与建议不同`, different === 1 ? "1 differs from suggestions" : `${different} differ from suggestions`)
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
          <div className="lt-check-list" aria-busy={loading}>
            <div className="lt-check-row lt-check-head">
              <span>{tr("选入配置", "Include")}</span>
              <span>{tr("当前应用", "Current app")}</span>
              <span />
              <span>{tr("新配置中的应用", "App to save")}</span>
            </div>
            {groups.map((group) => {
              const { targets, options, choice, current, suggested, selected } = group;
              const name = current?.display_name ?? tr("未设置", "Not set");
              const label = (app: CategoryAppOption) => {
                if (!options.some((opt) => opt !== app && opt.display_name === app.display_name)) return app.display_name;
                return `${app.display_name} · ${app.executable ?? app.target_prog_ids[targets[0]]}`;
              };
              return (
                <div key={group.key} className="lt-check-row">
                  <div className="lt-check-types">
                    {targets.map((target) => (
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
                  <span className="lt-check-current" title={name}>{name}</span>
                  <ArrowRight size={13} color="var(--text-muted)" />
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
                </div>
              );
            })}
            {report.unavailable.length > 0 && (
              <div className="lt-check-unavailable">
                {tr("未找到可用应用", "No apps found")} · {report.unavailable.join("  ")}
              </div>
            )}
          </div>
          <div className="lt-review-note">
            {report.needsReview && <span role="status">
              {tr("部分选项已变化，已取消勾选，请重新核对。", "Some choices changed and were unchecked. Review them again. ")}
            </span>}
            {tr(
              "仅为所选格式新建「仅提醒」配置。更改 Windows 默认应用前会让你确认。",
              "Save selected formats in a new notify-only profile. You'll review any changes to Windows defaults first."
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
