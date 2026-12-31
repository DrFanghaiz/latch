export interface UcpdStatus {
  installed: boolean;
  running: boolean;
  start_type: number | null;
  feature_v2: number | null;
}

export interface SystemEnv {
  product_name: string;
  display_version: string;
  current_build: string;
  ubr: number | null;
  user_sid: string;
  machine_id_raw: string | null;
  machine_id_trimmed: string | null;
  hash_version: number | null;
  ucpd: UcpdStatus;
}

export type AssocCategory =
  | "documents"
  | "images"
  | "video"
  | "audio"
  | "archives"
  | "code"
  | "web_protocols"
  | "other";

export interface DeepLinkResult {
  kind:
    | { RegisteredAumid: string }
    | { RegisteredAppUser: string }
    | { RegisteredAppMachine: string }
    | "GenericSettings";
  uri: string;
}

export interface AssocSummary {
  target: string;
  category: AssocCategory;
  is_protocol: boolean;
  likely_ucpd_protected: boolean;
  effective_prog_id: string | null;
  executable_missing?: boolean;
  display_name: string | null;
  executable: string | null;
  resolved_icon: string | null;
  deeplink: DeepLinkResult | null;
}

export interface ProgIdCandidate {
  prog_id: string;
  display_name: string;
  executable: string | null;
  default_icon: string | null;
  resolved_icon: string | null;
  is_current: boolean;
  is_valid?: boolean;
  is_uwp: boolean;
  is_custom: boolean;
  source: string;
  deeplink: DeepLinkResult;
}

export interface CategoryAppOption {
  app_key: string;
  display_name: string;
  executable: string | null;
  resolved_icon: string | null;
  is_uwp: boolean;
  is_custom: boolean;
  target_prog_ids: Record<string, string>;
  already_current_targets: string[];
  ucpd_targets: string[];
}

export type GuardMode = "notify" | "auto_restore" | "record_only";

export interface AssociationRule {
  prog_id: string;
  display_name: string;
  executable_hint: string | null;
  guard_mode: GuardMode;
  notes?: string | null;
}

export type RuleChanges = Record<string, {
  previous: AssociationRule | null;
  expected: AssociationRule | null;
}>;

export interface AssocProfile {
  schema_version: number;
  id: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  rules: Record<string, AssociationRule>;
}

export type DiffStatus = "matched" | "drifted" | "target_missing" | "unset";

export interface DiffItem {
  target: string;
  category: AssocCategory;
  likely_ucpd_protected: boolean;
  status: DiffStatus;
  expected_prog_id: string;
  expected_display_name: string;
  actual_prog_id: string | null;
  actual_display_name: string | null;
  actual_executable_missing?: boolean;
  guard_mode: GuardMode;
  deeplink: DeepLinkResult;
  fallback_suggestions: string[];
}

export interface RestoreIssue {
  expected_prog_id: string;
  action: "retry" | "settings" | "missing";
  error: string | null;
}

export interface DiffReport {
  paused_targets?: Record<string, number>;
  pending?: Record<string, RestoreIssue>;
  profile_name: string;
  checked_at: string;
  matched_count: number;
  drifted_count: number;
  missing_target_count: number;
  unset_count: number;
  items: DiffItem[];
}

export type ApplyOutcome =
  | {
      kind: "applied";
      assoc: string;
      target_prog_id: string;
      verified_prog_id: string | null;
      verified_match: boolean;
      mechanism: string;
      computed_hash: string;
    }
  | {
      kind: "already_matched";
      assoc: string;
      target_prog_id: string;
    }
  | {
      kind: "target_prog_id_missing";
      assoc: string;
      target_prog_id: string;
    }
  | {
      kind: "ucpd_protected";
      assoc: string;
      target_prog_id: string;
      deeplink: DeepLinkResult;
      reason: string;
    }
  | {
      kind: "unsupported_hash_version";
      assoc: string;
      target_prog_id: string;
      hash_version: number;
      deeplink: DeepLinkResult;
    };

