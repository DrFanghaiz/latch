const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * Translates backend update error codes and standard check/install error strings into
 * clean Chinese/English UI copy so English mode never leaks raw Chinese backend errors.
 */
export function localizeUpdateError(
  errorCode: string | null | undefined,
  rawMessage: string | null | undefined,
  tr: (zh: string, en: string) => string
): string {
  const msg = (rawMessage ?? "").trim();

  switch (errorCode) {
    case "cancelled":
      return tr("已取消下载", "Download cancelled");
    case "browser_preview":
      return tr(
        "浏览器预览模式不会真实安装更新",
        "Browser preview does not install real updates."
      );
    case "dir_not_writable":
      return tr(
        "当前程序目录没有写入权限，请手动下载替换",
        "The app folder is not writable. Download and replace manually."
      );
    case "checksum_mismatch":
      return tr(
        "下载文件的 SHA-256 校验不匹配，已删除该文件，请重试或前往发布页手动下载",
        "SHA-256 verification failed and the file was removed. Retry or download manually from Releases."
      );
    case "checksum_mismatch_cleanup_failed":
      return tr(
        msg || "下载文件的 SHA-256 校验不匹配，已中止安装，但自动清理临时文件失败，请手动删除后重试",
        "SHA-256 verification failed and installation was aborted, but automatic cleanup of the temporary file failed. Remove it manually and retry."
      );
    case "install_launch_failed":
      return tr(
        msg || "无法启动更新安装程序，请前往发布页手动下载",
        "Could not launch the updater. Download manually from Releases."
      );
    case "download_failed":
      return tr(
        msg || "下载更新包失败，请检查网络后重试",
        "Download failed. Check your connection and try again."
      );
    default:
      break;
  }

  if (!msg) {
    return tr("更新操作未完成，请稍后重试", "Update failed. Please try again later.");
  }
  if (msg.includes("已取消")) return tr("已取消下载", "Download cancelled");
  if (msg.includes("浏览器预览模式")) {
    return tr("浏览器预览模式不会真实安装更新", "Browser preview does not install real updates.");
  }
  if (msg.includes("SHA-256")) {
    if (msg.includes("自动清理临时文件失败")) {
      return tr(
        msg,
        "SHA-256 verification failed and installation was aborted, but automatic cleanup of the temporary file failed. Remove it manually and retry."
      );
    }
    return tr(
      msg,
      "SHA-256 verification failed or checksum is missing. Download manually from Releases."
    );
  }
  if (msg.includes("频率受限") || /\bHTTP\s*403\b/i.test(msg)) {
    return tr("GitHub 接口请求频率受限，请稍后再试", "GitHub API rate limit reached. Try again later.");
  }
  if (msg.includes("暂未发布")) {
    return tr("暂未发布公开版本", "No public release is published yet.");
  }
  if (msg.includes("正在检查更新")) {
    return tr("正在检查更新，请稍候", "Already checking for updates.");
  }
  if (msg.includes("已有更新正在下载")) {
    return tr("已有更新正在下载，请稍候", "An update download is already in progress.");
  }
  if (msg.includes("写入权限")) {
    return tr(msg, "The app folder is not writable. Download and replace manually.");
  }
  if (msg.includes("MSI")) {
    return tr(msg, "MSI installations must be updated manually from Releases.");
  }
  if (msg.includes("请先点击")) {
    return tr(msg, "Check for updates first to fetch the latest release details.");
  }
  if (msg.includes("已是最新版本")) {
    return tr(msg, "Already on the latest version.");
  }
  if (msg.includes("仅允许打开") || msg.includes("仅支持打开")) {
    return tr(msg, "Only official Latch GitHub Releases URLs can be opened.");
  }
  if (msg.includes("无效的发布页链接")) {
    return tr(msg, "Invalid release page URL.");
  }
  if (msg.includes("无法打开下载页") || msg.includes("无法打开浏览器") || msg.includes("无法打开发布页")) {
    const codeMatch = msg.match(/错误代码\s*(-?\d+)/);
    return tr(
      msg,
      codeMatch
        ? `Could not open the release page (error code ${codeMatch[1]}).`
        : "Could not launch the system browser to open Releases."
    );
  }

  // In Chinese mode show original detail; in English mode avoid leaking raw Chinese strings.
  const isZh = tr("zh", "en") === "zh";
  if (isZh || !CJK_RE.test(msg)) {
    return msg;
  }
  return "Could not complete update request. Open Releases to download manually.";
}
