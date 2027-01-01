#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { newest, supported } from "./builds.mjs";
import * as discord from "./install.mjs";
import { machine as detect } from "./paths.mjs";
import * as plugins from "./plugins.mjs";
import * as sunbird from "./sunbird.mjs";

const HELP = `phoenix-kit: Discord Phoenix with Sunbird, in one tool

  phoenix-kit setup                install Discord Phoenix, Sunbird and the link-truth plugin
  phoenix-kit launch [--gate-only] start it, or start it without plugins
  phoenix-kit status               what is installed, and whether Sunbird is tested with it
  phoenix-kit update               move to the build Sunbird recommends
  phoenix-kit rollback             swap back to the previous build (run again to undo)
  phoenix-kit plugins              list plugins
  phoenix-kit plugins add <name | file.js | file.wasm>
  phoenix-kit plugins remove <name>
  phoenix-kit uninstall            remove all of it, and keep your Discord login

Options
  --channel stable|prerelease      Sunbird's release channel (default: the one it's on)
  --newest stable|ptb|canary|development
                                   setup/update: Discord's newest build, tested with Sunbird or not
  --no-plugin                      setup: leave link-truth out
  --yes, -y                        answer yes to every question`;

const say = (line = "") => console.log(line);

async function confirm(question, yes) {
  if (yes) return true;
  if (!process.stdin.isTTY) throw new Error("This needs an answer. Run it in a terminal, or add --yes.");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`${question} [y/N] `).finally(() => prompt.close());
  return /^y(es)?$/i.test(answer.trim());
}

function progress(done, total) {
  if (!process.stdout.isTTY || !total) return;
  process.stdout.write(`\r  ${Math.floor((done / total) * 100)}% of ${Math.round(total / 1e6)} MB`);
  if (done >= total) say();
}

/** The build to install, after asking about one Sunbird isn't tested with. */
async function choose(machine, channel, options) {
  if (!options.newest) return (await supported(machine, channel)).build;
  const releases = ["stable", "ptb", "canary", "development"];
  if (!releases.includes(options.newest)) throw new Error(`--newest takes ${releases.join(", ")}.`);
  const build = await newest(machine, options.newest);
  const { tested } = await supported(machine, channel).catch(() => ({ tested: new Set() }));
  if (!tested.has(build.version)) {
    say(`Sunbird isn't tested with Discord ${build.version}. It may crash, or plugins may not work.`);
    if (!(await confirm("Install it anyway?", options.yes))) return undefined;
  }
  return build;
}

const install = (machine, build) => discord.install(machine, build, { onProgress: progress, onStep: say });

