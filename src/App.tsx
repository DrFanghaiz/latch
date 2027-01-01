import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Check,
  ClipboardCheck,
  FilePlus2,
  FileUp,
  FileX2,
  History,
  Layers,
  PanelLeft,
  RefreshCw,
  Search,
  Settings,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "./api";
import { useI18n } from "./i18n";
import { applyIssueSummary } from "./utils/applyFeedback";
import { localizeUpdateError } from "./utils/updateError";
import {
  type AppSettings,
  type AssocProfile,
  type AssociationRule,
  type AssocSummary,
  type DiffItem,
  type DiffReport,
  type ProfileMissingAppsIssue,
  type SnapshotRetentionMode,
  type SyncConflictIssue,
  type SystemEnv,
  type UpdateCheckInfo,
  type UpdateProgressEvent,
  type UpdateTaskStatus,
} from "./types";
import { Button, Modal, SegmentedControl, Toaster, toast } from "./components/ui";
import { ChangeProvider, ChangeReview, useChangeHistory } from "./components/ChangeHistory";
import { ProfilePopover } from "./components/ProfilePopover";
import { GuardActions } from "./components/GuardActions";
import { PendingTasks } from "./components/PendingTasks";
import { GlassOptics } from "./components/GlassOptics";
import { QuickSearch } from "./components/QuickSearch";
import { WindowControls } from "./components/WindowControls";
import { InterceptionStage } from "./components/InterceptionStage";
import { LatchLedger, type LedgerView } from "./components/LatchLedger";
import { FormatNavigator, filterAssociations, matchesSearch, type Category, type LatchFilter } from "./components/FormatNavigator";
import type { AppGroupRef } from "./components/AppActionsSheet";

const appIcon = new URL("./assets/app-icon.svg", import.meta.url).href;

const LatchInspector = lazy(() =>
  import("./components/LatchInspector").then((m) => ({ default: m.LatchInspector }))
);
const AppActionsSheet = lazy(() =>
  import("./components/AppActionsSheet").then((m) => ({ default: m.AppActionsSheet }))
);
const ImportMergeModal = lazy(() =>
  import("./components/ImportMergeModal").then((m) => ({ default: m.ImportMergeModal }))
);
const CleanupSheet = lazy(() =>
  import("./components/CleanupSheet").then((m) => ({ default: m.CleanupSheet }))
);
const ApplyPreviewModal = lazy(() =>
  import("./components/ApplyPreviewModal").then((m) => ({ default: m.ApplyPreviewModal }))
);
const PresetModal = lazy(() =>
  import("./components/PresetModal").then((m) => ({ default: m.PresetModal }))
);
const CaptureProfileModal = lazy(() =>
  import("./components/CaptureProfileModal").then((m) => ({ default: m.CaptureProfileModal }))
);
const DefaultCheckModal = lazy(() =>
  import("./components/DefaultCheckModal").then((m) => ({ default: m.DefaultCheckModal }))
);
const MissingAppsModal = lazy(() =>
  import("./components/MissingAppsModal").then((m) => ({ default: m.MissingAppsModal }))
);
const CategoryBatchSheet = lazy(() =>
  import("./components/CategoryBatchSheet").then((m) => ({ default: m.CategoryBatchSheet }))
);
const ProfileSheet = lazy(() =>
  import("./components/ProfileSheet").then((m) => ({ default: m.ProfileSheet }))
);
const RecordsSheet = lazy(() =>
  import("./components/RecordsSheet").then((m) => ({ default: m.RecordsSheet }))
);
const PortableSheet = lazy(() =>
  import("./components/PortableSheet").then((m) => ({ default: m.PortableSheet }))
);
const SettingsSheet = lazy(() =>
  import("./components/SettingsSheet").then((m) => ({ default: m.SettingsSheet }))
);
const HealthSheet = lazy(() =>
  import("./components/HealthSheet").then((m) => ({ default: m.HealthSheet }))
);

function useEverOpened(active: boolean): boolean {
  const [mounted, setMounted] = useState(active);
  useEffect(() => {
    if (active && !mounted) setMounted(true);
  }, [active, mounted]);
  return mounted;
}

