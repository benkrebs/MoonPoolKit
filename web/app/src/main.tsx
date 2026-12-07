// Boot: ask the web service for the auth stage, then show login / second factor or the workbench.

import "virtual:dockview.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/components.css";
import "./styles/shell.css";
import { effect } from "@preact/signals";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { get, sessionLost } from "./api/http.ts";
import { AuthView, type AuthState } from "./auth/AuthView.tsx";
import { lang, tr } from "./i18n.ts";
import { logout, Workbench } from "./shell/Workbench.tsx";
import { Button, Spinner } from "./ui/controls.tsx";

function App() {
  const [state, setState] = useState<AuthState | null>(null);
  const [error, setError] = useState(false);

  const load = (): void => {
    setError(false);
    get<AuthState>("/auth/state").then(
      (s) => {
        sessionLost.value = false;
        setState(s);
      },
      () => setError(true),
    );
  };

  useEffect(load, []);
  useEffect(
    () =>
      effect(() => {
        if (sessionLost.value) setState((s) => (s?.stage === "ok" ? { stage: "login" } : s));
      }),
    [],
  );
  // Language changes re-render everything (texts are computed during render).
  lang.value;

  if (error) {
    return (
      <div class="mp-boot">
        <div class="col" style={{ alignItems: "center" }}>
          <div>{tr("MoonPool Web ist nicht erreichbar.", "MoonPool Web is unreachable.")}</div>
          <Button onClick={load}>{tr("Erneut versuchen", "Retry")}</Button>
        </div>
      </div>
    );
  }
  if (!state) {
    return (
      <div class="mp-boot">
        <Spinner size={28} />
      </div>
    );
  }
  if (state.stage !== "ok") {
    return (
      <AuthView
        state={state}
        onState={(s) => {
          sessionLost.value = false;
          setState(s);
        }}
      />
    );
  }
  return (
    <Workbench
      user={state.user ?? ""}
      onLogout={async () => {
        await logout();
        setState({ stage: "login" });
      }}
    />
  );
}

render(<App />, document.getElementById("root")!);
