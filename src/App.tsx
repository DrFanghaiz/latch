import { useCallback, useEffect, useRef, useState } from "react";
import {
  FolderPlus,
  History,
  LayoutGrid,
  Monitor,
  Moon,
  Settings,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { api } from "./api";
import type {
  AppSettings,
  AssocProfile,
  AssocSummary,
  BatchApplyReport,
  DiffReport,
  SystemEnv,
} from "./types";
import { Toaster, toast } from "./components/ui";
import { CandidateDrawer } from "./components/CandidateDrawer";
import { DefaultsPage } from "./pages/DefaultsPage";
import { ProfilesPage } from "./pages/ProfilesPage";
import { SnapshotsPage } from "./pages/SnapshotsPage";
import { PortableAppsPage } from "./pages/PortableAppsPage";
import { SettingsPage } from "./pages/SettingsPage";

type NavKey = "defaults" | "profiles" | "snapshots" | "portable" | "settings";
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
  const [nav, setNav] = useState<NavKey>("defaults");
  const [themeMode, setThemeMode] = useState<ThemeMode>(readStoredTheme);
  const [env, setEnv] = useState<SystemEnv | null>(null);
  const [settings, setSettings] = useState<AppSettings>({
    active_profile_id: null,
    close_to_tray: true,
    watchdog_enabled: true,
    autostart_enabled: false,
  });
  const [snoozeSecs, setSnoozeSecs] = useState(0);
  const [stateVersion, setStateVersion] = useState(0);

  const [associations, setAssociations] = useState<AssocSummary[]>([]);
  const [includeAllUser, setIncludeAllUser] = useState(false);
  const [loadingAssoc, setLoadingAssoc] = useState(false);
  const [icons, setIcons] = useState<Record<string, string>>({});

  const [profiles, setProfiles] = useState<AssocProfile[]>([]);
  const [activeDiff, setActiveDiff] = useState<DiffReport | null>(null);
  const [restoringAll, setRestoringAll] = useState(false);
  const [pendingProfileReport, setPendingProfileReport] = useState<BatchApplyReport | null>(null);
  const [captureRequestSeq, setCaptureRequestSeq] = useState(0);

  const [drawerTarget, setDrawerTarget] = useState<string | null>(null);
  const [portablePrefillExt, setPortablePrefillExt] = useState<string | null>(null);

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

  const includeAllUserRef = useRef(includeAllUser);
  includeAllUserRef.current = includeAllUser;

  const iconsRef = useRef<Record<string, string>>({});
  const assocReqSeqRef = useRef(0);
  const assocInFlightRef = useRef<{ allUser: boolean } | null>(null);
  const assocPendingRef = useRef<{ allUser: boolean } | null>(null);

  const profileReqSeqRef = useRef(0);
  const profileInFlightRef = useRef(false);
  const profilePendingRef = useRef(false);

  const loadAssociations = useCallback(async (allUser: boolean) => {
    const inFlight = assocInFlightRef.current;
    if (inFlight && inFlight.allUser === allUser) {
      // Coalesce concurrent triggers for the same mode into at most one trailing refresh
      // so changes arriving mid-scan are never lost without spawning duplicate backend scans.
      assocPendingRef.current = { allUser };
      return;
    }

    assocPendingRef.current = null;
    const seq = ++assocReqSeqRef.current;
    assocInFlightRef.current = { allUser };
    setLoadingAssoc(true);
    try {
      const list = await api.scanAssociations("all", allUser);
      if (seq !== assocReqSeqRef.current) return;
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
          .catch((err) => console.error("getIconsBatch", err));
      }
    } catch (err) {
      if (seq === assocReqSeqRef.current) {
        toast.error(`读取默认应用失败：${String(err)}`);
      }
    } finally {
      if (seq === assocReqSeqRef.current) {
        assocInFlightRef.current = null;
        setLoadingAssoc(false);
        const pending = assocPendingRef.current as { allUser: boolean } | null;
        if (pending) {
          assocPendingRef.current = null;
          void loadAssociations(pending.allUser);
        }
      }
    }
  }, []);

  const loadProfilesAndDiff = useCallback(async () => {
    if (profileInFlightRef.current) {
      profilePendingRef.current = true;
      return;
    }

    profilePendingRef.current = false;
    const seq = ++profileReqSeqRef.current;
    profileInFlightRef.current = true;
    try {
      const [profs, curSettings, snooze] = await Promise.all([
        api.listProfiles(),
        api.getAppSettings(),
        api.getWatchdogSnoozeRemaining(),
      ]);
      if (seq !== profileReqSeqRef.current) return;
      setProfiles(profs);
      setSettings(curSettings);
      setSnoozeSecs(snooze);
      if (
        curSettings.active_profile_id &&
        profs.some((p) => p.id === curSettings.active_profile_id)
      ) {
        const diff = await api.diffProfileById(curSettings.active_profile_id);
        if (seq !== profileReqSeqRef.current) return;
        setActiveDiff(diff);
      } else {
        setActiveDiff(null);
      }
    } catch (err) {
      if (seq === profileReqSeqRef.current) {
        toast.error(`加载配置失败：${String(err)}`);
      }
    } finally {
      if (seq === profileReqSeqRef.current) {
        profileInFlightRef.current = false;
        if (profilePendingRef.current) {
          profilePendingRef.current = false;
          void loadProfilesAndDiff();
        }
      }
    }
  }, []);

  const syncFromSystem = useCallback(() => {
    setStateVersion((v) => v + 1);
    void loadAssociations(includeAllUserRef.current);
    void loadProfilesAndDiff();
  }, [loadAssociations, loadProfilesAndDiff]);

  useEffect(() => {
    api.getSystemEnv().then(setEnv).catch(() => {});
    void loadProfilesAndDiff();
  }, [loadProfilesAndDiff]);

  useEffect(() => {
    void loadAssociations(includeAllUser);
  }, [includeAllUser, loadAssociations]);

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
      if (disposed) {
        fn();
      } else {
        unlistenState = fn;
      }
    });

    api.onWindowFocused(triggerFocusSync).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenFocus = fn;
      }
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

  // Keep snooze countdown roughly updated while snoozed
  useEffect(() => {
    if (snoozeSecs <= 0) return;
    const t = window.setInterval(() => {
      setSnoozeSecs((prev) => (prev <= 15 ? 0 : prev - 15));
    }, 15000);
    return () => window.clearInterval(t);
  }, [snoozeSecs > 0]);

  const activeProfile =
    profiles.find((p) => p.id === settings.active_profile_id) ?? null;

  const handleQuickRestoreAll = async () => {
    if (!activeProfile) return;
    setRestoringAll(true);
    try {
      const rep = await api.applyProfileById(activeProfile.id, true);
      if (rep.applied_count > 0 && rep.ucpd_protected_count === 0) {
        toast.success(`已恢复 ${rep.applied_count} 项`);
      } else if (rep.ucpd_protected_count > 0) {
        toast.warning(`已恢复 ${rep.applied_count} 项，另有 ${rep.ucpd_protected_count} 项需在系统设置确认`);
        setPendingProfileReport(rep);
        setNav("profiles");
      } else {
        toast.info("当前已一致");
      }
      await Promise.all([loadAssociations(includeAllUser), loadProfilesAndDiff()]);
    } catch (err) {
      toast.error(`恢复失败：${String(err)}`);
    } finally {
      setRestoringAll(false);
    }
  };

  const handleUpdateSettings = async (next: AppSettings) => {
    const saved = await api.updateAppSettings(next);
    setSettings(saved);
    toast.success("已保存");
  };

  const handleSnoozeChange = async (minutes: number) => {
    const secs = await api.snoozeWatchdog(minutes);
    setSnoozeSecs(secs);
    if (secs > 0) {
      toast.info(`已临时暂停守护 ${minutes} 分钟`);
    } else {
      toast.success("已恢复实时守护");
    }
  };

  const abnormalCount = (activeDiff?.drifted_count ?? 0) + (activeDiff?.unset_count ?? 0);
  const snoozeMins = Math.ceil(snoozeSecs / 60);

  return (
    <div className="das-shell">
      <aside className="das-sidebar">
        <nav className="das-nav" aria-label="导航">
          <button
            type="button"
            className={`das-nav-item ${nav === "defaults" ? "selected" : ""}`}
            onClick={() => setNav("defaults")}
          >
            <span className="das-nav-left">
              <LayoutGrid size={16} strokeWidth={1.85} />
              <span>默认应用</span>
            </span>
          </button>

          <button
            type="button"
            className={`das-nav-item ${nav === "profiles" ? "selected" : ""}`}
            onClick={() => setNav("profiles")}
          >
            <span className="das-nav-left">
              <ShieldCheck size={16} strokeWidth={1.85} />
              <span>配置</span>
            </span>
            {abnormalCount > 0 && <span className="das-nav-badge">{abnormalCount}</span>}
          </button>

          <button
            type="button"
            className={`das-nav-item ${nav === "snapshots" ? "selected" : ""}`}
            onClick={() => setNav("snapshots")}
          >
            <span className="das-nav-left">
              <History size={16} strokeWidth={1.85} />
              <span>记录</span>
            </span>
          </button>

          <button
            type="button"
            className={`das-nav-item ${nav === "portable" ? "selected" : ""}`}
            onClick={() => setNav("portable")}
          >
            <span className="das-nav-left">
              <FolderPlus size={16} strokeWidth={1.85} />
              <span>便携应用</span>
            </span>
          </button>
        </nav>

        <div className="das-guard-status">
          <span
            className={`das-dot ${
              abnormalCount > 0
                ? "alert"
                : snoozeSecs > 0
                ? "paused"
                : settings.watchdog_enabled && activeProfile
                ? "active"
                : "paused"
            }`}
          />
          <span>
            {abnormalCount > 0
              ? `${abnormalCount} 项异常`
              : snoozeSecs > 0
              ? `暂停中 (${snoozeMins}m)`
              : settings.watchdog_enabled && activeProfile
              ? "守护中"
              : activeProfile
              ? "已暂停"
              : "未守护"}
          </span>
        </div>
        <div className="das-sidebar-footer">
          <button
            type="button"
            className={`das-nav-item ${nav === "settings" ? "selected" : ""}`}
            onClick={() => setNav("settings")}
          >
            <span className="das-nav-left">
              <Settings size={16} strokeWidth={1.85} />
              <span>设置</span>
            </span>
          </button>

          <div className="das-theme-row">
            <div className="das-theme-switcher" role="group" aria-label="主题">
              <button
                type="button"
                className={`das-theme-btn ${themeMode === "system" ? "active" : ""}`}
                onClick={() => setThemeMode("system")}
                title="跟随系统"
              >
                <Monitor size={13} />
                <span>自动</span>
              </button>
              <button
                type="button"
                className={`das-theme-btn ${themeMode === "light" ? "active" : ""}`}
                onClick={() => setThemeMode("light")}
                title="浅色"
              >
                <Sun size={13} />
                <span>浅色</span>
              </button>
              <button
                type="button"
                className={`das-theme-btn ${themeMode === "dark" ? "active" : ""}`}
                onClick={() => setThemeMode("dark")}
                title="深色"
              >
                <Moon size={13} />
                <span>深色</span>
              </button>
            </div>
          </div>
        </div>
      </aside>

      <main className="das-main">
        {nav === "defaults" && (
          <div key="defaults" className="das-view">
            <DefaultsPage
              associations={associations}
              loading={loadingAssoc}
              includeAllUser={includeAllUser}
              onToggleIncludeAllUser={setIncludeAllUser}
              icons={icons}
              activeProfile={activeProfile}
              activeDiff={activeDiff}
              stateVersion={stateVersion}
              openCaptureSignal={captureRequestSeq}
              onRefresh={() => {
                void loadAssociations(includeAllUserRef.current);
                void loadProfilesAndDiff();
              }}
              onSelectTarget={(t) => setDrawerTarget(t)}
              onQuickRestoreAll={handleQuickRestoreAll}
              restoringAll={restoringAll}
              onProfileChanged={loadProfilesAndDiff}
            />
          </div>
        )}

        {nav === "profiles" && (
          <div key="profiles" className="das-view">
            <ProfilesPage
              associations={associations}
              icons={icons}
              profiles={profiles}
              activeProfileId={settings.active_profile_id}
              stateVersion={stateVersion}
              externalReport={pendingProfileReport}
              onConsumedExternalReport={() => setPendingProfileReport(null)}
              onRefreshProfiles={loadProfilesAndDiff}
              onRefreshSystem={() => loadAssociations(includeAllUser)}
              onCreateNewRequest={() => {
                setCaptureRequestSeq((s) => s + 1);
                setNav("defaults");
              }}
            />
          </div>
        )}

        {nav === "snapshots" && (
          <div key="snapshots" className="das-view">
            <SnapshotsPage
              stateVersion={stateVersion}
              onRollbackDone={() => {
                loadAssociations(includeAllUser);
                loadProfilesAndDiff();
              }}
            />
          </div>
        )}

        {nav === "portable" && (
          <div key="portable" className="das-view">
            <PortableAppsPage
              prefillExtension={portablePrefillExt}
              hasActiveProfile={Boolean(activeProfile)}
              onConsumedPrefill={() => setPortablePrefillExt(null)}
              onRegistered={() => {
                loadAssociations(includeAllUser);
                loadProfilesAndDiff();
              }}
              onAppliedAndReturn={() => {
                loadAssociations(includeAllUser);
                loadProfilesAndDiff();
                setNav("defaults");
              }}
            />
          </div>
        )}

        {nav === "settings" && (
          <div key="settings" className="das-view">
            <SettingsPage
              settings={settings}
              env={env}
              hasActiveProfile={Boolean(activeProfile)}
              snoozeSecs={snoozeSecs}
              themeMode={themeMode}
              onThemeModeChange={setThemeMode}
              onUpdateSettings={handleUpdateSettings}
              onSnoozeChange={handleSnoozeChange}
              onCheckCompleted={() => {
                loadAssociations(includeAllUser);
                loadProfilesAndDiff();
              }}
            />
          </div>
        )}
      </main>

      <CandidateDrawer
        target={drawerTarget}
        activeProfileId={settings.active_profile_id}
        hasActiveProfile={Boolean(activeProfile)}
        stateVersion={stateVersion}
        onClose={() => setDrawerTarget(null)}
        onApplied={() => {
          void loadAssociations(includeAllUserRef.current);
          void loadProfilesAndDiff();
        }}
        onOpenPortableRegister={(ext) => {
          setPortablePrefillExt(ext);
          setNav("portable");
        }}
      />

      <Toaster />
    </div>
  );
}
