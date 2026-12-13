// What this vendor shares with other agent sites, through its action bridge.
// Both are reads, and both are safe to share with every site: they return only what the
// public page shows (the rate card) and a price computed from fields the caller supplies.
// No write is shared, so another site's visitor cannot lock a price from their chat.
//
// This module runs in the bridge frame on this vendor's origin, inside the calling site's
// browser. It has no page state, so it reads pricing.json itself.
import { buildPart, CALC_VERSION } from "../calc/bundle-calc.js";

const CALLERS = ["*"];

async function loadCard() {
  const url = new URL("../pricing.json", import.meta.url);
  const card = await fetch(url, { cache: "no-store" }).then((response) => {
    if (!response.ok) {
      throw new Error(`pricing.json returned HTTP ${response.status}`);
    }
    return response.json();
  });
  return { ...card, origin: url.origin };
}

class BridgeActions {
  static registerActions(actions) {
    actions.register(BridgeActions.rateCardAction());
    actions.register(BridgeActions.quoteAction());
  }

  static rateCardAction() {
    return {
      name: "get_rate_card",
      description: "Read this vendor's published rate card: its formula, options, the exact fields it may receive, and its 48-hour price-lock promise. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: CALLERS,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => {
        const card = await loadCard();
        return {
          calcVersion: CALC_VERSION,
          vendor: card.vendor,
          name: card.name,
          discipline: card.discipline,
          basis: card.basis,
          fields: card.fields,
          formula: card.formula,
          options: card.options,
          promise: card.promise,
        };
      },
    };
  }

  static quoteAction() {
    return {
      name: "quote_bundle_part",
      description: "Price this vendor's part from its published rate card. Pass only the fields it lists; any other field, such as an address, a phone number or a budget, is refused rather than ignored. Returns the payload accepted, the lines, the total, the quote id and its hash. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: CALLERS,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          move_date: { type: "string", description: "Moving day, YYYY-MM-DD." },
          rooms: { type: "integer", minimum: 1, maximum: 10 },
          floors: { type: "integer", minimum: 0, maximum: 20 },
          elevator: { type: "string", enum: ["yes", "no"] },
          volume_cf: { type: "integer", minimum: 50, maximum: 4000 },
          floor_area_sqft: { type: "integer", minimum: 100, maximum: 10000 },
          has_pets: { type: "string", enum: ["yes", "no"] },
          goods_value_usd: { type: "integer", minimum: 0, maximum: 500000 },
          distance_miles: { type: "integer", minimum: 0, maximum: 3000 },
          options: { type: "array", items: { type: "string" } },
        },
      },
      execute: async (args) => {
        const { options = [], ...fields } = args || {};
        const card = await loadCard();
        const extra = Object.keys(fields).filter((field) => !card.fields.includes(field));
        if (extra.length) {
          return { ok: false, reason: `This vendor may not receive ${extra.join(", ")}. It receives only ${card.fields.join(", ")}.` };
        }
        const missing = card.fields.filter((field) => !Object.hasOwn(fields, field));
        if (missing.length) {
          return { ok: false, reason: `Missing ${missing.join(", ")}; this vendor cannot price without them.` };
        }
        const part = await buildPart(card, fields, options);
        return {
          vendor: part.vendor,
          name: part.name,
          discipline: part.discipline,
          payload: part.payload,
          lines: part.lines,
          options: part.options,
          totalUsd: part.totalUsd,
          quoteId: part.quoteId,
          quoteHash: part.quoteHash,
        };
      },
    };
  }
}

export const registerActions = BridgeActions.registerActions;
