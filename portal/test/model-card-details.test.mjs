import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// An absent enhancement is a valid runtime RED: fixtures still render and the
// assertions below fail on missing user-facing behavior, not an import error.
const source = await readFile(new URL("../public/model-card-details.js", import.meta.url), "utf8")
  .catch((error) => { if (error.code === "ENOENT") return ""; throw error; });
const styles = await readFile(new URL("../public/model-card-details.css", import.meta.url), "utf8")
  .catch((error) => { if (error.code === "ENOENT") return ""; throw error; });

class Events {
  listeners = new Map();
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
  dispatchEvent(event) {
    event.target ||= this;
    event.currentTarget = this;
    for (const listener of [...(this.listeners.get(event.type) || [])]) listener.call(this, event);
    if (!event.stopped && event.bubbles && this.parentNode) this.parentNode.dispatchEvent(event);
    return !event.defaultPrevented;
  }
}

function event(type, values = {}) {
  return {
    type, bubbles: true, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.stopped = true; },
    ...values,
  };
}

class Element extends Events {
  constructor(tagName, document) {
    super();
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.ownerDocument = document;
    this.childNodes = [];
    this.attributes = new Map();
    this.style = {};
    this.hidden = false;
    this.dataset = new Proxy({}, {
      get: (_, key) => this.getAttribute(`data-${String(key).replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`),
      set: (_, key, value) => { this.setAttribute(`data-${String(key).replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`, value); return true; },
    });
    this.classList = {
      contains: (value) => this.className.split(/\s+/).includes(value),
      add: (...values) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...values])].join(" "); },
      remove: (...values) => { this.className = this.className.split(/\s+/).filter((value) => !values.includes(value)).join(" "); },
    };
  }
  get children() { return this.childNodes.filter((node) => node.nodeType === 1); }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get className() { return this.getAttribute("class") || ""; }
  set className(value) { this.setAttribute("class", value); }
  get id() { return this.getAttribute("id") || ""; }
  set id(value) { this.setAttribute("id", value); }
  get tabIndex() { return Number(this.getAttribute("tabindex") ?? -1); }
  set tabIndex(value) { this.setAttribute("tabindex", value); }
  get open() { return this.hasAttribute("open"); }
  get isConnected() { return this.ownerDocument.body.contains(this); }
  get textContent() { return this.childNodes.map((node) => node.textContent).join(""); }
  set textContent(value) {
    this.replaceChildren();
    if (value !== "") this.appendChild(this.ownerDocument.createTextNode(String(value)));
  }
  set innerHTML(_) { throw new Error("Enhancement must not copy or parse HTML"); }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
  hasAttribute(key) { return this.attributes.has(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  appendChild(node) { node.remove?.(); node.parentNode = this; this.childNodes.push(node); return node; }
  append(...nodes) { nodes.forEach((node) => this.appendChild(typeof node === "string" ? this.ownerDocument.createTextNode(node) : node)); }
  replaceChildren(...nodes) {
    this.childNodes.forEach((node) => { node.parentNode = null; });
    this.childNodes = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((node) => node !== this);
    this.parentNode = null;
  }
  contains(node) { return this === node || this.childNodes.some((child) => child === node || child.contains?.(node)); }
  matches(selector) { return selector.split(",").some((part) => matches(this, part.trim())); }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { this.ownerDocument.activeElement = this; }
  showModal() { this.setAttribute("open", ""); }
  close() { this.removeAttribute("open"); this.dispatchEvent(event("close", { bubbles: false })); }
  getBoundingClientRect() { return { left: 20, top: 20, right: 500, bottom: 600 }; }
}

function matches(node, selector) {
  const parts = selector.trim().split(/\s+(?![^[]*\])/);
  const last = parts.pop();
  if (!last || !matchesSimple(node, last)) return false;
  let ancestor = node.parentElement;
  while (parts.length) {
    const part = parts.pop();
    while (ancestor && !matchesSimple(ancestor, part)) ancestor = ancestor.parentElement;
    if (!ancestor) return false;
    ancestor = ancestor.parentElement;
  }
  return true;
}

function matchesSimple(node, selector) {
  const exclusions = [...selector.matchAll(/:not\(([^)]+)\)/g)].map((match) => match[1]);
  if (exclusions.some((part) => matchesSimple(node, part))) return false;
  selector = selector.replace(/:not\([^)]+\)/g, "");
  const tag = selector.match(/^[a-z][\w-]*/i)?.[0];
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  if ([...selector.matchAll(/#([\w-]+)/g)].some((match) => node.id !== match[1])) return false;
  if ([...selector.matchAll(/\.([\w-]+)/g)].some((match) => !node.classList.contains(match[1]))) return false;
  return [...selector.matchAll(/\[([\w-]+)(?:=["']?([^\]"']*)["']?)?\]/g)]
    .every((match) => match[2] === undefined ? node.hasAttribute(match[1]) : node.getAttribute(match[1]) === match[2]);
}

function createHarness({ withRoot = true, load = true, nativeDialog = true } = {}) {
  const document = new Events();
  document.readyState = "complete";
  document.createElement = (tag) => {
    const element = new Element(tag, document);
    if (tag.toLowerCase() === "dialog" && !nativeDialog) {
      element.showModal = undefined;
      element.close = undefined;
      Object.defineProperty(element, "open", { value: undefined });
    }
    return element;
  };
  document.createTextNode = (text) => ({ nodeType: 3, textContent: text, parentNode: null });
  document.body = document.createElement("body");
  document.body.parentNode = document;
  document.activeElement = document.body;
  document.querySelectorAll = (selector) => document.body.querySelectorAll(selector);
  document.querySelector = (selector) => document.body.querySelector(selector);
  document.getElementById = (id) => document.querySelector(`#${id}`);
  const window = new Events();
  window.document = document;
  const observers = [];
  class MutationObserver {
    constructor(callback) { this.callback = callback; this.connected = false; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; this.connected = true; }
    disconnect() { this.connected = false; }
  }
  let apiCalls = 0;
  const context = vm.createContext({
    window, document, MutationObserver, Element, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    fetch() { apiCalls += 1; throw new Error("Details must not call an API"); },
    console, setTimeout, clearTimeout,
    requestAnimationFrame: (callback) => { callback(); return 1; }, cancelAnimationFrame() {},
  });
  const make = (tag, className = "", text = "") => {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  };
  const root = make("main");
  root.id = "customerApp";
  const grid = make("section", "ms-vendor-grid");
  root.append(grid);
  if (withRoot) document.body.append(root);
  const card = (media = false) => {
    const node = make("article", `ms-card${media ? " ms-card-media" : ""}`);
    node.append(make("div", "ms-id", media ? "Kling O1" : "DeepSeek V3.2"));
    const detail = make("div", media ? "ms-media-desc-full ms-media-desc-full-media" : "ms-desc-full");
    detail.append(make("strong", "ms-hover-id", media ? "Kling O1" : "DeepSeek V3.2"));
    detail.append(make("p", "ms-hover-desc", '完整模型介绍，含字面文本 <img onerror="alert(1)">。'));
    if (media) {
      detail.append(make("div", "ms-media-hover-meta", "七牛官方参考价 · 按秒计费"));
      detail.append(make("div", "ms-media-hover-price", "标准 ￥0.38 / 秒 · Pro ￥0.76 / 秒"));
      node.setAttribute("tabindex", "0");
    } else {
      detail.append(make("div", "ms-hover-meta", "上下文长度 128K"));
      const prices = make("div", "ms-hover-price ms-hover-price-tiered");
      prices.append(make("div", "", "0–32K：输入 ￥2.00　输出 ￥3.00 / M Tokens"));
      prices.append(make("div", "", "32K–128K：输入 ￥4.00　输出 ￥6.00 / M Tokens"));
      detail.append(prices);
    }
    node.append(detail);
    return node;
  };
  const textCard = card();
  const mediaCard = card(true);
  grid.append(textCard, mediaCard);
  const run = () => vm.runInContext(source, context, { filename: fileURLToPath(new URL("../public/model-card-details.js", import.meta.url)) });
  if (load) run();
  return {
    document, window, root, grid, textCard, mediaCard, card, make, observers, run,
    apiCalls: () => apiCalls,
    flush(records = [{ type: "childList", target: grid, addedNodes: [...grid.children], removedNodes: [] }]) {
      observers.filter((observer) => observer.connected).forEach((observer) => observer.callback(records, observer));
    },
    click(node, values) { node.dispatchEvent(event("click", values)); },
    key(node, key, values) { const input = event("keydown", { key, ...values }); node.dispatchEvent(input); return input; },
    dialog() { return document.querySelector(".ms-details-dialog"); },
  };
}

function trigger(card) {
  const button = card.querySelector(".ms-details-trigger");
  assert.ok(button, "model card must expose a persistent details button");
  return button;
}

test("text and media cards gain one keyboard-reachable details control", () => {
  const h = createHarness();
  for (const card of [h.textCard, h.mediaCard]) {
    assert.equal(card.tabIndex, 0);
    assert.equal(trigger(card).tagName, "BUTTON");
    assert.equal(trigger(card).textContent, "详情");
    assert.equal(trigger(card).getAttribute("aria-haspopup"), "dialog");
  }
  assert.equal(h.root.querySelectorAll("button").length, 2, "must not introduce media creation actions");
});

test("details open from touch click and retain every original price tier and unit", () => {
  const h = createHarness();
  const originalPrices = h.textCard.querySelector(".ms-hover-price").textContent;
  h.click(h.textCard.querySelector(".ms-id"));
  const dialog = h.dialog();
  assert.ok(dialog?.open, "clicking noninteractive card content opens a modal");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(h.document.getElementById(dialog.getAttribute("aria-labelledby")).textContent, "DeepSeek V3.2");
  assert.ok(dialog.textContent.includes(originalPrices));
  assert.ok(dialog.textContent.includes('完整模型介绍，含字面文本 <img onerror="alert(1)">。'));
  assert.equal(h.textCard.querySelector(".ms-hover-price").textContent, originalPrices);
  assert.equal(h.apiCalls(), 0);
});

test("media details preserve standard/Pro values and per-second billing", () => {
  const h = createHarness();
  h.click(trigger(h.mediaCard));
  assert.ok(h.dialog().open);
  assert.match(h.dialog().textContent, /标准 ￥0\.38 \/ 秒 · Pro ￥0\.76 \/ 秒/);
  assert.match(h.dialog().textContent, /七牛官方参考价 · 按秒计费/);
  assert.equal(h.apiCalls(), 0);
});

test("Enter and Space open card details and prevent page scroll", () => {
  for (const key of ["Enter", " "]) {
    const h = createHarness();
    h.textCard.focus();
    assert.equal(h.key(h.textCard, key).defaultPrevented, true);
    assert.ok(h.dialog()?.open);
    assert.ok(h.dialog().contains(h.document.activeElement));
  }
});

test("close button, Escape, native cancel and backdrop close restore trigger focus", () => {
  for (const closeVia of ["button", "escape", "cancel", "backdrop"]) {
    const h = createHarness();
    const button = trigger(h.textCard);
    button.focus();
    h.click(button);
    const dialog = h.dialog();
    assert.ok(dialog.open);
    if (closeVia === "button") h.click(dialog.querySelector("[data-model-details-close]"));
    if (closeVia === "escape") h.key(h.document.activeElement, "Escape");
    if (closeVia === "cancel") dialog.dispatchEvent(event("cancel", { bubbles: false }));
    if (closeVia === "backdrop") h.click(dialog, { clientX: 0, clientY: 0 });
    assert.equal(dialog.open, false, `${closeVia} must close the dialog`);
    assert.equal(h.document.activeElement, button, `${closeVia} must return focus`);
  }
});

test("clicking dialog content does not dismiss it", () => {
  const h = createHarness();
  h.click(trigger(h.textCard));
  h.click(h.dialog().querySelector(".ms-details-body"));
  assert.ok(h.dialog().open);
  h.click(h.dialog(), { clientX: 100, clientY: 100 });
  assert.ok(h.dialog().open, "dialog padding inside its bounds is not the backdrop");
});

test("interactive card descendants keep their existing behavior", () => {
  const h = createHarness();
  trigger(h.textCard);
  for (const [tag, attributes] of [
    ["button", {}], ["a", { href: "/help" }], ["input", {}],
    ["select", {}], ["textarea", {}], ["div", { role: "button" }],
    ["span", { contenteditable: "true" }], ["summary", {}],
  ]) {
    const control = h.make(tag);
    Object.entries(attributes).forEach(([key, value]) => control.setAttribute(key, value));
    h.textCard.append(control);
    let clicked = 0;
    control.addEventListener("click", () => { clicked += 1; });
    const existingOnclick = () => {};
    control.onclick = existingOnclick;
    h.click(control);
    assert.equal(clicked, 1);
    assert.equal(control.onclick, existingOnclick);
    assert.ok(!h.dialog()?.open, `${tag} must not open model details`);
    assert.equal(h.key(control, "Enter").defaultPrevented, false);
  }
});

test("dynamic grid replacement is enhanced once and removed-card focus is handled safely", () => {
  const h = createHarness();
  const replacement = h.card();
  h.grid.replaceChildren(replacement);
  h.flush();
  h.flush();
  assert.equal(replacement.querySelectorAll(".ms-details-trigger").length, 1);
  const button = trigger(replacement);
  button.focus();
  h.click(button);
  h.grid.replaceChildren(h.card(true));
  h.flush();
  assert.doesNotThrow(() => h.key(h.document.activeElement, "Escape"));
  assert.equal(h.dialog().open, false);
  assert.notEqual(h.document.activeElement, button, "do not focus a detached trigger");
  assert.equal(h.grid.querySelectorAll(".ms-details-trigger").length, 1);
});

test("detail DOM is rebuilt from safe text without executable elements or attributes", () => {
  const h = createHarness({ load: false });
  const detail = h.textCard.querySelector(".ms-desc-full");
  const script = h.make("script", "", "should never execute");
  const image = h.make("img");
  image.setAttribute("src", "https://untrusted.example/track");
  image.setAttribute("onerror", "alert(1)");
  detail.append(script, image);
  detail.querySelector("p").setAttribute("onclick", "alert(2)");
  h.run();
  h.click(trigger(h.textCard));
  assert.equal(h.dialog().querySelectorAll("script, img, iframe, [onclick], [onerror], [src]").length, 0);
  assert.doesNotMatch(h.dialog().textContent, /should never execute/);
  assert.equal(h.apiCalls(), 0);
});

test("unrelated cards and absent customer root are left untouched", () => {
  const h = createHarness({ load: false });
  const empty = h.make("article", "ms-card");
  h.grid.append(empty);
  const outside = h.card();
  h.document.body.append(outside);
  h.run();
  trigger(h.textCard);
  assert.equal(empty.querySelector(".ms-details-trigger"), null);
  assert.equal(empty.getAttribute("tabindex"), null);
  assert.equal(outside.querySelector(".ms-details-trigger"), null);
  assert.doesNotThrow(() => createHarness({ withRoot: false }));
});

test("reinitialization does not duplicate controls or observers", () => {
  const h = createHarness();
  h.run();
  h.flush();
  assert.equal(h.textCard.querySelectorAll(".ms-details-trigger").length, 1);
  assert.equal(h.observers.filter((observer) => observer.connected).length, 1);
});

test("pagehide disconnects observers and removes enhancement event handling", () => {
  const h = createHarness();
  h.click(trigger(h.textCard));
  h.window.dispatchEvent(event("pagehide", { bubbles: false }));
  assert.equal(h.observers.filter((observer) => observer.connected).length, 0);
  assert.ok(!h.dialog()?.open);
  h.click(h.textCard);
  assert.ok(!h.dialog()?.open, "cleaned up listeners must not reopen details");
  h.grid.append(h.card());
  h.flush();
  assert.equal(h.grid.children.at(-1).querySelector(".ms-details-trigger"), null);
});

test("the small details entry is out of flow and reserves room beside the model name", () => {
  const buttonRule = styles.match(/#customerApp \.ms-details-trigger\s*\{([^}]+)\}/)?.[1] || "";
  assert.match(buttonRule, /position:\s*absolute\s*;/, "details must not add another row to compact model cards");
  assert.match(buttonRule, /top:\s*[\d.]+px\s*;/);
  assert.match(buttonRule, /right:\s*[\d.]+px\s*;/);
  assert.match(styles, /#customerApp \.ms-card-details-ready\s*>\s*\.ms-id\s*\{[^}]*padding-right:\s*[\d.]+px\s*;/);
});

test("streaming chat mutations do not rescan cards, while appended model subtrees are enhanced", () => {
  const h = createHarness();
  const originalQuery = h.root.querySelectorAll.bind(h.root);
  let rootCardScans = 0;
  h.root.querySelectorAll = (selector) => {
    if (selector === ".ms-card") rootCardScans += 1;
    return originalQuery(selector);
  };
  const chat = h.make("section", "chat-stream");
  h.root.append(chat);
  for (let index = 0; index < 30; index += 1) {
    const token = h.document.createTextNode(`token ${index}`);
    chat.append(token);
    h.flush([{ type: "childList", target: chat, addedNodes: [token], removedNodes: [] }]);
  }
  const prose = h.make("p", "", "A completed streamed answer");
  chat.replaceChildren(prose);
  h.flush([{ type: "childList", target: chat, addedNodes: [prose], removedNodes: [] }]);
  assert.equal(rootCardScans, 0, "chat token/paragraph changes must not scan the entire model catalog");

  const group = h.make("section", "ms-vendor-grid");
  const addedCard = h.card();
  group.append(addedCard);
  h.root.append(group);
  h.flush([{ type: "childList", target: h.root, addedNodes: [group], removedNodes: [] }]);
  assert.equal(addedCard.querySelectorAll(".ms-details-trigger").length, 1);
  h.click(trigger(addedCard));
  assert.ok(h.dialog().open);

  const directCard = h.card(true);
  group.append(directCard);
  h.flush([{ type: "childList", target: group, addedNodes: [directCard], removedNodes: [] }]);
  assert.equal(directCard.querySelectorAll(".ms-details-trigger").length, 1);
});

test("browsers without a native dialog open property can open, focus and close details", () => {
  for (const closeVia of ["escape", "button", "backdrop"]) {
    const h = createHarness({ nativeDialog: false });
    const button = trigger(h.textCard);
    button.focus();
    h.click(button);
    const dialog = h.dialog();
    assert.equal(dialog.hasAttribute("open"), true);
    const close = dialog.querySelector("[data-model-details-close]");
    assert.equal(h.document.activeElement, close);
    assert.equal(h.key(close, "Tab").defaultPrevented, true);
    assert.equal(h.document.activeElement, dialog.querySelector(".ms-details-body"));
    h.key(h.document.activeElement, "Tab", { shiftKey: true });
    assert.equal(h.document.activeElement, close);
    if (closeVia === "escape") h.key(close, "Escape");
    if (closeVia === "button") h.click(close);
    if (closeVia === "backdrop") h.click(h.document.querySelector(".ms-details-backdrop"));
    assert.equal(dialog.hasAttribute("open"), false, `${closeVia} must close a nonnative dialog`);
    assert.equal(h.document.activeElement, button);
    assert.equal(h.document.querySelector(".ms-details-backdrop").hidden, true);
  }
});
