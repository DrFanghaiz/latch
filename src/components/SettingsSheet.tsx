import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Bell,
  CheckCircle2,
  Download,
  FolderSync,
  HeartPulse,
  PauseCircle,
  PlayCircle,
  Radar,
  RefreshCw,
  RotateCcw,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../api";
import { version as packageVersion } from "../../package.json";
import { useI18n, type LocaleMode } from "../i18n";
import type {
  AppSettings,
  InstallKind,
  StorageInfo,
  SystemEnv,
  UpdateCheckInfo,
  UpdateTaskStatus,
} from "../types";
import type { ThemeMode } from "../App";
import { RELEASE_PAGE_URL } from "../utils/releaseCheck";
import { localizeUpdateError } from "../utils/updateError";
import { Button, SegmentedControl, Sheet, Switch, toast } from "./ui";

interface SettingsSheetProps {
  open: boolean;
  stateVersion: number;
  settings: AppSettings;
  env: SystemEnv | null;
  hasActiveProfile: boolean;
  snoozeSecs: number;
  themeMode: ThemeMode;
  availableUpdate: UpdateCheckInfo | null;
  updateTask: UpdateTaskStatus | null;
  onClose: () => void;
  onThemeModeChange: (mode: ThemeMode) => void;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onSnoozeChange: (minutes: number) => Promise<void>;
  onCheckCompleted: () => void;
  onStorageChanged: () => void;
  onOpenCleanup: () => void;
  onOpenHealth: () => void;
  onUpdateInfoChange: (info: UpdateCheckInfo | null) => void;
  onStartUpdateInstall: (version: string) => Promise<void>;
  onCancelUpdateInstall: () => Promise<void>;
}

