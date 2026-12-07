// Config files: registry list grouped by tool, CodeMirror editor with highlighting, masked secret files with
// reveal toggle, live / manual validation with error line, save with ETag (409 conflict → reload / overwrite,
// 422 invalid → line marked).

import { useEffect, useMemo, useState } from "preact/hooks";
import { AlertTriangle, CheckCircle2, Eye, EyeOff, FileCode2, FilePlus2, FileText, Lock, RefreshCw, Save, ShieldCheck, Undo2, XOctagon } from "lucide-preact";
import { get, post, put } from "../../api/http.ts";
import { fmtBytes, fmtRelative, tr } from "../../i18n.ts";
import { openFile } from "../../shell/actions.ts";
import { home } from "../../state/store.ts";
import { Button, EmptyState, ErrorBox, IconButton, Pill, Spinner } from "../../ui/controls.tsx";
import { useAsync, useDebounced, useStoredState } from "../../ui/hooks.ts";
import { confirmDialog, DialogFrame, openDialog, toast } from "../../ui/overlay.tsx";
import { errorLine as parseErrorLine } from "../../lib/gatewayAdmin.ts";
import { errCode, errText, Notice, SectionShell, type SectionProps } from "./common.tsx";
import { ConfigEditor } from "./ConfigEditor.tsx";
import type { ConfigFile, ConfigFileInfo, ConfigValidation } from "./types.ts";

function groupedFiles(files: ConfigFileInfo[]): { title: string; files: ConfigFileInfo[] }[] {
  const out: { title: string; files: ConfigFileInfo[] }[] = [];
  for (const f of files) {
    let g = out.find((x) => x.title === f.tool);
    if (!g) out.push((g = { title: f.tool, files: [] }));
    g.files.push(f);
  }
  return out;
}

type ConflictChoice = "reload" | "overwrite";

function askConflict(name: string): Promise<ConflictChoice | undefined> {
  return openDialog<ConflictChoice>((close) => (
    <DialogFrame
      title={tr("Datei wurde geändert", "File was changed")}
      icon={AlertTriangle}
      onClose={() => close(undefined)}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant="danger" onClick={() => close("reload")}>
            {tr("Neu laden", "Reload")}
          </Button>
          <Button variant="primary" onClick={() => close("overwrite")}>
            {tr("Überschreiben", "Overwrite")}
          </Button>
        </>
      }
    >
      <p class="mp-dialog__message">
        {tr(
          `${name} wurde auf dem Mac geändert, seit du sie geöffnet hast. Neu laden verwirft deine Änderungen; Überschreiben ersetzt die Version auf dem Mac (eine Sicherung .moonpool.bak bleibt).`,
          `${name} was changed on the Mac since you opened it. Reload discards your changes; overwrite replaces the version on the Mac (a .moonpool.bak backup is kept).`,
        )}
      </p>
    </DialogFrame>
  ));
}