export interface SingleApplyResult {
  outcome: ApplyOutcome;
  snapshot_path: string | null;
  profile_sync_error?: string | null;
  updated_active_profile: boolean;
}

export interface BatchApplyItem {
  target: string;
  expected_prog_id: string;
  previous_prog_id: string | null;
  outcome: { Ok: ApplyOutcome } | { Err: string };
}

export interface BatchApplyReport {
  profile_name: string;
  dry_run: boolean;
  snapshot_path: string | null;
  profile_sync_error?: string | null;
  applied_count: number;
  skipped_matched_count: number;
  ucpd_protected_count: number;
  missing_target_count: number;
  failed_count: number;
  items: BatchApplyItem[];
}

export interface SnapshotEntryPreview {
  target: string;
  prog_id: string | null;
  display_name: string | null;
}

export interface SnapshotComparison extends SnapshotEntryPreview {
  profile_change?: {
    profile_id: string;
    profile_name: string;
    before: AssociationRule | null;
    after: AssociationRule | null;
    can_restore: boolean;
  } | null;
  current_prog_id: string | null;
  current_name: string | null;
  status: "ready" | "changed" | "same" | "unknown" | "missing" | "error";
  error: string | null;
}

export interface SnapshotMeta {
  id: string;
  path: string;
  created_at: string;
  reason: string;
  source_profile_name: string;
  entry_count: number;
  pinned?: boolean;
  size_bytes?: number;
  entries: SnapshotEntryPreview[];
}

export interface SnapshotStorageStats {
  snapshot_count: number;
  cleanup_count: number;
  pinned_count: number;
  snapshot_bytes: number;
  cleanup_bytes: number;
  total_bytes: number;
}

export interface SnapshotPruneReport {
  deleted_count: number;
  freed_bytes: number;
  kept_pinned_count: number;
  target_paths: string[];
}

export type SnapshotRetentionMode =
  | "unlimited"
  | "keep_30"
  | "keep_50"
  | "keep_100"
  | "days_30";

export type InstallKind = "nsis" | "msi" | "portable";

export interface UpdateAssetInfo {
  name: string;
  url: string;
  sha256: string;
  size: number;
}

export interface UpdateCheckInfo {
  current_version: string;
  latest_version: string;
  tag_name: string;
  has_update: boolean;
  published_at: string | null;
  html_url: string;
  notes: string;
  install_kind: InstallKind;
  asset: UpdateAssetInfo | null;
  can_auto_install: boolean;
  manual_only_code: string | null;
  manual_only_reason: string | null;
}

export interface UpdateProgressEvent {
  task_id: number;
  latest_version: string;
  stage: "downloading" | "verifying" | "installing" | "cancelled" | "error";
  downloaded: number;
  total: number;
  percent: number;
  error_code: string | null;
  message: string | null;
}

export interface UpdateTaskStatus {
  task_id: number;
  active: boolean;
  latest_version: string | null;
  progress: UpdateProgressEvent;
}

export interface CorruptedFileIssue {
  kind: "storage_pointer" | "settings" | "audit" | "profile";
  reason_kind: "corrupted" | "read_error";
  file_name: string;
  path: string;
  error: string;
}

export interface SyncConflictIssue {
  file_name: string;
  path: string;
  profile_id: string;
  profile_name: string;
  expected_file_name: string;
  updated_at: string;
  rule_count: number;
  is_sole_copy: boolean;
  reason_kind: "duplicate_id" | "filename_mismatch";
}

export interface MissingAppRule {
  target: string;
  expected_prog_id: string;
  expected_display_name: string;
}

export interface ProfileMissingAppsIssue {
  profile_id: string;
  profile_name: string;
  is_active: boolean;
  missing: MissingAppRule[];
}

