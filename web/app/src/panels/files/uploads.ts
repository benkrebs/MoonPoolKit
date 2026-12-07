// Upload queue of the file browser: raw PUT to `/api/fs/file` (≤ 20 MiB, asks before overwriting), larger files
// optionally into `<dir>/.moonpool/uploads/` via `POST /api/uploads` (≤ 2 GiB). Uploads run one after another so the
// overwrite prompts stay in order.

import { useCallback, useRef, useState } from "preact/hooks";
import { ApiError, get, upload } from "../../api/http.ts";
import type { FsStat } from "../../api/types.ts";
import { fmtBytes, tr } from "../../i18n.ts";
import { abbreviateHome, joinPath, validFileName } from "../../lib/filesPath.ts";
import { confirmDialog, toast } from "../../ui/overlay.tsx";

/** Gateway limit of `PUT /api/fs/file`. */
export const MAX_PUT_BYTES = 20 * 1024 * 1024;

export type UploadState = "queued" | "running" | "done" | "error" | "cancelled" | "skipped";

export interface UploadItem {
  id: string;
  name: string;
  dir: string;
  /** Final path on the gateway (known after the upload for `/api/uploads`). */
  target: string;
  loaded: number;
  total: number;
  state: UploadState;
  error?: string;
}

interface Job {
  item: UploadItem;
  file: File;
  ctrl: AbortController;
}

export interface UploadQueue {
  items: UploadItem[];
  /** Queues files for upload into `dir`. */
  start: (files: File[], dir: string) => void;
  cancel: (id: string) => void;
  /** Removes finished/failed entries. */
  clearFinished: () => void;
  active: boolean;
}

interface UploadsResponse {
  path: string;
  name: string;
  size: number;
}

async function exists(path: string): Promise<FsStat | null> {
  try {
    return await get<FsStat>("/api/fs/stat", { path });
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/** `onUploaded(dir)` fires after each successful upload (refresh listings). */
export function useUploads(home: string, onUploaded: (dir: string) => void): UploadQueue {
  const [items, setItems] = useState<UploadItem[]>([]);
  const jobs = useRef<Job[]>([]);
  const running = useRef(false);
  /** Abort controllers of queued/running uploads. */
  const controllers = useRef(new Map<string, AbortController>());
  const onUploadedRef = useRef(onUploaded);
  onUploadedRef.current = onUploaded;

  const patch = useCallback((id: string, p: Partial<UploadItem>) => {
    setItems((list) => list.map((it) => (it.id === id ? { ...it, ...p } : it)));
  }, []);

  /** Uploads one file; resolves with the final state (never throws). */
  const transfer = useCallback(
    async ({ item, file, ctrl }: Job): Promise<Partial<UploadItem>> => {
      const progress = (p: { loaded: number; total: number }): void => patch(item.id, { loaded: p.loaded, total: p.total });
      try {
        if (file.size > MAX_PUT_BYTES) {
          const ok = await confirmDialog({
            title: tr("Datei größer als 20 MiB", "File larger than 20 MiB"),
            message: tr(
              `„${item.name}“ (${fmtBytes(file.size)}) kann nicht direkt in den Ordner geschrieben werden. Stattdessen nach ${abbreviateHome(item.dir, home)}/.moonpool/uploads/ hochladen?`,
              `"${item.name}" (${fmtBytes(file.size)}) cannot be written into the folder directly. Upload it to ${abbreviateHome(item.dir, home)}/.moonpool/uploads/ instead?`,
            ),
            confirm: tr("Hochladen", "Upload"),
          });
          if (!ok) return { state: "skipped" };
          const res = await upload<UploadsResponse>("/api/uploads", file, { name: item.name, cwd: item.dir }, progress, ctrl.signal);
          return { state: "done", target: res.path, loaded: file.size };
        }
        const current = await exists(item.target);
        if (current?.type === "dir") return { state: "error", error: tr(`${item.name} ist ein Ordner`, `${item.name} is a folder`) };
        if (current) {
          const ok = await confirmDialog({
            title: tr("Datei überschreiben?", "Overwrite file?"),
            message: tr(
              `„${item.name}“ existiert bereits in ${abbreviateHome(item.dir, home)} (${fmtBytes(current.size)}). Durch die hochgeladene Datei (${fmtBytes(file.size)}) ersetzen?`,
              `"${item.name}" already exists in ${abbreviateHome(item.dir, home)} (${fmtBytes(current.size)}). Replace it with the uploaded file (${fmtBytes(file.size)})?`,
            ),
            confirm: tr("Überschreiben", "Overwrite"),
            danger: true,
          });
          if (!ok) return { state: "skipped" };
        }
        await upload("/api/fs/file", file, { path: item.target }, progress, ctrl.signal, "PUT");
        return { state: "done", loaded: file.size };
      } catch (e) {
        if (ctrl.signal.aborted || (e instanceof ApiError && e.code === "aborted")) return { state: "cancelled" };
        return { state: "error", error: e instanceof Error ? e.message : String(e) };
      }
    },
    [home, patch],
  );

  const runOne = useCallback(
    async (job: Job): Promise<void> => {
      if (job.ctrl.signal.aborted) return;
      patch(job.item.id, { state: "running" });
      const result = await transfer(job);
      controllers.current.delete(job.item.id);
      patch(job.item.id, result);
      if (result.state === "done") onUploadedRef.current(job.item.dir);
    },
    [patch, transfer],
  );

  const pump = useCallback(async (): Promise<void> => {
    if (running.current) return;
    running.current = true;
    try {
      for (let job = jobs.current.shift(); job; job = jobs.current.shift()) await runOne(job);
    } finally {
      running.current = false;
    }
    // Auto-clear successful entries after a moment; failures stay until dismissed.
    window.setTimeout(() => setItems((list) => list.filter((it) => it.state !== "done" && it.state !== "skipped" && it.state !== "cancelled")), 4000);
  }, [runOne]);

  const start = useCallback(
    (files: File[], dir: string) => {
      const invalid = files.filter((f) => !validFileName(f.name));
      if (invalid.length > 0) toast(tr(`Ungültiger Dateiname: ${invalid.map((f) => f.name).join(", ")}`, `Invalid file name: ${invalid.map((f) => f.name).join(", ")}`), "error");
      const next: Job[] = files
        .filter((f) => validFileName(f.name))
        .map((file) => ({
          file,
          ctrl: new AbortController(),
          item: {
            id: crypto.randomUUID(),
            name: file.name,
            dir,
            target: joinPath(dir, file.name),
            loaded: 0,
            total: file.size,
            state: "queued" as const,
          },
        }));
      if (next.length === 0) return;
      jobs.current.push(...next);
      for (const j of next) controllers.current.set(j.item.id, j.ctrl);
      setItems((list) => [...list, ...next.map((j) => j.item)]);
      void pump();
    },
    [pump],
  );

  const cancel = useCallback(
    (id: string) => {
      controllers.current.get(id)?.abort();
      controllers.current.delete(id);
      const queuedIndex = jobs.current.findIndex((j) => j.item.id === id);
      if (queuedIndex >= 0) jobs.current.splice(queuedIndex, 1);
      setItems((list) => list.map((it) => (it.id === id && (it.state === "queued" || it.state === "running") ? { ...it, state: "cancelled" } : it)));
    },
    [],
  );

  const clearFinished = useCallback(() => {
    setItems((list) => list.filter((it) => it.state === "queued" || it.state === "running"));
  }, []);

  return { items, start, cancel, clearFinished, active: items.some((it) => it.state === "queued" || it.state === "running") };
}
