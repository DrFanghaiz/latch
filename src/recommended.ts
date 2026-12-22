import type { AssocProfile, CategoryAppOption } from "./types";

// Match the registered handler, never a document class that another suite can take over.
const preferences = [
  [".doc .docx .rtf", "winword.exe soffice.exe swriter.exe wps.exe"],
  [".xls .xlsx .csv", "excel.exe scalc.exe soffice.exe et.exe wps.exe"],
  [".ppt .pptx", "powerpnt.exe simpress.exe soffice.exe wpp.exe wps.exe"],
  [".pdf", "acrobat.exe acrord32.exe sumatrapdf.exe foxitpdfreader.exe msedge.exe"],
  [".txt", "notepad.exe uwp:microsoft.windowsnotepad_8wekyb3d8bbwe notepad++.exe"],
  [".md", "typora.exe code.exe"],
  [".png .jpg .jpeg .webp .gif .bmp .heic .tif .tiff", "uwp:microsoft.windows.photos_8wekyb3d8bbwe i_view64.exe xnviewmp.exe"],
  [".mp4 .mkv .avi .mov .wmv .flv .webm .m2ts .m4v", "potplayermini64.exe potplayermini.exe vlc.exe mpv.exe uwp:microsoft.zunemusic_8wekyb3d8bbwe"],
  [".mp3 .flac .wav .aac .ogg .m4a .wma .opus", "foobar2000.exe musicbee.exe uwp:microsoft.zunemusic_8wekyb3d8bbwe vlc.exe potplayermini64.exe"],
  [".zip .rar .7z .tar .gz .bz2 .xz", "7zfm.exe winrar.exe bandizip.exe explorer.exe"],
].map(([formats, apps]) => ({ targets: formats.split(" "), handlers: apps.split(" ") }));

export const recommendedTargets = preferences.flatMap((p) => p.targets);

export function recommend(apps: CategoryAppOption[]) {
  const groups = new Map<CategoryAppOption, string[]>();
  for (const { targets, handlers } of preferences) {
    for (const target of targets) {
      for (const handler of handlers) {
        const app = apps.find((a) => a.target_prog_ids[target] &&
          (a.executable?.split(/[\\/]/).pop()?.toLowerCase() ?? a.app_key) === handler);
        if (!app) continue;
        const group = groups.get(app) ?? [];
        group.push(target);
        groups.set(app, group);
        break;
      }
    }
  }
  return Array.from(groups, ([app, targets]) => ({ app, targets }));
}

export function officeProfile(groups: ReturnType<typeof recommend>, name: string): AssocProfile {
  const now = new Date().toISOString();
  const rules: AssocProfile["rules"] = {};
  for (const { app, targets } of groups) {
    for (const target of targets) {
      rules[target] = {
        prog_id: app.target_prog_ids[target],
        display_name: app.display_name,
        executable_hint: app.executable?.split(/[\\/]/).pop() ?? null,
        guard_mode: "notify",
      };
    }
  }
  return {
    schema_version: 1, id: `office-${crypto.randomUUID()}`, name,
    description: "按本机已注册的应用生成，默认仅提醒。",
    created_at: now, updated_at: now, rules,
  };
}
