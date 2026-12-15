const PRICE_BASE = 14.6;

const vendorIcons = {
  Seedance: "/assets/vendor-seedance.png?v=online0817c",
  Doubao: "/assets/vendor-seedance.png?v=online0817c",
  Qwen: "/assets/vendor-qwen-official-static.png",
  DeepSeek: "/assets/vendor-deepseek.ico",
  Kimi: "/assets/vendor-kimi.ico",
  GLM: "/assets/vendor-glm-official.svg",
  MiniMax: "/assets/vendor-minimax.ico",
  Other: "/assets/vendor-other.svg",
};

// Detailed Seedance billing specs synced with portal/server.js (ARK_SEEDANCE_MODELS) & docs.html#seedance-billing
const SEEDANCE_SPECS = {
  "doubao-seedance-2-0-260128": {
    displayName: "Seedance 2.0",
    order: 1,
    duration: "4–15 秒 / -1",
    resolutions: "480p / 720p / 1080p",
    maxDuration: 15,
    supports4k: false,
    isAdv: false,
    supportsDraft: false,
    noVideo: { std: 46, hd: 51, uhd: 26 },
    withVideo: { std: 28, hd: 31, uhd: 16 },
  },
  "doubao-seedance-2-5-260628": {
    displayName: "Seedance 2.5",
    order: 2,
    duration: "4–30 秒 / -1",
    resolutions: "480p / 720p / 1080p",
    maxDuration: 30,
    supports4k: false,
    isAdv: false,
    supportsDraft: true,
    noVideo: { std: 70, hd: 77 },
    withVideo: { std: 42, hd: 46 },
  },
  "doubao-seedance-2.0-adv": {
    displayName: "Seedance 2.0 画质增强版",
    order: 3,
    duration: "4–15 秒",
    resolutions: "480p / 720p / 1080p",
    maxDuration: 15,
    supports4k: false,
    isAdv: true,
    supportsDraft: false,
    noVideo: { std: 46, hd: 51 },
    withVideo: { std: 28, hd: 31 },
  },
  "doubao-seedance-2.5-adv": {
    displayName: "Seedance 2.5 画质增强版",
    order: 4,
    duration: "4–30 秒",
    resolutions: "480p / 720p / 1080p",
    maxDuration: 30,
    supports4k: false,
    isAdv: true,
    supportsDraft: false,
    noVideo: { std: 70, hd: 77 },
    withVideo: { std: 42, hd: 46 },
  },
};

const state = {
  models: [],
  pricingBaseCny: PRICE_BASE,
  query: "",
  feature: "all",
  vendor: "all",
};

const $ = (selector) => document.querySelector(selector);

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;",
  })[char]);
}

