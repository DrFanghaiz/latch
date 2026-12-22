import { useEffect, useState } from "react";
import { FolderOpen, FolderPlus, Plus, Trash2 } from "lucide-react";
import { api } from "../api";
import type { CustomAppInfo } from "../types";
import { Button, ConfirmPopover, Modal, toast } from "../components/ui";

interface PortableAppsPageProps {
  prefillExtension?: string | null;
  onConsumedPrefill?: () => void;
  onRegistered?: () => void;
}

export function PortableAppsPage({
  prefillExtension,
  onConsumedPrefill,
  onRegistered,
}: PortableAppsPageProps) {
  const [apps, setApps] = useState<CustomAppInfo[]>([]);
  const [loading, setLoading] = useState(false);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [exePath, setExePath] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [extText, setExtText] = useState("");
  const [argsTemplate, setArgsTemplate] = useState('"%1"');
  const [submitting, setSubmitting] = useState(false);

  const loadApps = async () => {
    setLoading(true);
    try {
      const list = await api.listCustomApps();
      setApps(list);
    } catch (err) {
      toast.error(`加载失败：${String(err)}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadApps();
  }, []);

  useEffect(() => {
    if (prefillExtension) {
      setExtText(prefillExtension);
      setDialogOpen(true);
      onConsumedPrefill?.();
    }
  }, [prefillExtension, onConsumedPrefill]);

  const handleBrowseExe = async () => {
    const picked = await api.pickFile("选择可执行文件", ["exe"]);
    if (!picked) return;
    setExePath(picked);
    if (!displayName.trim()) {
      const base = picked.split(/[\\/]/).pop() ?? "";
      setDisplayName(base.replace(/\.exe$/i, ""));
    }
  };

  const handleRegister = async () => {
    if (!exePath.trim()) {
      toast.warning("请选择 .exe 文件");
      return;
    }
    const extensions = extText
      .split(/[\s,;，；]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s.startsWith(".") ? s.toLowerCase() : `.${s.toLowerCase()}`));

    setSubmitting(true);
    try {
      const info = await api.registerCustomApp({
        exe_path: exePath.trim(),
        display_name: displayName.trim(),
        extensions,
        args_template: argsTemplate.trim() || null,
        id_suffix: null,
      });
      toast.success(`已添加「${info.display_name}」`);
      setDialogOpen(false);
      setExePath("");
      setDisplayName("");
      setExtText("");
      await loadApps();
      onRegistered?.();
    } catch (err) {
      toast.error(`添加失败：${String(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnregister = async (app: CustomAppInfo) => {
    try {
      await api.unregisterCustomApp(app.prog_id, []);
      toast.success(`已移除「${app.display_name}」`);
      await loadApps();
      onRegistered?.();
    } catch (err) {
      toast.error(`移除失败：${String(err)}`);
    }
  };

  return (
    <>
      <header className="das-header">
        <div className="das-header-inner">
          <div className="das-header-left">
            <h1 className="das-page-title">便携应用</h1>
            {apps.length > 0 && <span className="das-page-count">{apps.length}</span>}
          </div>
          <div className="das-header-actions">
            <Button variant="primary" icon={<Plus size={14} />} onClick={() => setDialogOpen(true)}>
              添加程序
            </Button>
          </div>
        </div>
      </header>

      <div className="das-scroll">
        <div className="das-stack">
          <div className="das-card">
            {apps.length > 0 && (
              <div className="das-list-head das-grid-portable">
                <span>名称</span>
                <span>程序路径</span>
                <span style={{ textAlign: "right" }}>操作</span>
              </div>
            )}

            {loading && apps.length === 0 ? (
              <div className="das-skeleton-row">
                <div className="das-skel" style={{ width: 140, height: 14 }} />
                <div className="das-skel" style={{ width: "45%", height: 14 }} />
              </div>
            ) : apps.length === 0 ? (
              <div className="das-empty">
                <div className="das-empty-icon">
                  <FolderPlus size={20} />
                </div>
                <div className="das-empty-title">暂无便携应用</div>
                <div className="das-empty-desc">
                  添加免安装 .exe 程序，使其出现在默认应用候选列表中。
                </div>
                <div style={{ marginTop: 8 }}>
                  <Button variant="soft" size="sm" onClick={() => setDialogOpen(true)}>
                    选择本地 .exe
                  </Button>
                </div>
              </div>
            ) : (
              apps.map((app) => (
                <div key={app.prog_id} className="das-list-row das-grid-portable">
                  <div className="das-app-info">
                    <span className="das-app-name">{app.display_name}</span>
                    <span className="das-app-sub das-mono">{app.prog_id}</span>
                  </div>
                  <span
                    className="das-mono"
                    style={{
                      color: "var(--text-secondary)",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                    title={app.exe_path}
                  >
                    {app.exe_path}
                  </span>
                  <div className="das-row-ops" style={{ minWidth: 68 }}>
                    <ConfirmPopover
                      message={`移除「${app.display_name}」的注册记录？`}
                      confirmLabel="移除"
                      onConfirm={() => handleUnregister(app)}
                    >
                      <Button size="sm" variant="ghost" icon={<Trash2 size={13} />}>
                        移除
                      </Button>
                    </ConfirmPopover>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <Modal
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title="添加便携应用"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialogOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={submitting} onClick={handleRegister}>
              添加
            </Button>
          </>
        }
      >
        <div className="das-field">
          <label className="das-field-label" htmlFor="das-exe">
            可执行文件 (.exe)
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              id="das-exe"
              className="das-input"
              value={exePath}
              onChange={(e) => setExePath(e.target.value)}
              placeholder="D:\Tools\SumatraPDF\SumatraPDF.exe"
              style={{ flex: 1 }}
            />
            <Button variant="secondary" icon={<FolderOpen size={14} />} onClick={handleBrowseExe}>
              浏览
            </Button>
          </div>
        </div>

        <div className="das-field">
          <label className="das-field-label" htmlFor="das-app-name">
            显示名称
          </label>
          <input
            id="das-app-name"
            className="das-input"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="SumatraPDF"
          />
        </div>

        <div className="das-field">
          <label className="das-field-label" htmlFor="das-app-exts">
            关联扩展名
          </label>
          <input
            id="das-app-exts"
            className="das-input"
            value={extText}
            onChange={(e) => setExtText(e.target.value)}
            placeholder=".pdf, .epub"
          />
        </div>

        <div className="das-field">
          <label className="das-field-label" htmlFor="das-app-args">
            启动参数
          </label>
          <input
            id="das-app-args"
            className="das-input das-mono"
            value={argsTemplate}
            onChange={(e) => setArgsTemplate(e.target.value)}
            placeholder='"%1"'
          />
        </div>
      </Modal>
    </>
  );
}
