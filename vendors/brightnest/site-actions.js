// Registers this vendor site's operations with the browser agent runtime.
// This file is the same in every reference vendor: what differs is pricing.json.
import { VendorPage } from "./app.js";

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.rateCardAction());
    actions.register(SiteActions.quoteAction());
    actions.register(SiteActions.lockAction());
  }

  static rateCardAction() {
    return {
      name: "get_rate_card",
      description: "Read this vendor's published rate card: its formula, its options, the fields it may receive and its 48-hour promise, plus the quote currently shown on the page. Call it before answering about price or before quoting.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => VendorPage.page.getState(),
    };
  }

  static quoteAction() {
    return {
      name: "quote_bundle_part",
      description: "Price this vendor's part of a moving bundle from its published rate card and the fields it may receive. Pass every field this vendor needs; it refuses any field it may not receive, such as an address or a budget. Returns the payload it accepted, the lines, the total, the quote id and its hash. Changes nothing on the page.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          move_date: { type: "string", description: "Moving day, YYYY-MM-DD." },
          rooms: { type: "integer", minimum: 1, maximum: 10, description: "Rooms to move." },
          floors: { type: "integer", minimum: 0, maximum: 20, description: "Floors to carry." },
          elevator: { type: "string", enum: ["yes", "no"], description: "Whether the building has an elevator." },
          volume_cf: { type: "integer", minimum: 50, maximum: 4000, description: "Estimated volume in cubic feet." },
          floor_area_sqft: { type: "integer", minimum: 100, maximum: 10000, description: "Floor area, square feet." },
          has_pets: { type: "string", enum: ["yes", "no"], description: "Whether pets live in the home." },
          goods_value_usd: { type: "integer", minimum: 0, maximum: 500000, description: "Declared value of goods, USD." },
          distance_miles: { type: "integer", minimum: 0, maximum: 3000, description: "One-way distance, miles." },
          options: { type: "array", items: { type: "string" }, description: "Option ids the visitor chose, from the rate card." },
        },
      },
      execute: async (args) => {
        const { options = [], ...fields } = args;
        const page = VendorPage.page;
        const allowed = page.state.card?.fields || [];
        const extra = Object.keys(fields).filter((field) => !allowed.includes(field));
        if (extra.length) {
          page.log("deny", `REFUSED · ${extra.join(", ")} · not a field this vendor may receive`);
          return { ok: false, reason: `This vendor may not receive ${extra.join(", ")}. It receives only ${allowed.join(", ")}.` };
        }
        const priced = await page.priceFor(fields, options);
        return priced.ok ? priced.part : priced;
      },
    };
  }

  static lockAction() {
    return {
      name: "lock_price_48h",
      description: "Lock the quoted price on this vendor's own page for 48 hours. Irreversible, so the browser asks the visitor before it runs: do not ask them yourself. Use the quote id and quote hash from the quote in this turn, and the version from website_get_rate_card in this turn. No name, email or address is needed or accepted. Returns the voucher with its receipt.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["quoteId", "quoteHash", "expectedVersion"],
        properties: {
          quoteId: { type: "string", description: "Quote id from the quote you just made, such as APE-1A2B3C." },
          quoteHash: { type: "string", description: "That quote's hash, unchanged." },
          expectedVersion: { type: "integer", minimum: 0, description: "The version from website_get_rate_card in this turn." },
        },
      },
      execute: (args) => VendorPage.page.lockPrice(args),
    };
  }
}

export const registerActions = SiteActions.registerActions;
export { SiteActions };
