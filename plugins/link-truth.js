// @description Shows where masked links really go, and warns when the text names a different site
// @version 0.1.0
// @author phoenix-kit
// @permissions gateway
(() => {
  const WARN = 0xfff0b232;
  const MUTED = 0xff949ba4;
  const KEPT = 500;
  const LINES = 5;

  const settings = phoenix.settings.define({
    show: {
      type: "select",
      title: "Show destinations for",
      options: [
        { value: "all", label: "Every masked link" },
        { value: "suspicious", label: "Only links that look deceptive" },
      ],
      default: "all",
      onChange: () => accessory.update(),
    },
  });

  // [text](url), [text](<url>) and [text](url "title"), not \[escaped](links).
  const MASKED =
    /(?<!\\)\[((?:\\.|[^\[\]\\]|\[[^\[\]]*\])+)\]\(\s*(?:<([^<>\s]+)>|((?:[^\s()<>]|\([^\s()]*\))+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
  const CODE = /```[\s\S]*?```|``[^`]*``|`[^`\n]*`/g;
  // Bounded, since a long label of dots would otherwise stall the chat in QuickJS.
  const DOMAIN = /(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.){1,8}\p{L}{2,24}(?![\p{L}\p{N}])/giu;

  // QuickJS has no URL. Like a browser: a backslash ends the host too, and
  // everything before the last @ is a user name, a favorite for fake hosts.
  const hostOf = (url) => {
    const authority = /^https?:[\\/]{2}([^\\/?#]*)/i.exec(url)?.[1];
    return authority?.split("@").pop().replace(/:\d*$/, "").replace(/\.$/, "").toLowerCase();
  };

  const related = (a, b) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

  // A file name like notes.md reads as a domain, but deceives nobody about the site.
  const FILES = /\.(?:md|txt|pdf|png|jpe?g|gif|webp|mp[34]|zip|js|ts|rs|py|json|html?|css|exe|toml|ya?ml)$/i;

  const inspect = (content) => {
    const found = new Map();
    for (const [, label, bracketed, bare] of content.replace(CODE, " ").matchAll(MASKED)) {
      const host = hostOf(bracketed ?? bare);
      if (!host) continue;
      const claims = (label.match(DOMAIN) ?? []).map((name) => name.toLowerCase()).filter((name) => !FILES.test(name));
      const fake = claims.find((name) => !related(name, host));
      const lookalike = /[^\x00-\x7f]/.test(host) || /(^|\.)xn--/.test(host);
      const text = fake ? `⚠ Says ${fake}, goes to ${host}` : lookalike ? `⚠ Goes to ${host} (unusual letters)` : `↗ ${host}`;
      found.set(text, Boolean(fake || lookalike));
    }
    return [...found].map(([text, suspicious]) => ({ text, suspicious }));
  };

  // Newer than the cache the client hands to `render`, which an edit reaches late.
  const recent = new Map();
  const remember = ({ id, content }) => {
    if (typeof content !== "string") return false;
    recent.delete(id);
    recent.set(id, content);
    if (recent.size > KEPT) recent.delete(recent.keys().next().value);
    return true;
  };

  // Desktop hands `render` only the id, so history comes from the client's own cache, keyed
  // `<channel>:<message>` with both ids padded to 20 digits. The open channel gives the whole
  // key. Only a message from elsewhere, like a search result, needs the slower scan.
  const cached = async (messageId) => {
    const pad = (id) => id.padStart(20, "0");
    const channel = phoenix.here?.().channelId;
    const find = async (where, key) => (await phoenix.stores.sql(`SELECT v FROM messages WHERE ${where} LIMIT 1`, key))[0];
    const row =
      (channel && (await find("k = ?", `${pad(channel)}:${pad(messageId)}`))) ||
      (await find("k LIKE ?", `%:${pad(messageId)}`));
    return row && (typeof row.v === "string" ? JSON.parse(row.v) : row.v).content;
  };

  const draw = (content) => {
    if (!content?.includes("](")) return null;
    const links = inspect(content)
      .filter(({ suspicious }) => suspicious || settings.show === "all")
      .sort((a, b) => b.suspicious - a.suspicious);
    if (!links.length) return null;
    const lines = links.slice(0, LINES).map(({ text }) => text);
    if (links.length > LINES) lines.push(`and ${links.length - LINES} more`);
    return { text: lines.join("\n"), color: links[0].suspicious ? WARN : MUTED };
  };

  const accessory = phoenix.ui.addMessageAccessory({
    render({ messageId, message }) {
      const content = recent.get(messageId) ?? message?.content;
      return content === undefined ? cached(messageId).then(draw, () => null) : draw(content);
    },
  });

  const { messageCreate, messageUpdate } = phoenix.gateway;
  if (messageCreate) phoenix.on(messageCreate, remember);
  if (messageUpdate) {
    phoenix.on(messageUpdate, (message) => {
      if (remember(message)) accessory.update(message.id);
    });
  }
})();
