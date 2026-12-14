// Contract checks: the published files of the four origins agree with each other.
// Run: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import test from "node:test";

const VENDORS = ["apexmovers", "brightnest", "safehaul"];

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
}

test("MoveCalm manifest and network agree", async () => {
  const manifest = await readJson("../agent-manifest.json");
  const network = await readJson("../movecalm.network.json");
  const entry = manifest.networks[0];
  assert.equal(entry.name, "movecalm");
  assert.equal(entry.hocon, "./movecalm.network.json");
  assert.equal(entry.front_man, network.tools[0].name);
  assert.deepEqual([...entry.sample_queries].sort(), [...network.metadata.sample_queries].sort());
  for (const action of manifest.actions.agentTools) {
    assert.ok(
      network.tools.some((agent) => agent.name === `website_${action}`),
      `network has no toolbox agent for ${action}`,
    );
    assert.ok(
      network.tools[0].tools.includes(`website_${action}`),
      `front agent does not list website_${action}`,
    );
  }
  assert.equal(manifest.actions.bridge, "./bridge/action-bridge.html");
  await access(new URL("../bridge/action-bridge.html", import.meta.url));
  await access(new URL("../bridge/agent-manifest.json", import.meta.url));
});

test("MoveCalm calls exactly the peers it lists", async () => {
  const manifest = await readJson("../agent-manifest.json");
  const network = await readJson("../movecalm.network.json");
  const partners = network.tools[0].tools.filter((tool) => tool.startsWith("http"));
  assert.equal(partners.length, 4);
  for (const url of partners) {
    const origin = new URL(url).origin;
    assert.ok(manifest.allowed_peers.includes(origin), `${origin} missing from allowed_peers`);
    assert.ok(network.link_labels[url], `${url} has no consent-card label`);
  }
  assert.equal(manifest.peer_policy.mode, "closed");
});

test("every vendor publishes a callable, self-consistent bundle", async () => {
  for (const vendor of VENDORS) {
    const manifest = await readJson(`../vendors/${vendor}/agent-manifest.json`);
    const network = await readJson(`../vendors/${vendor}/${vendor}.network.json`);
    const card = await readJson(`../vendors/${vendor}/pricing.json`);
    assert.equal(manifest.networks[0].name, vendor);
    assert.equal(card.vendor, vendor);
    assert.deepEqual([...manifest.networks[0].sample_queries].sort(), [...network.metadata.sample_queries].sort());
    for (const action of manifest.actions.agentTools) {
      assert.ok(network.tools[0].tools.includes(`website_${action}`), `${vendor}: ${action} not in the agent's tools`);
    }
    assert.deepEqual(manifest.allowed_peers, []);
    await access(new URL(`../vendors/${vendor}/bridge/bridge-actions.js`, import.meta.url));
    await access(new URL(`../vendors/${vendor}/pricing.json`, import.meta.url));
  }
});

test("all four origins publish the same calculator digest", async () => {
  const movecalm = await readJson("../calc/integrity.json");
  const digest = movecalm["calc/bundle-calc.js"];
  assert.equal(digest.length, 96);
  for (const vendor of VENDORS) {
    const other = await readJson(`../vendors/${vendor}/calc/integrity.json`);
    assert.equal(other["calc/bundle-calc.js"], digest, `${vendor} publishes a different calculator`);
  }
});

test("the pinned digest is the file the page actually runs", async () => {
  // The page fetches calc/bundle-calc.js, hashes it with SHA-384 and compares it to this
  // pin; a difference stops every quote (fail closed). Check the pin against the bytes.
  const { createHash } = await import("node:crypto");
  const pinned = (await readJson("../calc/integrity.json"))["calc/bundle-calc.js"];
  const calc = await readFile(new URL("../calc/bundle-calc.js", import.meta.url));
  assert.equal(createHash("sha384").update(calc).digest("hex"), pinned);
  for (const vendor of VENDORS) {
    const copy = await readFile(new URL(`../vendors/${vendor}/calc/bundle-calc.js`, import.meta.url));
    assert.equal(createHash("sha384").update(copy).digest("hex"), pinned, `${vendor} serves a different calculator file`);
  }
});

test("a calculator that does not match its pin stops every quote", async () => {
  // Fail closed, without a browser: the same page object the site uses, with the calculator
  // bytes and their pin deliberately disagreeing.
  const { App } = await import("../concierge.js");
  globalThis.location = { href: "https://caller.test/movecalm/", origin: "https://caller.test" };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.endsWith("calc/bundle-calc.js")) {
      return new Response("// a different calculator\n", { status: 200 });
    }
    if (href.endsWith("calc/integrity.json")) {
      return new Response(JSON.stringify({ "calc/bundle-calc.js": "0".repeat(96) }), { status: 200 });
    }
    throw new Error(`unexpected fetch: ${href}`);
  };
  try {
    const integrity = await App.page.verifyCalculator();
    assert.equal(integrity.ok, false, "a digest mismatch must not pass");
    assert.match(integrity.note, /does not match/);
    const quote = await App.page.quoteBundle();
    assert.equal(quote.ok, false, "nothing may be quoted after a mismatch");
    assert.match(quote.reason, /integrity check/);
  } finally {
    globalThis.fetch = realFetch;
    delete globalThis.location;
  }
});
