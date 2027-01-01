import { homedir } from "node:os";
import { join } from "node:path";

const OS = { linux: "linux", darwin: "macos", win32: "windows" };
const ARCH = { x64: "x86_64", arm64: "aarch64" };
const CDN_OS = { linux: "linux", macos: "osx", windows: "win" };

/** Everything that depends on the computer, so tests can pass a pretend one. */
export function machine({ platform = process.platform, arch = process.arch, env = process.env, home = homedir() } = {}) {
  const os = OS[platform];
  const cpu = ARCH[arch];
  if (!os || !cpu) throw new Error(`Discord Phoenix has no build for ${platform} ${arch}.`);

  const local = env.LOCALAPPDATA || join(home, "AppData", "Local");
  const xdg = env.XDG_DATA_HOME || join(home, ".local", "share");
  const support = join(home, "Library", "Application Support");
  const root =
    env.PHOENIX_KIT_HOME ||
    { linux: join(xdg, "phoenix-kit"), macos: join(support, "phoenix-kit"), windows: join(local, "phoenix-kit") }[os];
  // Sunbird's own home inside Discord's data folder (`home()` in Sunbird's loader).
  const data = {
    linux: env.LIBDISCORD_DATA_DIR || join(xdg, "discord-phoenix"),
    macos: env.LIBDISCORD_DATA_DIR || join(support, "libdiscord"),
    windows: join(local, "DiscordPhoenix"),
  }[os];
  const launchers = {
    linux: [join(xdg, "sunbird", "sunbird")],
    macos: ["/Applications/Sunbird.app", join(home, "Applications", "Sunbird.app")],
    windows: [join(local, "Sunbird", "sunbird.exe")],
  }[os];

  return {
    os,
    cpu,
    cdnOs: CDN_OS[os],
    cdnArch: arch,
    pin: `${os}-${cpu}`,
    root,
    app: join(root, "app"),
    previous: join(root, "previous"),
    log: join(root, "launch.log"),
    plugins: join(data, "sunbird", "plugins"),
    conf: join(data, "sunbird", "launcher.conf"),
    launchers,
  };
}
