import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, crc32 } from "node:zlib";

import { checkBuild, unpack } from "../src/builds.mjs";
import { machine } from "../src/paths.mjs";

const CLI = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));

function entry(path, body = "", { type = "0", mode = "0000755" } = {}) {
  const data = Buffer.from(body);
  const header = Buffer.alloc(512);
  header.write(path, 0, 100);
  header.write(mode, 100);
  header.write(data.length.toString(8).padStart(11, "0"), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0") + "\0", 148);
  return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
const packed = (...entries) => brotliCompressSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
const discordPackage = (version) =>
  packed(
    entry("delta_manifest.json", "{}"),
    entry("files/bin/discord-phoenix", `#!/bin/sh\necho discord ${version} "$@"\n`),
    entry("././@LongLink", `files/share/${"long/".repeat(30)}name.txt\0`, { type: "L" }),
    entry("files/share/cut-short", "deep"),
  );

let server, site, files, work, env, pkgs;
const calls = () => readFileSync(join(work, "installer-calls"), "utf8").trim().split("\n");
// Writes a launcher the way Sunbird's Linux installer does.
const installer = `#!/bin/sh
echo "$SUNBIRD_CHANNEL $*" >>"$WORK/installer-calls"
home=$XDG_DATA_HOME/sunbird
if [ "$1" = --uninstall ]; then rm -rf "$home"; exit 0; fi
mkdir -p "$home"
printf '#!/bin/sh\\ndiscord='"'%s'"'\\nexec "$discord" "$@"\\n' "$1" >"$home/sunbird"
chmod +x "$home/sunbird"
`;

function publish(version, previous) {
  const pin = (v) => ({ version: v, url: `${site}/${v}.distro`, sha256: createHash("sha256").update(pkgs[v]).digest("hex"), size: pkgs[v].length });
  const build = { ...pin(version), ...(previous ? { previous: pin(previous) } : {}) };
  files["/discord.json"] = JSON.stringify({ distros: { "linux-x86_64": build, "linux-aarch64": build }, loaders: {} });
}
// Not spawnSync: the server it talks to runs in this process.
function kit(...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (data) => (out += data));
    child.stderr.on("data", (data) => (out += data));
    child.on("close", (code) => resolve({ code, out }));
  });
}
async function ok(...args) {
  const { code, out } = await kit(...args);
  assert.equal(code, 0, out);
  return out;
}
const root = () => join(work, "data/phoenix-kit");
const version = (folder = "app") => readFileSync(join(root(), folder, ".install-discord"), "utf8").trim();

const linux = { skip: process.platform !== "linux" && "the end-to-end tests need Linux" };

