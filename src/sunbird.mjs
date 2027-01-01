import { spawn } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { executable } from "./install.mjs";
import { getChecked, get, RELEASES, versionJson } from "./net.mjs";

/** The channel Sunbird itself updates from, as its launchers read it. */
export async function channelOf(machine) {
  const conf = await readFile(machine.conf, "utf8").catch(() => "");
  const last = [...conf.matchAll(/^ *channel *= *(\S*)/gm)].at(-1)?.[1];
  return last === "prerelease" ? "prerelease" : "stable";
}

export const launcher = (machine) => machine.launchers.find((path) => existsSync(path));

/** The Discord an installed Sunbird starts, or undefined. Windows gets it on each launch instead. */
export async function target(machine) {
  const path = launcher(machine);
  if (!path || machine.os === "windows") return undefined;
  const script = await readFile(machine.os === "macos" ? join(path, "Contents/MacOS/sunbird") : path, "utf8").catch(() => "");
  return /^discord='(.*)'$/m.exec(script)?.[1].replaceAll("'\\''", "'");
}

async function ours(machine) {
  const name = await executable(machine, machine.app);
  return name && realpath(join(machine.app, name));
}

export async function pointsHere(machine) {
  if (machine.os === "windows") return Boolean(launcher(machine));
  const now = await target(machine);
  // The folder rather than the file, since a build can rename its executable.
  const root = await realpath(machine.root).catch(() => machine.root);
  return Boolean(now?.startsWith(`${root}/app/`));
}

const run = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    spawn(command, args, { stdio: "inherit", ...options })
      .on("error", reject)
      .on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`Sunbird's installer failed (exit ${code}).`))));
  });

/** Runs Sunbird's own installer from a checked copy, never straight from the network. */
async function official(machine, channel, args, env) {
  const windows = machine.os === "windows";
  const name = windows ? `sunbird-windows-${machine.cpu}.exe` : `sunbird-${machine.os}.sh`;
  let url;
  let list;
  if (windows) {
    // The launcher ships only in GitHub releases.
    list = await (await get(`${RELEASES}/version.json`)).json();
    url = `${RELEASES}/${name}`;
  } else {
    const { base, json } = await versionJson(channel, env);
    list = json;
    url = `${base}/plugins/${name}`;
  }
  const bytes = await getChecked(url, list.launcher_crcs?.[name]);
  const work = await mkdtemp(join(tmpdir(), "phoenix-kit-"));
  try {
    const file = join(work, name);
    await writeFile(file, bytes);
    await run(windows ? file : "sh", windows ? args : [file, ...args], { env: { ...env, SUNBIRD_CHANNEL: channel } });
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

/** Installs Sunbird for our Discord unless it already starts it. */
export async function ensure(machine, channel, { force = false, env = process.env } = {}) {
  const wanted = await ours(machine);
  if (!wanted) throw new Error("Discord isn't installed yet. Run `phoenix-kit setup`.");
  if (!force && launcher(machine) && (machine.os === "windows" || (await target(machine)) === wanted)) return false;
  await official(machine, channel, machine.os === "windows" ? ["--discord", machine.root] : [wanted], env);
  return true;
}

export const uninstall = (machine, channel, env = process.env) =>
  machine.os === "windows" ? run(launcher(machine), ["--uninstall"]) : official(machine, channel, ["--uninstall"], env);

export async function launch(machine, { gateOnly = false } = {}) {
  const path = launcher(machine);
  if (!path) throw new Error("Sunbird isn't installed yet. Run `phoenix-kit setup`.");
  if (!(await pointsHere(machine))) throw new Error("Sunbird is set up for another Discord. Run `phoenix-kit setup` to point it here.");
  if (gateOnly && machine.os === "macos") throw new Error("Sunbird has no gate-only start on macOS. Turn plugins off in its settings instead.");
  const gate = gateOnly ? ["--no-runtime"] : [];
  const [command, args] = {
    linux: [path, gate],
    macos: ["open", ["-a", path]],
    windows: [path, ["--discord", machine.root, ...gate]],
  }[machine.os];
  const log = openSync(machine.log, "w");
  const child = spawn(command, args, { detached: true, stdio: ["ignore", log, log] });
  await new Promise((resolve, reject) => child.on("spawn", resolve).on("error", reject));
  child.unref();
}
