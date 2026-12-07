// Commits: tokens/cost per git commit (requests belong to the next commit in their repository), uncommitted work,
// per-project grouping with links to the folder and Git panels (parity with iOS HistoryCommitsView).

import { BadgeCheck, FolderOpen, GitBranch, GitCommitHorizontal, Hourglass } from "lucide-preact";
import { useMemo, useState } from "preact/hooks";
import { fmtCompact, fmtDateTime, fmtNumber, tr } from "../../i18n.ts";
import { openFolder, openGit } from "../../shell/actions.ts";
import { ErrorBox, IconButton, Toggle } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";
import { TimeBars } from "./charts.tsx";
import { Card, Kpi, Loading, Placeholder } from "./parts.tsx";
import { COLORS, TOKEN_COLORS, historyGet, usd } from "./style.ts";
import type { Commits, StatsFilter } from "./types.ts";

const dayTime: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

function ProjectLinks({ project }: { project: string }) {
  return (
    <span class="mp-stats-links">
      <IconButton size="sm" icon={FolderOpen} label={tr("Ordner öffnen", "Open folder")} onClick={(e) => (e.stopPropagation(), openFolder(project))} />
      <IconButton size="sm" icon={GitBranch} label={tr("Git öffnen", "Open Git")} onClick={(e) => (e.stopPropagation(), openGit(project))} />
    </span>
  );
}

