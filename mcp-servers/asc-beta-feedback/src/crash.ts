import { createHash } from "node:crypto";
import { z } from "zod";
import type { CrashInfo } from "./types.ts";

const SIGNATURE_FRAMES = 3;
const EXCERPT_FRAMES = 25;

interface Frame {
  image: string;
  symbol: string;
  raw: string;
}

/** Strips addresses, offsets and line numbers so the frame is stable across builds/devices. */
function normalizeFrame(f: Frame): string {
  const symbol = f.symbol
    .replace(/\s*\([^()]*:\d+\)\s*$/, "") // (File.swift:42)
    .replace(/\s*\+\s*\d+\s*$/, "") // + 120
    .replace(/^0x[0-9a-f]+$/i, "?")
    .trim();
  return `${f.image} ${symbol || "?"}`;
}

function buildInfo(parts: {
  exceptionType?: string;
  exceptionCodes?: string;
  terminationReason?: string;
  crashedThread?: string;
  processName?: string;
  frames: Frame[];
  excerpt: string;
}): CrashInfo {
  const appFrames = parts.processName ? parts.frames.filter((f) => f.image === parts.processName) : [];
  const keyFrames = (appFrames.length ? appFrames : parts.frames).slice(0, SIGNATURE_FRAMES).map(normalizeFrame);
  const signature = createHash("sha1")
    .update([parts.exceptionType ?? "", ...keyFrames].join("|"))
    .digest("hex")
    .slice(0, 12);
  const where = keyFrames[0] ?? "unknown location";
  return {
    exceptionType: parts.exceptionType,
    exceptionCodes: parts.exceptionCodes,
    terminationReason: parts.terminationReason,
    crashedThread: parts.crashedThread,
    frames: parts.frames.slice(0, EXCERPT_FRAMES).map(normalizeFrame),
    signature,
    headline: `${parts.exceptionType ?? "Crash"} in ${where}`,
    excerpt: parts.excerpt,
  };
}

// ---- classic text crash report (.crash) -----------------------------------

const FRAME_RE = /^\s*\d+\s+(\S+)\s+0x[0-9a-f]+\s+(.*)$/i;

function parseTextReport(log: string): CrashInfo {
  const lines = log.split(/\r?\n/);
  const header = (key: string) =>
    lines.find((l) => l.startsWith(`${key}:`))?.slice(key.length + 1).trim() || undefined;

  const processName = header("Process")?.replace(/\s*\[\d+\]$/, "");
  const triggered = header("Triggered by Thread") ?? header("Crashed Thread");

  const block = (start: number) => {
    const frames: Frame[] = [];
    const raw: string[] = [lines[start]!];
    for (let i = start + 1; i < lines.length; i++) {
      const m = lines[i]!.match(FRAME_RE);
      if (!m) break;
      frames.push({ image: m[1]!, symbol: m[2]!, raw: lines[i]! });
      raw.push(lines[i]!);
    }
    return { frames, raw };
  };

  const crashedIdx = lines.findIndex((l) => /^Thread \d+ Crashed:/.test(l));
  const lebIdx = lines.findIndex((l) => l.startsWith("Last Exception Backtrace:"));
  const crashed = crashedIdx >= 0 ? block(crashedIdx) : { frames: [], raw: [] };
  const leb = lebIdx >= 0 ? block(lebIdx) : { frames: [], raw: [] };

  // Header = everything before the first backtrace section.
  const firstSection = [crashedIdx, lebIdx, lines.findIndex((l) => /^Thread \d+/.test(l))]
    .filter((i) => i >= 0)
    .reduce((a, b) => Math.min(a, b), lines.length);
  const excerpt = [
    ...lines.slice(0, firstSection).filter((l) => l.trim()),
    "",
    ...leb.raw.slice(0, EXCERPT_FRAMES + 1),
    ...(leb.raw.length ? [""] : []),
    ...crashed.raw.slice(0, EXCERPT_FRAMES + 1),
  ].join("\n");

  return buildInfo({
    exceptionType: header("Exception Type"),
    exceptionCodes: header("Exception Codes"),
    terminationReason: header("Termination Reason"),
    crashedThread: triggered,
    processName,
    // For uncaught NSExceptions the crashed thread only shows abort(); the exception backtrace is the useful one.
    frames: leb.frames.length ? leb.frames : crashed.frames,
    excerpt,
  });
}

