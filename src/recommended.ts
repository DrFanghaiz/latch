import type { AssocProfile, AssocSummary, CategoryAppOption } from "./types";

export type PresetKey = "office" | "developer" | "media";

export interface PresetTemplate {
  key: PresetKey;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  rules: { targets: string[]; handlers: string[] }[];
}

function makeRules(pairs: [string, string][]) {
  return pairs.map(([formats, apps]) => ({
    targets: formats.split(" "),
    handlers: apps.split(" "),
  }));
}

// Match registered executable / UWP family directly so third-party suites cannot hijack via shared classes.
export const PRESET_TEMPLATES: Record<PresetKey, PresetTemplate> = {
  office: {
    key: "office",
    name: "日常办公",
    nameEn: "Daily Office",
    description: "Word / Excel / PowerPoint、PDF 与系统看图",
    descriptionEn: "Word / Excel / PowerPoint, PDF and Photos",
    rules: makeRules([
      [".doc .docx .rtf", "winword.exe soffice.exe swriter.exe wps.exe"],
      [".xls .xlsx .csv", "excel.exe scalc.exe soffice.exe et.exe wps.exe"],
      [".ppt .pptx", "powerpnt.exe simpress.exe soffice.exe wpp.exe wps.exe"],
      [".pdf", "acrobat.exe acrord32.exe sumatrapdf.exe foxitpdfreader.exe msedge.exe"],
      [".txt", "notepad.exe uwp:microsoft.windowsnotepad_8wekyb3d8bbwe notepad++.exe"],
      [".md", "typora.exe code.exe cursor.exe"],
      [".png .jpg .jpeg .webp .gif .bmp .heic .tif .tiff", "uwp:microsoft.windows.photos_8wekyb3d8bbwe i_view64.exe xnviewmp.exe"],
      [".mp4 .mkv .avi .mov .wmv .flv .webm .m2ts .m4v", "potplayermini64.exe potplayermini.exe vlc.exe mpv.exe uwp:microsoft.zunemusic_8wekyb3d8bbwe"],
      [".mp3 .flac .wav .aac .ogg .m4a .wma .opus", "foobar2000.exe musicbee.exe uwp:microsoft.zunemusic_8wekyb3d8bbwe vlc.exe potplayermini64.exe"],
      [".zip .rar .7z .tar .gz .bz2 .xz", "7zfm.exe winrar.exe bandizip.exe explorer.exe"],
    ]),
  },
  developer: {
    key: "developer",
    name: "开发者极简",
    nameEn: "Developer",
    description: "代码与配置交给编辑器，搭配轻量看图与解压",
    descriptionEn: "Code and config editors with lightweight image and archive tools",
    rules: makeRules([
      [".json .yaml .yml .toml .xml .ini .log .js .ts .py .rs .c .cpp .h .java .go .sh .ps1 .sql .css", "code.exe cursor.exe notepad++.exe sublime_text.exe notepad.exe uwp:microsoft.windowsnotepad_8wekyb3d8bbwe"],
      [".md .txt", "code.exe cursor.exe typora.exe notepad++.exe notepad.exe uwp:microsoft.windowsnotepad_8wekyb3d8bbwe"],
      [".pdf", "sumatrapdf.exe msedge.exe acrobat.exe acrord32.exe foxitpdfreader.exe"],
      [".png .jpg .jpeg .webp .svg .gif", "uwp:microsoft.windows.photos_8wekyb3d8bbwe i_view64.exe xnviewmp.exe"],
      [".zip .rar .7z .tar .gz .bz2 .xz", "7zfm.exe bandizip.exe winrar.exe explorer.exe"],
    ]),
  },
  media: {
    key: "media",
    name: "影音与阅读",
    nameEn: "Media & Reading",
    description: "本地影音播放器、看图与 PDF / EPUB 阅读",
    descriptionEn: "Local media players, image viewer and PDF / EPUB reader",
    rules: makeRules([
      [".mp4 .mkv .avi .mov .wmv .flv .webm .m2ts .m4v", "potplayermini64.exe potplayermini.exe mpv.exe vlc.exe uwp:microsoft.zunemusic_8wekyb3d8bbwe"],
      [".mp3 .flac .wav .aac .ogg .m4a .wma .opus", "foobar2000.exe musicbee.exe potplayermini64.exe vlc.exe uwp:microsoft.zunemusic_8wekyb3d8bbwe"],
      [".png .jpg .jpeg .webp .gif .bmp .heic .tif .tiff .psd", "xnviewmp.exe i_view64.exe uwp:microsoft.windows.photos_8wekyb3d8bbwe"],
      [".pdf .epub", "sumatrapdf.exe acrobat.exe acrord32.exe foxitpdfreader.exe msedge.exe"],
      [".zip .rar .7z", "7zfm.exe bandizip.exe winrar.exe"],
    ]),
  },
};

