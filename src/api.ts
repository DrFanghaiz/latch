import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AppSettings,
  AssocProfile,
  AssociationRule,
  AssocSummary,
  AuditEvent,
  BatchApplyReport,
  CustomAppInfo,
  CustomAppRequest,
  DiffReport,
  ProgIdCandidate,
  SingleApplyResult,
  SnapshotMeta,
  SystemEnv,
} from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// Browser-only realistic fallback dataset so Vite preview & visual inspection work seamlessly outside Tauri.
const MOCK_ENV: SystemEnv = {
  product_name: "Windows 11 Pro",
  display_version: "24H2",
  current_build: "26100",
  ubr: 1742,
  user_sid: "S-1-5-21-0000000000-0000000000-0000000000-1001",
  machine_id_raw: "{00000000-0000-0000-0000-000000000000}",
  machine_id_trimmed: "00000000-0000-0000-0000-000000000000",
  hash_version: 1,
  ucpd: { installed: true, running: true, start_type: 1, feature_v2: 0 },
};

const mockState = {
  settings: {
    active_profile_id: "profile-work-default",
    close_to_tray: true,
    watchdog_enabled: true,
    autostart_enabled: false,
  } as AppSettings,
  associations: [
    {
      target: ".mp4",
      category: "video",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "QQMusic.mp4",
      display_name: "QQ 音乐",
      executable: "C:\\Program Files\\Tencent\\QQMusic\\QQMusic.exe",
      resolved_icon: null,
      deeplink: { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
    },
    {
      target: ".mkv",
      category: "video",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "PotPlayerMini64.mkv",
      display_name: "PotPlayer 专用播放（64 位版）",
      executable: "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
      resolved_icon: null,
      deeplink: { kind: { RegisteredAppMachine: "PotPlayerMini64" }, uri: "ms-settings:defaultapps?registeredAppMachine=PotPlayerMini64" },
    },
    {
      target: ".pdf",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: true,
      effective_prog_id: "Acrobat.Document.DC",
      display_name: "Adobe Acrobat DC",
      executable: "C:\\Program Files (x86)\\Adobe\\Acrobat DC\\Acrobat\\Acrobat.exe",
      resolved_icon: null,
      deeplink: { kind: { RegisteredAppMachine: "Adobe Acrobat DC" }, uri: "ms-settings:defaultapps?registeredAppMachine=Adobe%20Acrobat%20DC" },
    },
    {
      target: ".png",
      category: "images",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "WPS.PIC.png",
      display_name: "WPS 图片",
      executable: "C:\\Program Files\\Kingsoft\\WPS Office\\office6\\photolaunch.exe",
      resolved_icon: null,
      deeplink: { kind: { RegisteredAppMachine: "WPS Office" }, uri: "ms-settings:defaultapps?registeredAppMachine=WPS%20Office" },
    },
    {
      target: ".txt",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "AppX4ztfk9wxr86nxmzzq47px0nh0e58b8fw",
      display_name: "记事本",
      executable: "C:\\Program Files\\WindowsApps\\Microsoft.WindowsNotepad\\Notepad.exe",
      resolved_icon: null,
      deeplink: { kind: { RegisteredAumid: "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App" }, uri: "ms-settings:defaultapps?registeredAUMID=Microsoft.WindowsNotepad_8wekyb3d8bbwe%21App" },
    },
    {
      target: ".zip",
      category: "archives",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "WinRAR.ZIP",
      display_name: "WinRAR 压缩文件管理器",
      executable: "C:\\Program Files\\WinRAR\\WinRAR.exe",
      resolved_icon: null,
      deeplink: { kind: { RegisteredAppMachine: "WinRAR" }, uri: "ms-settings:defaultapps?registeredAppMachine=WinRAR" },
    },
    {
      target: "https",
      category: "web_protocols",
      is_protocol: true,
      likely_ucpd_protected: true,
      effective_prog_id: "ChromeHTML",
      display_name: "Google Chrome",
      executable: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      resolved_icon: null,
      deeplink: { kind: { RegisteredAppMachine: "Google Chrome" }, uri: "ms-settings:defaultapps?registeredAppMachine=Google%20Chrome" },
    },
    {
      target: ".json",
      category: "code",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "VSCode.json",
      display_name: "Visual Studio Code",
      executable: "C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
      resolved_icon: null,
      deeplink: { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
    },
  ] as AssocSummary[],
  profiles: [
    {
      schema_version: 1,
      id: "profile-work-default",
      name: "日常主力配置",
      description: "防国产软件抢占播放器、看图与压缩包关联",
      created_at: "2026-12-22T09:10:00Z",
      updated_at: "2026-12-22T11:20:00Z",
      rules: {
        ".mp4": {
          prog_id: "PotPlayerMini64.mp4",
          display_name: "PotPlayer 专用播放（64 位版）",
          executable_hint: "PotPlayerMini64.exe",
          guard_mode: "notify",
        },
        ".mkv": {
          prog_id: "PotPlayerMini64.mkv",
          display_name: "PotPlayer 专用播放（64 位版）",
          executable_hint: "PotPlayerMini64.exe",
          guard_mode: "auto_restore",
        },
        ".png": {
          prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre",
          display_name: "照片查看器",
          executable_hint: null,
          guard_mode: "notify",
        },
        ".pdf": {
          prog_id: "Acrobat.Document.DC",
          display_name: "Adobe Acrobat DC",
          executable_hint: "Acrobat.exe",
          guard_mode: "notify",
        },
        ".zip": {
          prog_id: "WinRAR.ZIP",
          display_name: "WinRAR 压缩文件管理器",
          executable_hint: "WinRAR.exe",
          guard_mode: "notify",
        },
        ".json": {
          prog_id: "VSCode.json",
          display_name: "Visual Studio Code",
          executable_hint: "Code.exe",
          guard_mode: "notify",
        },
        https: {
          prog_id: "ChromeHTML",
          display_name: "Google Chrome",
          executable_hint: "chrome.exe",
          guard_mode: "notify",
        },
      },
    },
  ] as AssocProfile[],
  snapshots: [
    {
      id: "snapshot-20261222-112000-001",
      path: "C:\\Users\\demo\\AppData\\Local\\Latch\\snapshots\\snapshot-20261222-112000-001.json",
      created_at: "2026-12-22T11:20:00Z",
      reason: "一键应用配置「日常主力配置」前的自动备份",
      source_profile_name: "日常主力配置",
      entry_count: 2,
    },
  ] as SnapshotMeta[],
  customApps: [] as CustomAppInfo[],
  audit: [
    {
      id: "ev-1",
      timestamp: "2026-12-22T11:32:18Z",
      kind: "drifted",
      target: ".mp4",
      detail: "期望 PotPlayer 专用播放（64 位版），当前被修改为 QQ 音乐",
    },
    {
      id: "ev-2",
      timestamp: "2026-12-22T11:35:04Z",
      kind: "drifted",
      target: ".png",
      detail: "期望 照片查看器，当前被修改为 WPS 图片",
    },
  ] as AuditEvent[],
};

export const api = {
  async getSystemEnv(): Promise<SystemEnv> {
    if (!isTauriRuntime()) return MOCK_ENV;
    return invoke<SystemEnv>("get_system_env");
  },

  async scanAssociations(category?: string, includeAllUser = false): Promise<AssocSummary[]> {
    if (!isTauriRuntime()) {
      return mockState.associations.filter((a) => !category || category === "all" || a.category === category);
    }
    return invoke<AssocSummary[]>("scan_associations", {
      category: category ?? null,
      includeAllUser,
    });
  },

  async getCandidates(target: string): Promise<ProgIdCandidate[]> {
    if (!isTauriRuntime()) {
      const cur = mockState.associations.find((a) => a.target === target);
      return [
        {
          prog_id: cur?.effective_prog_id ?? "PotPlayerMini64.mp4",
          display_name: cur?.display_name ?? "PotPlayer 专用播放（64 位版）",
          executable: cur?.executable ?? "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
          default_icon: null,
          resolved_icon: null,
          is_current: true,
          is_uwp: false,
          is_custom: false,
          source: "CurrentDefault",
          deeplink: cur?.deeplink ?? { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
        },
        {
          prog_id: "PotPlayerMini64.mp4",
          display_name: "PotPlayer 专用播放（64 位版）",
          executable: "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
          default_icon: null,
          resolved_icon: null,
          is_current: cur?.effective_prog_id === "PotPlayerMini64.mp4",
          is_uwp: false,
          is_custom: false,
          source: "HKCU OpenWithProgids",
          deeplink: { kind: { RegisteredAppMachine: "PotPlayerMini64" }, uri: "ms-settings:defaultapps?registeredAppMachine=PotPlayerMini64" },
        },
        {
          prog_id: "AppXqj98qxeaynz6dv4459ayz6bnqxbyaqcs",
          display_name: "媒体播放器",
          executable: null,
          default_icon: null,
          resolved_icon: null,
          is_current: false,
          is_uwp: true,
          is_custom: false,
          source: "HKCU Classes OpenWithProgids",
          deeplink: { kind: { RegisteredAumid: "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic" }, uri: "ms-settings:defaultapps?registeredAUMID=Microsoft.ZuneMusic_8wekyb3d8bbwe%21Microsoft.ZuneMusic" },
        },
      ].filter((v, idx, arr) => arr.findIndex((x) => x.prog_id === v.prog_id) === idx);
    }
    return invoke<ProgIdCandidate[]>("get_candidates", { target });
  },

  async getIconsBatch(specs: string[]): Promise<Record<string, string>> {
    if (!isTauriRuntime() || specs.length === 0) return {};
    return invoke<Record<string, string>>("get_icons_batch", { specs });
  },

  async applySingle(
    target: string,
    progId: string,
    alsoUpdateActiveProfile: boolean
  ): Promise<SingleApplyResult> {
    if (!isTauriRuntime()) {
      const item = mockState.associations.find((a) => a.target === target);
      if (item?.likely_ucpd_protected) {
        return {
          outcome: {
            kind: "ucpd_protected",
            assoc: target,
            target_prog_id: progId,
            deeplink: item.deeplink ?? { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
            reason: "受 UCPD.sys 内核保护（演示模拟）",
          },
          snapshot_path: null,
          updated_active_profile: false,
        };
      }
      if (item) {
        item.effective_prog_id = progId;
        item.display_name = progId === "PotPlayerMini64.mp4" ? "PotPlayer 专用播放（64 位版）" : progId;
      }
      return {
        outcome: {
          kind: "applied",
          assoc: target,
          target_prog_id: progId,
          verified_prog_id: progId,
          verified_match: true,
          mechanism: "UserChoiceLatest (V1)",
          computed_hash: "mockHash==",
        },
        snapshot_path: "mock-snapshot.json",
        updated_active_profile: alsoUpdateActiveProfile,
      };
    }
    return invoke<SingleApplyResult>("apply_single", {
      target,
      progId,
      alsoUpdateActiveProfile,
    });
  },

  async listProfiles(): Promise<AssocProfile[]> {
    if (!isTauriRuntime()) return structuredClone(mockState.profiles);
    return invoke<AssocProfile[]>("list_profiles");
  },

  async captureProfile(
    name: string,
    description: string,
    targets: string[],
    setActive: boolean
  ): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const now = new Date().toISOString();
      const prof: AssocProfile = {
        schema_version: 1,
        id: `profile-${Date.now()}`,
        name,
        description,
        created_at: now,
        updated_at: now,
        rules: {},
      };
      for (const a of mockState.associations) {
        if ((targets.length === 0 || targets.includes(a.target)) && a.effective_prog_id) {
          prof.rules[a.target] = {
            prog_id: a.effective_prog_id,
            display_name: a.display_name ?? a.effective_prog_id,
            executable_hint: null,
            guard_mode: "notify",
          };
        }
      }
      mockState.profiles.unshift(prof);
      if (setActive) mockState.settings.active_profile_id = prof.id;
      return prof;
    }
    return invoke<AssocProfile>("capture_profile", { name, description, targets, setActive });
  },

  async upsertRuleInProfile(
    profileId: string,
    target: string,
    rule: AssociationRule
  ): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const p = mockState.profiles.find((x) => x.id === profileId)!;
      p.rules[target] = rule;
      return structuredClone(p);
    }
    return invoke<AssocProfile>("upsert_rule_in_profile", { profileId, target, rule });
  },

  async removeRuleFromProfile(profileId: string, target: string): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const p = mockState.profiles.find((x) => x.id === profileId)!;
      delete p.rules[target];
      return structuredClone(p);
    }
    return invoke<AssocProfile>("remove_rule_from_profile", { profileId, target });
  },

  async deleteProfile(id: string): Promise<void> {
    if (!isTauriRuntime()) {
      mockState.profiles = mockState.profiles.filter((p) => p.id !== id);
      if (mockState.settings.active_profile_id === id) mockState.settings.active_profile_id = null;
      return;
    }
    return invoke<void>("delete_profile", { id });
  },

  async setActiveProfile(id: string | null): Promise<AppSettings> {
    if (!isTauriRuntime()) {
      mockState.settings.active_profile_id = id;
      return { ...mockState.settings };
    }
    return invoke<AppSettings>("set_active_profile", { id });
  },

  async diffProfileById(id: string): Promise<DiffReport> {
    if (!isTauriRuntime()) {
      const prof = mockState.profiles.find((p) => p.id === id) ?? mockState.profiles[0];
      const items = Object.entries(prof.rules).map(([target, rule]) => {
        const cur = mockState.associations.find((a) => a.target === target);
        const matched = cur?.effective_prog_id?.toLowerCase() === rule.prog_id.toLowerCase();
        return {
          target,
          category: cur?.category ?? "other",
          likely_ucpd_protected: cur?.likely_ucpd_protected ?? false,
          status: (matched ? "matched" : "drifted") as "matched" | "drifted",
          expected_prog_id: rule.prog_id,
          expected_display_name: rule.display_name,
          actual_prog_id: cur?.effective_prog_id ?? null,
          actual_display_name: cur?.display_name ?? null,
          guard_mode: rule.guard_mode,
          deeplink: cur?.deeplink ?? { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
          fallback_suggestions: [],
        };
      });
      return {
        profile_name: prof.name,
        checked_at: new Date().toISOString(),
        matched_count: items.filter((i) => i.status === "matched").length,
        drifted_count: items.filter((i) => i.status === "drifted").length,
        missing_target_count: 0,
        unset_count: 0,
        items,
      };
    }
    return invoke<DiffReport>("diff_profile_by_id", { id });
  },

  async applyProfileById(
    id: string,
    onlyDrifted = true,
    targets?: string[]
  ): Promise<BatchApplyReport> {
    if (!isTauriRuntime()) {
      const prof = mockState.profiles.find((p) => p.id === id) ?? mockState.profiles[0];
      let applied = 0;
      for (const [t, r] of Object.entries(prof.rules)) {
        if (targets && !targets.includes(t)) continue;
        const cur = mockState.associations.find((a) => a.target === t);
        if (cur && cur.effective_prog_id !== r.prog_id) {
          cur.effective_prog_id = r.prog_id;
          cur.display_name = r.display_name;
          applied++;
        }
      }
      return {
        profile_name: prof.name,
        dry_run: false,
        snapshot_path: "mock-snapshot.json",
        applied_count: applied,
        skipped_matched_count: Object.keys(prof.rules).length - applied,
        ucpd_protected_count: 0,
        missing_target_count: 0,
        failed_count: 0,
        items: [],
      };
    }
    return invoke<BatchApplyReport>("apply_profile_by_id", {
      id,
      onlyDrifted,
      targets: targets ?? null,
    });
  },

  async importProfileFile(path: string): Promise<AssocProfile> {
    return invoke<AssocProfile>("import_profile_file", { path });
  },

  async exportProfileFile(id: string, destPath: string): Promise<void> {
    return invoke<void>("export_profile_file", { id, destPath });
  },

  async exportDismXmlFile(id: string, destPath: string): Promise<void> {
    return invoke<void>("export_dism_xml_file", { id, destPath });
  },

  async listSnapshots(): Promise<SnapshotMeta[]> {
    if (!isTauriRuntime()) return structuredClone(mockState.snapshots);
    return invoke<SnapshotMeta[]>("list_all_snapshots");
  },

  async rollbackSnapshot(path: string): Promise<BatchApplyReport> {
    return invoke<BatchApplyReport>("rollback_snapshot_file", { path });
  },

  async listCustomApps(): Promise<CustomAppInfo[]> {
    if (!isTauriRuntime()) return structuredClone(mockState.customApps);
    return invoke<CustomAppInfo[]>("list_custom_portable_apps");
  },

  async registerCustomApp(req: CustomAppRequest): Promise<CustomAppInfo> {
    return invoke<CustomAppInfo>("register_custom_portable_app", { req });
  },

  async unregisterCustomApp(progId: string, extensions: string[]): Promise<void> {
    return invoke<void>("unregister_custom_portable_app", { progId, extensions });
  },

  async openSettingsDeeplink(uri: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("open_settings_deeplink", { uri });
  },

  async getAppSettings(): Promise<AppSettings> {
    if (!isTauriRuntime()) return { ...mockState.settings };
    return invoke<AppSettings>("get_app_settings");
  },

  async updateAppSettings(settings: AppSettings): Promise<AppSettings> {
    if (!isTauriRuntime()) {
      mockState.settings = { ...settings };
      return { ...mockState.settings };
    }
    return invoke<AppSettings>("update_app_settings", { settings });
  },

  async getAuditLog(): Promise<AuditEvent[]> {
    if (!isTauriRuntime()) return structuredClone(mockState.audit);
    return invoke<AuditEvent[]>("get_audit_log");
  },

  async clearAuditLog(): Promise<void> {
    if (!isTauriRuntime()) {
      mockState.audit = [];
      return;
    }
    return invoke<void>("clear_audit_log");
  },

  async triggerWatchdogCheckNow(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("trigger_watchdog_check_now");
  },

  async pickFile(title: string, extensions: string[]): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const picked = await open({
      title,
      multiple: false,
      filters: [{ name: extensions.join(", ").toUpperCase(), extensions }],
    });
    return typeof picked === "string" ? picked : null;
  },

  async pickSaveFile(title: string, defaultPath: string, extensions: string[]): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return save({
      title,
      defaultPath,
      filters: [{ name: extensions.join(", ").toUpperCase(), extensions }],
    });
  },

  async onBackendStateChanged(cb: () => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    return listen("latch://state-changed", () => cb());
  },
};
