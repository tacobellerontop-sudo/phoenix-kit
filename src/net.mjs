import { crc32 } from "node:zlib";

const SITE = "https://assets.sunbird.tools";
const MIRROR = "https://sunbird-tools.github.io/mirror";
export const RELEASES = "https://github.com/sunbird-tools/sunbird/releases/latest/download";

const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/;

/** SUNBIRD_SITE means what it does to Sunbird's installers: a local server, for testing. */
export function sites(env = process.env) {
  const site = env.SUNBIRD_SITE?.replace(/\/+$/, "");
  if (!site) return [SITE, MIRROR];
  if (!site.startsWith("https://") && !LOCAL.test(site)) {
    throw new Error("SUNBIRD_SITE must be https:// or a localhost server.");
  }
  return [site];
}

export const isLocal = (url) => LOCAL.test(url);

export async function get(url, { timeout = 30_000 } = {}) {
  // No limit on the whole transfer: packages are hundreds of MB.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error("timed out")), timeout);
  try {
    const response = await fetch(url, { signal: abort.signal });
    if (!isLocal(url) && !response.url.startsWith("https://")) throw new Error("redirected away from https");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  } catch (error) {
    throw new Error(`Couldn't fetch ${url}: ${error.cause?.message ?? error.message}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

/** Small files only. A captive portal's page or a cut-off file fails the CRC check. */
export async function getChecked(url, crc) {
  const bytes = Buffer.from(await (await get(url)).arrayBuffer());
  if (!Number.isInteger(crc) || crc32(bytes) !== crc) throw new Error(`${url} doesn't match the checksum Sunbird lists for it.`);
  return bytes;
}

/** The first site that answers `path` with JSON that `valid` accepts, and that site's base. */
export async function siteJson(channel, path, valid, env) {
  const errors = [];
  for (const site of sites(env)) {
    const base = channel === "prerelease" ? `${site}/prerelease` : site;
    try {
      const json = await (await get(`${base}/${path}`)).json();
      if (!valid(json)) throw new Error(`${base}/${path} isn't what Sunbird publishes`);
      return { base, json };
    } catch (error) {
      errors.push(error.message);
    }
  }
  throw new Error(errors.join("\n"));
}

export const versionJson = (channel, env) =>
  siteJson(channel, "version.json", (json) => typeof json?.loader === "string", env);
