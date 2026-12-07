#!/usr/bin/env node
// Creates MOONPOOL_WEB_PASSWORD_HASH: reads the password twice from the terminal without echo (or once from a
// pipe: `printf '%s\n' "$PW" | npm run -s hash-password`) and prints `MOONPOOL_WEB_PASSWORD_HASH=scrypt:…`.
// Only Node built-ins: runs without `npm install`.

import { hashPassword } from "../server/password.ts";

const MIN_LENGTH = 12;
const lang = (() => {
  const explicit = process.env.MOONPOOL_LANG?.toLowerCase();
  if (explicit) return explicit.startsWith("en") ? "en" : "de";
  return (process.env.LC_ALL || process.env.LANG || "").toLowerCase().startsWith("en") ? "en" : "de";
})();
const L = (de: string, en: string): string => (lang === "en" ? en : de);

function fail(message: string): never {
  process.stderr.write(`hash-password: ${message}\n`);
  process.exit(1);
}

/** Reads one line from the TTY in raw mode, echoing nothing. */
function readHidden(prompt: string): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>();
  const stdin = process.stdin;
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  let value = "";
  const onData = (chunk: string): void => {
    for (const char of chunk) {
      if (char === "\r" || char === "\n") {
        stdin.off("data", onData);
        stdin.setRawMode(false);
        stdin.pause();
        process.stderr.write("\n");
        resolve(value);
        return;
      }
      if (char === "\u0003" || char === "\u0004") {
        stdin.setRawMode(false);
        process.stderr.write("\n");
        process.exit(130);
      }
      if (char === "\u007f" || char === "\b") value = [...value].slice(0, -1).join("");
      else if (char === "\u0015") value = "";
      else if (char >= " ") value += char;
    }
  };
  stdin.on("data", onData);
  return promise;
}

async function readPiped(): Promise<string[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").split(/\r?\n/);
}

let password: string;
if (process.stdin.isTTY) {
  password = await readHidden(L("Passwort für MoonPool Web: ", "Password for MoonPool Web: "));
  const again = await readHidden(L("Passwort wiederholen: ", "Repeat password: "));
  if (password !== again) fail(L("die Passwörter stimmen nicht überein", "the passwords do not match"));
} else {
  const [first = "", second = ""] = await readPiped();
  password = first;
  if (second !== "" && second !== first) fail(L("die Passwörter stimmen nicht überein", "the passwords do not match"));
}

if ([...password].length < MIN_LENGTH) {
  fail(L(`das Passwort braucht mindestens ${MIN_LENGTH} Zeichen`, `the password needs at least ${MIN_LENGTH} characters`));
}

process.stderr.write(L("Berechne scrypt-Hash …\n", "Computing scrypt hash …\n"));
const hash = await hashPassword(password);
process.stdout.write(`MOONPOOL_WEB_PASSWORD_HASH=${hash}\n`);
process.stderr.write(
  L(
    "Diese Zeile als Umgebungsvariable eintragen (Coolify: Environment Variables, lokal: .env).\n",
    "Set this line as environment variable (Coolify: Environment Variables, locally: .env).\n",
  ),
);
