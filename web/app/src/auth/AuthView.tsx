// Login (user name + password) and second factor (4-digit code shown as a popup in the MoonPool iOS app).

import { useEffect, useRef, useState } from "preact/hooks";
import { KeyRound, LockKeyhole, RefreshCw, Smartphone, User } from "lucide-preact";
import { ApiError, post } from "../api/http.ts";
import { lang, setLang, tr } from "../i18n.ts";
import { Button, Input } from "../ui/controls.tsx";
import { useNow } from "../ui/hooks.ts";

export interface SecondFactorInfo {
  expires_at: number;
  push_devices: number;
  app_clients: number;
}

export interface AuthState {
  stage: "login" | "second_factor" | "ok";
  user?: string;
  second_factor?: SecondFactorInfo;
}

function message(e: unknown): string {
  if (!(e instanceof ApiError)) return tr("Netzwerkfehler – Server nicht erreichbar.", "Network error – server unreachable.");
  switch (e.code) {
    case "invalid_credentials":
      return tr("Benutzername oder Passwort ist falsch.", "Wrong user name or password.");
    case "rate_limited": {
      const s = Number(e.data.retry_after_s ?? 60);
      return tr(`Zu viele Versuche – bitte in ${s} s erneut.`, `Too many attempts – try again in ${s} s.`);
    }
    case "gateway_unreachable":
      return tr("Der Gateway ist nicht erreichbar. Läuft der Mac und ist er im Netz?", "The gateway is unreachable. Is the Mac running and online?");
    case "code_invalid": {
      const left = Number(e.data.attempts_left ?? 0);
      return left > 0 ? tr(`Code falsch – noch ${left} Versuch${left === 1 ? "" : "e"}.`, `Wrong code – ${left} attempt${left === 1 ? "" : "s"} left.`) : tr("Code falsch.", "Wrong code.");
    }
    case "challenge_gone":
      return tr("Der Code ist abgelaufen. Bitte erneut anmelden.", "The code expired. Please sign in again.");
    case "challenge_denied":
      return tr("In der App abgelehnt („Das war ich nicht“).", "Denied in the app (“That wasn't me”).");
    default:
      return e.message;
  }
}

function Shell({ subtitle, children }: { subtitle: string; children: preact.ComponentChildren }) {
  return (
    <div class="mp-auth">
      <div class="mp-auth__card">
        <div class="mp-auth__logo">
          <img src="/icon.svg" alt="" />
          <h1>MoonPool</h1>
          <p>{subtitle}</p>
        </div>
        {children}
        <div class="mp-auth__foot">
          <span>MoonPool Web</span>
          <button type="button" class="mp-link" onClick={() => setLang(lang.value === "de" ? "en" : "de")}>
            {lang.value === "de" ? "English" : "Deutsch"}
          </button>
        </div>
      </div>
    </div>
  );
}

function LoginForm({ onState }: { onState: (s: AuthState) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Shell subtitle={tr("Agenten, Dateien und Projekte im Browser.", "Agents, files and projects in the browser.")}>
      <form
        class="col"
        style={{ gap: "14px" }}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!username || !password) return;
          setBusy(true);
          setError("");
          try {
            onState(await post<AuthState>("/auth/login", { username, password }));
          } catch (err) {
            setError(message(err));
            setPassword("");
          } finally {
            setBusy(false);
          }
        }}
      >
        <label class="field">
          {tr("Benutzername", "User name")}
          <Input icon={User} value={username} onValue={setUsername} autoFocus autocomplete="username" name="username" />
        </label>
        <label class="field">
          {tr("Passwort", "Password")}
          <Input icon={LockKeyhole} type="password" value={password} onValue={setPassword} autocomplete="current-password" name="password" />
        </label>
        <div class="mp-auth__error" role="alert">
          {error}
        </div>
        <Button type="submit" variant="primary" busy={busy} disabled={!username || !password}>
          {tr("Anmelden", "Sign in")}
        </Button>
      </form>
    </Shell>
  );
}

const DIGITS = 4;

