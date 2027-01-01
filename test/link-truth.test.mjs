import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../plugins/link-truth.js", import.meta.url), "utf8");

/** The parts of Sunbird's `phoenix` object the plugin uses. */
function load({ show = "all", rows = {}, channelId = null } = {}) {
  const state = { listeners: {}, updated: [], queries: [] };
  const phoenix = {
    settings: { define: () => ({ show }) },
    gateway: { messageCreate: "create", messageUpdate: "update" },
    on: (event, listener) => (state.listeners[event] = listener),
    here: () => ({ channelId }),
    stores: {
      async sql(query, key) {
        state.queries.push(query);
        const hit = Object.keys(rows).find((k) => (key.startsWith("%") ? k.endsWith(key.slice(1)) : k === key));
        return hit ? [{ v: rows[hit] }] : [];
      },
    },
    ui: {
      addMessageAccessory: ({ render }) => {
        state.render = render;
        return { update: (id) => state.updated.push(id) };
      },
    },
  };
  new Function("phoenix", source)(phoenix);
  state.draw = (content) => state.render({ messageId: "1", message: { content } });
  return state;
}

const text = (content, options) => load(options).draw(content)?.text;

test("shows where a masked link goes", () => {
  assert.equal(text("see [the docs](https://docs.rs/serde)"), "↗ docs.rs");
  assert.equal(text('a [b](<https://x.com/a>) [c](https://y.com/a_(b) "title")'), "↗ x.com\n↗ y.com");
  assert.equal(text("[a](https://x.com)[b](https://y.com)"), "↗ x.com\n↗ y.com");
});

test("warns when the text names another site", () => {
  assert.equal(text("[paypal.com](https://paypa1.example/login)"), "⚠ Says paypal.com, goes to paypa1.example");
  assert.equal(text("[log in at Steam.com now](http://evil.test:8080/x)"), "⚠ Says steam.com, goes to evil.test");
});

test("isn't fooled by user names, backslashes or look-alike letters", () => {
  assert.equal(text("[paypal.com](https://paypal.com@evil.test/)"), "⚠ Says paypal.com, goes to evil.test");
  assert.equal(text("[paypal.com](https://evil.test\\@paypal.com/)"), "⚠ Says paypal.com, goes to evil.test");
  assert.equal(text("[pay](https://xn--pypal-4ve.com)"), "⚠ Goes to xn--pypal-4ve.com (unusual letters)");
  assert.match(text("[pay](https://pаypal.com)"), /unusual letters/);
  assert.equal(text("[paypal.com](https://paypal.com.evil.test)"), "⚠ Says paypal.com, goes to paypal.com.evil.test");
});

test("finds a name behind many dots", () => {
  assert.equal(text(`[${"a.".repeat(30)}paypal.com](https://evil.test)`).startsWith("⚠"), true);
});

test("trusts subdomains and file names", () => {
  assert.equal(text("[github.com](https://gist.github.com/a)"), "↗ gist.github.com");
  assert.equal(text("[README.md](https://github.com/a)"), "↗ github.com");
});

test("leaves code, escapes and plain links alone", () => {
  for (const plain of ["`[a](https://x.com)`", "```\n[a](https://x.com)\n```", "\\[a](https://x.com)", "https://x.com", "hi", ""]) {
    assert.equal(load().draw(plain), null, plain);
  }
});

test("can show only the deceptive ones, which come first", () => {
  const both = "[a](https://x.com) [paypal.com](https://evil.test)";
  assert.equal(text(both).split("\n")[0], "⚠ Says paypal.com, goes to evil.test");
  assert.equal(text(both, { show: "suspicious" }), "⚠ Says paypal.com, goes to evil.test");
  assert.equal(load({ show: "suspicious" }).draw("[a](https://x.com)"), null);
});

test("reads history from the client's cache, and survives a missing message", async () => {
  const pad = (id) => id.padStart(20, "0");
  const rows = { [`${pad("5")}:${pad("9")}`]: JSON.stringify({ content: "[a](https://x.com)" }) };
  const open = load({ rows, channelId: "5" });
  assert.equal((await open.render({ messageId: "9" })).text, "↗ x.com");
  assert.equal(open.queries.length, 1, "the open channel needs no scan");
  assert.equal((await load({ rows, channelId: "6" }).render({ messageId: "9" })).text, "↗ x.com");
  assert.equal(await open.render({ messageId: "404" }), null);
});

test("an edit redraws with the new text, and a partial edit keeps the old", () => {
  const plugin = load();
  plugin.listeners.create({ id: "7", content: "[a](https://x.com)" });
  assert.equal(plugin.render({ messageId: "7" }).text, "↗ x.com");
  plugin.listeners.update({ id: "7", content: "[a](https://y.com)" });
  plugin.listeners.update({ id: "7" });
  assert.deepEqual(plugin.updated, ["7"]);
  assert.equal(plugin.render({ messageId: "7" }).text, "↗ y.com");
});

test("hostile text stays fast", () => {
  const started = performance.now();
  for (const piece of ["[", "[a](", "((", "[a](https://x.com/(", "a.", "`", "[[]"]) load().draw(`${piece.repeat(4000 / piece.length)}](`);
  for (const piece of ["a.", "a", "a-"]) load().draw(`[${piece.repeat(3900 / piece.length)}](https://x.com)`);
  assert.ok(performance.now() - started < 500);
});