function specOf(modelName) {
  const key = String(modelName || "").replace(/^totas\//i, "");
  return SEEDANCE_SPECS[key] || null;
}

function vendorOf(modelName) {
  const name = String(modelName).toLowerCase();
  if (name.includes("seedance")) return "Seedance";
  if (name.includes("doubao") || name.includes("seed")) return "Doubao";
  if (name.includes("deepseek")) return "DeepSeek";
  if (name.includes("moonshot") || name.includes("kimi")) return "Kimi";
  if (name.includes("minimax")) return "MiniMax";
  if (name.includes("qwen") || name.includes("tongyi")) return "Qwen";
  if (name.includes("glm") || name.includes("z-ai") || name.includes("zai")) return "GLM";
  return "Other";
}

function shortName(modelName) {
  const spec = specOf(modelName);
  if (spec) return spec.displayName;
  return String(modelName).split("/").pop().replace(/^glm-/i, "GLM-").replace(/^kimi-/i, "Kimi-");
}

function normalizedName(modelName) {
  return String(modelName).split("/").pop().toLowerCase().replace(/[^a-z0-9.]+/g, "-");
}

function dedupeModels(models) {
  const sorted = [...models].sort((left, right) => {
    const ls = specOf(left.model_name);
    const rs = specOf(right.model_name);
    if (ls && rs) return ls.order - rs.order;
    if (ls) return -1;
    if (rs) return 1;
    const a = normalizedName(left.model_name);
    const b = normalizedName(right.model_name);
    if (a !== b) return a.localeCompare(b, undefined, { numeric: true });
    return String(right.model_name).includes("/") - String(left.model_name).includes("/");
  });
  const seen = new Set();
  return sorted.filter((model) => {
    const key = normalizedName(model.model_name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function hasFeature(model, feature) {
  if (feature === "all") return true;
  const spec = specOf(model.model_name);
  const features = Array.isArray(model.features) ? model.features : [];
  const name = String(model.model_name).toLowerCase();
  if (feature === "adv") return Boolean(spec?.isAdv || name.includes("-adv"));
  if (feature === "4k") return Boolean(spec?.supports4k || features.some((item) => /4k/i.test(item)));
  if (feature === "30s") return Boolean((spec?.maxDuration || 0) >= 30 || name.includes("2-5") || name.includes("2.5"));
  if (feature === "draft") return Boolean(spec?.supportsDraft || features.some((item) => /draft|编辑|延展/i.test(item)));
  return true;
}

function filteredModels() {
  const query = state.query.toLowerCase();
  return state.models.filter((model) => {
    const vendor = vendorOf(model.model_name);
    const spec = specOf(model.model_name);
    const searchable = [
      model.model_name,
      shortName(model.model_name),
      vendor,
      spec?.duration || "",
      spec?.resolutions || "",
      model.context || "",
      model.pricing_label || "",
      ...(model.features || []),
    ].join(" ").toLowerCase();
    return (!query || searchable.includes(query))
      && (state.vendor === "all" || vendor === state.vendor)
      && hasFeature(model, state.feature);
  });
}

function formatVideoPriceCell(group) {
  if (!group) return `<strong>--</strong>`;
  const parts = [];
  if (group.hd) parts.push(`1080p ¥${group.hd}`);
  const sub = parts.length ? `<div class="tiered-price-note">${escapeHtml(parts.join(" · "))}</div>` : "";
  return `<strong>¥ ${Number(group.std).toFixed(0)}</strong><span>480p/720p</span>${sub}`;
}

function formatLegacyPriceCell(model, output = false) {
  const tiers = Array.isArray(model.pricing_tiers) ? model.pricing_tiers : [];
  if (tiers.length) {
    const value = Number(output ? tiers[0].output_cny : tiers[0].input_cny);
    const text = Number.isFinite(value) && value > 0 ? `¥ ${value.toFixed(2)}${tiers.length > 1 ? " 起" : ""}` : "--";
    return `<strong>${text}</strong><span>/ M</span>`;
  }
  if (model.pricing_label) {
    return output ? `<strong>${escapeHtml(model.pricing_label)}</strong>` : `<strong>${escapeHtml(model.pricing_label)}</strong>`;
  }
  const input = Number(model.model_ratio || 0) * state.pricingBaseCny;
  const value = output ? input * Number(model.completion_ratio || 0) : input;
  return `<strong>${value <= 0 ? "免费" : `¥ ${value.toFixed(2)}`}</strong><span>/ M</span>`;
}

function specCellHtml(model) {
  const spec = specOf(model.model_name);
  if (spec) {
    return `<div><strong>${escapeHtml(spec.duration)}</strong></div><div class="tiered-price-note">${escapeHtml(spec.resolutions)}</div>`;
  }
  return escapeHtml(model.context || model.type || "--");
}

function modelNoteHtml(model) {
  const spec = specOf(model.model_name);
  if (spec && model.pricing_label) {
    return `<div class="tiered-price-note">起始单价：${escapeHtml(model.pricing_label)}</div>`;
  }
  const tiers = Array.isArray(model.pricing_tiers) ? model.pricing_tiers : [];
  if (tiers.length < 2) return "";
  return `<div class="tiered-price-note">${tiers.map((tier) => `${escapeHtml(tier.label)}：¥${Number(tier.input_cny).toFixed(2)} / ¥${Number(tier.output_cny).toFixed(2)}`).join("<br>")}</div>`;
}

function renderVendorFilters() {
  const vendors = [...new Set(state.models.map((model) => vendorOf(model.model_name)))].sort();
  const container = $("#vendorFilters");
  container.innerHTML = `<button class="${state.vendor === "all" ? "active" : ""}" type="button" data-vendor="all">全部厂商</button>${vendors.map((vendor) => `
    <button class="${state.vendor === vendor ? "active" : ""}" type="button" data-vendor="${escapeHtml(vendor)}">
      <img src="${vendorIcons[vendor] || vendorIcons.Other}" alt="" onerror="this.src='${vendorIcons.Other}'" />
      ${escapeHtml(vendor)}
    </button>`).join("")}`;
}

function renderRows() {
  const models = filteredModels();
  const body = $("#priceRows");
  const empty = $("#priceEmpty");
  $("#resultCount").textContent = `共 ${models.length} 个模型`;
  $(".price-table-wrap").classList.toggle("hidden", models.length === 0);
  empty.classList.toggle("hidden", models.length > 0);
  if (!models.length) {
    body.innerHTML = "";
    return;
  }

  const grouped = models.reduce((map, model) => {
    const vendor = vendorOf(model.model_name);
    if (!map.has(vendor)) map.set(vendor, []);
    map.get(vendor).push(model);
    return map;
  }, new Map());

  body.innerHTML = [...grouped.entries()].map(([vendor, items]) => items.map((model, index) => {
    const spec = specOf(model.model_name);
    const colNoVideo = spec ? formatVideoPriceCell(spec.noVideo) : formatLegacyPriceCell(model, false);
    const colWithVideo = spec ? formatVideoPriceCell(spec.withVideo) : formatLegacyPriceCell(model, true);
    return `
    <tr>
      ${index === 0 ? `<td class="vendor-cell" rowspan="${items.length}"><div class="vendor-name"><img src="${vendorIcons[vendor] || vendorIcons.Other}" alt="" onerror="this.src='${vendorIcons.Other}'" /><span>${escapeHtml(vendor)}</span></div></td>` : ""}
      <td class="model-cell"><strong>${escapeHtml(shortName(model.model_name))}</strong><code>${escapeHtml(model.model_name)}</code>${modelNoteHtml(model)}</td>
      <td class="context-cell">${specCellHtml(model)}</td>
      <td class="price-cell">${colNoVideo}</td>
      <td class="price-cell">${colWithVideo}</td>
      <td class="feature-cell"><div class="feature-list">${(model.features || []).map((feature) => `<span>${escapeHtml(feature)}</span>`).join("") || "--"}</div></td>
    </tr>`;
  }).join("")).join("");
}

function render() {
  renderVendorFilters();
  renderRows();
  document.querySelectorAll("#featureFilters button").forEach((button) => button.classList.toggle("active", button.dataset.feature === state.feature));
}

function resetFilters() {
  state.query = "";
  state.feature = "all";
  state.vendor = "all";
  $("#priceSearch").value = "";
  $("#clearSearch").classList.remove("visible");
  render();
}

async function loadPricing() {
  try {
    const response = await fetch("/api/public/models/pricing", { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    state.models = dedupeModels(Array.isArray(data.models) ? data.models.filter((model) => model?.model_name) : []);
    state.pricingBaseCny = Number(data.pricingBaseCny) || PRICE_BASE;
    if (!state.models.length) throw new Error("暂无可用模型");
    $("#modelCount").textContent = state.models.length;
    $("#vendorCount").textContent = new Set(state.models.map((model) => vendorOf(model.model_name))).size;
    render();
  } catch (error) {
    $("#resultCount").textContent = "价格同步失败";
    $("#priceRows").innerHTML = `<tr class="loading-row"><td colspan="6">暂时无法获取价格，请稍后刷新页面。</td></tr>`;
  }
}

$("#priceSearch").addEventListener("input", (event) => {
  state.query = event.currentTarget.value.trim();
  $("#clearSearch").classList.toggle("visible", Boolean(state.query));
  renderRows();
});

$("#clearSearch").addEventListener("click", () => {
  state.query = "";
  $("#priceSearch").value = "";
  $("#clearSearch").classList.remove("visible");
  renderRows();
  $("#priceSearch").focus();
});

$("#featureFilters").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-feature]");
  if (!button) return;
  state.feature = button.dataset.feature;
  render();
});

$("#vendorFilters").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-vendor]");
  if (!button) return;
  state.vendor = button.dataset.vendor;
  render();
});

$("#resetFilters").addEventListener("click", resetFilters);

loadPricing();
