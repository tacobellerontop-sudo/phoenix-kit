import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress } from "node:zlib";

import { get, isLocal, siteJson } from "./net.mjs";

const VERSION = /^\d+(\.\d+)+$/;

/** Only Discord's own package host, so a bad pin can't point anywhere else. */
export function checkBuild(build, { allowLocal = false } = {}) {
  const url = URL.canParse(build?.url) ? new URL(build.url) : undefined;
  const official =
    url?.protocol === "https:" &&
    url.hostname.endsWith(".dl2.discordapp.net") &&
    !url.port &&
    !url.username &&
    url.pathname.startsWith("/distro/phoenix/");
  if (!official && !(allowLocal && isLocal(build?.url ?? ""))) throw new Error("The build's download isn't on Discord's package host.");
  if (!VERSION.test(build.version)) throw new Error("The build has no valid version.");
  if (!/^[a-f0-9]{64}$/.test(build.sha256)) throw new Error("The build has no valid SHA-256.");
  return { version: build.version, url: url.href, sha256: build.sha256, size: build.size };
}

/** The build a Sunbird channel is tested with, and every version it says it runs on. */
export async function supported(machine, channel, env = process.env) {
  const { base, json } = await siteJson(channel, "discord.json", (json) => json?.distros, env);
  const pin = json.distros[machine.pin];
  if (!pin) throw new Error(`Sunbird pins no Discord build for ${machine.pin}.`);
  return {
    build: checkBuild(pin, { allowLocal: isLocal(base) }),
    tested: new Set([pin.version, pin.previous?.version, ...Object.keys(json.loaders ?? {})].filter(Boolean)),
  };
}

/** Discord's newest build on one of its release channels, which Sunbird may not know yet. */
export async function newest(machine, release) {
  const query = new URLSearchParams({ channel: release, platform: machine.cdnOs, arch: machine.cdnArch });
  const response = await get(`https://updates.discord.com/distributions/phoenix/manifests/latest?${query}`);
  const { full } = await response.json();
  return checkBuild({ version: full?.host_version?.join("."), url: full?.url, sha256: full?.package_sha256, size: full?.package_size });
}

/** Downloads to `file`, and throws unless every byte is what the pin promised. */
export async function download(build, file, onProgress = () => {}) {
  const response = await get(build.url);
  const hash = createHash("sha256");
  let bytes = 0;
  const check = new Transform({
    transform(chunk, _, done) {
      hash.update(chunk);
      bytes += chunk.length;
      onProgress(bytes, build.size);
      done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), check, createWriteStream(file));
  if (build.size && bytes !== build.size) throw new Error(`The download is ${bytes} bytes, not the expected ${build.size}.`);
  if (hash.digest("hex") !== build.sha256) throw new Error("The download's SHA-256 doesn't match, so it was not used.");
}

const text = (bytes) => {
  const end = bytes.indexOf(0);
  return bytes.toString("utf8", 0, end < 0 ? bytes.length : end);
};
const octal = (bytes) => {
  const field = text(bytes).trim();
  if (!/^[0-7]+$/.test(field)) throw new Error("The package has a broken tar header.");
  return parseInt(field, 8);
};

function safeParts(path) {
  const parts = path.split("/");
  if (/[\\:\0]/.test(path) || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error(`The package has an unsafe path: ${path}`);
  }
  return parts;
}

/** Reads exact byte counts out of a stream without holding a whole file in memory. */
class Reader {
  #chunks;
  #left = Buffer.alloc(0);
  constructor(stream) {
    this.#chunks = stream[Symbol.asyncIterator]();
  }
  async *take(size) {
    while (size > 0) {
      if (!this.#left.length) {
        const { done, value } = await this.#chunks.next();
        if (done) throw new Error("The package ends too early.");
        this.#left = value;
        continue;
      }
      const chunk = this.#left.subarray(0, size);
      this.#left = this.#left.subarray(chunk.length);
      size -= chunk.length;
      yield chunk;
    }
  }
  async bytes(size) {
    const parts = [];
    for await (const part of this.take(size)) parts.push(part);
    return Buffer.concat(parts);
  }
  async skip(size) {
    for await (const _ of this.take(size));
  }
  async finish() {
    while (!(await this.#chunks.next()).done);
  }
}

/** Unpacks the `files/` folder of Discord's brotli-compressed tar into `directory`. */
export async function unpack(file, directory) {
  const source = createReadStream(file);
  const brotli = createBrotliDecompress();
  const piped = pipeline(source, brotli);
  // The reader below reports the same failure.
  piped.catch(() => {});
  const reader = new Reader(brotli);
  const seen = new Set();
  let longName;
  try {
    while (true) {
      const header = await reader.bytes(512);
      if (header.every((byte) => byte === 0)) break;
      const sum = octal(header.subarray(148, 156));
      header.fill(32, 148, 156);
      if (header.reduce((total, byte) => total + byte, 0) !== sum) throw new Error("The package has a broken tar header.");

      const size = octal(header.subarray(124, 136));
      const padding = (512 - (size % 512)) % 512;
      const type = String.fromCharCode(header[156] || 48);
      if (type === "L") {
        longName = text(await reader.bytes(size));
        await reader.skip(padding);
        continue;
      }
      const prefix = header.toString("latin1", 257, 263) === "ustar\0" ? text(header.subarray(345, 500)) : "";
      const path = longName ?? (prefix ? `${prefix}/` : "") + text(header.subarray(0, 100));
      longName = undefined;
      if (type === "5" || !path.startsWith("files/")) {
        await reader.skip(size + padding);
        continue;
      }
      if (type !== "0") throw new Error(`The package has an entry that isn't a plain file: ${path}`);
      const parts = safeParts(path.slice("files/".length));
      const key = parts.join("/").toLowerCase();
      if (seen.has(key) && process.platform !== "linux") throw new Error(`The package lists ${path} twice.`);
      seen.add(key);

      const target = join(directory, ...parts);
      await mkdir(dirname(target), { recursive: true });
      const mode = octal(header.subarray(100, 108)) & 0o777;
      await pipeline(reader.take(size), createWriteStream(target, { mode, flags: "wx" }));
      await reader.skip(padding);
    }
    await reader.finish();
    await piped;
  } finally {
    source.destroy();
    brotli.destroy();
  }
  if (!seen.size) throw new Error("The package has no files in it.");
}
