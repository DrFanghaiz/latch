import { useCallback, useEffect, useState } from "react";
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
  DiffReport,
  SystemEnv,
} from "./types";
import { BrandMark } from "./components/BrandMark";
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

  const [associations, setAssociations] = useState<AssocSummary[]>([]);
  const [includeAllUser, setIncludeAllUser] = useState(false);
  const [loadingAssoc, setLoadingAssoc] = useState(false);
  const [icons, setIcons] = useState<Record<string, string>>({});

  const [profiles, setProfiles] = useState<AssocProfile[]>([]);
  const [activeDiff, setActiveDiff] = useState<DiffReport | null>(null);
  const [restoringAll, setRestoringAll] = useState(false);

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

  const loadAssociations = useCallback(async (allUser: boolean) => {
    setLoadingAssoc(true);
    try {
      const list = await api.scanAssociations("all", allUser);
      setAssociations(list);
      const specs = Array.from(
        new Set(list.map((a) => a.resolved_icon).filter((s): s is string => Boolean(s)))
      );
      if (specs.length > 0) {
        api.getIconsBatch(specs).then((map) => {
          setIcons((prev) => ({ ...prev, ...map }));
        });
      }
    } catch (err) {
      toast.error(`读取默认应用失败：${String(err)}`);
    } finally {
      setLoadingAssoc(false);
    }
  }, []);

  const loadProfilesAndDiff = useCallback(async () => {
    try {
      const [profs, curSettings] = await Promise.all([
        api.listProfiles(),
        api.getAppSettings(),
      ]);
      setProfiles(profs);
      setSettings(curSettings);
      if (
        curSettings.active_profile_id &&
        profs.some((p) => p.id === curSettings.active_profile_id)
      ) {
        const diff = await api.diffProfileById(curSettings.active_profile_id);
        setActiveDiff(diff);
      } else {
        setActiveDiff(null);
      }
    } catch (err) {
      toast.error(`加载配置失败：${String(err)}`);
    }
  }, []);

  useEffect(() => {
    api.getSystemEnv().then(setEnv).catch(() => {});
    loadAssociations(includeAllUser);
    loadProfilesAndDiff();
  }, [includeAllUser, loadAssociations, loadProfilesAndDiff]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    api
      .onBackendStateChanged(() => {
        loadAssociations(includeAllUser);
        loadProfilesAndDiff();
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      unlisten?.();
    };
  }, [includeAllUser, loadAssociations, loadProfilesAndDiff]);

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

  const driftedCount = activeDiff?.drifted_count ?? 0;

  return (
    <div className="das-shell">
      <aside className="das-sidebar">
        <div className="das-brand">
          <BrandMark size={30} />
          <div className="das-brand-meta">
            <div className="das-brand-name">Latch</div>
            <div className="das-brand-status">
              <span
                className={`das-dot ${
                  driftedCount > 0
                    ? "alert"
                    : settings.watchdog_enabled && activeProfile
                    ? "active"
                    : "paused"
                }`}
              />
              <span>
                {driftedCount > 0
                  ? `${driftedCount} 项已变更`
                  : settings.watchdog_enabled && activeProfile
                  ? "守护中"
                  : activeProfile
                  ? "已暂停"
                  : "未守护"}
              </span>
            </div>
          </div>
        </div>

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
            {driftedCount > 0 && <span className="das-nav-badge">{driftedCount}</span>}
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
              onRefresh={() => {
                loadAssociations(includeAllUser);
                loadProfilesAndDiff();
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
              profiles={profiles}
              activeProfileId={settings.active_profile_id}
              onRefreshProfiles={loadProfilesAndDiff}
              onRefreshSystem={() => loadAssociations(includeAllUser)}
              onCreateNewRequest={() => setNav("defaults")}
            />
          </div>
        )}

        {nav === "snapshots" && (
          <div key="snapshots" className="das-view">
            <SnapshotsPage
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
              onConsumedPrefill={() => setPortablePrefillExt(null)}
              onRegistered={() => loadAssociations(includeAllUser)}
            />
          </div>
        )}

        {nav === "settings" && (
          <div key="settings" className="das-view">
            <SettingsPage
              settings={settings}
              env={env}
              themeMode={themeMode}
              onThemeModeChange={setThemeMode}
              onUpdateSettings={handleUpdateSettings}
            />
          </div>
        )}
      </main>

      <CandidateDrawer
        target={drawerTarget}
        hasActiveProfile={Boolean(activeProfile)}
        onClose={() => setDrawerTarget(null)}
        onApplied={() => {
          loadAssociations(includeAllUser);
          loadProfilesAndDiff();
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
