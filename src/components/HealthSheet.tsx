import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  CheckCircle2,
  FileCheck2,
  FolderOpen,
  GitMerge,
  HeartPulse,
  RefreshCw,
  Trash2,
  Wrench,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  BrokenPortableAppIssue,
  ConfigHealthReport,
  CorruptedFileIssue,
  ProfileMissingAppsIssue,
  SyncConflictIssue,
} from "../types";
import { Button, ConfirmPopover, Sheet, toast } from "./ui";
import "./HealthSheet.css";

interface HealthSheetProps {
  open: boolean;
  stateVersion: number;
  onClose: () => void;
  onChanged: () => void;
  onStorageChanged: () => void;
  onMergeConflictFile: (item: SyncConflictIssue) => void;
  onFixMissingProfileApps: (issue: ProfileMissingAppsIssue) => void;
}

export function HealthSheet({
  open,
  stateVersion,
  onClose,
  onChanged,
  onStorageChanged,
  onMergeConflictFile,
  onFixMissingProfileApps,
}: HealthSheetProps) {
  const { tr } = useI18n();
  const [report, setReport] = useState<ConfigHealthReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const scanSeqRef = useRef(0);

  const runScan = useCallback(async () => {
    const seq = ++scanSeqRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const res = await api.scanConfigHealth();
      if (seq !== scanSeqRef.current) return;
      setReport(res);
    } catch (err) {
      if (seq !== scanSeqRef.current) return;
      setLoadError(String(err));
    } finally {
      if (seq === scanSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) {
      scanSeqRef.current += 1;
      return;
    }
    void runScan();
  }, [open, stateVersion, runScan]);

  const anyBusy = busyKey !== null || loading;

  const handleQuarantine = async (path: string, expectedKind: string, label: string) => {
    if (busyKey) return;
    setBusyKey(path);
    try {
      await api.quarantineHealthFile(path, expectedKind);
      if (expectedKind === "storage_pointer") {
        toast.success(
          tr(
            "已将「storage.json」安全移入默认目录的 quarantine 文件夹，并切回本机默认目录",
            "Moved “storage.json” into quarantine and switched back to the default local folder"
          )
        );
        onStorageChanged();
      } else {
        toast.success(
          tr(
            `已将「${label}」安全移入 quarantine 文件夹`,
            `Moved “${label}” safely into the quarantine folder`
          )
        );
        onChanged();
      }
    } catch (err) {
      toast.error(tr(`移入隔离失败：${err}`, `Quarantine failed: ${err}`));
      void runScan();
    } finally {
      setBusyKey(null);
    }
  };

  const handleRestoreCanonicalName = async (item: SyncConflictIssue) => {
    if (busyKey) return;
    setBusyKey(item.path);
    try {
      const restored = await api.restoreCanonicalProfileName(item.path);
      toast.success(
        tr(`已恢复配置文件名为 ${restored}`, `Restored profile filename to ${restored}`)
      );
      onChanged();
    } catch (err) {
      toast.error(tr(`恢复文件名失败：${err}`, `Could not restore filename: ${err}`));
      void runScan();
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearDangling = async (profileId: string) => {
    if (busyKey) return;
    setBusyKey("__dangling__");
    try {
      await api.clearDanglingActiveProfile(profileId);
      toast.success(tr("已清除失效的当前配置引用", "Cleared broken active profile reference"));
      onChanged();
    } catch (err) {
      toast.error(tr(`处理失败：${err}`, `Failed: ${err}`));
      void runScan();
    } finally {
      setBusyKey(null);
    }
  };

  const handleRelocatePortable = async (app: BrokenPortableAppIssue) => {
    if (busyKey) return;
    setBusyKey(app.prog_id);
    try {
      const picked = await api.pickFile(
        tr(`重新选择「${app.display_name}」的可执行文件 (.exe)`, `Locate executable (.exe) for ${app.display_name}`),
        ["exe"]
      );
      if (!picked) return;
      await api.relocatePortableApp(app.prog_id, picked);
      toast.success(
        tr(
          `已更新「${app.display_name}」的程序路径，原有配置规则继续有效`,
          `Updated path for ${app.display_name}. Existing rules stay intact.`
        )
      );
      onChanged();
    } catch (err) {
      toast.error(tr(`更新路径失败：${err}`, `Relocate failed: ${err}`));
      void runScan();
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemovePortable = async (app: BrokenPortableAppIssue) => {
    if (busyKey) return;
    setBusyKey(app.prog_id);
    try {
      await api.unregisterCustomApp(app.prog_id, app.extensions);
      toast.success(tr(`已移除失效便携软件「${app.display_name}」`, `Removed broken portable app ${app.display_name}`));
      onChanged();
    } catch (err) {
      toast.error(tr(`移除失败：${err}`, `Remove failed: ${err}`));
      void runScan();
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenDataDir = async () => {
    try {
      await api.openDataDir();
    } catch (err) {
      toast.error(tr(`无法打开目录：${err}`, `Could not open folder: ${err}`));
    }
  };

  const fileKindLabel = (kind: CorruptedFileIssue["kind"]) => {
    switch (kind) {
      case "storage_pointer":
        return tr("目录指针", "Storage pointer");
      case "settings":
        return tr("应用设置", "Settings");
      case "audit":
        return tr("变更日志", "Audit log");
      default:
        return tr("配置文件", "Profile");
    }
  };

  const conflictDescription = (item: SyncConflictIssue) => {
    const countPrefix = tr(`${item.rule_count} 条规则 · `, `${item.rule_count} rules · `);
    if (item.reason_kind === "duplicate_id") {
      return (
        countPrefix +
        tr(
          `与 ${item.expected_file_name} 拥有相同配置编号，疑似云盘同步冲突副本`,
          `Shares the same profile ID as ${item.expected_file_name} (likely a cloud sync conflict copy)`
        )
      );
    }
    return (
      countPrefix +
      tr(
        `文件名与内部编号（${item.expected_file_name}）不一致，且目前仅存这一份副本`,
        `Filename does not match profile ID (${item.expected_file_name}); this is the only copy found`
      )
    );
  };

  return (
    <Sheet
      open={open}
      wide
      className="lt-health"
      onClose={onClose}
      title={
        <>
          <HeartPulse size={16} color="var(--text-secondary)" />
          <span>{tr("配置健康检查", "Config Health Check")}</span>
        </>
      }
      footer={
        <>
          <Button size="sm" variant="ghost" icon={<FolderOpen size={13} />} onClick={handleOpenDataDir}>
            {tr("打开配置目录", "Open data folder")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            loading={loading}
            disabled={busyKey !== null}
            icon={<RefreshCw size={13} />}
            onClick={runScan}
          >
            {tr("重新检查", "Re-scan")}
          </Button>
        </>
      }
    >
      <div className="lt-health-sheet" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {loadError ? (
          <div className="das-card das-empty" role="alert">
            <div className="das-empty-title">{tr("检查未完成，请重试", "Health scan could not finish")}</div>
            <div className="das-empty-desc">{loadError}</div>
          </div>
        ) : !report && loading ? (
          <div className="das-card">
            {[0, 1, 2].map((i) => (
              <div key={i} className="das-skeleton-row">
                <div className="das-skel" style={{ width: 132, height: 14 }} />
                <div className="das-skel" style={{ width: "62%", height: 12 }} />
              </div>
            ))}
          </div>
        ) : report ? (
          <>
            <div className="lt-metric-strip" aria-label={tr("健康检查摘要", "Health summary")}>
              <div className="lt-metric-cell">
                <span className="lt-metric-label">{tr("已检查配置", "Profiles")}</span>
                <span className="lt-metric-val-row">
                  <span className="lt-metric-num das-tabular">{report.checked_profiles}</span>
                  <span className="lt-metric-unit">{tr("套", "")}</span>
                </span>
              </div>
              <div className="lt-metric-cell">
                <span className="lt-metric-label">{tr("便携软件", "Portable apps")}</span>
                <span className="lt-metric-val-row">
                  <span className="lt-metric-num das-tabular">{report.checked_portable_apps}</span>
                  <span className="lt-metric-unit">{tr("个", "")}</span>
                </span>
              </div>
              <div className="lt-metric-cell">
                <span className="lt-metric-label">{tr("待处理项", "Issues")}</span>
                <span className="lt-metric-val-row">
                  <span className={`lt-metric-num das-tabular${report.total_issues > 0 ? " accent" : ""}`}>
                    {report.total_issues}
                  </span>
                  <span className="lt-metric-unit">{tr("项", "")}</span>
                </span>
              </div>
            </div>

            {report.total_issues === 0 ? (
              <div className="das-card">
                <div className="das-empty">
                  <div className="das-empty-icon lt-health-ok-icon">
                    <CheckCircle2 size={20} />
                  </div>
                  <div className="das-empty-title">
                    {tr("配置文件和便携软件状态正常", "Profiles and portable apps are healthy")}
                  </div>
                  <div className="das-empty-desc">
                    {tr(
                      "未发现损坏文件、云盘同步冲突副本、缺失软件规则或失效的便携程序路径。",
                      "No corrupted files, sync conflict copies, missing app rules, or broken portable paths were found."
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <>
                {report.dangling_active_profile_id && (
                  <div>
                    <div className="das-section-label">{tr("失效的启用配置", "Missing active profile")}</div>
                    <div className="das-card">
                      <div className="lt-sheet-row">
                        <div className="das-app-info">
                          <span className="das-app-name das-mono">{report.dangling_active_profile_id}</span>
                          <span className="das-app-sub">
                            {tr(
                              "当前设置指向的配置已不存在或已损坏，后台保护暂无法生效。",
                              "The active profile file is missing or unreadable."
                            )}
                          </span>
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busyKey === "__dangling__"}
                          disabled={anyBusy && busyKey !== "__dangling__"}
                          onClick={() => handleClearDangling(report.dangling_active_profile_id!)}
                        >
                          {tr("停用失效引用", "Clear reference")}
                        </Button>
                      </div>
                    </div>
                  </div>
                )}

                {report.corrupted_files.length > 0 && (
                  <div>
                    <div className="das-section-label">
                      {tr(`异常的数据文件 (${report.corrupted_files.length})`, `Unreadable or corrupted files (${report.corrupted_files.length})`)}
                    </div>
                    <div className="das-card">
                      {report.corrupted_files.map((item) => (
                        <div key={item.path} className="lt-sheet-row">
                          <div className="das-app-info">
                            <div className="lt-health-row-title">
                              <span className="das-app-name das-mono" title={item.file_name}>{item.file_name}</span>
                              <span className="das-pill neutral">{fileKindLabel(item.kind)}</span>
                              <span className="das-pill neutral">
                                {item.reason_kind === "read_error"
                                  ? tr("暂无法读取", "Read error")
                                  : tr("格式损坏", "Corrupted")}
                              </span>
                            </div>
                            <span className="das-app-sub" title={item.error}>
                              {item.error}
                            </span>
                          </div>
                          <ConfirmPopover
                            message={
                              item.kind === "storage_pointer"
                                ? tr(
                                    "将异常的目录指针「storage.json」移入默认目录的 quarantine 隔离目录，并切回本机默认目录？文件不会彻底删除。",
                                    "Move “storage.json” into the default folder's quarantine and switch back to the default local folder? The file is backed up rather than deleted."
                                  )
                                : tr(
                                    `将异常文件「${item.file_name}」移入 quarantine 隔离目录？文件不会彻底删除，随时可从配置目录找回。`,
                                    `Move “${item.file_name}” into the quarantine folder? It will be backed up instead of permanently deleted.`
                                  )
                            }
                            confirmLabel={tr("移入隔离", "Quarantine")}
                            onConfirm={() => handleQuarantine(item.path, item.kind, item.file_name)}
                          >
                            <Button
                              size="sm"
                              variant="secondary"
                              loading={busyKey === item.path}
                              disabled={anyBusy && busyKey !== item.path}
                              icon={<Archive size={12} />}
                            >
                              {tr("移入隔离", "Quarantine")}
                            </Button>
                          </ConfirmPopover>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {report.sync_conflicts.length > 0 && (
                  <div>
                    <div className="das-section-label">
                      {tr(`同步冲突或命名异常 (${report.sync_conflicts.length})`, `Sync conflicts & renamed copies (${report.sync_conflicts.length})`)}
                    </div>
                    <div className="das-card">
                      {report.sync_conflicts.map((item) => (
                        <div key={item.path} className="lt-sheet-row">
                          <div className="das-app-info">
                            <div className="lt-health-row-title">
                              <span className="das-app-name">{item.profile_name}</span>
                              <span className="das-pill neutral das-mono lt-health-file-pill" title={item.file_name}>
                                {item.file_name}
                              </span>
                            </div>
                            <span className="das-app-sub">{conflictDescription(item)}</span>
                          </div>
                          <div className="lt-health-actions">
                            {item.is_sole_copy ? (
                              <Button
                                size="sm"
                                variant="soft"
                                loading={busyKey === item.path}
                                disabled={anyBusy && busyKey !== item.path}
                                icon={<FileCheck2 size={12} />}
                                onClick={() => handleRestoreCanonicalName(item)}
                              >
                                {tr("恢复文件名", "Restore name")}
                              </Button>
                            ) : (
                              <>
                                <Button
                                  size="sm"
                                  variant="soft"
                                  disabled={anyBusy}
                                  icon={<GitMerge size={12} />}
                                  onClick={() => {
                                    onClose();
                                    onMergeConflictFile(item);
                                  }}
                                >
                                  {tr("对比并合并…", "Merge…")}
                                </Button>
                                <ConfirmPopover
                                  message={tr(
                                    `将冲突副本「${item.file_name}」移入 quarantine 隔离目录？主配置文件不受影响。`,
                                    `Move conflict copy “${item.file_name}” into quarantine? Your primary profile stays intact.`
                                  )}
                                  confirmLabel={tr("移入隔离", "Quarantine")}
                                  onConfirm={() => handleQuarantine(item.path, "sync_conflict", item.file_name)}
                                >
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    loading={busyKey === item.path}
                                    disabled={anyBusy && busyKey !== item.path}
                                    icon={<Archive size={12} />}
                                    aria-label={tr("移入隔离", "Quarantine")}
                                    title={tr("移入隔离目录", "Move to quarantine")}
                                  />
                                </ConfirmPopover>
                              </>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {report.broken_portable_apps.length > 0 && (
                  <div>
                    <div className="das-section-label">
                      {tr(`路径失效的便携软件 (${report.broken_portable_apps.length})`, `Broken portable paths (${report.broken_portable_apps.length})`)}
                    </div>
                    <div className="das-card">
                      {report.broken_portable_apps.map((app) => (
                        <div key={app.prog_id} className="lt-sheet-row">
                          <div className="das-app-info">
                            <span className="das-app-name">{app.display_name}</span>
                            <span className="das-app-sub das-mono" title={app.exe_path}>
                              {app.exe_path || tr("未记录程序路径", "Missing executable path")}
                            </span>
                            {app.extensions.length > 0 && (
                              <div className="lt-snap-chips">
                                {app.extensions.slice(0, 6).map((ext) => (
                                  <span key={ext} className="lt-snap-chip">
                                    <span className="lt-snap-chip-ext">{ext}</span>
                                  </span>
                                ))}
                                {app.extensions.length > 6 && (
                                  <span className="lt-count-quiet">+{app.extensions.length - 6}</span>
                                )}
                              </div>
                            )}
                          </div>
                          <div className="lt-health-actions">
                            <Button
                              size="sm"
                              variant="soft"
                              loading={busyKey === app.prog_id}
                              disabled={anyBusy && busyKey !== app.prog_id}
                              icon={<FolderOpen size={12} />}
                              onClick={() => handleRelocatePortable(app)}
                            >
                              {tr("重新定位 .exe", "Locate .exe")}
                            </Button>
                            <ConfirmPopover
                              message={tr(
                                `从打开方式列表移除「${app.display_name}」？`,
                                `Remove “${app.display_name}” from Open with?`
                              )}
                              confirmLabel={tr("移除", "Remove")}
                              onConfirm={() => handleRemovePortable(app)}
                            >
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={anyBusy}
                                icon={<Trash2 size={12} />}
                                aria-label={tr(`移除 ${app.display_name}`, `Remove ${app.display_name}`)}
                              />
                            </ConfirmPopover>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {report.missing_profile_apps.length > 0 && (
                  <div>
                    <div className="das-section-label">
                      {tr(`配置中缺少对应软件 (${report.missing_profile_apps.length})`, `Missing apps in profiles (${report.missing_profile_apps.length})`)}
                    </div>
                    <div className="das-card">
                      {report.missing_profile_apps.map((item) => (
                        <div key={item.profile_id} className="lt-sheet-row">
                          <div className="das-app-info">
                            <div className="lt-health-row-title">
                              <span className="das-app-name">{item.profile_name}</span>
                              {item.is_active && (
                                <span className="das-pill accent">{tr("当前启用", "Active")}</span>
                              )}
                            </div>
                            <span className="das-app-sub">
                              {tr(
                                `${item.missing.length} 项格式指定的软件在本机未找到`,
                                item.missing.length === 1
                                  ? "1 format uses an app missing from this PC"
                                  : `${item.missing.length} formats use apps missing from this PC`
                              )}
                            </span>
                            <div className="lt-snap-chips">
                              {item.missing.slice(0, 5).map((m) => (
                                <span key={m.target} className="lt-snap-chip" title={`${m.target} · ${m.expected_display_name}`}>
                                  <span className="lt-snap-chip-ext">{m.target}</span>
                                  <span>{m.expected_display_name}</span>
                                </span>
                              ))}
                              {item.missing.length > 5 && (
                                <span className="lt-count-quiet">+{item.missing.length - 5}</span>
                              )}
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={anyBusy}
                            icon={<Wrench size={12} />}
                            onClick={() => {
                              onClose();
                              onFixMissingProfileApps(item);
                            }}
                          >
                            {tr("替换应用…", "Replace…")}
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="lt-review-note">
                  {tr(
                    "移入隔离的文件会备份在配置目录的 quarantine 文件夹中，不会直接彻底删除。",
                    "Quarantined files are moved to the quarantine folder inside your data directory rather than deleted."
                  )}
                </div>
              </>
            )}
          </>
        ) : null}
      </div>
    </Sheet>
  );
}
