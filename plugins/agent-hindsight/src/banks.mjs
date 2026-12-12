import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandHome } from "./paths.mjs";

/**
 * URL/filesystem-safe bank_id segment matching Hermes hindsight 1.2.4 `_sanitize_bank_segment`:
 * runs outside `[A-Za-z0-9_-]` (Unicode letters/digits + `_` + `-`) become one dash;
 * leading/trailing `-` and `_` are stripped.
 */
export function sanitizeBankSegment(value) {
  if (value === null || value === undefined || value === "") {
    return "";
  }
  return String(value)
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
}

/**
 * Render a bank_id template (`{profile}`, `{project}`, `{workspace}`, `{platform}`, `{user}`, `{session}`),
 * collapsing repeated `-`/`_` left by empty placeholders and stripping leading/trailing separators.
 * Matches Hermes hindsight 1.2.4 `_resolve_bank_id_template`.
 */
export function renderBankIdTemplate(template, fallback, placeholders = {}) {
  const tpl = typeof template === "string" ? template.trim() : "";
  if (!tpl) {
    return fallback;
  }

  let invalid = false;
  const rendered = tpl.replace(/\{([^{}]+)\}/g, (_match, key) => {
    if (!Object.prototype.hasOwnProperty.call(placeholders, key)) {
      invalid = true;
      return "";
    }
    return sanitizeBankSegment(placeholders[key]);
  });

  if (invalid || rendered.includes("{") || rendered.includes("}")) {
    return fallback;
  }

  const collapsed = rendered
    .replace(/([-_])\1+/g, "$1")
    .replace(/^[-_]+|[-_]+$/g, "");
  return collapsed || fallback;
}

