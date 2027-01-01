import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { download, unpack } from "./builds.mjs";

// The name Sunbird's Linux launcher reads to match its loader to the Discord build. It also
// lets Sunbird's own Updater tab replace `app`, so the version always comes from this file.
const STAMP = ".install-discord";

const NAMES = {
  linux: ["bin/discord-phoenix", "bin/DiscordDevelopment"],
  windows: ["Discord.exe", "DiscordDevelopment.exe"],
};

/** What Sunbird's launcher should start in `folder`, relative to it. */
export async function executable(machine, folder) {
  if (machine.os === "macos") {
    const names = await readdir(folder).catch(() => []);
    return names.find((name) => name.endsWith(".app"));
  }
  return NAMES[machine.os].find((name) => existsSync(join(folder, name)));
}

export async function versionIn(folder) {
  const stamp = await readFile(join(folder, STAMP), "utf8").catch(() => "");
  return stamp.trim() || undefined;
}

/** On Linux a running app's files can be renamed under it, so this has to ask. */
export async function running(machine) {
  if (machine.os !== "linux") return false;
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    const exe = await readlink(`/proc/${pid}/exe`).catch(() => "");
    if (exe.startsWith(`${machine.app}/`)) return true;
  }
  return false;
}

async function move(from, to) {
  try {
    await rename(from, to);
  } catch (error) {
    if (["EBUSY", "EPERM", "EACCES"].includes(error.code)) {
      throw new Error("Discord's files are in use. Quit Discord (also from the tray) and try again.", { cause: error });
    }
    throw error;
  }
}

async function requireStopped(machine) {
  if (await running(machine)) throw new Error("Discord is running. Quit it (also from the tray) and try again.");
}

/** A build Sunbird's Updater tab staged would replace `app` on the next start. */
async function dropStaged(machine) {
  const staged = `${machine.app}.update`;
  for (const name of await readdir(staged).catch(() => [])) {
    if (existsSync(join(staged, name, STAMP))) return rm(staged, { recursive: true, force: true });
  }
}

/** Downloads and unpacks beside `app`, and swaps only once the new build is complete. */
export async function install(machine, build, { onProgress, onStep = () => {} } = {}) {
  await requireStopped(machine);
  await mkdir(machine.root, { recursive: true });
  const work = await mkdtemp(join(machine.root, ".new-"));
  try {
    const file = join(work, "package");
    onStep(`Downloading Discord ${build.version}`);
    await download(build, file, onProgress);
    onStep("Unpacking");
    const fresh = join(work, "app");
    await mkdir(fresh);
    await unpack(file, fresh);
    if (!(await executable(machine, fresh))) throw new Error("The package has no Discord Phoenix in it.");
    await writeFile(join(fresh, STAMP), `${build.version}\n`);

    await requireStopped(machine);
    await dropStaged(machine);
    const old = join(work, "old");
    const replacing = existsSync(machine.app);
    // Reinstalling the same version is a repair, and keeps the real previous build.
    const keep = replacing && (await versionIn(machine.app)) !== build.version;
    if (replacing) await move(machine.app, old);
    try {
      await move(fresh, machine.app);
    } catch (error) {
      if (replacing) await move(old, machine.app);
      throw error;
    }
    if (keep) {
      await rm(machine.previous, { recursive: true, force: true });
      await move(old, machine.previous);
    }
  } finally {
    // An `old` that could be put back nowhere is the only copy of Discord left.
    if (existsSync(machine.app) || !existsSync(join(work, "old"))) await rm(work, { recursive: true, force: true });
  }
}

/** Swaps `app` and `previous`, so running it twice undoes it. */
export async function rollback(machine) {
  const from = await versionIn(machine.app);
  const to = await versionIn(machine.previous);
  if (!to || !(await executable(machine, machine.previous))) throw new Error("There is no previous build to go back to.");
  await requireStopped(machine);
  const aside = `${machine.previous}.swap`;
  const had = existsSync(machine.app);
  if (had) await move(machine.app, aside);
  try {
    await move(machine.previous, machine.app);
  } catch (error) {
    if (had) await move(aside, machine.app);
    throw error;
  }
  if (had) await move(aside, machine.previous);
  await dropStaged(machine);
  return { from, to };
}

/** Removes only what this tool made. Discord's login and settings live elsewhere. */
export async function remove(machine) {
  await requireStopped(machine);
  await dropStaged(machine);
  for (const path of [machine.app, machine.previous, machine.log]) await rm(path, { recursive: true, force: true });
}
