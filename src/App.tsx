import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FileUp,
  ClipboardCheck,
  History,
  Layers,
  RefreshCw,
  Search,
  Settings,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "./api";
import { useI18n } from "./i18n";
import { applyIssueSummary } from "./utils/applyFeedback";
import {
  allRecommendedTargets,
  buildPresetProfile,
  PRESET_LIST,
  PRESET_TEMPLATES,
  recommendForPreset,
  type PresetKey,
} from "./recommended";
import {
  type AppSettings,
  type AssocCategory,
  type AssocProfile,
  type AssociationRule,
  type AssocSummary,
  type CategoryAppOption,
  type DiffItem,
  type DiffReport,
  type GuardMode,
  type SystemEnv,
} from "./types";
import { Button, Modal, SegmentedControl, Switch, Toaster, toast } from "./components/ui";
import { ProfilePopover } from "./components/ProfilePopover";
import { InterceptionStage } from "./components/InterceptionStage";
import { DefaultCheckModal } from "./components/DefaultCheckModal";
import { LatchLedger, filterAssociations, type LatchFilter } from "./components/LatchLedger";
import { LatchInspector } from "./components/LatchInspector";
import { AppActionsSheet, type AppGroupRef } from "./components/AppActionsSheet";
import { ApplyPreviewModal } from "./components/ApplyPreviewModal";
import { MissingAppsModal } from "./components/MissingAppsModal";
import { ImportMergeModal } from "./components/ImportMergeModal";
import { CleanupSheet } from "./components/CleanupSheet";
import { CategoryBatchSheet } from "./components/CategoryBatchSheet";
import { RecordsSheet } from "./components/RecordsSheet";
import { PortableSheet } from "./components/PortableSheet";
import { SettingsSheet } from "./components/SettingsSheet";

export type ThemeMode = "system" | "light" | "dark";
const THEME_STORAGE_KEY = "latch-theme-mode";

function readStoredTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // ignore storage failures
  }
  return "system";
}

