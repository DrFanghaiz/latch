import { useEffect, useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { AssocProfile, DiffItem, ProgIdCandidate } from "../types";
import { Button, Modal, SelectMenu, toast } from "./ui";

interface MissingAppsModalProps {
  open: boolean;
  profile: AssocProfile | null;
  missingItems: DiffItem[];
  onClose: () => void;
  onUpdated: () => void;
}

const SKIP_VALUE = "__skip__";
const REMOVE_VALUE = "__remove__";

export function MissingAppsModal({
  open,
  profile,
  missingItems,
  onClose,
  onUpdated,
}: MissingAppsModalProps) {
  const { tr } = useI18n();
  const [loading, setLoading] = useState(false);
  const [candidatesByTarget, setCandidatesByTarget] = useState<Record<string, ProgIdCandidate[]>>({});
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || missingItems.length === 0) return;
    let cancelled = false;
    setLoading(true);

    Promise.all(
      missingItems.map(async (item) => {
        try {
          const list = await api.getCandidates(item.target);
          return [item.target, list] as const;
        } catch {
          return [item.target, [] as ProgIdCandidate[]] as const;
        }
      })
    ).then((pairs) => {
      if (cancelled) return;
      const map: Record<string, ProgIdCandidate[]> = {};
      const nextChoices: Record<string, string> = {};
      for (const [target, list] of pairs) {
        map[target] = list;
        if (list.length > 0) {
          const preferred = list.find((c) => c.is_current) ?? list[0];
          nextChoices[target] = preferred.prog_id;
        } else {
          nextChoices[target] = SKIP_VALUE;
        }
      }
      setCandidatesByTarget(map);
      setChoices(nextChoices);
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [open, missingItems]);

  const actionableCount = missingItems.filter((item) => {
    const c = choices[item.target];
    return Boolean(c && c !== SKIP_VALUE);
  }).length;

  const handleApply = async () => {
    if (!profile || actionableCount === 0) return;
    setSaving(true);
    try {
      let replaced = 0;
      let removed = 0;
      for (const item of missingItems) {
        const choice = choices[item.target];
        if (!choice || choice === SKIP_VALUE) continue;
        if (choice === REMOVE_VALUE) {
          await api.removeRuleFromProfile(profile.id, item.target);
          removed++;
          continue;
        }
        const cand = (candidatesByTarget[item.target] ?? []).find(
          (c) => c.prog_id === choice
        );
        if (!cand) continue;
        await api.upsertRuleInProfile(profile.id, item.target, {
          prog_id: cand.prog_id,
          display_name: cand.display_name,
          executable_hint: cand.executable
            ? cand.executable.split(/[\\/]/).pop() ?? null
            : null,
          guard_mode: item.guard_mode,
        });
        replaced++;
      }

      const parts: string[] = [];
      if (replaced > 0) parts.push(`已替换 ${replaced} 项为本机软件`);
      if (removed > 0) parts.push(`移除 ${removed} 项失效规则`);
      toast.success(parts.join("，") || "配置已更新");
      onUpdated();
      onClose();
    } catch (err) {
      toast.error(`更新配置失败：${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open && Boolean(profile) && missingItems.length > 0}
      wide
      onClose={() => !saving && onClose()}
      title={tr("跨机缺失软件替换", "Replace Missing Apps")}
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
          `以下 ${missingItems.length} 项原软件未安装，请选择替代程序：`,
          `${missingItems.length} apps are not installed on this PC. Choose replacements:`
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
                label: c.is_current ? `${c.display_name}（本机当前）` : c.display_name,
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
                    value={choices[item.target] ?? SKIP_VALUE}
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
    </Modal>
  );
}
