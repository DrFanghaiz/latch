import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Bell,
  Download,
  RefreshCw,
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
import type { GlassMode, ThemeMode } from "../App";
import { RELEASE_PAGE_URL } from "../utils/releaseCheck";
import { localizeUpdateError } from "../utils/updateError";
import { Button, SegmentedControl, Sheet, SheetTabs, Switch, toast } from "./ui";
import { BrandMark } from "./BrandMark";
import "./SettingsSheet.css";

type SettingsTab = "general" | "protection" | "storage" | "updates";

interface SettingsSheetProps {
  open: boolean;
  stateVersion: number;
  settings: AppSettings;
  env: SystemEnv | null;
  hasActiveProfile: boolean;
  snoozeSecs: number;
  themeMode: ThemeMode;
  glass: GlassMode;
  onGlassChange: (value: GlassMode) => void;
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
  glass,
  onGlassChange,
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
        return tr("便携模式", "Portable");
      case "custom":
        return tr("自定义", "Custom");
      default:
        return tr("默认目录", "Default");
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
        return tr("无法确认下载来源，请从官方发布页下载", "Unverified download link. Download from the official release page.");
      case "missing_sha256":
        return tr("缺少 SHA-256 校验值，请手动下载", "No SHA-256 checksum. Download manually.");
      case "dir_not_writable":
        return tr("无法写入程序目录，请手动下载替换", "The app folder is read-only. Download and replace manually.");
      case "msi_manual_install":
        return tr("MSI 版本请手动下载安装", "Download and install the MSI manually.");
      case "missing_asset":
        return tr("未找到匹配的安装文件，请在发布页选择", "No matching installer. Choose a download on Releases.");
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
        toast.warning(tr("请先启用配置", "Activate a profile first"));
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
  const updateInfo = updateState.status === "available" ? updateState.info : null;
  // A restored task may belong to a different release. Never pair it with unrelated release notes.
  const matchesTask = Boolean(updateInfo && updateTask?.latest_version === updateInfo.latest_version);
  const release = installing && !matchesTask ? null : updateInfo;
  const showResult = matchesTask && (progress?.stage === "error" || progress?.stage === "cancelled");
  const visibleProgress = installing || showResult ? progress : null;
  const noteLines = release?.notes.split("\n").filter((line) => line.trim()) ?? [];
  const manualHint = release ? manualOnlyText(release) : null;
  const showUpdate = installing || Boolean(
    availableUpdate?.has_update && availableUpdate.latest_version !== settings.skipped_update_version
  );
  const [tab, setTab] = useState<SettingsTab>("general");
  const wasOpen = useRef(false);
  useEffect(() => {
    // Open directly on an announced release, but never move someone mid-edit.
    if (open && !wasOpen.current && showUpdate) setTab("updates");
    wasOpen.current = open;
  }, [open, showUpdate]);

