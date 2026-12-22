import { useState } from "react";
import { PauseCircle, PlayCircle, Radar } from "lucide-react";
import { api } from "../api";
import type { AppSettings, SystemEnv } from "../types";
import type { ThemeMode } from "../App";
import { Button, SegmentedControl, Switch, toast } from "../components/ui";

interface SettingsPageProps {
  settings: AppSettings;
  env: SystemEnv | null;
  hasActiveProfile: boolean;
  snoozeSecs: number;
  themeMode: ThemeMode;
  onThemeModeChange: (mode: ThemeMode) => void;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onSnoozeChange: (minutes: number) => Promise<void>;
  onCheckCompleted: () => void;
}

export function SettingsPage({
  settings,
  env,
  hasActiveProfile,
  snoozeSecs,
  themeMode,
  onThemeModeChange,
  onUpdateSettings,
  onSnoozeChange,
  onCheckCompleted,
}: SettingsPageProps) {
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);

  const patch = async (partial: Partial<AppSettings>) => {
    setSaving(true);
    try {
      await onUpdateSettings({ ...settings, ...partial });
    } catch (err) {
      toast.error(`保存失败：${String(err)}`);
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
        toast.warning("尚未启用守护配置，请先在「默认应用」中保存配置");
      } else if (res.auto_restored_count > 0 && res.abnormal_count === 0) {
        toast.success(`已自动恢复 ${res.auto_restored_count} 项关联`);
      } else if (res.abnormal_count > 0) {
        const extra =
          res.ucpd_blocked_count > 0
            ? `（含 ${res.ucpd_blocked_count} 项需在系统设置确认）`
            : "";
        toast.warning(`检测到 ${res.abnormal_count} 项异常${extra}`);
      } else {
        toast.success(`检查完成：全部 ${res.matched_count} 项保持一致`);
      }
    } catch (err) {
      toast.error(`检查失败：${String(err)}`);
    } finally {
      setChecking(false);
    }
  };

  const snoozeMins = Math.ceil(snoozeSecs / 60);

  return (
    <>
      <header className="das-header">
        <div className="das-header-inner narrow">
          <div className="das-header-left">
            <h1 className="das-page-title">设置</h1>
          </div>
          <div className="das-header-actions">
            <Button
              variant="secondary"
              icon={<Radar size={14} />}
              loading={checking}
              onClick={handleCheckNow}
            >
              立即检查
            </Button>
          </div>
        </div>
      </header>

      <div className="das-scroll">
        <div className="das-stack narrow">
          <div>
            <div className="das-section-label">外观</div>
            <div className="das-card">
              <div className="das-setting-row">
                <div className="das-setting-text">
                  <span className="das-setting-title">主题</span>
                  <span className="das-setting-sub">切换界面浅色或深色外观</span>
                </div>
                <SegmentedControl<ThemeMode>
                  value={themeMode}
                  ariaLabel="主题"
                  onChange={onThemeModeChange}
                  options={[
                    { value: "system", label: "跟随系统" },
                    { value: "light", label: "浅色" },
                    { value: "dark", label: "深色" },
                  ]}
                />
              </div>
            </div>
          </div>

          <div>
            <div className="das-section-label">守护</div>
            <div className="das-card">
              <div className="das-setting-row">
                <div className="das-setting-text">
                  <span className="das-setting-title">后台监控</span>
                  <span className="das-setting-sub">默认应用被更改时发送提醒或自动恢复</span>
                </div>
                <Switch
                  disabled={saving}
                  checked={settings.watchdog_enabled}
                  onChange={(v) => patch({ watchdog_enabled: v })}
                  ariaLabel="后台监控"
                />
              </div>

              {hasActiveProfile && settings.watchdog_enabled && (
                <div className="das-setting-row">
                  <div className="das-setting-text">
                    <span className="das-setting-title">临时暂停守护</span>
                    <span className="das-setting-sub">
                      {snoozeSecs > 0
                        ? `临时暂停中（约剩 ${snoozeMins} 分钟），期间手动调整不会触发自动恢复`
                        : "临时在系统里测试或更换打开方式时，避免被自动恢复顶回"}
                    </span>
                  </div>
                  {snoozeSecs > 0 ? (
                    <Button
                      size="sm"
                      variant="soft"
                      icon={<PlayCircle size={14} />}
                      onClick={() => onSnoozeChange(0)}
                    >
                      立即恢复
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<PauseCircle size={14} />}
                      onClick={() => onSnoozeChange(15)}
                    >
                      暂停 15 分钟
                    </Button>
                  )}
                </div>
              )}

              <div className="das-setting-row">
                <div className="das-setting-text">
                  <span className="das-setting-title">关闭时驻留托盘</span>
                  <span className="das-setting-sub">关闭窗口后在系统托盘轻量运行</span>
                </div>
                <Switch
                  disabled={saving}
                  checked={settings.close_to_tray}
                  onChange={(v) => patch({ close_to_tray: v })}
                  ariaLabel="关闭时驻留托盘"
                />
              </div>

              <div className="das-setting-row">
                <div className="das-setting-text">
                  <span className="das-setting-title">开机自启</span>
                  <span className="das-setting-sub">登录 Windows 时静默启动到托盘并执行一次自检</span>
                </div>
                <Switch
                  disabled={saving}
                  checked={settings.autostart_enabled}
                  onChange={(v) => patch({ autostart_enabled: v })}
                  ariaLabel="开机自启"
                />
              </div>
            </div>
          </div>

          <div>
            <div className="das-section-label">系统</div>
            <div className="das-card">
              <div className="das-setting-row">
                <span className="das-setting-title">Windows</span>
                <span className="das-mono das-tabular" style={{ color: "var(--text-secondary)" }}>
                  {env
                    ? `${env.product_name} ${env.display_version} (${env.current_build}${
                        env.ubr ? `.${env.ubr}` : ""
                      })`
                    : "—"}
                </span>
              </div>

              <div className="das-setting-row">
                <span className="das-setting-title">写入模式</span>
                <span className="das-pill success">
                  {env?.hash_version && env.hash_version >= 1
                    ? `V${env.hash_version}`
                    : "V0"}
                </span>
              </div>

              <div className="das-setting-row">
                <span className="das-setting-title">系统保护 (UCPD)</span>
                <span className={`das-pill ${env?.ucpd.running ? "warning" : "neutral"}`}>
                  {env?.ucpd.running ? "已启用" : "未启用"}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
