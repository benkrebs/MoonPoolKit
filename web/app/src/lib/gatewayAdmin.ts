// Pure helpers for the gateway administration panel (setup selection, expected commands, secrets, config errors,
// kit texts). No DOM / JSX so node:test can run them directly.

export interface SelectGroup {
  id: string;
  mode?: string;
  select?: string;
}

export interface SelectOption {
  tool: string;
  group?: string | null;
}

export interface SetupSelectLike {
  group: string;
  mode?: string;
  options: SelectOption[];
  groups?: SelectGroup[] | null;
}

export interface Selection {
  agents: string[];
  tools: string[];
}

/**
 * Options the choice of `tool` excludes (itself included): all options of a single-choice select, else the options
 * of the same `one` sub-group; empty for free choice.
 */
export function exclusiveSet(select: SetupSelectLike, tool: string): Set<string> {
  if (select.mode === "one") return new Set(select.options.map((o) => o.tool));
  const group = select.options.find((o) => o.tool === tool)?.group;
  if (!group) return new Set();
  const one = (select.groups ?? []).some((g) => g.id === group && (g.mode ?? g.select) === "one");
  if (!one) return new Set();
  return new Set(select.options.filter((o) => o.group === group).map((o) => o.tool));
}

/** Whether `tool` belongs to a mutually exclusive choice (radio instead of checkbox). */
export function isExclusive(select: SetupSelectLike, tool: string): boolean {
  return exclusiveSet(select, tool).size > 0;
}

/**
 * New selection after toggling `tool`: agents go to `agents`, every other group to `tools`; single-choice groups
 * drop their other options (toggling the chosen one again clears the group).
 */
export function toggleSelection(selection: Selection, select: SetupSelectLike, tool: string): Selection {
  const isAgents = select.group === "agents";
  let list = [...(isAgents ? selection.agents : selection.tools)];
  const exclusive = exclusiveSet(select, tool);
  if (exclusive.size > 0) {
    const was = list.includes(tool);
    list = list.filter((t) => !exclusive.has(t));
    if (!was) list.push(tool);
  } else if (list.includes(tool)) {
    list = list.filter((t) => t !== tool);
  } else {
    list.push(tool);
  }
  return isAgents ? { agents: list, tools: [...selection.tools] } : { agents: [...selection.agents], tools: list };
}

export function isSelected(selection: Selection, select: SetupSelectLike, tool: string): boolean {
  return (select.group === "agents" ? selection.agents : selection.tools).includes(tool);
}

export interface SetupActionLike {
  kind: string;
  [key: string]: unknown;
}

export interface SetupItemLike {
  id: string;
  ok: boolean;
  optional?: boolean;
  command?: string | null;
  action?: SetupActionLike | null;
}

export interface SetupStepLike {
  id: string;
  items: SetupItemLike[];
}

/** Items `/api/setup/run` installs itself (tool and kit actions); the rest is manual. */
export function isInstallable(item: SetupItemLike): boolean {
  const kind = item.action?.kind;
  return kind === "tool" || kind === "kit";
}

export function isInstallableMissing(item: SetupItemLike): boolean {
  return !item.ok && isInstallable(item);
}

/** Missing installable items, optionally limited to one step or a set of item ids. */
export function installableMissing(steps: SetupStepLike[], filter: { step?: string; items?: string[] } = {}): SetupItemLike[] {
  const out: SetupItemLike[] = [];
  for (const s of steps) {
    if (filter.step && s.id !== filter.step) continue;
    for (const item of s.items) {
      if (!isInstallableMissing(item)) continue;
      if (filter.items && !filter.items.includes(item.id)) continue;
      out.push(item);
    }
  }
  return out;
}

/** Snapshot of the exact commands the user confirms (`expect` of `/api/setup/run`). */
export function expectedCommands(steps: SetupStepLike[], filter: { step?: string; items?: string[] } = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of installableMissing(steps, filter)) {
    if (typeof item.command === "string" && item.command) out[item.id] = item.command;
  }
  return out;
}

/** Required items that are not ok yet. */
export function missingRequired(steps: SetupStepLike[]): number {
  return steps.reduce((sum, s) => sum + s.items.filter((i) => !i.ok && !i.optional).length, 0);
}

/** Allowed secret key names (same rule as the gateway). */
export function isValidSecretKey(key: string): boolean {
  return /^[A-Z][A-Z0-9_]*$/.test(key);
}

/** Account logins of agent vendors are never collected (sign-in happens in the vendor's terminal flow). */
export function isAccountCredential(key: string): boolean {
  const upper = key.toUpperCase();
  return upper.includes("OAUTH") || upper.includes("CLAUDE_AI") || upper.includes("SESSION_TOKEN") || upper.includes("REFRESH_TOKEN");
}

/** Key file names accepted by `POST /api/secrets/file`. */
export function isValidKeyFileName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) && !name.includes("..");
}

/** Line number from a gateway validation message ("Zeile 3: …" / "Line 3: …"). */
export function errorLine(message: string | null | undefined): number | null {
  if (!message) return null;
  const m = /\b(?:Zeile|Line|line)\s+(\d+)/.exec(message);
  if (!m?.[1]) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** `v0.1.0-3-gabc1234` → 3. */
export function commitsAhead(describe: string | null | undefined): number | null {
  if (!describe) return null;
  const m = /-(\d+)-g[0-9a-f]+$/.exec(describe);
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
}

/** Browser URL of a repository (`https://…(.git)` or `git@host:owner/name(.git)`); null for local folders. */
export function repoWebUrl(repo: string | null | undefined): string | null {
  if (!repo) return null;
  const ssh = /^git@([^:]+):(.+?)(?:\.git)?$/.exec(repo);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  if (/^https:\/\//.test(repo)) return repo.replace(/\.git$/, "");
  return null;
}

/** Base64 of raw bytes (key file upload). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

/** Project names accepted by `POST /api/projects`. */
export function isValidProjectName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name) && !name.includes("..");
}

/** Bundle id with at least one dot (`de.example.app`). */
export function isValidBundleId(id: string): boolean {
  return /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(id);
}

/** "1 d 3 h", "3 h 12 min", "4 min" from seconds. */
export function uptimeText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "–";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min`;
  return `${Math.floor(seconds)} s`;
}
