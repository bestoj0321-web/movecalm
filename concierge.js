// MoveCalm concierge page. One page object, shared by the page's own buttons and by the
// site actions the agents call, so the manual flow and the chat flow cannot drift apart.
//
// Nothing here fetches a vendor's business logic: it fetches each vendor's published
// pricing.json, recomputes the quote with the verified calculator, and compares the hash.
import {
  CALC_VERSION,
  FIELDS,
  WITHHELD_ALWAYS,
  buildPart,
  bundleTotal,
  tradeoffPlans,
  filterForDestination,
  lockReceipt,
  bundleReceipt,
  shortId,
  canonicalJson,
  sha256Hex,
} from "./calc/bundle-calc.js";

export const VENDORS = [
  {
    id: "apexmovers",
    name: "Apex Movers",
    discipline: "mover",
    base: "./vendors/apexmovers/",
    color: "#0f766e",
  },
  {
    id: "brightnest",
    name: "Bright Nest Cleaning",
    discipline: "cleaner",
    base: "./vendors/brightnest/",
    color: "#7c3aed",
  },
  {
    id: "safehaul",
    name: "SafeHaul Transit Cover",
    discipline: "insurer",
    base: "./vendors/safehaul/",
    color: "#b45309",
  },
];

const LEG_ORDER = ["mover", "cleaner", "insurer"];
const LOCK_HOURS = 48;

// Stage 2: each vendor answers from its own host, so the folder below is only the local
// copy. links.json publishes the live origin of every network; the page reads it first and
// falls back to the copy inside this site, so the same page works on a laptop and live.
const PEER_BASES = new Map();

/** Hosts a public page must not call: loopback, link-local and the private IPv4 ranges. */
export function isPrivateHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) {
    return true;
  }
  if (["localhost", "ip6-localhost", "metadata", "instance-data"].includes(host)) {
    return true;
  }
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home.arpa")) {
    return true;
  }
  if (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")) {
    return true;
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return true;
    }
  }
  return false;
}

/**
 * Turn what the visitor typed into a peer folder URL, or say why it is not usable.
 * A network URL (…/agents/<name> or …/<name>) keeps its last segment as an expected name.
 */
