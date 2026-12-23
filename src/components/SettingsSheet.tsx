import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Bell,
  CheckCircle2,
  FolderSync,
  PauseCircle,
  PlayCircle,
  Radar,
  RefreshCw,
  RotateCcw,
  Settings,
  Sparkles,
} from "lucide-react";
import { api } from "../api";
import { useI18n, type LocaleMode } from "../i18n";
import type { AppSettings, StorageInfo, SystemEnv } from "../types";
import type { ThemeMode } from "../App";
import {
  compareSemver,
  fetchLatestRelease,
  RELEASE_PAGE_URL,
  type LatestReleaseInfo,
} from "../utils/releaseCheck";
import { Button, SegmentedControl, Sheet, Switch, toast } from "./ui";

interface SettingsSheetProps {
  open: boolean;
  settings: AppSettings;
  env: SystemEnv | null;
  hasActiveProfile: boolean;
  snoozeSecs: number;
  themeMode: ThemeMode;
  onClose: () => void;
  onThemeModeChange: (mode: ThemeMode) => void;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onSnoozeChange: (minutes: number) => Promise<void>;
  onCheckCompleted: () => void;
  onStorageChanged: () => void;
  onOpenCleanup: () => void;
}

function compactOsName(env: SystemEnv | null): string {
  if (!env) return "—";
  const short = env.product_name.replace("Windows ", "Win");
  return `${short} ${env.display_version} · ${env.current_build}`;
}

