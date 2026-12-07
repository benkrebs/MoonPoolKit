// Status: gateway identity, uptime, sessions, clients, agents, features, push devices + test, background scan,
// quota summary and web views.

import { useState } from "preact/hooks";
import { Activity, BellRing, ExternalLink, Gauge, Globe, Monitor, Radar, RefreshCw, Server, Smartphone, Users } from "lucide-preact";
import { get, post, put } from "../../api/http.ts";
import type { GatewayStatus } from "../../api/types.ts";
import { fmtDateTime, fmtPercent, fmtRelative, tr } from "../../i18n.ts";
import { openPanel, openWebView } from "../../shell/actions.ts";
import { agentCounts, connection, features, gatewayStatus, notices, quota, type Notices } from "../../state/store.ts";
import { Button, EmptyState, ErrorBox, IconButton, Meter, Pill, Section, Select, StatusDot } from "../../ui/controls.tsx";
import { useAsync, useNow } from "../../ui/hooks.ts";
import { attempt, toast } from "../../ui/overlay.tsx";
import { uptimeText } from "../../lib/gatewayAdmin.ts";
import { KV, Notice, SectionShell, usePoll, type SectionProps } from "./common.tsx";
import type { PushStatus, PushTestResult, WebView } from "./types.ts";

const INTERVALS = [0, 1, 5, 10, 15, 30, 60, 180];

function intervalLabel(m: number): string {
  if (m === 0) return tr("Aus", "Off");
  if (m < 60) return tr(`alle ${m} min`, `every ${m} min`);
  return tr(`alle ${m / 60} h`, `every ${m / 60} h`);
}

