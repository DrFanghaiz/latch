import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Download,
  ExternalLink,
  FileCode2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { AppIcon } from "../components/AppIcon";
import { CATEGORY_LABELS } from "../types";
import { api } from "../api";
import { officeProfile, recommend, recommendedTargets } from "../recommended";
import type {
  AssocProfile,
  AssocSummary,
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
  associations: AssocSummary[];
  icons: Record<string, string>;
  profiles: AssocProfile[];
  activeProfileId: string | null;
  stateVersion: number;
  externalReport: BatchApplyReport | null;
  onConsumedExternalReport: () => void;
  onRefreshProfiles: () => Promise<void>;
  onRefreshSystem: () => void;
  onCreateNewRequest: () => void;
}

const GUARD_MODE_OPTIONS: { label: string; value: GuardMode }[] = [
  { label: "提醒", value: "notify" },
  { label: "自动恢复", value: "auto_restore" },
  { label: "仅记录", value: "record_only" },
];

const STATUS_ORDER: Record<DiffItem["status"], number> = {
  drifted: 0,
  unset: 1,
  target_missing: 2,
  matched: 3,
};

export function ProfilesPage({
  associations,
  icons,
  profiles,
  activeProfileId,
  stateVersion,
  externalReport,
  onConsumedExternalReport,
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
  const [renameOpen, setRenameOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);
  const [search, setSearch] = useState("");
  const [openTarget, setOpenTarget] = useState<string | null>(null);
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);
  const [preview, setPreview] = useState<ReturnType<typeof recommend> | null>(null);
  const [busy, setBusy] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const chosen = preview?.filter(({ app }) => !excluded.includes(app.app_key)) ?? [];
  const count = chosen.reduce((n, group) => n + group.targets.length, 0);

  const showPreset = async () => {
    setBusy(true);
    try {
      const groups = recommend(await api.getCategoryCandidates(recommendedTargets));
      if (!groups.length) {
        toast.warning("本机尚未找到匹配的常用程序，请改用保存当前配置。");
        return;
      }
      setExcluded([]);
      setPreview(groups);
    } catch (err) {
      toast.error(`读取本机应用失败：${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const savePreset = async () => {
    setBusy(true);
    try {
      let name = "日常办公";
      for (let i = 2; profiles.some((p) => p.name === name); i++) name = `日常办公 (${i})`;
      const saved = await api.saveProfile(officeProfile(chosen, name));
      setPreview(null);
      await onRefreshProfiles();
      setSearch("");
      setOnlyAbnormal(false);
      setSelectedId(saved.id);
      toast.success(`已创建「${name}」，请核对差异后再设为守护。`);
    } catch (err) {
      toast.error(`创建配置失败：${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!selectedId && profiles.length > 0) {
      setSelectedId(activeProfileId ?? profiles[0].id);
    } else if (selectedId && !profiles.some((p) => p.id === selectedId)) {
      setSelectedId(activeProfileId ?? profiles[0]?.id ?? null);
    }
  }, [profiles, activeProfileId, selectedId]);

  useEffect(() => {
    if (externalReport) {
      if (activeProfileId) {
        setSelectedId(activeProfileId);
      }
      setLastReport(externalReport);
      onConsumedExternalReport();
    }
  }, [externalReport, activeProfileId, onConsumedExternalReport]);

  const currentProfile = profiles.find((p) => p.id === selectedId) ?? null;

  const diffReqSeqRef = useRef(0);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  const loadDiff = useCallback(async (id: string) => {
    const seq = ++diffReqSeqRef.current;
    setLoadingDiff(true);
    try {
      const rep = await api.diffProfileById(id);
      if (seq !== diffReqSeqRef.current) return;
      setDiff(rep);
    } catch (err) {
      if (seq === diffReqSeqRef.current) {
        toast.error(`比对失败：${String(err)}`);
      }
    } finally {
      if (seq === diffReqSeqRef.current) {
        setLoadingDiff(false);
      }
    }
  }, []);

  useEffect(() => {
    setOpenTarget(null);
    setDiff(null);
    if (selectedId) {
      setLastReport(null);
      void loadDiff(selectedId);
    } else {
      diffReqSeqRef.current += 1;
      setLoadingDiff(false);
    }
  }, [selectedId, loadDiff]);

  // Auto-refresh when backend watchdog / tray / window switch-back / other views emit state changes
  useEffect(() => {
    if (stateVersion > 0 && selectedIdRef.current) {
      void loadDiff(selectedIdRef.current);
    }
  }, [stateVersion, loadDiff]);

  const sortedAndFilteredItems = useMemo(() => {
    if (!diff) return [];
    const q = search.trim().toLowerCase();
    return [...diff.items]
      .filter((it) => {
        if (onlyAbnormal && it.status === "matched") return false;
        if (!q) return true;
        return (
          it.target.toLowerCase().includes(q) ||
          it.expected_display_name.toLowerCase().includes(q) ||
          (it.actual_display_name ?? "").toLowerCase().includes(q) ||
          it.expected_prog_id.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const ord = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
        return ord !== 0 ? ord : a.target.localeCompare(b.target);
      });
  }, [diff, search, onlyAbnormal]);

  const sections = useMemo(() => {
    const groups = new Map<DiffItem["category"], Map<string, DiffItem[]>>();
    for (const item of sortedAndFilteredItems) {
      const apps = groups.get(item.category) ?? new Map<string, DiffItem[]>();
      const rows = apps.get(item.expected_display_name) ?? [];
      rows.push(item);
      apps.set(item.expected_display_name, rows);
      groups.set(item.category, apps);
    }
    return Array.from(groups);
  }, [sortedAndFilteredItems]);

  const appIcons = useMemo(() => {
    const map = new Map<string, string>();
    for (const app of associations) {
      const icon = app.resolved_icon && icons[app.resolved_icon];
      if (!icon) continue;
      if (app.effective_prog_id) map.set(app.effective_prog_id, icon);
      if (app.display_name) map.set(app.display_name, icon);
    }
    return map;
  }, [associations, icons]);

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

  const handleAcceptFallback = async (item: DiffItem, fallbackProgId: string) => {
    if (!currentProfile) return;
    try {
      await api.upsertRuleInProfile(currentProfile.id, item.target, {
        prog_id: fallbackProgId,
        display_name: item.expected_display_name,
        executable_hint: currentProfile.rules[item.target]?.executable_hint ?? null,
        guard_mode: item.guard_mode,
      });
      toast.success(`已将 ${item.target} 替换为本机程序 (${fallbackProgId})`);
      await onRefreshProfiles();
      await loadDiff(currentProfile.id);
    } catch (err) {
      toast.error(`替换失败：${String(err)}`);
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
      if (item.likely_ucpd_protected && mode === "auto_restore") {
        toast.info("此格式受系统保护，若被拦截将转为提醒并引导系统设置");
      }
      await onRefreshProfiles();
      await loadDiff(currentProfile.id);
    } catch (err) {
      toast.error(`更新策略失败：${String(err)}`);
    }
  };

  const handleBatchGuardMode = async (mode: GuardMode) => {
    if (!currentProfile) return;
    const label = GUARD_MODE_OPTIONS.find((o) => o.value === mode)?.label ?? mode;
    try {
      await api.batchUpdateGuardMode(currentProfile.id, mode);
      toast.success(`已将全部规则策略设为「${label}」`);
      await onRefreshProfiles();
      await loadDiff(currentProfile.id);
    } catch (err) {
      toast.error(`批量更新策略失败：${String(err)}`);
    }
  };

  const openRenameModal = () => {
    if (!currentProfile) return;
    setEditName(currentProfile.name);
    setEditDesc(currentProfile.description ?? "");
    setRenameOpen(true);
  };

  const handleRenameSubmit = async () => {
    if (!currentProfile || !editName.trim()) {
      toast.warning("请输入配置名称");
      return;
    }
    setSavingMeta(true);
    try {
      await api.updateProfileMeta(currentProfile.id, editName.trim(), editDesc.trim());
      toast.success("已更新配置信息");
      setRenameOpen(false);
      await onRefreshProfiles();
    } catch (err) {
      toast.error(`保存失败：${String(err)}`);
    } finally {
      setSavingMeta(false);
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
  const totalAbnormalCount = pendingRestoreCount + (diff?.missing_target_count ?? 0);

  return (
    <>
      <header className="das-header">
        <div className="das-header-inner">
          <div className="das-header-left">
            <h1 className="das-page-title">配置</h1>
          </div>
          <div className="das-header-actions">
            {profiles.length > 0 && (
              <Button variant="secondary" loading={busy} onClick={showPreset}>内置推荐</Button>
            )}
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
                    key: "rename",
                    label: "重命名 / 编辑备注",
                    icon: <Pencil size={14} />,
                    onClick: openRenameModal,
                  },
                  {
                    key: "mode-notify",
                    label: "全部策略 → 提醒",
                    icon: <SlidersHorizontal size={14} />,
                    separatorBefore: true,
                    onClick: () => handleBatchGuardMode("notify"),
                  },
                  {
                    key: "mode-auto",
                    label: "全部策略 → 自动恢复",
                    icon: <SlidersHorizontal size={14} />,
                    onClick: () => handleBatchGuardMode("auto_restore"),
                  },
                  {
                    key: "mode-record",
                    label: "全部策略 → 仅记录",
                    icon: <SlidersHorizontal size={14} />,
                    onClick: () => handleBatchGuardMode("record_only"),
                  },
                  {
                    key: "export-json",
                    label: "导出 JSON",
                    icon: <Download size={14} />,
                    separatorBefore: true,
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
                <div className="das-empty-title">日常办公</div>
                <div className="das-empty-desc">
                  根据本机应用推荐文档、图片、影音和压缩包的打开方式。
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <Button variant="primary" loading={busy} onClick={showPreset}>
                    预览推荐配置
                  </Button>
                  <Button variant="secondary" onClick={onCreateNewRequest}>
                    保存当前配置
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
                  {(totalAbnormalCount > 0 || onlyAbnormal) && (
                    <Button
                      size="sm"
                      variant={onlyAbnormal ? "danger-soft" : "secondary"}
                      onClick={() => setOnlyAbnormal((v) => !v)}
                    >
                      {onlyAbnormal ? "显示全部" : `仅看异常 (${totalAbnormalCount})`}
                    </Button>
                  )}

                  <div className="das-search" style={{ width: 175 }}>
                    <span className="das-search-icon">
                      <Search size={14} />
                    </span>
                    <input
                      type="text"
                      className="das-search-input"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="筛选规则"
                    />
                    {search && (
                      <button
                        type="button"
                        className="das-search-clear"
                        onClick={() => setSearch("")}
                        aria-label="清空"
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>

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
                    {pendingRestoreCount > 0 ? `恢复全部 (${pendingRestoreCount})` : totalAbnormalCount ? "程序缺失" : "全部一致"}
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
                  {diff.unset_count > 0 && (
                    <>
                      <div className="das-metric-sep" />
                      <div className="das-metric">
                        <span className="das-metric-num danger">{diff.unset_count}</span>
                        <span className="das-metric-label">已清空</span>
                      </div>
                    </>
                  )}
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
              ) : sortedAndFilteredItems.length === 0 ? (
                <div className="das-empty">
                  <div className="das-empty-title">无匹配规则</div>
                  <div className="das-empty-desc">调整筛选条件查看其他规则。</div>
                </div>
              ) : (
                sections.map(([category, apps]) => (
                  <section key={category} className="das-format-section">
                    <h2>{CATEGORY_LABELS[category]} <span>{Array.from(apps.values()).reduce((n, rows) => n + rows.length, 0)}</span></h2>
                    <div className="das-card das-format-grid">
                      {Array.from(apps, ([name, rows]) => {
                        const row = rows.find((r) => r.target === openTarget);
                        const wide = row || apps.size === 1 || rows.length >= 5;
                        const byCurrent = new Map<string, DiffItem[]>();
                        for (const item of rows) {
                          const label = item.status === "drifted" ? item.actual_display_name ?? "未设置" : "";
                          const formats = byCurrent.get(label) ?? [];
                          formats.push(item);
                          byCurrent.set(label, formats);
                        }
                        const icon = appIcons.get(rows[0].expected_prog_id) ?? appIcons.get(name);
                        return (
                          <div key={name} className={`das-format-group${wide ? " wide" : ""}`}>
                            <div className="das-app" title={`期望应用 · ${name}`}>
                              <AppIcon size={22} dataUrl={icon} />
                              <span className="das-app-name">{name}</span>
                            </div>
                            <div className="das-formats">
                              {Array.from(byCurrent, ([label, items]) => (
                                <div className="das-formats" key={label}>
                                  {label && <span className="das-rule-current">当前 {label}</span>}
                                  {items.map((item) => {
                                    const missing = item.status === "target_missing";
                                    const changed = item.status === "drifted" || item.status === "unset";
                                    const current = item.actual_display_name ?? "未设置";
                                    const mode = GUARD_MODE_OPTIONS.find((o) => o.value === item.guard_mode)?.label;
                                    return (
                                      <div key={item.target} className={`das-format${changed ? " changed" : missing ? " missing" : ""}`}>
                                        <button type="button" className="das-format-name"
                                          aria-expanded={row === item}
                                          title={`${item.target} · 期望 ${name} · 当前 ${current} · ${mode}，点击编辑规则`}
                                          onClick={() => setOpenTarget(row === item ? null : item.target)}>
                                          {item.status === "matched" && <Check size={12} aria-label="一致" />}
                                          {item.target}
                                          {item.status === "unset" && <span>已清空</span>}
                                          {missing && <span>程序缺失</span>}
                                          {item.guard_mode !== "notify" && <span>{mode}</span>}
                                        </button>
                                        {changed && (
                                          <button type="button" disabled={applying}
                                            title={`恢复 ${item.target} 为 ${name}`}
                                            onClick={() => handleApplyAll(true, [item.target])}>
                                            <RotateCcw size={12} />
                                          </button>
                                        )}
                                        {item.likely_ucpd_protected && (
                                          <button type="button" className="das-format-shield"
                                            onClick={() => api.openSettingsDeeplink(item.deeplink.uri)}
                                            title={`${item.target} 可能受系统保护，在 Windows 设置中打开`}>
                                            <Shield size={12} />
                                          </button>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              ))}
                            </div>
                            {row && (
                              <div className="das-rule-detail">
                                <strong>{row.target}</strong>
                                <span>当前 {row.actual_display_name ?? "未设置"}</span>
                                <span>守护策略</span>
                                <SelectMenu
                                  size="sm"
                                  width={106}
                                  value={row.guard_mode}
                                  options={GUARD_MODE_OPTIONS}
                                  onChange={(v) => handleGuardModeChange(row, v)}
                                />
                                {row.status === "drifted" && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => handleAcceptActual(row)}
                                    title="将当前应用保存为新期望"
                                  >
                                    接受
                                  </Button>
                                )}
                                {row.status === "target_missing" && row.fallback_suggestions.length > 0 && (
                                  <Button
                                    size="sm"
                                    variant="soft"
                                    onClick={() =>
                                      handleAcceptFallback(row, row.fallback_suggestions[0])
                                    }
                                    title={`替换为本机已安装的 ${row.fallback_suggestions[0]}`}
                                  >
                                    匹配本机
                                  </Button>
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
                                <Button variant="ghost" size="sm" icon={<X size={14} />}
                                  aria-label="收起规则" onClick={() => setOpenTarget(null)} />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))
              )}
            </>
          )}
        </div>
      </div>

      <Modal
        open={preview !== null}
        onClose={() => { if (!busy) setPreview(null); }}
        title="日常办公 · 内置推荐"
        footer={<>
          <Button variant="ghost" disabled={busy} onClick={() => setPreview(null)}>取消</Button>
          <Button variant="primary" loading={busy} disabled={!count} onClick={savePreset}>
            创建配置（{count} 项）
          </Button>
        </>}
      >
        <div>仅列出本机已匹配的格式。创建后默认仅提醒，不会切换守护配置或修改系统。</div>
        <div style={{ maxHeight: "48vh", overflowY: "auto" }}>
          {preview?.map(({ app, targets }) => (
            <label key={app.app_key} style={{ display: "flex", gap: 10, padding: "7px 0", cursor: "pointer" }}>
              <input type="checkbox" checked={!excluded.includes(app.app_key)}
                onChange={(e) => setExcluded(e.target.checked
                  ? excluded.filter((key) => key !== app.app_key) : [...excluded, app.app_key])} />
              <span><strong>{app.display_name}</strong>
                <span style={{ display: "block", fontSize: 12, opacity: 0.75 }}>{targets.join("  ")}</span>
              </span>
            </label>
          ))}
        </div>
      </Modal>

      <Modal
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="编辑配置信息"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={savingMeta} onClick={handleRenameSubmit}>
              保存
            </Button>
          </>
        }
      >
        <div className="das-field">
          <label className="das-field-label" htmlFor="das-edit-name">
            名称
          </label>
          <input
            id="das-edit-name"
            className="das-input"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            placeholder="配置名称"
          />
        </div>
        <div className="das-field">
          <label className="das-field-label" htmlFor="das-edit-desc">
            备注（可选）
          </label>
          <input
            id="das-edit-desc"
            className="das-input"
            value={editDesc}
            onChange={(e) => setEditDesc(e.target.value)}
            placeholder="简短说明用途"
          />
        </div>
      </Modal>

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