export function SettingsSheet({
  open,
  settings,
  env,
  hasActiveProfile,
  snoozeSecs,
  themeMode,
  onClose,
  onThemeModeChange,
  onUpdateSettings,
  onSnoozeChange,
  onCheckCompleted,
  onStorageChanged,
  onOpenCleanup,
}: SettingsSheetProps) {
  const { tr, localeMode, setLocaleMode } = useI18n();
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [switchingStorage, setSwitchingStorage] = useState(false);
  const [appVersion, setAppVersion] = useState("0.5.0");
  const [updateState, setUpdateState] = useState<
    | { status: "idle" }
    | { status: "checking" }
    | { status: "up_to_date"; latest: string }
    | { status: "available"; release: LatestReleaseInfo }
    | { status: "error"; message: string }
  >({ status: "idle" });

  useEffect(() => {
    if (!open) return;
    api
      .getStorageInfo()
      .then(setStorage)
      .catch(() => {});
    api
      .getAppVersion()
      .then(setAppVersion)
      .catch(() => {});
  }, [open]);

  const storageModeLabel = (mode: StorageInfo["mode"]) => {
    switch (mode) {
      case "portable":
        return { text: tr("便携模式", "Portable"), tone: "accent" as const };
      case "custom":
        return { text: tr("同步目录", "Custom Sync"), tone: "accent" as const };
      default:
        return { text: tr("默认目录", "Default"), tone: "neutral" as const };
    }
  };

  const patch = async (partial: Partial<AppSettings>) => {
    setSaving(true);
    try {
      await onUpdateSettings({ ...settings, ...partial });
    } catch (err) {
      toast.error(tr(`保存失败：${String(err)}`, `Save failed: ${String(err)}`));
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
        toast.warning(tr("尚未启用配置", "No active profile yet"));
      } else if (res.auto_restored_count > 0 && res.abnormal_count === 0) {
        toast.success(
          tr(
            `已自动恢复 ${res.auto_restored_count} 项默认应用`,
            `Auto-restored ${res.auto_restored_count} defaults`
          )
        );
      } else if (res.abnormal_count > 0) {
        toast.warning(
          tr(
            `发现 ${res.abnormal_count} 项默认应用被修改`,
            `Detected ${res.abnormal_count} modified defaults`
          )
        );
      } else {
        toast.success(
          tr(
            `检查完成：全部 ${res.matched_count} 项一致`,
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
      toast.success(tr("已切换配置目录并迁入配置", "Storage folder updated"));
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
      toast.success(tr("已恢复默认本地目录", "Restored default local folder"));
      onStorageChanged();
    } catch (err) {
      toast.error(tr(`恢复失败：${String(err)}`, `Failed: ${String(err)}`));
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
    setUpdateState({ status: "checking" });
    try {
      const release = await fetchLatestRelease();
      if (compareSemver(release.version, appVersion) > 0) {
        setUpdateState({ status: "available", release });
      } else {
        setUpdateState({ status: "up_to_date", latest: release.version });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setUpdateState({
        status: "error",
        message: msg.includes("Abort")
          ? tr("连接超时，请稍后再试", "Request timed out")
          : tr(`检查失败（${msg}）`, `Check failed (${msg})`),
      });
    }
  };

  const handleOpenRelease = async (url: string) => {
    try {
      await api.openReleasePage(url);
    } catch (err) {
      toast.error(tr(`打开下载页失败：${String(err)}`, `Failed to open page: ${String(err)}`));
    }
  };

  const snoozeMins = Math.ceil(snoozeSecs / 60);
  const modeBadge = storage ? storageModeLabel(storage.mode) : null;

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
            Latch v{appVersion} · {tr("本地离线", "Offline-first")}
          </span>
          <Button
            size="sm"
            variant="secondary"
            icon={<Radar size={13} />}
            loading={checking}
            onClick={handleCheckNow}
          >
            {tr("立即检查", "Check now")}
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
                { value: "system", label: tr("自动", "Auto") },
                { value: "zh", label: "中文" },
                { value: "en", label: "EN" },
              ]}
            />
          </div>
        </div>
      </div>

      <div>
        <div className="das-section-label">{tr("守护与通知", "Guard & Alerts")}</div>
        <div className="das-card">
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("实时监控变更", "Live tamper guard")}</span>
              <span className="das-setting-sub">
                {tr("后台监听变更并按规则处理", "Monitor changes in background")}
              </span>
            </div>
            <Switch
              disabled={saving}
              checked={settings.watchdog_enabled}
              onChange={(v) => patch({ watchdog_enabled: v })}
              ariaLabel={tr("实时监控变更", "Live tamper guard")}
            />
          </div>

          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("右下角恢复浮窗", "Floating alert pill")}</span>
              <span className="das-setting-sub">
                {tr("变更时弹出快捷磨砂卡片", "Compact Acrylic card for 1-click restore")}
              </span>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <Button
                size="sm"
                variant="ghost"
                icon={<Bell size={12} />}
                onClick={handlePreviewPopup}
                title={tr("预览右下角通知卡片", "Preview floating alert")}
              >
                {tr("预览", "Preview")}
              </Button>
              <Switch
                disabled={saving}
                checked={settings.popup_alert_enabled}
                onChange={(v) => patch({ popup_alert_enabled: v })}
                ariaLabel={tr("右下角恢复浮窗", "Floating alert pill")}
              />
            </div>
          </div>

          {hasActiveProfile && settings.watchdog_enabled && (
            <div className="das-setting-row">
              <div className="das-setting-text">
                <span className="das-setting-title">{tr("临时暂停", "Snooze guard")}</span>
                <span className="das-setting-sub">
                  {snoozeSecs > 0
                    ? tr(`暂停中（约剩 ${snoozeMins} 分钟）`, `Snoozed (${snoozeMins}m left)`)
                    : tr("调试时暂不触发提醒或恢复", "Pause alerts while testing apps")}
                </span>
              </div>
              {snoozeSecs > 0 ? (
                <Button
                  size="sm"
                  variant="soft"
                  icon={<PlayCircle size={13} />}
                  onClick={() => onSnoozeChange(0)}
                >
                  {tr("立即恢复", "Resume")}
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
              <span className="das-setting-title">{tr("关闭窗口驻留托盘", "Close to tray")}</span>
              <span className="das-setting-sub">
                {tr("关闭窗口后隐藏至托盘继续守护", "Keep lightweight tray guard running")}
              </span>
            </div>
            <Switch
              disabled={saving}
              checked={settings.close_to_tray}
              onChange={(v) => patch({ close_to_tray: v })}
              ariaLabel={tr("关闭窗口驻留托盘", "Close to tray")}
            />
          </div>

          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("开机自启", "Launch at startup")}</span>
              <span className="das-setting-sub">
                {tr("登录后静默进托盘", "Start minimized in system tray")}
              </span>
            </div>
            <Switch
              disabled={saving}
              checked={settings.autostart_enabled}
              onChange={(v) => patch({ autostart_enabled: v })}
              ariaLabel={tr("开机自启", "Launch at startup")}
            />
          </div>
        </div>
      </div>

      <div>
        <div className="das-section-label">{tr("数据与维护", "Storage & Maintenance")}</div>
        <div className="lt-panel-card">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="das-setting-title">{tr("配置存储目录", "Profile folder")}</span>
              {modeBadge && (
                <span className={`das-pill ${modeBadge.tone}`}>{modeBadge.text}</span>
              )}
            </div>
            {storage?.mode !== "portable" && (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                {storage?.mode === "custom" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={switchingStorage}
                    icon={<RotateCcw size={12} />}
                    onClick={handleResetSyncDir}
                  >
                    {tr("恢复默认", "Reset")}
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
                  "可指向 OneDrive 同步；程序旁新建 data 文件夹即为便携模式",
                  "Point to OneDrive to sync, or create data/ beside Latch for portable mode"
                )}
          </span>
        </div>

        <div className="das-card" style={{ marginTop: 10 }}>
          <div className="das-setting-row">
            <div className="das-setting-text">
              <span className="das-setting-title">{tr("失效打开方式清理", "Stale Open-With cleanup")}</span>
              <span className="das-setting-sub">
                {tr("扫描已卸载软件残留，清理前自动备份", "Scan missing per-user app entries with backup")}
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
              {tr("开始体检", "Scan")}
            </Button>
          </div>
        </div>
      </div>

      <div>
        <div className="das-section-label">{tr("关于与环境", "About & System")}</div>
        <div className="das-card">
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
                    ? tr(`发现新版本 v${updateState.release.version}`, `New version v${updateState.release.version}`)
                    : updateState.status === "error"
                      ? updateState.message
                      : tr("仅手动点击时查询 GitHub", "Manual read-only GitHub check")}
              </span>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {updateState.status === "available" ? (
                <Button
                  size="sm"
                  variant="soft"
                  icon={<ArrowUpRight size={13} />}
                  onClick={() => handleOpenRelease(updateState.release.htmlUrl)}
                >
                  {tr("前往下载", "Download")}
                </Button>
              ) : updateState.status === "up_to_date" ? (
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
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                loading={updateState.status === "checking"}
                icon={<RefreshCw size={12} />}
                onClick={handleCheckUpdate}
                title={`GitHub Releases (${RELEASE_PAGE_URL})`}
              >
                {tr("检查更新", "Check")}
              </Button>
            </div>
          </div>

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
              <span className="lt-env-label">{tr("写入方式", "Hash")}</span>
              <span className="lt-env-val das-mono">
                {env?.hash_version && env.hash_version >= 1 ? `V${env.hash_version}` : "V0"}
              </span>
            </div>
            <div className="lt-env-cell">
              <span className="lt-env-label">{tr("系统默认保护", "OS Guard")}</span>
              <span className="lt-env-val">
                {env?.ucpd.running ? tr("已启用", "Active") : tr("未启用", "Off")}
              </span>
            </div>
          </div>
        </div>
      </div>
    </Sheet>
  );
}