export interface BrokenPortableAppIssue {
  prog_id: string;
  display_name: string;
  exe_path: string;
  extensions: string[];
}

export interface ConfigHealthReport {
  checked_profiles: number;
  checked_portable_apps: number;
  total_issues: number;
  dangling_active_profile_id: string | null;
  corrupted_files: CorruptedFileIssue[];
  sync_conflicts: SyncConflictIssue[];
  missing_profile_apps: ProfileMissingAppsIssue[];
  broken_portable_apps: BrokenPortableAppIssue[];
}

export interface SnapshotPage {
  items: SnapshotMeta[];
  page: number;
  page_count: number;
  total: number;
  unreadable: number;
}

export interface CustomAppRequest {
  exe_path: string;
  display_name: string;
  extensions: string[];
  args_template: string | null;
  id_suffix: string | null;
}

export interface CustomAppInfo {
  prog_id: string;
  display_name: string;
  exe_path: string;
  command: string;
  default_icon: string;
  extensions?: string[];
}

export interface WatchdogCheckResult {
  has_active_profile: boolean;
  profile_name: string | null;
  matched_count: number;
  abnormal_count: number;
  auto_restored_count: number;
  recorded_only_count: number;
  ucpd_blocked_count: number;
  snoozed: boolean;
}

export interface AppSettings {
  active_profile_id: string | null;
  close_to_tray: boolean;
  watchdog_enabled: boolean;
  autostart_enabled: boolean;
  popup_alert_enabled: boolean;
  auto_check_updates?: boolean;
  skipped_update_version?: string | null;
  last_update_check_at?: string | null;
  snapshot_retention_mode?: SnapshotRetentionMode;
}

export interface StorageInfo {
  mode: "default" | "custom" | "portable";
  active_dir: string;
  default_dir: string;
  portable_dir: string;
  custom_dir: string | null;
}

export interface AlertDriftItem {
  target: string;
  expected_prog_id: string;
  expected_display_name: string;
  actual_prog_id: string | null;
  actual_display_name: string | null;
  actual_executable_missing?: boolean;
  likely_ucpd_protected: boolean;
  deeplink_uri: string;
}

export interface PendingAlertPayload {
  profile_id: string;
  profile_name: string;
  is_preview: boolean;
  items: AlertDriftItem[];
}

export interface AuditEvent {
  profile_id?: string | null;
  expected_prog_id?: string | null;
  id: string;
  timestamp: string;
  kind: string;
  target: string;
  detail: string;
  expected_app?: string | null;
  actual_app?: string | null;
  actual_prog_id?: string | null;
  actual_executable?: string | null;
  source_clue?: string | null;
  observation?: {
    detected_via: "change" | "startup" | "manual" | "resume";
    same_name_process: boolean;
    file_modified_within_30m: boolean;
  } | null;
}

export type StaleEntryKind = "file_ext_open_with" | "classes_open_with" | "user_application";

export interface StaleOpenWithItem {
  id: string;
  kind: StaleEntryKind;
  target: string;
  entry_name: string;
  display_name: string;
  missing_path: string | null;
  registry_path: string;
  reason: string;
}

export interface CleanupBackupMeta {
  path: string;
  created_at: string;
  entry_count: number;
  labels: string[];
  unavailable_reason: string | null;
}

export interface CleanupUndoRow extends StaleOpenWithItem {
  blocked_reason: string | null;
}

export interface CleanupUndoReport {
  restored_ids: string[];
  errors: Record<string, string>;
}

export interface CleanupReport {
  removed_count: number;
  failed_count: number;
  backup_path: string | null;
  undo_available: boolean;
  errors: string[];
}

export const CATEGORY_LABELS: Record<AssocCategory | "all", string> = {
  all: "全部",
  documents: "文档",
  images: "图片",
  video: "视频",
  audio: "音频",
  archives: "压缩",
  code: "代码",
  web_protocols: "网页",
  other: "其他",
};
