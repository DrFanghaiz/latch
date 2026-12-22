import { useState } from "react";
import { Radar } from "lucide-react";
import { api } from "../api";
import type { AppSettings, SystemEnv } from "../types";
import type { ThemeMode } from "../App";
import { Button, SegmentedControl, Switch, toast } from "../components/ui";

interface SettingsPageProps {
  settings: AppSettings;
  env: SystemEnv | null;
  themeMode: ThemeMode;
  onThemeModeChange: (mode: ThemeMode) => void;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
}

export function SettingsPage({
  settings,
  env,
  themeMode,
  onThemeModeChange,
  onUpdateSettings,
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
      await api.triggerWatchdogCheckNow();
      toast.success("已完成检查");
    } catch (err) {
      toast.error(`检查失败：${String(err)}`);
    } finally {
      setChecking(false);
    }
  };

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
                  <span className="das-setting-sub">登录 Windows 时静默启动到托盘</span>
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
