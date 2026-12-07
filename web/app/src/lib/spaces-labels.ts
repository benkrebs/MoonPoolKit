// Localized labels and icons shared by the Spaces, Terminal and Snippets panels (needs i18n/lucide, so it is not
// part of the node-tested pure model).

import type { LucideIcon } from "lucide-preact";
import { Code2, Cpu, Diamond, Sparkle, SquareTerminal, WandSparkles } from "lucide-preact";
import { fmtCompact, fmtCost, tr } from "../i18n.ts";
import type { SortMode, StatusFilter, Totals } from "./spaces-model.ts";

export function statusLabel(status: string | null | undefined): string {
  switch (status) {
    case "working":
      return tr("arbeitet", "working");
    case "blocked":
      return tr("wartet", "waiting");
    case "done":
      return tr("fertig", "done");
    case "idle":
      return tr("bereit", "ready");
    case "unknown":
      return tr("unbekannt", "unknown");
    default:
      return tr("Shell", "shell");
  }
}

export function filterLabel(status: StatusFilter): string {
  switch (status) {
    case "working":
      return tr("Arbeitet", "Working");
    case "blocked":
      return tr("Wartet", "Waiting");
    case "done":
      return tr("Fertig", "Done");
    case "idle":
      return tr("Bereit", "Ready");
  }
}

export function sortLabel(mode: SortMode): string {
  switch (mode) {
    case "herdr":
      return tr("herdr-Reihenfolge", "herdr order");
    case "recent":
      return tr("Zuletzt geöffnet", "Recently opened");
    case "activity":
      return tr("Letzte Aktivität", "Last activity");
    case "status":
      return tr("Status (wartet zuerst)", "Status (waiting first)");
    case "name":
      return tr("Name", "Name");
    case "tokens":
      return tr("Tokens", "Tokens");
  }
}

export function agentIcon(agent: string | null | undefined): LucideIcon {
  switch (agent) {
    case null:
    case undefined:
    case "":
      return SquareTerminal;
    case "claude":
      return Sparkle;
    case "codex":
      return Code2;
    case "omp":
    case "pi":
      return WandSparkles;
    case "gemini":
      return Diamond;
    default:
      return Cpu;
  }
}

/** "12,3k · 0,42 $" (cost only when known). */
export function totalsText(t: Totals, withCost = true): string {
  if (t.count === 0) return "";
  const parts = [fmtCompact(t.total)];
  if (withCost && t.cost !== null) parts.push(fmtCost(t.cost));
  return parts.join(" · ");
}

export function totalsTitle(t: Totals): string {
  if (t.count === 0) return tr("Keine Token-Daten", "No token data");
  const lines = [`${tr("Tokens", "Tokens")}: ${fmtCompact(t.total)}`];
  if (t.cost !== null) lines.push(`${tr("Kosten", "Cost")}: ${fmtCost(t.cost)}`);
  if (t.context !== null) lines.push(`${tr("Kontext", "Context")}: ${fmtCompact(t.context)}`);
  return lines.join("\n");
}