export default function App() {
  const { tr, categoryLabel, localeMode } = useI18n();
  const [themeMode, setThemeMode] = useState<ThemeMode>(readStoredTheme);
  const [env, setEnv] = useState<SystemEnv | null>(null);
  const [settings, setSettings] = useState<AppSettings>({
    active_profile_id: null,
    close_to_tray: true,
    watchdog_enabled: true,
    autostart_enabled: false,
    popup_alert_enabled: true,
  });
  const [snoozeSecs, setSnoozeSecs] = useState(0);
  const [stateVersion, setStateVersion] = useState(0);

  const [associations, setAssociations] = useState<AssocSummary[]>([]);
  const [includeAllUser, setIncludeAllUser] = useState(false);
  const [loadingAssoc, setLoadingAssoc] = useState(false);
  const [icons, setIcons] = useState<Record<string, string>>({});

  const [profiles, setProfiles] = useState<AssocProfile[]>([]);
  const [activeDiff, setActiveDiff] = useState<DiffReport | null>(null);
  const [profileLoadFailed, setProfileLoadFailed] = useState(false);

  // Canvas filters & selection
  const [selectedCat, setSelectedCat] = useState<AssocCategory | "all">("all");
  const [latchFilter, setLatchFilter] = useState<LatchFilter>("all");
  const [search, setSearch] = useState("");
  const [inspectorTarget, setInspectorTarget] = useState<string | null>(null);
  const [selectedApp, setSelectedApp] = useState<AppGroupRef | null>(null);

  // Recovery states
  const [applyPreview, setApplyPreview] = useState<{ targets: string[]; label?: string } | null>(null);
  const [missingScope, setMissingScope] = useState<string[] | null>(null);
  const [checkOpen, setCheckOpen] = useState(false);
  const [checkSaving, setCheckSaving] = useState(false);
  const [undoLatest, setUndoLatest] = useState(false);
  const [missingWizardOpen, setMissingWizardOpen] = useState(false);
  const [restoringAll, setRestoringAll] = useState(false);
  const [restoringOne, setRestoringOne] = useState<string | null>(null);

  // Drag & drop file overlay state
  const [dragPaths, setDragPaths] = useState<string[] | null>(null);

  // Secondary tool sheets
  const [batchOpen, setBatchOpen] = useState(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [portableOpen, setPortableOpen] = useState(false);
  const [portablePrefillExt, setPortablePrefillExt] = useState<string | null>(null);
  const [portablePrefillExe, setPortablePrefillExe] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);

  // Import & merge preview modal
  const [importPreviewPath, setImportPreviewPath] = useState<string | null>(null);
  const [importPreviewProfile, setImportPreviewProfile] = useState<AssocProfile | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  // Profile modals (Capture, Built-in Preset Preview, Rename, Delete)
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureMode, setCaptureMode] = useState<"update" | "new">("new");
  const [captureScope, setCaptureScope] = useState<"all" | "category">("all");
  const [captureSetActive, setCaptureSetActive] = useState(true);
  const [captureName, setCaptureName] = useState("");
  const [captureDesc, setCaptureDesc] = useState("");
  const [capturing, setCapturing] = useState(false);

  const [presetOpen, setPresetOpen] = useState(false);
  const [presetKey, setPresetKey] = useState<PresetKey>("office");
  const [presetPool, setPresetPool] = useState<CategoryAppOption[] | null>(null);
  const [presetExcluded, setPresetExcluded] = useState<string[]>([]);
  const [presetBusy, setPresetBusy] = useState(false);

  const [renameOpen, setRenameOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themeMode);
    } catch {
      // ignore
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = themeMode === "system" ? (mq.matches ? "dark" : "light") : themeMode;
      document.documentElement.dataset.theme = resolved;
    };
    apply();
    if (themeMode === "system") {
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [themeMode]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    api.setAlertPreferences(
      themeMode === "system" ? null : themeMode === "dark",
      localeMode === "system" ? null : localeMode === "en"
    ).catch((err) => toast.error(tr(`无法保存提醒偏好，${err}`, `Could not save alert preferences. ${err}`)));
  }, [themeMode, localeMode, tr]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"]')) return;
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "z" &&
          !(e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("input,textarea,select")))) {
        e.preventDefault();
        setUndoLatest(true);
        setRecordsOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (
        e.key === "/" &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const includeAllUserRef = useRef(includeAllUser);
  includeAllUserRef.current = includeAllUser;

  const iconsRef = useRef<Record<string, string>>({});
  const scanPending = useRef(false);
  const activeIdRef = useRef<string | null>(null);
  const profileInFlightRef = useRef<Promise<DiffReport | null> | null>(null);
  const profilePendingRef = useRef(false);

  const scanWorkspace = useCallback(async (allUser: boolean) => {
    setLoadingAssoc(true);
    try {
      const { associations: list, comparison } = await api.scanWorkspace(allUser);
      if (scanPending.current || allUser !== includeAllUserRef.current) return;
      setAssociations(list);
      const missingSpecs = Array.from(
        new Set(
          list
            .map((a) => a.resolved_icon)
            .filter(
              (s): s is string =>
                typeof s === "string" && s.length > 0 && !(s in iconsRef.current)
            )
        )
      );
      if (missingSpecs.length > 0) {
        api
          .getIconsBatch(missingSpecs)
          .then((map) => {
            if (Object.keys(map).length === 0) return;
            setIcons((prev) => {
              const next = { ...prev, ...map };
              iconsRef.current = next;
              return next;
            });
          })
          .catch((err) => console.warn("无法加载软件图标", err));
      }
      return comparison;
    } catch (err) {
      if (!scanPending.current) {
        toast.error(tr(`无法读取默认应用，${err}`, `Could not read default apps. ${err}`));
      }
    } finally {
      if (!scanPending.current) setLoadingAssoc(false);
    }
  }, [tr]);

  const loadProfilesAndDiff = useCallback((scan = false) => {
    if (scan) scanPending.current = true;
    if (profileInFlightRef.current) {
      profilePendingRef.current = true;
      return profileInFlightRef.current;
    }

    // Coalesce focus and backend events. All callers wait for the latest comparison.
    const refresh = async () => {
      let diff: DiffReport | null = null;
      do {
        profilePendingRef.current = false;
        try {
          const withScan = scanPending.current;
          scanPending.current = false;
          const [profs, curSettings, snooze, comparison] = await Promise.all([
            api.listProfiles(),
            api.getAppSettings(),
            api.getWatchdogSnoozeRemaining(),
            withScan ? scanWorkspace(includeAllUserRef.current) : undefined,
          ]);
          if (profilePendingRef.current) continue;
          const id = curSettings.active_profile_id;
          const switching = id !== activeIdRef.current;
          if (switching) {
            activeIdRef.current = id;
            setProfiles(profs);
            setActiveDiff(null);
            setApplyPreview(null);
            setMissingWizardOpen(false);
            setImportPreviewPath(null);
            setImportPreviewProfile(null);
            setBatchOpen(false);
            setSelectedApp(null);
            setRenameOpen(false);
            setDeleteOpen(false);
            setCaptureOpen(false);
            setLatchFilter("all");
          }
          setSettings(curSettings);
          setSnoozeSecs(snooze);
          const profile = profs.find((p) => p.id === id);
          if (id && !profile) throw new Error(tr("找不到已启用的配置", "Active profile not found"));
          if (comparison && "Err" in comparison) throw new Error(comparison.Err);
          const cached = comparison?.Ok;
          diff = !id ? null : cached?.id === id && cached.updated_at === profile?.updated_at
            ? cached.view
            : await api.diffProfileById(id);
          if (profilePendingRef.current) continue;
          // Publish edited rules and their comparison together, including same-ID refreshes.
          if (!switching) setProfiles(profs);
          setActiveDiff(diff);
          setProfileLoadFailed(false);
        } catch (err) {
          if (profilePendingRef.current) continue;
          diff = null;
          setActiveDiff(null);
          setProfileLoadFailed(true);
          setApplyPreview(null);
          setMissingWizardOpen(false);
          toast.error(tr(`无法加载配置，${err}`, `Could not load profiles. ${err}`));
        }
      } while (profilePendingRef.current);
      profileInFlightRef.current = null;
      return diff;
    };
    profileInFlightRef.current = refresh();
    return profileInFlightRef.current;
  }, [tr, scanWorkspace]);

  const syncFromSystem = useCallback(() => {
    setStateVersion((v) => v + 1);
    void loadProfilesAndDiff(true);
  }, [loadProfilesAndDiff]);

  useEffect(() => {
    api.getSystemEnv().then(setEnv).catch((err) => toast.error(tr(`无法读取系统信息，${err}`, `Could not read system information. ${err}`)));
  }, [tr]);

  useEffect(() => {
    void loadProfilesAndDiff(true);
  }, [includeAllUser, loadProfilesAndDiff]);

  useEffect(() => {
    let disposed = false;
    let unlistenState: (() => void) | null = null;
    let unlistenFocus: (() => void) | null = null;
    let hadBlur = false;
    let lastFocusSyncAt = 0;

    const triggerFocusSync = () => {
      const now = Date.now();
      if (now - lastFocusSyncAt < 250) return;
      lastFocusSyncAt = now;
      syncFromSystem();
    };

    api.onBackendStateChanged(syncFromSystem).then((fn) => {
      if (disposed) fn();
      else unlistenState = fn;
    });

    api.onWindowFocused(triggerFocusSync).then((fn) => {
      if (disposed) fn();
      else unlistenFocus = fn;
    });

    const onBlur = () => {
      hadBlur = true;
    };
    const onFocus = () => {
      if (!hadBlur) return;
      hadBlur = false;
      triggerFocusSync();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        hadBlur = true;
      } else if (document.visibilityState === "visible" && hadBlur) {
        hadBlur = false;
        triggerFocusSync();
      }
    };

    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      disposed = true;
      unlistenState?.();
      unlistenFocus?.();
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [syncFromSystem]);

  // Native file drag-and-drop: drop any file to change its default app, or drop `.exe` to add portable app
  useEffect(() => {
    let disposed = false;
    let unlistenDrop: (() => void) | null = null;

    const handleDroppedPaths = (paths: string[]) => {
      setDragPaths(null);
      const first = paths.find((p) => p && p.trim().length > 0);
      if (!first) return;
      const base = first.split(/[\\/]/).pop() ?? "";
      const dotIdx = base.lastIndexOf(".");
      if (dotIdx <= 0 || dotIdx === base.length - 1) {
        toast.warning(tr("请拖入带扩展名的文件，例如 .pdf 或 .mp4", "Drop a file with an extension such as .pdf or .mp4"));
        return;
      }
      const ext = base.slice(dotIdx).toLowerCase();
      if (ext === ".exe") {
        setPortablePrefillExt(null);
        setPortablePrefillExe(first);
        setPortableOpen(true);
        toast.info(tr(`已填入 ${base} 的路径，请确认后添加`, `Path filled in for ${base}. Review before adding.`));
      } else {
        setSelectedApp(null);
        setInspectorTarget(ext);
      }
    };

    api
      .onDragDropEvent({
        onEnter: (paths) => setDragPaths(paths),
        onDrop: handleDroppedPaths,
        onLeave: () => setDragPaths(null),
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenDrop = fn;
      });

    return () => {
      disposed = true;
      unlistenDrop?.();
    };
  }, [tr]);

  useEffect(() => {
    if (snoozeSecs <= 0) return;
    const t = window.setInterval(() => {
      setSnoozeSecs((prev) => (prev <= 15 ? 0 : prev - 15));
    }, 15000);
    return () => window.clearInterval(t);
  }, [snoozeSecs > 0]);

  useEffect(() => {
    const pauses = activeDiff?.paused_targets;
    if (!pauses || !Object.keys(pauses).length) return;
    const started = Date.now();
    const timer = window.setTimeout(() => {
      const elapsed = Math.round((Date.now() - started) / 1000);
      if (Object.values(pauses).some((s) => s <= elapsed)) {
        void loadProfilesAndDiff();
        return;
      }
      setActiveDiff((prev) => prev?.paused_targets === pauses ? {
        ...prev,
        paused_targets: Object.fromEntries(Object.entries(pauses).map(([t, s]) => [t, s - elapsed])),
      } : prev);
    }, Math.min(60, ...Object.values(pauses)) * 1000);
    return () => window.clearTimeout(timer);
  }, [activeDiff?.paused_targets, loadProfilesAndDiff]);

  const activeProfile =
    profiles.find((p) => p.id === settings.active_profile_id) ?? null;

  const diffMap = useMemo(() => {
    const m = new Map<string, DiffItem>();
    if (activeDiff) {
      for (const it of activeDiff.items) {
        m.set(it.target, it);
      }
    }
    return m;
  }, [activeDiff]);

  const abnormalItems = useMemo(() => {
    if (!activeDiff) return [];
    const order: Record<DiffItem["status"], number> = {
      drifted: 0,
      unset: 1,
      target_missing: 2,
      matched: 3,
    };
    return activeDiff.items
      .filter((i) => i.status !== "matched")
      .sort((a, b) => order[a.status] - order[b.status] || a.target.localeCompare(b.target));
  }, [activeDiff]);

  const filteredAssociations = useMemo(
    () => filterAssociations(associations, diffMap, selectedCat, activeDiff ? latchFilter : "all", search),
    [associations, diffMap, selectedCat, activeDiff, latchFilter, search]
  );
  const hasScope = Boolean(search.trim() || selectedCat !== "all" || (activeDiff && latchFilter !== "all"));
  const scopedAbnormal = useMemo(() => {
    if (!hasScope) return abnormalItems;
    const visible = new Set(filteredAssociations.map((a) => a.target));
    return abnormalItems.filter((item) => visible.has(item.target));
  }, [abnormalItems, filteredAssociations, hasScope]);
  const previewItems = useMemo(() => scopedAbnormal.filter((item) =>
    applyPreview?.targets.includes(item.target)), [scopedAbnormal, applyPreview]);
  const missingItems = useMemo(
    () => abnormalItems.filter((item) => item.status === "target_missing" &&
      (!missingScope || missingScope.includes(item.target))),
    [abnormalItems, missingScope]
  );
  const clearScope = () => {
    setSearch("");
    setSelectedCat("all");
    setLatchFilter("all");
  };

  const validAllTargets = useMemo(
    () => associations.filter((a) => Boolean(a.effective_prog_id)).map((a) => a.target),
    [associations]
  );

  const validCategoryTargets = useMemo(
    () =>
      selectedCat === "all"
        ? validAllTargets
        : associations
            .filter((a) => a.category === selectedCat && Boolean(a.effective_prog_id))
            .map((a) => a.target),
    [associations, selectedCat, validAllTargets]
  );

  // Recovery handlers
  const handleConfirmRestoreSelected = async (targets: string[]) => {
    if (!activeProfile || !activeDiff || restoringAll || restoringOne || targets.length === 0) return;
    setRestoringAll(true);
    try {
      const expected = Object.fromEntries(targets.map((t) => [t, activeProfile.rules[t].prog_id]));
      const rep = await api.applyProfileById(activeProfile.id, true, targets, expected);
      setApplyPreview(null);
      const issues = applyIssueSummary(rep, tr);
      if (issues) {
        toast.warning(rep.applied_count ? tr(`已按「${activeProfile.name}」更改 ${rep.applied_count} 项，${issues}`, `Applied “${activeProfile.name}” to ${rep.applied_count} formats. ${issues}`) : issues);
      } else if (rep.applied_count > 0) {
        toast.success(tr(`已按「${activeProfile.name}」更改 ${rep.applied_count} 项默认应用`, `Applied “${activeProfile.name}” to ${rep.applied_count} formats`));
      } else {
        toast.info(tr("所选格式已与配置一致", "Selected formats already match"));
      }
      syncFromSystem();
    } catch (err) {
      toast.error(tr(`未能按配置更改默认应用，${err}`, `Could not apply the profile. ${err}`));
    } finally {
      setRestoringAll(false);
    }
  };

  const handleRestoreOne = async (item: DiffItem) => {
    if (!activeProfile || restoringAll || restoringOne) return;
    setRestoringOne(item.target);
    try {
      const rep = await api.applyProfileById(activeProfile.id, true, [item.target], {
        [item.target]: item.expected_prog_id,
      });
      if (rep.failed_count || rep.missing_target_count) {
        toast.warning(`${item.target} · ${applyIssueSummary(rep, tr)}`);
        syncFromSystem();
      } else if (rep.applied_count > 0) {
        toast.success(tr(`${item.target} 已按配置改为 ${item.expected_display_name}`, `${item.target} now uses ${item.expected_display_name} from the profile`));
        syncFromSystem();
      } else if (rep.ucpd_protected_count > 0) {
        syncFromSystem();
        toast.warning(tr(`请在 Windows 设置中为 ${item.target} 选择 ${item.expected_display_name}`, `Choose ${item.expected_display_name} for ${item.target} in Windows Settings`));
        await api.openSettingsDeeplink(item.deeplink.uri).catch((err) =>
          toast.error(tr(`无法打开 Windows 设置，${err}`, `Could not open Windows Settings. ${err}`))
        );
      } else {
        toast.info(tr(`${item.target} 已与配置一致`, `${item.target} already matches the profile`));
      }
    } catch (err) {
      toast.error(tr(`未能按配置更改默认应用，${err}`, `Could not apply the profile. ${err}`));
    } finally {
      setRestoringOne(null);
    }
  };

  const handleAcceptActual = async (item: DiffItem) => {
    if (!activeProfile || !item.actual_prog_id) return;
    try {
      const assoc = associations.find((a) => a.target === item.target);
      await api.upsertRuleInProfile(activeProfile.id, item.target, {
        ...activeProfile.rules[item.target],
        prog_id: item.actual_prog_id,
        display_name: item.actual_display_name ?? item.actual_prog_id,
        executable_hint: assoc?.executable
          ? assoc.executable.split(/[\\/]/).pop() ?? null
          : null,
        guard_mode: item.guard_mode,
      });
      const name = item.actual_display_name ?? item.actual_prog_id;
      toast.success(tr(`已将 ${item.target} 当前使用的 ${name} 存入「${activeProfile.name}」`, `Saved ${name} for ${item.target} in “${activeProfile.name}”`));
      syncFromSystem();
    } catch (err) {
      toast.error(tr(`无法更新配置，${err}`, `Could not update the profile. ${err}`));
    }
  };

  // Profile management handlers
  const handleSelectProfile = async (id: string | null) => {
    try {
      await api.setActiveProfile(id);
      if (id) {
        const p = profiles.find((x) => x.id === id);
        toast.success(tr(`已启用配置「${p?.name ?? ""}」`, `Activated “${p?.name ?? ""}”`));
      } else {
        toast.info(tr("已停用配置，默认应用保持不变", "Profile deactivated. Windows defaults are unchanged."));
      }
      await loadProfilesAndDiff();
    } catch (err) {
      toast.error(tr(`无法切换配置，${err}`, `Could not switch profiles. ${err}`));
    }
  };

  const openCaptureModal = (forceAll = false) => {
    setCaptureMode(activeProfile ? "update" : "new");
    setCaptureScope(forceAll || selectedCat === "all" ? "all" : "category");
    setCaptureSetActive(!activeProfile);
    setCaptureName(activeProfile ? tr(`${activeProfile.name}（当前）`, `${activeProfile.name} (current)`) : tr("日常配置", "Everyday"));
    setCaptureDesc("");
    setCaptureOpen(true);
  };

  const handleCaptureSubmit = async () => {
    const targets = captureScope === "all" ? validAllTargets : validCategoryTargets;
    if (targets.length === 0) {
      toast.warning(tr("所选格式尚未设置默认应用", "The selected formats have no default apps"));
      return;
    }
    if (captureMode === "update" && activeProfile) {
      setCapturing(true);
      try {
        await api.mergeCaptureIntoProfile(activeProfile.id, targets);
        toast.success(tr(`已用当前打开方式更新「${activeProfile.name}」`, `Updated “${activeProfile.name}” with current defaults`));
        setCaptureOpen(false);
        await loadProfilesAndDiff();
      } catch (err) {
        toast.error(tr(`无法更新配置，${err}`, `Could not update the profile. ${err}`));
      } finally {
        setCapturing(false);
      }
      return;
    }

    if (!captureName.trim()) {
      toast.warning(tr("请输入配置名称", "Enter a profile name"));
      return;
    }
    setCapturing(true);
    try {
      const created = await api.captureProfile(
        captureName.trim(),
        captureDesc.trim(),
        targets,
        captureSetActive
      );
      toast.success(
        captureSetActive
          ? tr(`已保存并启用「${created.name}」`, `Saved and activated “${created.name}”`)
          : tr(`已另存为「${created.name}」`, `Saved as “${created.name}”`)
      );
      setCaptureOpen(false);
      await loadProfilesAndDiff();
    } catch (err) {
      toast.error(tr(`无法保存配置，${err}`, `Could not save the profile. ${err}`));
    } finally {
      setCapturing(false);
    }
  };

  const handleOpenPreset = async () => {
    setPresetBusy(true);
    try {
      const pool = await api.getCategoryCandidates(allRecommendedTargets);
      setPresetPool(pool);
      setPresetKey("office");
      setPresetExcluded([]);
      setPresetOpen(true);
    } catch (err) {
      toast.error(tr(`无法读取本机应用，${err}`, `Could not load installed apps. ${err}`));
    } finally {
      setPresetBusy(false);
    }
  };

  const presetPreview = useMemo(
    () => (presetPool ? recommendForPreset(presetPool, presetKey) : []),
    [presetPool, presetKey]
  );

  const chosenPresetGroups = presetPreview.filter(
    ({ app }) => !presetExcluded.includes(app.app_key)
  );
  const chosenPresetCount = chosenPresetGroups.reduce((n, g) => n + g.targets.length, 0);

  const handleSavePreset = async (activateImmediately: boolean) => {
    setPresetBusy(true);
    try {
      const baseName = PRESET_TEMPLATES[presetKey].name;
      let name = baseName;
      for (let i = 2; profiles.some((p) => p.name === name); i++) {
        name = `${baseName} (${i})`;
      }
      const saved = await api.saveProfile(
        buildPresetProfile(chosenPresetGroups, presetKey, name)
      );
      if (activateImmediately) {
        await api.setActiveProfile(saved.id);
      }
      setPresetOpen(false);
      await loadProfilesAndDiff();
      toast.success(
        activateImmediately
          ? tr(`已保存并启用「${name}」，默认应用保持不变`, `Activated “${name}”. Defaults are unchanged.`)
          : tr(`已保存「${name}」，可在左上角启用`, `Saved “${name}”. Activate it in the profile menu.`)
      );
    } catch (err) {
      toast.error(tr(`无法创建配置，${err}`, `Could not create the profile. ${err}`));
    } finally {
      setPresetBusy(false);
    }
  };

  const handleSaveCheck = async (profile: AssocProfile) => {
    setCheckSaving(true);
    try {
      let name = profile.name;
      for (let i = 2; profiles.some((p) => p.name === name); i++) name = `${profile.name} (${i})`;
      const saved = await api.saveProfile({ ...profile, name });
      await api.setActiveProfile(saved.id);
      setCheckOpen(false);
      clearScope();
      const diff = await loadProfilesAndDiff();
      if (!diff || activeIdRef.current !== saved.id) return;
      const targets = diff.items
        .filter((item) => item.status === "drifted" || item.status === "unset")
        .map((item) => item.target);
      toast.success(tr(`已启用「${name}」，默认应用保持不变`, `Activated “${name}”. Defaults are unchanged.`));
      if (targets.length) setApplyPreview({ targets, label: tr("体检所选格式", "Selected during check") });
    } finally {
      setCheckSaving(false);
    }
  };

  const handleImportJson = async () => {
    const path = isTauriRuntime()
      ? await api.pickFile(tr("导入配置 JSON", "Import Profile JSON"), ["json"])
      : "mock-import.json";
    if (!path) return;
    try {
      const preview = await api.readProfilePreview(path);
      setImportPreviewPath(path);
      setImportPreviewProfile(preview);
    } catch (err) {
      toast.error(tr(`读取配置失败：${String(err)}`, `Failed to read profile: ${String(err)}`));
    }
  };

  const handleConfirmMergeImport = async (selectedRules: Record<string, AssociationRule>) => {
    if (!activeProfile) return;
    setImportBusy(true);
    try {
      await api.mergeProfileRules(activeProfile.id, selectedRules);
      setImportPreviewPath(null);
      setImportPreviewProfile(null);
      const diff = await loadProfilesAndDiff();
      const count = Object.keys(selectedRules).length;
      if (diff && activeIdRef.current === activeProfile.id && diff.missing_target_count > 0) {
        toast.warning(
          tr(
            `已合并 ${count} 条规则。当前配置有 ${diff.missing_target_count} 项找不到指定应用。`,
            `Merged ${count} rules. Apps for ${diff.missing_target_count} formats in the active profile are unavailable.`
          )
        );
        setMissingScope(null);
        setMissingWizardOpen(true);
      } else {
        toast.success(
          tr(
            `已将 ${count} 项规则合并至「${activeProfile.name}」`,
            `Merged ${count} rules into "${activeProfile.name}"`
          )
        );
      }
    } catch (err) {
      toast.error(tr(`合并失败：${String(err)}`, `Merge failed: ${String(err)}`));
    } finally {
      setImportBusy(false);
    }
  };

  const handleConfirmSaveImportedNew = async (activate: boolean) => {
    if (!importPreviewPath) return;
    setImportBusy(true);
    try {
      const imported = await api.importProfileFile(importPreviewPath);
      if (activate) {
        await api.setActiveProfile(imported.id);
      }
      setImportPreviewPath(null);
      setImportPreviewProfile(null);
      const diff = await loadProfilesAndDiff();
      if (activate && diff && activeIdRef.current === imported.id) {
        if (diff.missing_target_count > 0) {
          toast.warning(
            tr(
              `已启用「${imported.name}」，有 ${diff.missing_target_count} 项找不到指定应用`,
              `Activated “${imported.name}”. Apps for ${diff.missing_target_count} formats are unavailable.`
            )
          );
          setMissingScope(null);
          setMissingWizardOpen(true);
          return;
        }
      }
      toast.success(
        activate
          ? tr(`已导入并启用「${imported.name}」`, `Imported & activated "${imported.name}"`)
          : tr(`已导入「${imported.name}」`, `Imported "${imported.name}"`)
      );
    } catch (err) {
      toast.error(tr(`导入失败：${String(err)}`, `Import failed: ${String(err)}`));
    } finally {
      setImportBusy(false);
    }
  };

  const handleExportJson = async () => {
    if (!activeProfile) return;
    const dest = await api.pickSaveFile(tr("导出配置（JSON）", "Export profile (JSON)"), `${activeProfile.name}.json`, ["json"]);
    if (!dest) return;
    try {
      await api.exportProfileFile(activeProfile.id, dest);
      toast.success(tr("已导出配置文件（JSON）", "Exported profile (JSON)"));
    } catch (err) {
      toast.error(tr(`导出失败，${err}`, `Export failed. ${err}`));
    }
  };

  const handleExportXml = async () => {
    if (!activeProfile) return;
    const dest = await api.pickSaveFile(tr("导出 Windows 部署文件（XML）", "Export for Windows deployment (XML)"), "DefaultAssociations.xml", ["xml"]);
    if (!dest) return;
    try {
      await api.exportDismXmlFile(activeProfile.id, dest);
      toast.success(tr("已导出 Windows 部署文件（XML）", "Exported Windows deployment file (XML)"));
    } catch (err) {
      toast.error(tr(`导出失败，${err}`, `Export failed. ${err}`));
    }
  };

  const handleRenameSubmit = async () => {
    if (!activeProfile || !editName.trim()) {
      toast.warning(tr("请输入配置名称", "Enter a profile name"));
      return;
    }
    setSavingMeta(true);
    try {
      await api.updateProfileMeta(activeProfile.id, editName.trim(), editDesc.trim());
      toast.success(tr("已保存配置名称和备注", "Profile name and notes saved"));
      setRenameOpen(false);
      await loadProfilesAndDiff();
    } catch (err) {
      toast.error(tr(`无法保存配置，${err}`, `Could not save the profile. ${err}`));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleBatchGuardMode = async (mode: GuardMode) => {
    if (!activeProfile) return;
    const labels: Record<GuardMode, string> = {
      notify: tr("仅提醒", "Notify"),
      auto_restore: tr("自动按配置改回", "Auto-restore from profile"),
      record_only: tr("仅记录", "Log only"),
    };
    try {
      await api.batchUpdateGuardMode(activeProfile.id, mode);
      toast.success(tr(`「${activeProfile.name}」中的所有格式已设为“${labels[mode]}”`, `All rules in “${activeProfile.name}” now use “${labels[mode]}”`));
      await loadProfilesAndDiff();
    } catch (err) {
      toast.error(tr(`无法更新配置，${err}`, `Could not update the profile. ${err}`));
    }
  };

  const handleDeleteProfile = async () => {
    if (!activeProfile) return;
    try {
      await api.deleteProfile(activeProfile.id);
      toast.success(tr(`已删除配置「${activeProfile.name}」`, `Deleted profile “${activeProfile.name}”`));
      setDeleteOpen(false);
      await loadProfilesAndDiff();
    } catch (err) {
      toast.error(tr(`删除配置失败，${err}`, `Could not delete the profile. ${err}`));
    }
  };

  const handleUpdateSettings = async (next: AppSettings) => {
    const saved = await api.updateAppSettings(next);
    if (saved.active_profile_id === activeIdRef.current) setSettings(saved);
    else await loadProfilesAndDiff();
    toast.success(tr("设置已保存", "Settings saved"));
  };

  const handleSnoozeChange = async (minutes: number) => {
    const secs = await api.snoozeWatchdog(minutes);
    setSnoozeSecs(secs);
    if (secs > 0) {
      toast.info(tr(`已暂停后台保护 ${minutes} 分钟`, `Background protection paused for ${minutes} minutes`));
    } else {
      toast.success(tr("已结束临时暂停", "Pause ended"));
    }
  };

  const abnormalCount = abnormalItems.length;
  const latchedRuleCount = activeProfile ? Object.keys(activeProfile.rules).length : 0;
  const pausedCount = Object.keys(activeDiff?.paused_targets ?? {}).length;
  const snoozeMins = Math.ceil(snoozeSecs / 60);

  const statusTone: "ok" | "alert" | "idle" =
    abnormalCount > 0
      ? "alert"
      : snoozeSecs > 0
      ? "idle"
      : settings.watchdog_enabled && activeProfile && activeDiff
      ? "ok"
      : "idle";

  const inspectorSummary = useMemo(
    () => associations.find((a) => a.target === inspectorTarget) ?? null,
    [associations, inspectorTarget]
  );

  const captureScopeCount =
    captureScope === "all" ? validAllTargets.length : validCategoryTargets.length;

  return (
    <div className="lt-shell">
      <header className="lt-topbar">
        <div className="lt-topbar-inner">
          <div className="lt-topbar-left">
            <ProfilePopover
              profiles={profiles}
              activeProfile={activeProfile}
              statusTone={statusTone}
              onSelectProfile={handleSelectProfile}
              onOpenCapture={() => openCaptureModal(false)}
              onOpenPreset={handleOpenPreset}
              onOpenPortable={() => setPortableOpen(true)}
              onImportJson={handleImportJson}
              onOpenRename={() => {
                if (!activeProfile) return;
                setEditName(activeProfile.name);
                setEditDesc(activeProfile.description ?? "");
                setRenameOpen(true);
              }}
              onBatchGuardMode={handleBatchGuardMode}
              onExportJson={handleExportJson}
              onExportXml={handleExportXml}
              onOpenDelete={() => setDeleteOpen(true)}
            />

            <span className="lt-topbar-sep" aria-hidden="true" />

            {profileLoadFailed ? (
              <button type="button" className="lt-guard-summary clickable" onClick={syncFromSystem}>
                {tr("核对失败，重试", "Check failed. Retry")}
              </button>
            ) : activeProfile && !activeDiff ? (
              <span className="lt-guard-summary">{tr("正在核对…", "Checking…")}</span>
            ) : !activeProfile ? (
              <span className="lt-guard-summary">{tr("未启用配置", "No active profile")}</span>
            ) : !settings.watchdog_enabled ? (
              <button
                type="button"
                className="lt-guard-summary clickable"
                onClick={() => handleUpdateSettings({ ...settings, watchdog_enabled: true }).catch((err) =>
                  toast.error(tr(`无法开启后台保护，${err}`, `Could not turn on protection. ${err}`))
                )}
                title={tr("点击开启后台保护", "Click to turn on background protection")}
              >
                {tr("后台保护已关闭", "Protection off")}
              </button>
            ) : snoozeSecs > 0 ? (
              <button
                type="button"
                className="lt-guard-summary clickable"
                onClick={() => handleSnoozeChange(0)}
                title={tr("结束临时暂停", "End pause")}
              >
                {tr(`已暂停 · 剩 ${snoozeMins} 分钟`, `Paused · ${snoozeMins}m left`)}
              </button>
            ) : (
              <span className="lt-guard-summary">
                {pausedCount > 0
                  ? tr(`${pausedCount} 项暂停保护`, `${pausedCount} paused`)
                  : tr("保护中", "Guarding")}
                {!pausedCount && abnormalCount === 0 && tr(` · ${latchedRuleCount} 项一致`, ` · ${latchedRuleCount} matched`)}
              </span>
            )}

            {abnormalCount > 0 && (
              <button
                type="button"
                className="lt-guard-summary clickable alert"
                onClick={() => {
                  clearScope();
                  workspaceRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }}
                title={hasScope ? tr("清除筛选，查看全部差异", "Clear filters to see all differences")
                  : tr("查看与配置不同的默认应用", "Show defaults that differ from the profile")}
              >
                <span className="das-tabular">{abnormalCount}</span>{" "}
                {tr("项不一致", abnormalCount === 1 ? "differs" : "differ")}
              </button>
            )}
          </div>

          <div className="lt-topbar-right">
            <div className="das-search">
              <span className="das-search-icon">
                <Search size={13} />
              </span>
              <input
                ref={searchRef}
                type="text"
                className="das-search-input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tr("搜索格式或软件", "Search…")}
              />
              {search ? (
                <button
                  type="button"
                  className="das-search-clear"
                  onClick={() => setSearch("")}
                  aria-label={tr("清空搜索", "Clear search")}
                >
                  <X size={12} />
                </button>
              ) : (
                <span className="das-kbd">/</span>
              )}
            </div>

            <Button
              size="sm"
              variant="secondary"
              icon={<Layers size={13} />}
              onClick={() => setBatchOpen(true)}
            >
              {tr("批量修改", "Batch")}
            </Button>

            <span className="lt-topbar-sep" aria-hidden="true" />

            <div className="lt-topbar-group">
              <Button
                size="sm"
                variant="ghost"
                icon={<History size={14} />}
                onClick={() => setRecordsOpen(true)}
                title={tr("历史与变更日志 · Ctrl+Z 核对上次修改", "History · Ctrl+Z to review undo")}
              >
                {tr("历史", "History")}
              </Button>

              {activeProfile && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<ClipboardCheck size={14} />}
                  onClick={() => setCheckOpen(true)}
                  disabled={loadingAssoc}
                  title={tr("默认应用体检", "Default app check")}
                >
                  {tr("体检", "Check")}
                </Button>
              )}

              <Button
                size="sm"
                variant="ghost"
                icon={<Settings size={14} />}
                onClick={() => setSettingsOpen(true)}
                title={tr("外观、保护与维护设置", "Settings & cleanup")}
              >
                {tr("设置", "Settings")}
              </Button>
            </div>

            <span className="lt-topbar-sep" aria-hidden="true" />

            <Button
              size="sm"
              variant="ghost"
              icon={<RefreshCw size={14} className={loadingAssoc ? "das-spin" : ""} />}
              onClick={syncFromSystem}
              title={tr("重新读取系统设置", "Refresh from system")}
              aria-label={tr("刷新", "Refresh")}
            />
          </div>
        </div>
      </header>

      <main ref={workspaceRef} className="lt-workspace">
        <div className="lt-canvas">
          <InterceptionStage
            key={JSON.stringify([activeProfile?.id, selectedCat, latchFilter, search.trim().toLowerCase()])}
            activeProfile={activeProfile}
            loading={(loadingAssoc && !associations.length) || profileLoadFailed}
            associations={associations}
            icons={icons}
            abnormalItems={abnormalItems}
            scopedItems={scopedAbnormal}
            filtered={hasScope}
            pausedTargets={activeDiff?.paused_targets}
            onClearScope={clearScope}
            onOpenCheck={() => setCheckOpen(true)}
            restoringAll={restoringAll}
            restoringTarget={restoringOne}
            pending={activeDiff?.pending}
            onRetry={handleConfirmRestoreSelected}
            validAllCount={validAllTargets.length}
            presetBusy={presetBusy}
            onSelectTarget={(t) => setInspectorTarget(t)}
            onRestoreAll={(targets, label) => setApplyPreview({ targets, label })}
            onRestoreOne={handleRestoreOne}
            onAcceptActual={handleAcceptActual}
            onOpenMissingWizard={(targets) => { setMissingScope(targets); setMissingWizardOpen(true); }}
            onOpenPreset={handleOpenPreset}
            onOpenCaptureAll={() => openCaptureModal(true)}
          />

          <LatchLedger
            filtered={filteredAssociations}
            pausedTargets={activeDiff?.paused_targets}
            associations={associations}
            loading={loadingAssoc && !associations.length}
            icons={icons}
            activeProfile={activeProfile}
            diffMap={diffMap}
            selectedCat={selectedCat}
            onSelectCat={setSelectedCat}
            latchFilter={activeDiff ? latchFilter : "all"}
            onLatchFilterChange={setLatchFilter}
            includeAllUser={includeAllUser}
            onToggleIncludeAllUser={setIncludeAllUser}
            search={search}
            selectedTarget={inspectorTarget}
            onSelectTarget={(t) => setInspectorTarget(t)}
            onSelectApp={(app) => setSelectedApp(app)}
          />
        </div>
      </main>

      {/* Drag & Drop File Overlay */}
      {dragPaths && (
        <div className="lt-drop-overlay" aria-live="polite">
          <div className="lt-drop-box">
            <div className="lt-drop-icon">
              <FileUp size={22} />
            </div>
            <div className="lt-drop-title">
              {dragPaths.find((p) => p.trim())?.toLowerCase().endsWith(".exe")
                ? tr("松开以填写程序路径", "Drop to fill in the app path")
                : tr("松开查看默认应用", "Drop to view the default app")}
            </div>
            <div className="lt-drop-sub">{tr("一次处理一个文件", "Only the first file will be used")}</div>
          </div>
        </div>
      )}

      {/* Unified Format Inspector Sheet */}
      <LatchInspector
        target={inspectorTarget}
        summary={inspectorSummary}
        onPauseChange={loadProfilesAndDiff}
        pausedSeconds={inspectorTarget ? activeDiff?.paused_targets?.[inspectorTarget] ?? 0 : 0}
        diff={inspectorTarget ? diffMap.get(inspectorTarget) ?? null : null}
        activeProfile={activeProfile}
        stateVersion={stateVersion}
        restoring={restoringOne !== null && restoringOne === inspectorTarget}
        onRestoreOne={handleRestoreOne}
        onClose={() => setInspectorTarget(null)}
        onChanged={syncFromSystem}
        onOpenPortableRegister={(ext) => {
          setPortablePrefillExe(null);
          setPortablePrefillExt(ext);
          setPortableOpen(true);
        }}
      />

      {/* Per-App Bulk Takeover / Replace & Guard Sheet */}
      <AppActionsSheet
        app={selectedApp}
        associations={associations}
        icons={icons}
        activeProfile={activeProfile}
        stateVersion={stateVersion}
        onClose={() => setSelectedApp(null)}
        onChanged={syncFromSystem}
        onSelectTarget={(t) => setInspectorTarget(t)}
      />

      {/* Profile JSON Import Diff & Merge Modal */}
      <ImportMergeModal
        open={Boolean(importPreviewProfile)}
        incoming={importPreviewProfile}
        activeProfile={activeProfile}
        busy={importBusy}
        onClose={() => {
          setImportPreviewPath(null);
          setImportPreviewProfile(null);
        }}
        onMergeIntoActive={handleConfirmMergeImport}
        onSaveAsNew={handleConfirmSaveImportedNew}
      />

      {/* HKCU Stale Open-With Cleanup Sheet */}
      <CleanupSheet
        open={cleanupOpen}
        stateVersion={stateVersion}
        onClose={() => setCleanupOpen(false)}
        onCleaned={syncFromSystem}
      />

      {/* Selective Restore Dry-Run Preview Modal */}
      {activeProfile && (
        <ApplyPreviewModal
          key={activeProfile.id}
          open={applyPreview !== null}
          scopeLabel={applyPreview?.label}
          profileName={activeProfile.name}
          items={previewItems}
          applying={restoringAll}
          onClose={() => setApplyPreview(null)}
          onConfirm={handleConfirmRestoreSelected}
        />
      )}

      <DefaultCheckModal
        open={checkOpen}
        associations={associations}
        busy={checkSaving}
        onCreate={handleSaveCheck}
        onClose={() => setCheckOpen(false)}
      />

      {/* Cross-Machine Missing Apps Replacement Wizard */}
      <MissingAppsModal
        open={missingWizardOpen}
        profile={activeProfile}
        missingItems={missingItems}
        onClose={() => setMissingWizardOpen(false)}
        onUpdated={syncFromSystem}
      />

      {/* Secondary Tool Sheets */}
      <CategoryBatchSheet
        open={batchOpen}
        initialCategory={selectedCat === "all" ? "documents" : selectedCat}
        associations={associations}
        activeProfile={activeProfile}
        stateVersion={stateVersion}
        onClose={() => setBatchOpen(false)}
        onApplied={syncFromSystem}
      />

      <RecordsSheet
        open={recordsOpen}
        guardedProfile={settings.watchdog_enabled && snoozeSecs === 0 ? activeProfile : null}
        stateVersion={stateVersion}
        undoLatest={undoLatest}
        onClose={() => { setRecordsOpen(false); setUndoLatest(false); }}
        onRollbackDone={syncFromSystem}
      />

      <PortableSheet
        open={portableOpen}
        prefillExtension={portablePrefillExt}
        prefillExePath={portablePrefillExe}
        activeProfileId={activeProfile?.id ?? null}
        onClose={() => setPortableOpen(false)}
        onConsumedPrefill={() => {
          setPortablePrefillExt(null);
          setPortablePrefillExe(null);
        }}
        onChanged={syncFromSystem}
      />

      <SettingsSheet
        open={settingsOpen}
        settings={settings}
        env={env}
        hasActiveProfile={Boolean(activeProfile)}
        snoozeSecs={snoozeSecs}
        themeMode={themeMode}
        onClose={() => setSettingsOpen(false)}
        onThemeModeChange={setThemeMode}
        onUpdateSettings={handleUpdateSettings}
        onSnoozeChange={handleSnoozeChange}
        onCheckCompleted={syncFromSystem}
        onStorageChanged={syncFromSystem}
        onOpenCleanup={() => setCleanupOpen(true)}
      />

      {/* Capture / Update Profile Modal */}
      <Modal
        open={captureOpen}
        onClose={() => setCaptureOpen(false)}
        title={
          activeProfile
            ? tr("将当前打开方式存入配置", "Save current defaults to a profile")
            : tr("将当前打开方式保存为配置", "Save current defaults as a profile")
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setCaptureOpen(false)}>
              {tr("取消", "Cancel")}
            </Button>
            <Button
              variant="primary"
              loading={capturing}
              disabled={captureScopeCount === 0}
              onClick={handleCaptureSubmit}
            >
              {captureMode === "update" && activeProfile
                ? tr(`更新配置 (${captureScopeCount})`, `Update ${captureScopeCount} rules`)
                : captureSetActive
                ? tr(`保存并启用 (${captureScopeCount})`, `Save & activate (${captureScopeCount})`)
                : tr(`另存配置 (${captureScopeCount})`, `Save profile (${captureScopeCount})`)}
            </Button>
          </>
        }
      >
        {activeProfile && (
          <div className="das-field">
            <span className="das-field-label">{tr("保存方式", "Action")}</span>
            <SegmentedControl<"update" | "new">
              value={captureMode}
              ariaLabel={tr("保存方式", "Action")}
              onChange={setCaptureMode}
              options={[
                { value: "update", label: tr("更新当前配置", "Update active profile") },
                { value: "new", label: tr("另存为新配置", "Save as new") },
              ]}
            />
          </div>
        )}

        <div className="das-field">
          <span className="das-field-label">{tr("保存范围", "Scope")}</span>
          {selectedCat === "all" ? (
            <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
              {tr("已读取的 ", "All ")}
              <strong className="das-tabular">{validAllTargets.length}</strong>{" "}
              {tr("项默认应用", "detected defaults")}
            </div>
          ) : (
            <SegmentedControl<"all" | "category">
              value={captureScope}
              ariaLabel={tr("保存范围", "Scope")}
              onChange={setCaptureScope}
              options={[
                { value: "all", label: tr("全部格式", "All scanned formats"), count: validAllTargets.length },
                {
                  value: "category",
                  label: tr(`仅${categoryLabel(selectedCat)}`, `${categoryLabel(selectedCat)} only`),
                  count: validCategoryTargets.length,
                },
              ]}
            />
          )}
        </div>

        {(search.trim() || latchFilter !== "all") && (
          <div className="lt-review-note">{tr("搜索和列表筛选不影响保存范围。", "Search and list filters do not limit what gets saved.")}</div>
        )}
        {captureMode === "update" && activeProfile ? (
          <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
            {tr(
              `用 Windows 当前的默认应用更新「${activeProfile.name}」，保留已有的保护方式。`,
              `Update “${activeProfile.name}” from Windows defaults. Existing protection modes stay unchanged.`
            )}
          </div>
        ) : (
          <>
            <div className="das-field">
              <label className="das-field-label" htmlFor="lt-capture-name">
                {tr("配置名称", "Profile name")}
              </label>
              <input
                id="lt-capture-name"
                className="das-input"
                value={captureName}
                onChange={(e) => setCaptureName(e.target.value)}
                placeholder={tr("例如：日常办公", "e.g. Daily Office")}
              />
            </div>
            <div className="das-field">
              <label className="das-field-label" htmlFor="lt-capture-desc">
                {tr("备注（可选）", "Notes (optional)")}
              </label>
              <input
                id="lt-capture-desc"
                className="das-input"
                value={captureDesc}
                onChange={(e) => setCaptureDesc(e.target.value)}
                placeholder={tr("简短说明用途", "Short note")}
              />
            </div>
            {activeProfile && (
              <label className="lt-inline-switch" style={{ justifyContent: "space-between" }}>
                <span>{tr("保存后立即启用此配置", "Activate after saving")}</span>
                <Switch
                  checked={captureSetActive}
                  onChange={setCaptureSetActive}
                  ariaLabel={tr("保存后立即启用此配置", "Activate after saving")}
                />
              </label>
            )}
          </>
        )}
      </Modal>

      {/* Multi-Template Built-in Preset Preview Modal */}
      <Modal
        open={presetOpen}
        wide
        onClose={() => !presetBusy && setPresetOpen(false)}
        title={tr("选择内置推荐配置", "Built-in Presets")}
        footer={
          <>
            <Button variant="ghost" disabled={presetBusy} onClick={() => setPresetOpen(false)}>
              {tr("取消", "Cancel")}
            </Button>
            <Button
              variant="secondary"
              disabled={!chosenPresetCount || presetBusy}
              onClick={() => handleSavePreset(false)}
            >
              {tr("仅保存", "Save only")}
            </Button>
            <Button
              variant="primary"
              loading={presetBusy}
              disabled={!chosenPresetCount}
              onClick={() => handleSavePreset(true)}
            >
              {tr(`保存并启用 (${chosenPresetCount})`, `Save & activate (${chosenPresetCount})`)}
            </Button>
          </>
        }
      >
        <SegmentedControl<PresetKey>
          value={presetKey}
          ariaLabel={tr("推荐模板分类", "Preset template")}
          onChange={(k) => {
            setPresetKey(k);
            setPresetExcluded([]);
          }}
          options={PRESET_LIST.map((tpl) => ({
            value: tpl.key,
            label:
              tpl.key === "office"
                ? tr("日常办公", "Daily Office")
                : tpl.key === "developer"
                  ? tr("开发者极简", "Developer")
                  : tr("影音与阅读", "Media & Reading"),
          }))}
        />
        <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
          {tr(
            "保存后，Windows 默认应用保持不变。新配置的保护方式为「仅提醒」。",
            "Save the checked defaults as notify-only rules. Windows defaults stay unchanged."
          )}
        </div>
        {presetPreview.length === 0 ? (
          <div className="das-card">
            <div className="das-empty" style={{ padding: "24px 16px" }}>
              <div className="das-empty-title">{tr("未匹配到相关软件", "No matching apps found")}</div>
              <div className="das-empty-desc">
                {tr("可切换模板，或直接保存当前默认打开方式。", "Try another preset or capture your current defaults.")}
              </div>
            </div>
          </div>
        ) : (
          <div className="das-preset-list">
            {presetPreview.map(({ app, targets }) => {
              const checked = !presetExcluded.includes(app.app_key);
              return (
                <label key={app.app_key} className="das-preset-item">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setPresetExcluded((keys) =>
                        checked ? [...keys, app.app_key] : keys.filter((k) => k !== app.app_key)
                      )
                    }
                  />
                  <div>
                    <span>{app.display_name}</span>
                    <small>{targets.join("  ")}</small>
                  </div>
                </label>
              );
            })}
          </div>
        )}
      </Modal>

      {/* Rename Profile Modal */}
      <Modal
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title={tr("重命名配置", "Rename Profile")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameOpen(false)}>
              {tr("取消", "Cancel")}
            </Button>
            <Button variant="primary" loading={savingMeta} onClick={handleRenameSubmit}>
              {tr("保存", "Save")}
            </Button>
          </>
        }
      >
        <div className="das-field">
          <label className="das-field-label" htmlFor="lt-edit-name">
            {tr("名称", "Name")}
          </label>
          <input
            id="lt-edit-name"
            className="das-input"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
          />
        </div>
        <div className="das-field">
          <label className="das-field-label" htmlFor="lt-edit-desc">
            {tr("备注（可选）", "Notes (optional)")}
          </label>
          <input
            id="lt-edit-desc"
            className="das-input"
            value={editDesc}
            onChange={(e) => setEditDesc(e.target.value)}
          />
        </div>
      </Modal>

      {/* Delete Confirm Modal */}
      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={tr("删除配置", "Delete Profile")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
              {tr("取消", "Cancel")}
            </Button>
            <Button variant="danger" onClick={handleDeleteProfile}>
              {tr("删除", "Delete")}
            </Button>
          </>
        }
      >
        <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
          {tr(
            `删除「${activeProfile?.name ?? ""}」并停用它的所有保护规则？Windows 默认应用保持不变。`,
            `Delete “${activeProfile?.name ?? ""}” and stop using its rules? Windows defaults will stay unchanged.`
          )}
        </div>
      </Modal>

      <Toaster />
    </div>
  );
}