before(async () => {
  server = createServer((request, response) => {
    const body = files[request.url];
    response.writeHead(body ? 200 : 404).end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  site = `http://127.0.0.1:${server.address().port}`;
  pkgs = { "2.0.1": discordPackage("2.0.1"), "2.0.2": discordPackage("2.0.2") };
});
after(() => server.close());
beforeEach((t) => {
  work = mkdtempSync(join(tmpdir(), "kit-test-"));
  const wasm = Buffer.from("\0asm pretend");
  files = {
    "/2.0.1.distro": pkgs["2.0.1"],
    "/2.0.2.distro": pkgs["2.0.2"],
    "/plugins/sunbird-linux.sh": installer,
    "/plugins/read-all.wasm": wasm,
    "/version.json": JSON.stringify({ loader: "1", launcher_crcs: { "sunbird-linux.sh": crc32(installer) }, plugins: {}, wasm_plugins: { "read-all": crc32(wasm) } }),
  };
  env = { PATH: process.env.PATH, HOME: work, XDG_DATA_HOME: join(work, "data"), SUNBIRD_SITE: site, WORK: work };
  publish("2.0.1");
  t.after?.(() => rmSync(work, { recursive: true, force: true }));
});

test("setup, launch, update, rollback and uninstall", linux, async () => {
  await ok("setup", "--yes");
  assert.equal(version(), "2.0.1");
  assert.ok(statSync(join(root(), "app/bin/discord-phoenix")).mode & 0o100);
  assert.equal(readFileSync(join(root(), "app/share", "long/".repeat(30), "name.txt"), "utf8"), "deep");
  assert.ok(existsSync(join(work, "data/discord-phoenix/sunbird/plugins/link-truth.js")));
  assert.deepEqual(calls(), [`stable ${root()}/app/bin/discord-phoenix`]);

  await ok("launch", "--gate-only");
  const log = join(root(), "launch.log");
  for (let i = 0; i < 50 && !readFileSync(log, "utf8"); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(readFileSync(log, "utf8"), "discord 2.0.1 --no-runtime\n");

  publish("2.0.2", "2.0.1");
  await ok("update");
  assert.deepEqual([version(), version("previous")], ["2.0.2", "2.0.1"]);
  assert.match(await ok("status"), /2\.0\.2 \(Sunbird supports it\)[^]*2\.0\.1 \(Sunbird supports it\)/);
  assert.match(await ok("update"), /already/);

  // What Sunbird's Updater tab would swap in on the next start.
  mkdirSync(join(root(), "app.update/2.0.2"), { recursive: true });
  writeFileSync(join(root(), "app.update/2.0.2/.install-discord"), "2.0.2");
  await ok("rollback");
  assert.deepEqual([version(), version("previous")], ["2.0.1", "2.0.2"]);
  assert.ok(!existsSync(join(root(), "app.update")));
  await ok("rollback");
  assert.deepEqual([version(), version("previous")], ["2.0.2", "2.0.1"]);
  assert.equal(calls().length, 1, "the launcher's path never changed, so Sunbird is installed once");

  await ok("uninstall", "--yes");
  assert.deepEqual(readdirSync(root()), []);
  assert.ok(!existsSync(join(work, "data/sunbird")));
  assert.ok(existsSync(join(work, "data/discord-phoenix/sunbird/plugins/link-truth.js")));
});

test("a bad download leaves the working install alone", linux, async () => {
  await ok("setup", "--yes");
  publish("2.0.2", "2.0.1");
  const bad = Buffer.from(pkgs["2.0.2"]);
  bad[bad.length >> 1] ^= 1;
  files["/2.0.2.distro"] = bad;
  const { code, out } = await kit("update");
  assert.equal(code, 1);
  assert.match(out, /SHA-256 doesn't match/);
  assert.equal(version(), "2.0.1");
  assert.deepEqual(readdirSync(root()), ["app"]);
});

test("a tampered Sunbird installer never runs", linux, async () => {
  files["/plugins/sunbird-linux.sh"] = `${installer}# changed`;
  const { code, out } = await kit("setup", "--yes");
  assert.equal(code, 1);
  assert.match(out, /checksum/);
  assert.ok(!existsSync(join(work, "installer-calls")));
});

test("won't replace a Discord that is running", linux, async () => {
  files["/2.0.1.distro"] = pkgs["2.0.1"] = packed(entry("files/bin/discord-phoenix", readFileSync("/bin/sleep")));
  publish("2.0.1");
  await ok("setup", "--yes");
  publish("2.0.2", "2.0.1");
  const child = spawn(join(root(), "app/bin/discord-phoenix"), ["30"]);
  await new Promise((resolve) => child.on("spawn", resolve));
  const { out } = await kit("update");
  child.kill();
  pkgs["2.0.1"] = discordPackage("2.0.1");
  assert.match(out, /Discord is running/);
  assert.equal(version(), "2.0.1");
});

test("asks before doing anything, and leaves another Sunbird target to setup", linux, async () => {
  assert.match((await kit("setup")).out, /needs an answer/);
  assert.ok(!existsSync(root()));
  mkdirSync(join(work, "data/sunbird"), { recursive: true });
  const launcher = join(work, "data/sunbird/sunbird");
  writeFileSync(launcher, "#!/bin/sh\ndiscord='/opt/it'\\''s/Discord.AppImage'\n");
  chmodSync(launcher, 0o755);
  assert.match((await kit("launch")).out, /another Discord/);
  await ok("uninstall", "--yes");
  assert.ok(existsSync(launcher), "someone else's Sunbird stays");
  assert.match(await ok("setup", "--yes"), /instead of at \/opt\/it's\/Discord\.AppImage/);
});

test("plugins come from us, a file or the catalog", linux, async () => {
  const file = join(work, "mine.js");
  writeFileSync(file, "// @description Mine\n// @permissions gateway http\nphoenix.log.info(1)\n");
  assert.match(await ok("plugins", "add", file), /It can use: gateway http/);
  await ok("plugins", "add", "link-truth");
  await ok("plugins", "add", "read-all");
  assert.match(await ok("plugins"), /link-truth 0\.1\.0  Shows[^]*mine   Mine[^]*read-all/);
  await ok("plugins", "remove", "mine");
  assert.doesNotMatch(await ok("plugins"), /mine/);
  for (const bad of ["../x", "nope", "constructor"]) assert.equal((await kit("plugins", "add", bad)).code, 1, bad);
  files["/plugins/read-all.wasm"] = "<html>log in to the wifi</html>";
  assert.match((await kit("plugins", "add", "read-all")).out, /checksum/);
});

test("unpacking refuses paths that leave the folder, links and cut-off packages", async () => {
  const attempt = async (bytes) => {
    const file = join(work, "package");
    writeFileSync(file, bytes);
    const out = mkdtempSync(join(work, "out-"));
    await unpack(file, out);
  };
  await assert.rejects(attempt(packed(entry("files/../../evil", "x"))), /unsafe path/);
  await assert.rejects(attempt(packed(entry("files//etc/x", "x"))), /unsafe path/);
  await assert.rejects(attempt(packed(entry("files/link", "", { type: "2" }))), /isn't a plain file/);
  await assert.rejects(attempt(pkgs["2.0.1"].subarray(0, -20)));
  await assert.rejects(attempt(Buffer.from("not brotli")));
  assert.ok(!existsSync(join(work, "evil")));
});

test("only Discord's package host is accepted", () => {
  const build = { version: "2.0.1", sha256: "a".repeat(64), size: 1 };
  const at = (url) => () => checkBuild({ ...build, url });
  assert.doesNotThrow(at("https://stable.dl2.discordapp.net/distro/phoenix/stable/win/x64/2.0.1/full.distro"));
  for (const url of [
    "http://stable.dl2.discordapp.net/distro/phoenix/x",
    "https://evil.test/distro/phoenix/x",
    "https://evil.test#.dl2.discordapp.net/distro/phoenix/x",
    "https://evildl2.discordapp.net/distro/phoenix/x",
    "https://stable.dl2.discordapp.net@evil.test/distro/phoenix/x",
    "http://127.0.0.1/distro/phoenix/x",
    undefined,
  ]) assert.throws(at(url), /package host/, url);
});

test("finds the right folders on each system", () => {
  const win = machine({ platform: "win32", arch: "arm64", env: { LOCALAPPDATA: "L" }, home: "H" });
  assert.equal(win.pin, "windows-aarch64");
  assert.equal(win.plugins, join("L", "DiscordPhoenix", "sunbird", "plugins"));
  const mac = machine({ platform: "darwin", arch: "arm64", env: {}, home: "/u" });
  assert.equal(mac.plugins, join("/u/Library/Application Support/libdiscord/sunbird/plugins"));
  assert.throws(() => machine({ platform: "freebsd" }), /no build/);
});