export type GlassMode = "system" | "glass" | "solid";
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
  const [glass, setGlass] = useState<GlassMode>(() => {
    try {
      const mode = localStorage.getItem("latch-glass");
      if (mode === "system" || mode === "glass" || mode === "solid") return mode;
    } catch (err) {
      console.warn("无法读取透明效果设置", err);
    }
    return "glass";
  });
  const [env, setEnv] = useState<SystemEnv | null>(null);
  const [settings, setSettings] = useState<AppSettings>({
    active_profile_id: null,
    close_to_tray: true,
    watchdog_enabled: true,
    autostart_enabled: false,
    popup_alert_enabled: true,
    auto_check_updates: false,
    skipped_update_version: null,
    last_update_check_at: null,
    snapshot_retention_mode: "unlimited",
  });
  const [availableUpdate, setAvailableUpdate] = useState<UpdateCheckInfo | null>(null);
  const availableUpdateRef = useRef<UpdateCheckInfo | null>(null);
  availableUpdateRef.current = availableUpdate;
  const [updateTask, setUpdateTask] = useState<UpdateTaskStatus | null>(null);
  const updateTaskRef = useRef<UpdateTaskStatus | null>(null);
  updateTaskRef.current = updateTask;
  const lastUpdateProgressRef = useRef<UpdateProgressEvent | null>(null);
  const installAttemptRef = useRef(0);
  const iconResetGenRef = useRef(0);
  const bootAutoCheckRanRef = useRef(false);
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;
  const importSeqRef = useRef(0);
  const healthFixSeqRef = useRef(0);
  const [snoozeSecs, setSnoozeSecs] = useState(0);
  const [stateVersion, setStateVersion] = useState(0);

  const [associations, setAssociations] = useState<AssocSummary[]>([]);
  const [previewRows, setPreviewRows] = useState<AssocSummary[]>([]);
  const [includeAllUser, setIncludeAllUser] = useState(false);
  const [loadingAssoc, setLoadingAssoc] = useState(true);
  const [scanError, setScanError] = useState("");
  const [refreshState, setRefreshState] = useState<"idle" | "pending" | "done">("idle");
  const [icons, setIcons] = useState<Record<string, string>>({});

  const [profiles, setProfiles] = useState<AssocProfile[]>([]);
  const [activeDiff, setActiveDiff] = useState<DiffReport | null>(null);
  const [profileStatus, setProfileStatus] = useState<"loading" | "ready" | "failed">("loading");

  // Canvas filters & selection
  const [selectedCat, setSelectedCat] = useState<Category>("all");
  const [ledgerView, setLedgerView] = useState<LedgerView>("category");
  const [latchFilter, setLatchFilter] = useState<LatchFilter>("all");
  const [showChanges, setShowChanges] = useState(false);
  const [railHidden, setRailHidden] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [chooserAnchor, setChooserAnchor] = useState<HTMLButtonElement | null>(null);
  const [search, setSearch] = useState("");
  const [inspectorTarget, setInspectorTarget] = useState<string | null>(null);
  const [selectedApp, setSelectedApp] = useState<AppGroupRef | null>(null);

  // Recovery states
  const [applyPreview, setApplyPreview] = useState<{ targets: string[]; label?: string; keep?: boolean } | null>(null);
  const [missingScope, setMissingScope] = useState<string[] | null>(null);
  const [checkOpen, setCheckOpen] = useState(false);
  const [checkSaving, setCheckSaving] = useState(false);
  const history = useChangeHistory();
  const { recent, setReview, noteRules, noteDefaults } = history;
  const [missingWizardOpen, setMissingWizardOpen] = useState(false);
  const [healthMissingTarget, setHealthMissingTarget] = useState<{
    profile: AssocProfile;
    items: DiffItem[];
  } | null>(null);
  const [restoringAll, setRestoringAll] = useState(false);
  const [restoringOne, setRestoringOne] = useState<string | null>(null);

  // Drag & drop file overlay state
  const [dragPaths, setDragPaths] = useState<string[] | null>(null);

  // Secondary tool sheets
  const [batchTargets, setBatchTargets] = useState<string[] | null>(null);
  const batchOpen = batchTargets !== null;
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [showAudit, setShowAudit] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [portableOpen, setPortableOpen] = useState(false);
  const [portablePrefillExt, setPortablePrefillExt] = useState<string | null>(null);
  const [portablePrefillExe, setPortablePrefillExe] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);

  // Import & merge preview modal
  const [importPreviewPath, setImportPreviewPath] = useState<string | null>(null);
  const [importPreviewProfile, setImportPreviewProfile] = useState<AssocProfile | null>(null);
  const [importTargetProfile, setImportTargetProfile] = useState<AssocProfile | null>(null);
  const [importConflictFile, setImportConflictFile] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  // Profile modals (Capture, Built-in Preset Preview, Rename, Delete)
  const [captureTargets, setCaptureTargets] = useState<string[] | null>(null);

  const [presetOpen, setPresetOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isTauriRuntime()) {
      getCurrentWindow().setTheme(themeMode === "system" ? null : themeMode)
        .catch((err) => console.error("无法同步 Windows 标题栏主题", err));
    }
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

  const includeAllUserRef = useRef(includeAllUser);
  includeAllUserRef.current = includeAllUser;

  const iconsRef = useRef<Record<string, string>>({});
  const scanPending = useRef<boolean | "incremental">(false);
  const lastWorkspace = useRef<{ revision: number; profiles: AssocProfile[] } | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const profileInFlightRef = useRef<Promise<DiffReport | null> | null>(null);
  const profilePendingRef = useRef(false);

  const pendingIcons = useRef(new Set<string>());
  const requestIcons = useCallback((specs: string[]) => {
    const requested = [...new Set(specs)].filter((spec) => !(spec in iconsRef.current) && !pendingIcons.current.has(spec));
    if (!requested.length) return;
    const generation = iconResetGenRef.current;
    const pending = pendingIcons.current;
    requested.forEach((spec) => pending.add(spec));
    api.getIconsBatch(requested).then((map) => {
      if (generation !== iconResetGenRef.current) return;
      // Cache missing icons too, so scrolling back doesn't request them again.
      const next = { ...iconsRef.current };
      for (const spec of requested) next[spec] = map[spec] ?? "";
      iconsRef.current = next;
      setIcons(next);
    }).catch((err) => console.warn("无法加载软件图标", err))
      .finally(() => requested.forEach((spec) => pending.delete(spec)));
  }, []);

  const scanWorkspace = useCallback(async (allUser: boolean, incremental: boolean) => {
    const previous = incremental ? lastWorkspace.current : null;
    if (!previous) setLoadingAssoc(true);
    try {
      const result = previous
        ? await api.refreshWorkspace(allUser, previous.revision)
        : await api.scanWorkspace(allUser);
      if (scanPending.current || allUser !== includeAllUserRef.current) return;
      setScanError("");
      const list = result.associations;
      if (!result.partial) setAssociations(list);
      else if (list.length) {
        const updates = new Map(list.map((row) => [row.target, row]));
        setAssociations((rows) => rows.map((row) => updates.get(row.target) ?? row));
      }
      if (!allUser) requestIcons(list.flatMap((row) => row.resolved_icon ? [row.resolved_icon] : []));
      return result;
    } catch (err) {
      if (!scanPending.current && allUser === includeAllUserRef.current) {
        setScanError(String(err));
        workspaceRef.current?.scrollTo(0, 0);
      }
    } finally {
      if (!scanPending.current) setLoadingAssoc(false);
    }
  }, [requestIcons]);

  const loadProfilesAndDiff = useCallback((scan: boolean | "incremental" = false) => {
    // A queued manual refresh always takes precedence over background checks.
    if (scan && scanPending.current !== true) scanPending.current = scan;
    if (profileInFlightRef.current) {
      profilePendingRef.current = true;
      return profileInFlightRef.current;
    }

    // Coalesce focus and backend events. All callers wait for the latest comparison.
    const refresh = async () => {
      let diff: DiffReport | null = null;
      do {
        profilePendingRef.current = false;
        const withScan = scanPending.current;
        scanPending.current = false;
        const scanResult = withScan ? scanWorkspace(includeAllUserRef.current, withScan === "incremental") : undefined;
        try {
          const result = await scanResult;
          if (profilePendingRef.current) continue;
          const listed = result?.profiles;
          if (listed && "Err" in listed) throw new Error(listed.Err);
          const [curSettings, snooze, profs] = await Promise.all([
            result ? result.settings : api.getAppSettings(),
            result ? result.snooze : api.getWatchdogSnoozeRemaining(),
            listed ? listed.Ok ?? lastWorkspace.current!.profiles : api.listProfiles(),
          ]);
          if (profilePendingRef.current) continue;
          const comparison = result?.comparison;
          const id = curSettings.active_profile_id;
          const switching = id !== activeIdRef.current;
          if (switching) {
            activeIdRef.current = id;
            setProfiles(profs);
            setActiveDiff(null);
            setApplyPreview(null);
            setMissingWizardOpen(false);
            setHealthMissingTarget(null);
            setImportPreviewPath(null);
            setImportPreviewProfile(null);
            importSeqRef.current += 1;
            healthFixSeqRef.current += 1;
            setBatchTargets(null);
            setShowChanges(false);
            setSelectedApp(null);
            setProfileOpen(false);
            setRenameOpen(false);
            setDeleteOpen(false);
            setCaptureTargets(null);
            setLatchFilter("all");
          }
          setSettings(curSettings);
          setSnoozeSecs(snooze);
          if (!bootAutoCheckRanRef.current) {
            bootAutoCheckRanRef.current = true;
            if (curSettings.auto_check_updates) {
              api.checkForUpdates(true).then((info) => {
                if (info?.has_update && info.latest_version !== curSettings.skipped_update_version) {
                  setAvailableUpdate(info);
                }
              }).catch(() => {});
            }
          }
          const profile = profs.find((p) => p.id === id);
          if (id && !profile) throw new Error(tr("找不到已启用的配置", "Active profile not found"));
          if (comparison && "Err" in comparison) throw new Error(comparison.Err);
          const cached = comparison?.Ok;
          diff = !id ? null : cached?.id === id && cached.updated_at === profile?.updated_at
            ? cached.view
            : await api.diffProfileById(id);
          if (profilePendingRef.current) continue;
          // Publish edited rules and their comparison together, including same-ID refreshes.
          if (result) lastWorkspace.current = { revision: result.revision, profiles: profs };
          else if (lastWorkspace.current) lastWorkspace.current.profiles = profs;
          if (!switching) setProfiles(profs);
          setActiveDiff(diff);
          setProfileStatus("ready");
        } catch (err) {
          if (profilePendingRef.current) continue;
          diff = null;
          setActiveDiff(null);
          setProfileStatus("failed");
          setApplyPreview(null);
          setMissingWizardOpen(false);
          setHealthMissingTarget(null);
          importSeqRef.current += 1;
          healthFixSeqRef.current += 1;
          toast.error(tr(`无法加载配置，${err}`, `Could not load profiles. ${err}`));
        }
      } while (profilePendingRef.current);
      profileInFlightRef.current = null;
      return diff;
    };
    profileInFlightRef.current = refresh();
    return profileInFlightRef.current;
  }, [tr, scanWorkspace]);

  const syncFromSystem = useCallback(async () => {
    setStateVersion((v) => v + 1);
    await loadProfilesAndDiff(true);
  }, [loadProfilesAndDiff]);

  const refreshManually = useCallback(async () => {
    if (refreshState === "pending") return;
    setRefreshState("pending");
    await syncFromSystem();
    setRefreshState("done");
  }, [syncFromSystem, refreshState]);

  useEffect(() => {
    if (refreshState !== "done") return;
    const timer = window.setTimeout(() => setRefreshState("idle"), 1500);
    return () => window.clearTimeout(timer);
  }, [refreshState]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      const modifier = e.ctrlKey || e.metaKey;
      const refresh = key === "f5" || (modifier && key === "r");
      if (refresh) e.preventDefault();
      const editing = e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest("input,textarea,select"));
      const undo = e.ctrlKey && key === "z" && !editing;
      if (document.querySelector('[role="menu"], .das-popover, .das-modal:not([inert])')) return;
      const sheet = document.querySelector(".das-sheet.open");
      if (sheet && !(undo && recent.length && sheet.matches(".lt-inspector, .lt-records, .lt-profile-sheet"))) return;
      if (refresh) {
        if (!e.repeat) void refreshManually();
      } else if (undo) {
        e.preventDefault();
        if (recent.length) setReview(recent[0]);
        else setRecordsOpen(true);
      } else if ((modifier && key === "k") || (key === "/" && !editing && !modifier)) {
        e.preventDefault();
        if (modifier || railHidden) setQuickOpen(true);
        else {
          setShowChanges(false);
          searchRef.current?.select();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [refreshManually, recent, setReview, railHidden]);

  useEffect(() => {
    api.getSystemEnv().then(setEnv).catch((err) => toast.error(tr(`无法读取系统信息，${err}`, `Could not read system information. ${err}`)));
  }, [tr]);

  useEffect(() => {
    if (!loadingAssoc || associations.length || includeAllUser) return;
    let disposed = false;
    api.workspacePreview().then((rows) => {
      if (!disposed) setPreviewRows(rows);
    }).catch((err) => console.warn("无法读取上次结果", err));
    return () => {
      disposed = true;
      setPreviewRows([]);
    };
  }, [loadingAssoc, associations.length, includeAllUser]);

  useEffect(() => {
    void loadProfilesAndDiff(true);
  }, [includeAllUser, loadProfilesAndDiff]);

  const reloadRef = useRef(loadProfilesAndDiff);
  reloadRef.current = loadProfilesAndDiff;

  // Main-window update progress listener + live task hydration (persists even if SettingsSheet closes).
  // Register the event listener BEFORE querying `getUpdateStatus` so no terminal event is missed
  // in the gap between hydration and subscription.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let unlistenIcons: (() => void) | null = null;

    (async () => {
      const fn = await api.onUpdateProgress((ev) => {
        if (disposed) return;
        if (!lastUpdateProgressRef.current || ev.task_id >= lastUpdateProgressRef.current.task_id) {
          lastUpdateProgressRef.current = ev;
        }
        const active = ev.stage === "downloading" || ev.stage === "verifying" || ev.stage === "installing";
        setUpdateTask((prev) => {
          if (prev && prev.task_id > ev.task_id) return prev;
          return {
            task_id: ev.task_id,
            active,
            latest_version: ev.latest_version || prev?.latest_version || availableUpdateRef.current?.latest_version || null,
            progress: ev,
          };
        });
      });
      if (disposed) {
        fn();
        return;
      }
      unlisten = fn;

      const status = await api.getUpdateStatus().catch(() => null);
      if (!disposed && status) {
        setUpdateTask((prev) => {
          if (!prev || status.task_id > prev.task_id) return status;
          if (status.task_id === prev.task_id && !prev.latest_version && status.latest_version) {
            return { ...prev, latest_version: status.latest_version };
          }
          return prev;
        });
      }
    })().catch(() => {});

    api.onIconsReset(() => {
      if (disposed) return;
      iconResetGenRef.current += 1;
      pendingIcons.current = new Set();
      iconsRef.current = {};
      setIcons({});
      void reloadRef.current(true);
    }).then((fn) => {
      if (disposed) fn();
      else unlistenIcons = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
      unlistenIcons?.();
    };
  }, []);

  const handleStartUpdateInstall = useCallback(async (expectedVersion: string) => {
    if (updateTaskRef.current?.active) return;
    const attemptId = ++installAttemptRef.current;
    const startTaskId = updateTaskRef.current?.task_id ?? 0;
    setUpdateTask((prev) => {
      if (prev?.active) return prev;
      return {
        task_id: prev?.task_id ?? 0,
        active: true,
        latest_version: expectedVersion,
        progress: {
          task_id: prev?.task_id ?? 0,
          latest_version: expectedVersion,
          stage: "downloading",
          downloaded: 0,
          total: availableUpdate?.asset?.size ?? 0,
          percent: 0,
          error_code: null,
          message: null,
        },
      };
    });
    try {
      await api.downloadAndInstallUpdate(expectedVersion);
    } catch (err) {
      if (attemptId !== installAttemptRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      let cancelled = msg.includes("已取消");
      const busyConflict = msg.includes("已有更新正在下载");
      const latestEv = lastUpdateProgressRef.current;
      let evCode =
        latestEv &&
        latestEv.task_id > startTaskId &&
        latestEv.latest_version === expectedVersion &&
        (latestEv.stage === "error" || latestEv.stage === "cancelled")
          ? latestEv.error_code
          : null;
      let fetchedTerminalStatus: UpdateTaskStatus | null = null;
      if (!cancelled && !busyConflict && !evCode) {
        const status = await api.getUpdateStatus().catch(() => null);
        if (attemptId !== installAttemptRef.current) return;
        if (
          status &&
          status.task_id > startTaskId &&
          status.latest_version === expectedVersion &&
          !status.active &&
          (status.progress.stage === "error" || status.progress.stage === "cancelled")
        ) {
          fetchedTerminalStatus = status;
          if (status.progress.stage === "cancelled") {
            cancelled = true;
          }
          evCode = status.progress.error_code;
        }
      }
      const errorCode = cancelled
        ? "cancelled"
        : evCode ?? (msg.includes("浏览器预览模式") ? "browser_preview" : null);
      setUpdateTask((prev) => {
        // Never overwrite an active task on a busy conflict.
        if (busyConflict && prev?.active) return prev;
        // If we fetched a verified backend terminal status for this attempt's task,
        // adopt it when `prev` is absent, older, or still showing an active stage for
        // the exact same task_id — while never clobbering a strictly newer task_id.
        if (fetchedTerminalStatus) {
          if (prev && prev.task_id > fetchedTerminalStatus.task_id) return prev;
          if (
            prev &&
            prev.task_id === fetchedTerminalStatus.task_id &&
            !prev.active &&
            (prev.progress.stage === "error" || prev.progress.stage === "cancelled")
          ) {
            return prev;
          }
          return fetchedTerminalStatus;
        }
        // Otherwise never overwrite an active task (same-version or different-version) or any newer task.
        if (prev && prev.task_id > startTaskId && (prev.active || prev.latest_version !== expectedVersion)) {
          return prev;
        }
        // If backend already emitted the terminal event for this exact task, keep it intact.
        if (
          prev &&
          prev.task_id > startTaskId &&
          !prev.active &&
          prev.latest_version === expectedVersion &&
          (prev.progress.stage === "error" || prev.progress.stage === "cancelled")
        ) {
          return prev;
        }
        const taskId = prev?.task_id ?? startTaskId;
        const code = cancelled ? "cancelled" : prev?.progress.error_code ?? errorCode;
        return {
          task_id: taskId,
          active: false,
          latest_version: expectedVersion,
          progress: {
            task_id: taskId,
            latest_version: expectedVersion,
            stage: cancelled ? "cancelled" : "error",
            downloaded: 0,
            total: availableUpdate?.asset?.size ?? 0,
            percent: 0,
            error_code: code,
            message: msg,
          },
        };
      });
      if (!cancelled) {
        const friendly = localizeUpdateError(errorCode, msg, tr);
        toast.error(tr(`更新失败：${friendly}`, `Update failed: ${friendly}`));
      }
    }
  }, [availableUpdate?.asset?.size, tr]);

  const handleCancelUpdateInstall = useCallback(async () => {
    try {
      await api.cancelUpdateDownload();
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlistenState: (() => void) | null = null;
    let unlistenFocus: (() => void) | null = null;
    let hadBlur = false;
    let lastFocusSyncAt = 0;

    const checkChanges = () => {
      setStateVersion((v) => v + 1);
      void loadProfilesAndDiff("incremental");
    };

    const triggerFocusSync = () => {
      const now = Date.now();
      if (now - lastFocusSyncAt < 250) return;
      lastFocusSyncAt = now;
      checkChanges();
      const cur = settingsRef.current;
      if (cur.auto_check_updates) {
        api.checkForUpdates(true).then((info) => {
          if (info?.has_update && info.latest_version !== cur.skipped_update_version) {
            setAvailableUpdate(info);
          }
        }).catch(() => {});
      }
    };

    api.onBackendStateChanged(checkChanges).then((fn) => {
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
  }, [loadProfilesAndDiff]);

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
      setQuickOpen(false);
      setChooserAnchor(null);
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

  const assocByTarget = useMemo(() => {
    const m = new Map<string, AssocSummary>();
    for (const a of associations) {
      m.set(a.target, a);
    }
    return m;
  }, [associations]);

  const { filtered, counts } = useMemo(
    () => filterAssociations(associations, diffMap, selectedCat, activeDiff ? latchFilter : "all", search),
    [associations, diffMap, selectedCat, activeDiff, latchFilter, search]
  );
  const searchOutsideScope = search.trim() && (selectedCat !== "all" || latchFilter !== "all")
    ? associations.filter((a) => matchesSearch(search.trim().toLowerCase(), a, diffMap.get(a.target))).length - filtered.length : 0;
  const missingOnly = selectedCat === "missing";
  const missingCount = counts.get("missing") ?? 0;
  const hasMissing = associations.some((a) => a.executable_missing);
  const hasScope = Boolean(search.trim() || selectedCat !== "all" || (activeDiff && latchFilter !== "all"));
  const scopedAbnormal = useMemo(() => {
    if (!hasScope) return abnormalItems;
    const effectiveLatch = activeDiff ? latchFilter : "all";
    if (effectiveLatch === "free") return [];
    const q = search.trim().toLowerCase();
    return abnormalItems.filter((item) => {
      const row = assocByTarget.get(item.target);
      if (selectedCat === "missing") {
        // Failed saved apps have no restore action. The list offers replacement by app or format.
        if (!row?.executable_missing || item.status === "target_missing") return false;
      } else if (selectedCat !== "all" && item.category !== selectedCat) return false;
      return matchesSearch(q, row, item);
    });
  }, [abnormalItems, assocByTarget, hasScope, activeDiff, latchFilter, selectedCat, search]);
  const singleResult = Boolean(search.trim() && filtered.length === 1 && !missingOnly);
  const reviewing = Boolean(showChanges && activeDiff && activeProfile);
  const previewItems = useMemo(() => abnormalItems.filter((item) =>
    applyPreview?.targets.includes(item.target) && (!applyPreview.keep ||
      (item.status === "drifted" && item.actual_prog_id && !item.actual_executable_missing))),
    [abnormalItems, applyPreview]);

  // Only a new difference should open the review. Rechecks, including refocus,
  // must not take the user away from a category or an open editor.
  const lastDifferences = useRef(new Set<string>());
  useEffect(() => {
    if (profileStatus !== "ready") return;
    const next = new Set(abnormalItems.map(i => JSON.stringify([
      activeProfile?.id, i.target, i.actual_prog_id, i.expected_prog_id, i.status,
    ])));
    const added = [...next].some(key => !lastDifferences.current.has(key));
    lastDifferences.current = next;
    if (!added || hasScope || ledgerView !== "category" || document.activeElement === searchRef.current ||
      document.querySelector('[role="dialog"], [role="menu"], .das-popover, .lt-sections :focus')) return;
    setShowChanges(true);
  }, [abnormalItems, activeProfile?.id, profileStatus, hasScope, ledgerView]);
  const missingItems = useMemo(
    () => abnormalItems.filter((item) => item.status === "target_missing" &&
      (!missingScope || missingScope.includes(item.target))),
    [abnormalItems, missingScope]
  );
  const clearScope = () => {
    setShowChanges(false);
    setSearch("");
    setSelectedCat("all");
    setLatchFilter("all");
  };

  const saveTargets = useMemo(
    () => filtered.filter((a) => a.effective_prog_id && !a.executable_missing).map((a) => a.target),
    [filtered]
  );

  useEffect(() => {
    workspaceRef.current?.scrollTo(0, 0);
  }, [selectedCat, latchFilter, search, includeAllUser, ledgerView, reviewing]);

  // Recovery handlers
  const handleConfirmRestoreSelected = async (targets: string[]) => {
    if (!activeProfile || !activeDiff || restoringAll || restoringOne || targets.length === 0) return;
    setRestoringAll(true);
    try {
      const items = targets.map(t => diffMap.get(t)!);
      const observed = items.every(i => i.actual_prog_id)
        ? Object.fromEntries(items.map(i => [i.target, i.actual_prog_id!])) : undefined;
      if (applyPreview?.keep) {
        if (!observed) throw new Error(tr("当前应用已变化，请重新核对", "Defaults changed. Review again."));
        const previous = Object.fromEntries(targets.map(t => [t, activeProfile.rules[t]]));
        const updated = await api.keepDetectedDefaults(activeProfile.id, previous, observed);
        noteRules(activeProfile, updated, targets, tr(`已更新「${updated.name}」中的 ${targets.length} 条规则`,
          `Updated ${targets.length} rules in “${updated.name}”`));
        setApplyPreview(null);
        await syncFromSystem();
        return;
      }
      const expected = Object.fromEntries(items.map(i => [i.target, i.expected_prog_id]));
      const rep = await api.applyProfileById(activeProfile.id, true, targets, expected, observed);
      history.notePending(rep.items, activeProfile.id);
      setApplyPreview(null);
      const issues = applyIssueSummary(rep, tr);
      if (issues) {
        if (rep.applied_count) noteDefaults(rep);
        toast.warning(rep.applied_count ? tr(`已按「${activeProfile.name}」更改 ${rep.applied_count} 项，${issues}`, `Applied “${activeProfile.name}” to ${rep.applied_count} formats. ${issues}`) : issues);
      } else if (rep.applied_count > 0) {
        noteDefaults(rep, tr(`已按「${activeProfile.name}」更改 ${rep.applied_count} 项默认应用`, `Applied “${activeProfile.name}” to ${rep.applied_count} formats`));
      } else {
        toast.info(tr("所选格式已与配置一致", "Selected formats already match"));
      }
      syncFromSystem();
    } catch (err) {
      toast.error(applyPreview?.keep
        ? tr(`无法更新配置，${err}`, `Could not update the profile. ${err}`)
        : tr(`未能按配置更改默认应用，${err}`, `Could not apply the profile. ${err}`));
      void syncFromSystem();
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
      }, item.actual_prog_id ? { [item.target]: item.actual_prog_id } : undefined);
      history.notePending(rep.items, activeProfile.id);
      if (rep.failed_count || rep.missing_target_count) {
        toast.warning(`${item.target} · ${applyIssueSummary(rep, tr)}`);
        syncFromSystem();
      } else if (rep.applied_count > 0) {
        noteDefaults(rep, tr(`${item.target} 已按配置改为 ${item.expected_display_name}`, `${item.target} now uses ${item.expected_display_name} from the profile`));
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
    if (!activeProfile || !item.actual_prog_id || item.actual_executable_missing || restoringOne || restoringAll) return;
    setRestoringOne(item.target);
    try {
      const assoc = associations.find((a) => a.target === item.target);
      const updated = await api.upsertRuleInProfile(activeProfile.id, item.target, {
        ...activeProfile.rules[item.target],
        prog_id: item.actual_prog_id,
        display_name: item.actual_display_name ?? item.actual_prog_id,
        executable_hint: assoc?.executable
          ? assoc.executable.split(/[\\/]/).pop() ?? null
          : null,
        guard_mode: item.guard_mode,
      });
      const name = item.actual_display_name ?? item.actual_prog_id;
      noteRules(activeProfile, updated, [item.target], tr(`已将 ${item.target} 的 ${name} 存入「${activeProfile.name}」`, `Saved ${name} for ${item.target} in “${activeProfile.name}”`));
      await syncFromSystem();
    } catch (err) {
      toast.error(tr(`无法更新配置，${err}`, `Could not update the profile. ${err}`));
    } finally {
      setRestoringOne(null);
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

  const openCaptureModal = () => setCaptureTargets(filtered.map((a) => a.target));
  const backupDefaults = async () => {
    if (backingUp) return;
    setBackingUp(true);
    setRecordsOpen(true);
    try {
      const count = await api.captureInstallBackup();
      setStateVersion((n) => n + 1);
      toast.success(tr(`已备份 ${count} 种格式。安装后到「历史」查看变化。`,
        `Backed up ${count} formats. Compare them in History after installation.`));
    } catch (err) {
      toast.error(tr(`备份失败，${err}`, `Backup failed. ${err}`));
    } finally {
      setBackingUp(false);
    }
  };
  const listUnavailable = !associations.length && (loadingAssoc || !!scanError);
  const loadingList = listUnavailable && !scanError;
  const showingPreview = loadingList && !includeAllUser && !hasScope && previewRows.length > 0;
  const starting = profileStatus === "loading" && loadingList && !showingPreview;
  const refreshing = loadingAssoc || refreshState === "pending";
  const refreshed = refreshState === "done" && !refreshing && !scanError && profileStatus === "ready";
  const showGuide = !profiles.length && !hasScope && profileStatus === "ready" && associations.length > 0;

  const handleSaveCheck = async (profile: AssocProfile, activate: boolean, targets: string[]) => {
    setCheckSaving(true);
    try {
      const saved = await api.saveProfile(profile);
      setCheckOpen(false);
      if (!activate) {
        toast.success(tr(`已保存「${saved.name}」，未切换配置`, `Saved “${saved.name}” without switching profiles`));
        await loadProfilesAndDiff();
        return;
      }
      try {
        await api.setActiveProfile(saved.id);
      } catch (err) {
        toast.error(tr(`已保存「${saved.name}」，但未能启用。${err}`, `Saved “${saved.name}”, but activation failed. ${err}`));
        await loadProfilesAndDiff();
        return;
      }
      clearScope();
      if (!targets.length) {
        toast.success(tr(`已启用「${saved.name}」，默认应用保持不变`, `Activated “${saved.name}”. Defaults are unchanged.`));
        await loadProfilesAndDiff();
        return;
      }
      try {
        const expected = Object.fromEntries(targets.map((t) => [t, profile.rules[t].prog_id]));
        const rep = await api.applyProfileById(saved.id, true, targets, expected);
        history.notePending(rep.items, saved.id);
        const issues = applyIssueSummary(rep, tr);
        const message = tr(`已启用「${saved.name}」，更改了 ${rep.applied_count} 项默认应用`,
          `Activated “${saved.name}”. Changed ${rep.applied_count} defaults.`);
        if (issues) toast.warning(message + " · " + issues);
        if (rep.applied_count) noteDefaults(rep, issues ? undefined : message);
        else if (!issues) toast.success(message);
      } catch (err) {
        toast.error(tr(`已启用「${saved.name}」，默认应用更改未完成。${err}`, `Activated “${saved.name}”. Could not finish changing defaults. ${err}`));
      }
      await syncFromSystem();
    } finally {
      setCheckSaving(false);
    }
  };

  const handleImportPath = async (path: string, conflictIssue?: SyncConflictIssue) => {
    const seq = ++importSeqRef.current;
    try {
      const preview = await api.readProfilePreview(path);
      if (seq !== importSeqRef.current) return;
      let conflictTarget: AssocProfile | null = null;
      if (conflictIssue) {
        if (preview.id !== conflictIssue.profile_id) {
          toast.warning(
            tr(
              "该冲突副本的内容已变化，请重新执行配置健康检查",
              "This conflict copy changed on disk. Re-run Config Health Check."
            )
          );
          return;
        }
        conflictTarget = await api.getCanonicalProfileById(conflictIssue.profile_id);
        if (seq !== importSeqRef.current) return;
        if (!conflictTarget) {
          toast.warning(
            tr(
              "原规范配置文件已不存在，无法合并；可重新检查并使用「恢复文件名」，或另存为新配置",
              "Canonical profile file is gone. Re-run Config Health to restore its filename, or save as a new profile."
            )
          );
        }
      }
      setImportTargetProfile(conflictTarget);
      setImportConflictFile(conflictIssue ? conflictIssue.file_name : null);
      setImportPreviewPath(path);
      setImportPreviewProfile(preview);
    } catch (err) {
      if (seq !== importSeqRef.current) return;
      toast.error(tr(`读取配置失败：${String(err)}`, `Failed to read profile: ${String(err)}`));
    }
  };

  const handleImportJson = async () => {
    const path = isTauriRuntime()
      ? await api.pickFile(tr("导入配置 JSON", "Import Profile JSON"), ["json"])
      : "mock-import.json";
    if (!path) return;
    await handleImportPath(path);
  };

  const handleFixHealthMissingProfile = async (issue: ProfileMissingAppsIssue) => {
    const seq = ++healthFixSeqRef.current;
    try {
      const fresh = await api.listProfiles();
      if (seq !== healthFixSeqRef.current) return;
      setProfiles(fresh);
      const targetProfile = fresh.find((p) => p.id === issue.profile_id);
      if (!targetProfile) {
        toast.warning(tr("找不到对应配置，请先刷新", "Profile not found. Refresh and retry."));
        return;
      }
      const missing = await api.listMissingRulesForProfile(targetProfile.id);
      if (seq !== healthFixSeqRef.current) return;
      if (missing.length === 0) {
        toast.success(tr("该配置的缺失软件已全部处理", "All missing apps in this profile are resolved"));
        return;
      }
      setHealthMissingTarget({ profile: targetProfile, items: missing });
    } catch (err) {
      if (seq !== healthFixSeqRef.current) return;
      toast.error(tr(`无法核对该配置，${err}`, `Could not check profile. ${err}`));
    }
  };

  const effectiveMergeTarget = useMemo(() => {
    if (importConflictFile) {
      return importTargetProfile;
    }
    return activeProfile;
  }, [importConflictFile, importTargetProfile, activeProfile]);

  const clearImportModal = useCallback(() => {
    setImportPreviewPath(null);
    setImportPreviewProfile(null);
    setImportTargetProfile(null);
    setImportConflictFile(null);
  }, []);

  const handleConfirmMergeImport = async (selectedRules: Record<string, AssociationRule>) => {
    const target = effectiveMergeTarget;
    if (!target) return;
    const wasConflict = Boolean(importConflictFile);
    setImportBusy(true);
    try {
      const updated = await api.mergeProfileRules(target.id, selectedRules);
      if (target.id === activeIdRef.current) noteRules(target, updated, Object.keys(selectedRules));
      clearImportModal();
      const diff = await loadProfilesAndDiff();
      const count = Object.keys(selectedRules).length;
      if (diff && activeIdRef.current === target.id && diff.missing_target_count > 0) {
        toast.warning(
          tr(
            `已合并 ${count} 条规则。当前配置有 ${diff.missing_target_count} 项找不到指定应用。`,
            `Merged ${count} rules. Apps for ${diff.missing_target_count} formats in the active profile are unavailable.`
          )
        );
        setMissingScope(null);
        setMissingWizardOpen(true);
      } else if (wasConflict) {
        toast.success(
          tr(
            `已将 ${count} 项规则合并至「${target.name}」，可回到「配置健康检查」隔离旧冲突副本`,
            `Merged ${count} rules into "${target.name}". You can now quarantine the conflict copy in Config Health.`
          )
        );
      } else {
        toast.success(
          tr(
            `已将 ${count} 项规则合并至「${target.name}」`,
            `Merged ${count} rules into "${target.name}"`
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
        try {
          await api.setActiveProfile(imported.id);
        } catch (err) {
          clearImportModal();
          await loadProfilesAndDiff();
          toast.error(tr(`已导入「${imported.name}」，未能启用。${err}`, `Imported “${imported.name}”, but activation failed. ${err}`));
          return;
        }
      }
      clearImportModal();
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

  const handleRetentionModeChange = async (mode: SnapshotRetentionMode) => {
    const saved = await api.updateAppSettings({ ...settings, snapshot_retention_mode: mode });
    if (saved.active_profile_id === activeIdRef.current) setSettings(saved);
    else await loadProfilesAndDiff();
    toast.success(tr("已更新备份保留策略", "Backup retention policy updated"));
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

  const statusTone = snoozeSecs === 0 && settings.watchdog_enabled && activeProfile && activeDiff ? "ok" : "idle";

  const inspectorSummary = useMemo(
    () => associations.find((a) => a.target === inspectorTarget) ?? null,
    [associations, inspectorTarget]
  );

  const inspectorEver = useEverOpened(inspectorTarget !== null);
  const appActionsEver = useEverOpened(selectedApp !== null);
  const importEver = useEverOpened(Boolean(importPreviewProfile));
  const cleanupEver = useEverOpened(cleanupOpen);
  const applyPreviewEver = useEverOpened(applyPreview !== null);
  const checkEver = useEverOpened(checkOpen);
  const missingEver = useEverOpened(missingWizardOpen || healthMissingTarget !== null);
  const batchEver = useEverOpened(batchOpen);
  const recordsEver = useEverOpened(recordsOpen);
  const portableEver = useEverOpened(portableOpen);
  const settingsEver = useEverOpened(settingsOpen);
  const healthEver = useEverOpened(healthOpen);

  useEffect(() => {
    if (showChanges && hasScope && !scopedAbnormal.length) setShowChanges(false);
  }, [showChanges, hasScope, scopedAbnormal.length]);

  const hasVisibleUpdate = Boolean(
    availableUpdate?.has_update &&
    availableUpdate.latest_version !== settings.skipped_update_version
  );

  return (
    <ChangeProvider value={history}>
    <div className={`lt-shell${railHidden ? " lt-rail-hidden" : ""}`}>
      <GlassOptics mode={glass} />
      <header className="lt-topbar" data-tauri-drag-region="deep">
        <div className="lt-topbar-inner">
          <div className="lt-brand">
            <img className="lt-app-mark" src={appIcon} alt="" draggable={false} />
            Latch
          </div>
          <div className="lt-pane-heading">
            <Button size="sm" variant="ghost" icon={<PanelLeft size={17} />}
              aria-label={railHidden ? tr("显示侧栏", "Show sidebar") : tr("隐藏侧栏", "Hide sidebar")}
              title={railHidden ? tr("显示侧栏", "Show sidebar") : tr("隐藏侧栏", "Hide sidebar")}
              onClick={() => setRailHidden(v => !v)} />
            <h1>
              {reviewing ? tr("打开方式变化", "Changes") : missingOnly ? tr("失效关联", "Missing apps")
                : search.trim() ? tr("搜索结果", "Search results")
                : selectedCat !== "all" ? categoryLabel(selectedCat)
                : activeDiff && latchFilter === "latched" ? tr("已加入配置", "In profile")
                : activeDiff && latchFilter === "free" ? tr("未加入配置", "Not in profile")
                : tr("全部格式", "All formats")}
              {hasScope && !reviewing && !listUnavailable && <span className="lt-result-count">{filtered.length}</span>}
            </h1>
            {reviewing && (railHidden || hasScope) && <Button size="sm" variant="ghost" onClick={() => setShowChanges(false)}>
              {tr("返回列表", "Back to list")}
            </Button>}
          </div>
          <div className="lt-topbar-right">
            {railHidden && !reviewing && abnormalCount > 0 && <Button size="sm" variant="ghost"
              onClick={() => { clearScope(); setShowChanges(true); }}>
              {tr(`变化 (${abnormalCount})`, `Changes (${abnormalCount})`)}
            </Button>}
            <Button size="sm" variant="ghost" className="lt-quick-trigger" icon={<Search size={14} />}
              aria-keyshortcuts="Control+k" title={tr("快速查找 · Ctrl+K", "Quick search · Ctrl+K")} onClick={() => setQuickOpen(true)}>
              {tr("快速查找", "Quick search")}<kbd>Ctrl K</kbd>
            </Button>
            <div className="lt-topbar-group">
              <Button
                size="sm"
                variant="ghost"
                icon={<History size={14} />}
                onClick={() => setRecordsOpen(true)}
                title={tr("历史与变更日志 · Ctrl+Z 核对最近操作", "History · Ctrl+Z to review undo")}
              >
                {tr("历史", "History")}
              </Button>

              <Button
                size="sm"
                variant="ghost"
                icon={<ClipboardCheck size={14} />}
                onClick={() => setCheckOpen(true)}
                disabled={loadingAssoc || listUnavailable}
                title={tr("默认应用体检", "Default app check")}
              >
                {tr("体检", "Check")}
              </Button>

              <Button
                size="sm"
                variant="ghost"
                icon={<Settings size={14} />}
                onClick={() => setSettingsOpen(true)}
                title={
                  hasVisibleUpdate && availableUpdate
                    ? tr(`设置 · 发现新版本 v${availableUpdate.latest_version}`, `Settings · Update v${availableUpdate.latest_version} available`)
                    : tr("外观、保护与维护设置", "Settings & cleanup")
                }
              >
                {tr("设置", "Settings")}
                {hasVisibleUpdate && <span className="lt-update-dot" aria-label={tr("有新版本可用", "Update available")} />}
              </Button>
            </div>

            <span className="lt-topbar-sep" aria-hidden="true" />

            <Button
              size="sm"
              variant="ghost"
              icon={refreshed ? <Check size={15} className="lt-refreshed" /> :
                <RefreshCw size={14} className={refreshing ? "das-spin" : ""} />}
              onClick={refreshManually}
              aria-busy={refreshing}
              aria-keyshortcuts="F5 Control+r"
              title={tr("重新读取系统设置 · F5", "Refresh from system · F5")}
              aria-label={tr("刷新", "Refresh")}
            />
          </div>
        </div>
      </header>
      <WindowControls />

      <div className="lt-workspace">
        <aside className="lt-nav">
          <div className="das-search" data-tauri-drag-region="false">
            <span className="das-search-icon">
              <Search size={15} />
            </span>
            <input
              ref={searchRef}
              type="text"
              className="das-search-input"
              value={search}
              onChange={(e) => { setShowChanges(false); setSearch(e.target.value); }}
              spellCheck={false}
              placeholder={tr("筛选格式或应用", "Format or app")}
              aria-label={tr("搜索格式或应用", "Search formats or apps")}
              aria-keyshortcuts="/"
              title={tr("/ 搜索，↓ 选择格式，回车查看", "/ to search, ↓ to select, Enter to open")}
              onKeyDown={(e) => {
                if (showingPreview || e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
                if (e.key === "Escape") setSearch("");
                if (reviewing) return;
                if (e.key !== "ArrowDown" && e.key !== "Enter") return;
                e.preventDefault();
                const list = workspaceRef.current!;
                const keys = list.querySelectorAll<HTMLButtonElement>(".lt-sections .lt-key");
                const first = keys[0] ?? list.querySelector<HTMLButtonElement>(".lt-stage-ext, .lt-custom-entry button, .lt-outside");
                const q = search.trim().toLowerCase().replace(/:$/, "");
                const exact = q && Array.from(keys).find(({ dataset }) =>
                  dataset.ledgerId === q || dataset.ledgerId === "." + q);
                const target = exact || first;
                target?.focus();
                if (e.key === "Enter" && !e.repeat && q && (exact || keys.length <= 1)) target?.click();
              }}
            />
            {search ? (
              <button
                type="button"
                className="das-search-clear"
                onClick={() => { setSearch(""); searchRef.current?.focus(); }}
                aria-label={tr("清空搜索", "Clear search")}
              >
                <X size={12} />
              </button>
            ) : (
              <span className="das-kbd">/</span>
            )}
          </div>
          <FormatNavigator
            reviewing={reviewing}
            changes={abnormalCount}
            onReview={() => { clearScope(); setShowChanges(true); }}
            counts={listUnavailable ? null : counts}
            selectedCat={selectedCat}
            onSelectCat={cat => {
              if (reviewing) clearScope();
              if (cat === "all") setLatchFilter("all");
              setSelectedCat(cat);
            }}
            hasMissing={hasMissing}
            hasOther={associations.some((a) => a.category === "other")}
            latchFilter={activeDiff ? latchFilter : null}
            onLatchFilterChange={filter => { setShowChanges(false); setLatchFilter(filter); }}
            includeAllUser={includeAllUser}
            onToggleIncludeAllUser={(next) => {
              setIncludeAllUser(next);
              if (!next && selectedCat === "other") setSelectedCat("all");
            }}
          />
          <div className="lt-nav-profile">
            {(() => {
              const shieldOff = Boolean(
                activeProfile && (!settings.watchdog_enabled || snoozeSecs > 0 || profileStatus === "failed")
              );
              const statusText = starting
                ? null
                : showingPreview
                ? tr("上次结果 · 核对中", "Checking saved view…")
                : profileStatus === "failed"
                ? tr("核对失败 · 点击重试", "Check failed · Retry")
                : profileStatus === "loading" || (activeProfile && !activeDiff)
                ? tr("正在核对…", "Checking…")
                : !activeProfile
                ? tr("未启用配置", "No active profile")
                : !settings.watchdog_enabled
                ? tr(`提醒已暂停 · ${latchedRuleCount} 项`, `Protection off · ${latchedRuleCount}`)
                : snoozeSecs > 0
                ? tr(`已暂停 · 剩 ${snoozeMins} 分钟`, `Paused · ${snoozeMins}m left`)
                : pausedCount > 0
                ? tr(`${pausedCount} 项暂停 · ${latchedRuleCount} 项`, `${pausedCount} paused · ${latchedRuleCount}`)
                : tr(`保护中 · ${latchedRuleCount} 项`, `Guarding · ${latchedRuleCount}`);
              const quickAction = profileStatus === "failed"
                ? { label: tr("重新核对系统配置", "Retry system check"), onClick: syncFromSystem }
                : activeProfile && !settings.watchdog_enabled
                ? {
                    label: tr("开启后台保护", "Enable protection"),
                    onClick: () => {
                      void handleUpdateSettings({ ...settings, watchdog_enabled: true }).catch((err) =>
                        toast.error(tr(`无法开启后台保护，${err}`, `Could not turn on protection. ${err}`))
                      );
                    },
                  }
                : activeProfile && snoozeSecs > 0
                ? { label: tr("恢复后台保护", "Resume protection"), onClick: () => { void handleSnoozeChange(0); } }
                : null;
              return (
                <>
                  {quickAction && (
                    <button
                      type="button"
                      className="lt-guard-summary clickable lt-guard-pill"
                      onClick={quickAction.onClick}
                      title={quickAction.label}
                    >
                      <span className={`lt-status-dot ${statusTone}`} aria-hidden="true" />
                      {quickAction.label}
                    </button>
                  )}
                  <ProfilePopover
                    loading={profileStatus === "loading"}
                    profiles={profiles}
                    activeProfile={activeProfile}
                    statusText={statusText}
                    shieldOff={shieldOff}
                    quickAction={quickAction}
                    onSelectProfile={handleSelectProfile}
                    onOpenCapture={openCaptureModal}
                    onBackup={backupDefaults}
                    onOpenPreset={() => setPresetOpen(true)}
                    onOpenPortable={() => setPortableOpen(true)}
                    onOpenHealth={() => setHealthOpen(true)}
                    onImportJson={handleImportJson}
                    onManage={() => setProfileOpen(true)}
                  />
                </>
              );
            })()}
          </div>
        </aside>
        <main className={`lt-canvas${reviewing ? " is-review" : ""}`} {...(showingPreview ? { inert: "" } : {})}>
          {!reviewing && <div className="lt-results-head">
            <div className="lt-results-actions">
              {!missingOnly && !singleResult && <SegmentedControl<LedgerView>
                value={ledgerView}
                onChange={setLedgerView}
                ariaLabel={tr("分组方式", "Group formats")}
                options={[
                  { value: "category", label: tr("按分类", "By category") },
                  { value: "app", label: tr("按应用", "By app") },
                ]}
              />}
              {hasScope && (
                <Button size="sm" variant="ghost" className="lt-clear-scope" icon={<X size={12} />} onClick={clearScope}>
                  {tr("清除筛选", "Clear filters")}
                </Button>
              )}
              <span className="lt-refresh-status" role="status">
                {refreshState === "pending" && !loadingList ? tr("正在刷新…", "Refreshing…")
                  : refreshed ? tr("已刷新", "Refreshed") : ""}
              </span>
              {hasScope && scopedAbnormal.length > 1 && <Button variant="ghost" size="sm"
                onClick={() => setShowChanges(true)}>
                {tr(`核对变化 (${scopedAbnormal.length})`, `Changes (${scopedAbnormal.length})`)}
              </Button>}
              <div className="lt-list-commands">
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Layers size={15} />}
                  disabled={listUnavailable || (hasScope && !filtered.length)}
                  title={hasScope ? tr(`只修改当前筛选的 ${filtered.length} 种格式`, `Change ${filtered.length} filtered formats only`) : undefined}
                  onClick={() => setBatchTargets(hasScope ? filtered.map(a => a.target) : [])}
                >
                  {tr("批量修改", "Batch")}
                </Button>
                {!missingOnly && <Button size="sm" variant="ghost" icon={<FilePlus2 size={15} />} onClick={openCaptureModal}
                  disabled={!saveTargets.length || profileStatus !== "ready"}>
                  {hasScope && saveTargets.length
                    ? tr(`保存打开方式 (${saveTargets.length})`, `Save defaults (${saveTargets.length})`)
                    : tr("保存打开方式…", "Save defaults…")}
                </Button>}
              </div>
            </div>
          </div>}

          <div className={`lt-stream${reviewing ? " comparebody" : ""}`} ref={workspaceRef}>
          {scanError && (
            <div className="lt-read-error" role="alert">
              <details>
                <summary>{associations.length
                  ? tr("刷新失败，仍显示上次的结果", "Refresh failed. Showing previous results.")
                  : tr("无法读取默认应用", "Could not read default apps")}</summary>
                <div>{scanError}</div>
              </details>
              <Button size="sm" variant="secondary" disabled={refreshing} onClick={refreshManually}>
                {tr("重试", "Retry")}
              </Button>
            </div>
          )}

          {showGuide && (
            <section className="lt-guide">
              <span>{tr("保存常用的打开方式，以后可以一键改回。", "Save your defaults so you can restore them later.")}</span>
              <Button size="sm" variant="ghost" onClick={() => setPresetOpen(true)}>
                {tr("使用推荐配置…", "Use a preset…")}
              </Button>
            </section>
          )}

          {!reviewing && !hasScope && missingCount > 0 && (
            <button className="lt-missing-summary" type="button" onClick={() => setSelectedCat("missing")}>
              <FileX2 size={16} aria-hidden />
              <span>{tr(`${missingCount} 种格式找不到对应的应用`,
                missingCount === 1 ? "One format has a missing app" : `${missingCount} formats have missing apps`)}</span>
              <strong>{tr("查看并更换", "Review apps")}</strong>
            </button>
          )}
          {!reviewing && searchOutsideScope > 0 && <button className="lt-outside" type="button" onClick={() => {
            setSelectedCat("all"); setLatchFilter("all"); searchRef.current?.focus();
          }}>
            {tr(`筛选外还有 ${searchOutsideScope} 项匹配，查看全部结果`, `${searchOutsideScope} more matches outside this filter. Show all results`)}
          </button>}

          {activeDiff && <GuardActions key={activeProfile?.id} diff={activeDiff}
            onHistory={() => { setShowAudit(true); setRecordsOpen(true); }}
            onAdjust={setInspectorTarget} onRefresh={syncFromSystem} />}
          <PendingTasks activeProfile={activeProfile} diff={activeDiff} associations={associations} stateVersion={stateVersion}
            ready={profileStatus === "ready" && !loadingAssoc && !scanError} onSelectTarget={setInspectorTarget} />
          {reviewing && activeProfile && (!hasScope || scopedAbnormal.length > 0) && <InterceptionStage
            key={JSON.stringify([activeProfile?.id, selectedCat, latchFilter, search.trim().toLowerCase()])}
            activeProfile={activeProfile}
            associations={associations}
            icons={icons}
            abnormalItems={abnormalItems}
            scopedItems={scopedAbnormal}
            filtered={hasScope}
            pausedTargets={activeDiff?.paused_targets}
            restoringAll={restoringAll}
            restoringTarget={restoringOne}
            pending={activeDiff?.pending}
            onRetry={handleConfirmRestoreSelected}
            onSelectTarget={(t) => setInspectorTarget(t)}
            onRestoreAll={(targets, label) => setApplyPreview({ targets, label })}
            onRestoreOne={handleRestoreOne}
            onKeep={targets => setApplyPreview({ targets, keep: true })}
            onBrowse={clearScope}
            onOpenMissingWizard={(targets) => { setMissingScope(targets); setMissingWizardOpen(true); }}
          />}

          {!reviewing && (!scanError || associations.length > 0) && <LatchLedger
            onChoose={(row, anchor) => { setChooserAnchor(anchor); setInspectorTarget(row.target); }}
            onBatch={setBatchTargets}
            busy={restoringAll || Boolean(restoringOne)}
            onRestore={handleRestoreOne}
            expandedTarget={chooserAnchor ? inspectorTarget : null}
            requestIcons={includeAllUser ? requestIcons : undefined}
            filtered={showingPreview ? previewRows : filtered}
            view={missingOnly ? "app" : ledgerView}
            missingOnly={missingOnly}
            hasMissing={hasMissing}
            pausedTargets={activeDiff?.paused_targets}
            associations={associations}
            loading={loadingList && !showingPreview}
            icons={icons}
            activeProfile={activeProfile}
            diffMap={diffMap}
            search={search}
            selectedTarget={inspectorTarget}
            onSelectTarget={(t) => setInspectorTarget(t)}
            onSelectApp={(app) => setSelectedApp(hasScope ? { ...app, scope: filtered.map((a) => a.target) } : app)}
          />}
          </div>
        </main>
      </div>

      {quickOpen && <QuickSearch rows={associations} diffMap={diffMap} icons={icons} initial={search}
        busy={restoringAll || Boolean(restoringOne)} onClose={() => setQuickOpen(false)}
        onSelect={setInspectorTarget} onRestore={handleRestoreOne} />}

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

      {/* Secondary lazy-loaded sheets and modals (isolated Suspense boundaries prevent hiding active sheets) */}
      {inspectorEver && (
        <Suspense fallback={null}>
          <LatchInspector
            anchor={chooserAnchor}
            onExpand={() => setChooserAnchor(null)}
            target={inspectorTarget}
            summary={inspectorSummary}
            background={!settings.watchdog_enabled ? "off" : snoozeSecs > 0 ? "paused" : "active"}
            onPauseChange={loadProfilesAndDiff}
            pausedSeconds={inspectorTarget ? activeDiff?.paused_targets?.[inspectorTarget] ?? 0 : 0}
            diff={inspectorTarget ? diffMap.get(inspectorTarget) ?? null : null}
            activeProfile={activeProfile}
            stateVersion={stateVersion}
            restoring={restoringOne !== null && restoringOne === inspectorTarget}
            onRestoreOne={handleRestoreOne}
            onAcceptActual={handleAcceptActual}
            onClose={() => { setInspectorTarget(null); setChooserAnchor(null); }}
            onChanged={syncFromSystem}
            onOpenPortableRegister={(ext) => {
              setPortablePrefillExe(null);
              setPortablePrefillExt(ext);
              setPortableOpen(true);
            }}
          />
        </Suspense>
      )}

      {appActionsEver && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}

      {importEver && (
        <Suspense fallback={null}>
          <ImportMergeModal
            open={Boolean(importPreviewProfile)}
            incoming={importPreviewProfile}
            targetProfile={effectiveMergeTarget}
            targetIsActive={Boolean(effectiveMergeTarget && effectiveMergeTarget.id === activeProfile?.id)}
            isConflictCopy={Boolean(importConflictFile)}
            busy={importBusy}
            onClose={clearImportModal}
            onMergeIntoTarget={handleConfirmMergeImport}
            onSaveAsNew={handleConfirmSaveImportedNew}
          />
        </Suspense>
      )}

      {cleanupEver && (
        <Suspense fallback={null}>
          <CleanupSheet
            open={cleanupOpen}
            stateVersion={stateVersion}
            onClose={() => setCleanupOpen(false)}
            onCleaned={syncFromSystem}
          />
        </Suspense>
      )}

      {healthEver && (
        <Suspense fallback={null}>
          <HealthSheet
            open={healthOpen}
            stateVersion={stateVersion}
            onClose={() => setHealthOpen(false)}
            onChanged={syncFromSystem}
            onStorageChanged={() => {
              history.clear();
              importSeqRef.current += 1;
              healthFixSeqRef.current += 1;
              setHealthMissingTarget(null);
              clearImportModal();
              api.getSystemEnv().then(setEnv).catch(() => {});
              syncFromSystem();
            }}
            onMergeConflictFile={(item) => { void handleImportPath(item.path, item); }}
            onFixMissingProfileApps={(issue) => { void handleFixHealthMissingProfile(issue); }}
          />
        </Suspense>
      )}

      {applyPreviewEver && activeProfile && (
        <Suspense fallback={null}>
          <ApplyPreviewModal
            key={activeProfile.id}
            open={applyPreview !== null}
            scopeLabel={applyPreview?.label}
            saveCurrent={applyPreview?.keep}
            profileName={activeProfile.name}
            items={previewItems}
            applying={restoringAll}
            onClose={() => setApplyPreview(null)}
            onConfirm={handleConfirmRestoreSelected}
          />
        </Suspense>
      )}

      {checkEver && (
        <Suspense fallback={null}>
          <DefaultCheckModal
            open={checkOpen}
            associations={associations}
            busy={checkSaving}
            onSave={handleSaveCheck}
            activeProfile={activeProfile}
            profiles={profiles}
            onClose={() => setCheckOpen(false)}
          />
        </Suspense>
      )}

      {missingEver && (
        <Suspense fallback={null}>
          <MissingAppsModal
            open={healthMissingTarget !== null || missingWizardOpen}
            profile={
              healthMissingTarget
                ? profiles.find((p) => p.id === healthMissingTarget.profile.id) ?? healthMissingTarget.profile
                : activeProfile
            }
            active={!healthMissingTarget || healthMissingTarget.profile.id === activeProfile?.id}
            missingItems={healthMissingTarget?.items ?? missingItems}
            onClose={() => {
              setHealthMissingTarget(null);
              setMissingWizardOpen(false);
            }}
            onUpdated={syncFromSystem}
          />
        </Suspense>
      )}

      {batchEver && (
        <Suspense fallback={null}>
          <CategoryBatchSheet
            open={batchOpen}
            scopedTargets={batchTargets?.length ? batchTargets : undefined}
            initialCategory={selectedCat === "all" || selectedCat === "missing" ? "documents" : selectedCat}
            associations={associations}
            activeProfile={activeProfile}
            stateVersion={stateVersion}
            onClose={() => setBatchTargets(null)}
            onApplied={syncFromSystem}
          />
        </Suspense>
      )}

      {recordsEver && (
        <Suspense fallback={null}>
          <RecordsSheet
            open={recordsOpen}
            showAudit={showAudit}
            activeProfile={activeProfile}
            diffMap={diffMap}
            backingUp={backingUp}
            onBackup={backupDefaults}
            guardedProfile={settings.watchdog_enabled && snoozeSecs === 0 ? activeProfile : null}
            retentionMode={settings.snapshot_retention_mode ?? "unlimited"}
            stateVersion={stateVersion}
            onClose={() => { setRecordsOpen(false); setShowAudit(false); }}
            onRollbackDone={syncFromSystem}
            onRetentionModeChange={handleRetentionModeChange}
          />
        </Suspense>
      )}

      {portableEver && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}

      {settingsEver && (
        <Suspense fallback={null}>
          <SettingsSheet
            open={settingsOpen}
            stateVersion={stateVersion}
            settings={settings}
            env={env}
            hasActiveProfile={Boolean(activeProfile)}
            snoozeSecs={snoozeSecs}
            themeMode={themeMode}
            glass={glass}
            onGlassChange={(value) => {
              setGlass(value);
              try {
                localStorage.setItem("latch-glass", value);
              } catch (err) {
                toast.error(tr(`无法保存外观设置，${err}`, `Could not save appearance. ${err}`));
              }
            }}
            availableUpdate={availableUpdate}
            updateTask={updateTask}
            onClose={() => setSettingsOpen(false)}
            onThemeModeChange={setThemeMode}
            onUpdateSettings={handleUpdateSettings}
            onSnoozeChange={handleSnoozeChange}
            onCheckCompleted={syncFromSystem}
            onStorageChanged={() => {
              history.clear();
              importSeqRef.current += 1;
              healthFixSeqRef.current += 1;
              setHealthMissingTarget(null);
              clearImportModal();
              api.getSystemEnv().then(setEnv).catch(() => {});
              syncFromSystem();
            }}
            onOpenCleanup={() => setCleanupOpen(true)}
            onOpenHealth={() => setHealthOpen(true)}
            onUpdateInfoChange={setAvailableUpdate}
            onStartUpdateInstall={handleStartUpdateInstall}
            onCancelUpdateInstall={handleCancelUpdateInstall}
          />
        </Suspense>
      )}

      {captureTargets !== null && (
        <Suspense fallback={null}>
          <CaptureProfileModal
            associations={associations}
            initialTargets={captureTargets}
            activeProfile={activeProfile}
            icons={icons}
            onClose={() => setCaptureTargets(null)}
            onSaved={() => {
              setCaptureTargets(null);
              void loadProfilesAndDiff();
            }}
          />
        </Suspense>
      )}

      {presetOpen && (
        <Suspense fallback={null}>
          <PresetModal
            profiles={profiles}
            onClose={() => setPresetOpen(false)}
            onSaved={() => {
              setPresetOpen(false);
              void loadProfilesAndDiff();
            }}
          />
        </Suspense>
      )}

      {profileOpen && activeProfile && (
        <Suspense fallback={null}>
          <ProfileSheet
            key={activeProfile.id}
            profile={activeProfile}
            diffMap={diffMap}
            background={!settings.watchdog_enabled ? "off" : snoozeSecs > 0 ? "paused" : "active"}
            pausedTargets={activeDiff?.paused_targets}
            onClose={() => setProfileOpen(false)}
            onRename={() => {
              setEditName(activeProfile.name);
              setEditDesc(activeProfile.description);
              setRenameOpen(true);
            }}
            onDeactivate={() => handleSelectProfile(null)}
            onDelete={() => setDeleteOpen(true)}
            onExportJson={handleExportJson}
            onExportXml={handleExportXml}
            onSelectTarget={(target) => {
              setProfileOpen(false);
              setInspectorTarget(target);
            }}
            onChanged={loadProfilesAndDiff}
          />
        </Suspense>
      )}

      {/* Rename Profile Modal */}
      <Modal
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title={tr("编辑配置", "Edit profile")}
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

      <ChangeReview guardedProfile={settings.watchdog_enabled && snoozeSecs === 0 ? activeProfile : null}
        stateVersion={stateVersion} onChanged={syncFromSystem} />
      <Toaster />
    </div>
    </ChangeProvider>
  );
}
