// MoveCalm bundle calculator — deterministic, pure, no network, no DOM.
//
// The same file is published by all four origins (the MoveCalm concierge and the three
// reference vendors), so a bundle total computed on MOVE CALM can be recomputed by a
// vendor or by verify.html and give the same bytes. Each site pins the SHA-384 digest of
// this file in calc/integrity.json; the page refuses to quote when the digest differs.
//
// Everything here is arithmetic on the brief and a vendor's published rate card. No fact
// is invented at run time, and no personal field is read except through
// filterForDestination().

export const CALC_VERSION = "movecalm-calc-v1";
export const CALC_FILE = "calc/bundle-calc.js";

// The only fields each destination may receive. Everything else is withheld, including
// the household budget and the exact address for every destination.
export const FIELDS = {
  move_date: "Moving day (YYYY-MM-DD)",
  floors: "Floors to carry (0-20)",
  elevator: "Building elevator (yes/no)",
  volume_cf: "Estimated volume (cubic feet)",
  rooms: "Rooms to move",
  floor_area_sqft: "Floor area to clean (sq ft)",
  has_pets: "Pets in the home (yes/no)",
  goods_value_usd: "Declared value of goods (USD)",
  distance_miles: "One-way distance (miles)",
};

export const WITHHELD_ALWAYS = [
  "budget_total",
  "exact_address",
  "phone",
  "email",
  "bundle_total",
];

// Purpose limitation: the field set for each vendor discipline. A destination never gets
// a field that is not on its own list, whatever a model asks for.
export const ALLOW = {
  mover: ["move_date", "floors", "elevator", "volume_cf", "rooms"],
  cleaner: ["move_date", "floor_area_sqft", "has_pets"],
  insurer: ["move_date", "goods_value_usd", "distance_miles"],
  scheduler: ["move_date"],
};

export const DENY_REASONS = {
  budget_total: "Household budget is local to the visitor's tab and is never dispatched.",
  bundle_total: "The bundle total exists only after the local calculator runs.",
  exact_address: "Address is released later, one field, to the chosen vendor only.",
  phone: "Contact number is never sent to a vendor network.",
  email: "Email is never sent to a vendor network.",
};

/** Stable JSON: object keys sorted, so a hash does not depend on key order. */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  const keys = Object.keys(value).sort();
  return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

/** SHA-256 as lowercase hex, over the UTF-8 bytes of a string. */
export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A short, readable id derived from a payload: deterministic for the same input. */
export async function shortId(prefix, payload) {
  const hex = await sha256Hex(canonicalJson(payload));
  return prefix + "-" + hex.slice(0, 6).toUpperCase();
}

/**
 * Split a brief into what one destination may receive and what stays behind.
 * This is the policy boundary: the returned payload never contains a withheld field.
 */
export function filterForDestination(discipline, brief) {
  const allowed = ALLOW[discipline] || [];
  const payload = {};
  const withheld = [];
  for (const [field, value] of Object.entries(brief)) {
    if (WITHHELD_ALWAYS.includes(field)) {
      continue;
    }
    if (allowed.includes(field)) {
      payload[field] = value;
    } else {
      withheld.push({ field, reason: DENY_REASONS[field] || "Not the minimum this destination needs." });
    }
  }
  for (const field of WITHHELD_ALWAYS) {
    if (Object.hasOwn(brief, field) && brief[field] !== "" && brief[field] !== null) {
      withheld.push({ field, reason: DENY_REASONS[field] || "Withheld by policy." });
    }
  }
  return { payload, withheld, allowed };
}

/** 1.0.2026-12-14 -> a weekday index, 0 = Sunday. Parsed as UTC to stay deterministic. */
export function weekdayOf(dateText) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateText || ""));
  if (!match) {
    return null;
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCDay();
}

export function isWeekday(dateText) {
  const day = weekdayOf(dateText);
  return day !== null && day >= 2 && day <= 4;
}