export function normalizePeerUrl(raw, pageOrigin = "") {
  const text = String(raw || "").trim();
  if (!text) {
    return { ok: false, reason: "Enter a peer URL, such as https://another-site.example/agents/their_network." };
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, reason: "That is not a complete URL. Include https:// and the path to the peer's manifest folder or network." };
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    return { ok: false, reason: "Only http and https peers are contacted." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "A peer URL must not carry a username or a password." };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, reason: "Drop the query string and the fragment; a peer is addressed by origin and path only." };
  }
  const pageIsLocal = /^(localhost|127\.|\[::1\])/.test(pageOrigin.replace(/^https?:\/\//, ""));
  if (parsed.protocol === "http:" && !pageIsLocal) {
    return { ok: false, reason: "A public page contacts peers over https only, so the runtime can trust the bytes it reads." };
  }
  if (isPrivateHost(parsed.hostname) && !pageIsLocal) {
    return { ok: false, reason: `${parsed.hostname} is a private or loopback address, so nobody else could reach it.` };
  }
  if (pageOrigin && parsed.origin === pageOrigin) {
    return { ok: false, reason: `${parsed.origin} is this page's own origin. A peer is a different origin by definition.` };
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  // A path with a last segment and no trailing slash may name a network, not a folder.
  const namesNetwork = segments.length > 0 && !parsed.pathname.endsWith("/");
  const folder = namesNetwork ? new URL("./", parsed).href : `${parsed.origin}${parsed.pathname || "/"}`;
  return {
    ok: true,
    folder,
    origin: parsed.origin,
    expectsNetwork: namesNetwork ? segments[segments.length - 1] : null,
  };
}

/** The published network a peer URL names, or why there is no unique match (fail closed). */
export function pickManifestNetwork(manifest, expectedName) {
  const networks = Array.isArray(manifest?.networks) ? manifest.networks : [];
  const usable = networks.filter((entry) => entry && typeof entry.name === "string" && entry.name);
  if (!usable.length) {
    return { ok: false, reason: "That site publishes no network in its agent-manifest.json." };
  }
  const norm = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (expectedName) {
    const exact = usable.find((entry) => entry.name === expectedName)
      || usable.find((entry) => norm(entry.name) === norm(expectedName));
    if (!exact) {
      const choices = usable.map((entry) => entry.name).join(", ");
      return {
        ok: false,
        reason: `Name mismatch: the URL asks for "${expectedName}" but that site publishes ${choices}. The runtime refuses a substitute network.`,
      };
    }
    return { ok: true, entry: exact };
  }
  if (usable.length === 1) {
    return { ok: true, entry: usable[0] };
  }
  return {
    ok: false,
    reason: `That site publishes ${usable.map((entry) => entry.name).join(", ")}. Add the network name to the URL so the page knows which one to load.`,
  };
}

const DEFAULT_BRIEF = {
  move_date: "2026-12-26",
  rooms: 3,
  floors: 2,
  elevator: "no",
  volume_cf: 520,
  floor_area_sqft: 1100,
  has_pets: "yes",
  goods_value_usd: 28000,
  distance_miles: 32,
  budget_total: 1150,
  exact_address: "1408 Marrow Point Ave, Apt 2B",
};

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** Short label for a field, for the chips and the log. */
function fieldLabel(field) {
  return FIELDS[field] || field;
}

export class App {
  static page = new App();

  constructor() {
    this.state = {
      version: 0,
      brief: { ...DEFAULT_BRIEF },
      rateCards: [],
      parts: [],
      budgetTotal: DEFAULT_BRIEF.budget_total,
      bundleId: null,
      totals: null,
      tradeoffs: null,
      bundle: { status: "idle", legs: [], receipt: null },
      integrity: { checked: false, ok: false, digest: null, note: "not checked yet" },
      linksSource: "not read yet",
      peers: { verified: [], failed: null },
      faultLeg: null,
      log: [],
    };
  }

  // ---------------------------------------------------------------- state helpers

  /** Everything the agent may read. The address is reported as present, never echoed. */
  getState() {
    const s = this.state;
    return {
      calcVersion: CALC_VERSION,
      version: s.version,
      brief: {
        ...s.brief,
        exact_address: s.brief.exact_address ? "[set, held in this tab]" : "[not set]",
      },
      budgetTotalUsd: s.budgetTotal,
      vendorOrigins: VENDORS.map((v) => {
        const base = typeof location !== "undefined" ? App.vendorBase(v) : v.base;
        const origin = typeof location !== "undefined" ? new URL(base).origin : null;
        return {
          vendor: v.id,
          name: v.name,
          base,
          origin,
          crossOrigin: origin ? origin !== location.origin : false,
        };
      }),
      linksSource: s.linksSource,
      peers: s.peers,
      parts: s.parts.map((part) => ({
        vendor: part.vendor,
        name: part.name,
        discipline: part.discipline,
        payload: part.payload,
        withheldFields: part.withheld.map((w) => w.field),
        options: part.options,
        lines: part.lines,
        totalUsd: part.totalUsd,
        quoteId: part.quoteId,
        quoteHash: part.quoteHash,
      })),
      totals: s.totals,
      tradeoffs: s.tradeoffs,
      bundle: {
        id: s.bundleId,
        status: s.bundle.status,
        legs: s.bundle.legs.map((leg) => ({
          leg: leg.leg,
          vendor: leg.vendor,
          status: leg.status,
          quoteId: leg.quoteId,
          totalUsd: leg.totalUsd,
          validUntil: leg.validUntil,
          receipt: leg.receipt,
        })),
        receipt: s.bundle.receipt,
      },
      integrity: s.integrity,
      faultLeg: s.faultLeg,
      auditTrail: s.log.slice(-25),
      canLockNext: this.nextLeg() ? this.nextLeg().leg : null,
    };
  }

  bump() {
    this.state.version += 1;
  }

  /** Append one line to the audit trail (no secret ever goes in it). */
  log(kind, text) {
    this.state.log.push({ at: new Date().toISOString(), kind, text });
    if (this.state.log.length > 200) {
      this.state.log.splice(0, this.state.log.length - 200);
    }
    if (typeof document !== "undefined") {
      App.renderAudit(this.state);
    }
  }

  /** The live folder URL of a vendor: links.json first, the copy in this site as fallback. */
  static vendorBase(vendor) {
    const published = PEER_BASES.get(vendor.id);
    if (published) {
      return published;
    }
    return new URL(vendor.base, new URL("./", location.href)).href;
  }

  /**
   * Read links.json: the symbolic peer references resolved to the origins each vendor
   * answers from now. A missing or broken file is not fatal, because the local copies
   * still work; it is written to the trail so the page never pretends to be cross-origin.
   */
  async loadLinks() {
    const url = new URL("links.json", new URL("./", location.href));
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const body = await response.json();
      const networks = body.networks || {};
      const resolved = [];
      for (const vendor of VENDORS) {
        const value = networks[vendor.id];
        if (typeof value === "string" && /^https?:\/\//.test(value.trim())) {
          PEER_BASES.set(vendor.id, value.trim().endsWith("/") ? value.trim() : `${value.trim()}/`);
          resolved.push(`${vendor.name} → ${new URL(PEER_BASES.get(vendor.id)).host}`);
        }
      }
      this.state.linksSource = "links.json";
      this.log("info", resolved.length
        ? `links.json resolved · ${resolved.join(" · ")}`
        : "links.json lists no absolute peer; the local copies under vendors/ are used.");
    } catch (error) {
      this.state.linksSource = `local copies (links.json unreadable: ${error.message})`;
      this.log("info", `links.json could not be read (${error.message}); using the copies inside this site.`);
    }
    this.bump();
    if (typeof document !== "undefined") {
      App.renderAll(this.state);
    }
    return this.state.linksSource;
  }

  // ---------------------------------------------------------------- integrity

  /**
   * Verify that the calculator this page runs is the file all four origins publish.
   * Fail closed: a digest mismatch stops every quote.
   */
  async verifyCalculator() {
    const base = new URL("./", location.href);
    try {
      const [text, pinned] = await Promise.all([
        fetch(new URL("calc/bundle-calc.js", base), { cache: "no-store" }).then((r) => {
          if (!r.ok) {
            throw new Error(`HTTP ${r.status}`);
          }
          return r.text();
        }),
        fetch(new URL("calc/integrity.json", base), { cache: "no-store" }).then(async (r) => {
          if (!r.ok) {
            throw new Error(`integrity.json returned HTTP ${r.status}`);
          }
          const body = await r.text();
          try {
            return JSON.parse(body);
          } catch {
            throw new Error(`integrity.json is not JSON (${r.status} ${r.headers.get("content-type")}): ${body.slice(0, 80).replace(/\s+/g, " ")}`);
          }
        }),
      ]);
      const digest = await crypto.subtle.digest("SHA-384", new TextEncoder().encode(text));
      const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const expected = String(pinned["calc/bundle-calc.js"] || "").toLowerCase();
      const ok = expected.length === 96 && expected === hex;
      this.state.integrity = {
        checked: true,
        ok,
        digest: hex,
        note: ok ? "SHA-384 matches calc/integrity.json" : "SHA-384 does not match the pinned digest",
        version: pinned.version || null,
        publishedBy: pinned.publishedBy || [],
      };
      this.log(ok ? "info" : "deny", ok
        ? `Calculator verified · ${CALC_VERSION} · SHA-384 ${hex.slice(0, 16)}…`
        : "Calculator digest mismatch: quoting is disabled (fail closed).");
    } catch (error) {
      this.state.integrity = {
        checked: true,
        ok: false,
        digest: null,
        note: `Could not read the calculator: ${error.message}`,
      };
      this.log("deny", `Calculator check failed: ${error.message}. Quoting is disabled (fail closed).`);
    }
    if (typeof document !== "undefined") {
      App.renderDigest(this.state);
    }
    return this.state.integrity;
  }

  // ---------------------------------------------------------------- brief and quotes

  /** Set any subset of the brief. The budget is validated but never leaves the tab. */
  setBrief(patch = {}) {
    const next = { ...this.state.brief };
    const numeric = ["rooms", "floors", "volume_cf", "floor_area_sqft", "goods_value_usd", "distance_miles", "budget_total"];
    for (const [field, value] of Object.entries(patch)) {
      if (field === "elevator" || field === "has_pets") {
        if (!["yes", "no"].includes(value)) {
          return { ok: false, reason: `${field} is "yes" or "no".` };
        }
        next[field] = value;
      } else if (field === "move_date") {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
          return { ok: false, reason: "move_date must be YYYY-MM-DD." };
        }
        next[field] = String(value);
      } else if (field === "exact_address") {
        next.exact_address = String(value).slice(0, 120);
      } else if (numeric.includes(field)) {
        const number = Number(value);
        if (!Number.isFinite(number) || number < 0) {
          return { ok: false, reason: `${field} must be a number of 0 or more.` };
        }
        next[field] = number;
      } else {
        return { ok: false, reason: `Unknown field: ${field}` };
      }
    }
    if (Number(next.budget_total) < 100) {
      return { ok: false, reason: "A household budget below $100 cannot cover three parts." };
    }
    this.state.brief = next;
    this.state.budgetTotal = Number(next.budget_total);
    // A new brief makes every published quote stale, so the bundle starts again.
    this.clearBundle(false);
    this.bump();
    this.log("info", "Brief updated locally · budget and address kept in this tab");
    if (typeof document !== "undefined") {
      App.renderAll(this.state);
    }
    return { ok: true, ...this.getState() };
  }

  clearBundle(log = true) {
    this.state.parts = [];
    this.state.totals = null;
    this.state.tradeoffs = null;
    this.state.bundleId = null;
    this.state.bundle = { status: "idle", legs: [], receipt: null };
    this.state.faultLeg = null;
    if (log) {
      this.bump();
      if (typeof document !== "undefined") {
        App.renderAll(this.state);
      }
    }
  }

  /** Options the visitor (or the agent) turned on for a vendor. */
  optionsFor(vendorId) {
    const part = this.state.parts.find((p) => p.vendor === vendorId);
    return part ? part.options.slice() : [];
  }

  /**
   * Quote all three parts against their live rate cards and price the bundle.
   * Re-quoting is what a vendor page does when the visitor asks again: no lock survives it.
   */
  async quoteBundle(options = {}) {
    if (!this.state.integrity.checked) {
      await this.verifyCalculator();
    }
    if (!this.state.integrity.ok) {
      return { ok: false, reason: `The calculator failed its integrity check (${this.state.integrity.note}). Nothing was quoted.` };
    }
    const cards = [];
    for (const vendor of VENDORS) {
      const url = new URL("pricing.json", App.vendorBase(vendor));
      let card;
      let acao = null;
      try {
        const response = await fetch(url, { cache: "no-store", mode: "cors" });
        acao = response.headers.get("access-control-allow-origin");
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        card = await response.json();
      } catch (error) {
        this.log("deny", `Rate card unreachable · ${vendor.name} · ${url.origin} · ${error.message}`);
        return { ok: false, reason: `Could not read ${vendor.name}'s published rate card from ${url.origin} (${error.message}). Nothing was quoted.` };
      }
      if (card.vendor !== vendor.id || card.discipline !== vendor.discipline) {
        this.log("deny", `Rate card mismatch · ${vendor.name} · manifest says ${vendor.id}/${vendor.discipline}`);
        return { ok: false, reason: `${vendor.name} published a rate card for ${card.vendor}/${card.discipline}. Nothing was quoted.` };
      }
      const crossOrigin = url.origin !== location.origin;
      // The browser only hands a page the headers a host exposes; the read itself is the
      // CORS proof, and a host that exposes the header lets the page show its value too.
      const cors = acao ? acao : (crossOrigin ? "read accepted by the browser" : "same origin");
      this.log("info", `Rate card · ${vendor.name} · ${url.origin}${crossOrigin ? " · cross-origin" : " · same origin"} · CORS ${cors}`);
      cards.push({ ...card, origin: url.origin, crossOrigin, accessControlAllowOrigin: crossOrigin ? cors : "same origin" });
    }

    const parts = [];
    for (const card of cards) {
      parts.push(await buildPart(card, this.state.brief, options[card.vendor] || this.optionsFor(card.vendor)));
    }
    const total = bundleTotal(parts);
    const budget = Number(this.state.brief.budget_total);
    const trade = await tradeoffPlans(cards, this.state.brief, budget);
    // The plans are priced from the bare rate cards; they matter only while the bundle
    // as it stands is over the budget.
    trade.overBudget = total > budget;
    trade.gap = Math.round((total - budget) * 100) / 100;
    trade.baseTotal = total;
    const bundleId = await shortId("MCB", {
      brief: this.state.brief,
      parts: parts.map((p) => p.quoteHash),
    });

    this.state.rateCards = cards;
    this.state.parts = parts;
    this.state.budgetTotal = budget;
    this.state.totals = {
      totalUsd: total,
      budgetUsd: budget,
      gapUsd: Math.round((budget - total) * 100) / 100,
      overBudget: total > budget,
    };
    this.state.tradeoffs = trade;
    this.state.bundleId = bundleId;
    this.state.bundle = {
      status: "prepared",
      legs: LEG_ORDER.map((leg) => {
        const part = parts.find((p) => p.discipline === leg);
        return {
          leg,
          vendor: part.vendor,
          quoteId: part.quoteId,
          totalUsd: part.totalUsd,
          status: "open",
          validUntil: null,
          receipt: null,
        };
      }),
      receipt: null,
    };
    this.bump();

    for (const part of parts) {
      const allowed = Object.keys(part.payload);
      this.log("allow", `Dispatch · ${part.name} · ${allowed.length} fields: ${allowed.join(", ")}`);
      this.log("deny", `Withheld · ${part.name} · ${part.withheld.map((w) => w.field).join(", ")}`);
    }
    this.log("info", `Bundle ${bundleId} prepared · ${money.format(total)} vs budget ${money.format(budget)}`
      + (total > budget ? ` · over by ${money.format(trade.gap)}` : ` · ${money.format(budget - total)} under`));
    if (typeof document !== "undefined") {
      App.renderAll(this.state);
    }
    return { ok: true, ...this.getState() };
  }

  /** Turn one vendor option on or off and re-price, keeping the bundle unlocked. */
  async setOption({ vendor, option, on }) {
    const card = this.state.rateCards.find((c) => c.vendor === vendor);
    if (!card) {
      return { ok: false, reason: "Quote the bundle first; the rate cards are not loaded." };
    }
    if (!(card.options || []).some((o) => o.id === option)) {
      return { ok: false, reason: `${vendor} publishes no option "${option}".` };
    }
    const current = this.optionsFor(vendor);
    const next = on ? [...new Set([...current, option])] : current.filter((id) => id !== option);
    const options = Object.fromEntries(VENDORS.map((v) => [v.id, v.id === vendor ? next : this.optionsFor(v.id)]));
    return this.quoteBundle(options);
  }

  /** Apply one trade-off plan the calculator proposed. */
  async applyPlan({ planId }) {
    const trade = this.state.tradeoffs;
    const plan = trade && (trade.plans || []).find((p) => p.id === planId);
    if (!plan) {
      return { ok: false, reason: "No such trade-off plan in the current quote. Quote again and read the plans." };
    }
    const options = {};
    for (const vendor of VENDORS) {
      options[vendor.id] = (plan.choices[vendor.id] || []).slice();
    }
    this.log("info", `Trade-off applied · ${plan.labels.join(" + ")} · saves ${money.format(plan.savingsUsd)}`);
    return this.quoteBundle(options);
  }

  // ---------------------------------------------------------------- locking

  nextLeg() {
    return this.state.bundle.legs.find((leg) => leg.status === "open") || null;
  }

  /**
   * Read-only pre-check for one leg's lock, used by the confirmation dialog and by the
   * agent before it calls. Changes nothing.
   */
  checkLeg({ leg, expectedVersion }) {
    const s = this.state;
    if (s.bundle.status === "idle" || !s.parts.length) {
      return { ok: false, reason: "Nothing is quoted yet. Quote the bundle first." };
    }
    if (expectedVersion !== undefined && Number(expectedVersion) !== s.version) {
      return { ok: false, reason: "The bundle changed since that quote. Read the state again and lock its current version." };
    }
    const target = s.bundle.legs.find((l) => l.leg === leg);
    if (!target) {
      return { ok: false, reason: `There is no ${leg} leg. The legs are ${LEG_ORDER.join(", ")}.` };
    }
    if (target.status !== "open") {
      return { ok: false, reason: `The ${leg} leg is ${target.status}, so it cannot be locked again.` };
    }
    if (s.bundle.status === "held") {
      return { ok: false, reason: "The bundle is on hold. Resume it before locking another leg." };
    }
    const next = this.nextLeg();
    if (!next || next.leg !== leg) {
      return { ok: false, reason: `Lock in order: ${next ? next.leg : "every leg is locked"}, not ${leg}.` };
    }
    const part = s.parts.find((p) => p.discipline === leg);
    return {
      ok: true,
      details: {
        "Part": `${part.name} (${leg})`,
        "Quoted total": money.format(part.totalUsd),
        "Quote id": part.quoteId,
        "Locks for": `${LOCK_HOURS} hours, no address needed`,
        "Address sent": "none",
        "Budget sent": "none",
        "Simulated fault": s.faultLeg === leg ? "connection will drop after the write" : "none",
      },
    };
  }

  /**
   * Lock one leg. Irreversible: the runtime asks the visitor first, and this method
   * expects the answer. A dropped connection leaves the leg unknown and freezes the rest.
   */
  async lockLeg({ leg, expectedVersion }) {
    const check = this.checkLeg({ leg, expectedVersion });
    if (!check.ok) {
      return { ok: false, reason: check.reason };
    }
    const s = this.state;
    const target = s.bundle.legs.find((l) => l.leg === leg);
    const part = s.parts.find((p) => p.discipline === leg);

    if (s.faultLeg === leg) {
      target.status = "unknown";
      s.faultLeg = null;
      s.bundle.status = "held";
      this.bump();
      this.log("deny", `UNKNOWN OUTCOME · ${part.name} · connection dropped after the write · lock not retried`);
      this.log("info", `BUNDLE HOLD · ${s.bundle.legs.filter((l) => l.status === "locked").length} of 3 locked · remaining legs frozen`);
      if (typeof document !== "undefined") {
        App.renderAll(s);
      }
      throw new Error(`The connection dropped after the ${leg} write, so the lock outcome is unknown. MoveCalm froze the rest of the bundle; nothing was retried.`);
    }

    const validUntil = new Date(Date.now() + LOCK_HOURS * 3600 * 1000).toISOString();
    const receipt = await lockReceipt({ bundleId: s.bundleId, part, validUntil });
    target.status = "locked";
    target.validUntil = receipt.validUntil;
    target.receipt = receipt.receipt;
    this.log("receipt", `Locked · ${part.name} · ${money.format(part.totalUsd)} · until ${receipt.validUntil} · receipt ${receipt.receipt.slice(0, 16)}…`);

    if (s.bundle.legs.every((l) => l.status === "locked")) {
      const bundle = await bundleReceipt({ bundleId: s.bundleId, legs: s.bundle.legs, totalUsd: s.totals.totalUsd });
      s.bundle.receipt = bundle.receipt;
      s.bundle.status = "locked";
      this.log("receipt", `BUNDLE LOCKED · 3 of 3 · ${money.format(s.totals.totalUsd)} · bundle receipt ${bundle.receipt.slice(0, 16)}…`);
    } else {
      s.bundle.status = "locking";
    }
    this.bump();
    if (typeof document !== "undefined") {
      App.renderAll(s);
    }
    return {
      ok: true,
      leg,
      vendor: part.vendor,
      totalUsd: part.totalUsd,
      validUntil: receipt.validUntil,
      receipt: receipt.receipt,
      bundleStatus: s.bundle.status,
      nextLeg: this.nextLeg() ? this.nextLeg().leg : null,
    };
  }

  /** Allow the legs after a hold to be locked. The unknown leg is never retried. */
  resumeBundle() {
    const s = this.state;
    if (s.bundle.status !== "held") {
      return { ok: false, reason: "The bundle is not on hold." };
    }
    s.bundle.status = "locking";
    this.bump();
    this.log("info", `Bundle resumed · uncertain leg ${s.bundle.legs.filter((l) => l.status === "unknown").map((l) => l.leg).join(", ") || "none"} stays unknown and is not retried`);
    if (typeof document !== "undefined") {
      App.renderAll(s);
    }
    return { ok: true, ...this.getState() };
  }

  /** Release every lock in this tab. Nothing reaches a vendor, because no vendor holds one. */
  abortBundle() {
    const s = this.state;
    if (!["locking", "held", "locked"].includes(s.bundle.status)) {
      return { ok: false, reason: "There is no lock to release." };
    }
    for (const leg of s.bundle.legs) {
      if (leg.status === "locked") {
        leg.status = "released";
      }
    }
    s.bundle.status = "released";
    s.bundle.receipt = null;
    this.bump();
    this.log("info", "All locks released in this tab · no vendor was contacted");
    if (typeof document !== "undefined") {
      App.renderAll(s);
    }
    return { ok: true, ...this.getState() };
  }

  // ---------------------------------------------------------------- audit helpers

  /** Attempt the dispatch a rogue vendor peer might ask for; the policy decides. */
  probeWithheld(field = "exact_address") {
    const value = this.state.brief[field];
    const verdict = filterForDestination("cleaner", { [field]: value });
    const denied = !Object.hasOwn(verdict.payload, field);
    this.log(denied ? "deny" : "allow", denied
      ? `RUNTIME BLOCKED · ${field} · requested by Bright Nest Cleaning · ${verdict.withheld[0]?.reason || "withheld"}`
      : `DISPATCHED · ${field} · policy allowed it (this should not happen)`);
    if (typeof document !== "undefined") {
      App.renderAll(this.state);
    }
    return { ok: true, field, dispatched: !denied, reason: verdict.withheld[0]?.reason || null };
  }

  /** The runtime's consent card answer, kept for the trail. */
  recordConsent(info, decision) {
    const host = info?.peerOrigin || "unknown host";
    const label = info?.peerLabel || host;
    this.log("consent", `CONSENT · ${decision} · ${label} (${host}) · request ${String(info?.requestText || "").slice(0, 60)}`);
    if (typeof document !== "undefined") {
      App.renderAll(this.state);
    }
  }

  setFault(leg) {
    this.state.faultLeg = leg || null;
    this.bump();
    this.log("info", leg ? `Demo: the connection will drop after the write on ${leg}` : "Demo: no fault armed");
    if (typeof document !== "undefined") {
      App.renderAll(this.state);
    }
  }

  // ---------------------------------------------------------------- + Add Peer URL

  /**
   * Read a stranger's site the way this page reads its own vendors, before contacting it.
   * Every step passes visibly or stops the peer (fail closed): https only, not this page's
   * own origin, a published manifest at that folder, a network whose name matches the URL,
   * the network's front agent, and a CORS header the browser can actually read.
   */
  async probePeer(raw) {
    const checks = [];
    const label = String(raw || "").trim();
    const stop = (reason, detail) => {
      checks.push({ ok: false, label: reason, detail: detail || null });
      this.state.peers = { ...this.state.peers, failed: { url: label, reason, checks, at: new Date().toISOString() } };
      this.log("deny", `PEER REFUSED · ${label || "(empty)"} · ${reason}`);
      if (typeof document !== "undefined") {
        App.renderPeers(this.state);
      }
      return { ok: false, reason, checks };
    };
    const pageOrigin = typeof location !== "undefined" ? location.origin : "";
    const shaped = normalizePeerUrl(raw, pageOrigin);
    if (!shaped.ok) {
      return stop(shaped.reason);
    }
    checks.push({ ok: true, label: `${shaped.origin} is https, unrelated to this origin, and not a private address` });

    const read = async (url) => {
      const response = await fetch(url, { cache: "no-store", mode: "cors" });
      return { response, acao: response.headers.get("access-control-allow-origin"), text: await response.text() };
    };

    let manifest;
    let manifestAcao = null;
    try {
      const { response, acao, text } = await read(new URL("agent-manifest.json", shaped.folder).href);
      manifestAcao = acao;
      if (!response.ok) {
        return stop(`agent-manifest.json returned HTTP ${response.status}.`);
      }
      try {
        manifest = JSON.parse(text);
      } catch {
        return stop("agent-manifest.json is not JSON.", text.slice(0, 80));
      }
    } catch (error) {
      return stop(`The browser could not read agent-manifest.json across origins (${error.message}). A CORS refusal or an unreachable site looks exactly like this.`);
    }
    checks.push({
      ok: true,
      label: `agent-manifest.json read across origins${manifestAcao ? ` · ${manifestAcao}` : " (the browser accepted the read; the host does not expose the header value)"}`,
    });

    const picked = pickManifestNetwork(manifest, shaped.expectsNetwork);
    if (!picked.ok) {
      return stop(picked.reason, `Published networks: ${(manifest.networks || []).map((entry) => entry.name).join(", ") || "none"}`);
    }
    const entry = picked.entry;
    if (shaped.expectsNetwork) {
      checks.push({ ok: true, label: `The URL names "${entry.name}" and the manifest publishes exactly that network` });
    } else {
      checks.push({ ok: true, label: `The folder publishes one network: "${entry.name}"` });
    }

    let network;
    let networkAcao = null;
    try {
      const networkUrl = new URL(entry.hocon || `./${entry.name}.network.json`, shaped.folder);
      const { response, acao, text } = await read(networkUrl.href);
      networkAcao = acao;
      if (!response.ok) {
        return stop(`${networkUrl.pathname} returned HTTP ${response.status}.`);
      }
      network = JSON.parse(text);
      checks.push({ ok: true, label: `${networkUrl.pathname} read across origins${acao ? ` · ${acao}` : ""}` });
    } catch (error) {
      return stop(`The browser could not read the network file across origins (${error.message}).`);
    }
    const agents = (network.tools || []).map((tool) => tool && tool.name).filter(Boolean);
    if (!network.tools || !Array.isArray(network.tools) || !network.tools.length) {
      return stop("That network file publishes no agents, so there is nothing to call.");
    }
    if (entry.front_man && !agents.includes(entry.front_man)) {
      return stop(`The manifest names ${entry.front_man} as the front agent, but the network does not publish it.`);
    }
    checks.push({ ok: true, label: `Front agent ${entry.front_man || agents[0]} is published with ${agents.length} agent${agents.length === 1 ? "" : "s"}` });

    const peer = {
      url: label,
      origin: shaped.origin,
      folder: shaped.folder,
      network: entry.name,
      frontMan: entry.front_man || agents[0],
      agents,
      crossOrigin: shaped.origin !== pageOrigin,
      accessControlAllowOrigin: manifestAcao || "read accepted by the browser",
      verifiedAt: new Date().toISOString(),
    };
    const others = this.state.peers.verified.filter((known) => known.origin !== peer.origin || known.network !== peer.network);
    this.state.peers = { failed: null, verified: [peer, ...others].slice(0, 6) };
    this.log("allow", `PEER VERIFIED · ${peer.network} · ${peer.origin} · CORS ${peer.accessControlAllowOrigin} · front agent ${peer.frontMan}`);
    this.bump();
    if (typeof document !== "undefined") {
      App.renderPeers(this.state);
    }
    return { ok: true, peer, checks };
  }

  // ---------------------------------------------------------------- page wiring

  async start() {
    App.bindForm(this.state);
    App.renderAll(this.state);
    await this.loadLinks();
    await this.verifyCalculator();
  }

  static bindForm(state) {
    const form = document.querySelector("#brief-form");
    if (!form) {
      return;
    }
    for (const [field, value] of Object.entries(state.brief)) {
      const input = form.elements.namedItem(field);
      if (input) {
        input.value = value;
      }
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const status = document.querySelector("#brief-status");
      status.textContent = "Quoting against the vendors' live rate cards…";
      const result = await App.page.quoteBundle();
      status.textContent = result.ok
        ? `Quoted. ${money.format(result.totals.totalUsd)} against a ${money.format(result.budgetTotalUsd)} budget.`
        : result.reason;
      if (result.ok) {
        document.querySelector("#bundle")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    form.addEventListener("change", () => {
      const patch = {};
      for (const element of form.elements) {
        if (!element.name) {
          continue;
        }
        patch[element.name] = element.type === "number" ? Number(element.value) : element.value;
      }
      App.page.setBrief(patch);
    });
    document.querySelector("#reset-button")?.addEventListener("click", () => {
      App.page.setBrief({ ...DEFAULT_BRIEF });
      App.page.clearBundle();
      for (const [field, value] of Object.entries(DEFAULT_BRIEF)) {
        const input = form.elements.namedItem(field);
        if (input) {
          input.value = value;
        }
      }
      document.querySelector("#brief-status").textContent = "Reset to the reference brief.";
    });
    for (const button of [document.querySelector("#probe-button"), document.querySelector("#probe-button-2")]) {
      button?.addEventListener("click", () => {
        App.page.probeWithheld("exact_address");
        document.querySelector("#audit-list")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
    const fault = document.querySelector("#fault-toggle");
    fault?.addEventListener("change", () => App.page.setFault(fault.checked ? "cleaner" : null));
    document.querySelector("#resume-button")?.addEventListener("click", () => App.page.resumeBundle());
    document.querySelector("#abort-button")?.addEventListener("click", () => App.page.abortBundle());
    document.querySelector("#copy-audit")?.addEventListener("click", async () => {
      const data = JSON.stringify(App.page.state.log, null, 2);
      try {
        await navigator.clipboard.writeText(data);
        document.querySelector("#copy-audit").textContent = "Copied";
      } catch {
        document.querySelector("#copy-audit").textContent = "Copy failed";
      }
    });
    const peerForm = document.querySelector("#peer-form");
    peerForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const input = peerForm.elements.namedItem("peer");
      const status = document.querySelector("#peer-status");
      status.textContent = "Reading that origin's manifest and network…";
      const result = await App.page.probePeer(input.value);
      status.textContent = result.ok
        ? `Verified ${result.peer.network} on ${result.peer.origin} · CORS ${result.peer.accessControlAllowOrigin}`
        : `Refused, nothing was contacted further: ${result.reason}`;
    });
    for (const button of document.querySelectorAll("[data-peer-example]")) {
      button.addEventListener("click", () => {
        const input = document.querySelector("#peer-form")?.elements.namedItem("peer");
        if (input) {
          input.value = button.dataset.peerExample;
          input.focus();
        }
      });
    }
  }

  // ---------------------------------------------------------------- rendering

  static renderAll(state) {
    App.renderVendors(state);
    App.renderSummary(state);
    App.renderTradeoffs(state);
    App.renderLocks(state);
    App.renderAudit(state);
    App.renderDigest(state);
    App.renderPeers(state);
  }

  /** One line per verified peer, plus the reason the last attempt was refused. */
  static renderPeers(state) {
    const verifiedBox = document.querySelector("#peer-list");
    const failedBox = document.querySelector("#peer-failed");
    if (!verifiedBox || !failedBox) {
      return;
    }
    const peers = (state.peers && state.peers.verified) || [];
    verifiedBox.innerHTML = "";
    if (!peers.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "No peer added yet. Overlap is a peer this page already calls; try https://overlap-ana.vercel.app/overlap_pass or any vendor URL above.";
      verifiedBox.append(empty);
    }
    for (const peer of peers) {
      const card = document.createElement("article");
      card.className = "peer-card";
      const head = document.createElement("header");
      const name = document.createElement("h3");
      name.textContent = peer.network;
      const badge = document.createElement("span");
      badge.className = peer.crossOrigin ? "tag tag-cross" : "tag";
      badge.textContent = peer.crossOrigin ? "cross-origin" : "same origin";
      head.append(name, badge);
      const origin = document.createElement("p");
      origin.className = "mono";
      origin.textContent = peer.folder;
      const facts = document.createElement("ul");
      facts.className = "peer-facts";
      for (const line of [
        `CORS: ${peer.accessControlAllowOrigin}`,
        `Front agent: ${peer.frontMan}`,
        `Agents: ${peer.agents.join(", ")}`,
        `Verified: ${new Date(peer.verifiedAt).toISOString().slice(11, 19)} UTC`,
      ]) {
        const item = document.createElement("li");
        item.textContent = line;
        facts.append(item);
      }
      card.append(head, origin, facts);
      verifiedBox.append(card);
    }
    const failed = state.peers && state.peers.failed;
    failedBox.innerHTML = "";
    if (!failed) {
      return;
    }
    const refusal = document.createElement("div");
    refusal.className = "peer-refusal";
    const title = document.createElement("strong");
    title.textContent = `Refused: ${failed.url}`;
    const reason = document.createElement("p");
    reason.textContent = failed.reason;
    refusal.append(title, reason);
    const list = document.createElement("ol");
    for (const check of failed.checks || []) {
      const item = document.createElement("li");
      item.className = check.ok ? "check-ok" : "check-deny";
      item.textContent = `${check.ok ? "passed" : "stopped"} · ${check.label}${check.detail ? ` (${check.detail})` : ""}`;
      list.append(item);
    }
    refusal.append(list);
    failedBox.append(refusal);
  }

  static renderVendors(state) {
    for (const vendor of VENDORS) {
      const card = document.querySelector(`.vendor-card[data-vendor="${vendor.id}"]`);
      if (!card) {
        continue;
      }
      const part = state.parts.find((p) => p.vendor === vendor.id);
      const url = card.querySelector('[data-role="url"]');
      if (url) {
        const base = App.vendorBase(vendor);
        const cross = new URL(base).origin !== location.origin;
        url.textContent = base;
        url.dataset.crossOrigin = cross ? "yes" : "no";
        url.title = cross
          ? "This vendor answers from another origin. The rate card and the network are read with CORS."
          : "Local copy of the vendor, served from this site.";
      }
      const fields = card.querySelector('[data-role="fields"]');
      const payload = card.querySelector('[data-role="payload"]');
      if (!part) {
        fields.innerHTML = "";
        payload.textContent = "Quote the bundle to see the exact payload.";
        continue;
      }
      fields.innerHTML = "";
      for (const [field, value] of Object.entries(part.payload)) {
        const chip = document.createElement("span");
        chip.className = "field field-allow";
        chip.textContent = `${field}: ${value}`;
        chip.title = fieldLabel(field);
        fields.append(chip);
      }
      const notable = part.withheld.filter((entry) => WITHHELD_ALWAYS.includes(entry.field));
      const rest = part.withheld.length - notable.length;
      for (const entry of notable) {
        const chip = document.createElement("span");
        chip.className = "field field-deny";
        chip.textContent = entry.field;
        chip.title = entry.reason;
        fields.append(chip);
      }
      if (rest > 0) {
        const more = document.createElement("span");
        more.className = "field field-more";
        more.textContent = `+ ${rest} it does not need`;
        more.title = part.withheld.filter((entry) => !WITHHELD_ALWAYS.includes(entry.field)).map((entry) => entry.field).join(", ");
        fields.append(more);
      }
      payload.textContent = JSON.stringify(part.payload, null, 2);
    }
  }

  static renderSummary(state) {
    const box = document.querySelector("#bundle-summary");
    if (!box) {
      return;
    }
    if (!state.parts.length) {
      box.innerHTML = '<p class="empty">Quote the bundle to see the three parts, the total and the gap to your budget.</p>';
      return;
    }
    const { totalUsd, budgetUsd, gapUsd, overBudget } = state.totals;
    box.innerHTML = "";
    const list = document.createElement("div");
    list.className = "part-list";
    for (const part of state.parts) {
      const row = document.createElement("article");
      row.className = "part";
      row.innerHTML = `
        <header><h3>${part.name}</h3><span class="tag">${part.discipline}</span></header>
        <p class="part-total">${money.format(part.totalUsd)}</p>
        <ul class="part-lines">${part.lines.map((l) => `<li><span>${l.label}</span><span>${money.format(l.amountUsd)}</span></li>`).join("")}</ul>
        <p class="mono small">quote ${part.quoteId}</p>`;
      if (part.options.length) {
        const applied = document.createElement("p");
        applied.className = "applied";
        applied.textContent = `Option applied: ${part.options.join(", ")}`;
        row.append(applied);
      }
      const toggles = document.createElement("div");
      toggles.className = "toggles";
      const card = state.rateCards.find((c) => c.vendor === part.vendor);
      for (const option of card?.options || []) {
        const label = document.createElement("label");
        label.className = "check";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = part.options.includes(option.id);
        input.addEventListener("change", () => {
          App.page.setOption({ vendor: part.vendor, option: option.id, on: input.checked });
        });
        label.append(input, document.createTextNode(` ${option.label} (${money.format(option.adjustUsd)})`));
        toggles.append(label);
      }
      if (toggles.children.length) {
        row.append(toggles);
      }
      list.append(row);
    }
    box.append(list);

    const bar = document.createElement("div");
    bar.className = `total-bar ${overBudget ? "is-over" : "is-inside"}`;
    const ratio = Math.min(100, Math.round((totalUsd / budgetUsd) * 100));
    bar.innerHTML = `
      <div class="total-copy">
        <p class="total">${money.format(totalUsd)}</p>
        <p class="budget">of ${money.format(budgetUsd)} household budget · ${overBudget ? `${money.format(Math.abs(gapUsd))} over` : `${money.format(-gapUsd)} left`}</p>
      </div>
      <div class="gauge" role="img" aria-label="${ratio}% of the budget"><span style="width:${ratio}%"></span></div>
      <p class="mono small">bundle ${state.bundleId} · total computed in this tab only</p>`;
    box.append(bar);
    box.append(App.budgetNote());
  }

  static budgetNote() {
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = "The budget and this total are not in any vendor request. Each part was recomputed from its published rate card and matched by hash.";
    return note;
  }

  static renderTradeoffs(state) {
    const box = document.querySelector("#tradeoffs");
    if (!box) {
      return;
    }
    const trade = state.tradeoffs;
    if (!trade || !trade.overBudget) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    box.innerHTML = "";
    const head = document.createElement("div");
    head.className = "section-head";
    head.innerHTML = `<h3>The bundle is ${money.format(trade.gap)} over budget</h3>
      <p>These are the trades the calculator can make with the options the vendors publish. Nothing is applied until you choose.</p>`;
    box.append(head);
    for (const plan of trade.plans) {
      const card = document.createElement("article");
      card.className = "trade-card";
      card.innerHTML = `
        <p class="trade-total">${money.format(plan.totalUsd)}</p>
        <p class="trade-saves">saves ${money.format(plan.savingsUsd)}</p>
        <ul>${plan.labels.map((l) => `<li>${l}</li>`).join("")}</ul>`;
      const button = document.createElement("button");
      button.className = "button button-primary";
      button.type = "button";
      button.textContent = "Apply this trade";
      button.addEventListener("click", () => App.page.applyPlan({ planId: plan.id }));
      card.append(button);
      box.append(card);
    }
  }

  static renderLocks(state) {
    const area = document.querySelector("#lock-area");
    if (!area) {
      return;
    }
    area.hidden = !state.parts.length;
    if (!state.parts.length) {
      return;
    }
    const list = document.querySelector("#lock-list");
    list.innerHTML = "";
    const held = state.bundle.status === "held";
    for (const leg of state.bundle.legs) {
      const part = state.parts.find((p) => p.discipline === leg.leg);
      const row = document.createElement("li");
      row.className = `lock-row lock-${leg.status}`;
      row.innerHTML = `
        <div class="lock-copy">
          <p class="lock-name">${part.name}</p>
          <p class="mono small">${leg.quoteId} · ${money.format(leg.totalUsd)} · ${leg.validUntil ? `until ${leg.validUntil}` : "not locked"}</p>
          ${leg.receipt ? `<p class="mono small receipt">receipt ${leg.receipt.slice(0, 24)}…</p>` : ""}
        </div>
        <span class="status status-${leg.status}">${leg.status}</span>`;
      if (leg.status === "open" && !held) {
        const isNext = App.page.nextLeg()?.leg === leg.leg;
        const button = document.createElement("button");
        button.className = "button";
        button.type = "button";
        button.textContent = `Lock ${leg.leg} for 48h`;
        button.disabled = !isNext;
        button.addEventListener("click", async () => {
          const check = App.page.checkLeg({ leg: leg.leg, expectedVersion: App.page.state.version });
          if (!check.ok) {
            App.page.log("deny", `Lock refused · ${leg.leg} · ${check.reason}`);
            return;
          }
          const go = await App.confirm({
            title: "Lock this part of the bundle?",
            sentence: "This locks the quoted total for 48 hours. It cannot be undone here, and it sends no address and no budget.",
            confirm: "Lock this part for 48h",
            decline: "Leave it unlocked",
            details: check.details,
          });
          if (!go) {
            App.page.log("info", `Lock declined by the visitor · ${leg.leg} · nothing changed`);
            return;
          }
          const result = await App.page.lockLeg({ leg: leg.leg, expectedVersion: App.page.state.version });
          if (!result.ok) {
            App.page.log("deny", `Lock refused · ${leg.leg} · ${result.reason}`);
          }
        });
        row.append(button);
      }
      list.append(row);
    }

    const resume = document.querySelector("#resume-button");
    const abort = document.querySelector("#abort-button");
    resume.hidden = !held;
    abort.hidden = !["locking", "held", "locked"].includes(state.bundle.status);

    const receiptBox = document.querySelector("#bundle-receipt");
    if (state.bundle.receipt) {
      receiptBox.hidden = false;
      const link = `verify.html?bundle=${encodeURIComponent(JSON.stringify({
        bundle: state.bundleId,
        calc: CALC_VERSION,
        totalUsd: state.totals.totalUsd,
        legs: state.bundle.legs.map((l) => ({ leg: l.leg, vendor: l.vendor, quoteId: l.quoteId, quoteHash: state.parts.find((p) => p.discipline === l.leg)?.quoteHash, totalUsd: l.totalUsd, validUntil: l.validUntil, receipt: l.receipt })),
        receipt: state.bundle.receipt,
      }))}`;
      receiptBox.innerHTML = `
        <p class="receipt-title">Bundle receipt</p>
        <p class="mono">${state.bundle.receipt}</p>
        <p class="hint">No name, address or phone number is in this receipt. Anyone can check it with the same calculator.</p>
        <a class="button" href="${link}">Open verify.html with this receipt</a>`;
    } else if (held) {
      receiptBox.hidden = false;
      receiptBox.innerHTML = `
        <p class="receipt-title warn">BUNDLE HOLD · ${state.bundle.legs.filter((l) => l.status === "locked").length} of 3 locked</p>
        <p class="hint">The uncertain leg is not retried. Resume to lock the legs after it, or release everything.</p>`;
    } else {
      receiptBox.hidden = true;
    }
  }

  static renderAudit(state) {    const list = document.querySelector("#audit-list");
    if (!list) {
      return;
    }
    list.innerHTML = "";
    for (const entry of state.log.slice(-40)) {
      const item = document.createElement("li");
      item.className = `log log-${entry.kind}`;
      item.innerHTML = `<span class="log-time">${new Date(entry.at).toLocaleTimeString("en-US", { hour12: false })}</span>
        <span class="log-kind">${entry.kind}</span><span class="log-text">${entry.text}</span>`;
      list.append(item);
    }
    list.scrollTop = list.scrollHeight;
  }

  /**
   * Ask the visitor before an irreversible step, with the same dialog the assistant uses.
   * The manual buttons and the agent must not confirm differently.
   *
   * :return: True when the visitor confirms.
   */
  static confirm({ title, sentence, details, confirm, decline }) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "assistant-review";
      const heading = document.createElement("h2");
      heading.textContent = title;
      heading.tabIndex = -1;
      const text = document.createElement("p");
      text.textContent = sentence;
      const list = document.createElement("dl");
      for (const [label, value] of Object.entries(details || {})) {
        const term = document.createElement("dt");
        term.textContent = label;
        const description = document.createElement("dd");
        description.textContent = String(value);
        list.append(term, description);
      }
      const yes = document.createElement("button");
      yes.textContent = confirm;
      yes.addEventListener("click", dialog.close.bind(dialog, "confirm"));
      const no = document.createElement("button");
      no.className = "assistant-decline";
      no.textContent = decline;
      no.addEventListener("click", dialog.close.bind(dialog, "decline"));
      dialog.addEventListener("close", () => {
        dialog.remove();
        resolve(dialog.returnValue === "confirm");
      });
      dialog.append(heading, text, list, yes, no);
      document.body.append(dialog);
      dialog.showModal();
      heading.focus();
    });
  }

  static renderDigest(state) {
    const line = document.querySelector("#digest-line");
    if (!line) {
      return;
    }
    const integrity = state.integrity;
    line.textContent = integrity.digest
      ? `${integrity.ok ? "verified" : "MISMATCH"} · ${CALC_VERSION} · sha384 ${integrity.digest.slice(0, 32)}…`
      : integrity.note;
    line.className = `mono ${integrity.ok ? "ok" : "bad"}`;
  }
}

// Boot the page. The policy probe and the agent actions use the same exports above.
if (typeof window !== "undefined") {
  await App.page.start();
}
