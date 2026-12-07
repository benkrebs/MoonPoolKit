// State of the Autark panel for one project: server plan + local edits, debounced saving of changed fields only,
// status polling and the quota overview (mirrors iOS AutarkModel).

import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { get, post, put } from "../../api/http.ts";
import { changedSettings, settingsOf, type PlanSettings } from "../../lib/autarkTime.ts";
import { useInterval } from "../../ui/hooks.ts";
import { errorText } from "../feedback/common.tsx";
import type { AutarkOverview, AutarkPlan } from "./types.ts";

const SAVE_DELAY_MS = 1200;
const POLL_MS = 5000;

export interface AutarkModel {
  plan: AutarkPlan | null;
  overview: AutarkOverview | null;
  /** Gateway clock minus local clock (ms). */
  clockOffset: number;
  loadError: string | null;
  actionError: string | null;
  clearActionError: () => void;
  saving: boolean;
  dirty: boolean;
  busyAction: boolean;
  edit: (change: (s: PlanSettings) => PlanSettings) => void;
  save: () => Promise<void>;
  setEnabled: (on: boolean) => Promise<void>;
  skip: () => Promise<void>;
  reload: () => void;
}

export function useAutarkModel(dir: string | null, active: boolean): AutarkModel {
  const [server, setServerState] = useState<AutarkPlan | null>(null);
  const [draft, setDraftState] = useState<PlanSettings | null>(null);
  const [overview, setOverview] = useState<AutarkOverview | null>(null);
  const [clockOffset, setClockOffset] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const serverRef = useRef<AutarkPlan | null>(null);
  const draftRef = useRef<PlanSettings | null>(null);
  const rev = useRef(0);
  const timer = useRef<number | null>(null);
  const dirRef = useRef(dir);
  const savingRef = useRef<Promise<void> | null>(null);

  const setServer = (p: AutarkPlan | null): void => {
    serverRef.current = p;
    setServerState(p);
  };
  const setDraft = (d: PlanSettings | null): void => {
    draftRef.current = d;
    setDraftState(d);
  };

  /** Project key for requests: the git root once known. */
  const target = (): string | null => serverRef.current?.dir ?? dirRef.current;

  const loadOverview = useCallback(async (): Promise<void> => {
    try {
      const o = await get<AutarkOverview>("/api/autark");
      setOverview(o);
      setClockOffset(o.now - Date.now());
      const mine = serverRef.current && o.plans.find((p) => p.dir === serverRef.current?.dir);
      if (mine) setServer(mine);
    } catch {
      // overview is optional (quota, time zone)
    }
  }, []);

  const loadPlan = useCallback(async (initial: boolean): Promise<void> => {
    const d = target();
    if (!d) return;
    try {
      const res = await get<{ plan: AutarkPlan }>("/api/autark/plan", { dir: d });
      if (dirRef.current !== dir) return;
      setServer(res.plan);
      setLoadError(null);
    } catch (e) {
      if (initial || !serverRef.current) setLoadError(errorText(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir]);

  const doSave = async (): Promise<void> => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const d = draftRef.current;
    const s = serverRef.current;
    if (!d || !s) return;
    const diff = changedSettings(settingsOf(s), d);
    if (Object.keys(diff).length === 0) {
      setDraft(null);
      return;
    }
    const at = rev.current;
    setSaving(true);
    try {
      const res = await put<{ plan: AutarkPlan }>("/api/autark/plan", { dir: s.dir, ...diff });
      setServer(res.plan);
      // Edits made while the request ran stay local and are saved next.
      if (rev.current === at) setDraft(null);
      else schedule();
      setActionError(null);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const save = async (): Promise<void> => {
    if (savingRef.current) await savingRef.current;
    const p = doSave();
    savingRef.current = p;
    try {
      await p;
    } finally {
      if (savingRef.current === p) savingRef.current = null;
    }
  };

  const schedule = (): void => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void save();
    }, SAVE_DELAY_MS);
  };

  const edit = (change: (s: PlanSettings) => PlanSettings): void => {
    const s = serverRef.current;
    if (!s) return;
    const next = change(draftRef.current ?? settingsOf(s));
    rev.current++;
    setDraft(next);
    schedule();
  };

  // Folder switch: flush the old plan's edits, then load the new one.
  useEffect(() => {
    dirRef.current = dir;
    setServer(null);
    setDraft(null);
    setLoadError(null);
    setActionError(null);
    if (!dir) return;
    void loadPlan(true).then(loadOverview);
    return () => {
      if (draftRef.current) void save();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir]);

  // Panel hidden: send pending edits right away; shown again: refresh at once.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (!active && draftRef.current) void save();
    if (active && dir) void loadPlan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useInterval(
    () => {
      void loadOverview();
      void loadPlan(false);
    },
    active && dir ? POLL_MS : 0,
  );

  const action = async (name: "start" | "stop" | "skip"): Promise<void> => {
    const d = target();
    if (!d) return;
    await save();
    setBusyAction(true);
    try {
      const res = await post<{ plan?: AutarkPlan }>(`/api/autark/${name}`, { dir: d });
      if (res.plan) setServer(res.plan);
      setActionError(null);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusyAction(false);
    }
    void loadOverview();
  };

  const plan: AutarkPlan | null = server ? (draft ? { ...server, ...draft } : server) : null;
  const dirty = !!(server && draft && Object.keys(changedSettings(settingsOf(server), draft)).length > 0);

  return {
    plan,
    overview,
    clockOffset,
    loadError,
    actionError,
    clearActionError: () => setActionError(null),
    saving,
    dirty,
    busyAction,
    edit,
    save,
    setEnabled: (on) => action(on ? "start" : "stop"),
    skip: () => action("skip"),
    reload: () => {
      void loadPlan(true);
      void loadOverview();
    },
  };
}

/** Overview of all plans (no folder selected). */
export function useAutarkOverview(active: boolean): { data: AutarkOverview | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<AutarkOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    get<AutarkOverview>("/api/autark").then(
      (o) => {
        setData(o);
        setError(null);
      },
      (e: unknown) => setError(errorText(e)),
    );
  }, []);
  useEffect(() => {
    if (active) load();
  }, [active, load]);
  useInterval(load, active ? 10_000 : 0);
  return { data, error, reload: load };
}
