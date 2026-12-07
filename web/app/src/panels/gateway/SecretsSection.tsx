// Secrets (`secrets.env`): slots per group with set / missing state and masked preview, inline set / replace with
// password inputs (reveal toggle), key file upload, import from existing configs, custom keys. Values are sent only,
// never logged, and cleared from component state right after saving.

import { useEffect, useRef, useState } from "preact/hooks";
import { CheckCircle2, CircleDashed, Download, Eye, EyeOff, FileKey, HelpCircle, KeyRound, Plus, RefreshCw, Trash2, Upload } from "lucide-preact";
import { get, post, put } from "../../api/http.ts";
import { tr } from "../../i18n.ts";
import { Button, EmptyState, ErrorBox, IconButton, Section, Spinner } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";
import { confirmDialog, openMenu, toast } from "../../ui/overlay.tsx";
import { bytesToBase64, isAccountCredential, isValidKeyFileName, isValidSecretKey } from "../../lib/gatewayAdmin.ts";
import { errStatus, errText, ExtLink, Notice, SectionShell, type SectionProps } from "./common.tsx";
import type { SecretSlot, SecretsStatus } from "./types.ts";

const MAX_FILE = 64 * 1024;

function statusText(set: boolean, preview: string | null | undefined): string {
  if (!set) return tr("fehlt", "missing");
  return preview || tr("gesetzt", "set");
}

function slotStatus(slot: SecretSlot): string {
  if (slot.set && slot.value) return slot.kind === "file" ? (slot.value.split("/").pop() ?? slot.value) : slot.value;
  return statusText(slot.set, slot.preview);
}

/** Password / text field with reveal toggle; Enter submits, Escape cancels. */
function SecretInput({ hidden, initial, placeholder, onSubmit, onCancel, busy, url }: { hidden: boolean; initial?: string; placeholder: string; onSubmit: (v: string) => void; onCancel: () => void; busy: boolean; url?: boolean }) {
  const [value, setValue] = useState(initial ?? "");
  const [reveal, setReveal] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <form
      class="mp-gateway-secretform"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onSubmit(value.trim());
      }}
    >
      <label class="mp-input mp-gateway-secretform__input">
        <input
          ref={ref}
          type={hidden && !reveal ? "password" : url ? "url" : "text"}
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          spellcheck={false}
          onInput={(e) => setValue((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onCancel();
          }}
        />
      </label>
      {hidden ? <IconButton size="sm" icon={reveal ? EyeOff : Eye} label={reveal ? tr("Verbergen", "Hide") : tr("Anzeigen", "Reveal")} active={reveal} onClick={() => setReveal(!reveal)} /> : null}
      <Button size="sm" variant="primary" type="submit" busy={busy} disabled={!value.trim()}>
        {tr("Sichern", "Save")}
      </Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>
        {tr("Abbrechen", "Cancel")}
      </Button>
    </form>
  );
}

