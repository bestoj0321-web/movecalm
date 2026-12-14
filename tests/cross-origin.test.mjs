// Stage 2: the three vendors answer from their own origins, and the page only trusts a
// peer it has read. These tests are the rules, without a browser or a network.
// Run: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { VENDORS, isPrivateHost, normalizePeerUrl, pickManifestNetwork } from "../concierge.js";

const CALLER = "https://bestoj0321-web.github.io";

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
}

test("links.json sends every vendor to its own https origin", async () => {
  const links = await readJson("../links.json");
  const origins = [];
  for (const vendor of VENDORS) {
    const value = links.networks[vendor.id];
    assert.equal(typeof value, "string", `${vendor.id} has no published origin`);
    const url = new URL(value);
    assert.equal(url.protocol, "https:", `${vendor.id} must be https`);
    assert.notEqual(url.origin, CALLER, `${vendor.id} still points at the caller's own origin`);
    origins.push(url.origin);
  }
  assert.equal(new Set(origins).size, origins.length, "two vendors share an origin, so the call is not cross-origin");
  assert.ok(origins.every((origin) => origin.endsWith(".netlify.app") || origin.endsWith(".pages.dev") || origin.endsWith(".vercel.app") || origin.endsWith(".web.app")),
    "every vendor should sit on a hosted origin, not on the caller");
});

test("a vendor origin publishes the network its id names", async () => {
  const links = await readJson("../links.json");
  for (const vendor of VENDORS) {
    const base = new URL(links.networks[vendor.id]);
    const manifest = await readJson(`../vendors/${vendor.id}/agent-manifest.json`);
    const networkUrl = new URL(`${vendor.id}`, base).href;
    const published = new URL(manifest.networks[0].hocon, base).href;
    assert.equal(manifest.networks[0].name, vendor.id);
    assert.equal(new URL(networkUrl).pathname, `/${vendor.id}`);
    assert.equal(new URL(published).pathname, `/${vendor.id}.network.json`);
  }
});

test("the manifest allows exactly the peers its instructions call", async () => {
  const manifest = await readJson("../agent-manifest.json");
  const network = await readJson("../movecalm.network.json");
  const called = new Set();
  for (const agent of network.tools) {
    for (const tool of agent.tools || []) {
      if (typeof tool === "string" && tool.startsWith("http")) {
        called.add(new URL(tool).origin);
      }
    }
  }
  assert.deepEqual([...manifest.allowed_peers].sort(), [...called].sort());
  assert.ok(!manifest.allowed_peers.includes(CALLER), "the caller's own origin is not a peer");
});

test("normalizePeerUrl refuses anything the runtime must not contact", () => {
  const peer = normalizePeerUrl("https://overlap-ana.vercel.app/overlap_pass", CALLER);
  assert.equal(peer.ok, true);
  assert.equal(peer.origin, "https://overlap-ana.vercel.app");
  assert.equal(peer.folder, "https://overlap-ana.vercel.app/");
  assert.equal(peer.expectsNetwork, "overlap_pass");

  const folder = normalizePeerUrl("https://apexmovers-movecalm.netlify.app/", CALLER);
  assert.equal(folder.ok, true);
  assert.equal(folder.expectsNetwork, null);

  const cases = [
    ["", "empty"],
    ["not a url", "no scheme"],
    ["ftp://example.com/x", "protocol"],
    ["http://example.com/agents/x", "plain http"],
    ["https://user:pw@example.com/agents/x", "credentials"],
    ["https://example.com/agents/x?token=1", "query"],
    [`${CALLER}/movecalm/apexmovers`, "own origin"],
    ["https://127.0.0.1/agents/x", "loopback"],
    ["http://localhost:8080/agents/x", "loopback"],
    ["https://[::1]/agents/x", "loopback"],
    ["https://192.168.0.5/agents/x", "private range"],
    ["https://10.1.2.3/agents/x", "private range"],
    ["https://box.local/agents/x", "link-local name"],
  ];
  for (const [value, why] of cases) {
    const result = normalizePeerUrl(value, CALLER);
    assert.equal(result.ok, false, `${why}: ${value} should be refused`);
    assert.equal(typeof result.reason, "string");
  }
  // A laptop may talk to a laptop; the same rules relax only when the page itself is local.
  assert.equal(normalizePeerUrl("http://localhost:8080/agents/x", "http://localhost:5173").ok, true);
  assert.equal(isPrivateHost("metadata.google.internal"), true);
  assert.equal(isPrivateHost("overlap-ana.vercel.app"), false);
});

test("a peer whose name does not match is refused, not substituted", () => {
  const manifest = { networks: [{ name: "apexmovers", front_man: "apexmovers_assistant", hocon: "./apexmovers.network.json" }] };
  const exact = pickManifestNetwork(manifest, "apexmovers");
  assert.equal(exact.ok, true);
  assert.equal(exact.entry.name, "apexmovers");

  const mismatch = pickManifestNetwork(manifest, "brightnest");
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.reason, /Name mismatch/);

  // The manifest still publishes one network, so a folder URL resolves without a name.
  assert.equal(pickManifestNetwork(manifest, null).ok, true);

  const two = { networks: [{ name: "a" }, { name: "b" }] };
  assert.equal(pickManifestNetwork(two, null).ok, false, "an ambiguous folder is refused");
  assert.equal(pickManifestNetwork(two, "b").ok, true);
  assert.equal(pickManifestNetwork({}, "x").ok, false);
  assert.equal(pickManifestNetwork({ networks: [{ name: "x" }] }, "x-y").ok, false);
});

test("every vendor page links back to the live concierge, not to a relative folder", async () => {
  const links = await readJson("../links.json");
  for (const vendor of VENDORS) {
    const html = await readFile(new URL(`../vendors/${vendor.id}/index.html`, import.meta.url), "utf8");
    assert.ok(html.includes("https://bestoj0321-web.github.io/movecalm/"), `${vendor.id} must link to the live concierge`);
    assert.ok(!html.includes("../../index.html"), `${vendor.id} still links two folders up`);
    assert.ok(new URL(links.networks[vendor.id]).origin !== CALLER);
  }
});
