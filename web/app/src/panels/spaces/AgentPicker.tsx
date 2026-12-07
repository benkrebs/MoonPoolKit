// Agent kind chips (iOS AgentPicker): Shell (optional) + featured agents, more on demand.

import { SquareTerminal } from "lucide-preact";
import { useState } from "preact/hooks";
import { tr } from "../../i18n.ts";
import { agentIcon } from "../../lib/spaces-labels.ts";
import { AGENT_KINDS, MORE_AGENT_KINDS } from "../../lib/spaces-model.ts";

export function AgentPicker({ value, onValue, allowShell }: { value: string | null; onValue: (kind: string | null) => void; allowShell: boolean }) {
  const [more, setMore] = useState(value !== null && MORE_AGENT_KINDS.includes(value));
  const kinds = more ? [...AGENT_KINDS, ...MORE_AGENT_KINDS] : AGENT_KINDS;
  return (
    <div class="mp-spaces-agents">
      <div class="mp-spaces-agents__grid" role="radiogroup">
        {allowShell ? (
          <button type="button" role="radio" aria-checked={value === null} class={`mp-spaces-agent ${value === null ? "is-on" : ""}`} onClick={() => onValue(null)}>
            <SquareTerminal size={16} />
            <span>Shell</span>
          </button>
        ) : null}
        {kinds.map((kind) => {
          const Icon = agentIcon(kind);
          return (
            <button key={kind} type="button" role="radio" aria-checked={value === kind} class={`mp-spaces-agent ${value === kind ? "is-on" : ""}`} onClick={() => onValue(kind)}>
              <Icon size={16} />
              <span>{kind}</span>
            </button>
          );
        })}
      </div>
      <button type="button" class="mp-link mp-spaces-agents__more" onClick={() => setMore(!more)}>
        {more ? tr("Weniger", "Less") : tr("Weitere Agents", "More agents")}
      </button>
    </div>
  );
}