function CodeForm({ info, onState }: { info: SecondFactorInfo; onState: (s: AuthState) => void }) {
  const [digits, setDigits] = useState<string[]>(Array(DIGITS).fill(""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [shake, setShake] = useState(false);
  const [current, setCurrent] = useState(info);
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const now = useNow(1000);
  const left = Math.max(0, Math.round((current.expires_at - now) / 1000));

  useEffect(() => refs.current[0]?.focus(), [current]);

  const submit = async (code: string): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      onState(await post<AuthState>("/auth/second-factor", { code }));
    } catch (err) {
      setError(message(err));
      setShake(true);
      window.setTimeout(() => setShake(false), 350);
      setDigits(Array(DIGITS).fill(""));
      refs.current[0]?.focus();
      if (err instanceof ApiError && (err.code === "challenge_gone" || err.code === "challenge_denied")) {
        window.setTimeout(() => onState({ stage: "login" }), 2500);
      }
    } finally {
      setBusy(false);
    }
  };

  const setAt = (i: number, value: string): void => {
    const chars = value.replace(/\D/g, "").split("");
    if (chars.length === 0) {
      const next = [...digits];
      next[i] = "";
      setDigits(next);
      return;
    }
    const next = [...digits];
    for (let k = 0; k < chars.length && i + k < DIGITS; k++) next[i + k] = chars[k]!;
    setDigits(next);
    const focus = Math.min(DIGITS - 1, i + chars.length);
    refs.current[focus]?.focus();
    if (next.every((d) => d !== "")) void submit(next.join(""));
  };

  const resend = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const state = await post<AuthState>("/auth/resend");
      if (state.second_factor) setCurrent(state.second_factor);
      onState(state);
      setDigits(Array(DIGITS).fill(""));
    } catch (err) {
      setError(message(err));
      if (err instanceof ApiError && err.status === 410) window.setTimeout(() => onState({ stage: "login" }), 2000);
    } finally {
      setBusy(false);
    }
  };

  const reached = current.push_devices + current.app_clients;
  return (
    <Shell subtitle={tr("Bestätige die Anmeldung mit der MoonPool-App.", "Confirm the sign-in with the MoonPool app.")}>
      <div class="mp-auth__hint">
        <Smartphone size={18} />
        <div>
          {reached > 0
            ? tr("Auf deinem iPhone erscheint ein vierstelliger Code. Gib ihn hier ein.", "A four-digit code appears on your iPhone. Enter it here.")
            : tr(
                "Kein iPhone erreichbar: Öffne die MoonPool-App (mit diesem Gateway verbunden) oder aktiviere Push-Mitteilungen und sende den Code neu.",
                "No iPhone reachable: open the MoonPool app (connected to this gateway) or enable push notifications, then resend the code.",
              )}
        </div>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const code = digits.join("");
          if (code.length === DIGITS) void submit(code);
        }}
      >
        <div class={`mp-otp ${shake ? "is-error" : ""}`} aria-label={tr("Code", "Code")}>
          {digits.map((d, i) => (
            <input
              key={i}
              ref={(el) => {
                refs.current[i] = el;
              }}
              value={d}
              inputMode="numeric"
              autocomplete={i === 0 ? "one-time-code" : "off"}
              maxLength={i === 0 ? DIGITS : 1}
              disabled={busy || left === 0}
              aria-label={tr(`Ziffer ${i + 1}`, `Digit ${i + 1}`)}
              onInput={(e) => setAt(i, e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Backspace" && !digits[i] && i > 0) refs.current[i - 1]?.focus();
                if (e.key === "ArrowLeft" && i > 0) refs.current[i - 1]?.focus();
                if (e.key === "ArrowRight" && i < DIGITS - 1) refs.current[i + 1]?.focus();
              }}
              onPaste={(e) => {
                const text = e.clipboardData?.getData("text") ?? "";
                if (/\d/.test(text)) {
                  e.preventDefault();
                  setAt(0, text);
                }
              }}
            />
          ))}
        </div>
      </form>
      <div class="mp-auth__error" role="alert">
        {error || (left === 0 ? tr("Code abgelaufen.", "Code expired.") : "")}
      </div>
      <div class="row" style={{ justifyContent: "space-between" }}>
        <span class="muted num">
          <KeyRound size={13} style={{ verticalAlign: "-2px" }} /> {left > 0 ? tr(`gültig noch ${left} s`, `valid for ${left} s`) : tr("abgelaufen", "expired")}
        </span>
        <Button variant="ghost" size="sm" icon={RefreshCw} onClick={resend} disabled={busy}>
          {tr("Neuen Code senden", "Send new code")}
        </Button>
      </div>
      <Button
        variant="ghost"
        onClick={async () => {
          await post("/auth/logout").catch(() => {});
          onState({ stage: "login" });
        }}
      >
        {tr("Abbrechen", "Cancel")}
      </Button>
    </Shell>
  );
}

export function AuthView({ state, onState }: { state: AuthState; onState: (s: AuthState) => void }) {
  if (state.stage === "second_factor" && state.second_factor) return <CodeForm info={state.second_factor} onState={onState} />;
  return <LoginForm onState={onState} />;
}
