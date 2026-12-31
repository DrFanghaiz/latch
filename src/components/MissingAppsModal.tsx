import { useEffect, useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import { useChanges } from "./ChangeHistory";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, AssociationRule, DiffItem, ProgIdCandidate } from "../types";
import { Button, Modal, SelectMenu, toast } from "./ui";

interface MissingAppsModalProps {
  open: boolean;
  profile: AssocProfile | null;
  missingItems: DiffItem[];
  onClose: () => void;
  active: boolean;
  onUpdated: () => void;
}

const SKIP_VALUE = "__skip__";
const REMOVE_VALUE = "__remove__";

export function MissingAppsModal({
  open,
  profile,
  missingItems,
  onClose,
  active,
  onUpdated,
}: MissingAppsModalProps) {
  const { noteRules } = useChanges();
  const { tr } = useI18n();
  const [loading, setLoading] = useState(false);
  const [candidatesByTarget, setCandidatesByTarget] = useState<Record<string, ProgIdCandidate[]>>({});
  const [choices, setChoices] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !saving && missingItems.length === 0) onClose();
  }, [open, saving, missingItems.length, onClose]);

  useEffect(() => {
    if (!open || !profile || missingItems.length === 0) {
      setChoices(null);
      return;
    }
    let cancelled = false;
    setLoading(true);

    Promise.allSettled(missingItems.map((item) => api.getCandidates(item.target))).then((results) => {
      if (cancelled) return;
      const map: Record<string, ProgIdCandidate[]> = {};
      const failed: string[] = [];
      results.forEach((result, index) => {
        const item = missingItems[index];
        const target = item.target;
        if (result.status === "rejected") failed.push(target);
        const rawList = result.status === "fulfilled" ? result.value : [];
        // Exclude any candidate whose ProgId is invalid (including a broken current Windows
        // default) or matches the known-missing expected ProgId.
        map[target] = rawList.filter(
          (c) =>
            c.is_valid !== false &&
            c.prog_id.toLowerCase() !== item.expected_prog_id.toLowerCase()
        );
      });
      if (failed.length > 0) {
        const targets = failed.join(", ");
        toast.error(tr(`读取可选软件失败：${targets}`, `Could not load apps for ${targets}`));
      }
      setCandidatesByTarget(map);
      setChoices((prev) => {
        const next: Record<string, string> = {};
        for (const { target, actual_executable_missing } of missingItems) {
          const list = map[target];
          const choice = prev?.[target];
          if (!prev) {
            const preferred = list.find((c) => c.is_current) ?? (actual_executable_missing ? undefined : list[0]);
            next[target] = preferred?.prog_id ?? SKIP_VALUE;
          } else if (choice && (choice === REMOVE_VALUE || list.some((c) => c.prog_id === choice))) {
            next[target] = choice;
          } else {
            next[target] = SKIP_VALUE;
          }
        }
        return next;
      });
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [open, profile?.id, missingItems, tr]);

  const actionableCount = missingItems.filter((item) => {
    const c = choices?.[item.target];
    return Boolean(c && c !== SKIP_VALUE);
  }).length;

  const handleApply = async () => {
    if (!profile || !choices || loading || actionableCount === 0) return;
    setSaving(true);
    const updates: Record<string, AssociationRule> = {};
    const removals: string[] = [];
    const expectedMissingProgIds: Record<string, string> = {};
    try {
      for (const item of missingItems) {
        const choice = choices[item.target];
        if (!choice || choice === SKIP_VALUE) continue;
        expectedMissingProgIds[item.target] = item.expected_prog_id;
        if (choice === REMOVE_VALUE) {
          removals.push(item.target);
          continue;
        }
        const cand = (candidatesByTarget[item.target] ?? []).find(
          (c) => c.prog_id === choice
        );
        if (!cand) throw new Error(tr("可选软件已变化，请重新选择", "Available apps changed. Select an app again."));
        updates[item.target] = {
          ...profile.rules[item.target],
          prog_id: cand.prog_id,
          display_name: cand.display_name,
          executable_hint: cand.executable
            ? cand.executable.split(/[\\/]/).pop() ?? null
            : null,
          guard_mode: item.guard_mode,
        };
      }
      const updated = await api.repairMissingProfileRules(profile.id, expectedMissingProgIds, updates, removals);
      const replaced = Object.keys(updates).length;
      const removed = removals.length;
      const parts: string[] = [];
      if (replaced > 0) parts.push(tr(`已更新配置中 ${replaced} 项的应用`, `Updated apps for ${replaced} formats in the profile`));
      if (removed > 0) parts.push(tr(`已移除 ${removed} 项规则`, `Removed ${removed} rules`));
      const message = parts.join(tr("，", ", "));
      if (active) noteRules(profile, updated, [...Object.keys(updates), ...removals], message);
      else toast.success(message);
      onUpdated();
      onClose();
    } catch (err) {
      toast.error(tr("无法保存配置，" + String(err), "Failed to save profile. " + String(err)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open && Boolean(profile) && missingItems.length > 0}
      wide
      onClose={() => !saving && onClose()}
      title={tr(`更新「${profile?.name}」中的应用`, `Update apps in “${profile?.name}”`)}
      footer={
        <>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            {tr("稍后处理", "Later")}
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={loading || actionableCount === 0}
            icon={<Check size={13} />}
            onClick={handleApply}
          >
            {tr(`更新配置 (${actionableCount})`, `Update profile (${actionableCount})`)}
          </Button>
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
        {tr(
          `有 ${missingItems.length} 项找不到指定应用。请核对预选项，选「暂不修改」可跳过。`,
          `Apps for ${missingItems.length} formats are unavailable. Review the suggestions or choose “Keep unchanged”.`
        )}
      </div>

      {loading ? (
        <div className="das-card">
          {[0, 1].map((i) => (
            <div key={i} className="das-skeleton-row">
              <div className="das-skel" style={{ width: 52, height: 22 }} />
              <div className="das-skel" style={{ width: "60%", height: 14 }} />
            </div>
          ))}
        </div>
      ) : (
        <div className="lt-preview-list">
          {missingItems.map((item) => {
            const cands = candidatesByTarget[item.target] ?? [];
            const options = [
              ...cands.map((c) => ({
                value: c.prog_id,
                label: c.is_current
                  ? tr(`${c.display_name}（本机当前）`, `${c.display_name} (current)`)
                  : c.display_name,
              })),
              { value: SKIP_VALUE, label: tr("暂不修改", "Keep unchanged") },
              { value: REMOVE_VALUE, label: tr("从配置中移除此项", "Remove from profile") },
            ];
            return (
              <div key={item.target} className="lt-missing-row">
                <span className="lt-missing-ext">{item.target}</span>
                <span className="lt-preview-old" title={item.expected_display_name}>
                  {item.expected_display_name}
                </span>
                <ArrowRight size={12} color="var(--text-muted)" />
                <div className="lt-missing-select">
                  <SelectMenu<string>
                    size="sm"
                    align="right"
                    width={206}
                    value={choices?.[item.target] ?? SKIP_VALUE}
                    options={options}
                    onChange={(v: string) =>
                      setChoices((prev) => ({ ...prev, [item.target]: v }))
                    }
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="lt-review-note">
        {tr("仅更新配置，保留原有保护方式。Windows 默认应用不会立即更改。", "Updates the profile and keeps protection modes. Windows defaults do not change immediately.")}
      </div>
    </Modal>
  );
}
