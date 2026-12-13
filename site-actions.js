// Registers MoveCalm's operations with the browser agent runtime.
// agent-manifest.json lists the names in actions.agentTools; each becomes a model tool
// called website_<name>. The business rules live in concierge.js, not here.
import { App, VENDORS } from "./concierge.js";

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.readStateAction());
    actions.register(SiteActions.setBriefAction());
    actions.register(SiteActions.quoteAction());
    actions.register(SiteActions.applyTradeoffAction());
    actions.register(SiteActions.lockLegAction());
    actions.register(SiteActions.resumeAction());
    actions.register(SiteActions.abortAction());
  }

  static readStateAction() {
    return {
      name: "get_movecalm_state",
      description: "Read this page's brief, the three quoted parts (each with the exact payload it may send, its fields, its lines and its total), the bundle total against the household budget, the trade-off plans, the lock status of each leg, the calculator's integrity check and the audit trail. Call it before answering anything about the bundle and again in each turn that needs it: the visitor can also use the page, so a total or a version you read earlier may be stale. The household budget and the address are reported as set or not set, never echoed.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  static setBriefAction() {
    return {
      name: "set_brief",
      description: "Update the move brief on the page, then price nothing: the stored quotes become stale and the bundle resets. Use it only when the visitor asks to change a detail, and pass only the fields they gave. amount fields are numbers; elevator and has_pets are \"yes\" or \"no\"; date fields are YYYY-MM-DD. The budget stays local: it is never sent to a vendor.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          move_date: { type: "string", description: "Moving day, YYYY-MM-DD." },
          rooms: { type: "integer", minimum: 1, maximum: 10, description: "Rooms to move." },
          floors: { type: "integer", minimum: 0, maximum: 20, description: "Floors to carry." },
          elevator: { type: "string", enum: ["yes", "no"], description: "Whether the building has an elevator." },
          volume_cf: { type: "integer", minimum: 50, maximum: 4000, description: "Estimated volume in cubic feet." },
          floor_area_sqft: { type: "integer", minimum: 100, maximum: 10000, description: "Floor area to clean, square feet." },
          has_pets: { type: "string", enum: ["yes", "no"], description: "Whether pets live in the home." },
          goods_value_usd: { type: "integer", minimum: 0, maximum: 500000, description: "Declared value of goods, USD." },
          distance_miles: { type: "integer", minimum: 0, maximum: 3000, description: "One-way distance, miles." },
          budget_total: { type: "integer", minimum: 100, maximum: 100000, description: "Household budget for all three parts, USD. Read locally only." },
          exact_address: { type: "string", maxLength: 120, description: "Street address. Held in this tab; never sent to a vendor." },
        },
      },
      execute: (args) => App.page.setBrief(args),
    };
  }

  static quoteAction() {
    return {
      name: "quote_bundle",
      description: "Price the mover, cleaner and insurer parts from their published rate cards, compute the bundle total against the household budget, and list the trade-off plans that fit it. Call it when the visitor asks for a quote or a re-quote, and after a change that makes the old quote stale. Refuses when the calculator fails its integrity check. Returns each part's total, quote id and quote hash, the total, the gap and the plans.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.quoteBundle(),
    };
  }

  static applyTradeoffAction() {
    return {
      name: "apply_tradeoff",
      description: "Apply one trade-off plan from the current quote and re-price the bundle with it. Call it only when the visitor chooses a plan; pass the plan id from website_get_movecalm_state. The bundle resets to unlocked, so lock again afterwards.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["planId"],
        properties: {
          planId: { type: "string", description: "Plan id, such as TR-1A2B3C, from the current quote's trade-off plans." },
        },
      },
      execute: (args) => App.page.applyPlan(args),
    };
  }

  static lockLegAction() {
    return {
      name: "lock_bundle_leg",
      description: "Lock one part of the bundle for 48 hours at its quoted total. Irreversible, so the browser asks the visitor before it runs: do not ask them yourself. Legs lock in order mover, then cleaner, then insurer. Needs the current version from website_get_movecalm_state in the same turn (results from earlier turns are not kept). Sending no address and no budget: a lock needs only the quote id and its hash. Returns the receipt and the next leg, or the site's reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["leg", "expectedVersion"],
        properties: {
          leg: { type: "string", enum: ["mover", "cleaner", "insurer"], description: "Which part to lock. The legs lock in this order." },
          expectedVersion: { type: "integer", minimum: 0, description: "The version this turn's read returned." },
        },
      },
      execute: (args) => App.page.lockLeg(args),
    };
  }

  static resumeAction() {
    return {
      name: "resume_bundle",
      description: "Allow the legs after a bundle hold to be locked. The leg whose outcome was unknown stays unknown and is never retried. Call it only when the visitor chooses to resume.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          confirm: { type: "boolean", description: "True when the visitor chose to resume." },
        },
      },
      execute: () => App.page.resumeBundle(),
    };
  }

  static abortAction() {
    return {
      name: "abort_bundle",
      description: "Release every lock held in this tab. Call it only when the visitor asks to give up the bundle.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.abortBundle(),
    };
  }
}

export const registerActions = SiteActions.registerActions;
export { SiteActions, VENDORS };
