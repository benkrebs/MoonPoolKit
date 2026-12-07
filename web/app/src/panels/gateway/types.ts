// Response shapes of the gateway administration routes (REQUIREMENTS §7, §11–§13). All newer fields optional.

export type JobState = "running" | "done" | "failed" | string;

/** Software / kit / setup / project job. */
export interface Job {
  id: string;
  tool?: string;
  action?: string;
  command?: string | null;
  state: JobState;
  started_at?: number;
  finished_at?: number | null;
  log?: string[];
  error?: string | null;
  phase?: string | null;
  cancellable?: boolean;
  step?: string | null;
  result?: ProjectResult | Record<string, unknown> | null;
}

export interface Upstream {
  repo: string;
  release: { tag: string; date: string | null } | null;
  main: { commit: string; date: string | null; commits_since_release: number | null } | null;
  newer: "release" | "main" | null;
}

export interface SoftwareTool {
  id: string;
  name: string;
  category: string;
  description?: string;
  installed: boolean;
  path?: string | null;
  version?: string | null;
  latest?: string | null;
  update_available: boolean;
  method?: string | null;
  can_install?: boolean;
  can_update?: boolean;
  command?: string | null;
  update_hint?: string | null;
  restart_flow?: boolean;
  terminal?: boolean;
  note?: string | null;
  job?: Job | null;
  homepage?: string | null;
  license?: string | null;
  license_url?: string | null;
  required?: boolean;
  optional?: boolean;
  selected?: boolean;
  group?: string | null;
  upstream?: Upstream | null;
}

export interface SoftwareQueue {
  tools: string[];
  current: string | null;
  done: string[];
  failed: string[];
  cancelled: string[];
  when: "now" | "idle";
  started_at: number;
  finished_at: number | null;
}

export interface SoftwareStatus {
  platform: string;
  hostname: string;
  checked_at: number | null;
  gateway?: { version: string; node: string };
  tools: SoftwareTool[];
  busy: boolean;
  agents_working?: number;
  queue?: SoftwareQueue | null;
  catalog?: { source: string; path: string; error: string | null } | null;
  groups?: { id: string; select: string; optional: boolean; name: string }[];
}

export interface KitSource {
  id: string;
  name: string;
  repo: string | null;
  path: string | null;
  present: boolean;
  channel: "release" | "main" | string;
  current: { commit: string | null; describe: string | null; tag: string | null; date: string | null; kind: string | null } | null;
  release: { tag: string | null; commit: string | null; date: string | null } | null;
  main: { commit: string | null; date: string | null; subject: string | null; commits_since_release: number | null } | null;
  update: { available: boolean; kind: string | null; target: string | null; behind: number | null; commits?: { commit: string; subject: string; date: string | null }[] } | null;
  dirty: boolean;
  error: string | null;
  error_code: string | null;
  install_command?: string | null;
  update_command?: string | null;
  job: Job | null;
}

export interface KitStatus {
  checked_at: number | null;
  sources: KitSource[];
}

export type SetupAction =
  | { kind: "tool"; tool: string }
  | { kind: "kit"; id: string; op: "install" | "update" }
  | { kind: "terminal"; command: string }
  | { kind: "open"; url: string }
  | { kind: "secret"; keys: string[] }
  | { kind: "pair" }
  | { kind: string; [key: string]: unknown };

export interface SetupItem {
  id: string;
  label: string;
  ok: boolean;
  optional?: boolean;
  detail?: string | null;
  action?: SetupAction | null;
  command?: string | null;
  note?: string | null;
  [key: string]: unknown;
}

export interface SetupOption {
  tool: string;
  name: string;
  selected: boolean;
  installed: boolean;
  description?: string | null;
  group?: string | null;
  note?: string | null;
  license?: string | null;
  license_url?: string | null;
  homepage?: string | null;
}

export interface SetupSelect {
  group: string;
  mode: string;
  options: SetupOption[];
  groups?: { id: string; mode?: string; select?: string }[] | null;
}

export interface SetupStep {
  id: string;
  title: string;
  state: "running" | "todo" | "error" | "optional" | "done" | string;
  summary?: string | null;
  items: SetupItem[];
  select?: SetupSelect | null;
}

export interface SetupStatus {
  complete: boolean;
  platform?: string;
  selection: { agents: string[]; tools: string[] };
  steps: SetupStep[];
  job: Job | null;
  warnings?: string[];
}

export interface SecretSlot {
  key: string;
  label: string;
  group?: string | null;
  secret: boolean;
  kind: "text" | "password" | "file" | "url" | string;
  set: boolean;
  preview?: string | null;
  value?: string | null;
  used_by?: string[];
  help?: string | null;
  url?: string | null;
}

export interface SecretsStatus {
  file?: string | null;
  slots: SecretSlot[];
  custom: { key: string; set: boolean; preview?: string | null }[];
  imported?: string[];
}

export type ConfigFormat = "json" | "yaml" | "toml" | "env" | "text";

export interface ConfigFileInfo {
  id: string;
  name: string;
  path: string;
  format: ConfigFormat;
  exists: boolean;
  size: number | null;
  mtime: number | null;
  tool: string;
  secret: boolean;
  description?: string | null;
}

export interface ConfigFile {
  id: string;
  path: string;
  format: ConfigFormat;
  content: string | null;
  masked?: boolean;
  etag: string | null;
  exists: boolean;
}

export interface ConfigValidation {
  ok: boolean;
  validated: boolean;
  error?: { line?: number | null; message: string } | null;
}

export interface ProjectDefaults {
  base_dir: string;
  owner: string | null;
  owners: string[];
  templates: { id: string; name: string; description?: string }[];
  github: boolean;
  coolify: boolean;
  coolify_private: boolean;
}

export interface ProjectResult {
  dir?: string | null;
  repo?: string | null;
  url?: string | null;
  project_url?: string | null;
  coolify_url?: string | null;
  warnings?: string[];
  dry_run?: boolean;
}

export interface PushDevice {
  name: string | null;
  kind: string;
  environment: string;
  token: string;
  lang: string | null;
  blocked?: boolean;
  done?: boolean;
  scope?: string;
  inbox?: boolean;
  panes?: number;
  topic?: string | null;
  route: string | null;
  relay?: string | null;
  e2e?: boolean;
  relay_stale?: boolean;
}

export interface PushStatus {
  enabled: boolean;
  direct: boolean;
  devices: PushDevice[];
}

export interface PushTestResult {
  token: string;
  route: string | null;
  status: number;
  reason?: string;
}

export interface WebView {
  id: string;
  name: string;
  agents?: string[];
  tool?: string;
  installed: boolean;
  running: boolean;
  version?: string | null;
  latest?: string | null;
  update_available?: boolean;
  path: string;
  error?: string | null;
}