export function StatusSection({ visible, go }: SectionProps) {
  const feats = features.value;
  const status = useAsync((signal) => get<GatewayStatus>("/api/status", undefined, signal), []);
  usePoll(() => status.reload(), visible, 15_000);
  useNow(30_000);
  const s = status.data ?? gatewayStatus.value;
  const counts = s?.agents ?? agentCounts.value;

  return (
    <SectionShell
      icon={Server}
      title={s?.hostname ?? tr("Gateway", "Gateway")}
      subtitle={
        s ? (
          <>
            <StatusDot status={connection.value === "open" ? "done" : connection.value === "connecting" ? "working" : "blocked"} /> MoonPool {s.version} · {s.platform} · {tr("läuft seit", "up for")} {uptimeText(s.uptime_s)}
          </>
        ) : null
      }
      actions={<IconButton icon={RefreshCw} label={tr("Aktualisieren", "Refresh")} busy={status.loading} onClick={status.reload} />}
    >
      {status.error && !s ? <ErrorBox error={status.error} onRetry={status.reload} /> : null}
      <div class="mp-gateway-grid">
        {s ? (
          <Section title={tr("Gateway", "Gateway")} icon={Server}>
            <KV
              rows={[
                [tr("Rechner", "Host"), s.hostname],
                [tr("Version", "Version"), <span class="num">{s.version}</span>],
                [tr("Plattform", "Platform"), s.platform],
                [tr("Laufzeit", "Uptime"), `${uptimeText(s.uptime_s)} · ${tr("seit", "since")} ${fmtDateTime(s.started_at)}`],
                [tr("Home", "Home"), <code>{s.home}</code>],
                ["Gateway-ID", <code class="faint">{s.gateway_id}</code>],
              ]}
            />
          </Section>
        ) : null}

        <Section title={tr("Agenten", "Agents")} icon={Activity}>
          <div class="mp-gateway-counts">
            {(["working", "blocked", "done", "idle"] as const).map((k) => (
              <div key={k} class={`mp-gateway-count is-${k}`}>
                <span class="mp-gateway-count__n num">{counts[k]}</span>
                <span class="mp-gateway-count__l">
                  <StatusDot status={k} pulse={k === "working" && counts[k] > 0} />
                  {k === "working" ? tr("arbeiten", "working") : k === "blocked" ? tr("warten", "waiting") : k === "done" ? tr("fertig", "done") : tr("untätig", "idle")}
                </span>
              </div>
            ))}
          </div>
        </Section>

        {s ? (
          <Section title={tr("herdr-Sitzungen", "herdr sessions")} icon={Monitor}>
            {s.sessions.length === 0 ? (
              <div class="muted">{tr("Keine Sitzung", "No session")}</div>
            ) : (
              <ul class="mp-gateway-plainlist">
                {s.sessions.map((x) => (
                  <li key={x.name}>
                    <StatusDot status={x.status === "up" ? "done" : x.status === "connecting" ? "working" : "blocked"} />
                    <span class="grow">{x.name}</span>
                    {x.default ? <Pill tone="accent">{tr("Standard", "default")}</Pill> : null}
                    <span class="faint">{x.status}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        ) : null}

        <QuotaCard />
      </div>

      {s ? (
        <Section title={`${tr("Verbundene Clients", "Connected clients")} (${s.clients.length})`} icon={Users}>
          {s.clients.length === 0 ? (
            <div class="muted">{tr("Keine Clients verbunden", "No clients connected")}</div>
          ) : (
            <div class="mp-gateway-tablewrap">
              <table class="mp-table">
                <thead>
                  <tr>
                    <th>{tr("Adresse", "Address")}</th>
                    <th>User-Agent</th>
                    <th>{tr("Seit", "Since")}</th>
                  </tr>
                </thead>
                <tbody>
                  {s.clients.map((c, i) => (
                    <tr key={i}>
                      <td>
                        <code>{c.address}</code>
                      </td>
                      <td class="mp-gateway-ua" title={c.user_agent ?? ""}>
                        {c.user_agent || "–"}
                      </td>
                      <td class="faint" title={fmtDateTime(c.connected_at)}>
                        {fmtRelative(c.connected_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      ) : null}

      <div class="mp-gateway-grid">
        {feats.has("push") ? <PushCard /> : null}
        {feats.has("inbox") ? <ScanCard /> : null}
        {feats.has("web-views") ? <WebViewsCard go={go} /> : null}
      </div>

      <Section title={tr("Funktionen", "Features")}>
        <div class="mp-gateway-pills">
          {[...feats].sort().map((f) => (
            <Pill key={f} tone="neutral">
              {f}
            </Pill>
          ))}
          {feats.size === 0 ? <span class="muted">–</span> : null}
        </div>
      </Section>
    </SectionShell>
  );
}

function QuotaCard() {
  const q = quota.value;
  const rows = (q?.providers ?? []).flatMap((p) => p.limits.filter((l) => l.used_fraction !== null).map((l) => ({ p, l })));
  return (
    <Section
      title={tr("Kontingent", "Quota")}
      icon={Gauge}
      actions={
        <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => openPanel("stats", { section: "quota" })}>
          {tr("Details", "Details")}
        </Button>
      }
    >
      {!q ? (
        <div class="muted">{tr("Keine Kontingent-Daten", "No quota data")}</div>
      ) : (
        <div class="mp-gateway-quota">
          {q.error ? <Notice tone="warning">{q.error}</Notice> : null}
          {rows.slice(0, 6).map(({ p, l }) => (
            <div key={`${p.provider}-${l.id}`} class="mp-gateway-quota__row">
              <span class="mp-gateway-quota__name truncate" title={`${p.name} · ${l.label}`}>
                {p.name} <span class="faint">{l.short_label ?? l.label}</span>
              </span>
              <Meter value={l.used_fraction} />
              <span class="num mp-gateway-quota__pct">{fmtPercent(l.used_fraction)}</span>
            </div>
          ))}
          {rows.length === 0 ? <div class="muted">–</div> : null}
        </div>
      )}
    </Section>
  );
}

function PushCard() {
  const push = useAsync((signal) => get<PushStatus>("/api/push", undefined, signal), []);
  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<PushTestResult[] | null>(null);
  const p = push.data;
  const phones = p?.devices.filter((d) => d.kind === "phone") ?? [];

  const test = async (): Promise<void> => {
    setTesting(true);
    const r = await attempt(() => post<{ results: PushTestResult[] }>("/api/push/test", {}));
    setTesting(false);
    if (!r) return;
    setResults(r.results);
    const ok = r.results.filter((x) => x.status >= 200 && x.status < 300).length;
    toast(r.results.length === 0 ? tr("Kein iPhone registriert", "No iPhone registered") : tr(`Test gesendet: ${ok} von ${r.results.length}`, `Test sent: ${ok} of ${r.results.length}`), ok > 0 ? "success" : "error");
  };

  return (
    <Section
      title={tr("Push-Benachrichtigungen", "Push notifications")}
      icon={BellRing}
      actions={
        <>
          <IconButton size="sm" icon={RefreshCw} label={tr("Aktualisieren", "Refresh")} busy={push.loading} onClick={push.reload} />
          <Button size="sm" icon={BellRing} busy={testing} disabled={!p?.enabled || phones.length === 0} onClick={() => void test()}>
            {tr("Test-Push", "Test push")}
          </Button>
        </>
      }
    >
      {push.error ? <ErrorBox error={push.error} onRetry={push.reload} /> : null}
      {p ? (
        <>
          <div class="row mp-gateway-gap">
            <Pill tone={p.enabled ? "success" : "warning"}>{p.enabled ? tr("aktiv", "enabled") : tr("aus", "disabled")}</Pill>
            <Pill tone={p.direct ? "accent" : "neutral"}>{p.direct ? tr("eigener APNs-Schlüssel", "own APNs key") : tr("über Relay", "via relay")}</Pill>
          </div>
          {!p.enabled ? <Notice tone="info">{tr("Kein APNs-Schlüssel auf dem Gateway und kein Gerät mit Relay registriert.", "No APNs key on the gateway and no device registered with a relay.")}</Notice> : null}
          {p.devices.length === 0 ? (
            <div class="muted">{tr("Keine Geräte registriert", "No devices registered")}</div>
          ) : (
            <ul class="mp-gateway-plainlist">
              {p.devices.map((d) => {
                const res = results?.find((r) => r.token === d.token);
                return (
                  <li key={`${d.kind}-${d.token}`}>
                    <Smartphone size={13} />
                    <span class="grow truncate" title={`${d.token}… · ${d.environment}`}>
                      {d.name ?? d.token} <span class="faint">{d.kind}</span>
                    </span>
                    {d.route ? <Pill tone="neutral">{d.route}</Pill> : null}
                    {d.relay_stale ? <Pill tone="warning">{tr("Relay veraltet", "relay stale")}</Pill> : null}
                    {d.kind === "phone" ? (
                      <span class="faint mp-gateway-prefs">
                        {[d.blocked ? tr("wartet", "blocked") : null, d.done ? tr("fertig", "done") : null, d.inbox ? "inbox" : null, d.scope === "mine" ? tr("nur meine", "mine") : null].filter(Boolean).join(" · ")}
                      </span>
                    ) : null}
                    {res ? <Pill tone={res.status >= 200 && res.status < 300 ? "success" : "danger"} title={res.reason}>{res.status}</Pill> : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      ) : null}
    </Section>
  );
}

function ScanCard() {
  const [local, setLocal] = useState<Notices | null>(null);
  const [scanning, setScanning] = useState(false);
  const n = local ?? notices.value;
  const issues = n?.github.reduce((sum, g) => sum + g.new.length, 0) ?? 0;
  const feedback = n?.feedback.reduce((sum, f) => sum + f.new.length, 0) ?? 0;
  const errors = [...(n?.github ?? []).filter((g) => g.error).map((g) => `${g.repo}: ${g.error}`), ...(n?.feedback ?? []).filter((f) => f.error).map((f) => `${f.name ?? f.dir}: ${f.error}`)];
  const interval = n?.interval_min ?? 5;
  const options = (INTERVALS.includes(interval) ? INTERVALS : [...INTERVALS, interval].sort((a, b) => a - b)).map((m) => ({ value: String(m), label: intervalLabel(m) }));

  return (
    <Section
      title={tr("Hintergrund-Scan", "Background scan")}
      icon={Radar}
      actions={
        <Button
          size="sm"
          icon={Radar}
          busy={scanning || n?.scanning === true}
          onClick={async () => {
            setScanning(true);
            const r = await attempt(() => post<Notices>("/api/inbox/scan", {}));
            setScanning(false);
            if (r) setLocal(r);
          }}
        >
          {tr("Jetzt prüfen", "Scan now")}
        </Button>
      }
    >
      <KV
        rows={[
          [
            tr("Intervall", "Interval"),
            <Select
              value={String(interval)}
              options={options}
              label={tr("Scan-Intervall", "Scan interval")}
              onValue={async (v) => {
                const r = await attempt(() => put<Notices>("/api/inbox/settings", { interval_min: Number(v) }));
                if (r) setLocal(r);
              }}
            />,
          ],
          [tr("Zuletzt", "Last scan"), n?.scanned_at ? fmtRelative(n.scanned_at) : "–"],
          [tr("Nächster", "Next scan"), n?.next_scan_at ? fmtRelative(n.next_scan_at) : "–"],
          [
            tr("Neu", "New"),
            <span class={issues + feedback > 0 ? "mp-gateway-new" : "muted"}>
              {issues} Issues · {feedback} Feedback
            </span>,
          ],
        ]}
      />
      {errors.map((e) => (
        <Notice key={e} tone="warning">
          {e}
        </Notice>
      ))}
      <p class="faint mp-gateway-foot">
        {tr(
          "Der Gateway sucht in den Repositories der offenen Tabs nach neuen GitHub-Issues und nach neuem TestFlight-Feedback.",
          "The gateway scans the repositories of open tabs for new GitHub issues and new TestFlight feedback.",
        )}
      </p>
    </Section>
  );
}

function WebViewsCard({ go }: { go: SectionProps["go"] }) {
  const web = useAsync((signal) => get<{ views: WebView[] }>("/api/web", undefined, signal), []);
  const views = web.data?.views ?? [];
  return (
    <Section title={tr("Web-Ansichten", "Web views")} icon={Globe} actions={<IconButton size="sm" icon={RefreshCw} label={tr("Aktualisieren", "Refresh")} busy={web.loading} onClick={web.reload} />}>
      {web.error ? <ErrorBox error={web.error} onRetry={web.reload} /> : null}
      {views.length === 0 && !web.loading && !web.error ? <EmptyState title={tr("Keine Web-Ansichten", "No web views")} /> : null}
      <ul class="mp-gateway-plainlist">
        {views.map((v) => (
          <li key={v.id}>
            <StatusDot status={v.running ? "done" : v.installed ? "blocked" : "unknown"} />
            <span class="grow">
              {v.name} {v.version ? <span class="faint num">{v.version}</span> : null}
              {v.error ? <div class="faint">{v.error}</div> : null}
            </span>
            {v.update_available ? <Pill tone="new">{tr(`Update ${v.latest ?? ""}`, `Update ${v.latest ?? ""}`)}</Pill> : null}
            {!v.installed || v.update_available ? (
              <Button size="sm" variant="ghost" onClick={() => go("software", v.tool)}>
                {v.installed ? tr("Aktualisieren", "Update") : tr("Installieren", "Install")}
              </Button>
            ) : null}
            <Button size="sm" icon={ExternalLink} disabled={!v.running} onClick={() => openWebView(v.path, v.name)}>
              {tr("Öffnen", "Open")}
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}