const commands = {
  async setup(machine, channel, options) {
    const build = await choose(machine, channel, options);
    if (!build) return say("Nothing was changed.");
    const have = await discord.versionIn(machine.app);
    const other = await sunbird.target(machine);
    say("This will:");
    say(have === build.version ? `  - keep Discord Phoenix ${have}` : `  - download Discord Phoenix ${build.version} into ${machine.root}`);
    say(`  - install Sunbird (${channel}) with its own installer, which opens Discord's access gate in memory`);
    if (!options["no-plugin"]) say("  - add the link-truth plugin");
    if (other && !(await sunbird.pointsHere(machine))) say(`  - point your existing Sunbird here instead of at ${other}`);
    say("Client mods break Discord's terms of service, so your account could be limited or banned.");
    if (!(await confirm("Continue?", options.yes))) return say("Nothing was changed.");

    if (have !== build.version) await install(machine, build);
    // Before Sunbird, whose Windows installer starts Discord.
    if (!options["no-plugin"]) await plugins.add(machine, channel, "link-truth");
    await sunbird.ensure(machine, channel, { force: options.channel !== undefined });
    say("Done. Start it with `phoenix-kit launch`, and change plugins in Settings > Sunbird.");
  },

  async launch(machine, _, options) {
    await sunbird.launch(machine, { gateOnly: options["gate-only"] });
    say(`Starting Discord. Its output goes to ${machine.log}`);
  },

  async status(machine, channel) {
    const app = await discord.versionIn(machine.app);
    const previous = await discord.versionIn(machine.previous);
    const pins = await supported(machine, channel).catch((error) => say(`(offline: ${error.message.split("\n")[0]})`));
    const note = (version) => (!pins ? "" : pins.tested.has(version) ? " (Sunbird supports it)" : " (Sunbird isn't tested with it)");
    say(`Discord     ${app ? app + note(app) : "not installed"}`);
    say(`Previous    ${previous ? previous + note(previous) : "none"}`);
    if (pins) say(`Recommended ${pins.build.version}`);
    const state = !sunbird.launcher(machine) ? "not installed" : (await sunbird.pointsHere(machine)) ? "installed" : "set up for another Discord";
    say(`Sunbird     ${state}, ${channel} channel`);
    say(`Plugins     ${(await plugins.list(machine)).map(({ name }) => name).join(", ") || "none"}`);
  },

  async update(machine, channel, options) {
    const have = await discord.versionIn(machine.app);
    if (!have) throw new Error("Discord isn't installed yet. Run `phoenix-kit setup`.");
    const build = await choose(machine, channel, options);
    if (!build) return say("Nothing was changed.");
    if (build.version === have) return say(`Discord ${have} is already the one to have.`);
    say(`Discord ${have} -> ${build.version}`);
    await install(machine, build);
    await sunbird.ensure(machine, channel);
    say(`Updated. If it misbehaves, \`phoenix-kit rollback\` brings back ${have}.`);
  },

  async rollback(machine, channel) {
    const { from, to } = await discord.rollback(machine);
    await sunbird.ensure(machine, channel);
    say(`Back on Discord ${to}.${from ? ` ${from} is kept, so running this again returns to it.` : ""}`);
  },

  async plugins(machine, channel, _, [action = "list", what]) {
    if (action === "list") {
      const installed = await plugins.list(machine);
      for (const { name, version = "", description = "" } of installed) say(`${name} ${version}  ${description}`.trimEnd());
      if (!installed.length) say("No plugins installed.");
      const left = (await plugins.bundled()).filter((name) => !installed.some((plugin) => plugin.name === name));
      if (left.length) say(`Comes with phoenix-kit, not installed: ${left.join(", ")}`);
      return;
    }
    if (!what || !["add", "remove"].includes(action)) throw new Error("Use `plugins add <name or file>` or `plugins remove <name>`.");
    if (action === "add") {
      const { name, from, permissions } = await plugins.add(machine, channel, what);
      say(`Added ${name} from ${from}.${permissions ? ` It can use: ${permissions}.` : ""}`);
    } else {
      await plugins.remove(machine, what);
      say(`Removed ${what}.`);
    }
    say("It applies the next time Discord starts.");
  },

  async uninstall(machine, channel, options) {
    const here = await sunbird.pointsHere(machine);
    say(`This removes Discord Phoenix from ${machine.root}${here ? ", and Sunbird" : ""}. Your login, settings and plugins stay.`);
    if (!(await confirm("Continue?", options.yes))) return say("Nothing was changed.");
    // First, so a failure leaves a Sunbird that still has a Discord to start.
    if (here && sunbird.launcher(machine)) await sunbird.uninstall(machine, channel);
    await discord.remove(machine);
    say("Removed.");
  },
};

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      channel: { type: "string" },
      newest: { type: "string" },
      "gate-only": { type: "boolean" },
      "no-plugin": { type: "boolean" },
      yes: { type: "boolean", short: "y" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [name, ...rest] = positionals;
  if (values.help || !name) return say(HELP);
  if (!Object.hasOwn(commands, name)) throw new Error(`There is no command "${name}". See phoenix-kit --help.`);
  if (values.channel && !["stable", "prerelease"].includes(values.channel)) throw new Error("--channel takes stable or prerelease.");
  const machine = detect();
  await commands[name](machine, values.channel ?? (await sunbird.channelOf(machine)), values, rest);
}

// `phoenix-kit status | head` closes the pipe early.
process.stdout.on("error", (error) => process.exit(error.code === "EPIPE" ? 0 : 1));

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
