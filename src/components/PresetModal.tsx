import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { useI18n } from "../i18n";
import {
  allRecommendedTargets, buildPresetProfile, PRESET_LIST, PRESET_TEMPLATES,
  recommendForPreset, type PresetKey,
} from "../recommended";
import type { AssocProfile, CategoryAppOption } from "../types";
import { Button, Modal, SegmentedControl, toast } from "./ui";
import "./PresetModal.css";

interface PresetModalProps {
  profiles: AssocProfile[];
  onClose: () => void;
  onSaved: () => void;
}

export function PresetModal({ profiles, onClose, onSaved }: PresetModalProps) {
  const { tr, isEn } = useI18n();
  const [preset, setPreset] = useState<PresetKey>("office");
  const [apps, setApps] = useState<CategoryAppOption[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState<"save" | "activate" | null>(null);
  const [excluded, setExcluded] = useState<Partial<Record<PresetKey, Set<string>>>>({});

  useEffect(() => {
    let live = true;
    setError("");
    api.getCategoryCandidates(allRecommendedTargets).then((pool) => {
      if (live) setApps(pool);
    }).catch((err) => {
      if (live) setError(String(err));
    });
    return () => { live = false; };
  }, [retry]);

  const groups = useMemo(() => apps ? recommendForPreset(apps, preset) : [], [apps, preset]);
  const skipped = excluded[preset];
  const selected = groups.map(({ app, targets }) => ({
    app, targets: targets.filter((target) => !skipped?.has(target)),
  }));
  const count = selected.reduce((n, group) => n + group.targets.length, 0);
  const template = PRESET_TEMPLATES[preset];
  const base = isEn ? template.nameEn : template.name;
  let name = base;
  for (let n = 2; profiles.some((p) => p.name === name); n++) name = `${base} (${n})`;

  const toggle = (targets: string[], include: boolean) => {
    const next = new Set(skipped);
    for (const t of targets) {
      if (include) next.delete(t);
      else next.add(t);
    }
    setExcluded({ ...excluded, [preset]: next });
  };

  const save = async (activate: boolean) => {
    setSaving(activate ? "activate" : "save");
    let saved: AssocProfile;
    try {
      saved = await api.saveProfile(buildPresetProfile(selected, preset, name, isEn));
    } catch (err) {
      setSaving(null);
      toast.error(tr(`无法保存配置，${err}`, `Could not save the profile. ${err}`));
      return;
    }
    if (activate) {
      try {
        await api.setActiveProfile(saved.id);
        toast.success(tr(`已启用「${name}」，默认应用保持不变`, `Activated “${name}”. Defaults are unchanged.`));
      } catch (err) {
        toast.error(tr(`「${name}」已保存，未能启用。\n${err}`, `Saved “${name}”, but activation failed. ${err}`));
      }
    } else {
      toast.success(tr(`已保存「${name}」，可在左上角启用`, `Saved “${name}”. Activate it in the profile menu.`));
    }
    onSaved();
  };

  return (
    <Modal
      open wide title={tr("推荐配置", "Presets")} onClose={() => !saving && onClose()}
      footer={
        <>
          <span className="lt-preset-note">
            {tr("新配置仅提醒，不更改默认应用。", "Notify only. Windows defaults stay unchanged.")}
          </span>
          <Button variant="ghost" disabled={!!saving} onClick={onClose}>{tr("取消", "Cancel")}</Button>
          <Button disabled={!count || !!saving} loading={saving === "save"} onClick={() => save(false)}>
            {tr("仅保存", "Save only")}
          </Button>
          <Button variant="primary" disabled={!count || !!saving} loading={saving === "activate"} onClick={() => save(true)}>
            {tr(`保存并启用 (${count})`, `Save & activate (${count})`)}
          </Button>
        </>
      }
    >
      <div className="lt-preset-tools">
        <SegmentedControl<PresetKey>
          value={preset}
          ariaLabel={tr("推荐配置类型", "Preset type")}
          onChange={(key) => !saving && setPreset(key)}
          options={PRESET_LIST.map((t) => ({ value: t.key, label: isEn ? t.nameEn : t.name }))}
        />
        {groups.length > 0 && (
          <button type="button" className="lt-link-toggle" disabled={!!saving}
            onClick={() => toggle(groups.flatMap((g) => g.targets), !count)}>
            {count ? tr("清空选择", "Clear selection") : tr("全选", "Select all")}
          </button>
        )}
      </div>
      {error ? (
        <div className="lt-preset-empty" role="alert">
          {tr(`无法读取本机应用，${error}`, `Could not load apps. ${error}`)}
          <Button size="sm" onClick={() => setRetry(retry + 1)}>{tr("重试", "Retry")}</Button>
        </div>
      ) : !apps ? (
        <div className="lt-preset-empty" role="status">{tr("正在读取本机应用…", "Reading installed apps…")}</div>
      ) : !groups.length ? (
        <div className="lt-preset-empty">{tr("未找到适用的应用，请换一套配置。", "No matching apps. Try another preset.")}</div>
      ) : (
        <div key={preset} className="lt-preset-list">
          <div className="lt-preset-head">
            <span>{tr("本机应用", "Installed app")}</span>
            <span>{tr(`保存到「${name}」的格式`, `Formats to save in “${name}”`)}</span>
          </div>
          {groups.map(({ app, targets }, i) => {
            const chosen = selected[i].targets.length;
            return (
              <div className="lt-preset-row" key={app.app_key}>
                <label title={app.executable ?? app.display_name}>
                  <input type="checkbox" disabled={!!saving} checked={chosen === targets.length}
                    ref={(input) => { if (input) input.indeterminate = chosen > 0 && chosen < targets.length; }}
                    onChange={(e) => toggle(targets, e.target.checked)} />
                  <span>{app.display_name}</span>
                </label>
                <div className="lt-preset-formats" role="group" aria-label={app.display_name}>
                  {targets.map((target) => (
                    <button key={target} type="button" className="lt-key" disabled={!!saving}
                      aria-pressed={!skipped?.has(target)}
                      onClick={() => toggle([target], !!skipped?.has(target))}>
                      <span>{target}</span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