export function ConfigSection(_props: SectionProps) {
  const list = useAsync((signal) => get<{ files: ConfigFileInfo[] }>("/api/config/files", undefined, signal), []);
  const [selectedId, setSelectedId] = useStoredState<string | null>("gateway.config.file", null);
  const [file, setFile] = useState<ConfigFile | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [text, setText] = useState("");
  const [version, setVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [validation, setValidation] = useState<ConfigValidation | null>(null);
  const [invalid, setInvalid] = useState<{ message: string; line: number | null } | null>(null);
  const files = list.data?.files ?? [];
  const info = files.find((f) => f.id === selectedId) ?? null;
  const loaded = file?.content ?? null;
  const dirty = loaded !== null && text !== loaded;
  const debounced = useDebounced(text, 600);

  const load = async (id: string, withReveal: boolean): Promise<void> => {
    setLoading(true);
    setLoadError(null);
    setValidation(null);
    setInvalid(null);
    try {
      const f = await get<ConfigFile>("/api/config/file", { id, reveal: withReveal ? 1 : undefined });
      setFile(f);
      setText(f.content ?? "");
      setVersion((v) => v + 1);
    } catch (e) {
      setFile(null);
      setLoadError(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setReveal(false);
    setFile(null);
    if (selectedId) void load(selectedId, false);
  }, [selectedId]);

  // Live validation for the formats the gateway checks (JSON strict, env line by line).
  useEffect(() => {
    if (!file || file.content === null) return;
    if (file.format !== "json" && file.format !== "env") return;
    // Wait until typing settles (also skips the previous file's text right after switching).
    if (debounced !== text) return;
    if (debounced === loaded && validation) return;
    const ctrl = new AbortController();
    void post<ConfigValidation>("/api/config/validate", { format: file.format, content: debounced }).then(
      (r) => {
        if (!ctrl.signal.aborted) setValidation(r);
      },
      () => {},
    );
    return () => ctrl.abort();
  }, [debounced, file?.id, version]);

  const select = async (id: string): Promise<void> => {
    if (id === selectedId) return;
    if (dirty && !(await confirmDialog({ title: tr("Änderungen verwerfen?", "Discard changes?"), confirm: tr("Verwerfen", "Discard"), danger: true }))) return;
    setSelectedId(id);
  };

  const toggleReveal = async (): Promise<void> => {
    if (!selectedId) return;
    if (dirty && !(await confirmDialog({ title: tr("Änderungen verwerfen?", "Discard changes?"), confirm: tr("Verwerfen", "Discard"), danger: true }))) return;
    const next = !reveal;
    setReveal(next);
    await load(selectedId, next);
  };

  const validate = async (): Promise<void> => {
    if (!file) return;
    try {
      const r = await post<ConfigValidation>("/api/config/validate", { format: file.format, content: text });
      setValidation(r);
      if (r.ok) toast(r.validated ? tr(`Gültiges ${file.format.toUpperCase()}`, `Valid ${file.format.toUpperCase()}`) : tr("Format wird nicht geprüft", "Format is not validated"), "success", 1800);
    } catch (e) {
      toast(e, "error");
    }
  };

  const save = async (etag: string | null = file?.etag ?? null): Promise<void> => {
    if (!file || !info || saving) return;
    setSaving(true);
    setInvalid(null);
    try {
      const r = await put<{ etag: string }>("/api/config/file", { id: file.id, content: text, etag });
      setFile({ ...file, content: text, etag: r.etag, exists: true });
      toast(tr(`${info.name} gesichert`, `${info.name} saved`), "success", 1800);
      list.reload();
    } catch (e) {
      const code = errCode(e);
      if (code === "conflict") {
        const choice = await askConflict(info.name);
        if (choice === "reload") await load(file.id, reveal);
        if (choice === "overwrite") {
          try {
            const fresh = await get<ConfigFile>("/api/config/file", { id: file.id, reveal: reveal ? 1 : undefined });
            setSaving(false);
            await save(fresh.etag);
            return;
          } catch (e2) {
            toast(e2, "error");
          }
        }
      } else if (code === "invalid") {
        const message = errText(e);
        setInvalid({ message, line: parseErrorLine(message) });
      } else {
        toast(errText(e), "error");
      }
    } finally {
      setSaving(false);
    }
  };

  const discard = async (): Promise<void> => {
    if (!file || !(await confirmDialog({ title: tr("Änderungen verwerfen?", "Discard changes?"), confirm: tr("Verwerfen", "Discard"), danger: true }))) return;
    await load(file.id, reveal);
  };

  const errLine = invalid?.line ?? (validation && !validation.ok ? (validation.error?.line ?? parseErrorLine(validation.error?.message)) : null);
  const groups = useMemo(() => groupedFiles(files), [files]);
  const absPath = info ? info.path.replace(/^~(?=\/|$)/, home.value) : null;

  return (
    <SectionShell
      icon={FileCode2}
      title={tr("Konfiguration", "Configuration")}
      subtitle={tr("Einstellungsdateien von Gateway, Agenten und Werkzeugen", "Settings files of the gateway, agents and tools")}
      actions={<IconButton icon={RefreshCw} label={tr("Liste aktualisieren", "Refresh list")} busy={list.loading} onClick={list.reload} />}
    >
      {list.error && !list.data ? <ErrorBox error={list.error} onRetry={list.reload} /> : null}
      <div class="mp-gateway-config">
        <nav class="mp-gateway-config__list">
          {list.loading && !list.data ? <Spinner /> : null}
          {list.data && files.length === 0 ? <EmptyState icon={FileText} title={tr("Keine Dateien", "No files")} /> : null}
          {groups.map((g) => (
            <div key={g.title} class="mp-gateway-config__group">
              <div class="mp-gateway-config__grouptitle">{g.title}</div>
              {g.files.map((f) => (
                <button key={f.id} type="button" class={`mp-list-item mp-gateway-config__item ${f.id === selectedId ? "is-selected" : ""}`} onClick={() => void select(f.id)} title={f.description ?? f.path}>
                  {f.secret ? <Lock size={13} class="mp-gateway-warn" /> : f.exists ? <FileText size={13} /> : <FilePlus2 size={13} class="faint" />}
                  <span class="mp-gateway-config__itemtext">
                    <span class="truncate">{f.name}</span>
                    <span class="faint truncate mp-gateway-small">{f.exists ? f.path : tr("noch nicht vorhanden", "does not exist yet")}</span>
                  </span>
                  <Pill tone="neutral">{f.format}</Pill>
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div class="mp-gateway-config__editor">
          {!info ? (
            <EmptyState icon={FileCode2} title={tr("Datei wählen", "Choose a file")}>
              {tr("Links eine Konfigurationsdatei auswählen.", "Pick a configuration file on the left.")}
            </EmptyState>
          ) : (
            <>
              <div class="mp-gateway-config__bar">
                <div class="mp-gateway-config__title">
                  <strong class="truncate">
                    {info.name}
                    {dirty ? <span class="mp-gateway-dirty"> ●</span> : null}
                  </strong>
                  <span class="faint truncate mp-gateway-small" title={info.path}>
                    {info.path}
                    {info.size !== null ? ` · ${fmtBytes(info.size)}` : ""}
                    {info.mtime ? ` · ${fmtRelative(info.mtime)}` : ""}
                  </span>
                </div>
                <span class="mp-spacer" />
                <Pill tone="neutral">{info.format.toUpperCase()}</Pill>
                {info.secret ? (
                  <Button size="sm" variant="ghost" icon={reveal ? EyeOff : Eye} onClick={() => void toggleReveal()}>
                    {reveal ? tr("Verbergen", "Hide") : tr("Inhalt anzeigen", "Reveal")}
                  </Button>
                ) : null}
                {absPath && !info.secret && info.exists ? (
                  <IconButton size="sm" icon={FileText} label={tr("Im Datei-Editor öffnen", "Open in file editor")} onClick={() => openFile(absPath, { mode: "edit" })} />
                ) : null}
                <IconButton size="sm" icon={ShieldCheck} label={tr("Prüfen", "Validate")} disabled={!file || file.content === null} onClick={() => void validate()} />
                <IconButton size="sm" icon={Undo2} label={tr("Verwerfen", "Discard")} disabled={!dirty} onClick={() => void discard()} />
                <Button size="sm" variant="primary" icon={Save} busy={saving} disabled={!file || file.content === null || (!dirty && file.exists)} onClick={() => void save()} title="⌘S">
                  {tr("Sichern", "Save")}
                </Button>
              </div>
              {info.secret && file?.content !== null && file ? (
                <Notice tone="warning" icon={Lock}>
                  {tr("Enthält Geheimnisse – nicht teilen, keine Bildschirmfotos.", "Contains secrets – do not share, no screenshots.")}
                </Notice>
              ) : null}
              {file && !file.exists ? <Notice tone="info" icon={FilePlus2}>{tr("Die Datei existiert noch nicht und wird beim Sichern angelegt.", "The file does not exist yet and is created on save.")}</Notice> : null}
              {invalid ? (
                <Notice tone="danger" icon={XOctagon}>
                  {invalid.message}
                </Notice>
              ) : validation ? (
                validation.ok ? (
                  <Notice tone={validation.validated ? "success" : "info"} icon={CheckCircle2}>
                    {validation.validated ? tr(`Gültiges ${info.format.toUpperCase()}`, `Valid ${info.format.toUpperCase()}`) : tr("Format wird nicht geprüft – wird unverändert gespeichert.", "Format is not validated – saved as is.")}
                  </Notice>
                ) : (
                  <Notice tone="danger" icon={XOctagon}>
                    {validation.error?.line ? tr(`Zeile ${validation.error.line}: `, `Line ${validation.error.line}: `) : ""}
                    {validation.error?.message ?? tr("ungültig", "invalid")}
                  </Notice>
                )
              ) : null}
              <div class="mp-gateway-config__body">
                {loading ? (
                  <EmptyState title={<Spinner />} />
                ) : loadError ? (
                  <ErrorBox error={loadError} onRetry={() => selectedId && void load(selectedId, reveal)} />
                ) : file && file.content === null ? (
                  <EmptyState
                    icon={Lock}
                    title={tr("Enthält Geheimnisse", "Contains secrets")}
                    action={
                      <Button icon={Eye} onClick={() => void toggleReveal()}>
                        {tr("Inhalt anzeigen", "Reveal content")}
                      </Button>
                    }
                  >
                    {tr(
                      `${info.name} enthält Schlüssel oder Tokens. Der Inhalt wird erst geladen, wenn du ihn anzeigen lässt – achte darauf, wer mitliest.`,
                      `${info.name} contains keys or tokens. The content is only loaded when you reveal it – mind who is watching.`,
                    )}
                  </EmptyState>
                ) : file ? (
                  <ConfigEditor
                    key={`${file.id}-${version}`}
                    content={file.content ?? ""}
                    format={file.format}
                    path={file.path}
                    errorLine={errLine}
                    onChange={(doc) => {
                      setText(doc);
                      if (invalid) setInvalid(null);
                    }}
                    onSave={() => void save()}
                  />
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>
    </SectionShell>
  );
}
