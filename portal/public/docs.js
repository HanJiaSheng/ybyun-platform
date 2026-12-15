const sidebar = document.querySelector("#docsSidebar");
const menuButton = document.querySelector("#docsMenu");
const sidebarMask = document.querySelector("#sidebarMask");
const searchInput = document.querySelector("#docsSearch");
const emptyState = document.querySelector("#docsEmpty");
const navLinks = [...document.querySelectorAll("[data-doc-link]")];
const sections = [...document.querySelectorAll("[data-doc-section]")];
const topLevelSections = [...document.querySelectorAll(".docs-main > .doc-section")];
// Sections shipped with the `hidden` attribute are retired content; search must never reveal them.
const retiredSections = new Set(topLevelSections.filter((section) => section.hidden));
const copyToast = document.querySelector("#copyToast");

function setSidebar(open) {
  sidebar?.classList.toggle("open", open);
  sidebarMask?.classList.toggle("show", open);
  menuButton?.setAttribute("aria-expanded", String(open));
  document.body.style.overflow = open ? "hidden" : "";
}

menuButton?.addEventListener("click", () => setSidebar(!sidebar?.classList.contains("open")));
sidebarMask?.addEventListener("click", () => setSidebar(false));

function activateLink(hash) {
  navLinks.forEach((link) => link.classList.toggle("active", link.hash === hash));
  const current = navLinks.find((link) => link.hash === hash);
  current?.closest("details")?.setAttribute("open", "");
}

navLinks.forEach((link) => {
  link.addEventListener("click", () => {
    activateLink(link.hash);
    if (window.innerWidth <= 820) setSidebar(false);
  });
});

const observer = new IntersectionObserver(
  (entries) => {
    const visible = entries
      .filter((entry) => entry.isIntersecting)
      .sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top)[0];
    if (visible?.target?.id) activateLink(`#${visible.target.id}`);
  },
  { rootMargin: "-18% 0px -68% 0px", threshold: 0 },
);
sections.forEach((section) => observer.observe(section));

searchInput?.addEventListener("input", () => {
  const query = searchInput.value.trim().toLowerCase();
  let matches = 0;
  topLevelSections.forEach((section) => {
    if (retiredSections.has(section)) {
      section.hidden = true;
      return;
    }
    const content = `${section.dataset.search || ""} ${section.textContent || ""}`.toLowerCase();
    const matched = !query || content.includes(query);
    section.hidden = !matched;
    if (matched) matches += 1;
  });
  emptyState?.classList.toggle("hidden", matches > 0);
});

document.querySelectorAll("[data-copy-target]").forEach((button) => {
  button.addEventListener("click", async () => {
    const target = document.getElementById(button.dataset.copyTarget || "");
    const value = target?.textContent?.trim() || "";
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = "已复制";
      copyToast?.classList.add("show");
      window.setTimeout(() => {
        button.textContent = "复制";
        copyToast?.classList.remove("show");
      }, 1400);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  });
});

if (window.location.hash) activateLink(window.location.hash);
