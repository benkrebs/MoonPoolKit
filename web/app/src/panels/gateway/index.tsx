// Gateway administration panel: status, software hub, kit sources, setup assistant, secrets, config files and new
// projects. Left section nav (top segmented strip when narrow), section persisted in the params.

import "./gateway.css";
import { useEffect, useState } from "preact/hooks";
import type { LucideIcon } from "lucide-preact";
import { FileCode2, FolderPlus, GitBranch, KeyRound, ListChecks, Package, Server } from "lucide-preact";
import { tr } from "../../i18n.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { agentCounts, features, notices } from "../../state/store.ts";
import { ConfigSection } from "./ConfigSection.tsx";
import type { SectionProps } from "./common.tsx";
import { KitSection } from "./KitSection.tsx";
import { ProjectsSection } from "./ProjectsSection.tsx";
import { SecretsSection } from "./SecretsSection.tsx";
import { SetupSection } from "./SetupSection.tsx";
import { SoftwareSection } from "./SoftwareSection.tsx";
import { StatusSection } from "./StatusSection.tsx";

export interface GatewayParams {
  section?: string;
}

interface SectionDef {
  id: string;
  icon: LucideIcon;
  label: () => string;
  feature?: string;
  component: (props: SectionProps) => preact.JSX.Element;
  badge?: () => { n: number; tone: "new" | "warning" } | null;
}

const SECTIONS: SectionDef[] = [
  {
    id: "status",
    icon: Server,
    label: () => tr("Status", "Status"),
    component: StatusSection,
    badge: () => (agentCounts.value.blocked > 0 ? { n: agentCounts.value.blocked, tone: "warning" } : null),
  },
  {
    id: "software",
    icon: Package,
    label: () => tr("Software", "Software"),
    feature: "software",
    component: SoftwareSection,
    badge: () => {
      const n = notices.value?.software_updates?.length ?? 0;
      return n > 0 ? { n, tone: "new" } : null;
    },
  },
  { id: "kit", icon: GitBranch, label: () => tr("Kit & Updates", "Kit & updates"), feature: "kit", component: KitSection },
  { id: "setup", icon: ListChecks, label: () => tr("Einrichtung", "Setup"), feature: "setup", component: SetupSection },
  { id: "secrets", icon: KeyRound, label: () => tr("Schlüssel", "Secrets"), feature: "secrets", component: SecretsSection },
  { id: "config", icon: FileCode2, label: () => tr("Konfiguration", "Configuration"), feature: "config", component: ConfigSection },
  { id: "projects", icon: FolderPlus, label: () => tr("Projekte", "Projects"), feature: "projects", component: ProjectsSection },
];

function GatewayPanel({ ctx }: PanelProps<GatewayParams>) {
  const feats = features.value;
  // Before the hello arrives every section is offered (the routes answer or show their error).
  const available = SECTIONS.filter((s) => !s.feature || feats.size === 0 || feats.has(s.feature));
  const current = available.find((s) => s.id === ctx.params.section) ?? available[0] ?? SECTIONS[0]!;
  const [focus, setFocus] = useState<{ section: string; value: string } | null>(null);

  useEffect(() => {
    ctx.setTitle(current.id === "status" ? tr("Gateway", "Gateway") : `${tr("Gateway", "Gateway")} · ${current.label()}`);
  }, [current.id]);

  const go = (section: string, value?: string): void => {
    setFocus(value ? { section, value } : null);
    if (section !== ctx.params.section) ctx.updateParams({ section });
  };

  const onNavKey = (e: KeyboardEvent): void => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = available.findIndex((s) => s.id === current.id);
    const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1;
    const next = available[(i + step + available.length) % available.length];
    if (next) {
      go(next.id);
      (e.currentTarget as HTMLElement).querySelector<HTMLButtonElement>(`[data-section="${next.id}"]`)?.focus();
    }
  };

  const Body = current.component;
  return (
    <div class="mp-gateway">
      <nav class="mp-gateway-nav" role="tablist" aria-orientation="vertical" onKeyDown={onNavKey}>
        {available.map((s) => {
          const Icon = s.icon;
          const badge = s.badge?.();
          const on = s.id === current.id;
          return (
            <button key={s.id} type="button" role="tab" data-section={s.id} aria-selected={on} tabIndex={on ? 0 : -1} class={`mp-gateway-nav__item ${on ? "is-on" : ""}`} onClick={() => go(s.id)} title={s.label()}>
              <Icon size={16} />
              <span class="mp-gateway-nav__label">{s.label()}</span>
              {badge ? <span class={`mp-gateway-nav__badge is-${badge.tone}`}>{badge.n}</span> : null}
            </button>
          );
        })}
      </nav>
      <main class="mp-gateway-content">
        <Body key={current.id} visible={ctx.visible} go={go} focus={focus?.section === current.id ? focus.value : undefined} />
      </main>
    </div>
  );
}

definePanel<GatewayParams>({
  kind: "gateway",
  title: () => tr("Gateway", "Gateway"),
  icon: Server,
  component: GatewayPanel,
  placement: "center",
  singleton: true,
  minimumWidth: 300,
  initialWidth: 980,
  defaults: () => ({ section: "status" }),
  menu: {
    group: "gateway",
    order: 10,
    label: () => tr("Gateway", "Gateway"),
    description: () => tr("Status, Software, Kit, Einrichtung, Schlüssel, Konfiguration, Projekte", "Status, software, kit, setup, secrets, config, projects"),
  },
});