  return (
    <Sheet
      open={open}
      wide
      className="lt-settings"
      onClose={onClose}
      title={tr("设置", "Settings")}
      sectionKey={tab}
      toolbar={
        <SheetTabs<SettingsTab>
          value={tab}
          ariaLabel={tr("设置分类", "Settings sections")}
          onChange={setTab}
          options={[
            { value: "general", label: tr("常规", "General") },
            { value: "protection", label: tr("保护与通知", "Protection & alerts") },
            { value: "storage", label: tr("数据与维护", "Storage & tools") },
            { value: "updates", label: tr("更新", "Updates") },
          ]}
        />
      }
    >
      {tab === "general" && (
        <>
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
            <span className="das-setting-title">{tr("界面材质", "Appearance")}</span>
            <SegmentedControl<GlassMode> value={glass} onChange={onGlassChange}
              ariaLabel={tr("界面材质", "Appearance")}
              options={[
                { value: "system", label: tr("跟随系统", "System") },
                { value: "glass", label: tr("玻璃", "Glass") },
                { value: "solid", label: tr("纯色", "Solid") },
              ]} />
          </div>
          <div className="das-setting-row">
            <span className="das-setting-title">{tr("语言", "Language")}</span>
            <SegmentedControl<LocaleMode>
              value={localeMode}
              ariaLabel={tr("语言", "Language")}
              onChange={setLocaleMode}
              options={[
                { value: "system", label: tr("跟随系统", "System") },
                { value: "zh", label: "简体中文" },
                { value: "en", label: "English" },
              ]}
            />
          </div>
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("登录时启动", "Start at sign-in")}</span>
              <span className="das-setting-sub">{tr("启动后仅显示托盘图标", "Start in the system tray")}</span>
            </div>
            <Switch
              disabled={saving}
              checked={settings.autostart_enabled}
              onChange={(v) => { void patch({ autostart_enabled: v }); }}
              ariaLabel={tr("登录时启动", "Start at sign-in")}
            />
          </div>
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("关闭窗口后留在托盘", "Close to tray")}</span>
              <span className="das-setting-sub">
                {settings.close_to_tray
                  ? tr("右键点击托盘图标可退出", "Right-click the tray icon to quit")
                  : tr("关闭窗口即退出 Latch", "Closing the window quits Latch")}
              </span>
            </div>
            <Switch
              disabled={saving}
              checked={settings.close_to_tray}
              onChange={(v) => { void patch({ close_to_tray: v }); }}
              ariaLabel={tr("关闭窗口后留在托盘", "Close to tray")}
            />
          </div>
        </>
      )}

      {tab === "protection" && (
        <>
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("后台保护", "Background protection")}</span>
              <span className="das-setting-sub">
                {!hasActiveProfile
                  ? tr("启用配置后生效", "Applies once a profile is active")
                  : settings.watchdog_enabled
                  ? tr("按配置记录变化、提醒或自动改回", "Log, notify or restore as set in your profile")
                  : tr("已停止自动记录、提醒和改回", "Automatic logging, alerts and restores are off")}
              </span>
            </div>
            <Switch
              disabled={saving}
              checked={settings.watchdog_enabled}
              onChange={(v) => { void patch({ watchdog_enabled: v }); }}
              ariaLabel={tr("后台保护", "Background protection")}
            />
          </div>
          {hasActiveProfile && settings.watchdog_enabled && (
            <div className="das-setting-row">
              <div className="das-setting-text">
                <span className="das-setting-title">
                  {snoozeSecs > 0
                    ? tr(`保护已暂停，剩余 ${snoozeMins} 分钟`, `Paused · ${snoozeMins} min left`)
                    : tr("暂停全部保护", "Pause protection")}
                </span>
                <span className="das-setting-sub">
                  {tr("暂停期间不自动记录、提醒或改回", "Pauses automatic logging, alerts and restores")}
                </span>
              </div>
              <Button size="sm" variant={snoozeSecs > 0 ? "soft" : "secondary"}
                onClick={() => onSnoozeChange(snoozeSecs > 0 ? 0 : 15)}>
                {snoozeSecs > 0 ? tr("结束暂停", "End pause") : tr("暂停 15 分钟", "Pause 15 min")}
              </Button>
            </div>
          )}
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("右下角快捷提醒", "Quick alerts")}</span>
              <span className="das-setting-sub">
                {tr("关闭后仍可能收到 Windows 通知", "Windows notifications may still appear when off")}
              </span>
            </div>
            <div className="lt-settings-tools">
              <Button size="sm" variant="ghost" icon={<Bell size={13} />} onClick={handlePreviewPopup}
                title={tr("预览不会更改默认应用或配置", "Preview only. Your defaults and profile stay unchanged.")}>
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
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("立即检查", "Check now")}</span>
              <span className="das-setting-sub" id="lt-check-consequence">
                {!hasActiveProfile
                  ? tr("请先启用配置", "Activate a profile first")
                  : checkOnly
                  ? tr("仅对比当前配置，不更改默认应用", "Compare with the profile without changing defaults")
                  : tr("「自动改回」规则会更改默认应用", "Auto-restore rules may change your default apps")}
              </span>
            </div>
            <Button size="sm" variant="secondary" disabled={!hasActiveProfile} loading={checking}
              aria-describedby="lt-check-consequence" onClick={handleCheckNow}>
              {checkOnly ? tr("仅核对默认应用", "Check only") : tr("按规则检查", "Check and apply rules")}
            </Button>
          </div>
        </>
      )}

      {tab === "storage" && (
        <>
          <div className="lt-settings-directory">
            <div className="lt-settings-folder-head">
              <span className="das-setting-title">{tr("配置目录", "Profile folder")}</span>
              {storage && <span className="das-setting-sub">{storageModeLabel(storage.mode)}</span>}
              {storage && storage.mode !== "portable" && (
                <div className="lt-settings-tools">
                  {storage.mode === "custom" && (
                    <Button size="sm" variant="ghost" disabled={switchingStorage} onClick={handleResetSyncDir}>
                      {tr("改用默认目录", "Use default folder")}
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" loading={switchingStorage} onClick={handlePickSyncDir}>
                    {tr("更改目录…", "Change folder…")}
                  </Button>
                </div>
              )}
            </div>
            <div className="lt-path-well" title={storage?.active_dir ?? ""}>{storage?.active_dir ?? "—"}</div>
            {storage && (
              <span className="das-setting-sub">
                {storage.mode === "portable"
                  ? tr("配置保存在程序旁的 data 文件夹", "Profiles are stored in the data folder next to Latch")
                  : tr(
                      "沿用新目录的设置，只复制缺少的配置。历史和备份留在原目录。",
                      "Keeps the new folder’s settings and copies only missing profiles. History and backups stay in the original folder."
                    )}
              </span>
            )}
          </div>
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("配置健康检查", "Profile health")}</span>
              <span className="das-setting-sub">
                {tr("查找损坏文件、缺失应用、失效路径和同步冲突", "Find damaged files, missing apps, broken paths and sync conflicts")}
              </span>
            </div>
            <Button size="sm" variant="secondary" onClick={() => {
              onClose();
              onOpenHealth();
            }}>
              {tr("检查", "Inspect")}
            </Button>
          </div>
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("清理失效的打开方式", "Clean up “Open with”")}</span>
              <span className="das-setting-sub">
                {tr("确认后先备份，再清理", "Confirm to back up and remove invalid entries")}
              </span>
            </div>
            <Button size="sm" variant="secondary" onClick={() => {
              onClose();
              onOpenCleanup();
            }}>
              {tr("扫描", "Scan")}
            </Button>
          </div>
        </>
      )}

      {tab === "updates" && (
        <>
          <div className="das-setting-row">
            <div className="das-app">
              <BrandMark size={36} />
              <div className="das-setting-text">
                <strong className="lt-settings-version das-tabular">Latch v{appVersion}</strong>
                <span className="das-setting-sub" role="status">
                  {updateState.status === "checking"
                    ? tr("正在检查更新…", "Checking for updates…")
                    : updateState.status === "up_to_date"
                    ? tr(`已是最新版本（v${updateState.latest}）`, `Up to date (v${updateState.latest})`)
                    : updateState.status === "error"
                    ? updateState.message
                    : tr("通过 GitHub 获取更新", "Updates from GitHub")}
                </span>
              </div>
            </div>
            <div className="lt-settings-tools">
              {updateState.status === "error" && (
                <Button size="sm" variant="ghost" onClick={() => handleOpenRelease(RELEASE_PAGE_URL)}>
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
                title={RELEASE_PAGE_URL}
              >
                {tr("检查更新", "Check for updates")}
              </Button>
            </div>
          </div>

          {(release || installing) && (
            <div className="lt-update-panel">
              <div className="lt-update-head">
                <div className="lt-update-meta">
                  <span className="das-setting-title das-tabular">
                    {release
                      ? tr(`新版本 v${release.latest_version}`, `New version v${release.latest_version}`)
                      : updateTask?.latest_version
                      ? tr(`正在更新至 v${updateTask.latest_version}`, `Updating to v${updateTask.latest_version}`)
                      : tr("正在更新", "Updating")}
                  </span>
                  {release && <span className="lt-update-size">{installKindLabel(release.install_kind)}</span>}
                  {release?.asset && release.asset.size > 0 && (
                    <span className="das-tabular lt-update-size">{formatBytes(release.asset.size)}</span>
                  )}
                </div>
                {release && settings.skipped_update_version !== release.latest_version && !installing && (
                  <button
                    type="button"
                    className="lt-link-toggle"
                    disabled={saving}
                    onClick={() => handleSkipVersion(release.latest_version)}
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
                  {noteLines.length > 4 && (
                    <button
                      type="button"
                      className="lt-link-toggle"
                      aria-expanded={showFullNotes}
                      onClick={() => setShowFullNotes((v) => !v)}
                    >
                      {showFullNotes ? tr("收起说明", "Show less") : tr("展开更新说明", "Show full notes")}
                    </button>
                  )}
                </div>
              )}
              {manualHint && <div className="lt-review-note">{manualHint}</div>}
              {visibleProgress && (
                <div className="lt-update-progress-wrap" role="status">
                  <div className="lt-update-progress-row">
                    <span>
                      {visibleProgress.stage === "verifying"
                        ? tr("正在校验文件（SHA-256）…", "Verifying SHA-256 checksum…")
                        : visibleProgress.stage === "installing"
                        ? tr("校验通过，正在启动更新…", "Verified. Starting update…")
                        : visibleProgress.stage === "cancelled"
                        ? tr("已取消下载", "Download cancelled")
                        : visibleProgress.stage === "error"
                        ? localizeUpdateError(visibleProgress.error_code, visibleProgress.message, tr)
                        : tr(
                            `正在下载 ${formatBytes(visibleProgress.downloaded)} / ${formatBytes(visibleProgress.total)}`,
                            `Downloading ${formatBytes(visibleProgress.downloaded)} / ${formatBytes(visibleProgress.total)}`
                          )}
                    </span>
                    {visibleProgress.stage === "downloading" && (
                      <span className="das-tabular">{visibleProgress.percent}%</span>
                    )}
                  </div>
                  {installing && (
                    <div className="lt-update-progress-track">
                      <div className="lt-update-progress-fill"
                        style={{ width: `${visibleProgress.stage === "downloading" ? visibleProgress.percent : 100}%` }} />
                    </div>
                  )}
                </div>
              )}
              {installing ? (
                visibleProgress?.stage === "downloading" && (
                  <div className="lt-update-actions">
                    <Button size="sm" variant="secondary" icon={<X size={13} />} onClick={onCancelUpdateInstall}>
                      {tr("取消下载", "Cancel download")}
                    </Button>
                  </div>
                )
              ) : release && (
                <div className="lt-update-actions">
                  {release.can_auto_install && release.asset && (
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Download size={13} />}
                      onClick={() => onStartUpdateInstall(release.latest_version)}
                    >
                      {tr("下载并更新", "Download & update")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant={release.can_auto_install ? "ghost" : "soft"}
                    icon={<ArrowUpRight size={13} />}
                    onClick={() => handleOpenRelease(release.html_url)}
                  >
                    {release.can_auto_install
                      ? tr("手动下载", "Manual download")
                      : tr("前往下载", "Open release page")}
                  </Button>
                </div>
              )}
            </div>
          )}

          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("自动检查更新", "Automatic update checks")}</span>
              <span className="das-setting-sub">
                {tr(
                  "打开或切回窗口时检查，每 24 小时最多一次",
                  "Check when Latch opens or regains focus, at most once every 24 hours"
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
          <div className="lt-env-grid">
            <div className="lt-env-cell">
              <span className="lt-env-label">{tr("系统", "OS")}</span>
              <span className="lt-env-val das-tabular" title={
                env ? `${env.product_name} ${env.display_version} (${env.current_build}${env.ubr ? `.${env.ubr}` : ""})` : ""
              }>
                {compactOsName(env)}
              </span>
            </div>
            <div className="lt-env-cell">
              <span className="lt-env-label">{tr("关联校验版本", "Association version")}</span>
              <span className="lt-env-val das-tabular">
                {env?.hash_version != null ? `V${env.hash_version}` : "—"}
              </span>
            </div>
            <div className="lt-env-cell">
              <span className="lt-env-label">{tr("Windows 关联保护", "Default app protection")}</span>
              <span className="lt-env-val">
                {!env ? "—" : env.ucpd.running ? tr("已启用", "Active") : tr("未启用", "Off")}
              </span>
            </div>
          </div>
        </>
      )}
    </Sheet>
  );
}
