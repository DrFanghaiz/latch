import { invoke } from "@tauri-apps/api/core";
import { version as packageVersion } from "../package.json";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AppSettings,
  AssocProfile,
  AssociationRule,
  AssocSummary,
  AuditEvent,
  BatchApplyReport,
  CategoryAppOption,
  CleanupReport,
  CleanupBackupMeta,
  CleanupUndoReport,
  CleanupUndoRow,
  ConfigHealthReport,
  CustomAppInfo,
  CustomAppRequest,
  DiffItem,
  DiffReport,
  GuardMode,
  PendingAlertPayload,
  ProgIdCandidate,
  SingleApplyResult,
  RuleChanges,
  SnapshotMeta,
  SnapshotEntryPreview,
  SnapshotPage,
  SnapshotComparison,
  SnapshotPruneReport,
  SnapshotRetentionMode,
  SnapshotStorageStats,
  StaleOpenWithItem,
  StorageInfo,
  SystemEnv,
  UpdateCheckInfo,
  UpdateProgressEvent,
  UpdateTaskStatus,
  WatchdogCheckResult,
} from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

interface WorkspaceScan {
  revision: number;
  partial: boolean;
  associations: AssocSummary[];
  settings: AppSettings;
  snooze: number;
  profiles?: { Ok: AssocProfile[] | null } | { Err: string };
  comparison: { Ok: { id: string; updated_at: string; view: DiffReport } | null } | { Err: string };
}

// Browser-only realistic fallback dataset so Vite preview & visual inspection work seamlessly outside Tauri.
function makeMockIcon(bg: string, label: string, fg = "#ffffff"): string {
  const fontSize = label.length >= 3 ? 9.5 : label.length === 2 ? 11.5 : 13.5;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${bg}"/><text x="16" y="16.5" fill="${fg}" font-family="Segoe UI,system-ui,sans-serif" font-size="${fontSize}" font-weight="700" text-anchor="middle" dominant-baseline="central">${label}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const MOCK_ICONS: Record<string, string> = {
  "mock:word": makeMockIcon("#2B579A", "W"),
  "mock:excel": makeMockIcon("#217346", "X"),
  "mock:ppt": makeMockIcon("#C43E1C", "P"),
  "mock:acrobat": makeMockIcon("#D92D20", "PDF"),
  "mock:wps": makeMockIcon("#EA580C", "WPS"),
  "mock:photos": makeMockIcon("#0284C7", "图"),
  "mock:potplayer": makeMockIcon("#D97706", "▶"),
  "mock:qqmusic": makeMockIcon("#16A34A", "♪"),
  "mock:winrar": makeMockIcon("#7C3AED", "ZIP"),
  "mock:vscode": makeMockIcon("#007ACC", "&lt;/&gt;"),
  "mock:chrome": makeMockIcon("#2563EB", "◎"),
  "mock:notepad": makeMockIcon("#475569", "T"),
};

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

