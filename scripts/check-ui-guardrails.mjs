#!/usr/bin/env node
/**
 * Latch UI & Packaging Automated Guardrails
 *
 * Encodes historical bug root-causes into repeatable zero-dependency checks:
 * 1. WCAG AA sRGB contrast (>= 4.5:1) for light & dark semantic pairs in theme.css
 * 2. Dark mode segmented-control elevation (thumb luminance > track luminance)
 * 3. Opaque popover surface (--bg-elevated must be solid hex, never translucent rgba)
 * 4. Standard CJK-safe font weights (no `font-weight: 550`)
 * 5. Plain-Chinese user copy (no internal jargon leaking into active UI components)
 * 6. Packaging integrity (`custom-protocol` in src-tauri/Cargo.toml & `build:exe` script)
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const errors = [];

function fail(msg) {
  errors.push(msg);
}

function readUtf8(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function hexToLum(hex) {
  const h = hex.replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  );
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(fgHex, bgHex) {
  const l1 = hexToLum(fgHex);
  const l2 = hexToLum(bgHex);
  if (l1 === null || l2 === null) return null;
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function parseBlockVars(css, blockRegex) {
  const match = css.match(blockRegex);
  if (!match) return {};
  const vars = {};
  for (const m of match[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[m[1]] = m[2].trim();
  }
  return vars;
}

// ---------------------------------------------------------------------------
// 1–4. CSS Token, Contrast, Dark Elevation & Font-Weight Guardrails
// ---------------------------------------------------------------------------
const themeCss = readUtf8("src/styles/theme.css");
const lightVars = parseBlockVars(
  themeCss,
  /:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/
);
const darkVars = parseBlockVars(
  themeCss,
  /\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/
);

const contrastChecks = [
  ["light", "--text-primary", "--bg-canvas"],
  ["light", "--text-primary", "--bg-surface"],
  ["light", "--text-secondary", "--bg-canvas"],
  ["light", "--text-muted", "--bg-canvas"],
  ["light", "--text-muted", "--bg-subtle"],
  ["light", "--text-on-accent", "--accent"],
  ["light", "--accent-text", "--accent-soft"],
  ["light", "--accent-text", "--accent-surface"],
  ["light", "--danger", "--bg-surface"],
  ["light", "--danger", "--danger-bg"],
  ["light", "--ok", "--ok-bg"],
  ["light", "--warn", "--warn-bg"],
  ["dark", "--text-primary", "--bg-canvas"],
  ["dark", "--text-primary", "--bg-surface"],
  ["dark", "--text-secondary", "--bg-surface"],
  ["dark", "--text-muted", "--bg-surface"],
  ["dark", "--text-muted", "--bg-subtle"],
  ["dark", "--text-on-accent", "--accent"],
  ["dark", "--accent-text", "--accent-soft"],
  ["dark", "--accent-text", "--accent-surface"],
  ["dark", "--danger", "--bg-surface"],
  ["dark", "--ok", "--ok-bg"],
  ["dark", "--warn", "--warn-bg"],
  ["dark", "--text-primary", "--seg-thumb"],
  ["dark", "--text-secondary", "--seg-track"],
];

for (const [mode, fgKey, bgKey] of contrastChecks) {
  const vars = mode === "light" ? lightVars : darkVars;
  const fg = vars[fgKey];
  const bg = vars[bgKey];
  if (!fg || !bg) {
    fail(`[theme.css:${mode}] Missing CSS token for contrast check: ${fgKey} / ${bgKey}`);
    continue;
  }
  const cr = contrastRatio(fg, bg);
  if (cr === null) {
    fail(`[theme.css:${mode}] Non-hex token in contrast check: ${fgKey}=${fg}, ${bgKey}=${bg}`);
  } else if (cr < 4.5) {
    fail(
      `[WCAG AA FAIL] ${mode} ${fgKey} (${fg}) on ${bgKey} (${bg}) = ${cr.toFixed(2)}:1 (< 4.5:1)`
    );
  }
}

// Dark segmented thumb must be lighter than its recessed track
const darkTrackLum = hexToLum(darkVars["--seg-track"] ?? "");
const darkThumbLum = hexToLum(darkVars["--seg-thumb"] ?? "");
if (darkTrackLum === null || darkThumbLum === null) {
  fail("[theme.css:dark] --seg-track and --seg-thumb must be solid hex colors");
} else if (darkThumbLum <= darkTrackLum) {
  fail(
    `[Dark Elevation FAIL] --seg-thumb (${darkVars["--seg-thumb"]}) must be lighter than --seg-track (${darkVars["--seg-track"]})`
  );
}

// Popover elevated surfaces must be solid opaque hex (no rgba ghost bleed-through)
for (const [mode, vars] of [
  ["light", lightVars],
  ["dark", darkVars],
]) {
  const val = vars["--bg-elevated"] ?? "";
  if (!/^#[0-9a-fA-F]{6}$/.test(val)) {
    fail(
      `[Opaque Popover FAIL] ${mode} --bg-elevated (${val}) must be a solid 6-digit hex color to prevent bleed-through`
    );
  }
}

// No non-standard font-weight: 550 (breaks Windows CJK vs Latin optical weight parity)
if (/font-weight\s*:\s*550\b/.test(themeCss)) {
  fail("[Typography FAIL] Avoid non-standard `font-weight: 550` in theme.css; use 400, 500, or 600");
}

// Scrollable column sheets must prevent flex children from being vertically squashed/clipped
if (!/\.das-sheet-body\s*>\s*\*\s*\{[\s\S]*?flex-shrink\s*:\s*0\s*;/.test(themeCss)) {
  fail("[Sheet Layout FAIL] `.das-sheet-body > *` must set `flex-shrink: 0;` to prevent vertical card clipping");
}

// ---------------------------------------------------------------------------
// 5. Plain-Chinese Copy Guardrail (Zero Internal Jargon in Active UI)
// ---------------------------------------------------------------------------
const bannedCopy = [
  { term: "锁扣", reason: "改用「我的配置 / 防篡改保护」等大白话" },
  { term: "脱扣", reason: "改用「默认应用被修改 / 已修改」" },
  { term: "扣回", reason: "改用「恢复 / 一键恢复」" },
  { term: "WebView2", reason: "避免向用户暴露底层引擎术语" },
  { term: "RegNotifyChangeKeyValue", reason: "避免向用户暴露 Win32 API 名称" },
];

const uiFiles = ["src/App.tsx"];
const compDir = path.join(ROOT, "src/components");
for (const entry of fs.readdirSync(compDir)) {
  if (entry.endsWith(".tsx")) {
    uiFiles.push(`src/components/${entry}`);
  }
}

for (const rel of uiFiles) {
  const content = readUtf8(rel);
  // Strip single-line and block comments before checking user-facing copy
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  for (const { term, reason } of bannedCopy) {
    if (stripped.includes(term)) {
      fail(`[Copy Jargon FAIL] ${rel} contains banned term "${term}" (${reason})`);
    }
  }
}

// ---------------------------------------------------------------------------
// 6. Standalone Packaging & Version Parity Guardrail
// ---------------------------------------------------------------------------
const pkgJson = JSON.parse(readUtf8("package.json"));
if (!pkgJson.scripts?.["build:exe"]?.includes("tauri build")) {
  fail("[Packaging FAIL] package.json must define `build:exe` using `tauri build --no-bundle`");
}

const tauriCargo = readUtf8("src-tauri/Cargo.toml");
if (!tauriCargo.includes("custom-protocol")) {
  fail("[Packaging FAIL] src-tauri/Cargo.toml must retain `custom-protocol` feature for standalone exe");
}

const tauriConf = JSON.parse(readUtf8("src-tauri/tauri.conf.json"));
const cargoVerMatch = tauriCargo.match(/^version\s*=\s*"([^"]+)"/m);
const cargoVer = cargoVerMatch?.[1] ?? "";
if (pkgJson.version !== tauriConf.version || pkgJson.version !== cargoVer) {
  fail(
    `[Version Sync FAIL] Version mismatch across package.json (${pkgJson.version}), src-tauri/tauri.conf.json (${tauriConf.version}), and src-tauri/Cargo.toml (${cargoVer})`
  );
}

if (errors.length > 0) {
  console.error("Latch UI & packaging guardrail check FAILED:\n");
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `Latch UI & packaging guardrails PASSED (${contrastChecks.length} WCAG AA pairs, dark elevation, opaque popovers, CJK weights, ${uiFiles.length} plain-copy UI files, packaging & v${pkgJson.version} parity).`
);
