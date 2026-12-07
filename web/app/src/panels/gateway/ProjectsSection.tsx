// New project: defaults from the gateway (base folder, GitHub owners, templates, Coolify), form → project job with
// live log, then result links and "open folder" / "open in herdr".

import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { AlertTriangle, Cloud, Code2, Eye, FolderOpen, FolderPlus, Kanban, PlusSquare, RefreshCw, Rocket } from "lucide-preact";
import { get, post } from "../../api/http.ts";
import { herdrCall } from "../../api/socket.ts";
import { tr } from "../../i18n.ts";
import { openFolder } from "../../shell/actions.ts";
import { sessions } from "../../state/store.ts";
import { Button, EmptyState, ErrorBox, IconButton, Input, Section, Segmented, Select, Spinner, Toggle } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";
import { toast } from "../../ui/overlay.tsx";
import { isValidBundleId, isValidProjectName } from "../../lib/gatewayAdmin.ts";
import { errText, ExtLink, isRunning, JobLog, KV, Notice, SectionShell, usePoll, type SectionProps } from "./common.tsx";
import type { Job, ProjectDefaults, ProjectResult } from "./types.ts";

interface Form {
  name: string;
  baseDir: string;
  owner: string;
  private: boolean;
  template: string;
  bundleId: string;
  coolify: boolean;
  openInHerdr: boolean;
}

function resultRows(result: ProjectResult, repoUrl: string | null): [ComponentChildren, ComponentChildren][] {
  const rows: [ComponentChildren, ComponentChildren][] = [];
  if (result.dir) rows.push([tr("Ordner", "Folder"), <code>{result.dir}</code>]);
  if (repoUrl)
    rows.push([
      tr("Repository", "Repository"),
      <ExtLink href={repoUrl}>
        <Code2 size={12} /> {result.repo ?? repoUrl}
      </ExtLink>,
    ]);
  if (result.project_url)
    rows.push([
      tr("Project-Board", "Project board"),
      <ExtLink href={result.project_url}>
        <Kanban size={12} /> {result.project_url}
      </ExtLink>,
    ]);
  if (result.coolify_url)
    rows.push([
      "Coolify",
      <ExtLink href={result.coolify_url}>
        <Cloud size={12} /> {result.coolify_url}
      </ExtLink>,
    ]);
  return rows;
}

function projectResult(job: Job | null): ProjectResult | null {
  const r = job?.result;
  return r && typeof r === "object" ? r : null;
}

