import { Activity, ChevronDown } from "lucide-react";
import { useI18n } from "../i18n";
import type { AuditEvent } from "../types";

export function AuditEvidence({ event }: { event: AuditEvent }) {
  const { tr } = useI18n();
  const seen = event.observation;
  const via = seen?.detected_via === "startup" ? tr("启动检查", "Startup check")
    : seen?.detected_via === "resume" ? tr("暂停结束后检查", "Check after pause")
    : seen?.detected_via === "manual" ? tr("手动检查", "Manual check")
    : seen?.detected_via === "change" ? tr("系统变化通知", "System change notification")
    : tr("旧版记录", "Earlier record");
  const clues = [];
  // Old logs described a file timestamp as an installation and a filename as a cause.
  // Display the underlying observations without repeating those conclusions.
  if (seen?.same_name_process || (!seen && event.source_clue?.includes("正在运行"))) {
    clues.push(tr("发现与程序文件同名的进程", "A process with the same filename was running"));
  }
  if (seen?.file_modified_within_30m || (!seen && event.source_clue?.includes("近期有安装或更新"))) {
    clues.push(tr("程序文件在此前 30 分钟内修改过", "Program file modified in the preceding 30 minutes"));
  }
  if (event.actual_prog_id?.startsWith("AppX")) {
    clues.push(tr("系统内置或商店应用", "Built-in or Store app"));
  }
  if (!clues.length) clues.push(tr("未记录到其他线索", "No other clues recorded"));

  return (
    <details className="lt-evidence">
      <summary>
        <Activity size={12} />
        <span>{tr("查看线索", "Evidence")}</span>
        <span className="lt-evidence-via">{via}</span>
        <ChevronDown size={13} />
      </summary>
      <dl>
        <dt>{tr("发现时间", "Detected")}</dt>
        <dd>{new Date(event.timestamp).toLocaleString()}</dd>
        <dt>{tr("检查结果", "Result")}</dt>
        <dd>{event.detail}</dd>
        <dt>{tr("当时线索", "Observed")}</dt>
        <dd>{clues.map((clue) => <div key={clue}>{clue}</div>)}</dd>
        {event.actual_executable && <>
          <dt>{tr("程序路径", "File")}</dt>
          <dd className="das-mono">{event.actual_executable}</dd>
        </>}
        {event.actual_prog_id && <>
          <dt>{tr("应用标识", "App ID")}</dt>
          <dd className="das-mono">{event.actual_prog_id}</dd>
        </>}
      </dl>
      <div className="lt-review-note">{tr(
        "这些线索无法确认是谁修改了默认应用。",
        "These observations cannot identify who changed the default."
      )}</div>
    </details>
  );
}
