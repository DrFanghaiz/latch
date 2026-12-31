import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, FolderOpen, Plus, Trash2 } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { CustomAppInfo } from "../types";
import { Button, Modal, Sheet, Switch, toast } from "./ui";
import "./PortableSheet.css";

interface PortableSheetProps {
  open: boolean;
  prefillExtension: string | null;
  prefillExePath: string | null;
  activeProfileId: string | null;
  onClose: () => void;
  onConsumedPrefill: () => void;
  onChanged: () => void;
}

function appName(path: string) {
  return path.trim().replace(/^.*[\\/]/, "").replace(/\.exe$/i, "");
}

export function PortableSheet({
  open,
  prefillExtension,
  prefillExePath,
  activeProfileId,
  onClose,
  onConsumedPrefill,
  onChanged,
}: PortableSheetProps) {
  const { tr } = useI18n();
  const [apps, setApps] = useState<CustomAppInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [removing, setRemoving] = useState<CustomAppInfo | null>(null);

  const [adding, setAdding] = useState(false);
  const [exePath, setExePath] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [extText, setExtText] = useState("");
  const [argsTemplate, setArgsTemplate] = useState('"%1"');
  const [showAdvancedArgs, setShowAdvancedArgs] = useState(false);
  const [applyTargetExt, setApplyTargetExt] = useState<string | null>(null);
  const [applyImmediately, setApplyImmediately] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const loadApps = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const list = await api.listCustomApps();
      setApps(list);
    } catch (err) {
      setLoadError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const beginAdd = (path = "", target: string | null = null) => {
    setExePath(path);
    setDisplayName(appName(path));
    setExtText(target ?? "");
    setApplyTargetExt(target);
    setApplyImmediately(true);
    setShowAdvancedArgs(false);
    setArgsTemplate('"%1"');
    setAdding(true);
  };

  const selectExe = (path: string) => {
    if (!displayName.trim() || displayName === appName(exePath)) setDisplayName(appName(path));
    setExePath(path);
  };

  useEffect(() => {
    if (open) void loadApps();
    else {
      setAdding(false);
      setRemoving(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || submitting || (!prefillExtension && !prefillExePath)) return;
    // Dropping an executable into the current form keeps the formats already entered.
    if (adding && prefillExePath && !prefillExtension) selectExe(prefillExePath);
    else beginAdd(prefillExePath ?? "", prefillExtension);
    onConsumedPrefill();
  }, [open, prefillExtension, prefillExePath, onConsumedPrefill, submitting]);

  const handleBrowseExe = async () => {
    try {
      const picked = await api.pickFile(tr("选择程序（.exe）", "Choose an app (.exe)"), ["exe"]);
      if (picked) selectExe(picked);
    } catch (err) {
      toast.error(tr(`无法选择程序，${err}`, `Could not select the app. ${err}`));
    }
  };

  const extensions = [...new Set(extText.toLowerCase().split(/[\s,;，；]+/).filter(Boolean)
    .map((ext) => ext.startsWith(".") ? ext : `.${ext}`))];
  const includesTarget = applyTargetExt && extensions.includes(applyTargetExt.toLowerCase());
  const targetToApply = applyImmediately && includesTarget ? applyTargetExt : null;

  const handleRegister = async () => {
    if (!exePath.trim()) {
      toast.warning(tr("请选择 .exe 文件", "Choose an .exe file"));
      return;
    }
    if (extensions.length === 0) {
      toast.warning(
        tr(
          "请至少填写一个可打开的格式（如 .pdf, .epub）",
          "Enter at least one supported format (e.g. .pdf, .epub)"
        )
      );
      return;
    }

    setSubmitting(true);
    try {
      const info = await api.registerCustomApp({
        exe_path: exePath.trim(),
        display_name: displayName.trim(),
        extensions,
        args_template: argsTemplate.trim() || null,
        id_suffix: null,
      });

      await loadApps();
      setAdding(false);

      if (targetToApply) {
        try {
          const applied = await api.applySingle(targetToApply, info.prog_id, activeProfileId);
          if ((applied.outcome.kind === "applied" && applied.outcome.verified_match) ||
              applied.outcome.kind === "already_matched") {
            const message = tr(`${targetToApply} 已改用 ${info.display_name}`, `${targetToApply} now uses ${info.display_name}`);
            toast.success(applied.updated_active_profile ? message + tr("，并更新当前配置", ". Profile updated.") : message);
            onChanged();
            onClose();
            return;
          } else if (applied.outcome.kind === "ucpd_protected" || applied.outcome.kind === "unsupported_hash_version") {
            toast.warning(tr(`已添加「${info.display_name}」，请在 Windows 设置中将它设为 ${targetToApply} 的默认应用`, `Added ${info.display_name}. Choose it for ${targetToApply} in Windows Settings.`));
            onChanged();
            onClose();
            return;
          }
          toast.warning(tr(`已添加「${info.display_name}」，请刷新核对 ${targetToApply} 的默认应用`, `Added ${info.display_name}. Refresh to check the default for ${targetToApply}.`));
        } catch (err) {
          toast.warning(tr(`已添加「${info.display_name}」，但更改默认应用失败。${err}`, `Added ${info.display_name} but could not change the default. ${err}`));
        }
        onChanged();
        return;
      }

      toast.success(tr(`已将「${info.display_name}」加入打开方式列表`, `Added ${info.display_name} to Open with`));
      onChanged();
    } catch (err) {
      toast.error(tr(`添加失败，${err}`, `Could not add app. ${err}`));
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnregister = async (app: CustomAppInfo) => {
    setSubmitting(true);
    try {
      await api.unregisterCustomApp(app.prog_id, app.extensions ?? []);
      setRemoving(null);
      toast.success(tr(`已从打开方式列表移除「${app.display_name}」`, `Removed ${app.display_name} from Open with`));
      await loadApps();
      onChanged();
    } catch (err) {
      toast.error(tr(`移除失败，${err}`, `Could not remove app. ${err}`));
    } finally {
      setSubmitting(false);
    }
  };

  const defaultLabel = tr(`设为 ${applyTargetExt} 的默认应用`, `Set as default for ${applyTargetExt}`);
  return (
    <>
      <Sheet
        open={open}
        wide
        className="lt-portable"
        onClose={() => { if (!submitting) onClose(); }}
        title={adding ? tr("添加便携软件", "Add portable app") : (
          <>
            {tr("便携软件", "Portable apps")}
            {!loadError && apps.length > 0 && <span className="lt-count-quiet">{apps.length}</span>}
          </>
        )}
        footer={adding ? (
          <>
            <Button variant="ghost" size="sm" disabled={submitting} onClick={() => setAdding(false)}>
              {tr("取消", "Cancel")}
            </Button>
            <Button variant="primary" size="sm" loading={submitting} onClick={handleRegister}>
              {targetToApply
                ? tr(`添加并设为 ${targetToApply} 默认应用`, `Add as default for ${targetToApply}`)
                : tr("加入打开方式", "Add to Open with")}
            </Button>
          </>
        ) : (
          <>
            <span className="lt-portable-note">{tr("也可直接拖入 .exe 文件", "You can also drop an .exe here")}</span>
            <Button variant="primary" size="sm" icon={<Plus size={14} />} disabled={submitting}
              title={tr("仅当前用户可用，无需管理员权限", "Current user only. No admin rights needed.")}
              onClick={() => beginAdd()}>
              {tr("添加软件…", "Add app…")}
            </Button>
          </>
        )}
      >
        {adding ? (
          <fieldset className="lt-portable-form" disabled={submitting}>
            <div className="das-field">
              <label className="das-field-label" htmlFor="lt-portable-exe">
                {tr("程序路径 (.exe)", "Application path (.exe)")}
              </label>
              <div className="lt-portable-browse">
                <input id="lt-portable-exe" className="das-input das-mono" value={exePath}
                  onChange={(e) => selectExe(e.target.value)}
                  title={exePath} spellCheck={false} autoFocus={!exePath}
                  placeholder={tr("粘贴路径或拖入 .exe 文件", "Paste a path or drop an .exe")} />
                <Button icon={<FolderOpen size={14} />} onClick={handleBrowseExe}>
                  {tr("浏览…", "Browse…")}
                </Button>
              </div>
            </div>
            <div className="lt-form-grid-2">
              <div className="das-field">
                <label className="das-field-label" htmlFor="lt-portable-name">{tr("显示名称", "Display name")}</label>
                <input id="lt-portable-name" className="das-input" value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={appName(exePath) || tr("默认使用程序名", "Uses the file name")} />
              </div>
              <div className="das-field">
                <label className="das-field-label" htmlFor="lt-portable-exts">{tr("可打开的格式", "Supported formats")}</label>
                <input id="lt-portable-exts" className="das-input das-mono" value={extText}
                  autoFocus={Boolean(exePath)} spellCheck={false}
                  onChange={(e) => setExtText(e.target.value)} placeholder=".pdf, .epub" />
              </div>
            </div>
            <div className="das-field">
              <button type="button" className="lt-link-toggle" aria-expanded={showAdvancedArgs}
                onClick={() => setShowAdvancedArgs((v) => !v)}>
                {showAdvancedArgs ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                {tr("启动参数", "Launch arguments")}
              </button>
              {showAdvancedArgs && (
                <input id="lt-portable-args" className="das-input das-mono"
                  aria-label={tr("启动参数", "Launch arguments")} value={argsTemplate} spellCheck={false}
                  onChange={(e) => setArgsTemplate(e.target.value)} placeholder='"%1"' />
              )}
            </div>
            <div className="lt-portable-action">
              {applyTargetExt && (
                <label>
                  {defaultLabel}
                  <Switch checked={Boolean(targetToApply)} disabled={!includesTarget}
                    onChange={setApplyImmediately} ariaLabel={defaultLabel} />
                </label>
              )}
              <span className="lt-portable-note">
                {applyTargetExt && !includesTarget
                  ? tr(`在格式中填入 ${applyTargetExt} 后才能设为默认。`, `Include ${applyTargetExt} above to set its default.`)
                  : targetToApply
                  ? activeProfileId
                    ? tr("更改成功后同步更新当前配置。", "A successful change also updates your active profile.")
                    : tr("其他格式的默认应用保持不变。", "Other formats keep their current defaults.")
                  : tr("仅加入「打开方式」列表，默认应用不变。", "Adds the app to Open with without changing your defaults.")}
              </span>
            </div>
          </fieldset>
        ) : loadError ? (
          <div className="lt-portable-error" role="alert">
            <span>{tr("无法读取便携软件", "Could not load portable apps")}<small>{loadError}</small></span>
            <Button size="sm" onClick={loadApps}>{tr("重试", "Retry")}</Button>
          </div>
        ) : loading && !apps.length ? (
          <div className="das-skeleton-row" aria-busy="true">
            <div className="das-skel" style={{ width: "45%", height: 14 }} />
          </div>
        ) : !apps.length ? (
          <div className="lt-portable-empty">
            <strong>{tr("还没有添加便携软件", "No portable apps yet")}</strong>
            <span className="lt-portable-note">
              {tr("把免安装软件加入 Windows 的「打开方式」列表。", "Add an app to Open with in Windows without installing it.")}
            </span>
          </div>
        ) : (
          <ul className="lt-portable-list" aria-busy={loading}>
            {apps.map((app) => (
              <li key={app.prog_id}>
                <div>
                  <strong>{app.display_name}</strong>
                  <span className="lt-portable-path" title={app.exe_path}>{app.exe_path}</span>
                  {!!app.extensions?.length && (
                    <div className="lt-snap-chips">
                      {app.extensions.map((ext) => (
                        <span key={ext} className="lt-snap-chip"><span className="lt-snap-chip-ext">{ext}</span></span>
                      ))}
                    </div>
                  )}
                </div>
                <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} disabled={submitting || loading}
                  aria-label={tr(`移除 ${app.display_name}，${app.exe_path}`, `Remove ${app.display_name}, ${app.exe_path}`)}
                  onClick={() => setRemoving(app)}>
                  {tr("移除…", "Remove…")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
      {removing && (
        <Modal open title={tr("从打开方式中移除", "Remove from Open with")}
          onClose={() => { if (!submitting) setRemoving(null); }}
          footer={
            <>
              <Button variant="ghost" disabled={submitting} onClick={() => setRemoving(null)}>{tr("取消", "Cancel")}</Button>
              <Button variant="danger" loading={submitting} onClick={() => handleUnregister(removing)}>{tr("移除", "Remove")}</Button>
            </>
          }>
          <div className="lt-portable-remove">
            <strong>{removing.display_name}</strong>
            <span className="lt-portable-path">{removing.exe_path}</span>
          </div>
          <span className="lt-portable-note">
            {tr("程序文件会保留。如果它是默认应用，相关格式可能需要重新选择应用。", "Program files stay on disk. You may need to choose a new default for formats that use this app.")}
          </span>
        </Modal>
      )}
    </>
  );
}
