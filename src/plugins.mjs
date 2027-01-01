import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { getChecked, versionJson } from "./net.mjs";

const BUNDLED = fileURLToPath(new URL("../plugins/", import.meta.url));
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

/** The `// @key value` lines a JavaScript plugin opens with. */
export function header(source) {
  const fields = {};
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const field = /^\s*\/\/\s*(?:@([\w-]+)\s*(.*))?/.exec(line);
    if (!field) break;
    if (field[1]) fields[field[1]] = field[2].trim();
  }
  return fields;
}

const names = async (folder) =>
  (await readdir(folder).catch(() => [])).filter((file) => [".js", ".wasm"].includes(extname(file))).sort();

export async function list(machine) {
  return Promise.all(
    (await names(machine.plugins)).map(async (file) => {
      const fields = file.endsWith(".js") ? header(await readFile(join(machine.plugins, file), "utf8")) : {};
      return { name: basename(file, extname(file)), format: extname(file).slice(1), ...fields };
    }),
  );
}

export const bundled = async () => (await names(BUNDLED)).map((file) => basename(file, extname(file)));

async function place(machine, name, extension, write) {
  await mkdir(machine.plugins, { recursive: true });
  await write(join(machine.plugins, name + extension));
  // Both formats of one plugin would load twice.
  await rm(join(machine.plugins, name + (extension === ".js" ? ".wasm" : ".js")), { force: true });
}

/** `what` is a plugin file, one of ours, or a name from Sunbird's catalog. */
export async function add(machine, channel, what, env = process.env) {
  const extension = extname(what).toLowerCase();
  if ([".js", ".wasm"].includes(extension)) {
    const name = basename(what, extname(what));
    if (!NAME.test(name)) throw new Error(`${name} isn't a usable plugin name.`);
    if (!(await stat(what).catch(() => undefined))?.isFile()) throw new Error(`There is no file at ${what}.`);
    await place(machine, name, extension, (to) => copyFile(what, to));
    return { name, from: "file", permissions: extension === ".js" ? header(await readFile(what, "utf8")).permissions : undefined };
  }
  if (!NAME.test(what)) throw new Error(`${what} isn't a plugin name or a .js or .wasm file.`);
  if ((await bundled()).includes(what)) {
    await place(machine, what, ".js", (to) => copyFile(join(BUNDLED, `${what}.js`), to));
    return { name: what, from: "phoenix-kit" };
  }
  const { base, json } = await versionJson(channel, env);
  for (const [extension, listed] of [[".wasm", json.wasm_plugins], [".js", json.plugins]]) {
    if (!Object.hasOwn(listed ?? {}, what)) continue;
    const bytes = await getChecked(`${base}/plugins/${what}${extension}`, listed[what]);
    await place(machine, what, extension, (to) => writeFile(to, bytes));
    return { name: what, from: "Sunbird's catalog" };
  }
  throw new Error(`Sunbird's catalog has no plugin named ${what}.`);
}

export async function remove(machine, name) {
  const found = (await names(machine.plugins)).filter((file) => basename(file, extname(file)) === name);
  if (!found.length) throw new Error(`${name} isn't installed.`);
  for (const file of found) await rm(join(machine.plugins, file));
}