function compactOsName(env: SystemEnv | null): string {
  if (!env) return "—";
  const short = env.product_name.replace("Windows ", "Win");
  return `${short} ${env.display_version} · ${env.current_build}`;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function SettingsSheet({
  open,
  stateVersion,
  settings,
  env,
  hasActiveProfile,
  snoozeSecs,
  themeMode,
  availableUpdate,
  updateTask,
  onClose,
  onThemeModeChange,
  onUpdateSettings,
  onSnoozeChange,
  onCheckCompleted,
  onStorageChanged,
  onOpenCleanup,
  onOpenHealth,
  onUpdateInfoChange,
  onStartUpdateInstall,
  onCancelUpdateInstall,
}: SettingsSheetProps) {
  const { tr, localeMode, setLocaleMode } = useI18n();
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [switchingStorage, setSwitchingStorage] = useState(false);
  const [appVersion, setAppVersion] = useState(packageVersion);
  const [updateState, setUpdateState] = useState<
    | { status: "idle" }
    | { status: "checking" }
    | { status: "up_to_date"; latest: string }
    | { status: "available"; info: UpdateCheckInfo }
    | { status: "error"; message: string }
  >(() => (availableUpdate?.has_update ? { status: "available", info: availableUpdate } : { status: "idle" }));
  const [showFullNotes, setShowFullNotes] = useState(false);

  const installing = Boolean(updateTask?.active);
  const progress = updateTask?.progress ?? null;

  useEffect(() => {
    setUpdateState((prev) => {
      if (prev.status === "checking") return prev;
      if (availableUpdate?.has_update) {
        return { status: "available", info: availableUpdate };
      }
      // If parent cleared availableUpdate (e.g., skipped version), also clear stale local panel.
      if (prev.status === "available" && !availableUpdate) {
        return { status: "idle" };
      }
      return prev;
    });
  }, [availableUpdate]);

  useEffect(() => {
    if (!open) {
      setStorage(null);
      return;
    }
    let cancelled = false;
    api.getStorageInfo().then((info) => {
      if (!cancelled) setStorage(info);
    }).catch((err) => {
      if (!cancelled) toast.error(tr("无法读取配置目录，", "Could not read profile folder. ") + String(err));
    });
    api.getAppVersion().then(setAppVersion).catch((err) => {
      console.warn("无法读取桌面端版本，沿用构建版本", err);
    });
    return () => { cancelled = true; };
  }, [open, stateVersion, tr]);

  const storageModeLabel = (mode: StorageInfo["mode"]) => {
    switch (mode) {
      case "portable":
        return { text: tr("便携模式", "Portable"), tone: "accent" as const };
      case "custom":
        return { text: tr("自定义", "Custom"), tone: "accent" as const };
      default:
        return { text: tr("默认目录", "Default"), tone: "neutral" as const };
    }
  };

  const installKindLabel = (kind: InstallKind) => {
    switch (kind) {
      case "nsis":
        return tr("EXE 安装版", "EXE Installer");
      case "msi":
        return tr("MSI 安装版", "MSI Installer");
      default:
        return tr("免安装版", "Portable");
    }
  };

  const manualOnlyText = (info: UpdateCheckInfo): string | null => {
    switch (info.manual_only_code) {
      case "untrusted_url":
        return tr(
          "下载链接未指向官方发布地址，请手动前往发布页下载",
          "Download URL did not match the official release endpoint. Download manually instead."
        );
      case "missing_sha256":
        return tr(
          "发布包缺少 SHA-256 校验值，请手动前往发布页下载",
          "Release asset is missing a SHA-256 checksum. Download manually instead."
        );
      case "dir_not_writable":
        return tr(
          "当前免安装版所在目录没有写入权限，请手动下载替换",
          "The portable app folder is not writable. Download and replace manually."
        );
      case "msi_manual_install":
        return tr(
          "MSI 安装版请前往发布页手动下载安装包升级，以保证 Windows Installer 完整校验",
          "MSI installations update manually from the release page so Windows Installer verifies the package safely."
        );
      case "missing_asset":
        return tr(
          "当前版本未附带匹配的安装文件，请前往发布页手动下载",
          "No matching installer asset was found for this release. Open the release page instead."
        );
      default:
        return info.manual_only_reason;
    }
  };

  const patch = async (partial: Partial<AppSettings>): Promise<boolean> => {
    setSaving(true);
    try {
      await onUpdateSettings({ ...settings, ...partial });
      return true;
    } catch (err) {
      toast.error(tr(`保存失败：${String(err)}`, `Save failed: ${String(err)}`));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleCheckNow = async () => {
    setChecking(true);
    try {
      const res = await api.triggerWatchdogCheckNow();
      onCheckCompleted();
      if (!res.has_active_profile) {
        toast.warning(tr("请先在左上角启用一套配置", "Activate a profile in the top left first"));
      } else if (res.auto_restored_count > 0) {
        const message = tr(
          `已按配置自动改回 ${res.auto_restored_count} 项`,
          `Auto-restored ${res.auto_restored_count} defaults from the profile`
        );
        if (res.abnormal_count > 0) {
          toast.warning(message + tr(`，仍有 ${res.abnormal_count} 项不一致`, `. ${res.abnormal_count} still differ.`));
        } else {
          toast.success(message);
        }
      } else if (res.abnormal_count > 0) {
        toast.warning(
          tr(
            `发现 ${res.abnormal_count} 项与配置不一致`,
            `Detected ${res.abnormal_count} differences from the profile`
          )
        );
      } else {
        toast.success(
          tr(
            `核对完成，${res.matched_count} 项与配置一致`,
            `All ${res.matched_count} rules matched`
          )
        );
      }
    } catch (err) {
      toast.error(tr(`检查失败：${String(err)}`, `Check failed: ${String(err)}`));
    } finally {
      setChecking(false);
    }
  };

  const handlePickSyncDir = async () => {
    const picked = await api.pickFolder(
      tr("选择配置存储目录（如 OneDrive 文件夹）", "Choose profile storage folder (e.g. OneDrive)")
    );
    if (!picked) return;
    setSwitchingStorage(true);
    try {
      const next = await api.setCustomDataDir(picked, true);
      setStorage(next);
      toast.success(tr("已切换配置目录，历史记录保留在原目录", "Folder changed. History remains in the original folder."));
      onStorageChanged();
    } catch (err) {
      toast.error(tr(`切换目录失败：${String(err)}`, `Failed: ${String(err)}`));
    } finally {
      setSwitchingStorage(false);
    }
  };

  const handleResetSyncDir = async () => {
    setSwitchingStorage(true);
    try {
      const next = await api.setCustomDataDir(null, true);
      setStorage(next);
      toast.success(tr("已改用本机默认目录", "Using the default local folder"));
      onStorageChanged();
    } catch (err) {
      toast.error(tr(`无法切换到默认目录，${err}`, `Could not switch to the default folder. ${err}`));
    } finally {
      setSwitchingStorage(false);
    }
  };

  const handlePreviewPopup = async () => {
    try {
      await api.previewAlertPopup();
    } catch (err) {
      toast.error(tr(`打开预览浮窗失败：${String(err)}`, `Preview failed: ${String(err)}`));
    }
  };

  const handleCheckUpdate = async () => {
    if (installing) return;
    setShowFullNotes(false);
    setUpdateState({ status: "checking" });
    try {
      const info = await api.checkForUpdates(false);
      if (!info) {
        setUpdateState({ status: "idle" });
        return;
      }
      if (info.has_update) {
        setUpdateState({ status: "available", info });
        onUpdateInfoChange(info);
      } else {
        setUpdateState({ status: "up_to_date", latest: info.latest_version });
        onUpdateInfoChange(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const friendly = localizeUpdateError(null, msg, tr);
      setUpdateState({
        status: "error",
        message: tr(`检查失败：${friendly}`, `Check failed: ${friendly}`),
      });
    }
  };

  const handleSkipVersion = async (version: string) => {
    if (saving || installing) return;
    const saved = await patch({ skipped_update_version: version });
    if (!saved) return;
    setUpdateState({ status: "idle" });
    onUpdateInfoChange(null);
    toast.info(tr(`已跳过 v${version}，仍可随时手动检查更新`, `Skipped v${version}. You can still check manually anytime.`));
  };

  const handleOpenRelease = async (url: string) => {
    try {
      await api.openReleasePage(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const friendly = localizeUpdateError(null, msg, tr);
      toast.error(tr(`打开下载页失败：${friendly}`, `Failed to open page: ${friendly}`));
    }
  };

  const snoozeMins = Math.ceil(snoozeSecs / 60);
  const checkOnly = !settings.watchdog_enabled || snoozeSecs > 0;
  const modeBadge = storage ? storageModeLabel(storage.mode) : null;
  const updateInfo = updateState.status === "available" ? updateState.info : null;
  const noteLines = updateInfo?.notes ? updateInfo.notes.split("\n").filter((l) => l.trim().length > 0) : [];
  const hasMoreNotes = noteLines.length > 4;
  const manualHint = updateInfo ? manualOnlyText(updateInfo) : null;
  // Strictly bind task progress to the matching release version (never cross-display across versions).
  const progressMatchesCurrent = Boolean(
    progress &&
      updateInfo &&
      updateTask?.latest_version &&
      updateTask.latest_version === updateInfo.latest_version
  );
  const visibleProgress = progressMatchesCurrent ? progress : null;
  const showStandaloneActiveTask = Boolean(
    installing &&
      progress &&
      (!updateInfo || updateTask?.latest_version !== updateInfo.latest_version)
  );
  const canCancelStandalone = Boolean(showStandaloneActiveTask && progress?.stage === "downloading");
  const canCancelNow = Boolean(installing && progressMatchesCurrent && visibleProgress?.stage === "downloading");
  const formatProgressError = (code?: string | null, raw?: string | null) =>
    localizeUpdateError(code, raw, tr);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={
        <>
          <Settings size={16} color="var(--text-secondary)" />
          <span>{tr("设置", "Settings")}</span>
        </>
      }
      footer={
        <>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Latch v{appVersion}
          </span>
          <Button
            size="sm"
            variant="secondary"
            icon={<Radar size={13} />}
            loading={checking}
            onClick={handleCheckNow}
            title={!hasActiveProfile
              ? tr("请先启用配置", "Activate a profile first")
              : checkOnly
              ? tr("仅比较当前默认应用和配置，不做更改", "Compare defaults with your profile without making changes")
              : tr("会执行当前配置的规则，包括自动改回", "Runs the active rules, including auto-restore")}
          >
            {checkOnly ? tr("仅核对默认应用", "Check only") : tr("检查并按规则处理", "Check and apply rules")}
          </Button>
        </>
      }
    >
      <div>
        <div className="das-section-label">{tr("外观", "Appearance")}</div>
        <div className="das-card">
          <div className="das-setting-row">
            <span className="das-setting-title">{tr("主题", "Theme")}</span>
            <SegmentedControl<ThemeMode>
              value={themeMode}
              ariaLabel={tr("主题", "Theme")}
              onChange={onThemeModeChange}
              options={[
                { value: "system", label: tr("跟随系统", "System") },
                { value: "light", label: tr("浅色", "Light") },
                { value: "dark", label: tr("深色", "Dark") },
              ]}
            />
          </div>

          <div className="das-setting-row">
            <span className="das-setting-title">{tr("语言", "Language")}</span>
            <SegmentedControl<LocaleMode>
              value={localeMode}
              ariaLabel={tr("语言", "Language")}
              onChange={setLocaleMode}
              options={[
                { value: "system", label: tr("跟随系统", "System") },
                { value: "zh", label: "中文" },
                { value: "en", label: "EN" },
              ]}
            />
          </div>
        </div>
      </div>

      <div>
        <div className="das-section-label">{tr("保护与通知", "Protection & alerts")}</div>
        <div className="das-card">
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("后台保护", "Background protection")}</span>
              <span className="das-setting-sub">
                {!hasActiveProfile
                  ? tr("启用配置后才会生效", "Activate a profile to start protection")
                  : settings.watchdog_enabled
                  ? tr("按配置记录差异、提醒或自动改回默认应用", "Log, notify or restore defaults according to your profile")
                  : tr("已关闭，不会自动记录、提醒或改回", "Off. No automatic logging, alerts or changes.")}
              </span>
            </div>
            <Switch
              disabled={saving}
              checked={settings.watchdog_enabled}
              onChange={(v) => { void patch({ watchdog_enabled: v }); }}
              ariaLabel={tr("后台保护", "Background protection")}
            />
          </div>

          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("右下角快捷提醒", "Quick alerts")}</span>
              <span className="das-setting-sub">
                {tr("关闭后仍可能收到 Windows 通知", "Windows notifications may still appear when off")}
              </span>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <Button
                size="sm"
                variant="ghost"
                icon={<Bell size={12} />}
                onClick={handlePreviewPopup}
                title={tr("预览提醒，操作不会更改默认应用或配置", "Preview only. Actions do not change defaults or profiles.")}
              >
                {tr("预览", "Preview")}
              </Button>
              <Switch
                disabled={saving}
                checked={settings.popup_alert_enabled}
                onChange={(v) => { void patch({ popup_alert_enabled: v }); }}
                ariaLabel={tr("右下角快捷提醒", "Quick alerts")}
              />
            </div>
          </div>

          {hasActiveProfile && settings.watchdog_enabled && (
            <div className="das-setting-row">
              <div className="das-setting-text">
                <span className="das-setting-title">{tr("临时暂停保护", "Pause protection")}</span>
                <span className="das-setting-sub">
                  {snoozeSecs > 0
                    ? tr(`暂停中（约剩 ${snoozeMins} 分钟）`, `Snoozed (${snoozeMins}m left)`)
                    : tr("暂停期间不自动记录、提醒或改回", "Pause automatic logging, alerts and changes")}
                </span>
              </div>
              {snoozeSecs > 0 ? (
                <Button
                  size="sm"
                  variant="soft"
                  icon={<PlayCircle size={13} />}
                  onClick={() => onSnoozeChange(0)}
                >
                  {tr("结束暂停", "End pause")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<PauseCircle size={13} />}
                  onClick={() => onSnoozeChange(15)}
                >
                  {tr("暂停 15 分钟", "Pause 15m")}
                </Button>
              )}
            </div>
          )}

          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("关闭窗口后留在托盘", "Close to tray")}</span>
              <span className="das-setting-sub">
                {settings.close_to_tray
                  ? tr("如需退出，请右键点击托盘图标", "Right-click the tray icon to quit Latch")
                  : tr("关闭窗口时退出 Latch", "Closing the window quits Latch")}
              </span>
            </div>
            <Switch
              disabled={saving}
              checked={settings.close_to_tray}
              onChange={(v) => { void patch({ close_to_tray: v }); }}
              ariaLabel={tr("关闭窗口后留在托盘", "Close to tray")}
            />
          </div>

          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("登录时启动", "Start at sign-in")}</span>
              <span className="das-setting-sub">
                {tr("启动后显示托盘图标，不打开主窗口", "Start in the system tray without opening a window")}
              </span>
            </div>
            <Switch
              disabled={saving}
              checked={settings.autostart_enabled}
              onChange={(v) => { void patch({ autostart_enabled: v }); }}
              ariaLabel={tr("登录时启动", "Start at sign-in")}
            />
          </div>
        </div>
      </div>

      <div>
        <div className="das-section-label">{tr("数据与维护", "Storage & Maintenance")}</div>
        <div className="lt-panel-card">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="das-setting-title">{tr("配置目录", "Profile folder")}</span>
              {modeBadge && (
                <span className={`das-pill ${modeBadge.tone}`}>{modeBadge.text}</span>
              )}
            </div>
            {storage && storage.mode !== "portable" && (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                {storage?.mode === "custom" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={switchingStorage}
                    icon={<RotateCcw size={12} />}
                    onClick={handleResetSyncDir}
                  >
                    {tr("改用默认目录", "Use default folder")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  loading={switchingStorage}
                  icon={<FolderSync size={13} />}
                  onClick={handlePickSyncDir}
                >
                  {tr("更改目录", "Change")}
                </Button>
              </div>
            )}
          </div>

          <div className="lt-path-well" title={storage?.active_dir ?? ""}>
            {storage?.active_dir ?? "—"}
          </div>

          <span className="das-setting-sub">
            {storage?.mode === "portable"
              ? tr("已检测到程序旁 data 文件夹，当前为便携模式", "Portable mode active via local data/ folder")
              : tr(
                  "切换时沿用新目录已有设置，只复制缺少的配置。历史和备份留在原目录。",
                  "Keeps existing settings in the new folder and copies only missing profiles. History and backups stay in the original folder."
                )}
          </span>
        </div>

        <div className="das-card" style={{ marginTop: 10 }}>
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("配置健康检查", "Config health check")}</span>
              <span className="das-setting-sub">
                {tr("扫描损坏文件、缺失应用、便携路径和同步冲突", "Scan corrupted files, missing apps, portable paths and sync conflicts")}
              </span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              icon={<HeartPulse size={12} />}
              onClick={() => {
                onClose();
                onOpenHealth();
              }}
            >
              {tr("检查", "Inspect")}
            </Button>
          </div>

          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("清理失效的打开方式", "Clean up Open with entries")}</span>
              <span className="das-setting-sub">
                {tr("先扫描，确认后再备份并清理", "Scan first. Confirm to back up and remove entries.")}
              </span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              icon={<Sparkles size={12} />}
              onClick={() => {
                onClose();
                onOpenCleanup();
              }}
            >
              {tr("扫描", "Scan")}
            </Button>
          </div>
        </div>
      </div>

      <div>
        <div className="das-section-label">{tr("关于与更新", "About & Updates")}</div>
        <div className="das-card">
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("自动检查更新", "Automatic update checks")}</span>
              <span className="das-setting-sub">
                {tr(
                  "默认关闭；开启后在打开或切回主窗口时每 24 小时最多检查一次",
                  "Off by default. Checks at most once every 24h when opening or focusing Latch."
                )}
              </span>
            </div>
            <Switch
              disabled={saving}
              checked={Boolean(settings.auto_check_updates)}
              onChange={(v) => { void patch({ auto_check_updates: v }); }}
              ariaLabel={tr("自动检查更新", "Automatic update checks")}
            />
          </div>

          <div className="das-setting-row">
            <div className="das-setting-text">
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span className="das-setting-title">Latch</span>
                <span className="das-pill neutral das-mono das-tabular">v{appVersion}</span>
              </div>
              <span className="das-setting-sub">
                {updateState.status === "up_to_date"
                  ? tr(`已是最新（v${updateState.latest}）`, `Up to date (v${updateState.latest})`)
                  : updateState.status === "available"
                    ? tr(`发现新版本 v${updateState.info.latest_version}`, `New version v${updateState.info.latest_version}`)
                    : updateState.status === "error"
                      ? updateState.message
                      : tr("仅在开启自动检查或点击时查询 GitHub", "Connects to GitHub only when checking updates")}
              </span>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {updateState.status === "up_to_date" && (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 12,
                    color: "var(--ok)",
                    marginRight: 2,
                  }}
                >
                  <CheckCircle2 size={13} />
                  <span>{tr("最新", "Latest")}</span>
                </span>
              )}
              {updateState.status === "error" && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<ArrowUpRight size={12} />}
                  onClick={() => handleOpenRelease(RELEASE_PAGE_URL)}
                >
                  {tr("打开下载页", "Releases")}
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={installing}
                loading={updateState.status === "checking"}
                icon={<RefreshCw size={12} />}
                onClick={handleCheckUpdate}
                title={`GitHub Releases (${RELEASE_PAGE_URL})`}
              >
                {tr("检查更新", "Check")}
              </Button>
            </div>
          </div>

          {showStandaloneActiveTask && progress && (
            <div className="lt-update-panel">
              <div className="lt-update-head">
                <div className="lt-update-meta">
                  <span className="das-setting-title das-mono das-tabular">
                    {updateTask?.latest_version ? `v${updateTask.latest_version}` : tr("正在更新", "Updating")}
                  </span>
                </div>
              </div>
              <div className="lt-update-progress-wrap" aria-live="polite">
                <div className="lt-update-progress-row">
                  <span>
                    {progress.stage === "verifying"
                      ? tr("正在校验文件完整性 (SHA-256)…", "Verifying SHA-256 checksum…")
                      : progress.stage === "installing"
                        ? tr("校验通过，正在启动更新…", "Verified. Starting update…")
                        : tr(
                            `正在下载 ${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`,
                            `Downloading ${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`
                          )}
                  </span>
                  {progress.stage === "downloading" && (
                    <span className="das-mono das-tabular">{progress.percent}%</span>
                  )}
                </div>
                <div className="lt-update-progress-track">
                  <div
                    className="lt-update-progress-fill"
                    style={{
                      width: `${progress.stage === "verifying" || progress.stage === "installing" ? 100 : progress.percent}%`,
                    }}
                  />
                </div>
              </div>
              <div className="lt-update-actions">
                {canCancelStandalone ? (
                  <Button size="sm" variant="secondary" icon={<X size={13} />} onClick={onCancelUpdateInstall}>
                    {tr("取消下载", "Cancel")}
                  </Button>
                ) : (
                  <Button size="sm" variant="primary" loading disabled>
                    {progress.stage === "installing"
                      ? tr("正在启动更新…", "Starting update…")
                      : tr("正在校验…", "Verifying…")}
                  </Button>
                )}
              </div>
            </div>
          )}

          {updateInfo && (
            <div className="lt-update-panel">
              <div className="lt-update-head">
                <div className="lt-update-meta">
                  <span className="das-setting-title das-mono das-tabular">
                    v{updateInfo.latest_version}
                  </span>
                  <span className="das-pill accent">
                    {installKindLabel(updateInfo.install_kind)}
                  </span>
                  {updateInfo.asset && updateInfo.asset.size > 0 && (
                    <span className="das-mono das-tabular lt-update-size">
                      {formatBytes(updateInfo.asset.size)}
                    </span>
                  )}
                </div>
                {settings.skipped_update_version !== updateInfo.latest_version && !installing && (
                  <button
                    type="button"
                    className="lt-link-toggle"
                    disabled={saving}
                    onClick={() => handleSkipVersion(updateInfo.latest_version)}
                  >
                    {tr("跳过此版本", "Skip version")}
                  </button>
                )}
              </div>

              {noteLines.length > 0 && (
                <div className="lt-update-notes">
                  {(showFullNotes ? noteLines : noteLines.slice(0, 4)).map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                  {hasMoreNotes && (
                    <button
                      type="button"
                      className="lt-link-toggle"
                      style={{ marginTop: 4 }}
                      onClick={() => setShowFullNotes((v) => !v)}
                    >
                      {showFullNotes ? tr("收起更新说明", "Show less") : tr("展开全部更新说明", "Show full notes")}
                    </button>
                  )}
                </div>
              )}

              {manualHint && <div className="lt-review-note">{manualHint}</div>}

              {visibleProgress && (installing || visibleProgress.stage === "error" || visibleProgress.stage === "cancelled") && (
                <div className="lt-update-progress-wrap" aria-live="polite">
                  <div className="lt-update-progress-row">
                    <span>
                      {visibleProgress.stage === "verifying"
                        ? tr("正在校验文件完整性 (SHA-256)…", "Verifying SHA-256 checksum…")
                        : visibleProgress.stage === "installing"
                          ? tr("校验通过，正在启动更新…", "Verified. Starting update…")
                          : visibleProgress.stage === "cancelled"
                            ? tr("已取消下载", "Download cancelled")
                            : visibleProgress.stage === "error"
                              ? formatProgressError(visibleProgress.error_code, visibleProgress.message)
                              : tr(
                                  `正在下载 ${formatBytes(visibleProgress.downloaded)} / ${formatBytes(visibleProgress.total)}`,
                                  `Downloading ${formatBytes(visibleProgress.downloaded)} / ${formatBytes(visibleProgress.total)}`
                                )}
                    </span>
                    {visibleProgress.stage === "downloading" && (
                      <span className="das-mono das-tabular">{visibleProgress.percent}%</span>
                    )}
                  </div>
                  {(visibleProgress.stage === "downloading" || visibleProgress.stage === "verifying" || visibleProgress.stage === "installing") && (
                    <div className="lt-update-progress-track">
                      <div
                        className="lt-update-progress-fill"
                        style={{
                          width: `${visibleProgress.stage === "verifying" || visibleProgress.stage === "installing" ? 100 : visibleProgress.percent}%`,
                        }}
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="lt-update-actions">
                {updateInfo.can_auto_install && updateInfo.asset ? (
                  canCancelNow ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<X size={13} />}
                      onClick={onCancelUpdateInstall}
                    >
                      {tr("取消下载", "Cancel")}
                    </Button>
                  ) : installing && progressMatchesCurrent ? (
                    <Button size="sm" variant="primary" loading disabled>
                      {visibleProgress?.stage === "installing"
                        ? tr("正在启动更新…", "Starting update…")
                        : tr("正在校验…", "Verifying…")}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={installing}
                      icon={<Download size={13} />}
                      onClick={() => onStartUpdateInstall(updateInfo.latest_version)}
                    >
                      {tr("下载并更新", "Download & update")}
                    </Button>
                  )
                ) : null}
                <Button
                  size="sm"
                  variant={updateInfo.can_auto_install ? "ghost" : "soft"}
                  icon={<ArrowUpRight size={13} />}
                  disabled={installing}
                  onClick={() => handleOpenRelease(updateInfo.html_url)}
                >
                  {updateInfo.can_auto_install
                    ? tr("手动下载", "Manual download")
                    : tr("前往下载", "Open release page")}
                </Button>
              </div>
            </div>
          )}

          <div className="lt-env-grid">
            <div className="lt-env-cell">
              <span className="lt-env-label">{tr("系统", "OS")}</span>
              <span
                className="lt-env-val das-mono das-tabular"
                title={
                  env
                    ? `${env.product_name} ${env.display_version} (${env.current_build}${
                        env.ubr ? `.${env.ubr}` : ""
                      })`
                    : ""
                }
              >
                {compactOsName(env)}
              </span>
            </div>
            <div className="lt-env-cell">
              <span className="lt-env-label">{tr("文件关联版本", "Association version")}</span>
              <span className="lt-env-val das-mono">
                {env?.hash_version != null ? `V${env.hash_version}` : "—"}
              </span>
            </div>
            <div className="lt-env-cell">
              <span className="lt-env-label">{tr("Windows 保护", "Windows protection")}</span>
              <span className="lt-env-val">
                {!env ? "—" : env.ucpd.running ? tr("已启用", "Active") : tr("未启用", "Off")}
              </span>
            </div>
          </div>
        </div>
      </div>
    </Sheet>
  );
}
