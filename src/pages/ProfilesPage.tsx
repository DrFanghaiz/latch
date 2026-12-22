import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  ExternalLink,
  FileCode2,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { api } from "../api";
import type {
  AssocProfile,
  BatchApplyReport,
  DiffItem,
  DiffReport,
  GuardMode,
} from "../types";
import {
  ActionMenu,
  Button,
  ConfirmPopover,
  Modal,
  SelectMenu,
  toast,
} from "../components/ui";

interface ProfilesPageProps {
  profiles: AssocProfile[];
  activeProfileId: string | null;
  onRefreshProfiles: () => Promise<void>;
  onRefreshSystem: () => void;
  onCreateNewRequest: () => void;
}

const GUARD_MODE_OPTIONS: { label: string; value: GuardMode }[] = [
  { label: "提醒", value: "notify" },
  { label: "自动恢复", value: "auto_restore" },
  { label: "仅记录", value: "record_only" },
];

export function ProfilesPage({
  profiles,
  activeProfileId,
  onRefreshProfiles,
  onRefreshSystem,
  onCreateNewRequest,
}: ProfilesPageProps) {
  const [selectedId, setSelectedId] = useState<string | null>(
    activeProfileId ?? profiles[0]?.id ?? null
  );
  const [diff, setDiff] = useState<DiffReport | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [applying, setApplying] = useState(false);
  const [lastReport, setLastReport] = useState<BatchApplyReport | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  useEffect(() => {
    if (!selectedId && profiles.length > 0) {
      setSelectedId(activeProfileId ?? profiles[0].id);
    } else if (selectedId && !profiles.some((p) => p.id === selectedId)) {
      setSelectedId(activeProfileId ?? profiles[0]?.id ?? null);
    }
  }, [profiles, activeProfileId, selectedId]);

  const currentProfile = profiles.find((p) => p.id === selectedId) ?? null;

  const loadDiff = async (id: string) => {
    setLoadingDiff(true);
    try {
      const rep = await api.diffProfileById(id);
      setDiff(rep);
    } catch (err) {
      toast.error(`比对失败：${String(err)}`);
    } finally {
      setLoadingDiff(false);
    }
  };

  useEffect(() => {
    if (selectedId) {
      setLastReport(null);
      loadDiff(selectedId);
    } else {
      setDiff(null);
    }
  }, [selectedId]);

  const handleSetActive = async () => {
    if (!currentProfile) return;
    try {
      await api.setActiveProfile(currentProfile.id);
      toast.success(`已启用「${currentProfile.name}」守护`);
      await onRefreshProfiles();
    } catch (err) {
      toast.error(`切换失败：${String(err)}`);
    }
  };

  const handleApplyAll = async (onlyDrifted: boolean, targets?: string[]) => {
    if (!currentProfile) return;
    setApplying(true);
    try {
      const rep = await api.applyProfileById(currentProfile.id, onlyDrifted, targets);
      setLastReport(rep);
      if (rep.applied_count > 0 && rep.ucpd_protected_count === 0) {
        toast.success(`已恢复 ${rep.applied_count} 项`);
      } else if (rep.ucpd_protected_count > 0) {
        toast.warning(`已恢复 ${rep.applied_count} 项，${rep.ucpd_protected_count} 项需在系统设置确认`);
      } else {
        toast.info("当前已一致");
      }
      await loadDiff(currentProfile.id);
      onRefreshSystem();
    } catch (err) {
      toast.error(`应用失败：${String(err)}`);
    } finally {
      setApplying(false);
    }
  };

  const handleAcceptActual = async (item: DiffItem) => {
    if (!currentProfile || !item.actual_prog_id) return;
    try {
      await api.upsertRuleInProfile(currentProfile.id, item.target, {
        prog_id: item.actual_prog_id,
        display_name: item.actual_display_name ?? item.actual_prog_id,
        executable_hint: null,
        guard_mode: item.guard_mode,
      });
      toast.success(`已更新 ${item.target} 期望`);
      await onRefreshProfiles();
      await loadDiff(currentProfile.id);
    } catch (err) {
      toast.error(`更新失败：${String(err)}`);
    }
  };

  const handleGuardModeChange = async (item: DiffItem, mode: GuardMode) => {
    if (!currentProfile) return;
    const orig = currentProfile.rules[item.target];
    if (!orig) return;
    try {
      await api.upsertRuleInProfile(currentProfile.id, item.target, {
        ...orig,
        guard_mode: mode,
      });
      await onRefreshProfiles();
      await loadDiff(currentProfile.id);
    } catch (err) {
      toast.error(`更新策略失败：${String(err)}`);
    }
  };

  const handleRemoveRule = async (target: string) => {
    if (!currentProfile) return;
    try {
      await api.removeRuleFromProfile(currentProfile.id, target);
      toast.success(`已移除 ${target}`);
      await onRefreshProfiles();
      await loadDiff(currentProfile.id);
    } catch (err) {
      toast.error(`移除失败：${String(err)}`);
    }
  };

  const handleDeleteProfile = async () => {
    if (!currentProfile) return;
    try {
      await api.deleteProfile(currentProfile.id);
      toast.success(`已删除「${currentProfile.name}」`);
      setDeleteConfirmOpen(false);
      setSelectedId(null);
      await onRefreshProfiles();
    } catch (err) {
      toast.error(`删除失败：${String(err)}`);
    }
  };

  const handleImport = async () => {
    const path = await api.pickFile("导入配置 JSON", ["json"]);
    if (!path) return;
    try {
      const imported = await api.importProfileFile(path);
      toast.success(`已导入「${imported.name}」`);
      await onRefreshProfiles();
      setSelectedId(imported.id);
    } catch (err) {
      toast.error(`导入失败：${String(err)}`);
    }
  };

  const handleExportJson = async () => {
    if (!currentProfile) return;
    const dest = await api.pickSaveFile("导出配置 JSON", `${currentProfile.name}.json`, ["json"]);
    if (!dest) return;
    try {
      await api.exportProfileFile(currentProfile.id, dest);
      toast.success("已导出 JSON");
    } catch (err) {
      toast.error(`导出失败：${String(err)}`);
    }
  };

  const handleExportXml = async () => {
    if (!currentProfile) return;
    const dest = await api.pickSaveFile("导出 DISM XML", "DefaultAssociations.xml", ["xml"]);
    if (!dest) return;
    try {
      await api.exportDismXmlFile(currentProfile.id, dest);
      toast.success("已导出 DISM XML");
    } catch (err) {
      toast.error(`导出失败：${String(err)}`);
    }
  };

  const ucpdItemsFromReport =
    lastReport?.items.filter(
      (i) => "Ok" in i.outcome && i.outcome.Ok.kind === "ucpd_protected"
    ) ?? [];

  const pendingRestoreCount = (diff?.drifted_count ?? 0) + (diff?.unset_count ?? 0);

  return (
    <>
      <header className="das-header">
        <div className="das-header-inner">
          <div className="das-header-left">
            <h1 className="das-page-title">配置</h1>
          </div>
          <div className="das-header-actions">
            <Button variant="secondary" icon={<Upload size={14} />} onClick={handleImport}>
              导入
            </Button>
            {currentProfile && (
              <ActionMenu
                trigger={
                  <Button
                    variant="secondary"
                    icon={<MoreHorizontal size={15} />}
                    aria-label="更多操作"
                  />
                }
                items={[
                  {
                    key: "export-json",
                    label: "导出 JSON",
                    icon: <Download size={14} />,
                    onClick: handleExportJson,
                  },
                  {
                    key: "export-xml",
                    label: "导出 DISM XML",
                    icon: <FileCode2 size={14} />,
                    onClick: handleExportXml,
                  },
                  {
                    key: "delete",
                    label: "删除配置",
                    icon: <Trash2 size={14} />,
                    danger: true,
                    separatorBefore: true,
                    onClick: () => setDeleteConfirmOpen(true),
                  },
                ]}
              />
            )}
          </div>
        </div>
      </header>

      <div className="das-scroll">
        <div className="das-stack">
          {profiles.length === 0 ? (
            <div className="das-card">
              <div className="das-empty">
                <div className="das-empty-icon">
                  <ShieldCheck size={20} />
                </div>
                <div className="das-empty-title">暂无配置</div>
                <div className="das-empty-desc">
                  保存当前默认应用作为基准，或导入已有配置文件。
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <Button variant="primary" onClick={onCreateNewRequest}>
                    前往保存
                  </Button>
                  <Button variant="secondary" onClick={handleImport}>
                    导入配置
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="das-toolbar">
                <div className="das-toolbar-group">
                  {selectedId && (
                    <SelectMenu
                      value={selectedId}
                      width={240}
                      onChange={setSelectedId}
                      options={profiles.map((p) => ({
                        value: p.id,
                        label: p.name,
                        hint: `${Object.keys(p.rules).length} 项`,
                      }))}
                    />
                  )}

                  {currentProfile && currentProfile.id === activeProfileId ? (
                    <span className="das-pill success">
                      <ShieldCheck size={12} /> 守护中
                    </span>
                  ) : (
                    <Button
                      variant="soft"
                      size="sm"
                      icon={<ShieldCheck size={13} />}
                      onClick={handleSetActive}
                    >
                      设为守护
                    </Button>
                  )}
                </div>

                <div className="das-toolbar-group">
                  <Button
                    variant="secondary"
                    icon={<RefreshCw size={14} className={loadingDiff ? "das-spin" : ""} />}
                    onClick={() => selectedId && loadDiff(selectedId)}
                    title="重新比对"
                    aria-label="重新比对"
                  />
                  <Button
                    variant="primary"
                    loading={applying}
                    disabled={pendingRestoreCount === 0}
                    icon={<RotateCcw size={14} />}
                    onClick={() => handleApplyAll(true)}
                  >
                    {pendingRestoreCount > 0 ? `恢复全部 (${pendingRestoreCount})` : "全部一致"}
                  </Button>
                </div>
              </div>

              {diff && (
                <div className="das-metrics">
                  <div className="das-metric">
                    <span className="das-metric-num">{diff.items.length}</span>
                    <span className="das-metric-label">规则</span>
                  </div>
                  <div className="das-metric-sep" />
                  <div className="das-metric">
                    <span className="das-metric-num success">{diff.matched_count}</span>
                    <span className="das-metric-label">一致</span>
                  </div>
                  <div className="das-metric-sep" />
                  <div className="das-metric">
                    <span className={`das-metric-num ${diff.drifted_count > 0 ? "danger" : ""}`}>
                      {diff.drifted_count}
                    </span>
                    <span className="das-metric-label">已变更</span>
                  </div>
                  {diff.missing_target_count > 0 && (
                    <>
                      <div className="das-metric-sep" />
                      <div className="das-metric">
                        <span className="das-metric-num warning">{diff.missing_target_count}</span>
                        <span className="das-metric-label">程序缺失</span>
                      </div>
                    </>
                  )}
                  {currentProfile?.description && (
                    <>
                      <div className="das-metric-sep" />
                      <span style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                        {currentProfile.description}
                      </span>
                    </>
                  )}
                </div>
              )}

              {ucpdItemsFromReport.length > 0 && (
                <div className="das-banner warning">
                  <div className="das-banner-main">
                    <Shield size={15} style={{ flexShrink: 0 }} />
                    <span>以下 {ucpdItemsFromReport.length} 项受系统保护，需在 Windows 设置确认：</span>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {ucpdItemsFromReport.map((it) => {
                      if (!("Ok" in it.outcome) || it.outcome.Ok.kind !== "ucpd_protected") {
                        return null;
                      }
                      const uri = it.outcome.Ok.deeplink.uri;
                      return (
                        <Button
                          key={it.target}
                          size="sm"
                          variant="secondary"
                          icon={<ExternalLink size={12} />}
                          onClick={() => api.openSettingsDeeplink(uri)}
                        >
                          {it.target}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="das-card">
                <div className="das-list-head das-grid-profile">
                  <span>类型</span>
                  <span>期望应用</span>
                  <span>当前应用</span>
                  <span>策略</span>
                  <span style={{ textAlign: "right" }}>操作</span>
                </div>

                {loadingDiff && !diff ? (
                  <div>
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="das-skeleton-row">
                        <div className="das-skel" style={{ width: 52, height: 22 }} />
                        <div className="das-skel" style={{ width: "26%", height: 14 }} />
                        <div className="das-skel" style={{ width: "26%", height: 14 }} />
                      </div>
                    ))}
                  </div>
                ) : (
                  (diff?.items ?? []).map((row) => {
                    const isDrifted = row.status === "drifted";
                    return (
                      <div
                        key={row.target}
                        className={`das-list-row das-grid-profile ${isDrifted ? "drifted" : ""}`}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span className="das-ext">{row.target}</span>
                        </div>

                        <div className="das-app-info">
                          <span className="das-app-name">{row.expected_display_name}</span>
                          {row.likely_ucpd_protected && (
                            <span style={{ fontSize: 11.5, color: "var(--warning)" }}>系统保护</span>
                          )}
                        </div>

                        <div className="das-app-info">
                          <span
                            className="das-app-name"
                            style={{
                              color: isDrifted ? "var(--danger)" : "var(--text-primary)",
                            }}
                          >
                            {row.actual_display_name ?? "未设置"}
                          </span>
                          {isDrifted && (
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                fontSize: 11.5,
                                color: "var(--danger)",
                              }}
                            >
                              <AlertTriangle size={11} /> 已变更
                            </span>
                          )}
                          {row.status === "matched" && (
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 3,
                                fontSize: 11.5,
                                color: "var(--success)",
                              }}
                            >
                              <Check size={11} strokeWidth={2.3} /> 一致
                            </span>
                          )}
                        </div>

                        <div>
                          <SelectMenu
                            size="sm"
                            width={106}
                            value={row.guard_mode}
                            options={GUARD_MODE_OPTIONS}
                            onChange={(v) => handleGuardModeChange(row, v)}
                          />
                        </div>

                        <div className="das-row-ops">
                          {isDrifted && (
                            <>
                              <Button
                                size="sm"
                                variant="danger-soft"
                                onClick={() => handleApplyAll(true, [row.target])}
                              >
                                恢复
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => handleAcceptActual(row)}
                                title="将当前应用保存为新期望"
                              >
                                接受
                              </Button>
                            </>
                          )}
                          {row.likely_ucpd_protected && (
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<ExternalLink size={13} />}
                              onClick={() => api.openSettingsDeeplink(row.deeplink.uri)}
                              title="打开 Windows 设置"
                              aria-label="打开 Windows 设置"
                            />
                          )}
                          <ConfirmPopover
                            message={`从配置中移除 ${row.target}？`}
                            confirmLabel="移除"
                            onConfirm={() => handleRemoveRule(row.target)}
                          >
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Trash2 size={13} />}
                              aria-label={`移除 ${row.target}`}
                            />
                          </ConfirmPopover>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <Modal
        open={deleteConfirmOpen}
        onClose={() => setDeleteConfirmOpen(false)}
        title="删除配置"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteConfirmOpen(false)}>
              取消
            </Button>
            <Button variant="danger" onClick={handleDeleteProfile}>
              删除
            </Button>
          </>
        }
      >
        <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
          确定删除「<strong>{currentProfile?.name}</strong>」？这不会更改系统当前的默认应用。
        </div>
      </Modal>
    </>
  );
}