export function SecretsSection({ focus }: SectionProps) {
  const secrets = useAsync((signal) => get<SecretsStatus>("/api/secrets", undefined, signal), []);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newKey, setNewKey] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadKey = useRef<string | null>(null);
  const highlight = new Set((focus ?? "").split(",").filter(Boolean));
  const data = secrets.data;
  const slots = (data?.slots ?? []).filter((s) => !isAccountCredential(s.key));
  const custom = (data?.custom ?? []).filter((s) => !isAccountCredential(s.key));

  useEffect(() => {
    const first = slots.find((s) => highlight.has(s.key));
    if (first) document.getElementById(`mp-gateway-secret-${first.key}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focus, data !== undefined]);

  const save = async (values: Record<string, string | null>): Promise<boolean> => {
    setBusy(true);
    try {
      secrets.setData(await put<SecretsStatus>("/api/secrets", { values }));
      toast(tr("Gespeichert", "Saved"), "success", 1800);
      return true;
    } catch (e) {
      toast(errText(e), "error");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const remove = async (key: string): Promise<void> => {
    const ok = await confirmDialog({
      title: tr(`${key} löschen?`, `Delete ${key}?`),
      message: tr("Der Wert wird aus secrets.env entfernt. Werkzeuge, die ihn brauchen, fallen auf ihre eigene Konfiguration zurück.", "The value is removed from secrets.env. Tools that need it fall back to their own configuration."),
      confirm: tr("Löschen", "Delete"),
      danger: true,
    });
    if (ok) await save({ [key]: null });
  };

  const importFrom = async (source: string): Promise<void> => {
    setBusy(true);
    try {
      const before = new Set(slots.filter((s) => s.set).map((s) => s.key));
      const next = await post<SecretsStatus>("/api/secrets/import", { source });
      secrets.setData(next);
      const added = next.imported?.length ?? next.slots.filter((s) => s.set && !before.has(s.key)).length;
      toast(added === 0 ? tr("Keine neuen Werte gefunden.", "No new values found.") : added === 1 ? tr("1 Wert übernommen.", "1 value imported.") : tr(`${added} Werte übernommen.`, `${added} values imported.`), added > 0 ? "success" : "info");
    } catch (e) {
      toast(errStatus(e) === 404 ? tr("Keine Quelle gefunden.", "No source found.") : errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (file: File): Promise<void> => {
    const key = uploadKey.current;
    uploadKey.current = null;
    if (!key) return;
    if (file.size > MAX_FILE) {
      toast(tr("Die Datei ist zu groß für einen Schlüssel (max. 64 KB).", "The file is too large for a key (max. 64 KB)."), "error");
      return;
    }
    if (!isValidKeyFileName(file.name)) {
      toast(tr("Ungültiger Dateiname (Buchstaben, Ziffern, . _ -).", "Invalid file name (letters, digits, . _ -)."), "error");
      return;
    }
    setBusy(true);
    try {
      const content_base64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
      secrets.setData(await post<SecretsStatus>("/api/secrets/file", { key, name: file.name, content_base64 }));
      toast(tr("Datei gespeichert", "File saved"), "success");
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const pickFile = (key: string): void => {
    uploadKey.current = key;
    if (fileInput.current) {
      fileInput.current.value = "";
      fileInput.current.click();
    }
  };

  const groups: { name: string; slots: SecretSlot[] }[] = [];
  for (const s of slots) {
    const name = s.group ?? tr("Weitere", "Other");
    let g = groups.find((x) => x.name === name);
    if (!g) groups.push((g = { name, slots: [] }));
    g.slots.push(s);
  }

  const keyTrim = newKey.trim();
  const keyProblem = !keyTrim
    ? null
    : !isValidSecretKey(keyTrim)
      ? tr("Nur A–Z, 0–9 und _, beginnend mit einem Buchstaben.", "Only A–Z, 0–9 and _, starting with a letter.")
      : isAccountCredential(keyTrim)
        ? tr("Konto-Anmeldungen (Claude.ai, OAuth-Tokens) speichert MoonPool nicht – melde dich im Terminal direkt beim Anbieter an.", "MoonPool does not store account logins (Claude.ai, OAuth tokens) – sign in with the vendor in the terminal.")
        : slots.some((s) => s.key === keyTrim)
          ? tr("Dieser Schlüssel hat bereits einen eigenen Eintrag oben.", "This key already has its own slot above.")
          : null;

  return (
    <SectionShell
      icon={KeyRound}
      title={tr("Schlüssel", "Secrets")}
      subtitle={data?.file ? <code>{data.file}</code> : null}
      actions={
        <>
          <Button
            icon={Download}
            disabled={busy || !data}
            onClick={(e) =>
              openMenu(e.currentTarget as HTMLElement, [
                { label: tr("App Store Connect (appconnect)", "App Store Connect (appconnect)"), onSelect: () => void importFrom("appconnect") },
                { label: "asc-feedback (.env)", onSelect: () => void importFrom("asc-feedback") },
                { label: "testflight-upload (.env)", onSelect: () => void importFrom("testflight-upload") },
              ], { alignRight: true })
            }
          >
            {tr("Importieren", "Import")}
          </Button>
          <IconButton icon={RefreshCw} label={tr("Aktualisieren", "Refresh")} busy={secrets.loading} onClick={secrets.reload} />
        </>
      }
    >
      <input
        ref={fileInput}
        type="file"
        hidden
        onChange={(e) => {
          const f = (e.currentTarget as HTMLInputElement).files?.[0];
          if (f) void onFile(f);
        }}
      />
      {secrets.error && !data ? <ErrorBox error={secrets.error} onRetry={secrets.reload} /> : null}
      {!data && secrets.loading ? <EmptyState icon={KeyRound} title={<Spinner />} /> : null}
      {data ? (
        <>
          <div class="mp-gateway-grid is-wide">
            {groups.map((g) => (
              <Section key={g.name} title={g.name} icon={KeyRound}>
                <ul class="mp-gateway-secrets">
                  {g.slots.map((slot) => {
                    const hidden = slot.secret || slot.kind === "password";
                    return (
                      <li key={slot.key} id={`mp-gateway-secret-${slot.key}`} class={highlight.has(slot.key) ? "is-focus" : ""}>
                        <div class="mp-gateway-secrets__row">
                          {slot.set ? <CheckCircle2 size={14} class="mp-gateway-ok" /> : <CircleDashed size={14} class="mp-gateway-warn" />}
                          <div class="mp-gateway-secrets__main">
                            <div class="row mp-gateway-gap-sm">
                              <strong>{slot.label}</strong>
                              <code class="faint mp-gateway-small">{slot.key}</code>
                            </div>
                            {slot.help ? <div class="muted mp-gateway-small">{slot.help}</div> : null}
                            {slot.used_by?.length ? (
                              <div class="faint mp-gateway-small">
                                {tr("Verwendet von", "Used by")}: {slot.used_by.join(", ")}
                              </div>
                            ) : null}
                          </div>
                          <code class={`mp-gateway-secrets__val ${slot.set ? "faint" : "mp-gateway-warn"}`} title={slotStatus(slot)}>
                            {slotStatus(slot)}
                          </code>
                          <div class="row mp-gateway-gap-sm mp-gateway-secrets__actions">
                            {slot.kind === "file" ? (
                              <Button size="sm" icon={Upload} disabled={busy} onClick={() => pickFile(slot.key)}>
                                {slot.set ? tr("Datei ersetzen", "Replace file") : tr("Datei wählen …", "Choose file …")}
                              </Button>
                            ) : (
                              <Button size="sm" disabled={busy} onClick={() => setEditing(editing === slot.key ? null : slot.key)}>
                                {slot.set ? tr("Ersetzen", "Replace") : tr("Setzen", "Set")}
                              </Button>
                            )}
                            {slot.set ? <IconButton size="sm" variant="danger" icon={Trash2} label={tr("Löschen", "Delete")} disabled={busy} onClick={() => void remove(slot.key)} /> : null}
                            {slot.url ? (
                              <ExtLink href={slot.url} title={tr("Hilfe", "Help")}>
                                <HelpCircle size={14} />
                              </ExtLink>
                            ) : null}
                          </div>
                        </div>
                        {editing === slot.key ? (
                          <SecretInput
                            hidden={hidden}
                            url={slot.kind === "url"}
                            initial={hidden ? undefined : (slot.value ?? undefined)}
                            placeholder={slot.set ? tr("Neuer Wert", "New value") : tr("Wert", "Value")}
                            busy={busy}
                            onCancel={() => setEditing(null)}
                            onSubmit={async (v) => {
                              if (await save({ [slot.key]: v })) setEditing(null);
                            }}
                          />
                        ) : null}
                        {slot.kind === "file" ? (
                          <div class="faint mp-gateway-small mp-gateway-secrets__filehint">
                            <FileKey size={11} /> {tr("Max. 64 KB, z. B. AuthKey_<ID>.p8", "Max. 64 KB, e.g. AuthKey_<ID>.p8")}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </Section>
            ))}
          </div>

          <Section
            title={tr("Eigene Einträge", "Custom entries")}
            icon={Plus}
            actions={
              !adding ? (
                <Button size="sm" icon={Plus} disabled={busy} onClick={() => setAdding(true)}>
                  {tr("Hinzufügen", "Add")}
                </Button>
              ) : null
            }
          >
            <ul class="mp-gateway-secrets">
              {custom.map((c) => (
                <li key={c.key}>
                  <div class="mp-gateway-secrets__row">
                    {c.set ? <CheckCircle2 size={14} class="mp-gateway-ok" /> : <CircleDashed size={14} class="mp-gateway-warn" />}
                    <div class="mp-gateway-secrets__main">
                      <code>{c.key}</code>
                    </div>
                    <code class="mp-gateway-secrets__val faint">{statusText(c.set, c.preview)}</code>
                    <div class="row mp-gateway-gap-sm mp-gateway-secrets__actions">
                      <Button size="sm" disabled={busy} onClick={() => setEditing(editing === `custom:${c.key}` ? null : `custom:${c.key}`)}>
                        {tr("Ersetzen", "Replace")}
                      </Button>
                      <IconButton size="sm" variant="danger" icon={Trash2} label={tr("Löschen", "Delete")} disabled={busy} onClick={() => void remove(c.key)} />
                    </div>
                  </div>
                  {editing === `custom:${c.key}` ? (
                    <SecretInput
                      hidden
                      placeholder={tr("Neuer Wert", "New value")}
                      busy={busy}
                      onCancel={() => setEditing(null)}
                      onSubmit={async (v) => {
                        if (await save({ [c.key]: v })) setEditing(null);
                      }}
                    />
                  ) : null}
                </li>
              ))}
              {custom.length === 0 && !adding ? <li class="muted">{tr("Keine eigenen Einträge", "No custom entries")}</li> : null}
            </ul>
            {adding ? (
              <div class="mp-gateway-addsecret">
                <label class="mp-input mp-gateway-addsecret__key">
                  <input
                    value={newKey}
                    placeholder="NAME_DES_SCHLUESSELS"
                    autoComplete="off"
                    spellcheck={false}
                    onInput={(e) => setNewKey((e.currentTarget as HTMLInputElement).value.toUpperCase())}
                  />
                </label>
                {keyProblem ? <Notice tone="warning">{keyProblem}</Notice> : null}
                {keyTrim && !keyProblem ? (
                  <SecretInput
                    hidden
                    placeholder={tr("Wert", "Value")}
                    busy={busy}
                    onCancel={() => {
                      setAdding(false);
                      setNewKey("");
                    }}
                    onSubmit={async (v) => {
                      if (await save({ [keyTrim]: v })) {
                        setAdding(false);
                        setNewKey("");
                      }
                    }}
                  />
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setAdding(false);
                      setNewKey("");
                    }}
                  >
                    {tr("Abbrechen", "Cancel")}
                  </Button>
                )}
              </div>
            ) : null}
            <p class="faint mp-gateway-foot">
              {tr(
                "Weitere Umgebungsvariablen für deine Werkzeuge, z. B. eigene API-Schlüssel. Keine Konto-Anmeldungen (Claude.ai, OAuth-Tokens) – die Anmeldung bei Claude Code, Codex oder Gemini erfolgt nur im Terminal beim Anbieter.",
                "More environment variables for your tools, e.g. your own API keys. No account logins (Claude.ai, OAuth tokens) – sign-in to Claude Code, Codex or Gemini only happens in the vendor's terminal flow.",
              )}
            </p>
          </Section>
          <p class="faint mp-gateway-foot">
            {tr(
              `Gespeichert in ${data.file ?? "~/.config/moonpool/secrets.env"} (nur für deinen Benutzer lesbar). MoonPool zeigt Werte nie im Klartext an – nur die letzten Zeichen.`,
              `Stored in ${data.file ?? "~/.config/moonpool/secrets.env"} (readable only by your user). MoonPool never shows values in plain text – only the last characters.`,
            )}
          </p>
        </>
      ) : null}
    </SectionShell>
  );
}