export const PRESET_LIST: PresetTemplate[] = [
  PRESET_TEMPLATES.office,
  PRESET_TEMPLATES.developer,
  PRESET_TEMPLATES.media,
];

export const allRecommendedTargets: string[] = Array.from(
  new Set(PRESET_LIST.flatMap((tpl) => tpl.rules.flatMap((r) => r.targets)))
);

export const recommendedTargets = PRESET_TEMPLATES.office.rules.flatMap((p) => p.targets);

export function recommendForPreset(apps: CategoryAppOption[], presetKey: PresetKey = "office") {
  const tpl = PRESET_TEMPLATES[presetKey];
  const groups = new Map<CategoryAppOption, string[]>();
  for (const { targets, handlers } of tpl.rules) {
    for (const target of targets) {
      for (const handler of handlers) {
        const app = apps.find(
          (a) =>
            a.target_prog_ids[target] &&
            (a.executable?.split(/[\\/]/).pop()?.toLowerCase() ?? a.app_key) === handler
        );
        if (!app) continue;
        const group = groups.get(app) ?? [];
        if (!group.includes(target)) group.push(target);
        groups.set(app, group);
        break;
      }
    }
  }
  return Array.from(groups, ([app, targets]) => ({ app, targets }));
}

export function recommend(apps: CategoryAppOption[]) {
  return recommendForPreset(apps, "office");
}

export function checkDefaultApps(associations: AssocSummary[], apps: CategoryAppOption[]) {
  // Daily Office has priority where the three presets overlap.
  const suggestions = new Map<string, CategoryAppOption>();
  for (const { key } of PRESET_LIST) {
    for (const { app, targets } of recommendForPreset(apps, key)) {
      for (const t of targets) if (!suggestions.has(t)) suggestions.set(t, app);
    }
  }

  const groups = new Map<string, {
    key: string;
    targets: string[];
    options: CategoryAppOption[];
    suggested?: CategoryAppOption;
    current?: CategoryAppOption;
    missingName?: string;
    differs: boolean;
  }>();
  const unavailable: string[] = [];
  for (const row of associations) {
    const { target, category } = row;
    const options = apps.filter((app) => app.target_prog_ids[target]);
    if (!options.length && !row.executable_missing) {
      unavailable.push(target);
      continue;
    }
    const suggested = suggestions.get(target);
    // The candidate query includes the live default, even if the main list still shows an old one.
    const current = options.find((app) => app.already_current_targets.includes(target));
    const missingName = !current && row.executable_missing
      ? row.display_name || row.effective_prog_id || row.executable || undefined
      : undefined;
    // Share a picker only if all formats have exactly the same compatible apps.
    const key = JSON.stringify([
      category, current?.app_key, suggested?.app_key, missingName,
      options.map((app) => app.app_key).sort(),
    ]);
    const group = groups.get(key);
    if (group) group.targets.push(target);
    else groups.set(key, {
      key, targets: [target], options, current, suggested, missingName,
      differs: Boolean(suggested && suggested !== current),
    });
  }
  return {
    groups: Array.from(groups.values()).sort((a, b) =>
      Number(!!b.missingName) - Number(!!a.missingName) || Number(b.differs) - Number(a.differs)),
    unavailable,
  };
}

export function buildNotifyProfile(
  groups: ReturnType<typeof recommendForPreset>,
  prefix: PresetKey | "check",
  name: string,
  description: string
): AssocProfile {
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
    schema_version: 1,
    id: `${prefix}-${crypto.randomUUID()}`,
    name,
    description,
    created_at: now,
    updated_at: now,
    rules,
  };
}

export function buildPresetProfile(
  groups: ReturnType<typeof recommendForPreset>,
  presetKey: PresetKey,
  name: string,
  isEn = false
): AssocProfile {
  const tpl = PRESET_TEMPLATES[presetKey];
  return buildNotifyProfile(
    groups,
    presetKey,
    name,
    isEn
      ? `${tpl.descriptionEn}. Notify only when defaults differ.`
      : `${tpl.description}。默认应用与配置不同时仅提醒。`
  );
}

export function officeProfile(groups: ReturnType<typeof recommend>, name: string): AssocProfile {
  return buildPresetProfile(groups, "office", name);
}