export function ProjectsSection({ visible }: SectionProps) {
  const defaults = useAsync((signal) => get<ProjectDefaults>("/api/projects/defaults", undefined, signal), []);
  const d = defaults.data;
  const [form, setForm] = useState<Form>({ name: "", baseDir: "", owner: "", private: true, template: "base", bundleId: "", coolify: false, openInHerdr: true });
  const [job, setJob] = useState<Job | null>(null);
  const [submitted, setSubmitted] = useState<Form | null>(null);
  const [creating, setCreating] = useState(false);
  const [opening, setOpening] = useState(false);
  const running = isRunning(job);

  usePoll(
    () => {
      if (!job) return;
      void get<{ job: Job | null }>("/api/projects/job", { id: job.id }).then(
        (r) => {
          if (r.job) setJob(r.job);
        },
        () => {},
      );
    },
    visible && running,
    1200,
  );

  const set = <K extends keyof Form>(key: K, value: Form[K]): void => setForm((f) => ({ ...f, [key]: value }));
  const owner = form.owner || d?.owner || "";
  const coolifyAvailable = !!d?.coolify && (!form.private || d.coolify_private);
  const nameProblem = form.name && !isValidProjectName(form.name) ? tr("Buchstaben, Ziffern, Punkt, Binde- und Unterstrich; ohne Leerzeichen.", "Letters, digits, dot, dash and underscore; no spaces.") : null;
  const bundleProblem = form.template === "ios" && form.bundleId && !isValidBundleId(form.bundleId) ? tr("Bundle-ID im Format de.firma.app.", "Bundle id like com.company.app.") : null;
  const valid = isValidProjectName(form.name) && !bundleProblem && !(form.template === "ios" && !form.bundleId);
  const base = form.baseDir.trim() || d?.base_dir || "~/dev";
  const defaultSession = sessions.value.find((s) => s.default)?.name ?? sessions.value[0]?.name ?? null;

  const create = async (): Promise<void> => {
    if (!valid || !d) return;
    setCreating(true);
    try {
      const body = {
        name: form.name,
        ...(form.baseDir.trim() ? { base_dir: form.baseDir.trim() } : {}),
        ...(d.github && owner ? { owner } : {}),
        visibility: form.private ? "private" : "public",
        template: form.template,
        ...(form.template === "ios" && form.bundleId ? { bundle_id: form.bundleId } : {}),
        coolify: coolifyAvailable && form.coolify,
        open_in_herdr: form.openInHerdr,
      };
      const r = await post<{ job: Job }>("/api/projects", body);
      setJob(r.job);
      setSubmitted(form);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setCreating(false);
    }
  };

  const openTab = async (dir: string): Promise<void> => {
    if (!defaultSession) return;
    setOpening(true);
    try {
      await herdrCall(defaultSession, "workspace.create", { cwd: dir, label: submitted?.name ?? undefined, focus: true });
      toast(tr("In herdr geöffnet", "Opened in herdr"), "success");
    } catch (e) {
      toast(e, "error");
    } finally {
      setOpening(false);
    }
  };

  const result = projectResult(job);
  const repoUrl = result?.url ?? (result?.repo ? `https://github.com/${result.repo}` : null);

  return (
    <SectionShell
      icon={FolderPlus}
      title={tr("Neues Projekt", "New project")}
      subtitle={tr("Repository, Vorlage, Projekt-Board und optional Coolify – auf dem Mac angelegt", "Repository, template, project board and optionally Coolify – created on the Mac")}
      actions={<IconButton icon={RefreshCw} label={tr("Vorgaben neu laden", "Reload defaults")} busy={defaults.loading} onClick={defaults.reload} />}
    >
      {defaults.error && !d ? <ErrorBox error={defaults.error} onRetry={defaults.reload} /> : null}
      {!d && defaults.loading ? <EmptyState icon={FolderPlus} title={<Spinner />} /> : null}
      {d ? (
        <div class="mp-gateway-project">
          <form
            class="mp-gateway-project__form"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <Section title={tr("Name", "Name")}>
              <Input value={form.name} onValue={(v) => set("name", v.trim())} placeholder={tr("mein-projekt", "my-project")} autoFocus disabled={running} />
              {nameProblem ? <Notice tone="warning">{nameProblem}</Notice> : <div class="faint mp-gateway-small mp-gateway-hint">{tr("Ordner", "Folder")} <code>{`${base}/${form.name || "…"}`}</code></div>}
            </Section>

            <Section title="GitHub">
              {d.github ? (
                <div class="mp-gateway-formgrid">
                  <label>{tr("Owner", "Owner")}</label>
                  <Select value={owner} options={d.owners.map((o) => ({ value: o, label: o }))} onValue={(v) => set("owner", v)} label="Owner" disabled={running} />
                  <label>{tr("Sichtbarkeit", "Visibility")}</label>
                  <Segmented
                    size="sm"
                    value={form.private ? "private" : "public"}
                    options={[
                      { value: "private", label: tr("Privat", "Private") },
                      { value: "public", label: tr("Öffentlich", "Public") },
                    ]}
                    onValue={(v) => setForm((f) => ({ ...f, private: v === "private", coolify: v === "private" && !d.coolify_private ? false : f.coolify }))}
                  />
                </div>
              ) : (
                <Notice tone="warning" icon={AlertTriangle}>
                  {tr("GitHub CLI nicht angemeldet – das Projekt wird nur lokal angelegt. Anmelden: Einrichtung → Konten.", "GitHub CLI not signed in – the project is created locally only. Sign in: Setup → Accounts.")}
                </Notice>
              )}
            </Section>

            <Section title={tr("Vorlage", "Template")}>
              <div class="mp-gateway-templates">
                {d.templates.map((t) => (
                  <button key={t.id} type="button" class={`mp-gateway-template ${form.template === t.id ? "is-selected" : ""}`} disabled={running} onClick={() => set("template", t.id)}>
                    <strong>{t.name}</strong>
                    {t.description ? <span class="muted mp-gateway-small">{t.description}</span> : null}
                  </button>
                ))}
              </div>
              {form.template === "ios" ? (
                <div class="mp-gateway-formgrid">
                  <label>Bundle-ID</label>
                  <Input value={form.bundleId} onValue={(v) => set("bundleId", v.trim())} placeholder="de.example.app" disabled={running} />
                </div>
              ) : null}
              {bundleProblem ? <Notice tone="warning">{bundleProblem}</Notice> : null}
            </Section>

            <Section title={tr("Optionen", "Options")}>
              <div class="col mp-gateway-gap">
                <Toggle checked={coolifyAvailable && form.coolify} disabled={!coolifyAvailable || running} onChange={(v) => set("coolify", v)} label={tr("Coolify-App anlegen", "Create Coolify app")} />
                <div class="faint mp-gateway-small">
                  {!d.coolify
                    ? tr("Coolify ist nicht konfiguriert (Schlüssel COOLIFY_URL und COOLIFY_TOKEN).", "Coolify is not configured (keys COOLIFY_URL and COOLIFY_TOKEN).")
                    : coolifyAvailable
                      ? tr("Coolify deployt das Repository (Vorlage Web: Dockerfile + Compose).", "Coolify deploys the repository (web template: Dockerfile + Compose).")
                      : tr("Für private Repositories braucht Coolify eine GitHub-App (Schlüssel COOLIFY_GITHUB_APP_UUID).", "For private repositories Coolify needs a GitHub app (key COOLIFY_GITHUB_APP_UUID).")}
                </div>
                <Toggle checked={form.openInHerdr} disabled={running} onChange={(v) => set("openInHerdr", v)} label={tr("In herdr öffnen", "Open in herdr")} />
                <div class="mp-gateway-formgrid">
                  <label>{tr("Basisordner", "Base folder")}</label>
                  <Input value={form.baseDir} onValue={(v) => set("baseDir", v)} placeholder={d.base_dir} disabled={running} />
                </div>
              </div>
            </Section>

            <div class="row mp-gateway-gap">
              <Button type="submit" variant="primary" icon={Rocket} busy={creating || running} disabled={!valid}>
                {tr("Anlegen", "Create")}
              </Button>
              {form.template === "ios" && !form.bundleId ? <span class="faint mp-gateway-small">{tr("Bundle-ID fehlt", "Bundle id missing")}</span> : null}
            </div>
          </form>

          <div class="mp-gateway-project__result">
            {!job ? (
              <EmptyState icon={Rocket} title={tr("Noch kein Projekt angelegt", "No project created yet")}>
                {tr("Der Mac führt new-project.sh aus dem MoonPoolKit aus; Protokoll und Ergebnis erscheinen hier.", "The Mac runs new-project.sh from MoonPoolKit; log and result appear here.")}
              </EmptyState>
            ) : (
              <>
                <JobLog job={job} title={submitted?.name ?? tr("Projekt", "Project")} doneText={tr("Projekt angelegt", "Project created")} maxHeight={360} />
                {result && job.state !== "failed" ? (
                  <Section title={tr("Ergebnis", "Result")} icon={Rocket}>
                    {result.dry_run ? (
                      <Notice tone="info" icon={Eye}>
                        {tr("Probelauf – nichts wurde angelegt.", "Dry run – nothing was created.")}
                      </Notice>
                    ) : null}
                    {(result.warnings ?? []).map((w) => (
                      <Notice key={w} tone="warning" icon={AlertTriangle}>
                        {w}
                      </Notice>
                    ))}
                    <KV rows={resultRows(result, repoUrl)} />
                    {result.dir ? (
                      <div class="row mp-gateway-gap">
                        <Button icon={FolderOpen} onClick={() => result.dir && openFolder(result.dir)}>
                          {tr("Ordner öffnen", "Open folder")}
                        </Button>
                        {!submitted?.openInHerdr && defaultSession ? (
                          <Button icon={PlusSquare} busy={opening} onClick={() => result.dir && void openTab(result.dir)}>
                            {tr("In neuem herdr-Workspace öffnen", "Open in new herdr workspace")}
                          </Button>
                        ) : submitted?.openInHerdr ? (
                          <span class="muted mp-gateway-small">{tr("In herdr geöffnet", "Opened in herdr")}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </Section>
                ) : null}
                {!running ? (
                  <Button
                    variant="ghost"
                    icon={FolderPlus}
                    onClick={() => {
                      setJob(null);
                      setSubmitted(null);
                      setForm((f) => ({ ...f, name: "", bundleId: "" }));
                    }}
                  >
                    {tr("Weiteres Projekt anlegen", "Create another project")}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
    </SectionShell>
  );
}
