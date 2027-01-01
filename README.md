# phoenix-kit

One tool that installs Discord Phoenix with [Sunbird](https://github.com/sunbird-tools/sunbird), keeps the previous build so you can go back, and comes with its own plugin, **link-truth**.

> Client mods break Discord's terms of service. Your account could be limited or banned.

## Use it

You need [Node.js](https://nodejs.org) 22.15 or newer, and about 2 GB of free disk space. In this folder:

```sh
node src/cli.mjs setup
```

```sh
node src/cli.mjs launch
```

| Command | What it does |
|---|---|
| `setup` | Installs Discord Phoenix, Sunbird and link-truth |
| `launch` | Starts Discord. `--gate-only` starts it without plugins (not on macOS) |
| `status` | Shows what is installed and whether Sunbird supports that build |
| `update` | Moves to the build Sunbird recommends, and keeps the old one |
| `rollback` | Swaps back to the old build. Run it again to undo |
| `plugins` | Lists plugins. `plugins add <name or file>` and `plugins remove <name>` change them |
| `uninstall` | Removes Discord Phoenix and Sunbird, and keeps your login, settings and plugins |

To type `phoenix-kit` instead of `node src/cli.mjs`, run `npm link` here once.

## link-truth

Discord lets a link hide behind any text. link-truth adds a line under the message saying where each one goes:

- `[the docs](https://docs.rs/serde)` shows `↗ docs.rs`
- `[paypal.com](https://evil.example)` shows `⚠ Says paypal.com, goes to evil.example`

It also warns about look-alike letters. It doesn't change messages or contact any server. Settings > Sunbird can limit it to links that look deceptive. It compares site names only, so no warning doesn't mean a link is safe.

## How it works

- **Discord's files are not changed.** Sunbird patches Discord in memory as it starts.
- **Downloads are checked.** Discord must come from Discord's package host and match the SHA-256 that Sunbird publishes, or Discord's own with `--newest`. Sunbird's installer and plugins must match Sunbird's checksums. Those come from the same site, so they catch broken downloads, not a hacked site.
- **A failed update changes nothing.** The new build is unpacked separately and swapped in only when complete.
- **Sunbird's own launcher does the launching**, so it picks the right loader for each Discord build and keeps itself up to date.

| File | What is in it |
|---|---|
| `src/cli.mjs` | Commands |
| `src/builds.mjs` | Finding, downloading and unpacking Discord |
| `src/install.mjs` | Swapping builds and rolling back |
| `src/sunbird.mjs` | Installing and starting Sunbird |
| `src/plugins.mjs` | Managing plugins |
| `plugins/link-truth.js` | The plugin |

Run the tests with `npm test`.

## Limits

- Tested with the real downloads on Linux x86-64 only. Windows and macOS follow Sunbird's installers but have not been run.
- On Windows, Sunbird's installer starts Discord by itself at the end of `setup`. If its Updater tab has already downloaded a newer build, that build replaces a rollback on the next start, and `status` can show an old version after Sunbird updates Discord.
- Behind a proxy, set `NODE_USE_ENV_PROXY=1` (Node 22.21 or newer).
