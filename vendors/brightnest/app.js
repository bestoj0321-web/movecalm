// Reference vendor page. Data-driven: everything it shows comes from its own pricing.json,
// so a new vendor changes that one file and keeps this code.
//
// It also shows the boundary that matters for MoveCalm: the vendor receives only the
// fields in its rate card, refuses anything else at the action boundary, and locks a price
// without ever holding a name or an address.
import {
  CALC_VERSION,
  FIELDS,
  buildPart,
  lockReceipt,
} from "./calc/bundle-calc.js";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const LOCK_HOURS = 48;

const NUMBER_FIELDS = ["rooms", "floors", "volume_cf", "floor_area_sqft", "goods_value_usd", "distance_miles"];

// Rate-card keys are published as-is in pricing.json; the page shows them in words.
const FORMULA_LABELS = {
  baseUsd: "Base fee (crew, truck and the first rooms and volume)",
  includedRooms: "Rooms included in the base",
  roomUsd: "Each extra room",
  includedCuFt: "Cubic feet included in the base",
  extraCuFtUsd: "Each extra cubic foot",
  stairUsdPerFloor: "Each floor without an elevator",
  weekdayAdjustUsd: "Weekday adjustment",
  minUsd: "Minimum visit",
  perSqFtUsd: "Each square foot",
  petUsd: "Pet hair treatment",
  minPremiumUsd: "Minimum premium",
  ratePer100Usd: "Each $100 of declared value",
  distanceBaseUsd: "Transit base",
  perMileUsd: "Each mile",
};

export class VendorPage {
  static page = new VendorPage();

  constructor() {
    this.state = {
      version: 0,
      card: null,
      fields: {},
      part: null,
      lock: null,
      bundleId: new URLSearchParams(typeof location !== "undefined" ? location.search : "").get("bundle") || "standalone",
      integrity: { checked: false, ok: false, digest: null, note: "not checked yet" },
      log: [],
    };
  }

  getState() {
    const s = this.state;
    return {
      calcVersion: CALC_VERSION,
      version: s.version,
      vendor: s.card ? { id: s.card.vendor, name: s.card.name, discipline: s.card.discipline, basis: s.card.basis } : null,
      rateCard: s.card ? { formula: s.card.formula, options: s.card.options, fields: s.card.fields, promise: s.card.promise } : null,
      fields: s.fields,
      part: s.part ? {
        payload: s.part.payload,
        lines: s.part.lines,
        options: s.part.options,
        totalUsd: s.part.totalUsd,
        quoteId: s.part.quoteId,
        quoteHash: s.part.quoteHash,
      } : null,
      lock: s.lock,
      integrity: s.integrity,
      auditTrail: s.log.slice(-15),
    };
  }

  bump() {
    this.state.version += 1;
  }

  log(kind, text) {
    this.state.log.push({ at: new Date().toISOString(), kind, text });
    if (this.state.log.length > 80) {
      this.state.log.splice(0, this.state.log.length - 80);
    }
    if (typeof document !== "undefined") {
      VendorPage.renderLog(this.state);
    }
  }

  async verifyCalculator() {
    try {
      const [text, pinned] = await Promise.all([
        fetch(new URL("calc/bundle-calc.js", new URL("./", location.href)), { cache: "no-store" }).then((r) => r.text()),
        fetch(new URL("calc/integrity.json", new URL("./", location.href)), { cache: "no-store" }).then((r) => r.json()),
      ]);
      const digest = await crypto.subtle.digest("SHA-384", new TextEncoder().encode(text));
      const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const expected = String(pinned["calc/bundle-calc.js"] || "").toLowerCase();
      this.state.integrity = { checked: true, ok: expected === hex, digest: hex, note: expected === hex ? "SHA-384 matches calc/integrity.json" : "SHA-384 mismatch" };
      this.log(this.state.integrity.ok ? "info" : "deny", this.state.integrity.note);
    } catch (error) {
      this.state.integrity = { checked: true, ok: false, digest: null, note: error.message };
      this.log("deny", `Calculator check failed: ${error.message}`);
    }
    return this.state.integrity;
  }

