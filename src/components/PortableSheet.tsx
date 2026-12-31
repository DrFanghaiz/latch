import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, FolderOpen, FolderPlus, Plus, Trash2, Upload } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { CustomAppInfo } from "../types";
import { Button, ConfirmPopover, Sheet, Switch, toast } from "./ui";

interface PortableSheetProps {
  open: boolean;
  prefillExtension: string | null;
  prefillExePath: string | null;
  activeProfileId: string | null;
  onClose: () => void;
  onConsumedPrefill: () => void;
  onChanged: () => void;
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
    try {
      const list = await api.listCustomApps();
      setApps(list);
    } catch (err) {
      toast.error(tr(`无法读取便携软件，${err}`, `Could not load portable apps. ${err}`));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadApps();
    }
  }, [open]);

  useEffect(() => {
    if (open && (prefillExtension || prefillExePath)) {
      if (prefillExtension) {
        setExtText(prefillExtension);
        setApplyTargetExt(prefillExtension);
        setApplyImmediately(true);
      }
      if (prefillExePath) {
        setExePath(prefillExePath);
        const base = prefillExePath.split(/[\\/]/).pop() ?? "";
        setDisplayName(base.replace(/\.exe$/i, ""));
      }
      setAdding(true);
      onConsumedPrefill();
    }
  }, [open, prefillExtension, prefillExePath, onConsumedPrefill]);

  const handleBrowseExe = async () => {
    const picked = await api.pickFile(tr("选择应用程序（.exe）", "Choose an app (.exe)"), ["exe"]);
    if (!picked) return;
    setExePath(picked);
    if (!displayName.trim()) {
      const base = picked.split(/[\\/]/).pop() ?? "";
      setDisplayName(base.replace(/\.exe$/i, ""));
    }
  };

  const extensions = extText
    .split(/[\s,;，；]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith(".") ? s.toLowerCase() : `.${s.toLowerCase()}`));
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

      setAdding(false);
      setExePath("");
      setDisplayName("");
      setExtText("");
      setShowAdvancedArgs(false);
      setApplyTargetExt(null);
      await loadApps();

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
    try {
      await api.unregisterCustomApp(app.prog_id, app.extensions ?? []);
      toast.success(tr(`已从打开方式列表移除「${app.display_name}」`, `Removed ${app.display_name} from Open with`));
      await loadApps();
      onChanged();
    } catch (err) {
      toast.error(tr(`移除失败，${err}`, `Could not remove app. ${err}`));
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={
        <>
          <FolderPlus size={16} color="var(--text-secondary)" />
          <span>{tr("便携软件", "Portable Apps")}</span>
        </>
      }
      footer={
        adding ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => setAdding(false)}>
              {tr("取消", "Cancel")}
            </Button>
            <Button variant="primary" size="sm" loading={submitting} onClick={handleRegister}>
              {targetToApply
                ? tr(`添加并设为 ${targetToApply} 默认应用`, `Add as default for ${targetToApply}`)
                : tr("加入打开方式列表", "Add to Open with")}
            </Button>
          </>
        ) : (
          <>
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
              {tr("仅当前用户可用，无需管理员权限", "Current user only · No admin needed")}
            </span>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={13} />}
              onClick={() => {
                setApplyTargetExt(null);
                setAdding(true);
              }}
            >
              {tr("添加本地 .exe", "Add local .exe")}
            </Button>
          </>
        )
      }
    >
      {adding && (
        <div>
          <div className="das-section-label">{tr("添加便携软件", "Add a portable app")}</div>
          <div className="lt-panel-card">
            <div className="das-field">
              <label className="das-field-label" htmlFor="lt-portable-exe">
                {tr("程序路径 (.exe)", "Executable (.exe)")}
              </label>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  id="lt-portable-exe"
                  className="das-input das-mono"
                  value={exePath}
                  onChange={(e) => setExePath(e.target.value)}
                  placeholder="D:\Tools\SumatraPDF\SumatraPDF.exe"
                  style={{ flex: 1, fontSize: 12 }}
                />
                <Button variant="secondary" icon={<FolderOpen size={14} />} onClick={handleBrowseExe}>
                  {tr("浏览", "Browse")}
                </Button>
              </div>
            </div>

            <div className="lt-form-grid-2">
              <div className="das-field">
                <label className="das-field-label" htmlFor="lt-portable-name">
                  {tr("显示名称", "Display name")}
                </label>
                <input
                  id="lt-portable-name"
                  className="das-input"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="SumatraPDF"
                />
              </div>

              <div className="das-field">
                <label className="das-field-label" htmlFor="lt-portable-exts">
                  {tr("可打开的格式", "Supported formats")}
                </label>
                <input
                  id="lt-portable-exts"
                  className="das-input das-mono"
                  value={extText}
                  onChange={(e) => setExtText(e.target.value)}
                  placeholder=".pdf, .epub"
                  style={{ fontSize: 12 }}
                />
              </div>
            </div>

            <button
              type="button"
              className="lt-link-toggle"
              onClick={() => setShowAdvancedArgs((v) => !v)}
            >
              {showAdvancedArgs ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              <span>{tr('启动参数（默认 "%1"）', 'Arguments (default "%1")')}</span>
            </button>

            {showAdvancedArgs && (
              <div className="das-field">
                <input
                  id="lt-portable-args"
                  className="das-input das-mono"
                  value={argsTemplate}
                  onChange={(e) => setArgsTemplate(e.target.value)}
                  placeholder='"%1"'
                  style={{ fontSize: 12 }}
                />
              </div>
            )}

            {applyTargetExt && (
              <label className="lt-inline-switch" style={{ justifyContent: "space-between" }}>
                <span>{tr(`设为 ${applyTargetExt} 的默认应用`, `Set as default for ${applyTargetExt}`)}</span>
                <Switch
                  checked={Boolean(targetToApply)}
                  disabled={!includesTarget}
                  onChange={setApplyImmediately}
                  ariaLabel={tr(`设为 ${applyTargetExt} 的默认应用`, `Set as default for ${applyTargetExt}`)}
                />
              </label>
            )}
            {applyTargetExt && !includesTarget ? (
              <span className="lt-review-note">{tr(`在上方格式中添加 ${applyTargetExt} 后，才能设为默认应用。`, `Include ${applyTargetExt} above to set its default app.`)}</span>
            ) : targetToApply && activeProfileId ? (
              <span className="lt-review-note">{tr("设为默认应用后也会更新当前配置。", "Setting this default also updates the active profile.")}</span>
            ) : null}
          </div>
        </div>
      )}

      {!adding && (
        <div className="lt-drop-hint">
          <Upload size={13} style={{ flexShrink: 0 }} />
          <span>
            {tr("拖入 .exe 到主窗口可自动填好路径", "Drop any .exe onto the main window to prefill")}
          </span>
        </div>
      )}

      {loading && apps.length === 0 ? (
        <div className="das-card">
          <div className="das-skeleton-row">
            <div className="das-skel" style={{ width: 120, height: 14 }} />
            <div className="das-skel" style={{ width: "45%", height: 12 }} />
          </div>
        </div>
      ) : apps.length === 0 && !adding ? (
        <div className="das-card">
          <div className="das-empty">
            <div className="das-empty-icon">
              <FolderPlus size={18} />
            </div>
            <div className="das-empty-title">{tr("暂无便携软件", "No portable apps")}</div>
            <div className="das-empty-desc">
              {tr("添加 .exe 文件，选择希望用它打开的格式。", "Add an .exe and choose which formats it opens.")}
            </div>
          </div>
        </div>
      ) : apps.length > 0 ? (
        <div>
          <div className="lt-audit-section-head">
            <span className="das-section-label" style={{ marginBottom: 0 }}>
              {tr("已添加的便携软件", "Added portable apps")}
            </span>
            <span className="lt-count-quiet">{tr(`${apps.length} 个`, `${apps.length}`)}</span>
          </div>
          <div className="das-card">
            {apps.map((app) => (
              <div key={app.prog_id} className="lt-sheet-row">
                <div className="das-app-info" style={{ gap: 4, flex: 1 }}>
                  <span className="das-app-name">{app.display_name}</span>
                  <span className="das-app-sub das-mono" title={app.exe_path}>
                    {app.exe_path}
                  </span>
                  {app.extensions && app.extensions.length > 0 && (
                    <div className="lt-snap-chips">
                      {app.extensions.map((ext) => (
                        <span key={ext} className="lt-snap-chip">
                          <span className="lt-snap-chip-ext">{ext}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <ConfirmPopover
                  message={tr(`从打开方式列表移除「${app.display_name}」？程序文件会保留，相关格式可能需要重选默认应用。`, `Remove “${app.display_name}” from Open with? Program files stay. You may need to choose a new default.`)}
                  confirmLabel={tr("移除", "Remove")}
                  onConfirm={() => handleUnregister(app)}
                >
                  <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} aria-label={tr(`移除 ${app.display_name}`, `Remove ${app.display_name}`)} />
                </ConfirmPopover>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
