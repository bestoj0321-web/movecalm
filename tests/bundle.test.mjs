// The calculator and the bundle state machine, tested without a browser.
// Run: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  ALLOW,
  WITHHELD_ALWAYS,
  buildPart,
  bundleTotal,
  filterForDestination,
  lockReceipt,
  bundleReceipt,
  pricePart,
  tradeoffPlans,
  canonicalJson,
} from "../calc/bundle-calc.js";
import { App } from "../concierge.js";

const BRIEF = {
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

async function cards() {
  const out = [];
  for (const vendor of ["apexmovers", "brightnest", "safehaul"]) {
    out.push(JSON.parse(await readFile(new URL(`../vendors/${vendor}/pricing.json`, import.meta.url), "utf8")));
  }
  return out;
}

test("purpose limitation: no payload ever carries the budget or the address", async () => {
  for (const card of await cards()) {
    const part = await buildPart(card, BRIEF);
    for (const field of WITHHELD_ALWAYS) {
      assert.ok(!Object.hasOwn(part.payload, field), `${card.vendor} received ${field}`);
    }
    assert.deepEqual(Object.keys(part.payload).sort(), [...ALLOW[card.discipline]].sort());
    const withheld = part.withheld.map((entry) => entry.field);
    assert.ok(withheld.includes("budget_total"));
    assert.ok(withheld.includes("exact_address"));
  }
});

test("a quote is deterministic and its lines add up", async () => {
  for (const card of await cards()) {
    const first = await buildPart(card, BRIEF);
    const second = await buildPart(card, { ...BRIEF });
    // A changed personal field that this vendor may not see must not change its price.
    const withAddress = await buildPart(card, { ...BRIEF, exact_address: "Somewhere else 9", budget_total: 99 });
    assert.equal(first.quoteHash, second.quoteHash);
    assert.equal(first.quoteId, withAddress.quoteId);
    const sum = Math.round(first.lines.reduce((total, line) => total + line.amountUsd, 0) * 100) / 100;
    assert.equal(sum, first.totalUsd, `${card.vendor} lines do not add up`);
  }
});

test("a field outside a vendor's allowlist is withheld, not leaked", () => {
  const { payload, withheld } = filterForDestination("cleaner", { exact_address: "x", phone: "y", floor_area_sqft: 900 });
  assert.deepEqual(Object.keys(payload), ["floor_area_sqft"]);
  assert.deepEqual(withheld.map((entry) => entry.field).sort(), ["exact_address", "phone"]);
});

test("the default bundle is over budget and a published trade brings it inside", async () => {
  const list = await cards();
  const parts = [];
  for (const card of list) {
    parts.push(await buildPart(card, BRIEF));
  }
  assert.equal(bundleTotal(parts), 1313.2);
  const plans = await tradeoffPlans(list, BRIEF, 1150);
  assert.equal(plans.overBudget, true);
  assert.ok(plans.plans.length >= 1);
  assert.ok(plans.plans.every((plan) => plan.totalUsd <= 1150));
  assert.equal(plans.plans[0].totalUsd, 1073.2);
});

test("option pricing is a published adjustment, not a discount invented at run time", async () => {
  const [mover] = await cards();
  const plain = pricePart(mover, BRIEF, []);
  const weekday = pricePart(mover, BRIEF, ["weekday"]);
  assert.equal(plain.totalUsd - weekday.totalUsd, mover.formula.weekdayAdjustUsd);
  const unknown = pricePart(mover, BRIEF, ["free-move"]);
  assert.equal(unknown.totalUsd, plain.totalUsd, "an unknown option must be ignored, not priced");
});

test("lock receipts are reproducible and tamper-evident", async () => {
  const [mover] = await cards();
  const part = await buildPart(mover, BRIEF);
  const validUntil = "2026-12-15T00:00:00.000Z";
  const receipt = await lockReceipt({ bundleId: "MCB-TEST", part, validUntil });
  const again = await lockReceipt({ bundleId: "MCB-TEST", part, validUntil });
  assert.equal(receipt.receipt, again.receipt);
  const tampered = await lockReceipt({ bundleId: "MCB-TEST", part: { ...part, totalUsd: part.totalUsd - 1 }, validUntil });
  assert.notEqual(receipt.receipt, tampered.receipt);
  const bundle = await bundleReceipt({ bundleId: "MCB-TEST", legs: [receipt], totalUsd: part.totalUsd });
  assert.equal(bundle.receipt.length, 64);
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test("the bundle locks in order and holds when a write is lost", async () => {
  const page = new App();
  const brief = page.setBrief({ move_date: "2026-12-26" });
  assert.equal(brief.ok, true);
  // Prepare the bundle without a network: the same calculator the page uses.
  const list = await cards();
  const parts = [];
  for (const card of list) parts.push(await buildPart(card, BRIEF));
  page.state.parts = parts;
  page.state.totals = { totalUsd: bundleTotal(parts), budgetUsd: 1150, gapUsd: -163.2, overBudget: true };
  page.state.bundleId = "MCB-TEST";
  page.state.bundle = {
    status: "prepared",
    legs: ["mover", "cleaner", "insurer"].map((leg) => ({
      leg,
      vendor: parts.find((part) => part.discipline === leg).vendor,
      quoteId: parts.find((part) => part.discipline === leg).quoteId,
      totalUsd: parts.find((part) => part.discipline === leg).totalUsd,
      status: "open",
      validUntil: null,
      receipt: null,
    })),
    receipt: null,
  };
  const version = page.state.version;

  assert.equal(page.checkLeg({ leg: "cleaner", expectedVersion: version }).ok, false, "legs must lock in order");
  assert.equal(page.checkLeg({ leg: "mover", expectedVersion: version + 1 }).ok, false, "a stale version must be refused");

  const first = await page.lockLeg({ leg: "mover", expectedVersion: version });
  assert.equal(first.ok, true);
  assert.equal(first.bundleStatus, "locking");
  assert.equal(first.nextLeg, "cleaner");

  page.setFault("cleaner");
  await assert.rejects(() => page.lockLeg({ leg: "cleaner", expectedVersion: page.state.version }), /unknown/i);
  assert.equal(page.state.bundle.status, "held");
  assert.equal(page.state.bundle.legs.find((leg) => leg.leg === "cleaner").status, "unknown");
  assert.equal(page.checkLeg({ leg: "insurer", expectedVersion: page.state.version }).ok, false, "a held bundle locks nothing");

  page.resumeBundle();
  assert.equal(page.state.bundle.status, "locking");
  const third = await page.lockLeg({ leg: "insurer", expectedVersion: page.state.version });
  assert.equal(third.ok, true);
  assert.equal(page.state.bundle.receipt, null, "two locked legs and one unknown are not a complete bundle");
  assert.equal(page.state.bundle.legs.find((leg) => leg.leg === "cleaner").status, "unknown");
});

test("a full lock produces one bundle receipt over three legs", async () => {
  const page = new App();
  page.setBrief({ move_date: "2026-12-26" });
  const list = await cards();
  const parts = [];
  for (const card of list) parts.push(await buildPart(card, BRIEF));
  page.state.parts = parts;
  page.state.totals = { totalUsd: bundleTotal(parts), budgetUsd: 1150, gapUsd: 0, overBudget: false };
  page.state.bundleId = "MCB-FULL";
  page.state.bundle = {
    status: "prepared",
    legs: ["mover", "cleaner", "insurer"].map((leg) => {
      const part = parts.find((entry) => entry.discipline === leg);
      return { leg, vendor: part.vendor, quoteId: part.quoteId, totalUsd: part.totalUsd, status: "open", validUntil: null, receipt: null };
    }),
    receipt: null,
  };
  for (const leg of ["mover", "cleaner", "insurer"]) {
    const result = await page.lockLeg({ leg, expectedVersion: page.state.version });
    assert.equal(result.ok, true, result.reason);
  }
  assert.equal(page.state.bundle.status, "locked");
  assert.equal(page.state.bundle.receipt.length, 64);
  page.abortBundle();
  assert.equal(page.state.bundle.status, "released");
});