  async loadCard() {
    const card = await fetch(new URL("pricing.json", new URL("./", location.href)), { cache: "no-store" }).then((r) => r.json());
    this.state.card = card;
    this.state.fields = Object.fromEntries(card.fields.map((field) => [field, VendorPage.defaultValue(field)]));
    this.bump();
    return card;
  }

  static defaultValue(field) {
    return {
      move_date: "2026-12-26",
      rooms: 3,
      floors: 2,
      elevator: "no",
      volume_cf: 520,
      floor_area_sqft: 1100,
      has_pets: "yes",
      goods_value_usd: 28000,
      distance_miles: 32,
    }[field] ?? "";
  }

  /** Set the fields this vendor may receive. Anything else is refused, not ignored. */
  setFields(patch = {}) {
    const card = this.state.card;
    if (!card) {
      return { ok: false, reason: "The rate card is not loaded yet." };
    }
    const next = { ...this.state.fields };
    for (const [field, value] of Object.entries(patch)) {
      if (!card.fields.includes(field)) {
        this.log("deny", `REFUSED · ${field} · not a field this vendor may receive`);
        return { ok: false, reason: `This vendor may not receive "${field}". It receives only ${card.fields.join(", ")}.` };
      }
      if (field === "move_date") {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
          return { ok: false, reason: "move_date must be YYYY-MM-DD." };
        }
        next[field] = String(value);
      } else if (field === "elevator" || field === "has_pets") {
        if (!["yes", "no"].includes(value)) {
          return { ok: false, reason: `${field} is "yes" or "no".` };
        }
        next[field] = value;
      } else if (NUMBER_FIELDS.includes(field)) {
        const number = Number(value);
        if (!Number.isFinite(number) || number < 0) {
          return { ok: false, reason: `${field} must be a number of 0 or more.` };
        }
        next[field] = number;
      } else {
        next[field] = value;
      }
    }
    this.state.fields = next;
    this.state.part = null;
    this.state.lock = null;
    this.bump();
    if (typeof document !== "undefined") {
      VendorPage.renderAll(this.state);
    }
    return { ok: true, ...this.getState() };
  }

  /** Price this vendor's part with the verified calculator. Pure: changes nothing. */
  async priceFor(fields, options = []) {
    if (!this.state.integrity.checked) {
      await this.verifyCalculator();
    }
    if (!this.state.integrity.ok) {
      return { ok: false, reason: `The calculator failed its integrity check (${this.state.integrity.note}); nothing was priced.` };
    }
    const part = await buildPart(this.state.card, fields, options);
    return { ok: true, part };
  }

  async quote(options = []) {
    const priced = await this.priceFor(this.state.fields, options);
    if (!priced.ok) {
      return priced;
    }
    this.state.part = priced.part;
    this.state.lock = null;
    this.bump();
    this.log("info", `Quoted · ${priced.part.quoteId} · ${money.format(priced.part.totalUsd)} from ${Object.keys(priced.part.payload).join(", ")}`);
    if (typeof document !== "undefined") {
      VendorPage.renderAll(this.state);
    }
    return { ok: true, ...this.getState() };
  }

  /** Read-only pre-check for the lock, used by the dialog and by the agent. */
  checkLock({ quoteId, quoteHash, expectedVersion }) {
    const s = this.state;
    if (!s.part) {
      return { ok: false, reason: "Quote this vendor's part first." };
    }
    if (expectedVersion !== undefined && Number(expectedVersion) !== s.version) {
      return { ok: false, reason: "The quote changed since that version. Quote again and read the new one." };
    }
    if (quoteId !== s.part.quoteId || quoteHash !== s.part.quoteHash) {
      return { ok: false, reason: "That quote id or hash is not the current quote. Quote again." };
    }
    if (s.lock) {
      return { ok: false, reason: `This part is already locked until ${s.lock.validUntil}.` };
    }
    return {
      ok: true,
      details: {
        "Vendor": s.card.name,
        "Quoted total": money.format(s.part.totalUsd),
        "Quote id": s.part.quoteId,
        "Locks for": `${LOCK_HOURS} hours`,
        "Buyer PII required": "none",
      },
    };
  }

  /**
   * Lock the quoted price for 48 hours. Irreversible: the runtime asks first.
   * The receipt carries no buyer field, so it can be published and verified.
   */
  async lockPrice({ quoteId, quoteHash, expectedVersion }) {
    const check = this.checkLock({ quoteId, quoteHash, expectedVersion });
    if (!check.ok) {
      return { ok: false, reason: check.reason };
    }
    const s = this.state;
    const validUntil = new Date(Date.now() + LOCK_HOURS * 3600 * 1000).toISOString();
    const receipt = await lockReceipt({ bundleId: s.bundleId, part: s.part, validUntil });
    s.lock = { ...receipt, bundle: s.bundleId, vendor: s.card.vendor, vendorName: s.card.name };
    this.bump();
    this.log("receipt", `LOCKED · ${s.part.quoteId} · ${money.format(s.part.totalUsd)} · until ${validUntil} · ${receipt.receipt.slice(0, 16)}…`);
    if (typeof document !== "undefined") {
      VendorPage.renderAll(s);
    }
    return { ok: true, lock: s.lock };
  }

  async start() {
    if (typeof document === "undefined") {
      return;
    }
    document.querySelector("#quote-form")?.addEventListener("change", () => {
      const patch = {};
      for (const input of document.querySelectorAll("#fields [name]")) {
        patch[input.name] = input.type === "number" ? Number(input.value) : input.value;
      }
      VendorPage.page.setFields(patch);
    });
    document.querySelector("#quote-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const status = document.querySelector("#quote-status");
      const result = await VendorPage.page.quote();
      status.textContent = result.ok
        ? `Quoted ${money.format(result.part.totalUsd)} · ${result.part.quoteId}`
        : result.reason;
    });
    document.querySelector("#lock-button")?.addEventListener("click", async () => {
      const page = VendorPage.page;
      const check = page.checkLock({
        quoteId: page.state.part?.quoteId,
        quoteHash: page.state.part?.quoteHash,
        expectedVersion: page.state.version,
      });
      if (!check.ok) {
        page.log("deny", `Lock refused · ${check.reason}`);
        document.querySelector("#quote-status").textContent = check.reason;
        return;
      }
      const go = await VendorPage.confirm({
        title: "Lock this price for 48 hours?",
        sentence: "This locks the quoted total for 48 hours. It cannot be undone here, and it stores no name, address or phone number.",
        confirm: "Lock this price for 48h",
        decline: "Leave it unlocked",
        details: check.details,
      });
      if (!go) {
        page.log("info", "Lock declined by the visitor · nothing changed");
        return;
      }
      const result = await page.lockPrice({
        quoteId: page.state.part?.quoteId,
        quoteHash: page.state.part?.quoteHash,
        expectedVersion: page.state.version,
      });
      if (!result.ok) {
        page.log("deny", `Lock refused · ${result.reason}`);
        document.querySelector("#quote-status").textContent = result.reason;
      }
    });
    await this.verifyCalculator();
    await this.loadCard();
    VendorPage.renderAll(this.state);
  }

  /** Ask the visitor before the lock, with the same dialog the assistant uses. */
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

  // ---------------------------------------------------------------- rendering
  static renderAll(state) {
    VendorPage.renderChrome(state);
    VendorPage.renderForm(state);
    VendorPage.renderQuote(state);
    VendorPage.renderVoucher(state);
    VendorPage.renderLog(state);
  }

  static renderChrome(state) {
    const card = state.card;
    if (!card) {
      return;
    }
    const title = document.querySelector("h1");
    if (title) {
      title.textContent = card.name;
    }
    const basis = document.querySelector("#basis");
    if (basis) {
      basis.textContent = card.basis;
    }
    const chips = document.querySelector("#field-chips");
    if (chips) {
      chips.innerHTML = "";
      for (const field of card.fields) {
        const li = document.createElement("li");
        li.textContent = `${field} · ${FIELDS[field] || field}`;
        chips.append(li);
      }
    }
    const rates = document.querySelector("#rate-card");
    if (rates) {
      rates.innerHTML = "";
      const table = document.createElement("table");
      const rows = Object.entries(card.formula).map(([key, value]) => `<tr><th>${FORMULA_LABELS[key] || key}</th><td>${value}</td></tr>`);
      for (const option of card.options || []) {
        rows.push(`<tr><th>Option: ${option.label}</th><td>${money.format(option.adjustUsd)}</td></tr>`);
      }
      table.innerHTML = `<tbody>${rows.join("")}</tbody>`;
      rates.append(table);
      const promise = document.createElement("p");
      promise.className = "hint";
      promise.textContent = card.promise;
      rates.append(promise);
    }
  }

  static renderForm(state) {
    const box = document.querySelector("#fields");
    if (!box || !state.card) {
      return;
    }
    const existing = new Set([...box.querySelectorAll("[name]")].map((e) => e.name));
    for (const field of state.card.fields) {
      if (existing.has(field)) {
        document.querySelector(`#fields [name="${field}"]`).value = state.fields[field];
        continue;
      }
      const label = document.createElement("label");
      label.textContent = FIELDS[field] || field;
      let input;
      if (field === "elevator" || field === "has_pets") {
        input = document.createElement("select");
        for (const value of ["no", "yes"]) {
          const option = document.createElement("option");
          option.value = value;
          option.textContent = value === "yes" ? "Yes" : "No";
          input.append(option);
        }
      } else {
        input = document.createElement("input");
        input.type = field === "move_date" ? "date" : "number";
        if (input.type === "number") {
          input.min = "0";
        }
      }
      input.name = field;
      input.value = state.fields[field];
      label.append(input);
      box.append(label);
    }
  }

  static renderQuote(state) {
    const box = document.querySelector("#quote-box");
    const button = document.querySelector("#lock-button");
    if (!box) {
      return;
    }
    if (!state.part) {
      box.hidden = true;
      if (button) {
        button.disabled = true;
      }
      return;
    }
    box.hidden = false;
    const part = state.part;
    box.innerHTML = `
      <p class="part-total">${money.format(part.totalUsd)}</p>
      <ul class="part-lines">${part.lines.map((l) => `<li><span>${l.label}</span><span>${money.format(l.amountUsd)}</span></li>`).join("")}</ul>
      <p class="mono small">quote ${part.quoteId} · hash ${part.quoteHash.slice(0, 32)}…</p>
      <p class="hint">Payload received: ${Object.entries(part.payload).map(([k, v]) => `${k}=${v}`).join(" · ")}</p>`;
    if (button) {
      button.disabled = Boolean(state.lock);
    }
  }

  static renderVoucher(state) {
    const box = document.querySelector("#voucher");
    if (!box) {
      return;
    }
    if (!state.lock) {
      box.innerHTML = '<p class="hint">Lock a quoted price to see the voucher this vendor publishes.</p>';
      return;
    }
    const lock = state.lock;
    const minutes = Math.max(0, Math.round((new Date(lock.validUntil) - Date.now()) / 60000));
    box.innerHTML = `
      <p class="receipt-title">Price locked for 48 hours</p>
      <dl>
        <dt>Vendor</dt><dd>${lock.vendorName}</dd>
        <dt>Quote</dt><dd class="mono">${lock.quoteId}</dd>
        <dt>Total</dt><dd>${money.format(lock.totalUsd)}</dd>
        <dt>Valid until</dt><dd>${lock.validUntil} · ${Math.floor(minutes / 60)}h ${minutes % 60}m left</dd>
        <dt>Buyer PII</dt><dd>NONE</dd>
      </dl>
      <p class="mono small">receipt ${lock.receipt}</p>
      <a class="button" href="verify.html?voucher=${encodeURIComponent(JSON.stringify(lock))}">Verify this voucher</a>`;
  }

  static renderLog(state) {
    const list = document.querySelector("#vendor-log");
    if (!list) {
      return;
    }
    list.innerHTML = state.log.slice(-10).map((e) => `<li class="log log-${e.kind}"><span class="log-time">${new Date(e.at).toLocaleTimeString("en-US", { hour12: false })}</span><span class="log-kind">${e.kind}</span><span class="log-text">${e.text}</span></li>`).join("");
  }
}

if (typeof window !== "undefined") {
  await VendorPage.page.start();
}