interface MockEntry extends SnapshotEntryPreview {
  intended_prog_id: string | null;
  original?: AssocSummary;
  profile_change?: SnapshotComparison["profile_change"];
}
const mockState = {
  settings: {
    active_profile_id: "profile-work-default",
    close_to_tray: true,
    watchdog_enabled: true,
    autostart_enabled: false,
    popup_alert_enabled: true,
    auto_check_updates: false,
    skipped_update_version: null,
    last_update_check_at: null,
    snapshot_retention_mode: "unlimited",
  } as AppSettings,
  storage: {
    mode: "default",
    active_dir: "C:\\Users\\demo\\AppData\\Local\\Latch",
    default_dir: "C:\\Users\\demo\\AppData\\Local\\Latch",
    portable_dir: "D:\\Tools\\Latch\\data",
    custom_dir: null,
  } as StorageInfo,
  pendingAlert: {
    profile_id: "profile-work-default",
    profile_name: "日常办公",
    is_preview: true,
    items: [
      {
        target: ".mp4",
        expected_prog_id: "PotPlayerMini64.mp4",
        expected_display_name: "PotPlayer",
        actual_prog_id: "QQMusic.mp4",
        actual_display_name: "QQ 音乐",
        likely_ucpd_protected: false,
        deeplink_uri: "ms-settings:defaultapps",
      },
      {
        target: ".png",
        expected_prog_id: "Photos",
        expected_display_name: "照片查看器",
        actual_prog_id: "WPS.PIC.png",
        actual_display_name: "WPS 图片",
        likely_ucpd_protected: false,
        deeplink_uri: "ms-settings:defaultapps",
      },
    ],
  } as PendingAlertPayload | null,
  associations: [
    {
      target: ".doc",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: true,
      effective_prog_id: "Word.Document.8",
      display_name: "Microsoft Word",
      executable: "C:\\Program Files\\Microsoft Office\\Root\\Office16\\WINWORD.EXE",
      resolved_icon: "mock:word",
      deeplink: { kind: { RegisteredAppMachine: "Word.Application.16" }, uri: "ms-settings:defaultapps?registeredAppMachine=Word.Application.16" },
    },
    {
      target: ".docx",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: true,
      effective_prog_id: "Word.Document.12",
      display_name: "Microsoft Word",
      executable: "C:\\Program Files\\Microsoft Office\\Root\\Office16\\WINWORD.EXE",
      resolved_icon: "mock:word",
      deeplink: { kind: { RegisteredAppMachine: "Word.Application.16" }, uri: "ms-settings:defaultapps?registeredAppMachine=Word.Application.16" },
    },
    {
      target: ".xls",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: true,
      effective_prog_id: "Excel.Sheet.8",
      display_name: "Microsoft Excel",
      executable: "C:\\Program Files\\Microsoft Office\\Root\\Office16\\EXCEL.EXE",
      resolved_icon: "mock:excel",
      deeplink: { kind: { RegisteredAppMachine: "Excel.Application.16" }, uri: "ms-settings:defaultapps?registeredAppMachine=Excel.Application.16" },
    },
    {
      target: ".xlsx",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: true,
      effective_prog_id: "Excel.Sheet.12",
      display_name: "Microsoft Excel",
      executable: "C:\\Program Files\\Microsoft Office\\Root\\Office16\\EXCEL.EXE",
      resolved_icon: "mock:excel",
      deeplink: { kind: { RegisteredAppMachine: "Excel.Application.16" }, uri: "ms-settings:defaultapps?registeredAppMachine=Excel.Application.16" },
    },
    {
      target: ".csv",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "Excel.CSV",
      display_name: "Microsoft Excel",
      executable: "C:\\Program Files\\Microsoft Office\\Root\\Office16\\EXCEL.EXE",
      resolved_icon: "mock:excel",
      deeplink: { kind: { RegisteredAppMachine: "Excel.Application.16" }, uri: "ms-settings:defaultapps?registeredAppMachine=Excel.Application.16" },
    },
    {
      target: ".ppt",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: true,
      effective_prog_id: "PowerPoint.Show.8",
      display_name: "Microsoft PowerPoint",
      executable: "C:\\Program Files\\Microsoft Office\\Root\\Office16\\POWERPNT.EXE",
      resolved_icon: "mock:ppt",
      deeplink: { kind: { RegisteredAppMachine: "PowerPoint.Application.16" }, uri: "ms-settings:defaultapps?registeredAppMachine=PowerPoint.Application.16" },
    },
    {
      target: ".pptx",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: true,
      effective_prog_id: "WPP.PPTX.6",
      display_name: "WPS Office",
      executable: "C:\\Program Files\\Kingsoft\\WPS Office\\office6\\wps.exe",
      resolved_icon: "mock:wps",
      deeplink: { kind: { RegisteredAppMachine: "WPS Office" }, uri: "ms-settings:defaultapps?registeredAppMachine=WPS%20Office" },
    },
    {
      target: ".pdf",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: true,
      effective_prog_id: "Acrobat.Document.DC",
      display_name: "Adobe Acrobat DC",
      executable: "C:\\Program Files (x86)\\Adobe\\Acrobat DC\\Acrobat\\Acrobat.exe",
      resolved_icon: "mock:acrobat",
      deeplink: { kind: { RegisteredAppMachine: "Adobe Acrobat DC" }, uri: "ms-settings:defaultapps?registeredAppMachine=Adobe%20Acrobat%20DC" },
    },
    {
      target: ".txt",
      category: "documents",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "AppX4ztfk9wxr86nxmzzq47px0nh0e58b8fw",
      display_name: "记事本",
      executable: "C:\\Program Files\\WindowsApps\\Microsoft.WindowsNotepad\\Notepad.exe",
      resolved_icon: "mock:notepad",
      deeplink: { kind: { RegisteredAumid: "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App" }, uri: "ms-settings:defaultapps?registeredAUMID=Microsoft.WindowsNotepad_8wekyb3d8bbwe%21App" },
    },
    {
      target: ".jpg",
      category: "images",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre",
      display_name: "照片查看器",
      executable: null,
      resolved_icon: "mock:photos",
      deeplink: { kind: { RegisteredAumid: "Microsoft.Windows.Photos_8wekyb3d8bbwe!App" }, uri: "ms-settings:defaultapps?registeredAUMID=Microsoft.Windows.Photos_8wekyb3d8bbwe%21App" },
    },
    {
      target: ".jpeg",
      category: "images",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre",
      display_name: "照片查看器",
      executable: null,
      resolved_icon: "mock:photos",
      deeplink: { kind: { RegisteredAumid: "Microsoft.Windows.Photos_8wekyb3d8bbwe!App" }, uri: "ms-settings:defaultapps?registeredAUMID=Microsoft.Windows.Photos_8wekyb3d8bbwe%21App" },
    },
    {
      target: ".webp",
      category: "images",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre",
      display_name: "照片查看器",
      executable: null,
      resolved_icon: "mock:photos",
      deeplink: { kind: { RegisteredAumid: "Microsoft.Windows.Photos_8wekyb3d8bbwe!App" }, uri: "ms-settings:defaultapps?registeredAUMID=Microsoft.Windows.Photos_8wekyb3d8bbwe%21App" },
    },
    {
      target: ".gif",
      category: "images",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre",
      display_name: "照片查看器",
      executable: null,
      resolved_icon: "mock:photos",
      deeplink: { kind: { RegisteredAumid: "Microsoft.Windows.Photos_8wekyb3d8bbwe!App" }, uri: "ms-settings:defaultapps?registeredAUMID=Microsoft.Windows.Photos_8wekyb3d8bbwe%21App" },
    },
    {
      target: ".png",
      category: "images",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "WPS.PIC.png",
      display_name: "WPS 图片",
      executable: "C:\\Program Files\\Kingsoft\\WPS Office\\office6\\photolaunch.exe",
      resolved_icon: "mock:wps",
      deeplink: { kind: { RegisteredAppMachine: "WPS Office" }, uri: "ms-settings:defaultapps?registeredAppMachine=WPS%20Office" },
    },
    {
      target: ".mp4",
      category: "video",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "QQMusic.mp4",
      display_name: "QQ 音乐",
      executable: "C:\\Program Files\\Tencent\\QQMusic\\QQMusic.exe",
      resolved_icon: "mock:qqmusic",
      deeplink: { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
    },
    {
      target: ".mkv",
      category: "video",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "PotPlayerMini64.mkv",
      display_name: "PotPlayer",
      executable: "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
      resolved_icon: "mock:potplayer",
      deeplink: { kind: { RegisteredAppMachine: "PotPlayerMini64" }, uri: "ms-settings:defaultapps?registeredAppMachine=PotPlayerMini64" },
    },
    {
      target: ".avi",
      category: "video",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "PotPlayerMini64.avi",
      display_name: "PotPlayer",
      executable: "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
      resolved_icon: "mock:potplayer",
      deeplink: { kind: { RegisteredAppMachine: "PotPlayerMini64" }, uri: "ms-settings:defaultapps?registeredAppMachine=PotPlayerMini64" },
    },
    {
      target: ".mov",
      category: "video",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "PotPlayerMini64.mov",
      display_name: "PotPlayer",
      executable: "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
      resolved_icon: "mock:potplayer",
      deeplink: { kind: { RegisteredAppMachine: "PotPlayerMini64" }, uri: "ms-settings:defaultapps?registeredAppMachine=PotPlayerMini64" },
    },
    {
      target: ".zip",
      category: "archives",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "WinRAR.ZIP",
      display_name: "WinRAR",
      executable: "C:\\Program Files\\WinRAR\\WinRAR.exe",
      resolved_icon: "mock:winrar",
      deeplink: { kind: { RegisteredAppMachine: "WinRAR" }, uri: "ms-settings:defaultapps?registeredAppMachine=WinRAR" },
    },
    {
      target: ".rar",
      category: "archives",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "WinRAR",
      display_name: "WinRAR",
      executable: "C:\\Program Files\\WinRAR\\WinRAR.exe",
      resolved_icon: "mock:winrar",
      deeplink: { kind: { RegisteredAppMachine: "WinRAR" }, uri: "ms-settings:defaultapps?registeredAppMachine=WinRAR" },
    },
    {
      target: ".7z",
      category: "archives",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "WinRAR.7Z",
      display_name: "WinRAR",
      executable: "C:\\Program Files\\WinRAR\\WinRAR.exe",
      resolved_icon: "mock:winrar",
      deeplink: { kind: { RegisteredAppMachine: "WinRAR" }, uri: "ms-settings:defaultapps?registeredAppMachine=WinRAR" },
    },
    {
      target: ".json",
      category: "code",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "VSCode.json",
      display_name: "Visual Studio Code",
      executable: "C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
      resolved_icon: "mock:vscode",
      deeplink: { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
    },
    {
      target: ".ts",
      category: "code",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "VSCode.ts",
      display_name: "Visual Studio Code",
      executable: "C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
      resolved_icon: "mock:vscode",
      deeplink: { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
    },
    {
      target: ".py",
      category: "code",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "VSCode.py",
      display_name: "Visual Studio Code",
      executable: "C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
      resolved_icon: "mock:vscode",
      deeplink: { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
    },
    {
      target: ".html",
      category: "web_protocols",
      is_protocol: false,
      likely_ucpd_protected: false,
      effective_prog_id: "ChromeHTML",
      display_name: "Google Chrome",
      executable: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      resolved_icon: "mock:chrome",
      deeplink: { kind: { RegisteredAppMachine: "Google Chrome" }, uri: "ms-settings:defaultapps?registeredAppMachine=Google%20Chrome" },
    },
    {
      target: "http",
      category: "web_protocols",
      is_protocol: true,
      likely_ucpd_protected: true,
      effective_prog_id: "ChromeHTML",
      display_name: "Google Chrome",
      executable: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      resolved_icon: "mock:chrome",
      deeplink: { kind: { RegisteredAppMachine: "Google Chrome" }, uri: "ms-settings:defaultapps?registeredAppMachine=Google%20Chrome" },
    },
    {
      target: "https",
      category: "web_protocols",
      is_protocol: true,
      likely_ucpd_protected: true,
      effective_prog_id: "ChromeHTML",
      display_name: "Google Chrome",
      executable: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      resolved_icon: "mock:chrome",
      deeplink: { kind: { RegisteredAppMachine: "Google Chrome" }, uri: "ms-settings:defaultapps?registeredAppMachine=Google%20Chrome" },
    },
  ] as AssocSummary[],
  profiles: [
    {
      schema_version: 1,
      id: "profile-work-default",
      name: "日常办公",
      description: "保护 Office 文档、看图、视频播放与压缩包默认关联",
      created_at: "2026-12-22T09:10:00Z",
      updated_at: "2026-12-22T11:20:00Z",
      rules: {
        ".doc": { prog_id: "Word.Document.8", display_name: "Microsoft Word", executable_hint: "WINWORD.EXE", guard_mode: "notify" },
        ".docx": { prog_id: "Word.Document.12", display_name: "Microsoft Word", executable_hint: "WINWORD.EXE", guard_mode: "notify" },
        ".xls": { prog_id: "Excel.Sheet.8", display_name: "Microsoft Excel", executable_hint: "EXCEL.EXE", guard_mode: "notify" },
        ".xlsx": { prog_id: "Excel.Sheet.12", display_name: "Microsoft Excel", executable_hint: "EXCEL.EXE", guard_mode: "notify" },
        ".csv": { prog_id: "Excel.CSV", display_name: "Microsoft Excel", executable_hint: "EXCEL.EXE", guard_mode: "notify" },
        ".ppt": { prog_id: "PowerPoint.Show.8", display_name: "Microsoft PowerPoint", executable_hint: "POWERPNT.EXE", guard_mode: "notify" },
        ".pptx": { prog_id: "PowerPoint.Show.12", display_name: "Microsoft PowerPoint", executable_hint: "POWERPNT.EXE", guard_mode: "notify" },
        ".pdf": { prog_id: "Acrobat.Document.DC", display_name: "Adobe Acrobat DC", executable_hint: "Acrobat.exe", guard_mode: "notify" },
        ".png": { prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre", display_name: "照片查看器", executable_hint: null, guard_mode: "notify" },
        ".jpg": { prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre", display_name: "照片查看器", executable_hint: null, guard_mode: "notify" },
        ".jpeg": { prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre", display_name: "照片查看器", executable_hint: null, guard_mode: "notify" },
        ".webp": { prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre", display_name: "照片查看器", executable_hint: null, guard_mode: "notify" },
        ".gif": { prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre", display_name: "照片查看器", executable_hint: null, guard_mode: "notify" },
        ".mp4": { prog_id: "PotPlayerMini64.mp4", display_name: "PotPlayer", executable_hint: "PotPlayerMini64.exe", guard_mode: "auto_restore" },
        ".mkv": { prog_id: "PotPlayerMini64.mkv", display_name: "PotPlayer", executable_hint: "PotPlayerMini64.exe", guard_mode: "auto_restore" },
        ".avi": { prog_id: "PotPlayerMini64.avi", display_name: "PotPlayer", executable_hint: "PotPlayerMini64.exe", guard_mode: "auto_restore" },
        ".mov": { prog_id: "PotPlayerMini64.mov", display_name: "PotPlayer", executable_hint: "PotPlayerMini64.exe", guard_mode: "auto_restore" },
        ".zip": { prog_id: "WinRAR.ZIP", display_name: "WinRAR", executable_hint: "WinRAR.exe", guard_mode: "notify" },
        ".rar": { prog_id: "WinRAR", display_name: "WinRAR", executable_hint: "WinRAR.exe", guard_mode: "notify" },
        ".7z": { prog_id: "WinRAR.7Z", display_name: "WinRAR", executable_hint: "WinRAR.exe", guard_mode: "notify" },
        ".json": { prog_id: "VSCode.json", display_name: "Visual Studio Code", executable_hint: "Code.exe", guard_mode: "notify" },
        ".ts": { prog_id: "VSCode.ts", display_name: "Visual Studio Code", executable_hint: "Code.exe", guard_mode: "notify" },
        ".py": { prog_id: "VSCode.py", display_name: "Visual Studio Code", executable_hint: "Code.exe", guard_mode: "notify" },
        https: { prog_id: "ChromeHTML", display_name: "Google Chrome", executable_hint: "chrome.exe", guard_mode: "notify" },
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
      pinned: true,
      size_bytes: 1840,
      entries: [
        { target: ".mp4", prog_id: "PotPlayerMini64.mp4", display_name: "PotPlayer", intended_prog_id: "QQMusic.mp4" },
        { target: ".png", prog_id: "AppX4mntx4h978m1v9gtzv0ewksfd6pmwsre", display_name: "照片查看器", intended_prog_id: "Paint.Picture" },
      ],
    },
    {
      id: "snapshot-20261215-091000-002",
      path: "C:\\Users\\demo\\AppData\\Local\\Latch\\snapshots\\snapshot-20261215-091000-002.json",
      created_at: "2026-12-15T09:10:00Z",
      reason: "切换 .pdf 默认打开方式前的自动备份",
      source_profile_name: "单项切换",
      entry_count: 1,
      pinned: false,
      size_bytes: 920,
      entries: [
        { target: ".pdf", prog_id: "Acrobat.Document.DC", display_name: "Adobe Acrobat DC", intended_prog_id: "MSEdgePDF" },
      ],
    },
  ] as (Omit<SnapshotMeta, "entries"> & { entries: MockEntry[] })[],
  health: {
    checked_profiles: 1,
    checked_portable_apps: 1,
    total_issues: 0,
    dangling_active_profile_id: null,
    corrupted_files: [],
    sync_conflicts: [],
    missing_profile_apps: [],
    broken_portable_apps: [],
  } as ConfigHealthReport,
  healthDemoSeeded: false,
  updateProgressListeners: new Set<(ev: UpdateProgressEvent) => void>(),
  mockUpdateTask: null as UpdateTaskStatus | null,
  mockUpdateTaskSeq: 1,
  mockUpdateCancelled: false,
  snoozeSecs: 0,
  pauses: new Map<string, { until: number; expected: string }>(),
  customApps: [] as CustomAppInfo[],
  cleanupHistory: [] as Array<CleanupBackupMeta & { items: StaleOpenWithItem[] }>,
  staleOpenWith: [
    {
      id: "FileExtOpenWith:.mp4:OldPlayer.mp4",
      kind: "file_ext_open_with",
      target: ".mp4",
      entry_name: "OldPlayer.mp4",
      display_name: "StormPlayer",
      missing_path: "C:\\Program Files\\StormPlayer\\StormPlayer.exe",
      registry_path: "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.mp4\\OpenWithProgids",
      reason: "missing_exe",
    },
    {
      id: "ClassesOpenWith:.pdf:FoxitOld.Document",
      kind: "classes_open_with",
      target: ".pdf",
      entry_name: "FoxitOld.Document",
      display_name: "Foxit Reader (Old)",
      missing_path: "C:\\Program Files (x86)\\Foxit Software\\Foxit Reader\\FoxitReader.exe",
      registry_path: "HKCU\\Software\\Classes\\.pdf\\OpenWithProgids",
      reason: "missing_exe",
    },
    {
      id: "UserApplication:OldZip.exe",
      kind: "user_application",
      target: "OldZip.exe",
      entry_name: "OldZip.exe",
      display_name: "OldZip",
      missing_path: "D:\\Tools\\OldZip\\OldZip.exe",
      registry_path: "HKCU\\Software\\Classes\\Applications\\OldZip.exe",
      reason: "missing_exe",
    },
  ] as StaleOpenWithItem[],
  audit: [
    {
      id: "ev-1",
      timestamp: "2026-12-22T11:42:18Z",
      kind: "drifted",
      target: ".pptx",
      detail: "期望 Microsoft PowerPoint，当前为 WPS Office（受系统保护无法自动恢复，需在系统设置确认）",
      expected_app: "Microsoft PowerPoint",
      actual_app: "WPS Office",
      actual_prog_id: "WPP.PPTX.6",
      actual_executable: "C:\\Program Files\\Kingsoft\\WPS Office\\office6\\wps.exe",
      observation: { detected_via: "change", same_name_process: true, file_modified_within_30m: true },
    },
    {
      id: "ev-2",
      timestamp: "2026-12-22T11:38:04Z",
      kind: "drifted",
      target: ".png",
      detail: "期望 照片查看器，当前为 WPS 图片",
      expected_app: "照片查看器",
      actual_app: "WPS 图片",
      actual_prog_id: "WPS.PIC.png",
      actual_executable: "C:\\Program Files\\Kingsoft\\WPS Office\\office6\\photolaunch.exe",
      source_clue: "photolaunch.exe 近期有安装或更新",
    },
    {
      id: "ev-3",
      timestamp: "2026-12-22T11:35:40Z",
      kind: "auto_restored",
      target: ".mkv",
      detail: "检测到变更为 QQ 音乐，已自动恢复为 PotPlayer",
      expected_app: "PotPlayer",
      actual_app: "QQ 音乐",
      actual_prog_id: "QQMusic.mkv",
      actual_executable: "C:\\Program Files\\Tencent\\QQMusic\\QQMusic.exe",
      source_clue: "检测到 QQMusic.exe 正在运行",
    },
    {
      id: "ev-4",
      timestamp: "2026-12-22T11:32:18Z",
      kind: "drifted",
      target: ".mp4",
      detail: "期望 PotPlayer，当前为 QQ 音乐",
      expected_app: "PotPlayer",
      actual_app: "QQ 音乐",
      actual_prog_id: "QQMusic.mp4",
      actual_executable: "C:\\Program Files\\Tencent\\QQMusic\\QQMusic.exe",
      source_clue: "检测到 QQMusic.exe 正在运行",
    },
    {
      id: "ev-5",
      timestamp: "2026-12-22T10:15:11Z",
      kind: "auto_restored",
      target: ".mp4",
      detail: "检测到变更为 QQ 音乐，已自动恢复为 PotPlayer",
      expected_app: "PotPlayer",
      actual_app: "QQ 音乐",
      actual_prog_id: "QQMusic.mp4",
      actual_executable: "C:\\Program Files\\Tencent\\QQMusic\\QQMusic.exe",
      source_clue: "接管程序：QQMusic.exe",
    },
  ] as AuditEvent[],
};

// Use the same scoped backup and profile semantics in the offline preview.
async function mockApply(label: string, mappings: Record<string, string>, syncId: string | null, source?: AssocProfile): Promise<BatchApplyReport> {
  const entries: MockEntry[] = [];
  const items: BatchApplyReport["items"] = [];
  const profile = mockState.profiles.find((p) => p.id === syncId);
  const options = await api.getCategoryCandidates(Object.keys(mappings));
  for (const [target, progId] of Object.entries(mappings)) {
    const row = mockState.associations.find((a) => a.target === target);
    if (!row || row.effective_prog_id === progId) continue;
    const app = options.find((o) => o.target_prog_ids[target] === progId)
      ?? (await api.getCandidates(target)).find((c) => c.prog_id === progId);
    const name = source?.rules[target].display_name ?? app?.display_name ?? progId;
    const entry: MockEntry = { target, prog_id: row.effective_prog_id, display_name: row.display_name,
      intended_prog_id: progId, original: { ...row } };
    if (profile) {
      const before = profile.rules[target] ?? null;
      const after: AssociationRule = { ...before, prog_id: progId, display_name: name,
        executable_hint: app?.executable ?? null, guard_mode: before?.guard_mode ?? "notify" };
      entry.profile_change = structuredClone({ profile_id: profile.id, profile_name: profile.name, before, after, can_restore: true });
      profile.rules[target] = after;
    }
    entries.push(entry);
    items.push({ target, expected_prog_id: progId, previous_prog_id: row.effective_prog_id, outcome: { Ok: {
      kind: "applied", assoc: target, target_prog_id: progId, verified_prog_id: progId,
      verified_match: true, mechanism: "preview", computed_hash: "",
    } } });
    Object.assign(row, { effective_prog_id: progId, display_name: name, executable: app?.executable ?? null,
      resolved_icon: app?.resolved_icon ?? null, executable_missing: false });
  }
  const id = crypto.randomUUID();
  const path = entries.length ? id + ".json" : null;
  if (path) mockState.snapshots.unshift({ id, path, created_at: new Date().toISOString(), reason: label,
    source_profile_name: "", entry_count: entries.length, entries });
  return { profile_name: label, dry_run: false, snapshot_path: path, applied_count: items.length,
    skipped_matched_count: Object.keys(mappings).length - items.length, failed_count: 0,
    ucpd_protected_count: 0, missing_target_count: 0, items };
}

let mockRevision = 0;
let mockRows: AssocSummary[] = [];
let mockProfileData = "";

function mockWorkspace(rows: AssocSummary[], revision?: number): WorkspaceScan {
  const partial = revision === mockRevision && rows.length === mockRows.length &&
    rows.every((row, i) => row.target === mockRows[i].target);
  const associations = partial
    ? rows.filter((row, i) => JSON.stringify(row) !== JSON.stringify(mockRows[i])) : rows;
  const profileData = JSON.stringify(mockState.profiles);
  const unchanged = revision === mockRevision && profileData === mockProfileData;
  mockRows = structuredClone(rows);
  mockProfileData = profileData;
  return {
    revision: ++mockRevision, partial, associations: structuredClone(associations),
    settings: { ...mockState.settings }, snooze: mockState.snoozeSecs,
    profiles: unchanged ? { Ok: null } : undefined, comparison: { Ok: null },
  };
}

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

  async workspacePreview(): Promise<AssocSummary[]> {
    if (!isTauriRuntime()) return [];
    return invoke("workspace_preview");
  },

  async scanWorkspace(includeAllUser: boolean): Promise<WorkspaceScan> {
    if (!isTauriRuntime()) return mockWorkspace(await api.scanAssociations("all", includeAllUser));
    return invoke("scan_workspace", { includeAllUser });
  },

  async refreshWorkspace(includeAllUser: boolean, revision: number): Promise<WorkspaceScan> {
    if (!isTauriRuntime()) return mockWorkspace(mockState.associations, revision);
    return invoke("refresh_workspace", { includeAllUser, revision });
  },

  async inspectTarget(target: string): Promise<AssocSummary> {
    const norm = target.trim().toLowerCase();
    if (!isTauriRuntime()) {
      const existing = mockState.associations.find((a) => a.target === norm);
      if (existing) return { ...existing };
      return {
        target: norm,
        category: "other",
        is_protocol: !norm.startsWith("."),
        likely_ucpd_protected: false,
        effective_prog_id: null,
        display_name: null,
        executable: null,
        resolved_icon: null,
        deeplink: null,
      };
    }
    return invoke<AssocSummary>("inspect_target", { target: norm });
  },

  async getCandidates(target: string): Promise<ProgIdCandidate[]> {
    if (!isTauriRuntime()) {
      const cur = mockState.associations.find((a) => a.target === target);
      const extras: ProgIdCandidate[] =
        target === ".docx" || target === ".doc" ? (await this.getCategoryCandidates([target])).map((o) => ({
          ...o, prog_id: o.target_prog_ids[target], source: "preview", default_icon: null,
          is_current: o.already_current_targets.includes(target), deeplink: cur?.deeplink ?? { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
        })) : target === ".pptx" || target === ".ppt"
          ? [
              {
                prog_id: "PowerPoint.Show.12",
                display_name: "Microsoft PowerPoint",
                executable: "C:\\Program Files\\Microsoft Office\\Root\\Office16\\POWERPNT.EXE",
                default_icon: null,
                resolved_icon: "mock:ppt",
                is_current: cur?.effective_prog_id === "PowerPoint.Show.12",
                is_uwp: false,
                is_custom: false,
                source: "HKLM RegisteredApplications",
                deeplink: { kind: { RegisteredAppMachine: "Microsoft PowerPoint" }, uri: "ms-settings:defaultapps?registeredAppMachine=Microsoft%20PowerPoint" },
              },
              {
                prog_id: "WPP.PPTX.6",
                display_name: "WPS Office",
                executable: "C:\\Program Files\\Kingsoft\\WPS Office\\office6\\wpp.exe",
                default_icon: null,
                resolved_icon: "mock:wps",
                is_current: cur?.effective_prog_id === "WPP.PPTX.6",
                is_uwp: false,
                is_custom: false,
                source: "HKCU OpenWithProgids",
                deeplink: { kind: { RegisteredAppMachine: "WPS Office" }, uri: "ms-settings:defaultapps?registeredAppMachine=WPS%20Office" },
              },
            ]
          : [
              {
                prog_id: "PotPlayerMini64.mp4",
                display_name: "PotPlayer",
                executable: "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
                default_icon: null,
                resolved_icon: "mock:potplayer",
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
                resolved_icon: "mock:photos",
                is_current: false,
                is_uwp: true,
                is_custom: false,
                source: "HKCU Classes OpenWithProgids",
                deeplink: { kind: { RegisteredAumid: "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic" }, uri: "ms-settings:defaultapps?registeredAUMID=Microsoft.ZuneMusic_8wekyb3d8bbwe%21Microsoft.ZuneMusic" },
              },
            ];
      return [
        {
          prog_id: cur?.effective_prog_id ?? "PotPlayerMini64.mp4",
          display_name: cur?.display_name ?? "PotPlayer",
          executable: cur?.executable ?? "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
          default_icon: null,
          resolved_icon: cur?.resolved_icon ?? "mock:potplayer",
          is_current: true,
          is_valid: !cur?.executable_missing,
          is_uwp: false,
          is_custom: false,
          source: "CurrentDefault",
          deeplink: cur?.deeplink ?? { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
        },
        ...extras,
      ].filter((v, idx, arr) => arr.findIndex((x) => x.prog_id === v.prog_id) === idx);
    }
    return invoke<ProgIdCandidate[]>("get_candidates", { target });
  },

  async getCategoryCandidates(targets: string[]): Promise<CategoryAppOption[]> {
    if (!isTauriRuntime()) {
      const candidates: CategoryAppOption[] = [
        {
          app_key: "exe:wps.exe",
          display_name: "WPS Office",
          executable: "C:\\Program Files\\Kingsoft\\WPS Office\\office6\\wps.exe",
          resolved_icon: "mock:wps",
          is_uwp: false,
          is_custom: false,
          target_prog_ids: {
            ".doc": "WPS.Doc.6",
            ".docx": "WPS.Docx.6",
            ".xlsx": "ET.Xlsx.6",
            ".pptx": "WPP.PPTX.6",
            ".pdf": "KWPS.PDF.9",
          },
          already_current_targets: [".pptx"],
          ucpd_targets: [".pdf", ".doc", ".docx", ".xlsx", ".pptx"],
        },
        {
          app_key: "exe:powerpnt.exe",
          display_name: "Microsoft PowerPoint",
          executable: "C:\\Program Files\\Microsoft Office\\Root\\Office16\\POWERPNT.EXE",
          resolved_icon: "mock:ppt",
          is_uwp: false,
          is_custom: false,
          target_prog_ids: {
            ".ppt": "PowerPoint.Show.8",
            ".pptx": "PowerPoint.Show.12",
          },
          already_current_targets: [".ppt"],
          ucpd_targets: [".ppt", ".pptx"],
        },
        {
          app_key: "exe:winword.exe",
          display_name: "Microsoft Word",
          executable: "C:\\Program Files\\Microsoft Office\\Root\\Office16\\WINWORD.EXE",
          resolved_icon: "mock:word",
          is_uwp: false,
          is_custom: false,
          target_prog_ids: {
            ".doc": "Word.Document.8",
            ".docx": "Word.Document.12",
            ".rtf": "Word.RTF.8",
          },
          already_current_targets: [".doc", ".docx"],
          ucpd_targets: [".doc", ".docx"],
        },
        {
          app_key: "exe:acrobat.exe",
          display_name: "Adobe Acrobat DC",
          executable: "C:\\Program Files (x86)\\Adobe\\Acrobat DC\\Acrobat\\Acrobat.exe",
          resolved_icon: "mock:acrobat",
          is_uwp: false,
          is_custom: false,
          target_prog_ids: { ".pdf": "Acrobat.Document.DC" },
          already_current_targets: [".pdf"],
          ucpd_targets: [".pdf"],
        },
        {
          app_key: "exe:potplayer.exe",
          display_name: "PotPlayer",
          executable: "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
          resolved_icon: "mock:potplayer",
          is_uwp: false,
          is_custom: false,
          target_prog_ids: { ".mp4": "PotPlayerMini64.mp4", ".mkv": "PotPlayerMini64.mkv", ".avi": "PotPlayerMini64.avi", ".mov": "PotPlayerMini64.mov" },
          already_current_targets: [".mkv", ".avi", ".mov"],
          ucpd_targets: [],
        },
        {
          app_key: "exe:qqmusic.exe",
          display_name: "QQ 音乐",
          executable: "C:\\Program Files\\Tencent\\QQMusic\\QQMusic.exe",
          resolved_icon: "mock:qqmusic",
          is_uwp: false,
          is_custom: false,
          target_prog_ids: { ".mp4": "QQMusic.mp4", ".mp3": "QQMusic.mp3" },
          already_current_targets: [".mp4"],
          ucpd_targets: [],
        },
      ];
      // A missing current handler can be displayed, but cannot be assigned.
      for (const row of mockState.associations) {
        const pid = row.effective_prog_id;
        if (row.executable_missing) {
          for (const option of candidates) {
            if (option.target_prog_ids[row.target] === pid) delete option.target_prog_ids[row.target];
          }
          continue;
        }
        if (!pid || !targets.includes(row.target) ||
            candidates.some((c) => c.target_prog_ids[row.target]?.toLowerCase() === pid.toLowerCase())) continue;
        let current = candidates.find((c) => row.executable && row.executable === c.executable && !c.target_prog_ids[row.target]);
        if (!current) {
          current = {
            app_key: row.executable ?? pid, display_name: row.display_name ?? pid,
            executable: row.executable, resolved_icon: row.resolved_icon,
            is_uwp: pid.startsWith("AppX"), is_custom: false,
            already_current_targets: [], ucpd_targets: [], target_prog_ids: {},
          };
          candidates.push(current);
        }
        current.target_prog_ids[row.target] = pid;
        if (row.likely_ucpd_protected) current.ucpd_targets.push(row.target);
      }
      return candidates.flatMap((app) => {
        const ids = Object.fromEntries(Object.entries(app.target_prog_ids).filter(([t]) => targets.includes(t)));
        if (!Object.keys(ids).length) return [];
        return [{
          ...app, target_prog_ids: ids,
          already_current_targets: mockState.associations.filter((a) =>
            ids[a.target] && ids[a.target].toLowerCase() === a.effective_prog_id?.toLowerCase()
          ).map((a) => a.target),
          ucpd_targets: app.ucpd_targets.filter((t) => t in ids),
        }];
      });
    }
    return invoke<CategoryAppOption[]>("get_category_candidates", { targets });
  },

  async applyCategoryBatch(
    label: string,
    mappings: Record<string, string>,
    syncProfileId: string | null
  ): Promise<BatchApplyReport> {
    if (!isTauriRuntime()) {
      return mockApply(label, mappings, syncProfileId);
    }
    return invoke<BatchApplyReport>("apply_category_batch", {
      label,
      mappings,
      alsoUpdateActiveProfile: syncProfileId !== null,
      expectedProfileId: syncProfileId,
    });
  },

  async getIconsBatch(specs: string[]): Promise<Record<string, string>> {
    if (!isTauriRuntime()) {
      const out: Record<string, string> = {};
      for (const s of specs) {
        if (MOCK_ICONS[s]) out[s] = MOCK_ICONS[s];
      }
      return out;
    }
    if (specs.length === 0) return {};
    return invoke<Record<string, string>>("get_icons_batch", { specs });
  },

  async applySingle(
    target: string,
    progId: string,
    syncProfileId: string | null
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
      const report = await mockApply(target, { [target]: progId }, syncProfileId);
      const change = report.items[0]?.outcome;
      return {
        outcome: change && "Ok" in change ? change.Ok : { kind: "already_matched", assoc: target, target_prog_id: progId },
        snapshot_path: report.snapshot_path,
        updated_active_profile: Boolean(change && syncProfileId),
      };
    }
    return invoke<SingleApplyResult>("apply_single", {
      target,
      progId,
      alsoUpdateActiveProfile: syncProfileId !== null,
      expectedProfileId: syncProfileId,
    });
  },

  async listProfiles(): Promise<AssocProfile[]> {
    if (!isTauriRuntime()) return structuredClone(mockState.profiles);
    return invoke<AssocProfile[]>("list_profiles");
  },

  async saveProfile(profile: AssocProfile): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      mockState.profiles.unshift(profile);
      return profile;
    }
    return invoke<AssocProfile>("save_profile", { profile });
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
        if ((targets.length === 0 || targets.includes(a.target)) && a.effective_prog_id && !a.executable_missing) {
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

  async mergeCaptureIntoProfile(profileId: string, targets: string[]): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const p = mockState.profiles.find((x) => x.id === profileId)!;
      for (const a of mockState.associations) {
        if ((targets.length === 0 || targets.includes(a.target)) && a.effective_prog_id && !a.executable_missing) {
          const prev = p.rules[a.target];
          p.rules[a.target] = {
            prog_id: a.effective_prog_id,
            display_name: a.display_name ?? a.effective_prog_id,
            executable_hint: null,
            guard_mode: prev?.guard_mode ?? "notify",
          };
        }
      }
      return structuredClone(p);
    }
    return invoke<AssocProfile>("merge_capture_into_profile", { profileId, targets });
  },

  async updateProfileMeta(
    id: string,
    name: string,
    description: string
  ): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const p = mockState.profiles.find((x) => x.id === id)!;
      p.name = name;
      p.description = description;
      return structuredClone(p);
    }
    return invoke<AssocProfile>("update_profile_meta", { id, name, description });
  },

  async batchUpdateGuardMode(
    profileId: string,
    guardMode: GuardMode,
    targets?: string[]
  ): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const p = mockState.profiles.find((x) => x.id === profileId)!;
      for (const [t, r] of Object.entries(p.rules)) {
        if (!targets || targets.includes(t)) {
          r.guard_mode = guardMode;
        }
      }
      return structuredClone(p);
    }
    return invoke<AssocProfile>("batch_update_guard_mode", {
      profileId,
      guardMode,
      targets: targets ?? null,
    });
  },

  async setTargetsGuardMode(
    profileId: string,
    targets: string[],
    guardMode: GuardMode | null
  ): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const p = mockState.profiles.find((x) => x.id === profileId)!;
      for (const t of targets) {
        if (guardMode === null) {
          delete p.rules[t];
        } else if (p.rules[t]) {
          p.rules[t].guard_mode = guardMode;
        } else {
          const cur = mockState.associations.find((a) => a.target === t);
          if (cur?.effective_prog_id && !cur.executable_missing) {
            p.rules[t] = {
              prog_id: cur.effective_prog_id,
              display_name: cur.display_name ?? cur.effective_prog_id,
              executable_hint: cur.executable?.split(/[\\/]/).pop() ?? null,
              guard_mode: guardMode,
            };
          }
        }
      }
      return structuredClone(p);
    }
    return invoke<AssocProfile>("set_targets_guard_mode", {
      profileId,
      targets,
      guardMode,
    });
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

  async undoProfileRules(profileId: string, changes: RuleChanges): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const p = mockState.profiles.find((x) => x.id === profileId);
      if (!p || p.id !== mockState.settings.active_profile_id) throw new Error("已切换配置");
      for (const [t, { expected }] of Object.entries(changes)) {
        if (JSON.stringify(p.rules[t] ?? null) !== JSON.stringify(expected)) throw new Error(`${t} 的规则已变化`);
      }
      for (const [t, { previous }] of Object.entries(changes)) {
        if (previous) p.rules[t] = structuredClone(previous);
        else delete p.rules[t];
      }
      return structuredClone(p);
    }
    return invoke<AssocProfile>("undo_profile_rules", { profileId, changes });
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
      if (mockState.settings.active_profile_id !== id) mockState.pauses.clear();
      mockState.settings.active_profile_id = id;
      return { ...mockState.settings };
    }
    return invoke<AppSettings>("set_active_profile", { id });
  },

  async setTargetPaused(profileId: string, target: string, paused: boolean): Promise<void> {
    if (!isTauriRuntime()) {
      const rule = mockState.profiles.find((p) => p.id === profileId)?.rules[target];
      if (paused && rule) mockState.pauses.set(target, { until: Date.now() + 900_000, expected: rule.prog_id });
      else mockState.pauses.delete(target);
      return;
    }
    return invoke("set_target_paused", { profileId, target, paused });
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
          status: (!matched ? "drifted" : cur?.executable_missing ? "target_missing" : "matched") as DiffItem["status"],
          actual_executable_missing: cur?.executable_missing,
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
        paused_targets: Object.fromEntries([...mockState.pauses]
          .filter(([t, p]) => p.until > Date.now() && prof.rules[t]?.prog_id === p.expected)
          .map(([t, p]) => [t, Math.ceil((p.until - Date.now()) / 1000)])),
        checked_at: new Date().toISOString(),
        matched_count: items.filter((i) => i.status === "matched").length,
        drifted_count: items.filter((i) => i.status === "drifted").length,
        missing_target_count: items.filter((i) => i.status === "target_missing").length,
        unset_count: 0,
        items,
      };
    }
    return invoke<DiffReport>("diff_profile_by_id", { id });
  },

  async dismissPending(profileId: string, expected: Record<string, string>): Promise<void> {
    if (isTauriRuntime()) await invoke("dismiss_pending", { profileId, expected });
  },

  async applyProfileById(
    id: string,
    onlyDrifted = true,
    targets?: string[],
    expected?: Record<string, string>,
    observed?: Record<string, string>
  ): Promise<BatchApplyReport> {
    if (!isTauriRuntime()) {
      const prof = mockState.profiles.find((p) => p.id === id) ?? mockState.profiles[0];
      if (observed && (id !== mockState.settings.active_profile_id || targets?.some((t) =>
        prof.rules[t]?.prog_id !== expected?.[t] ||
        mockState.associations.find((row) => row.target === t)?.effective_prog_id !== observed[t]
      ))) throw new Error("默认应用或配置已变化，请重新核对");
      const mappings = Object.entries(prof.rules).filter(([t]) => !targets || targets.includes(t))
        .map(([t, r]) => [t, r.prog_id]);
      return mockApply(prof.name, Object.fromEntries(mappings), null, prof);
    }
    return invoke<BatchApplyReport>("apply_profile_by_id", {
      id,
      onlyDrifted,
      targets: targets ?? null,
      expected: expected ?? null,
      observed: observed ?? null,
    });
  },

  async getCanonicalProfileById(profileId: string): Promise<AssocProfile | null> {
    if (!isTauriRuntime()) {
      const soleConflict = mockState.health.sync_conflicts.some(
        (c) => c.profile_id === profileId && c.is_sole_copy
      );
      if (soleConflict) return null;
      const found = mockState.profiles.find((p) => p.id === profileId);
      return found ? structuredClone(found) : null;
    }
    return invoke<AssocProfile | null>("get_canonical_profile_by_id", { profileId });
  },

  async readProfilePreview(path: string): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const conflict = mockState.health.sync_conflicts.find((c) => c.path === path);
      if (conflict) {
        return {
          schema_version: 1,
          id: conflict.profile_id,
          name: conflict.profile_name,
          description: "云盘同步冲突副本",
          created_at: new Date().toISOString(),
          updated_at: conflict.updated_at,
          rules: {
            ".ts": { prog_id: "VSCode.ts", display_name: "Visual Studio Code", executable_hint: "Code.exe", guard_mode: "notify" },
            ".toml": { prog_id: "VSCode.toml", display_name: "Visual Studio Code", executable_hint: "Code.exe", guard_mode: "notify" },
            ".mp4": { prog_id: "VLC.mp4", display_name: "VLC Media Player", executable_hint: "vlc.exe", guard_mode: "auto_restore" },
          },
        };
      }
      return {
        schema_version: 1,
        id: "imported-dev-demo",
        name: "开发机配置",
        description: "从笔记本导出的开发与文档配置",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        rules: {
          ".ts": { prog_id: "VSCode.ts", display_name: "Visual Studio Code", executable_hint: "Code.exe", guard_mode: "notify" },
          ".toml": { prog_id: "VSCode.toml", display_name: "Visual Studio Code", executable_hint: "Code.exe", guard_mode: "notify" },
          ".mp4": { prog_id: "VLC.mp4", display_name: "VLC Media Player", executable_hint: "vlc.exe", guard_mode: "auto_restore" },
        },
      };
    }
    return invoke<AssocProfile>("read_profile_preview", { path });
  },

  async mergeProfileRules(
    targetProfileId: string,
    incomingRules: Record<string, AssociationRule>,
    removeTargets: string[] = []
  ): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const p = mockState.profiles.find((x) => x.id === targetProfileId)!;
      for (const target of removeTargets) delete p.rules[target];
      Object.assign(p.rules, incomingRules);
      return structuredClone(p);
    }
    return invoke<AssocProfile>("merge_profile_rules", {
      targetProfileId,
      incomingRules,
      removeTargets,
    });
  },

  async importProfileFile(path: string): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const preview = await this.readProfilePreview(path);
      let nextId = preview.id;
      if (!nextId || mockState.profiles.some((p) => p.id === nextId)) {
        let seq = 1;
        do {
          nextId = `profile-imported-${Date.now()}-${seq++}`;
        } while (mockState.profiles.some((p) => p.id === nextId));
      }
      const saved: AssocProfile = { ...preview, id: nextId };
      mockState.profiles.push(saved);
      return structuredClone(saved);
    }
    return invoke<AssocProfile>("import_profile_file", { path });
  },

  async scanStaleOpenWith(): Promise<StaleOpenWithItem[]> {
    if (!isTauriRuntime()) return structuredClone(mockState.staleOpenWith);
    return invoke<StaleOpenWithItem[]>("scan_stale_open_with_entries");
  },

  async cleanStaleOpenWith(items: StaleOpenWithItem[]): Promise<CleanupReport> {
    if (!isTauriRuntime()) {
      const ids = new Set(items.map((i) => i.id));
      const path = `mock-cleanup-${Date.now()}.json`;
      mockState.cleanupHistory.unshift({
        path,
        created_at: new Date().toISOString(),
        entry_count: items.length,
        labels: [...new Set(items.map((i) => i.display_name))].slice(0, 3),
        items: structuredClone(items),
        unavailable_reason: null,
      });
      mockState.staleOpenWith = mockState.staleOpenWith.filter((i) => !ids.has(i.id));
      return {
        removed_count: items.length,
        failed_count: 0,
        backup_path: path,
        undo_available: true,
        errors: [],
      };
    }
    return invoke<CleanupReport>("clean_stale_open_with_entries", { items });
  },

  async exportProfileFile(id: string, destPath: string): Promise<void> {
    return invoke<void>("export_profile_file", { id, destPath });
  },

  async exportDismXmlFile(id: string, destPath: string): Promise<void> {
    return invoke<void>("export_dism_xml_file", { id, destPath });
  },

  async getSnapshotStorageStats(): Promise<SnapshotStorageStats> {
    if (!isTauriRuntime()) {
      const snapshot_bytes = mockState.snapshots.reduce((sum, s) => sum + (s.size_bytes ?? 1024), 0);
      const cleanup_bytes = mockState.cleanupHistory.length * 1400;
      return {
        snapshot_count: mockState.snapshots.length,
        cleanup_count: mockState.cleanupHistory.length,
        pinned_count: mockState.snapshots.filter((s) => s.pinned).length,
        snapshot_bytes,
        cleanup_bytes,
        total_bytes: snapshot_bytes + cleanup_bytes,
      };
    }
    return invoke<SnapshotStorageStats>("get_snapshot_storage_stats");
  },

  async toggleSnapshotPinned(path: string, pinned: boolean): Promise<boolean> {
    if (!isTauriRuntime()) {
      const snap = mockState.snapshots.find((s) => s.path === path);
      if (!snap) throw new Error("找不到该备份");
      snap.pinned = pinned;
      return pinned;
    }
    return invoke<boolean>("toggle_snapshot_pinned", { path, pinned });
  },

  async deleteSnapshotBackup(path: string): Promise<number> {
    if (!isTauriRuntime()) {
      const idx = mockState.snapshots.findIndex((s) => s.path === path);
      if (idx < 0) throw new Error("找不到该备份");
      if (mockState.snapshots[idx].pinned) throw new Error("该备份已锁定，请先取消锁定后再删除");
      const size = mockState.snapshots[idx].size_bytes ?? 1024;
      mockState.snapshots.splice(idx, 1);
      return size;
    }
    return invoke<number>("delete_snapshot_backup", { path });
  },

  async deleteCleanupBackup(path: string): Promise<number> {
    if (!isTauriRuntime()) {
      const idx = mockState.cleanupHistory.findIndex((b) => b.path === path);
      if (idx < 0) throw new Error("找不到清理备份");
      mockState.cleanupHistory.splice(idx, 1);
      return 1400;
    }
    return invoke<number>("delete_cleanup_backup", { path });
  },

  async pruneOldSnapshots(
    mode: SnapshotRetentionMode,
    dryRun: boolean,
    confirmedPaths?: string[]
  ): Promise<SnapshotPruneReport> {
    if (!isTauriRuntime()) {
      if (mode === "unlimited") {
        return {
          deleted_count: 0,
          freed_bytes: 0,
          kept_pinned_count: mockState.snapshots.filter((s) => s.pinned).length,
          target_paths: [],
        };
      }
      const limit = mode === "keep_30" ? 30 : mode === "keep_50" ? 50 : mode === "keep_100" ? 100 : null;
      const cutoffMs = mode === "days_30" ? Date.now() - 30 * 86400 * 1000 : null;
      const keptPinned = mockState.snapshots.filter((s) => s.pinned).length;
      const sorted = [...mockState.snapshots].sort((a, b) => b.created_at.localeCompare(a.created_at));
      let seenUnpinned = 0;
      const toDelete: string[] = [];
      let freed = 0;
      for (const s of sorted) {
        if (s.pinned) continue;
        seenUnpinned += 1;
        const overCount = limit !== null && seenUnpinned > limit;
        const overAge = cutoffMs !== null && Date.parse(s.created_at) < cutoffMs;
        if (overCount || overAge) {
          toDelete.push(s.path);
          freed += s.size_bytes ?? 1024;
        }
      }
      if (!dryRun && !confirmedPaths) {
        throw new Error("缺少已确认的待清理备份列表，请先预览后再确认");
      }
      if (!dryRun && confirmedPaths) {
        const a = [...toDelete].sort().join("\0");
        const b = [...confirmedPaths].sort().join("\0");
        if (a !== b) throw new Error("待清理备份列表已变化，请刷新后再确认");
      }
      const deleteSet = new Set(toDelete);
      if (!dryRun && toDelete.length > 0) {
        mockState.snapshots = mockState.snapshots.filter((s) => !deleteSet.has(s.path));
      }
      return { deleted_count: toDelete.length, freed_bytes: freed, kept_pinned_count: keptPinned, target_paths: toDelete };
    }
    return invoke<SnapshotPruneReport>("prune_old_snapshots", {
      mode,
      dryRun,
      confirmedPaths: confirmedPaths ?? null,
    });
  },

  async scanConfigHealth(): Promise<ConfigHealthReport> {
    if (!isTauriRuntime()) {
      const demoHealth =
        typeof window !== "undefined" &&
        new URLSearchParams(window.location.search).get("demoHealth") === "1";
      if (demoHealth && !mockState.healthDemoSeeded) {
        mockState.healthDemoSeeded = true;
        mockState.health = {
          checked_profiles: 2,
          checked_portable_apps: 1,
          total_issues: 6,
          dangling_active_profile_id: "removed-office-profile",
          corrupted_files: [
            {
              kind: "audit",
              reason_kind: "corrupted",
              file_name: "audit.json",
              path: "C:\\Users\\demo\\AppData\\Local\\Latch\\audit.json",
              error: "unexpected EOF at line 1 column 14",
            },
          ],
          sync_conflicts: [
            {
              file_name: "profile-work-default-DESKTOP-998877665544-OneDrive-Conflict-Copy.json",
              path: "C:\\Users\\demo\\AppData\\Local\\Latch\\profiles\\profile-work-default-DESKTOP-998877665544-OneDrive-Conflict-Copy.json",
              profile_id: "profile-work-default",
              profile_name: "日常办公",
              expected_file_name: "profile-work-default.json",
              updated_at: "2026-12-28T10:00:00Z",
              rule_count: 18,
              is_sole_copy: false,
              reason_kind: "duplicate_id",
            },
            {
              file_name: "profile-media-renamed-by-cloud-sync-copy.json",
              path: "C:\\Users\\demo\\AppData\\Local\\Latch\\profiles\\profile-media-renamed-by-cloud-sync-copy.json",
              profile_id: "profile-media",
              profile_name: "影音剪辑",
              expected_file_name: "profile-media.json",
              updated_at: "2026-12-29T08:30:00Z",
              rule_count: 9,
              is_sole_copy: true,
              reason_kind: "filename_mismatch",
            },
          ],
          missing_profile_apps: [
            {
              profile_id: "profile-work-default",
              profile_name: "日常办公",
              is_active: true,
              missing: [
                { target: ".mp4", expected_prog_id: "PotPlayerMini64.mp4", expected_display_name: "PotPlayer" },
              ],
            },
          ],
          broken_portable_apps: [
            {
              prog_id: "Latch.Custom.SumatraPDF",
              display_name: "SumatraPDF",
              exe_path: "D:\\OldTools\\SumatraPDF\\SumatraPDF.exe",
              extensions: [".pdf", ".epub"],
            },
          ],
        };
      }
      return structuredClone(mockState.health);
    }
    return invoke<ConfigHealthReport>("scan_config_health");
  },

  async quarantineHealthFile(path: string, expectedKind: string): Promise<string> {
    if (!isTauriRuntime()) {
      mockState.health.corrupted_files = mockState.health.corrupted_files.filter((f) => f.path !== path);
      mockState.health.sync_conflicts = mockState.health.sync_conflicts.filter((f) => f.path !== path);
      if (expectedKind === "storage_pointer") {
        mockState.storage = {
          ...mockState.storage,
          mode: "default",
          custom_dir: null,
          active_dir: mockState.storage.default_dir,
        };
      }
      mockState.health.total_issues =
        mockState.health.corrupted_files.length +
        mockState.health.sync_conflicts.length +
        mockState.health.missing_profile_apps.length +
        mockState.health.broken_portable_apps.length +
        (mockState.health.dangling_active_profile_id ? 1 : 0);
      const rootDir =
        expectedKind === "storage_pointer"
          ? mockState.storage.default_dir
          : mockState.storage.active_dir;
      return `${rootDir}\\quarantine\\backup.bak`;
    }
    return invoke<string>("quarantine_health_file", { path, expectedKind });
  },

  async restoreCanonicalProfileName(path: string): Promise<string> {
    if (!isTauriRuntime()) {
      const found = mockState.health.sync_conflicts.find((c) => c.path === path);
      mockState.health.sync_conflicts = mockState.health.sync_conflicts.filter((c) => c.path !== path);
      mockState.health.total_issues =
        mockState.health.corrupted_files.length +
        mockState.health.sync_conflicts.length +
        mockState.health.missing_profile_apps.length +
        mockState.health.broken_portable_apps.length +
        (mockState.health.dangling_active_profile_id ? 1 : 0);
      return found?.expected_file_name ?? "profile.json";
    }
    return invoke<string>("restore_canonical_profile_name", { path });
  },

  async clearDanglingActiveProfile(expectedProfileId: string): Promise<void> {
    if (!isTauriRuntime()) {
      if (mockState.health.dangling_active_profile_id === expectedProfileId) {
        mockState.health.dangling_active_profile_id = null;
        if (mockState.settings.active_profile_id === expectedProfileId) {
          mockState.settings.active_profile_id = null;
        }
        mockState.health.total_issues =
          mockState.health.corrupted_files.length +
          mockState.health.sync_conflicts.length +
          mockState.health.missing_profile_apps.length +
          mockState.health.broken_portable_apps.length;
      }
      return;
    }
    return invoke<void>("clear_dangling_active_profile", { expectedProfileId });
  },

  async listMissingRulesForProfile(profileId: string): Promise<DiffItem[]> {
    if (!isTauriRuntime()) {
      const prof = mockState.profiles.find((p) => p.id === profileId);
      if (!prof) return [];
      const healthEntry = mockState.health.missing_profile_apps.find((m) => m.profile_id === profileId);
      if (!healthEntry) return [];
      return healthEntry.missing
        .filter((m) => prof.rules[m.target]?.prog_id === m.expected_prog_id)
        .map((m) => ({
          target: m.target,
          category: "video",
          likely_ucpd_protected: false,
          status: "target_missing",
          expected_prog_id: m.expected_prog_id,
          expected_display_name: m.expected_display_name,
          actual_prog_id: null,
          actual_display_name: null,
          guard_mode: prof.rules[m.target]?.guard_mode ?? "notify",
          deeplink: { kind: "GenericSettings", uri: "ms-settings:defaultapps" },
          fallback_suggestions: [],
        }));
    }
    return invoke<DiffItem[]>("list_missing_rules_for_profile", { profileId });
  },

  async repairMissingProfileRules(
    profileId: string,
    expectedMissingProgIds: Record<string, string>,
    upserts: Record<string, AssociationRule>,
    removals: string[]
  ): Promise<AssocProfile> {
    if (!isTauriRuntime()) {
      const prof = mockState.profiles.find((p) => p.id === profileId);
      if (!prof) throw new Error("找不到配置");
      for (const target of [...Object.keys(upserts), ...removals]) {
        const expected = expectedMissingProgIds[target];
        const current = prof.rules[target];
        if (!expected || !current || current.prog_id !== expected) {
          throw new Error(`配置中的 ${target} 规则已变化，请重新检查后再修复`);
        }
      }
      for (const [target, rule] of Object.entries(upserts)) {
        prof.rules[target] = { ...rule, guard_mode: prof.rules[target]?.guard_mode ?? rule.guard_mode };
      }
      for (const target of removals) {
        delete prof.rules[target];
      }
      prof.updated_at = new Date().toISOString();
      const repairedTargets = new Set([...Object.keys(upserts), ...removals]);
      mockState.health.missing_profile_apps = mockState.health.missing_profile_apps
        .map((entry) =>
          entry.profile_id !== profileId
            ? entry
            : { ...entry, missing: entry.missing.filter((m) => !repairedTargets.has(m.target)) }
        )
        .filter((entry) => entry.missing.length > 0);
      mockState.health.total_issues =
        mockState.health.corrupted_files.length +
        mockState.health.sync_conflicts.length +
        mockState.health.missing_profile_apps.length +
        mockState.health.broken_portable_apps.length +
        (mockState.health.dangling_active_profile_id ? 1 : 0);
      return structuredClone(prof);
    }
    return invoke<AssocProfile>("repair_missing_profile_rules", {
      profileId,
      expectedMissingProgIds,
      upserts,
      removals,
    });
  },

  async relocatePortableApp(progId: string, newExePath: string): Promise<CustomAppInfo> {
    if (!isTauriRuntime()) {
      const existing = mockState.health.broken_portable_apps.find((a) => a.prog_id === progId);
      mockState.health.broken_portable_apps = mockState.health.broken_portable_apps.filter((a) => a.prog_id !== progId);
      mockState.health.total_issues =
        mockState.health.corrupted_files.length +
        mockState.health.sync_conflicts.length +
        mockState.health.missing_profile_apps.length +
        mockState.health.broken_portable_apps.length +
        (mockState.health.dangling_active_profile_id ? 1 : 0);
      const updated: CustomAppInfo = {
        prog_id: progId,
        display_name: existing?.display_name ?? progId.replace("Latch.Custom.", ""),
        exe_path: newExePath,
        command: `"${newExePath}" "%1"`,
        default_icon: `"${newExePath}",0`,
        extensions: existing?.extensions ?? [],
      };
      const idx = mockState.customApps.findIndex((c) => c.prog_id === progId);
      if (idx >= 0) mockState.customApps[idx] = updated;
      else mockState.customApps.push(updated);
      return updated;
    }
    return invoke<CustomAppInfo>("relocate_portable_app", { progId, newExePath });
  },

  async openDataDir(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("open_data_dir");
  },

  async checkForUpdates(autoCheck = false): Promise<UpdateCheckInfo | null> {
    if (!isTauriRuntime()) {
      if (autoCheck && !mockState.settings.auto_check_updates) return null;
      mockState.settings.last_update_check_at = new Date().toISOString();
      const demoUpdate =
        typeof window !== "undefined" &&
        new URLSearchParams(window.location.search).get("demoUpdate") === "1";
      if (demoUpdate) {
        const demoVersion = "0.11.0";
        return {
          current_version: packageVersion,
          latest_version: demoVersion,
          tag_name: `v${demoVersion}`,
          has_update: true,
          published_at: "2027-01-15T10:00:00Z",
          html_url: `https://github.com/DrFanghaiz/latch/releases/tag/v${demoVersion}`,
          notes: "- 示例新版本说明（用于界面预览）\n- 支持 EXE 安装包与免安装版一键校验更新，MSI 引导手动下载",
          install_kind: "nsis",
          asset: {
            name: `Latch_${demoVersion}_x64-setup.exe`,
            url: `https://github.com/DrFanghaiz/latch/releases/download/v${demoVersion}/Latch_${demoVersion}_x64-setup.exe`,
            sha256: "a".repeat(64),
            size: 2_350_000,
          },
          can_auto_install: true,
          manual_only_code: null,
          manual_only_reason: null,
        };
      }
      return {
        current_version: packageVersion,
        latest_version: packageVersion,
        tag_name: `v${packageVersion}`,
        has_update: false,
        published_at: new Date().toISOString(),
        html_url: `https://github.com/DrFanghaiz/latch/releases/tag/v${packageVersion}`,
        notes: "",
        install_kind: "nsis",
        asset: null,
        can_auto_install: false,
        manual_only_code: null,
        manual_only_reason: null,
      };
    }
    return invoke<UpdateCheckInfo | null>("check_for_updates", { autoCheck });
  },

  async getUpdateStatus(): Promise<UpdateTaskStatus | null> {
    if (!isTauriRuntime()) return mockState.mockUpdateTask ? structuredClone(mockState.mockUpdateTask) : null;
    return invoke<UpdateTaskStatus | null>("get_update_status");
  },

  async downloadAndInstallUpdate(expectedVersion: string): Promise<void> {
    if (!isTauriRuntime()) {
      mockState.mockUpdateCancelled = false;
      const taskId = ++mockState.mockUpdateTaskSeq;
      const total = 2_350_000;
      const emit = (
        active: boolean,
        stage: UpdateProgressEvent["stage"],
        downloaded: number,
        percent: number,
        error_code: string | null,
        message: string | null
      ) => {
        const ev: UpdateProgressEvent = {
          task_id: taskId,
          latest_version: expectedVersion,
          stage,
          downloaded,
          total,
          percent,
          error_code,
          message,
        };
        mockState.mockUpdateTask = { task_id: taskId, active, latest_version: expectedVersion, progress: ev };
        mockState.updateProgressListeners.forEach((cb) => cb(ev));
      };
      for (const pct of [25, 65, 100]) {
        if (mockState.mockUpdateCancelled) {
          emit(false, "cancelled", 0, 0, "cancelled", "已取消下载");
          throw new Error("已取消下载");
        }
        emit(true, "downloading", Math.round((total * pct) / 100), pct, null, null);
        await new Promise((r) => window.setTimeout(r, 180));
      }
      if (mockState.mockUpdateCancelled) {
        emit(false, "cancelled", 0, 0, "cancelled", "已取消下载");
        throw new Error("已取消下载");
      }
      emit(true, "verifying", total, 100, null, null);
      await new Promise((r) => window.setTimeout(r, 150));
      emit(true, "installing", total, 100, null, null);
      await new Promise((r) => window.setTimeout(r, 250));
      // Browser preview does not exit; reset active flag with a clear preview notice so controls unlock.
      const previewMsg = "浏览器预览模式不会真实安装更新";
      emit(false, "error", total, 100, "browser_preview", previewMsg);
      throw new Error(previewMsg);
    }
    return invoke<void>("download_and_install_update", { expectedVersion });
  },

  async cancelUpdateDownload(): Promise<void> {
    if (!isTauriRuntime()) {
      mockState.mockUpdateCancelled = true;
      return;
    }
    return invoke<void>("cancel_update_download");
  },

  async onUpdateProgress(cb: (ev: UpdateProgressEvent) => void): Promise<() => void> {
    if (!isTauriRuntime()) {
      mockState.updateProgressListeners.add(cb);
      return () => mockState.updateProgressListeners.delete(cb);
    }
    return listen<UpdateProgressEvent>("latch://update-progress", (e) => cb(e.payload));
  },

  async onIconsReset(cb: () => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    return listen("latch://icons-reset", () => cb());
  },

  async captureInstallBackup(): Promise<number> {
    if (isTauriRuntime()) return invoke<number>("capture_install_backup");
    const id = "install-" + Date.now();
    const entries = mockState.associations.map((a) => ({
      target: a.target, display_name: a.display_name, prog_id: a.effective_prog_id,
      intended_prog_id: null, original: structuredClone(a),
    }));
    mockState.snapshots.unshift({ id, path: id + ".json", reason: "安装软件前手动备份",
      created_at: new Date().toISOString(), source_profile_name: "安装前备份", entry_count: entries.length, entries });
    return entries.length;
  },

  async keepDetectedDefaults(id: string, previous: Record<string, AssociationRule>, observed: Record<string, string>): Promise<AssocProfile> {
    if (isTauriRuntime()) return invoke<AssocProfile>("keep_detected_defaults", { id, previous, observed });
    const profile = mockState.profiles.find((p) => p.id === id);
    if (!profile || mockState.settings.active_profile_id !== id) throw new Error("配置已切换");
    const updated = structuredClone(profile);
    for (const [target, pid] of Object.entries(observed)) {
      const row = mockState.associations.find((a) => a.target === target);
      if (row?.effective_prog_id !== pid || JSON.stringify(profile.rules[target]) !== JSON.stringify(previous[target])) {
        throw new Error("默认应用或配置已变化，请重新核对");
      }
      updated.rules[target] = { ...previous[target], prog_id: pid, display_name: row.display_name ?? pid, executable_hint: null };
    }
    profile.rules = updated.rules;
    return structuredClone(updated);
  },

  async listSnapshots(format = "", page = 0): Promise<SnapshotPage> {
    if (!isTauriRuntime()) {
      const query = format.trim().toLowerCase();
      const items = mockState.snapshots.flatMap((snap) => {
        const entries = snap.entries.filter((e) => {
          const target = e.target.toLowerCase();
          return !query || target === query || target === "." + query;
        });
        return query && !entries.length ? [] : [{ ...snap, entries: entries.slice(0, 3) }];
      }).sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
      const pageCount = Math.ceil(items.length / 20);
      const index = Math.min(page, Math.max(pageCount - 1, 0));
      return { items: structuredClone(items.slice(index * 20, (index + 1) * 20)),
        total: items.length, page: index, page_count: pageCount, unreadable: 0 };
    }
    return invoke<SnapshotPage>("list_all_snapshots", { format, page });
  },

  async snapshotEntries(path: string): Promise<SnapshotEntryPreview[]> {
    if (!isTauriRuntime()) {
      const snap = mockState.snapshots.find((s) => s.path === path);
      if (!snap) throw new Error("找不到备份，请刷新历史记录");
      return structuredClone(snap.entries);
    }
    return invoke<SnapshotEntryPreview[]>("snapshot_entries", { path });
  },

  async previewSnapshot(path: string): Promise<SnapshotComparison[]> {
    if (!isTauriRuntime()) {
      const snap = mockState.snapshots.find((s) => s.path === path);
      if (!snap) throw new Error("找不到该还原点");
      return snap.entries.map(({ intended_prog_id, profile_change: edit, ...entry }) => {
        const p = mockState.profiles.find((x) => x.id === mockState.settings.active_profile_id);
        const profile_change = edit ? { ...edit, can_restore: p?.id === edit.profile_id &&
          JSON.stringify(p.rules[entry.target] ?? null) === JSON.stringify(edit.after) } : undefined;
        const cur = mockState.associations.find((a) => a.target === entry.target);
        const current = cur?.effective_prog_id?.toLowerCase();
        return {
          ...entry, profile_change,
          current_prog_id: cur?.effective_prog_id ?? null,
          current_name: cur?.display_name ?? null,
          status: current === entry.prog_id?.toLowerCase() ? "same"
            : !intended_prog_id ? "unknown" : current === intended_prog_id.toLowerCase() ? "ready" : "changed",
          error: null,
        };
      });
    }
    return invoke<SnapshotComparison[]>("preview_snapshot_file", { path });
  },

  async rollbackSnapshot(path: string, selected: SnapshotComparison[]): Promise<BatchApplyReport> {
    if (!isTauriRuntime()) {
      const preview = await this.previewSnapshot(path);
      for (const row of selected) {
        const before = preview.find((v) => v.target === row.target);
        if (!before || before.current_prog_id !== row.current_prog_id || before.prog_id !== row.prog_id ||
            JSON.stringify(before.profile_change) !== JSON.stringify(row.profile_change)) {
          throw new Error("打开方式已变化，请重新核对");
        }
      }
      for (const row of selected) {
        const cur = mockState.associations.find((a) => a.target === row.target);
        if (cur) {
          const original = mockState.snapshots.find((s) => s.path === path)?.entries.find((e) => e.target === row.target)?.original;
          if (original) Object.assign(cur, original);
          else Object.assign(cur, { effective_prog_id: row.prog_id, executable_missing: false, display_name: row.display_name });
          const edit = row.profile_change;
          if (edit?.can_restore) await this.undoProfileRules(edit.profile_id, {
            [row.target]: { expected: edit.after, previous: edit.before },
          });
        }
      }
      return {
        profile_name: "历史还原", dry_run: false, snapshot_path: null,
        applied_count: selected.length, skipped_matched_count: 0, ucpd_protected_count: 0,
        missing_target_count: 0, failed_count: 0, items: [],
      };
    }
    return invoke<BatchApplyReport>("rollback_snapshot_file", { path, selected });
  },

  async listCleanupHistory(): Promise<CleanupBackupMeta[]> {
    if (!isTauriRuntime()) return structuredClone(mockState.cleanupHistory);
    return invoke<CleanupBackupMeta[]>("list_cleanup_history");
  },

  async previewCleanupBackup(path: string): Promise<CleanupUndoRow[]> {
    if (!isTauriRuntime()) {
      const backup = mockState.cleanupHistory.find((b) => b.path === path);
      if (!backup) throw new Error("找不到清理备份");
      return backup.items.map((item) => ({
        ...item,
        blocked_reason: mockState.staleOpenWith.some((v) => v.id === item.id) ? "该打开方式已存在，未覆盖" : null,
      }));
    }
    return invoke<CleanupUndoRow[]>("preview_cleanup_backup", { path });
  },

  async undoCleanupBackup(path: string, ids: string[]): Promise<CleanupUndoReport> {
    if (!isTauriRuntime()) {
      const items = await this.previewCleanupBackup(path);
      const result: CleanupUndoReport = { restored_ids: [], errors: {} };
      for (const item of items) {
        if (!ids.includes(item.id)) continue;
        if (item.blocked_reason) {
          result.errors[item.id] = item.blocked_reason;
        } else {
          mockState.staleOpenWith.push(item);
          result.restored_ids.push(item.id);
        }
      }
      return result;
    }
    return invoke<CleanupUndoReport>("undo_cleanup_backup", { path, ids });
  },

  async listCustomApps(): Promise<CustomAppInfo[]> {
    if (!isTauriRuntime()) return structuredClone(mockState.customApps);
    return invoke<CustomAppInfo[]>("list_custom_portable_apps");
  },

  async registerCustomApp(req: CustomAppRequest): Promise<CustomAppInfo> {
    return invoke<CustomAppInfo>("register_custom_portable_app", { req });
  },

  async unregisterCustomApp(progId: string, extensions: string[]): Promise<void> {
    if (!isTauriRuntime()) {
      mockState.customApps = mockState.customApps.filter((a) => a.prog_id !== progId);
      mockState.health.broken_portable_apps = mockState.health.broken_portable_apps.filter((a) => a.prog_id !== progId);
      mockState.health.total_issues =
        mockState.health.corrupted_files.length +
        mockState.health.sync_conflicts.length +
        mockState.health.missing_profile_apps.length +
        mockState.health.broken_portable_apps.length +
        (mockState.health.dangling_active_profile_id ? 1 : 0);
      return;
    }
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

  async snoozeWatchdog(minutes: number): Promise<number> {
    if (!isTauriRuntime()) {
      mockState.snoozeSecs = minutes * 60;
      return mockState.snoozeSecs;
    }
    return invoke<number>("snooze_watchdog", { minutes });
  },

  async getWatchdogSnoozeRemaining(): Promise<number> {
    if (!isTauriRuntime()) return mockState.snoozeSecs;
    return invoke<number>("get_watchdog_snooze_remaining");
  },

  async triggerWatchdogCheckNow(): Promise<WatchdogCheckResult> {
    if (!isTauriRuntime()) {
      const active = mockState.profiles.find(
        (p) => p.id === mockState.settings.active_profile_id
      );
      return {
        has_active_profile: Boolean(active),
        profile_name: active?.name ?? null,
        matched_count: active ? Object.keys(active.rules).length : 0,
        abnormal_count: 0,
        auto_restored_count: 0,
        recorded_only_count: 0,
        ucpd_blocked_count: 0,
        snoozed: mockState.snoozeSecs > 0,
      };
    }
    return invoke<WatchdogCheckResult>("trigger_watchdog_check_now");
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

  async pickFolder(title: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const picked = await open({
      title,
      directory: true,
      multiple: false,
    });
    return typeof picked === "string" ? picked : null;
  },

  async getStorageInfo(): Promise<StorageInfo> {
    if (!isTauriRuntime()) return { ...mockState.storage };
    return invoke<StorageInfo>("get_storage_info");
  },

  async setCustomDataDir(path: string | null, migrateExisting = true): Promise<StorageInfo> {
    if (!isTauriRuntime()) {
      mockState.storage = {
        ...mockState.storage,
        mode: path ? "custom" : "default",
        active_dir: path ?? mockState.storage.default_dir,
        custom_dir: path,
      };
      return { ...mockState.storage };
    }
    return invoke<StorageInfo>("set_custom_data_dir", { path, migrateExisting });
  },

  async getPendingAlert(): Promise<PendingAlertPayload | null> {
    if (!isTauriRuntime()) return mockState.pendingAlert;
    return invoke<PendingAlertPayload | null>("get_pending_alert");
  },

  async dismissAlertWindow(): Promise<void> {
    if (!isTauriRuntime()) {
      mockState.pendingAlert = null;
      return;
    }
    return invoke<void>("dismiss_alert_window");
  },

  async alertOpenMain(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("alert_open_main");
  },

  async alertRestoreAll(displayed: PendingAlertPayload): Promise<BatchApplyReport | null> {
    if (!isTauriRuntime()) return null;
    return invoke<BatchApplyReport | null>("alert_restore_all", { displayed });
  },

  async alertKeepCurrent(displayed: PendingAlertPayload): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("alert_keep_current", { displayed });
  },

  async setAlertPreferences(dark: boolean | null, english: boolean | null): Promise<void> {
    return invoke("set_alert_preferences", { dark, english });
  },

  async previewAlertPopup(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("preview_alert_popup");
  },

  async setAlertTheme(dark: boolean): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>("set_alert_theme", { dark });
  },

  async getAppVersion(): Promise<string> {
    if (!isTauriRuntime()) return packageVersion;
    return invoke<string>("get_app_version");
  },

  async openReleasePage(url: string): Promise<void> {
    if (!isTauriRuntime()) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    return invoke<void>("open_release_page", { url });
  },

  async onAlertUpdated(cb: () => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    return listen("latch://alert-updated", () => cb());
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

  async onWindowFocused(cb: () => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    return listen("latch://window-focused", () => cb());
  },

  async onDragDropEvent(handlers: {
    onEnter?: (paths: string[]) => void;
    onDrop: (paths: string[]) => void;
    onLeave?: () => void;
  }): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    return getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "enter") {
        handlers.onEnter?.(event.payload.paths);
      } else if (event.payload.type === "drop") {
        handlers.onDrop(event.payload.paths);
      } else if (event.payload.type === "leave") {
        handlers.onLeave?.();
      }
    });
  },
};
