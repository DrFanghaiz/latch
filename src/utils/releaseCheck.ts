export const RELEASE_PAGE_URL = "https://github.com/DrFanghaiz/latch/releases/latest";
const RELEASE_API_URL = "https://api.github.com/repos/DrFanghaiz/latch/releases/latest";

export interface LatestReleaseInfo {
  version: string;
  tagName: string;
  htmlUrl: string;
  publishedAt: string | null;
}

function parseSemverParts(raw: string): [number, number, number] {
  const cleaned = raw.trim().replace(/^[vV]/, "").split("-")[0] ?? "";
  const [maj = "0", min = "0", pat = "0"] = cleaned.split(".");
  return [
    Number.parseInt(maj, 10) || 0,
    Number.parseInt(min, 10) || 0,
    Number.parseInt(pat, 10) || 0,
  ];
}

/**
 * Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/**
 * Read-only manual release check. Never called automatically at startup.
 */
export async function fetchLatestRelease(timeoutMs = 8000): Promise<LatestReleaseInfo> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(RELEASE_API_URL, {
      method: "GET",
      headers: { Accept: "application/vnd.github+json" },
      signal: ctrl.signal,
    });
    if (res.status === 404) {
      throw new Error("暂未发布公开版本");
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      published_at?: string;
    };
    const tag = (data.tag_name ?? "").trim();
    if (!tag) {
      throw new Error("响应中缺少版本标签");
    }
    const htmlUrl =
      typeof data.html_url === "string" &&
      data.html_url.startsWith("https://github.com/DrFanghaiz/latch/releases")
        ? data.html_url
        : RELEASE_PAGE_URL;
    return {
      version: tag.replace(/^[vV]/, ""),
      tagName: tag,
      htmlUrl,
      publishedAt: data.published_at ?? null,
    };
  } finally {
    window.clearTimeout(timer);
  }
}
