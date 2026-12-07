// New workspace / new tab (iOS NewSpaceSheet): name, folder (typed, browsed via /api/fs/list or picked from known
// folders), optional agent to start. Creates with `focus:false` and opens the new pane's terminal.

import { ArrowUp, Check, Folder, FolderPlus, Home } from "lucide-preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { get } from "../../api/http.ts";
import { herdrCall } from "../../api/socket.ts";
import type { FsList, WorkspaceInfo } from "../../api/types.ts";
import { tr } from "../../i18n.ts";
import { baseName, expandHome, paneFolder, tildePath } from "../../lib/spaces-model.ts";
import { openPane } from "../../shell/actions.ts";
import { features, home, sessions, snapshots } from "../../state/store.ts";
import { Button, ErrorBox, Input, Select, Spinner } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";
import { DialogFrame, openDialog, toast } from "../../ui/overlay.tsx";
import { AgentPicker } from "./AgentPicker.tsx";
import { startAgentWithRetry } from "./ops.tsx";

function FolderBrowser({ path, onPath }: { path: string; onPath: (p: string) => void }) {
  const homeDir = home.value;
  const [dir, setDir] = useState(() => expandHome(path || homeDir, homeDir));
  const listing = useAsync((signal) => get<FsList>("/api/fs/list", { path: dir }, signal), [dir]);
  const dirs = (listing.data?.entries ?? []).filter((e) => e.type === "dir" || e.type === "symlink");
  const shown = listing.data?.path ?? dir;
  return (
    <div class="mp-spaces-browser">
      <div class="mp-spaces-browser__bar">
        <button type="button" class="mp-iconbtn mp-iconbtn--sm mp-btn--ghost" title={tr("Übergeordneter Ordner", "Parent folder")} disabled={!listing.data?.parent} onClick={() => listing.data?.parent && setDir(listing.data.parent)}>
          <ArrowUp size={14} />
        </button>
        <button type="button" class="mp-iconbtn mp-iconbtn--sm mp-btn--ghost" title={tr("Home", "Home")} onClick={() => setDir(homeDir)}>
          <Home size={14} />
        </button>
        <span class="mp-spaces-browser__path truncate" title={shown}>
          {tildePath(shown, homeDir)}
        </span>
        {listing.data?.git ? <span class="mp-pill mp-pill--accent">git{listing.data.git.branch ? ` · ${listing.data.git.branch}` : ""}</span> : null}
        <Button size="sm" variant={path === shown ? "primary" : "default"} icon={Check} onClick={() => onPath(shown)}>
          {tr("Diesen Ordner", "This folder")}
        </Button>
      </div>
      <div class="mp-spaces-browser__list">
        {listing.error ? <ErrorBox error={listing.error} onRetry={listing.reload} /> : null}
        {listing.loading && !listing.data ? (
          <div class="mp-spaces-browser__empty">
            <Spinner size={14} />
          </div>
        ) : null}
        {listing.data && dirs.length === 0 ? <div class="mp-spaces-browser__empty faint">{tr("Keine Unterordner", "No subfolders")}</div> : null}
        {dirs.map((e) => (
          <button
            key={e.path}
            type="button"
            class={`mp-spaces-browser__item ${path === e.path ? "is-selected" : ""}`}
            onClick={() => onPath(e.path)}
            onDblClick={() => setDir(e.path)}
            title={tr("Klick wählt, Doppelklick öffnet", "Click selects, double-click opens")}
          >
            <Folder size={14} />
            <span class="truncate">{e.name}</span>
            {e.git ? <span class="mp-spaces-browser__git">{e.git}</span> : null}
            <span
              class="mp-spaces-browser__enter"
              role="button"
              aria-label={tr("Öffnen", "Open")}
              onClick={(ev) => {
                ev.stopPropagation();
                setDir(e.path);
              }}
            >
              ›
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

interface Props {
  session: string;
  workspace: WorkspaceInfo | null;
  close: (v: boolean | undefined) => void;
}

function NewSpaceBody({ session: initialSession, workspace, close }: Props) {
  const isTab = workspace !== null;
  const homeDir = home.value;
  const up = sessions.value.filter((s) => s.status === "up" || snapshots.value[s.name]);
  const [session, setSession] = useState(initialSession);
  const [label, setLabel] = useState("");
  const [autoLabel, setAutoLabel] = useState("");
  const [cwd, setCwd] = useState("");
  const [agent, setAgent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const known = useMemo(() => {
    const panes = snapshots.value[session]?.panes ?? [];
    const scoped = workspace ? panes.filter((p) => p.workspace_id === workspace.workspace_id) : panes;
    return [...new Set(scoped.map((p) => paneFolder(p)).filter((d): d is string => !!d))].sort();
  }, [session, workspace]);

  // Tabs start in the workspace's folder by default.
  useEffect(() => {
    if (isTab && known[0] && !cwd) setCwd(tildePath(known[0], homeDir));
  }, []);

  const pick = (folder: string): void => {
    setCwd(tildePath(folder, homeDir));
    if (isTab) return;
    if (label === "" || label === autoLabel) {
      const name = baseName(folder);
      setLabel(name);
      setAutoLabel(name);
    }
  };

  const create = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const folder = cwd.trim() ? expandHome(cwd, homeDir) : "";
      const params: Record<string, unknown> = { focus: false };
      if (label.trim()) params.label = label.trim();
      if (folder) params.cwd = folder;
      const res = workspace
        ? await herdrCall<{ root_pane?: { pane_id?: string } }>(session, "tab.create", { ...params, workspace_id: workspace.workspace_id })
        : await herdrCall<{ root_pane?: { pane_id?: string } }>(session, "workspace.create", params);
      const paneId = res?.root_pane?.pane_id;
      if (!paneId) throw new Error(tr("Keine Pane-ID erhalten.", "No pane id received."));
      if (agent) await startAgentWithRetry(session, paneId, agent);
      close(true);
      toast(isTab ? tr("Tab erstellt.", "Tab created.") : tr("Workspace erstellt.", "Workspace created."), "success");
      openPane({ session, paneId });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogFrame
      title={isTab ? tr(`Neuer Tab in „${workspace?.label ?? ""}“`, `New tab in “${workspace?.label ?? ""}”`) : tr("Neuer Workspace", "New workspace")}
      icon={FolderPlus}
      onClose={() => close(undefined)}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant="primary" busy={busy} type="submit" form="mp-spaces-new">
            {agent ? tr(`Erstellen + ${agent} starten`, `Create + start ${agent}`) : tr("Erstellen", "Create")}
          </Button>
        </>
      }
    >
      <form
        id="mp-spaces-new"
        class="mp-spaces-new"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void create();
        }}
      >
        {!isTab && up.length > 1 ? (
          <label class="mp-spaces-field">
            <span>{tr("Session", "Session")}</span>
            <Select value={session} onValue={setSession} options={up.map((s) => ({ value: s.name, label: s.name }))} />
          </label>
        ) : null}
        <div class="mp-spaces-new__row">
          <label class="mp-spaces-field">
            <span>{tr("Name", "Name")}</span>
            <Input value={label} autoFocus placeholder={isTab ? tr("Name (optional)", "Name (optional)") : tr("Name, z. B. Projekt", "Name, e.g. project")} onValue={setLabel} />
          </label>
          <label class="mp-spaces-field grow">
            <span>{tr("Ordner", "Folder")}</span>
            <Input value={cwd} placeholder={isTab ? tr("Ordner des Workspaces", "Workspace folder") : "~"} onValue={setCwd} class="mp-spaces-mono" />
          </label>
        </div>
        <p class="faint mp-spaces-dialog__note">
          {isTab ? tr("Ohne Ordner startet die Shell im Ordner des Workspaces.", "Without a folder the shell starts in the workspace's folder.") : tr("Ohne Ordner startet die Shell im Home-Verzeichnis.", "Without a folder the shell starts in the home folder.")}
        </p>
        <div class="mp-spaces-new__cols">
          {features.value.has("files") ? <FolderBrowser path={expandHome(cwd, homeDir)} onPath={pick} /> : null}
          {known.length > 0 ? (
            <div class="mp-spaces-known">
              <div class="mp-spaces-known__title">{tr("Bekannte Ordner", "Known folders")}</div>
              {known.slice(0, 12).map((d) => (
                <button key={d} type="button" class={`mp-spaces-known__item ${expandHome(cwd, homeDir) === d ? "is-selected" : ""}`} onClick={() => pick(d)} title={d}>
                  <Folder size={13} />
                  <span class="truncate">{tildePath(d, homeDir)}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div class="mp-spaces-field">
          <span>{tr("Starten mit", "Start with")}</span>
          <AgentPicker value={agent} onValue={setAgent} allowShell />
        </div>
        {error ? <div class="mp-error">{error}</div> : null}
      </form>
    </DialogFrame>
  );
}

/** Opens the create dialog; `workspace` null creates a workspace in `session`. */
export function newSpaceDialog(session: string, workspace: WorkspaceInfo | null): Promise<boolean | undefined> {
  return openDialog<boolean>((close) => <NewSpaceBody session={session} workspace={workspace} close={close} />, { wide: true });
}