/** Round to cents, avoiding float drift such as 205.20000000000002. */
export function money(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/** A line of a quote: what it is and what it adds (or takes away). */
function line(label, amountUsd) {
  return { label, amountUsd: money(amountUsd) };
}

/**
 * Price one vendor's part of the bundle from its published rate card.
 *
 * :param rateCard: The vendor's pricing.json, as fetched from its origin.
 * :param brief: The visitor's brief (already filtered for this destination).
 * :param options: Option ids the visitor turned on, such as "weekday" or "deductible-1000".
 * :return: {lines, totalUsd, adjustments} — the arithmetic behind the quote.
 */
export function pricePart(rateCard, brief, options = []) {
  const f = rateCard.formula;
  const lines = [];
  const opts = new Set(options.filter((id) => (rateCard.options || []).some((o) => o.id === id)));
  let total = 0;

  if (rateCard.discipline === "mover") {
    const rooms = Number(brief.rooms || 0);
    const floors = Number(brief.floors || 0);
    const volume = Number(brief.volume_cf || 0);
    const elevator = brief.elevator === "yes";
    lines.push(line(`Base: up to ${f.includedRooms} rooms, ${f.includedCuFt} cu ft`, f.baseUsd));
    total += f.baseUsd;
    if (rooms > f.includedRooms) {
      const extra = (rooms - f.includedRooms) * f.roomUsd;
      lines.push(line(`Extra rooms: ${rooms - f.includedRooms} x $${f.roomUsd}`, extra));
      total += extra;
    }
    if (!elevator && floors > 0) {
      const stairs = floors * f.stairUsdPerFloor;
      lines.push(line(`Stair carry: ${floors} floor(s) x $${f.stairUsdPerFloor}`, stairs));
      total += stairs;
    }
    if (volume > f.includedCuFt) {
      const extraVol = (volume - f.includedCuFt) * f.extraCuFtUsd;
      lines.push(line(`Volume: ${volume - f.includedCuFt} cu ft over the base x $${f.extraCuFtUsd}`, extraVol));
      total += extraVol;
    }
    if (opts.has("weekday")) {
      lines.push(line("Weekday move (Tue-Thu)", -f.weekdayAdjustUsd));
      total -= f.weekdayAdjustUsd;
    }
  } else if (rateCard.discipline === "cleaner") {
    const area = Number(brief.floor_area_sqft || 0);
    const byArea = area * f.perSqFtUsd;
    if (byArea < f.minUsd) {
      lines.push(line(`Minimum visit (up to ${Math.round(f.minUsd / f.perSqFtUsd)} sq ft)`, f.minUsd));
      total += f.minUsd;
    } else {
      lines.push(line(`Floor area: ${area} sq ft x $${f.perSqFtUsd}`, byArea));
      total += byArea;
    }
    if (brief.has_pets === "yes") {
      lines.push(line("Pet hair treatment", f.petUsd));
      total += f.petUsd;
    }
  } else if (rateCard.discipline === "insurer") {
    const value = Number(brief.goods_value_usd || 0);
    const distance = Number(brief.distance_miles || 0);
    const byValue = (value / 100) * f.ratePer100Usd;
    if (byValue < f.minPremiumUsd) {
      lines.push(line("Minimum premium", f.minPremiumUsd));
      total += f.minPremiumUsd;
    } else {
      lines.push(line(`Declared value: $${value} x $${f.ratePer100Usd} per $100`, byValue));
      total += byValue;
    }
    const transit = f.distanceBaseUsd + distance * f.perMileUsd;
    lines.push(line(`Transit: $${f.distanceBaseUsd} + ${distance} mi x $${f.perMileUsd}`, transit));
    total += transit;
    for (const option of rateCard.options || []) {
      if (opts.has(option.id)) {
        lines.push(line(option.label, option.adjustUsd));
        total += option.adjustUsd;
      }
    }
  } else {
    throw new Error(`Unknown discipline: ${rateCard.discipline}`);
  }

  return { lines, totalUsd: money(total), adjustments: [...opts] };
}

/**
 * Build one vendor's signed part: the payload it receives, the arithmetic, and the quote
 * hash over both. Identical input gives an identical quote id on every origin.
 */
export async function buildPart(rateCard, brief, options = []) {
  const { payload, withheld, allowed } = filterForDestination(rateCard.discipline, brief);
  const price = pricePart(rateCard, payload, options);
  const body = {
    calc: CALC_VERSION,
    vendor: rateCard.vendor,
    discipline: rateCard.discipline,
    payload,
    options: price.adjustments.slice().sort(),
    lines: price.lines,
    totalUsd: price.totalUsd,
  };
  const quoteHash = await sha256Hex(canonicalJson(body));
  return {
    vendor: rateCard.vendor,
    name: rateCard.name,
    discipline: rateCard.discipline,
    origin: rateCard.origin || null,
    payload,
    withheld,
    allowed,
    options: price.adjustments,
    lines: price.lines,
    totalUsd: price.totalUsd,
    quoteHash,
    quoteId: rateCard.vendor.toUpperCase().slice(0, 3) + "-" + quoteHash.slice(0, 6).toUpperCase(),
    body,
  };
}

/** The bundle total: the sum of the parts, never of anything else. */
export function bundleTotal(parts) {
  return money(parts.reduce((sum, part) => sum + Number(part.totalUsd || 0), 0));
}

/**
 * Trade-offs that bring the bundle inside the budget: every single option each vendor
 * publishes, then every pair. Returns the cheapest plans first, each with the exact
 * option ids to apply.
 */
export async function tradeoffPlans(rateCards, brief, budgetUsd) {
  const base = [];
  for (const card of rateCards) {
    base.push(await buildPart(card, brief, []));
  }
  const baseTotal = bundleTotal(base);
  if (baseTotal <= budgetUsd) {
    return { baseTotal, gap: money(budgetUsd - baseTotal), overBudget: false, plans: [] };
  }
  const singles = [];
  for (const card of rateCards) {
    for (const option of card.options || []) {
      singles.push([{ vendor: card.vendor, option: option.id }]);
    }
  }
  const pairs = [];
  for (let i = 0; i < singles.length; i += 1) {
    for (let j = i + 1; j < singles.length; j += 1) {
      if (singles[i][0].vendor !== singles[j][0].vendor) {
        pairs.push([singles[i][0], singles[j][0]]);
      }
    }
  }
  const plans = [];
  for (const combination of [...singles, ...pairs]) {
    const choices = new Map();
    for (const pick of combination) {
      choices.set(pick.vendor, [...(choices.get(pick.vendor) || []), pick.option]);
    }
    const parts = [];
    for (const card of rateCards) {
      parts.push(await buildPart(card, brief, choices.get(card.vendor) || []));
    }
    const total = bundleTotal(parts);
    if (total > budgetUsd) {
      continue;
    }
    const labels = [];
    for (const card of rateCards) {
      for (const option of card.options || []) {
        if ((choices.get(card.vendor) || []).includes(option.id)) {
          labels.push(`${option.label} (${card.name})`);
        }
      }
    }
    plans.push({
      id: await shortId("TR", { combination, total }),
      labels,
      savingsUsd: money(baseTotal - total),
      totalUsd: total,
      choices: Object.fromEntries([...choices.entries()]),
    });
  }
  plans.sort((a, b) => a.totalUsd - b.totalUsd);
  return {
    baseTotal,
    gap: money(baseTotal - budgetUsd),
    overBudget: true,
    plans: plans.slice(0, 3),
  };
}

/**
 * One lock receipt for one leg. The terms are hashed, so a receipt that does not match
 * the quote it names is detectable at verify.html without any personal data.
 */
export async function lockReceipt({ bundleId, part, validUntil }) {
  const terms = {
    bundle: bundleId,
    calc: CALC_VERSION,
    vendor: part.vendor,
    quoteId: part.quoteId,
    quoteHash: part.quoteHash,
    totalUsd: part.totalUsd,
    validUntil,
  };
  const receipt = await sha256Hex(canonicalJson(terms));
  return {
    leg: part.discipline,
    vendor: part.vendor,
    quoteId: part.quoteId,
    quoteHash: part.quoteHash,
    totalUsd: part.totalUsd,
    validUntil,
    receipt,
  };
}

/** The bundle receipt: one hash over the three leg receipts, in discipline order. */
export async function bundleReceipt({ bundleId, legs, totalUsd }) {
  const ordered = [...legs].sort((a, b) => a.leg.localeCompare(b.leg));
  const terms = {
    bundle: bundleId,
    calc: CALC_VERSION,
    legs: ordered.map((leg) => ({ leg: leg.leg, vendor: leg.vendor, quoteId: leg.quoteId, receipt: leg.receipt })),
    totalUsd: money(totalUsd),
  };
  return { receipt: await sha256Hex(canonicalJson(terms)), terms };
}
