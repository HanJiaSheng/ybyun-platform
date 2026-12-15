/* Progressive model-card details. Reads displayed metadata; never prices or requests it. */
(() => {
  "use strict";

  const instanceKey = "__yingbeiModelCardDetails";
  if (window[instanceKey]) return;

  const detailSelector = ".ms-desc-full, .ms-media-desc-full-media";
  const interactiveSelector = "a, button, input, select, textarea, label, summary, audio, video, [role=button], [role=link], [role=menuitem], [contenteditable], [tabindex]";
  const allowedTags = new Set(["DIV", "P", "SPAN", "STRONG", "EM", "B", "I", "SMALL", "BR", "UL", "OL", "LI", "DL", "DT", "DD"]);
  const detailClasses = {
    "ms-hover-desc": "ms-details-description",
    "ms-hover-feats": "ms-details-feature-group",
    "ms-hover-label": "ms-details-label",
    "ms-feat": "ms-details-chips",
    "ms-media-features": "ms-details-chips",
    "ms-feat-chip": "ms-details-chip",
    "ms-hover-meta": "ms-details-meta",
    "ms-media-hover-date": "ms-details-meta",
    "ms-media-hover-meta": "ms-details-meta",
    "ms-media-hover-reference": "ms-details-reference",
    "ms-hover-price": "ms-details-price",
    "ms-media-hover-price": "ms-details-price",
  };

  // Copy only text and a small formatting vocabulary. Never reuse source HTML,
  // attributes, images, handlers, IDs, or the hidden hover-container styles.
  function safeCopy(node) {
    if (node.nodeType === 3) return document.createTextNode(node.textContent);
    if (node.nodeType !== 1 || !allowedTags.has(node.tagName)) return null;
    if (node.classList.contains("ms-hover-id")) return null;
    const copy = document.createElement(node.tagName.toLowerCase());
    for (const [sourceClass, targetClass] of Object.entries(detailClasses)) {
      if (node.classList.contains(sourceClass)) copy.classList.add(targetClass);
    }
    for (const child of node.childNodes) {
      const safeChild = safeCopy(child);
      if (safeChild) copy.appendChild(safeChild);
    }
    return copy;
  }

  function mount() {
    const root = document.getElementById("customerApp");
    if (!root) return () => {};

    const originalAttributes = new WeakMap();
    const managedAttributes = ["tabindex", "aria-haspopup", "aria-controls", "aria-expanded", "aria-label"];
    let dialog;
    let title;
    let body;
    let closeButton;
    let fallbackBackdrop;
    let activeCard;
    let returnTarget;
    let restoreOnClose = true;

    function finishClose() {
      if (fallbackBackdrop) fallbackBackdrop.hidden = true;
      document.body.classList.remove("ms-details-open");
      activeCard?.setAttribute("aria-expanded", "false");
      activeCard?.querySelector(".ms-details-trigger")?.setAttribute("aria-expanded", "false");
      if (restoreOnClose) {
        const target = returnTarget?.isConnected ? returnTarget : root.querySelector(".ms-details-trigger");
        target?.focus();
      }
      activeCard = null;
      returnTarget = null;
    }

    function closeDetails() {
      if (!dialog?.hasAttribute("open")) return;
      if (typeof dialog.close === "function") dialog.close();
      else { dialog.removeAttribute("open"); finishClose(); }
    }

    function ensureDialog() {
      if (dialog) return;
      dialog = document.createElement("dialog");
      dialog.id = "modelCardDetailsDialog";
      dialog.className = "ms-details-dialog";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-labelledby", "modelCardDetailsTitle");

      const header = document.createElement("header");
      header.className = "ms-details-header";
      const heading = document.createElement("div");
      const eyebrow = document.createElement("p");
      eyebrow.className = "ms-details-eyebrow";
      eyebrow.textContent = "模型详情";
      title = document.createElement("h2");
      title.id = "modelCardDetailsTitle";
      title.className = "ms-details-title";
      heading.append(eyebrow, title);
      closeButton = document.createElement("button");
      closeButton.type = "button";
      closeButton.className = "ms-details-close";
      closeButton.setAttribute("data-model-details-close", "");
      closeButton.setAttribute("aria-label", "关闭模型详情");
      closeButton.textContent = "关闭";
      closeButton.addEventListener("click", closeDetails);
      header.append(heading, closeButton);
      body = document.createElement("div");
      body.className = "ms-details-body";
      body.tabIndex = 0;
      body.setAttribute("aria-label", "模型介绍与价格");
      dialog.append(header, body);
      dialog.addEventListener("close", finishClose);
      dialog.addEventListener("cancel", (event) => { event.preventDefault(); closeDetails(); });
      dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const bounds = dialog.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeDetails();
      });
      document.body.append(dialog);

      // Older browsers keep the same dialog content and a two-stop focus loop.
      if (typeof dialog.showModal !== "function") {
        dialog.classList.add("ms-details-fallback");
        fallbackBackdrop = document.createElement("div");
        fallbackBackdrop.className = "ms-details-backdrop";
        fallbackBackdrop.hidden = true;
        fallbackBackdrop.addEventListener("click", closeDetails);
        document.body.append(fallbackBackdrop);
      }
    }

    function openDetails(card, trigger) {
      const details = card.querySelector(detailSelector);
      if (!details) return;
      ensureDialog();
      title.textContent = card.querySelector(".ms-id")?.textContent.trim() || details.querySelector(".ms-hover-id")?.textContent.trim() || "模型详情";
      body.replaceChildren();
      for (const child of details.childNodes) {
        const copy = safeCopy(child);
        if (copy) body.appendChild(copy);
      }
      activeCard = card;
      returnTarget = trigger;
      restoreOnClose = true;
      card.setAttribute("aria-expanded", "true");
      card.querySelector(".ms-details-trigger")?.setAttribute("aria-expanded", "true");
      if (!dialog.hasAttribute("open")) {
        if (typeof dialog.showModal === "function") dialog.showModal();
        else { dialog.setAttribute("open", ""); fallbackBackdrop.hidden = false; }
      }
      document.body.classList.add("ms-details-open");
      body.scrollTop = 0;
      closeButton.focus();
    }

    function wireCard(card) {
      if (!root.contains(card) || originalAttributes.has(card) || !card.querySelector(detailSelector)) return;
      originalAttributes.set(card, managedAttributes.map((name) => [name, card.getAttribute(name)]));
      card.classList.add("ms-card-details-ready");
      card.tabIndex = 0;
      card.setAttribute("aria-haspopup", "dialog");
      card.setAttribute("aria-controls", "modelCardDetailsDialog");
      card.setAttribute("aria-expanded", "false");
      const label = card.querySelector(".ms-id")?.textContent.trim() || "模型";
      if (!card.hasAttribute("aria-label")) card.setAttribute("aria-label", `${label} 价格与详情`);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ms-details-trigger";
      button.textContent = "详情";
      button.setAttribute("aria-label", `查看 ${label} 详情`);
      button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute("aria-controls", "modelCardDetailsDialog");
      button.setAttribute("aria-expanded", "false");
      card.append(button);
    }

    function onCardMutations(records) {
      const candidates = new Set();
      for (const record of records) {
        const containingCard = record.target?.closest?.(".ms-card");
        if (containingCard && !originalAttributes.has(containingCard)) candidates.add(containingCard);
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches(".ms-card")) candidates.add(node);
          // Inspect only added subtrees. Chat token/text changes never rescan
          // the root or the model catalog, and grid replacements still work.
          for (const card of node.querySelectorAll(".ms-card")) candidates.add(card);
        }
      }
      candidates.forEach(wireCard);
    }

    function cardFromEvent(event) {
      const card = event.target?.closest?.(".ms-card-details-ready");
      return card && root.contains(card) ? card : null;
    }

    function onCardClick(event) {
      if (event.defaultPrevented || (event.button !== undefined && event.button !== 0) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const card = cardFromEvent(event);
      if (!card) return;
      const trigger = event.target.closest(".ms-details-trigger");
      const control = event.target.closest(interactiveSelector);
      if (!trigger && control && control !== card) return;
      openDetails(card, trigger || card);
    }

    function onCardKeydown(event) {
      if (event.defaultPrevented || event.repeat || (event.key !== "Enter" && event.key !== " ")) return;
      const card = cardFromEvent(event);
      if (!card || event.target !== card) return;
      event.preventDefault();
      openDetails(card, card);
    }

    function onDialogKeydown(event) {
      if (!dialog?.hasAttribute("open")) return;
      if (event.key === "Escape") { event.preventDefault(); closeDetails(); }
      if (fallbackBackdrop && event.key === "Tab") {
        event.preventDefault();
        (document.activeElement === closeButton ? body : closeButton).focus();
      }
    }

    root.querySelectorAll(".ms-card").forEach(wireCard);
    const observer = new MutationObserver(onCardMutations);
    observer.observe(root, { childList: true, subtree: true });
    root.addEventListener("click", onCardClick);
    root.addEventListener("keydown", onCardKeydown);
    document.addEventListener("keydown", onDialogKeydown);

    return () => {
      observer.disconnect();
      root.removeEventListener("click", onCardClick);
      root.removeEventListener("keydown", onCardKeydown);
      document.removeEventListener("keydown", onDialogKeydown);
      restoreOnClose = false;
      closeDetails();
      dialog?.remove();
      fallbackBackdrop?.remove();
      for (const card of root.querySelectorAll(".ms-card-details-ready")) {
        card.querySelector(".ms-details-trigger")?.remove();
        card.classList.remove("ms-card-details-ready");
        for (const [name, value] of originalAttributes.get(card) || []) {
          if (value === null) card.removeAttribute(name);
          else card.setAttribute(name, value);
        }
      }
    };
  }

  const instance = { cleanup: mount() };
  window[instanceKey] = instance;
  window.addEventListener("pagehide", () => { instance.cleanup?.(); instance.cleanup = null; });
  window.addEventListener("pageshow", () => { if (!instance.cleanup) instance.cleanup = mount(); });
})();
