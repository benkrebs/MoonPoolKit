// The signed-in app: top bar, dockable panel layout, overlays, command palette and the background polling that keeps
// gateway-wide data (status, quota) current.

import { useEffect, useRef } from "preact/hooks";
import { get, post } from "../api/http.ts";
import { socket } from "../api/socket.ts";
import type { GatewayStatus, QuotaReport } from "../api/types.ts";
import { tr } from "../i18n.ts";
import "../panels/index.ts";
import { startSnippetSync } from "../state/snippets.ts";
import { features, gatewayStatus, notices, quota, type Notices } from "../state/store.ts";
import { Kbd } from "../ui/controls.tsx";
import { useInterval } from "../ui/hooks.ts";
import { OverlayHost } from "../ui/overlay.tsx";
import { PANEL } from "./actions.ts";
import { CommandPalette, paletteOpen, setLogoutHandler } from "./CommandPalette.tsx";
import { dockApi, mountDock, openPanel, setDefaultLayout, setWatermark } from "./dock.tsx";
import { TopBar } from "./TopBar.tsx";

function buildDefaultLayout(): void {
  const api = dockApi();
  if (!api) return;
  api.addPanel({ id: PANEL.spaces, component: PANEL.spaces, tabComponent: PANEL.spaces, title: tr("Spaces", "Spaces"), params: {} });
  const spaces = api.getPanel(PANEL.spaces);
  api.addPanel({ id: PANEL.stats, component: PANEL.stats, tabComponent: PANEL.stats, title: tr("Statistiken", "Statistics"), params: {}, position: { referencePanel: PANEL.spaces, direction: "right" } });
  api.addPanel({ id: "files:main", component: PANEL.files, tabComponent: PANEL.files, title: tr("Dateien", "Files"), params: { follow: true }, position: { referencePanel: PANEL.stats, direction: "right" } });
  api.addPanel({ id: "git:main", component: PANEL.git, tabComponent: PANEL.git, title: "Git", params: {}, position: { referencePanel: "files:main", direction: "below" } });
  // Sidebars: ~22 % left, ~26 % right of the available width.
  const width = api.width || window.innerWidth;
  spaces?.group.api.setSize({ width: Math.max(260, Math.round(width * 0.22)) });
  api.getPanel("files:main")?.group.api.setSize({ width: Math.max(280, Math.round(width * 0.26)) });
  api.getPanel(PANEL.stats)?.api.setActive();
}

function Watermark() {
  const mac = navigator.platform.includes("Mac");
  return (
    <div class="mp-watermark__inner">
      <img src="/icon.svg" alt="" />
      <div style={{ fontWeight: 600, color: "var(--fg)" }}>{tr("Kein Panel offen", "No panel open")}</div>
      <div class="mp-watermark__keys">
        <Kbd>{mac ? "⌘K" : "Ctrl K"}</Kbd>
        <span>{tr("Pane, Panel oder Aktion suchen", "Search panes, panels or actions")}</span>
        <Kbd>+</Kbd>
        <span>{tr("Panel hinzufügen (oben rechts)", "Add a panel (top right)")}</span>
      </div>
    </div>
  );
}

export function Workbench({ user, onLogout }: { user: string; onLogout: () => void }) {
  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    socket.start();
    startSnippetSync();
    setDefaultLayout(buildDefaultLayout);
    setWatermark(() => <Watermark />);
    setLogoutHandler(onLogout);
    if (dockRef.current) void mountDock(dockRef.current);
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        paletteOpen.value = !paletteOpen.value;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      socket.stop();
      dockApi()?.dispose();
    };
  }, []);

  const loadStatus = (): void => {
    void get<GatewayStatus>("/api/status").then((s) => (gatewayStatus.value = s), () => {});
  };
  const loadQuota = (refresh = false): void => {
    if (!features.value.has("quota")) return;
    void get<QuotaReport>("/api/quota", refresh ? { refresh: 1 } : undefined).then((q) => (quota.value = q), () => {});
  };
  const loadNotices = (): void => {
    if (!features.value.has("inbox")) return;
    void get<Notices>("/api/inbox").then((n) => (notices.value = n), () => {});
  };
  useEffect(() => {
    loadStatus();
    loadQuota();
    loadNotices();
  }, [features.value.size]);
  useInterval(loadStatus, 30_000);
  useInterval(loadQuota, 60_000);

  return (
    <div class="mp-workbench">
      <TopBar user={user} onLogout={onLogout} />
      <div class="mp-dock" ref={dockRef} />
      <CommandPalette />
      <OverlayHost />
    </div>
  );
}

export async function logout(): Promise<void> {
  await post("/auth/logout").catch(() => {});
}

export { openPanel };
