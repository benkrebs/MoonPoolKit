// herdr management from Spaces (iOS GatewayClient herdr calls + TabRow/WorkspaceHeader flows): rename, close,
// split, start agent, focus. Each flow confirms where iOS does and reports errors as toasts.

import { Sparkles } from "lucide-preact";
import { useState } from "preact/hooks";
import { herdrCall } from "../../api/socket.ts";
import type { TabInfo, WorkspaceInfo } from "../../api/types.ts";
import { tr } from "../../i18n.ts";
import { isBusy, paneFolder, suggestedAgentName, tabTitle, type PaneRow, type TabGroup, type WorkspaceGroup } from "../../lib/spaces-model.ts";
import { openPane, PANEL } from "../../shell/actions.ts";
import { closePanel, isOpen } from "../../shell/dock.tsx";
import { Button } from "../../ui/controls.tsx";
import { attempt, confirmDialog, DialogFrame, openDialog, promptDialog, toast } from "../../ui/overlay.tsx";
import { AgentPicker } from "./AgentPicker.tsx";

export async function closePane(row: PaneRow): Promise<boolean> {
  const busy = isBusy(row.pane);
  const ok = await confirmDialog({
    title: tr("Pane schließen?", "Close pane?"),
    message: busy
      ? tr("In diesem Pane arbeitet ein Agent oder wartet auf dich. Der Prozess wird beendet.", "An agent is working or waiting in this pane. The process will be terminated.")
      : tr("Der Prozess im Pane wird beendet.", "The process in the pane will be terminated."),
    confirm: tr("Pane schließen", "Close pane"),
    danger: true,
  });
  if (!ok) return false;
  const closed = (await attempt(() => herdrCall(row.session, "pane.close", { pane_id: row.pane.pane_id }).then(() => true))) ?? false;
  // Its terminal panel would only show "pane closed" now.
  const panelId = `${PANEL.terminal}:${row.session}|${row.pane.pane_id}`;
  if (closed && isOpen(panelId)) closePanel(panelId);
  return closed;
}

export async function closeTab(t: TabGroup): Promise<void> {
  if (t.panes.some((r) => isBusy(r.pane))) {
    const ok = await confirmDialog({
      title: tr(`Tab „${tabTitle(t)}“ schließen?`, `Close tab “${tabTitle(t)}”?`),
      message: tr("In diesem Tab arbeitet ein Agent oder wartet auf dich. Alle Prozesse darin werden beendet.", "An agent is working or waiting in this tab. All its processes will be terminated."),
      confirm: tr("Tab schließen", "Close tab"),
      danger: true,
    });
    if (!ok) return;
  }
  const tabId = t.tab?.tab_id ?? t.panes[0]?.pane.tab_id;
  if (tabId) await attempt(() => herdrCall(t.session, "tab.close", { tab_id: tabId }));
}

export async function closeWorkspace(g: WorkspaceGroup): Promise<void> {
  const busy = g.tabs.some((t) => t.panes.some((r) => isBusy(r.pane)));
  const label = g.workspace?.label || tr("Workspace", "Workspace");
  const ok = await confirmDialog({
    title: tr(`Workspace „${label}“ schließen?`, `Close workspace “${label}”?`),
    message: busy
      ? tr("Hier arbeitet ein Agent oder wartet auf dich. Alle Tabs und Prozesse werden beendet.", "An agent is working or waiting here. All tabs and processes will be terminated.")
      : tr("Alle Tabs und Prozesse des Workspaces werden beendet.", "All tabs and processes of the workspace will be terminated."),
    confirm: tr("Workspace schließen", "Close workspace"),
    danger: true,
  });
  const id = g.workspace?.workspace_id;
  if (ok && id) await attempt(() => herdrCall(g.session, "workspace.close", { workspace_id: id }));
}

export async function renameTab(session: string, tab: TabInfo | undefined): Promise<void> {
  if (!tab) return;
  const label = await promptDialog({ title: tr("Tab umbenennen", "Rename tab"), initial: tab.label ?? "", placeholder: tr("Name", "Name"), confirm: tr("Speichern", "Save") });
  if (label === undefined) return;
  await attempt(() => herdrCall(session, "tab.rename", { tab_id: tab.tab_id, label: label.trim() }));
}

export async function renameWorkspace(session: string, ws: WorkspaceInfo | undefined): Promise<void> {
  if (!ws) return;
  const label = await promptDialog({ title: tr("Workspace umbenennen", "Rename workspace"), initial: ws.label ?? "", placeholder: tr("Name", "Name"), confirm: tr("Speichern", "Save") });
  if (label === undefined) return;
  await attempt(() => herdrCall(session, "workspace.rename", { workspace_id: ws.workspace_id, label: label.trim() }));
}

export async function splitPane(row: PaneRow, direction: "right" | "down"): Promise<void> {
  const cwd = paneFolder(row.pane);
  const res = await attempt(() =>
    herdrCall<{ pane?: { pane_id?: string } }>(row.session, "pane.split", { target_pane_id: row.pane.pane_id, direction, focus: false, ...(cwd ? { cwd } : {}) }),
  );
  const id = res?.pane?.pane_id;
  if (id) openPane({ session: row.session, paneId: id });
}

export async function focusInHerdr(row: PaneRow): Promise<void> {
  await attempt(() => herdrCall(row.session, "pane.focus", { pane_id: row.pane.pane_id }), tr("Pane in herdr fokussiert.", "Pane focused in herdr."));
}

/** `agent.start` once (the pane must sit at a shell prompt). */
export function startAgent(session: string, paneId: string, kind: string): Promise<unknown> {
  return herdrCall(session, "agent.start", { pane_id: paneId, kind, name: suggestedAgentName(kind), timeout_ms: 45_000 }, 50_000);
}

/** A fresh shell needs a moment before herdr accepts `agent.start`: retry like iOS (0.7 s, then 1.2 s ×3). */
export async function startAgentWithRetry(session: string, paneId: string, kind: string): Promise<void> {
  let last: unknown;
  for (let attemptNo = 0; attemptNo < 4; attemptNo++) {
    const pause = Promise.withResolvers<void>();
    setTimeout(pause.resolve, attemptNo === 0 ? 700 : 1200);
    await pause.promise;
    try {
      await startAgent(session, paneId, kind);
      return;
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

function StartAgentBody({ row, close }: { row: PaneRow; close: (v: boolean | undefined) => void }) {
  const [kind, setKind] = useState<string | null>("claude");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async (): Promise<void> => {
    if (!kind) return;
    setBusy(true);
    setError(null);
    try {
      await startAgent(row.session, row.pane.pane_id, kind);
      close(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogFrame
      title={tr("Agent starten", "Start agent")}
      icon={Sparkles}
      onClose={() => close(undefined)}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant="primary" busy={busy} disabled={!kind} onClick={() => void start()}>
            {tr("Starten", "Start")}
          </Button>
        </>
      }
    >
      <AgentPicker value={kind} onValue={setKind} allowShell={false} />
      <p class="faint mp-spaces-dialog__note">
        {tr("Das Pane muss an der Shell-Eingabe stehen. herdr startet den Agent und wartet, bis er bereit ist.", "The pane must be at a shell prompt. herdr starts the agent and waits until it is ready.")}
      </p>
      {error ? <div class="mp-error">{error}</div> : null}
    </DialogFrame>
  );
}

export async function startAgentDialog(row: PaneRow): Promise<void> {
  const ok = await openDialog<boolean>((close) => <StartAgentBody row={row} close={close} />);
  if (ok) toast(tr("Agent gestartet.", "Agent started."), "success");
}
