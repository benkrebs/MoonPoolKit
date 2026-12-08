// Top bar: brand, gateway connection, agent counts, quota windows, new items, search, panels and user menu.

import { CircleUser, Languages, LayoutGrid, LayoutTemplate, LogOut, Plus, Search, Server, Sparkles } from "lucide-preact";
import { fmtDuration, fmtPercent, lang, setLang, tr } from "../i18n.ts";
import { agentCounts, connection, gatewayStatus, hello, newCount, quota } from "../state/store.ts";
import { IconButton, Kbd, Meter, Pill } from "../ui/controls.tsx";
import { useNow } from "../ui/hooks.ts";
import { openMenu } from "../ui/overlay.tsx";
import { openGateway, openPanel, PANEL } from "./actions.ts";
import { paletteOpen } from "./CommandPalette.tsx";
import { addPanelMenu, resetLayout } from "./dock.tsx";

function resetsIn(value: number | string | null | undefined, now: number): string {
  if (value === null || value === undefined) return "";
  const ms = typeof value === "number" ? value : new Date(value).getTime();
  return Number.isFinite(ms) && ms > now ? fmtDuration(ms - now) : "";
}

// Shortest window first (5h, then 7d …), like the iOS app; limits without a window go last.
function byWindow<T extends { window_ms: number | null }>(limits: T[]): T[] {
  return [...limits].sort((a, b) => (a.window_ms ?? Infinity) - (b.window_ms ?? Infinity));
}

function QuotaStrip() {
  const now = useNow(30_000);
  const providers = quota.value?.providers ?? [];
  if (providers.length === 0) return null;
  return (
    <div class="mp-quota-strip">
      {providers.map((p) => {
        const limits = byWindow(p.limits.filter((l) => l.used_fraction !== null));
        if (limits.length === 0) return null;
        const title = limits.map((l) => `${l.label}: ${fmtPercent(l.used_fraction)}${resetsIn(l.resets_at, now) ? ` · ↻ ${resetsIn(l.resets_at, now)}` : ""}`).join("\n");
        return (
          <button key={p.provider} type="button" class="mp-quota-chip" title={`${p.name}${p.plan ? ` (${p.plan})` : ""}\n${title}`} onClick={() => openPanel(PANEL.stats, { section: "quota" })}>
            <b>{p.name}</b>
            {limits.map((l) => (
              <span key={l.id} class="mp-quota-chip__win">
                <span class="mp-quota-chip__label">{l.short_label ?? l.label}</span>
                <Meter value={l.used_fraction} />
                <span class="num">{fmtPercent(l.used_fraction)}</span>
              </span>
            ))}
          </button>
        );
      })}
    </div>
  );
}

export function TopBar({ user, onLogout }: { user: string; onLogout: () => void }) {
  const counts = agentCounts.value;
  const conn = connection.value;
  const host = hello.value?.hostname ?? gatewayStatus.value?.hostname ?? "Gateway";
  const fresh = newCount.value;
  return (
    <header class="mp-topbar">
      <div class="mp-brand">
        <img src="/icon.svg" alt="" />
        <span>MoonPool</span>
      </div>
      <button
        type="button"
        class={`mp-conn is-${conn}`}
        title={conn === "open" ? tr(`Verbunden mit ${host}`, `Connected to ${host}`) : conn === "connecting" ? tr("Verbinde…", "Connecting…") : tr("Getrennt – neuer Versuch läuft", "Disconnected – retrying")}
        onClick={() => openGateway("status")}
        style={{ background: "transparent", cursor: "pointer" }}
      >
        <span class="mp-dot" />
        <Server size={12} />
        <span class="truncate" style={{ maxWidth: "160px" }}>
          {host}
        </span>
      </button>
      <div class="mp-agents">
        {counts.working > 0 ? (
          <Pill tone="accent" title={tr("Agenten arbeiten", "Agents working")} onClick={() => openPanel(PANEL.spaces, { filter: "working" })}>
            ● {counts.working}
          </Pill>
        ) : null}
        {counts.blocked > 0 ? (
          <Pill tone="danger" title={tr("Agenten warten auf dich", "Agents waiting for you")} onClick={() => openPanel(PANEL.spaces, { filter: "blocked" })}>
            ? {counts.blocked}
          </Pill>
        ) : null}
        {counts.done > 0 ? (
          <Pill tone="success" title={tr("Agenten fertig", "Agents done")} onClick={() => openPanel(PANEL.spaces, { filter: "done" })}>
            ✓ {counts.done}
          </Pill>
        ) : null}
        {fresh > 0 ? (
          <Pill tone="new" icon={Sparkles} title={tr("Neue Issues und Feedback", "New issues and feedback")} onClick={() => openPanel(PANEL.inbox)}>
            {fresh}
          </Pill>
        ) : null}
      </div>
      <div class="mp-topbar__divider" />
      <QuotaStrip />
      <span class="mp-spacer" />
      <button type="button" class="mp-search-btn" onClick={() => (paletteOpen.value = true)}>
        <Search size={14} />
        <span>{tr("Suchen…", "Search…")}</span>
        <Kbd>{navigator.platform.includes("Mac") ? "⌘K" : "Ctrl K"}</Kbd>
      </button>
      <IconButton icon={Plus} label={tr("Panel hinzufügen", "Add panel")} onClick={(e) => openMenu(e.currentTarget as HTMLElement, addPanelMenu(), { alignRight: true })} />
      <IconButton
        icon={LayoutGrid}
        label={tr("Layout", "Layout")}
        onClick={(e) =>
          openMenu(
            e.currentTarget as HTMLElement,
            [
              { label: tr("Layout zurücksetzen", "Reset layout"), icon: LayoutTemplate, onSelect: resetLayout },
            ],
            { alignRight: true },
          )
        }
      />
      <IconButton
        icon={CircleUser}
        label={user}
        onClick={(e) =>
          openMenu(
            e.currentTarget as HTMLElement,
            [
              { label: user, icon: CircleUser, disabled: true },
              { label: tr("Gateway", "Gateway"), icon: Server, onSelect: () => openGateway() },
              { label: lang.value === "de" ? "English" : "Deutsch", icon: Languages, onSelect: () => setLang(lang.value === "de" ? "en" : "de") },
              { label: tr("Abmelden", "Sign out"), icon: LogOut, danger: true, separator: true, onSelect: onLogout },
            ],
            { alignRight: true },
          )
        }
      />
    </header>
  );
}