function safeRealpath(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

/**
 * Find the nearest folder at or above `startDir` containing `.git` (dir or worktree file).
 * Returns null outside a repository or for a repo rooted at homeDir or filesystem root.
 * Matches Hermes hindsight 1.2.4 `_repository_root`.
 */
export function findRepositoryRoot(startDir, options = {}) {
  if (!startDir || typeof startDir !== "string" || !startDir.trim()) {
    return null;
  }
  const homeDir = safeRealpath(options.homeDir ?? os.homedir());
  let current = safeRealpath(startDir.trim());
  try {
    if (fs.existsSync(current) && !fs.statSync(current).isDirectory()) {
      current = path.dirname(current);
    }
  } catch {
    // Keep resolved path as-is.
  }

  while (true) {
    const fsRoot = path.parse(current).root;
    if (current === homeDir || current === fsRoot) {
      return null;
    }
    if (fs.existsSync(path.join(current, ".git"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/**
 * Resolve the main repository basename behind `repoRoot`, mapping linked git worktrees
 * via `.git` -> `gitdir:` -> `commondir` so every worktree shares one project name.
 * Matches Hermes hindsight 1.2.4 `_main_repository` + `_project_name`.
 */
export function resolveMainRepositoryName(repoRoot) {
  if (!repoRoot) {
    return "";
  }
  const gitMarker = path.join(repoRoot, ".git");
  try {
    const st = fs.lstatSync(gitMarker);
    if (st.isFile()) {
      const content = fs.readFileSync(gitMarker, "utf8").trim();
      if (content.startsWith("gitdir:")) {
        const rawGitDir = content.slice("gitdir:".length).trim();
        const gitDir = safeRealpath(path.resolve(repoRoot, rawGitDir));
        const commonDirFile = path.join(gitDir, "commondir");
        if (fs.existsSync(commonDirFile)) {
          const rawCommon = fs.readFileSync(commonDirFile, "utf8").trim();
          if (rawCommon) {
            const commonDir = safeRealpath(path.resolve(gitDir, rawCommon));
            if (path.basename(commonDir) === ".git") {
              return path.basename(path.dirname(commonDir));
            }
            return path.basename(commonDir).replace(/\.git$/i, "");
          }
        }
      }
    }
  } catch {
    // Fall back to repoRoot basename on unreadable .git marker.
  }
  return path.basename(repoRoot);
}

/**
 * Resolve the active project name from hook payload (`cwd` and `workspacePaths`) or a directory string.
 * Checks `cwd` first, then `workspacePaths` in order, returning the first git repository's main name.
 */
export function resolveProjectName(payloadOrDir, options = {}) {
  const candidates = [];
  if (typeof payloadOrDir === "string") {
    if (payloadOrDir.trim()) candidates.push(payloadOrDir.trim());
  } else if (payloadOrDir && typeof payloadOrDir === "object") {
    if (typeof payloadOrDir.cwd === "string" && payloadOrDir.cwd.trim()) {
      candidates.push(payloadOrDir.cwd.trim());
    }
    if (Array.isArray(payloadOrDir.workspacePaths)) {
      for (const ws of payloadOrDir.workspacePaths) {
        if (typeof ws === "string" && ws.trim()) {
          candidates.push(ws.trim());
        }
      }
    }
  }

  for (const dir of candidates) {
    const repoRoot = findRepositoryRoot(dir, options);
    if (repoRoot) {
      return resolveMainRepositoryName(repoRoot);
    }
  }
  return "";
}

/**
 * Resolve both the starting directory and nearest git repository root from hook payload or path.
 */
export function resolveRepoContext(payloadOrDir, options = {}) {
  const candidates = [];
  if (typeof payloadOrDir === "string") {
    if (payloadOrDir.trim()) candidates.push(payloadOrDir.trim());
  } else if (payloadOrDir && typeof payloadOrDir === "object") {
    if (typeof payloadOrDir.cwd === "string" && payloadOrDir.cwd.trim()) {
      candidates.push(payloadOrDir.cwd.trim());
    }
    if (Array.isArray(payloadOrDir.workspacePaths)) {
      for (const ws of payloadOrDir.workspacePaths) {
        if (typeof ws === "string" && ws.trim()) {
          candidates.push(ws.trim());
        }
      }
    }
  }

  for (const dir of candidates) {
    const repoRoot = findRepositoryRoot(dir, options);
    if (repoRoot) {
      return {
        startDir: safeRealpath(dir),
        repoRoot,
        project: resolveMainRepositoryName(repoRoot),
      };
    }
  }
  return {
    startDir: candidates[0] ? safeRealpath(candidates[0]) : "",
    repoRoot: null,
    project: "",
  };
}

/**
 * Minimal zero-dependency TOML parser reading only top-level `bank_id = "..."` / `'...'`.
 * Stops at the first `[section]` header so table-scoped keys cannot spoof top-level `bank_id`.
 */
export function parseBankIdFromToml(text) {
  if (typeof text !== "string") {
    return null;
  }
  const normalized = text.replace(/^\uFEFF/, "");
  if (!normalized.trim()) {
    return null;
  }
  for (const rawLine of normalized.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("[")) {
      break;
    }
    const m = line.match(/^bank_id\s*=\s*(.+)$/);
    if (!m) {
      continue;
    }
    const rhs = m[1].trim();
    let val = "";
    if (rhs.startsWith('"')) {
      const dq = rhs.match(/^"((?:[^"\\]|\\.)*)"(?:\s*(?:#.*)?)$/);
      if (!dq) return null;
      val = dq[1].replace(/\\(["\\])/g, "$1");
    } else if (rhs.startsWith("'")) {
      const sq = rhs.match(/^'([^']*)'(?:\s*(?:#.*)?)$/);
      if (!sq) return null;
      val = sq[1];
    } else {
      return null;
    }
    return val.trim() || null;
  }
  return null;
}

function isSubpathOrEqual(childPath, parentPath) {
  const rel = path.relative(parentPath, childPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Discover `bank_id` from the nearest `.hindsight/config.toml` inside a trusted repository.
 * Mirrors Hermes hindsight 1.2.4 `_discover_cwd_bank_id`:
 * - Only absolute entries in `trustedDirs` are accepted.
 * - Trust is evaluated on `repoRoot` physically (a linked worktree is judged by its own path).
 * - Walks upward from `startDir` up to `repoRoot` and never above it.
 */
export function discoverTrustedRepoBankId(startDir, repoRoot, trustedDirs = [], options = {}) {
  if (!repoRoot || !Array.isArray(trustedDirs) || trustedDirs.length === 0) {
    return null;
  }
  const homeDir = options.homeDir ?? os.homedir();
  const realRoot = safeRealpath(repoRoot);
  const trustedResolved = [];
  for (const rawEntry of trustedDirs) {
    const expanded = expandHome(String(rawEntry || "").trim(), homeDir);
    if (expanded && path.isAbsolute(expanded)) {
      trustedResolved.push(safeRealpath(expanded));
    }
  }
  if (trustedResolved.length === 0) {
    return null;
  }
  if (!trustedResolved.some((t) => isSubpathOrEqual(realRoot, t))) {
    return null;
  }

  let current = safeRealpath(startDir || realRoot);
  try {
    if (fs.existsSync(current) && !fs.statSync(current).isDirectory()) {
      current = path.dirname(current);
    }
  } catch {
    // Keep resolved path.
  }
  if (!isSubpathOrEqual(current, realRoot)) {
    current = realRoot;
  }

  while (true) {
    const candidate = path.join(current, ".hindsight", "config.toml");
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const bank = parseBankIdFromToml(fs.readFileSync(candidate, "utf8"));
        if (bank) {
          return bank;
        }
      }
    } catch {
      // Unreadable file -> continue walking up.
    }
    if (current === realRoot) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

export function parseBooleanSetting(value, defaultValue) {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  const s = String(value).trim().toLowerCase();
  if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
  if (s === "false" || s === "0" || s === "no" || s === "off") return false;
  return defaultValue;
}

export function parseIntSetting(value, defaultValue, { min = 0 } = {}) {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }
  const n = typeof value === "number" ? value : Number.parseInt(String(value).trim(), 10);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min) {
    return defaultValue;
  }
  return n;
}

/**
 * Normalize a string list (JSON array, JS array, or comma-separated string).
 */
export function normalizeStringList(value) {
  if (!value) {
    return [];
  }
  let items = [];
  if (Array.isArray(value)) {
    items = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return [];
    }
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          items = parsed;
        }
      } catch {
        items = trimmed.split(",");
      }
    } else {
      items = trimmed.split(",");
    }
  }

  const out = [];
  const seen = new Set();
  for (const raw of items) {
    const s = String(raw ?? "").trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

const OBSERVATION_SCOPE_KEYWORDS = new Set([
  "per_tag",
  "combined",
  "all_combinations",
  "shared",
]);

/**
 * Normalize `observationScopes` to a keyword string (`"shared"`, `"combined"`, `"per_tag"`,
 * `"all_combinations"`), a `string[][]` scope list, or `null`.
 * Matches Hermes hindsight 1.2.4 `_normalize_observation_scopes`.
 */
export function normalizeObservationScopes(value) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (OBSERVATION_SCOPE_KEYWORDS.has(trimmed)) {
      return trimmed;
    }
    if (trimmed.startsWith("[")) {
      try {
        return normalizeObservationScopes(JSON.parse(trimmed));
      } catch {
        return null;
      }
    }
    return null;
  }
  if (!Array.isArray(value)) {
    return null;
  }
  if (value.length === 0) {
    return null;
  }
  const nested = value.every((entry) => typeof entry === "string") ? [value] : value;
  const scopes = nested
    .map((entry) => {
      if (Array.isArray(entry)) {
        return entry.map((tag) => String(tag ?? "").trim()).filter(Boolean);
      }
      if (typeof entry === "string" && entry.trim()) {
        return [entry.trim()];
      }
      return [];
    })
    .filter((s) => s.length > 0);
  return scopes.length > 0 ? scopes : null;
}

/**
 * Normalize `recallMinScores` to `{ [stage]: finiteNumber }` or `null`.
 * Matches Hermes hindsight 1.2.4 `_normalize_min_scores`.
 */
export function normalizeMinScores(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  let obj = value;
  if (typeof value === "string") {
    try {
      obj = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return null;
  }
  const floors = {};
  for (const [name, raw] of Object.entries(obj)) {
    if (typeof raw === "boolean" || typeof raw !== "number" || !Number.isFinite(raw)) {
      continue;
    }
    const key = String(name).trim();
    if (key) {
      floors[key] = raw;
    }
  }
  return Object.keys(floors).length > 0 ? floors : null;
}

/**
 * Client-side per-result score floor verification matching Hermes hindsight 1.2.4 `_clears_min_scores`.
 * Because Hindsight fuses 4 arms, a `semantic`/`keyword` floor only prunes its own SQL arm server-side;
 * rejecting results missing the floored stage lets `{"semantic": 0.70}` abstain cleanly on off-topic queries.
 * Results carrying no `scores` object at all (older servers) are kept.
 */
export function clearsMinScores(result, floors) {
  if (!floors || typeof floors !== "object") {
    return true;
  }
  const entries = Object.entries(floors);
  if (entries.length === 0) {
    return true;
  }
  const scores = result && typeof result === "object" ? result.scores : null;
  if (scores === null || scores === undefined || typeof scores !== "object") {
    return true;
  }
  return entries.every(([stage, floor]) => {
    const val = scores[stage];
    return typeof val === "number" && Number.isFinite(val) && val >= floor;
  });
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const HAS_TZ_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Convert a server timestamp (ISO 8601 UTC string or Date) to `YYYY-MM-DD` in local timezone
 * (or explicit IANA `timeZone`). Naive timestamps are treated as UTC (matching Hermes 2.0.0 `_local_date`).
 * Returns `""` on empty or unparseable values.
 */
export function formatLocalDate(value, timeZone) {
  let parsed = null;
  if (value instanceof Date) {
    parsed = value;
  } else if (typeof value === "string" && value.trim()) {
    const raw = value.trim();
    if (DATE_ONLY_RE.test(raw)) {
      return raw;
    }
    const iso = HAS_TZ_RE.test(raw) ? raw : `${raw.replace(" ", "T")}Z`;
    parsed = new Date(iso);
  } else {
    return "";
  }
  if (!(parsed instanceof Date) || Number.isNaN(parsed.getTime())) {
    return "";
  }
  try {
    const opts = { year: "numeric", month: "2-digit", day: "2-digit" };
    if (timeZone) {
      opts.timeZone = timeZone;
    }
    return new Intl.DateTimeFormat("en-CA", opts).format(parsed);
  } catch {
    return parsed.toISOString().slice(0, 10);
  }
}

/**
 * Format one recalled memory with optional `mentioned` and `occurred` dates
 * matching Hermes hindsight 2.0.0 `_format_memory`.
 */
export function formatMemoryLine(result, options = {}) {
  const text = typeof result?.text === "string" ? result.text.trim() : "";
  if (!text) {
    return "";
  }
  const tz = options.timeZone;
  const mentioned = formatLocalDate(result.mentioned_at, tz);
  const start = formatLocalDate(result.occurred_start, tz);
  const end = formatLocalDate(result.occurred_end, tz);
  let occurred = "";
  if (start && end) {
    occurred = start === end ? ` [occurred: ${start}]` : ` [occurred: ${start} → ${end}]`;
  } else if (start) {
    occurred = ` [occurred from: ${start}]`;
  } else if (end) {
    occurred = ` [occurred until: ${end}]`;
  }
  return `${text}${mentioned ? ` (mentioned: ${mentioned})` : ""}${occurred}`;
}

/**
 * Parse `recallQueryStripPatterns` (array, JSON array string, or newline-separated patterns —
 * never comma-split since commas are regex syntax) into compiled `RegExp[]` + raw strings + warnings.
 * Matches Hermes hindsight 2.0.0 `_compile_line_patterns`.
 */
export function compileLinePatterns(value) {
  let rawList = [];
  if (Array.isArray(value)) {
    rawList = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) {
      let parsed = null;
      if (trimmed.startsWith("[")) {
        try {
          const maybe = JSON.parse(trimmed);
          if (Array.isArray(maybe)) {
            parsed = maybe;
          }
        } catch {
          // Fall back to newline-separated patterns.
        }
      }
      rawList = parsed ?? trimmed.split(/\r?\n/);
    }
  }

  const patterns = [];
  const rawPatterns = [];
  const warnings = [];
  for (const item of rawList) {
    const s = String(item ?? "").trim();
    if (!s) {
      continue;
    }
    try {
      patterns.push(new RegExp(s));
      rawPatterns.push(s);
    } catch (err) {
      warnings.push(`Ignoring invalid recallQueryStripPatterns entry "${s}": ${err.message}`);
    }
  }
  return { patterns, rawPatterns, warnings };
}

/**
 * Drop query lines matching any compiled pattern. If nothing remains, keep the original query
 * so an overly broad pattern degrades gracefully instead of disabling recall (Hermes #5639).
 */
export function stripQueryLines(query, patterns = []) {
  const raw = String(query ?? "");
  if (!Array.isArray(patterns) || patterns.length === 0) {
    return raw;
  }
  const kept = raw
    .split(/\r?\n/)
    .filter((line) => !patterns.some((p) => p.test(line)))
    .join("\n")
    .trim();
  return kept || raw;
}

/**
 * Parse `sessionContext` entries (`mental_model:<id>` or `page:<id>`, bare `<id>` -> `mental_model`)
 * in configured order, matching Hermes hindsight 2.0.0 `_parse_session_context`.
 */
export function parseSessionContext(value) {
  const entries = [];
  const warnings = [];
  for (const item of normalizeStringList(value)) {
    const idx = item.indexOf(":");
    let kind;
    let ref;
    if (idx >= 0) {
      kind = item.slice(0, idx).trim();
      ref = item.slice(idx + 1).trim();
    } else {
      kind = "mental_model";
      ref = item.trim();
    }
    if ((kind !== "mental_model" && kind !== "page") || !ref) {
      warnings.push(
        `Ignoring sessionContext entry "${item}": expected mental_model:<id> or page:<id>.`
      );
      continue;
    }
    entries.push({ kind, ref });
  }
  return { entries, warnings };
}

/**
 * Normalize a plain-object API pass-through map (`recallOptions`, `reflectOptions`, `retainOptions`),
 * dropping protected keys so pass-through can never weaken profile isolation or retry idempotency.
 */
export function normalizeExtraOptions(value, blockedKeys = new Set(), optionName = "options") {
  if (value === null || value === undefined || value === "") {
    return { options: null, warnings: [] };
  }
  let obj = value;
  if (typeof value === "string") {
    try {
      obj = JSON.parse(value);
    } catch {
      return {
        options: null,
        warnings: [`Ignoring invalid ${optionName}: expected a JSON object.`],
      };
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return {
      options: null,
      warnings: [`Ignoring invalid ${optionName}: expected a JSON object.`],
    };
  }
  const clean = {};
  const warnings = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = String(k).trim();
    if (!key || v === undefined) {
      continue;
    }
    if (blockedKeys.has(key)) {
      warnings.push(`Ignoring protected key "${key}" in ${optionName}.`);
      continue;
    }
    clean[key] = v;
  }
  return {
    options: Object.keys(clean).length > 0 ? clean : null,
    warnings,
  };
}

export const RELAYED_CONTENT_NOTE =
  "Tool messages show what the assistant fetched (pages, videos, files), written by other people; " +
  "when the Assistant repeats or summarises them, their claims and first person belong to that source, " +
  "not to the User or the Assistant.";

export const RECALL_FAILED_NOTE =
  "# Hindsight Memory\n" +
  "Memory lookup failed this turn, so context from earlier sessions is missing. Don't conclude " +
  "the user never told you something just because it is not here.";

export const CORRECTION_GUIDANCE =
  "When the user says a memory is wrong or out of date, or you find it is, store the correction " +
  "with `retain`: what memory said, what is true now, and why.";

export function withRelayedNote(context) {
  const base = String(context ?? "").trim().replace(/\.+$/, "");
  return base ? `${base}. ${RELAYED_CONTENT_NOTE}` : RELAYED_CONTENT_NOTE;
}

/**
 * Fill `{profile}` / `{project}` / `{workspace}` / `{platform}` / `{user}` placeholders in tag
 * settings, matching Hermes hindsight 2.0.0 `_fill_tag_templates`:
 * - Tags without placeholders are kept as-is.
 * - Tags naming an unknown placeholder (including `{session}`) are kept as written.
 * - Tags whose known placeholder resolves to empty are dropped.
 */
export function fillTagTemplates(tags, placeholders = {}) {
  if (!Array.isArray(tags) || tags.length === 0) {
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const rawTag of tags) {
    const tag = String(rawTag ?? "").trim();
    if (!tag) {
      continue;
    }
    const fieldMatches = [...tag.matchAll(/\{([^{}]+)\}/g)];
    let resolved;
    if (fieldMatches.length === 0) {
      resolved = tag;
    } else {
      const fields = fieldMatches.map((m) => m[1]);
      const allKnown = fields.every((f) => Object.prototype.hasOwnProperty.call(placeholders, f));
      if (!allKnown) {
        resolved = tag;
      } else {
        const allNonEmpty = fields.every((f) => Boolean(String(placeholders[f] ?? "").trim()));
        if (!allNonEmpty) {
          continue;
        }
        resolved = tag.replace(/\{([^{}]+)\}/g, (_m, key) => String(placeholders[key]).trim());
      }
    }
    if (resolved && !seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }
  return out;
}