export function CommitsSection({ range, filter, reload }: { range: { from: number; to: number }; filter: StatsFilter; reload: number }) {
  const [all, setAll] = useState(false);
  const [project, setProject] = useState<string | null>(null);
  const { data, error, loading, reload: retry } = useAsync((signal) => historyGet<Commits>("commits", range, filter, all ? { all: 1 } : {}, signal), [JSON.stringify([range, filter, all, reload])]);

  const projects = useMemo(() => {
    const map = new Map<string, { name: string; commits: number; cost: number; total: number }>();
    for (const c of data?.commits ?? []) {
      const p = map.get(c.project) ?? { name: c.project_name, commits: 0, cost: 0, total: 0 };
      p.commits++;
      p.cost += c.cost;
      p.total += c.total;
      map.set(c.project, p);
    }
    return [...map.entries()].sort((a, b) => b[1].cost - a[1].cost);
  }, [data]);

  if (error && !data) return <ErrorBox error={error} onRetry={retry} />;
  if (!data) return <Loading />;

  const commits = project ? data.commits.filter((c) => c.project === project) : data.commits;
  const withWork = commits.filter((c) => c.requests > 0);
  const cost = withWork.reduce((a, c) => a + c.cost, 0);
  const uncommitted = project ? data.uncommitted.filter((u) => u.project === project) : data.uncommitted;
  const x0 = withWork.length ? Math.min(...withWork.map((c) => c.ts)) : range.from;
  const x1 = withWork.length ? Math.max(...withWork.map((c) => c.ts)) : range.to;
  const pad = Math.max(3_600_000, (x1 - x0) * 0.03);

  return (
    <div class={`mp-stats-commits ${loading ? "is-loading" : ""}`}>
      {projects.length > 1 ? (
        <nav class="mp-stats-projects">
          <button type="button" class={`mp-stats-projects__item ${project === null ? "is-active" : ""}`} onClick={() => setProject(null)}>
            <span class="grow">{tr("Alle Projekte", "All projects")}</span>
            <small class="num">{data.commits.length}</small>
          </button>
          {projects.map(([path, p]) => (
            <button key={path} type="button" class={`mp-stats-projects__item ${project === path ? "is-active" : ""}`} onClick={() => setProject(project === path ? null : path)} title={path}>
              <span class="grow truncate">{p.name}</span>
              <small class="num">{usd(p.cost)}</small>
            </button>
          ))}
        </nav>
      ) : null}
      <div class="mp-stats-grid">
        <Card span={3}>
          <div class="mp-stats-kpis">
            <Kpi value={fmtNumber(withWork.length)} caption={tr("Commits mit Agent", "Commits with agent")} icon={BadgeCheck} tint={COLORS.done} />
            <Kpi value={withWork.length ? usd(cost / withWork.length) : "–"} caption={tr("Ø je Commit", "Avg. per commit")} tint={COLORS.foam} />
            <Kpi value={withWork.length ? fmtCompact(withWork.reduce((a, c) => a + c.output, 0) / withWork.length) : "–"} caption={tr("Ø Output je Commit", "Avg. output per commit")} tint={TOKEN_COLORS.output} />
            <Kpi value={usd(cost)} caption={tr("Kosten committet", "Committed cost")} />
            <Kpi value={usd(uncommitted.reduce((a, u) => a + u.cost, 0))} caption={tr("noch nicht committet", "not committed yet")} tint={COLORS.tide} />
          </div>
          <Toggle checked={all} onChange={setAll} label={tr("Auch Commits ohne Agent-Anfragen", "Include commits without agent requests")} />
        </Card>
        {withWork.length > 1 ? (
          <Card span={3} title={tr("Kosten pro Commit", "Cost per commit")} icon={GitCommitHorizontal} tint={COLORS.foam}>
            <TimeBars
              height={150}
              x0={x0 - pad}
              x1={x1 + pad}
              minBarWidth={5}
              bars={withWork.map((c) => ({
                start: c.ts,
                end: c.ts,
                value: c.cost,
                color: COLORS.foam,
                tip: (
                  <>
                    <div class="mp-stats-tip__title">
                      {c.sha.slice(0, 7)} · {c.project_name}
                    </div>
                    <div class="mp-stats-tip__text">{c.subject}</div>
                    <div class="mp-stats-tip__row">
                      <span>{fmtDateTime(c.ts, dayTime)}</span>
                      <b class="num">{usd(c.cost)}</b>
                    </div>
                  </>
                ),
              }))}
              format={usd}
              timeLabel={(t) => fmtDateTime(t, { day: "numeric", month: "short" })}
            />
          </Card>
        ) : null}
        {uncommitted.length > 0 ? (
          <Card span={3} title={tr("Noch nicht committet", "Not committed yet")} icon={Hourglass} tint={COLORS.tide} subtitle={tr("Anfragen nach dem letzten Commit", "Requests after the last commit")}>
            <table class="mp-table mp-stats-table">
              <tbody>
                {uncommitted.map((u) => (
                  <tr key={u.project}>
                    <td>
                      <b>{u.project_name}</b>
                      <small class="faint mp-stats-block">{u.project}</small>
                    </td>
                    <td class="muted">
                      {u.requests} {tr("Anfragen seit", "requests since")} {fmtDateTime(u.since, dayTime)}
                    </td>
                    <td class="num">{fmtCompact(u.total)}</td>
                    <td class="num mp-stats-cost">{usd(u.cost)}</td>
                    <td class="mp-stats-actions-cell">
                      <ProjectLinks project={u.project} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : null}
        <Card span={3} title="Commits" icon={GitCommitHorizontal} subtitle={project ? projects.find(([p]) => p === project)?.[1].name : undefined}>
          {commits.length === 0 ? (
            <Placeholder icon={GitCommitHorizontal} title={tr("Keine Commits", "No commits")}>
              {tr("Im Zeitraum wurde in den Repositories der Agenten nichts committet.", "Nothing was committed in the agents' repositories in this range.")}
            </Placeholder>
          ) : (
            <table class="mp-table mp-stats-table">
              <thead>
                <tr>
                  <th>Commit</th>
                  <th>{tr("Nachricht", "Message")}</th>
                  <th class="num">{tr("Anfr.", "Req.")}</th>
                  <th class="num is-wide">Input</th>
                  <th class="num is-wide">Output</th>
                  <th class="num is-wide">Cache</th>
                  <th class="num">{tr("Kosten", "Cost")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {commits.map((c) => (
                  <tr key={`${c.project}|${c.sha}`} class={c.requests === 0 ? "is-dim" : ""}>
                    <td class="mp-stats-nowrap">
                      <span class="mono mp-stats-sha">{c.sha.slice(0, 7)}</span>
                      <small class="faint mp-stats-block">{fmtDateTime(c.ts, dayTime)}</small>
                    </td>
                    <td class="mp-stats-prompt-cell">
                      <div class="truncate">{c.subject ?? ""}</div>
                      <small class="truncate">
                        {c.project_name}
                        {c.author ? ` · ${c.author}` : ""}
                      </small>
                    </td>
                    <td class="num">{c.requests || "–"}</td>
                    <td class="num is-wide">{c.requests ? fmtCompact(c.input + c.cache_write) : ""}</td>
                    <td class="num is-wide">{c.requests ? fmtCompact(c.output) : ""}</td>
                    <td class="num is-wide">{c.requests ? fmtCompact(c.cache_read) : ""}</td>
                    <td class="num mp-stats-cost">{c.requests ? usd(c.cost) : <span class="faint">{tr("ohne Agent", "no agent")}</span>}</td>
                    <td class="mp-stats-actions-cell">
                      <ProjectLinks project={c.project} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}