// ---- JSON crash report (.ips, iOS 15+) --------------------------------------

const IpsFrame = z.looseObject({
  imageIndex: z.number().optional(),
  imageOffset: z.number().optional(),
  symbol: z.string().optional(),
  symbolLocation: z.number().optional(),
  sourceFile: z.string().optional(),
  sourceLine: z.number().optional(),
});
const IpsBody = z.looseObject({
  procName: z.string().optional(),
  exception: z
    .looseObject({ type: z.string().optional(), signal: z.string().optional(), codes: z.string().optional(), subtype: z.string().optional() })
    .optional(),
  termination: z.looseObject({ indicator: z.string().optional(), namespace: z.string().optional() }).optional(),
  faultingThread: z.number().optional(),
  threads: z.array(z.looseObject({ triggered: z.boolean().optional(), frames: z.array(IpsFrame).optional() })).optional(),
  lastExceptionBacktrace: z.array(IpsFrame).optional(),
  usedImages: z.array(z.looseObject({ name: z.string().optional() })).optional(),
});

function parseIpsReport(log: string): CrashInfo | null {
  const nl = log.indexOf("\n");
  if (nl < 0) return null;
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(log.slice(nl + 1));
  } catch {
    return null;
  }
  const result = IpsBody.safeParse(parsedBody);
  if (!result.success) return null;
  const body = result.data;
  const images = body.usedImages ?? [];
  const toFrame = (f: z.infer<typeof IpsFrame>): Frame => {
    const image = images[f.imageIndex ?? -1]?.name ?? "???";
    const symbol = f.symbol
      ? `${f.symbol}${f.sourceFile ? ` (${f.sourceFile}:${f.sourceLine ?? 0})` : ""}`
      : `${image} + ${f.imageOffset ?? 0}`;
    return { image, symbol, raw: `${image.padEnd(30)} ${symbol}` };
  };
  const thread = body.threads?.find((t) => t.triggered) ?? body.threads?.[body.faultingThread ?? 0];
  const crashed = (thread?.frames ?? []).map(toFrame);
  const leb = (body.lastExceptionBacktrace ?? []).map(toFrame);
  const exceptionType = body.exception?.type
    ? `${body.exception.type}${body.exception.signal ? ` (${body.exception.signal})` : ""}`
    : undefined;
  const lines = [
    `Process: ${body.procName ?? "?"}`,
    `Exception Type: ${exceptionType ?? "?"}`,
    body.exception?.subtype ? `Exception Subtype: ${body.exception.subtype}` : "",
    body.exception?.codes ? `Exception Codes: ${body.exception.codes}` : "",
    body.termination?.indicator ? `Termination Reason: ${body.termination.namespace ?? ""} ${body.termination.indicator}` : "",
    "",
    ...(leb.length ? ["Last Exception Backtrace:", ...leb.slice(0, EXCERPT_FRAMES).map((f, i) => `${i}  ${f.raw}`), ""] : []),
    `Thread ${body.faultingThread ?? "?"} Crashed:`,
    ...crashed.slice(0, EXCERPT_FRAMES).map((f, i) => `${i}  ${f.raw}`),
  ];
  return buildInfo({
    exceptionType,
    exceptionCodes: body.exception?.codes,
    terminationReason: body.termination?.indicator,
    crashedThread: body.faultingThread?.toString(),
    processName: body.procName,
    frames: leb.length ? leb : crashed,
    excerpt: lines.filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n"),
  });
}

/** Parses a TestFlight crash log (text or .ips JSON) into a groupable summary. */
export function parseCrashLog(log: string): CrashInfo {
  const trimmed = log.trimStart();
  return (trimmed.startsWith("{") && parseIpsReport(trimmed)) || parseTextReport(log);
}
