/* 盈倍云控制台「视频生成」增强：本地素材上传、编号缩略图、@ 引用、素材库与近期任务。
   加载于 app.js 之后，不改动已上线的提示词芯片序列化。 */
(function bootYbyVideoStudio() {
  if (window.__ybyVideoStudio || typeof VIDEO_MEDIA_UI === "undefined") return;
  window.__ybyVideoStudio = true;

  const KIND_LABEL = { image: "图片", video: "视频", audio: "音频" };
  const MAX_BYTES = { image: 25 * 1024 * 1024, video: 200 * 1024 * 1024, audio: 15 * 1024 * 1024 };
  const ACCEPT = {
    image: "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp",
    video: "video/mp4,video/quicktime,.mp4,.mov",
    audio: "audio/wav,audio/mpeg,audio/mp3,.wav,.mp3",
  };
  const PROMPT_HELPERS = [
    { group: "景别", items: ["远景", "全景", "中景", "近景", "特写", "微仰拍"] },
    { group: "运镜", items: ["缓慢推进", "快速前推至近景", "拉远", "横摇", "跟随运镜", "环绕"] },
    { group: "风格/配色", items: ["电影感", "暖金古风", "冷调悬疑", "纪实感", "夜景氛围", "动画风格"] },
    { group: "分镜范本", items: [
      { label: "双镜头分镜", text: "1. 微仰拍，斜前侧全景，快速前推至近景：\n2. 仰拍正面中全景，轻微前推，人物入画：" },
      { label: "三镜头叙事", text: "1. 全景交代环境与主体位置，缓慢前推：\n2. 切中近景，主体转身交互，动作自然连贯：\n3. 特写道具与表情细节，画面定格：" },
    ] },
  ];
  const objectUrls = new Set();

  function el(html) {
    const wrap = document.createElement("div");
    wrap.innerHTML = String(html).trim();
    return wrap.firstElementChild;
  }

  function fileStem(name) {
    return String(name || "").replace(/\.[^.]+$/, "").trim().slice(0, 40);
  }

  function detectFileKind(file) {
    const type = String(file?.type || "").toLowerCase();
    const name = String(file?.name || "").toLowerCase();
    if (type.startsWith("image/") || /\.(png|jpe?g|webp)$/.test(name)) return "image";
    if (type.startsWith("video/") || /\.(mp4|mov)$/.test(name)) return "video";
    if (type.startsWith("audio/") || /\.(wav|mp3)$/.test(name)) return "audio";
    return "";
  }

  function formatBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${Math.round(v / 1024)} KB`;
    return `${(v / (1024 * 1024)).toFixed(1)} MB`;
  }

  function statusLabel(status) {
    const s = String(status || "").toLowerCase();
    if (s === "queued") return "排队中";
    if (s === "running" || s === "processing" || s === "submitted") return "生成中";
    if (s === "succeeded" || s === "succeed" || s === "completed") return "已完成";
    if (s === "cancelled") return "已取消";
    if (s === "failed" || s === "expired") return "失败";
    return s || "未知";
  }

  function currentUi() {
    return VIDEO_MEDIA_UI[0];
  }

  function rememberObjectUrl(url) {
    if (url && url.startsWith("blob:")) objectUrls.add(url);
    return url;
  }

  function revokeObjectUrl(url) {
    if (url && objectUrls.has(url)) {
      try { URL.revokeObjectURL(url); } catch {}
      objectUrls.delete(url);
    }
  }

  function rowPreviewUrl(row, kind) {
    const existing = row.dataset.previewUrl || "";
    const typed = String(row.querySelector(kind === "image" ? ".media-image-url" : `.media-${kind}-url`)?.value || "").trim();
    if (/^https:\/\//i.test(typed) && kind === "image") return typed;
    const input = row.querySelector(kind === "image" ? ".media-image-file" : kind === "video" ? ".media-video-file" : ".media-audio-file");
    const file = input?.files && input.files[0];
    if (file && (kind === "image" || kind === "video")) {
      if (row._previewFile === file && existing) return existing;
      revokeObjectUrl(existing);
      const url = rememberObjectUrl(URL.createObjectURL(file));
      row._previewFile = file;
      row.dataset.previewUrl = url;
      return url;
    }
    return existing || "";
  }

  function collectUiAssets(ui) {
    const assets = [];
    const lists = [
      [$(ui.imageList), "image"],
      [$(ui.videoList), "video"],
      [$(ui.audioList), "audio"],
    ];
    for (const [list, kind] of lists) {
      for (const row of [...(list?.querySelectorAll(`.media-${kind}-row`) || [])]) {
        const url = String(row.querySelector(kind === "image" ? ".media-image-url" : `.media-${kind}-url`)?.value || "").trim();
        const safeUrl = (/^(https:\/\/|asset:\/\/)/i.test(url) && url.length <= 2048) ? url : "";
        const fileName = mediaAssetFileLabel(row, kind);
        const alias = String(row.querySelector(".media-asset-alias")?.value || "").trim();
        const role = kind === "image" ? (row.querySelector(".media-image-role")?.value || "reference_image") : "";
        if (!safeUrl && !fileName) continue;
        assets.push({ kind, role, alias, fileName, url: safeUrl });
      }
    }
    return assets.slice(0, 52);
  }

  async function uploadLocalMedia(file, kind, onStatus) {
    if (!file) throw new Error("请选择文件");
    const detected = detectFileKind(file);
    if (!detected) throw new Error("不支持的文件格式（图片 PNG/JPG/WebP，视频 MP4/MOV，音频 WAV/MP3）");
    if (kind && detected !== kind) {
      throw new Error(`请上传有效的${KIND_LABEL[kind]}`);
    }
    const useKind = kind || detected;
    const maxBytes = MAX_BYTES[useKind];
    if (file.size > maxBytes) {
      throw new Error(`${KIND_LABEL[useKind]}不能超过 ${Math.round(maxBytes / 1024 / 1024)}MB（当前 ${formatBytes(file.size)}）`);
    }
    onStatus?.("正在上传到临时链接…");
    const qs = new URLSearchParams({ kind: useKind, name: file.name || "" });
    const res = await fetch(`/api/customer/media/upload?${qs.toString()}`, {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream" },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(data.error || "文件上传失败");
      error.status = res.status;
      throw error;
    }
    return data;
  }

  function ensureRowFilePicker(ui, row, kind) {
    if (!row || row.dataset.studioPicker === "1") return;
    row.dataset.studioPicker = "1";
    if (kind === "video" && !row.querySelector(".media-video-file")) {
      const id = nextMediaAssetId((ui.main ? "media" : "chat") + "VideoFile");
      const picker = el(`<div class="yby-file-picker media-video-file-picker">
        <input id="${id}" type="file" accept="${ACCEPT.video}" class="file-picker-input media-video-file" />
        <button type="button" class="yby-file-btn yby-file-btn-plus" data-file-trigger="${id}" title="上传参考视频" aria-label="上传参考视频"><span aria-hidden="true">+</span></button>
        <span class="yby-file-name" data-file-name-for="${id}">未选择文件</span>
      </div>`);
      const urlInput = row.querySelector(".media-video-url");
      row.insertBefore(picker, urlInput || row.firstChild);
      row.classList.add("has-upload");
      wireYbyFilePickers(row);
    }
    const input = row.querySelector(kind === "image" ? ".media-image-file" : kind === "video" ? ".media-video-file" : ".media-audio-file");
    if (!input || input.dataset.studioUpload === "1") {
      bindAliasDefault(row);
      return;
    }
    input.dataset.studioUpload = "1";
    input.addEventListener("change", () => { void handleRowFileChange(ui, row, kind); });
    bindAliasDefault(row);
  }

  function bindAliasDefault(row) {
    // alias default is applied after upload / file select
  }

  function applyAssetRowPlaceholders(row, kind) {
    if (!row) return;
    const url = row.querySelector(kind === "image" ? ".media-image-url" : `.media-${kind}-url`);
    const alias = row.querySelector(".media-asset-alias");
    if (url) {
      url.placeholder = "https:// 或 asset://ID";
      url.title = "填写公网 https 或本模型素材 ID（asset://素材ID）";
    }
    if (alias) {
      alias.placeholder = kind === "image" ? "简称，如 主角" : kind === "video" ? "简称，如 运镜" : "简称，如 配乐";
    }
  }

  async function handleRowFileChange(ui, row, kind) {
    const input = row.querySelector(kind === "image" ? ".media-image-file" : kind === "video" ? ".media-video-file" : ".media-audio-file");
    const file = input?.files && input.files[0];
    const alias = row.querySelector(".media-asset-alias");
    if (!file) {
      renderFilmstrip(ui);
      return;
    }
    if (alias && !String(alias.value || "").trim()) alias.value = fileStem(file.name);
    row.classList.add("is-uploading");
    try {
      const uploaded = await uploadLocalMedia(file, kind, (msg) => setMediaStatus("video", msg, "pending", ui));
      const urlInput = row.querySelector(kind === "image" ? ".media-image-url" : `.media-${kind}-url`);
      if (urlInput && uploaded?.url) urlInput.value = uploaded.url;
      setMediaStatus("video", `${KIND_LABEL[kind]}已上传，可在提示词里用 @ 引用`, "success", ui);
    } catch (error) {
      if (kind === "video") {
        if (input) input.value = "";
        const picker = row.querySelector(".yby-file-picker");
        const nameEl = row.querySelector(".yby-file-name");
        picker?.classList.remove("has-file");
        if (nameEl) {
          nameEl.textContent = "未选择文件";
          nameEl.classList.remove("has-file");
        }
        setMediaStatus("video", error.message || "参考视频必须上传为可访问的 https 链接", "error", ui);
      } else if (kind === "image" && file.size <= 10 * 1024 * 1024) {
        setMediaStatus("video", `${error.message || "上传失败"}，将改用本地图片内容提交`, "pending", ui);
      } else {
        setMediaStatus("video", error.message || "文件上传失败", "error", ui);
      }
    } finally {
      row.classList.remove("is-uploading");
      syncVideoAssetUi(ui);
    }
  }

  const MODE_OPTIONS = [
    { id: "omni", label: "全能参考", only25: false, hint: "自由组合参考图、参考视频、参考音频，在提示词中用 @ 引用" },
    { id: "t2v", label: "文生视频", only25: false, hint: "纯文字描述画面与运镜，不传参考素材" },
    { id: "frames", label: "首尾帧", only25: false, hint: "上传首帧（及可选尾帧）生成过渡视频，不可混用参考视频或音频" },
    { id: "edit", label: "视频编辑", only25: true, hint: "基于参考视频修改画面或局部内容（自动设为 adaptive 比例与智能时长）" },
    { id: "extend", label: "视频延长", only25: true, hint: "续写参考视频后续剧情（自动设为 adaptive 比例）" },
    { id: "draft_final", label: "样片转正片", only25: true, hint: "填入已成功的 480P 样片任务 ID，一键升级为 1080P 高清正片" },
  ];
  const modeStateMap = new WeakMap();

  function isOfficial25Model(model) {
    const id = String(model?.id || model?.upstreamModel || "").toLowerCase();
    return Boolean((model?.provider === "official" || model?.supportsOfficialAssets) && id.includes("2-5"));
  }

  function ensureModeBar(ui) {
    const form = $(ui.model)?.closest("form");
    const grid = form?.querySelector(".media-form-grid");
    if (!grid) return null;
    let bar = grid.querySelector(".yby-mode-bar");
    if (bar) return bar;
    bar = el(`<div class="wide yby-mode-bar">
      <div class="yby-mode-tabs" role="tablist" aria-label="生成模式"></div>
      <div class="yby-mode-right">
        <button type="button" class="yby-draft-toggle" title="以低成本 480P 先出样片，满意后再一键转 1080P 正片">样片模式 480P</button>
      </div>
      <p class="yby-mode-hint"></p>
    </div>`);
    const tabs = bar.querySelector(".yby-mode-tabs");
    for (const opt of MODE_OPTIONS) {
      const btn = el(`<button type="button" class="yby-mode-tab" data-mode="${opt.id}" data-only25="${opt.only25 ? "1" : "0"}">${escapeHtml(opt.label)}</button>`);
      btn.addEventListener("click", () => applyVideoMode(ui, opt.id, { userAction: true }));
      tabs.appendChild(btn);
    }
    const draftBtn = bar.querySelector(".yby-draft-toggle");
    draftBtn.addEventListener("click", () => {
      const draftCheck = $(ui.draft);
      if (!draftCheck) return;
      const next = !draftCheck.checked;
      draftCheck.checked = next;
      if (next) {
        if ($(ui.draftTaskId)) $(ui.draftTaskId).value = "";
        applyMediaSelectValue($(ui.resolution), "480p", "480p");
        if (modeStateMap.get(ui) === "draft_final") modeStateMap.set(ui, "omni");
      } else {
        applyMediaSelectValue($(ui.resolution), "1080p", "1080p");
      }
      draftCheck.dispatchEvent(new Event("change", { bubbles: true }));
      syncModeBarState(ui);
    });
    $(ui.draft)?.addEventListener("change", () => syncModeBarState(ui));
    $(ui.draftTaskId)?.addEventListener("input", () => {
      const hasDraft = Boolean(String($(ui.draftTaskId)?.value || "").trim());
      if (hasDraft && modeStateMap.get(ui) !== "draft_final") {
        modeStateMap.set(ui, "draft_final");
      }
      syncModeBarState(ui);
    });
    grid.insertBefore(bar, grid.firstChild);
    modeStateMap.set(ui, "omni");
    return bar;
  }

  function applyVideoMode(ui, modeId, opts = {}) {
    const model = mediaModelById($(ui.model)?.value);
    const is25 = isOfficial25Model(model);
    let next = modeId || modeStateMap.get(ui) || "omni";
    const meta = MODE_OPTIONS.find((m) => m.id === next) || MODE_OPTIONS[0];
    if (meta.only25 && !is25) next = "omni";
    modeStateMap.set(ui, next);
    if (opts.userAction) {
      if (next !== "draft_final" && $(ui.draftTaskId)) $(ui.draftTaskId).value = "";
      if (next === "edit" && $(ui.omniType)) {
        $(ui.omniType).value = "edit";
        applyMediaSelectValue($(ui.ratio), "adaptive", "adaptive");
        applyMediaSelectValue($(ui.duration), "-1", "-1");
      } else if (next === "extend" && $(ui.omniType)) {
        $(ui.omniType).value = "extend";
        applyMediaSelectValue($(ui.ratio), "adaptive", "adaptive");
      } else if ((next === "omni" || next === "t2v" || next === "frames") && $(ui.omniType)) {
        if (["edit", "extend"].includes($(ui.omniType).value)) $(ui.omniType).value = "";
      }
      if (next === "frames") {
        const firstRole = $(ui.imageList)?.querySelector(".media-image-row .media-image-role");
        if (firstRole && firstRole.value === "reference_image") firstRole.value = "first_frame";
        setActiveAssetKind(ui, "image");
      } else if (next === "edit" || next === "extend") {
        setActiveAssetKind(ui, "video");
      }
      if (next === "draft_final") {
        if ($(ui.draft)) $(ui.draft).checked = false;
        applyMediaSelectValue($(ui.resolution), "1080p", "1080p");
        $(ui.draftTaskId)?.focus();
      }
      updateVideoModelUi(ui);
      return;
    }
    syncModeBarState(ui);
  }

  const assetKindTabMap = new WeakMap();

  function setActiveAssetKind(ui, kind) {
    if (!ui?.main) return;
    assetKindTabMap.set(ui, ["image", "video", "audio"].includes(kind) ? kind : "image");
    syncAssetKindTabs(ui);
  }

  function ensureAssetKindTabs(ui) {
    if (!ui?.main) return null;
    const assets = $(ui.assetsWrap);
    if (!assets) return null;
    const entries = [
      [$(ui.imageList), "image"],
      [$(ui.videoList), "video"],
      [$(ui.audioList), "audio"],
    ];
    for (const [list, kind] of entries) {
      const blk = list?.closest(".media-asset-block");
      if (blk) blk.dataset.assetBlock = kind;
    }
    let tabs = assets.querySelector(".yby-asset-kind-tabs");
    if (tabs) return tabs;
    tabs = el(`<div class="yby-asset-kind-tabs" role="tablist" aria-label="参考素材类型">
      <button type="button" class="yby-ak-tab is-active" role="tab" aria-selected="true" data-asset-kind="image">参考图 / 首尾帧 <em class="yby-ak-count">0 / 30</em></button>
      <button type="button" class="yby-ak-tab" role="tab" aria-selected="false" data-asset-kind="video">参考视频 <em class="yby-ak-count">0 / 10</em></button>
      <button type="button" class="yby-ak-tab" role="tab" aria-selected="false" data-asset-kind="audio">参考音频 <em class="yby-ak-count">0 / 10</em></button>
    </div>`);
    const mix = $(ui.mixHint);
    if (mix && mix.parentElement === assets) mix.after(tabs);
    else assets.insertBefore(tabs, assets.firstChild);
    tabs.querySelectorAll(".yby-ak-tab").forEach((btn) => {
      btn.addEventListener("click", () => setActiveAssetKind(ui, btn.dataset.assetKind || "image"));
    });
    if (!assetKindTabMap.get(ui)) assetKindTabMap.set(ui, "image");
    return tabs;
  }

  function syncAssetKindTabs(ui) {
    if (!ui?.main) return;
    const tabs = ensureAssetKindTabs(ui);
    if (!tabs) return;
    const mode = modeStateMap.get(ui) || "omni";
    let active = assetKindTabMap.get(ui) || "image";
    if (mode === "frames") active = "image";
    assetKindTabMap.set(ui, active);
    const model = mediaModelById($(ui.model)?.value);
    const limits = mediaAssetLimits(model);
    const entries = [
      [$(ui.imageList), "image", limits.maxImages],
      [$(ui.videoList), "video", limits.maxVideos],
      [$(ui.audioList), "audio", limits.maxAudios],
    ];
    for (const [list, kind, max] of entries) {
      const btn = tabs.querySelector(`.yby-ak-tab[data-asset-kind="${kind}"]`);
      const blk = list?.closest(".media-asset-block");
      const filled = [...(list?.querySelectorAll(`.media-${kind}-row`) || [])].filter((r) => rowLooksFilled(r, kind)).length;
      if (btn) {
        btn.hidden = mode === "frames" && kind !== "image";
        const isAct = kind === active;
        btn.classList.toggle("is-active", isAct);
        btn.setAttribute("aria-selected", isAct ? "true" : "false");
        const cnt = btn.querySelector(".yby-ak-count");
        if (cnt) {
          cnt.textContent = `${filled} / ${max}`;
          cnt.classList.toggle("has-items", filled > 0);
        }
      }
      if (blk) {
        blk.hidden = kind !== active;
      }
    }
  }

  function syncModeBarState(ui) {
    const bar = ensureModeBar(ui);
    if (!bar) return;
    const model = mediaModelById($(ui.model)?.value);
    const is25 = isOfficial25Model(model);
    let mode = modeStateMap.get(ui) || "omni";
    if (String($(ui.draftTaskId)?.value || "").trim() && is25) mode = "draft_final";
    const meta = MODE_OPTIONS.find((m) => m.id === mode) || MODE_OPTIONS[0];
    if (meta.only25 && !is25) mode = "omni";
    modeStateMap.set(ui, mode);
    bar.querySelectorAll(".yby-mode-tab").forEach((btn) => {
      const only25 = btn.dataset.only25 === "1";
      btn.hidden = only25 && !is25;
      btn.classList.toggle("is-active", btn.dataset.mode === mode);
    });
    const draftBtn = bar.querySelector(".yby-draft-toggle");
    if (draftBtn) {
      const canDraft = is25 && mode !== "draft_final";
      draftBtn.hidden = !canDraft;
      const on = Boolean($(ui.draft)?.checked);
      draftBtn.classList.toggle("is-on", on);
      draftBtn.textContent = on ? "样片模式 480P ✓" : "样片模式 480P";
    }
    const hint = bar.querySelector(".yby-mode-hint");
    if (hint) hint.textContent = (MODE_OPTIONS.find((m) => m.id === mode) || MODE_OPTIONS[0]).hint;
    const advFold = $(ui.model)?.closest("form")?.querySelector(".yby-advanced-fold");
    if (advFold && mode === "draft_final") advFold.open = true;
    const workbench = $(ui.assetsWrap)?.closest(".yby-assets-workbench");
    const promptField = $(ui.prompt)?.closest("label") || $(ui.promptEditor)?.closest("label");
    const film = promptField?.querySelector(".yby-filmstrip");
    if (workbench) workbench.hidden = mode === "t2v" || mode === "draft_final";
    if (film) film.hidden = mode === "t2v" || mode === "draft_final";
    if (ui.main) {
      syncAssetKindTabs(ui);
    } else {
      const imgBlock = $(ui.imageList)?.closest(".media-asset-block");
      const vidBlock = $(ui.videoList)?.closest(".media-asset-block");
      const audBlock = $(ui.audioList)?.closest(".media-asset-block");
      if (imgBlock) imgBlock.hidden = false;
      if (vidBlock) vidBlock.hidden = mode === "frames";
      if (audBlock) audBlock.hidden = mode === "frames";
    }
  }

  function compactVideoFormLayout(ui) {
    if (!ui?.main) return;
    const form = $(ui.model)?.closest("form");
    const grid = form?.querySelector(".media-form-grid");
    if (!grid || grid.dataset.ybyCompact === "1") return;
    grid.dataset.ybyCompact = "1";
    form.classList.add("yby-compact-video-form");

    const coreRow = el(`<div class="wide yby-core-params-row"></div>`);
    const coreIds = [ui.model, ui.resolution, ui.ratio, ui.duration, ui.audio];
    for (const sel of coreIds) {
      const lbl = $(sel)?.closest("label");
      if (lbl && lbl.parentElement === grid) coreRow.appendChild(lbl);
    }
    const audioInput = $(ui.audio);
    const audioLabel = audioInput?.closest("label");
    const audioSmall = audioLabel?.querySelector(".media-check-row small");
    if (audioLabel && audioInput && audioSmall) {
      audioLabel.title = "默认开启；关闭后通常略省 token";
      const syncAudioText = () => {
        audioSmall.textContent = audioInput.checked ? "开启" : "静音";
      };
      syncAudioText();
      audioInput.addEventListener("change", syncAudioText);
    }
    const modeBar = grid.querySelector(".yby-mode-bar");
    if (modeBar) modeBar.after(coreRow);
    else grid.insertBefore(coreRow, grid.firstChild);

    const metaBox = grid.querySelector(".media-video-model-meta");
    if (metaBox) coreRow.after(metaBox);

    const promptField = $(ui.prompt)?.closest("label") || $(ui.promptEditor)?.closest("label");
    if (promptField && metaBox) metaBox.after(promptField);

    const fold = el(`<details class="wide yby-advanced-fold">
      <summary><span>高级参数</span><small>水印 · 返回尾帧 · 随机种子 · 联网搜索 · 输出格式 · 样片ID</small></summary>
      <div class="yby-advanced-fold-body"></div>
    </details>`);
    const foldBody = fold.querySelector(".yby-advanced-fold-body");
    const extras = $(ui.officialExtras);
    if (extras) foldBody.appendChild(extras);
    const seedLabel = $(ui.seed)?.closest("label");
    const camLabel = $(ui.cameraFixed)?.closest("label");
    if (seedLabel || camLabel) {
      const seedRow = el(`<div class="yby-adv-extra-row"></div>`);
      if (seedLabel) seedRow.appendChild(seedLabel);
      if (camLabel) seedRow.appendChild(camLabel);
      foldBody.appendChild(seedRow);
    }
    const workbench = $(ui.assetsWrap)?.closest(".yby-assets-workbench") || $(ui.assetsWrap);
    if (workbench) workbench.after(fold);
    else grid.appendChild(fold);
  }

  function ensureRightDock(ui) {
    if (!ui?.main) return null;
    const result = $(ui.resultId ? `#${ui.resultId}` : "#mediaVideoResult");
    const mediaPanel = result?.closest('.media-panel[data-media-panel="video"]');
    if (!result || !mediaPanel) return null;
    let dock = mediaPanel.querySelector(".yby-right-dock");
    if (dock) return dock;
    dock = el(`<aside class="yby-right-dock" data-active-tab="result">
      <div class="yby-dock-tabs" role="tablist" aria-label="右侧工作区">
        <button type="button" class="yby-dock-tab is-active" role="tab" aria-selected="true" data-dock-tab="result">当前结果</button>
        <button type="button" class="yby-dock-tab" role="tab" aria-selected="false" data-dock-tab="tasks">近期任务<em class="yby-dock-badge" data-badge="tasks" hidden></em></button>
        <button type="button" class="yby-dock-tab" role="tab" aria-selected="false" data-dock-tab="library">我的素材库</button>
      </div>
      <div class="yby-dock-pane" data-dock-pane="result" role="tabpanel"></div>
      <div class="yby-dock-pane" data-dock-pane="tasks" role="tabpanel" hidden></div>
      <div class="yby-dock-pane" data-dock-pane="library" role="tabpanel" hidden></div>
    </aside>`);
    result.after(dock);
    dock.querySelector('.yby-dock-pane[data-dock-pane="result"]').appendChild(result);
    dock.querySelectorAll(".yby-dock-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.dockTab || "result";
        switchRightDockTab(tab);
        if (tab === "tasks" && typeof state !== "undefined" && state?.user) {
          void loadTaskList(ui);
        } else if (tab === "library" && typeof state !== "undefined" && state?.user) {
          const root = assetLibRoot(ui);
          const hasCards = Boolean(root?.querySelector(".yby-lib-card"));
          if (!hasCards) void loadAssetLibrary(ui, { reloadGroups: true });
        }
      });
    });
    return dock;
  }

  function switchRightDockTab(tabName) {
    const dock = document.querySelector(".yby-right-dock");
    if (!dock) return;
    const next = ["result", "tasks", "library"].includes(tabName) ? tabName : "result";
    dock.dataset.activeTab = next;
    dock.querySelectorAll(".yby-dock-tab").forEach((btn) => {
      const active = btn.dataset.dockTab === next;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    dock.querySelectorAll(".yby-dock-pane").forEach((pane) => {
      pane.hidden = pane.dataset.dockPane !== next;
    });
  }

  function ensureStudioMounts(ui) {
    ensureModeBar(ui);
    compactVideoFormLayout(ui);
    const dock = ensureRightDock(ui);
    const promptField = $(ui.prompt)?.closest("label") || $(ui.promptEditor)?.closest("label");
    if (promptField && promptField.tagName === "LABEL" && promptField.dataset.ybyLabelFix !== "1") {
      promptField.dataset.ybyLabelFix = "1";
      promptField.setAttribute("for", "__yby_no_control__");
      $(ui.promptLabel)?.addEventListener("click", () => {
        const ed = $(ui.promptEditor);
        if (ed && ed.getAttribute("contenteditable") !== "false") ed.focus();
      });
    }
    if (promptField && !promptField.querySelector(".yby-filmstrip")) {
      const film = el(`<div class="yby-filmstrip" hidden>
        <div class="yby-filmstrip-head">
          <strong>已添加素材</strong>
          <div class="yby-filmstrip-actions">
            ${ui.main ? `<button type="button" class="secondary yby-film-open-lib">从素材库选</button>` : ""}
            <button type="button" class="secondary yby-film-upload">本地上传</button>
          </div>
        </div>
        <div class="yby-filmstrip-track" role="list"></div>
        <input type="file" class="yby-film-file" hidden multiple accept="${ACCEPT.image},${ACCEPT.video},${ACCEPT.audio}" />
      </div>`);
      const shell = promptField.querySelector(".media-prompt-shell");
      promptField.insertBefore(film, shell || promptField.firstChild);
      film.querySelector(".yby-film-upload").addEventListener("click", () => film.querySelector(".yby-film-file").click());
      film.querySelector(".yby-film-open-lib")?.addEventListener("click", () => {
        switchRightDockTab("library");
        const dockEl = document.querySelector(".yby-right-dock");
        if (dockEl && window.innerWidth <= 1120) dockEl.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      film.querySelector(".yby-film-file").addEventListener("change", (event) => {
        const files = [...(event.target.files || [])];
        event.target.value = "";
        void addLocalFiles(ui, files);
      });
      ["dragenter", "dragover"].forEach((type) => {
        film.addEventListener(type, (event) => {
          event.preventDefault();
          film.classList.add("is-drop");
        });
      });
      ["dragleave", "drop"].forEach((type) => {
        film.addEventListener(type, (event) => {
          event.preventDefault();
          film.classList.remove("is-drop");
        });
      });
      film.addEventListener("drop", (event) => {
        const files = [...(event.dataTransfer?.files || [])];
        if (files.length) void addLocalFiles(ui, files);
      });
    }
    const shell = $(ui.promptEditor)?.closest(".media-prompt-shell");
    if (shell && !shell.querySelector(".yby-mention-pop")) {
      shell.appendChild(el(`<div class="yby-mention-pop" hidden role="listbox" aria-label="插入素材引用"></div>`));
    }
    if (promptField && !promptField.querySelector(".yby-prompt-helpers")) {
      const helpers = el(`<div class="yby-prompt-helpers"></div>`);
      for (const group of PROMPT_HELPERS) {
        const row = el(`<div class="yby-helper-row"><span>${escapeHtml(group.group)}</span></div>`);
        for (const item of group.items) {
          const label = typeof item === "string" ? item : item.label;
          const text = typeof item === "string" ? item : item.text;
          const btn = el(`<button type="button" class="yby-helper-btn">${escapeHtml(label)}</button>`);
          btn.addEventListener("click", () => insertHelperText(ui, text));
          row.appendChild(btn);
        }
        helpers.appendChild(row);
      }
      const insertBar = $(ui.promptInsert);
      if (ui.main) {
        const fold = el(`<details class="yby-helpers-fold">
          <summary><span>快捷提示词 / 分镜模板</span><small>景别 · 运镜 · 风格配色 · 双/三镜头范本</small></summary>
        </details>`);
        fold.appendChild(helpers);
        if (insertBar) insertBar.after(fold);
        else promptField.appendChild(fold);
      } else {
        if (insertBar) insertBar.after(helpers);
        else promptField.appendChild(helpers);
      }
    }
    if (ui.main) {
      for (const hintSel of [ui.promptHint, ui.referenceHint]) {
        const hintEl = $(hintSel);
        if (hintEl && hintEl.dataset.ybyFolded !== "1" && !hintEl.closest(".yby-hint-fold")) {
          hintEl.dataset.ybyFolded = "1";
          const wrap = el(`<details class="yby-hint-fold"><summary>引用与上传规则说明</summary></details>`);
          hintEl.before(wrap);
          wrap.appendChild(hintEl);
        }
      }
      ensureAssetKindTabs(ui);
    }
    const assets = $(ui.assetsWrap);
    if (assets) {
      let workbench = assets.closest(".yby-assets-workbench");
      if (!workbench) {
        workbench = el(`<div class="wide yby-assets-workbench"></div>`);
        assets.before(workbench);
        workbench.appendChild(assets);
      }
      assets.classList.remove("wide");
      const libHost = (ui.main && dock) ? dock.querySelector('.yby-dock-pane[data-dock-pane="library"]') : workbench;
      const existingLib = libHost?.querySelector(".yby-asset-library") || workbench.querySelector(".yby-asset-library");
      if (!existingLib) {
        const panel = el(`<div class="yby-asset-library">
          <div class="yby-panel-head yby-lib-head">
            <div class="yby-lib-title-wrap">
              <strong>我的素材资产库</strong>
              <span class="yby-lib-scope">当前模型通道</span>
            </div>
            <div class="yby-lib-actions">
              <button type="button" class="secondary yby-lib-new-group">+ 新建分组</button>
              <button type="button" class="secondary yby-lib-new-asset">+ 上传入库</button>
              <button type="button" class="secondary yby-lib-liveness">真人核验</button>
              <button type="button" class="secondary yby-lib-refresh">刷新</button>
            </div>
          </div>
          <p class="yby-panel-hint">素材库按模型/通道独立隔离，不可混用。先入库成为 <code>asset://</code> 长期素材，点击「加入镜头」即可在提示词中用 @ 引用。</p>
          <div class="yby-lib-drawer" hidden></div>
          <div class="yby-lib-toolbar">
            <div class="yby-lib-groups" role="tablist" aria-label="素材分组"></div>
            <div class="yby-lib-statuses" role="tablist" aria-label="素材状态">
              <button type="button" class="yby-lib-pill is-active" data-status="">全部</button>
              <button type="button" class="yby-lib-pill" data-status="Active">可用</button>
              <button type="button" class="yby-lib-pill" data-status="Processing">审核中</button>
              <button type="button" class="yby-lib-pill" data-status="Failed">未通过</button>
            </div>
          </div>
          <div class="yby-lib-grid"><span class="muted">登录后可加载素材库</span></div>
        </div>`);
        (libHost || workbench).appendChild(panel);
        wireAssetLibraryPanel(ui, panel);
      } else if (libHost && existingLib.parentElement !== libHost) {
        libHost.appendChild(existingLib);
      }
    }
    if (ui.main) {
      const result = $(ui.resultId ? `#${ui.resultId}` : "#mediaVideoResult");
      const taskHost = dock ? dock.querySelector('.yby-dock-pane[data-dock-pane="tasks"]') : result?.parentElement;
      const existingTasks = taskHost?.querySelector(".yby-task-list") || document.querySelector(".yby-task-list");
      if (taskHost && !existingTasks) {
        const panel = el(`<div class="yby-task-list">
          <div class="yby-panel-head yby-task-head">
            <div class="yby-task-title-wrap">
              <strong>近期视频任务</strong>
              <span class="yby-task-count"></span>
            </div>
            <button type="button" class="secondary yby-task-refresh">刷新</button>
          </div>
          <div class="yby-task-filters">
            <div class="yby-task-days" role="tablist" aria-label="时间范围">
              <button type="button" class="yby-lib-pill is-active" data-days="0">全部</button>
              <button type="button" class="yby-lib-pill" data-days="1">今天</button>
              <button type="button" class="yby-lib-pill" data-days="7">近7天</button>
              <button type="button" class="yby-lib-pill" data-days="30">近30天</button>
            </div>
            <select class="yby-task-status-filter" aria-label="任务状态">
              <option value="">全部状态</option>
              <option value="active">排队 / 生成中</option>
              <option value="succeeded">已完成</option>
              <option value="failed">失败 / 已取消</option>
            </select>
            <input type="search" class="yby-task-search" placeholder="搜索提示词 / 模型 / 任务 ID…" />
          </div>
          <div class="yby-task-items"><span class="muted">暂无任务</span></div>
        </div>`);
        taskHost.appendChild(panel);
        wireTaskFilterPanel(ui, panel);
      } else if (taskHost && existingTasks && existingTasks.parentElement !== taskHost) {
        taskHost.appendChild(existingTasks);
      }
    }
    const dropRoot = assets;
    if (dropRoot && dropRoot.dataset.studioDrop !== "1") {
      dropRoot.dataset.studioDrop = "1";
      ["dragenter", "dragover"].forEach((type) => {
        dropRoot.addEventListener(type, (event) => {
          if (!event.dataTransfer?.types?.includes("Files")) return;
          event.preventDefault();
          dropRoot.classList.add("is-drop");
        });
      });
      ["dragleave", "drop"].forEach((type) => {
        dropRoot.addEventListener(type, (event) => {
          event.preventDefault();
          dropRoot.classList.remove("is-drop");
        });
      });
      dropRoot.addEventListener("drop", (event) => {
        const files = [...(event.dataTransfer?.files || [])];
        if (files.length) void addLocalFiles(ui, files);
      });
    }
  }

  function insertHelperText(ui, text) {
    const editor = $(ui.promptEditor);
    if (!editor || editor.getAttribute("contenteditable") === "false") return;
    editor.focus();
    try { document.execCommand("insertText", false, text); } catch {
      editor.appendChild(document.createTextNode(text));
    }
    syncMediaPromptField(ui);
  }

  async function addLocalFiles(ui, files) {
    const model = mediaModelById($(ui.model)?.value);
    const limits = mediaAssetLimits(model);
    const counts = {
      image: $(ui.imageList)?.querySelectorAll(".media-image-row").length || 0,
      video: $(ui.videoList)?.querySelectorAll(".media-video-row").length || 0,
      audio: $(ui.audioList)?.querySelectorAll(".media-audio-row").length || 0,
    };
    const maxes = { image: limits.maxImages, video: limits.maxVideos, audio: limits.maxAudios };
    let lastAddedKind = "";
    for (const file of files) {
      const kind = detectFileKind(file);
      if (!kind) {
        setMediaStatus("video", `无法识别「${file.name}」的格式`, "error", ui);
        continue;
      }
      lastAddedKind = kind;
      const list = $(kind === "image" ? ui.imageList : kind === "video" ? ui.videoList : ui.audioList);
      let row = [...(list?.querySelectorAll(`.media-${kind}-row`) || [])].find((item) => !mediaRowHasAnyValue(item, kind));
      if (!row) {
        if (counts[kind] >= maxes[kind]) {
          setMediaStatus("video", `${KIND_LABEL[kind]}已达到上限（${maxes[kind]}）`, "error", ui);
          continue;
        }
        row = kind === "image" ? addVideoImageRow(ui) : addVideoLinkRow(ui, kind);
        counts[kind] += 1;
      }
      ensureRowFilePicker(ui, row, kind);
      const input = row.querySelector(kind === "image" ? ".media-image-file" : kind === "video" ? ".media-video-file" : ".media-audio-file");
      if (input) {
        try {
          const dt = new DataTransfer();
          dt.items.add(file);
          input.files = dt.files;
        } catch {
          // DataTransfer may be unavailable; upload directly and fill the URL.
        }
        const alias = row.querySelector(".media-asset-alias");
        if (alias && !String(alias.value || "").trim()) alias.value = fileStem(file.name);
        const nameEl = row.querySelector(".yby-file-name");
        const picker = row.querySelector(".yby-file-picker");
        if (nameEl) {
          nameEl.textContent = file.name;
          nameEl.classList.add("has-file");
        }
        picker?.classList.add("has-file");
      }
      await handleRowFileChange(ui, row, kind);
    }
    if (ui?.main && lastAddedKind) setActiveAssetKind(ui, lastAddedKind);
  }

  function updateAssetCountBadges(ui) {
    const model = mediaModelById($(ui.model)?.value);
    const limits = mediaAssetLimits(model);
    const entries = [
      [$(ui.imageList), "image", limits.maxImages],
      [$(ui.videoList), "video", limits.maxVideos],
      [$(ui.audioList), "audio", limits.maxAudios],
    ];
    for (const [list, kind, max] of entries) {
      const head = list?.closest(".media-asset-block")?.querySelector(".media-asset-head strong");
      if (!head) continue;
      let badge = head.querySelector(".yby-asset-quota");
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "yby-asset-quota";
        head.appendChild(badge);
      }
      const filled = [...(list?.querySelectorAll(`.media-${kind}-row`) || [])].filter((r) => rowLooksFilled(r, kind)).length;
      badge.textContent = `${filled} / ${max}`;
      badge.classList.toggle("has-items", filled > 0);
    }
    if (ui?.main) syncAssetKindTabs(ui);
  }

  function renderFilmstrip(ui) {
    ensureStudioMounts(ui);
    updateAssetCountBadges(ui);
    const field = $(ui.prompt)?.closest("label") || $(ui.promptEditor)?.closest("label");
    const track = field?.querySelector(".yby-filmstrip-track");
    const film = field?.querySelector(".yby-filmstrip");
    if (!track || !film) return;
    const assets = listedPromptAssets(ui);
    track.innerHTML = "";
    const curMode = modeStateMap.get(ui) || "omni";
    film.hidden = curMode === "t2v" || curMode === "draft_final";
    assets.forEach((asset, idx) => {
      const row = document.querySelector(`[data-asset-uid="${CSS.escape(asset.uid)}"]`);
      const preview = row ? rowPreviewUrl(row, asset.kind) : "";
      const card = el(`<div class="yby-film-card" role="listitem" tabindex="0" data-kind="${escapeHtml(asset.kind)}">
        <span class="yby-film-seq">${idx + 1}</span>
        <button type="button" class="yby-film-del" title="移除此素材" aria-label="移除此素材">×</button>
        <span class="yby-film-thumb"></span>
        <span class="yby-film-index">${escapeHtml(asset.token)}</span>
        <span class="yby-film-name-row">
          <span class="yby-film-name">${escapeHtml(asset.alias || asset.roleLabel || asset.fileLabel || asset.token)}</span>
          <button type="button" class="yby-film-rename" title="修改简称" aria-label="修改简称">✎</button>
        </span>
      </div>`);
      const thumb = card.querySelector(".yby-film-thumb");
      if (asset.kind === "image" && preview) {
        const img = document.createElement("img");
        img.src = preview;
        img.alt = "";
        thumb.appendChild(img);
      } else if (asset.kind === "video" && preview) {
        const vid = document.createElement("video");
        vid.src = preview;
        vid.muted = true;
        vid.playsInline = true;
        vid.preload = "metadata";
        thumb.appendChild(vid);
      } else {
        thumb.textContent = asset.kind === "audio" ? "♪" : asset.kind === "video" ? "▶" : "图";
      }
      card.title = `点击插入 ${asset.chipLabel} 到提示词`;
      card.addEventListener("click", (event) => {
        if (event.target.closest(".yby-film-del, .yby-film-rename")) return;
        insertPromptChip(ui, asset);
      });
      card.querySelector(".yby-film-del").addEventListener("click", (event) => {
        event.stopPropagation();
        const rmBtn = row?.querySelector(".media-asset-remove");
        if (rmBtn) {
          rmBtn.hidden = false;
          rmBtn.click();
        }
      });
      card.querySelector(".yby-film-rename").addEventListener("click", (event) => {
        event.stopPropagation();
        const aliasInput = row?.querySelector(".media-asset-alias");
        if (!aliasInput) return;
        const next = window.prompt(`为 ${asset.token} 设置简称（例如：常何1、门仆）：`, aliasInput.value || "");
        if (next === null) return;
        aliasInput.value = next.trim().slice(0, 40);
        aliasInput.dispatchEvent(new Event("input", { bubbles: true }));
        syncVideoAssetUi(ui);
      });
      track.appendChild(card);
    });
    const addTile = el(`<button type="button" class="yby-film-add-tile" title="选择本地图片、视频或音频（支持多选和拖拽）">
      <span class="yby-film-add-plus">+</span>
      <span class="yby-film-add-label">添加素材</span>
    </button>`);
    addTile.addEventListener("click", () => film.querySelector(".yby-film-file")?.click());
    track.appendChild(addTile);
    if (!assets.length) {
      track.appendChild(el(`<span class="yby-film-empty">可拖入或点「+」多选本地图片、视频、音频，也可从下方素材库一键加入。</span>`));
    }
  }

  function mentionQueryAtCaret(editor) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) return null;
    let node = sel.anchorNode;
    if (node.nodeType !== Node.TEXT_NODE) return null;
    if (node.parentElement?.closest(".media-prompt-chip")) return null;
    const offset = sel.anchorOffset;
    const text = node.nodeValue || "";
    const before = text.slice(0, offset);
    const match = before.match(/(^|[\s\u00a0])@([^\s@]{0,20})$/);
    if (!match) return null;
    return { node, start: offset - match[2].length - 1, end: offset, query: match[2] };
  }

  function closeMention(ui) {
    const pop = $(ui.promptEditor)?.closest(".media-prompt-shell")?.querySelector(".yby-mention-pop");
    if (pop) {
      pop.hidden = true;
      pop.innerHTML = "";
    }
  }

  function renderMention(ui) {
    const editor = $(ui.promptEditor);
    const pop = editor?.closest(".media-prompt-shell")?.querySelector(".yby-mention-pop");
    if (!editor || !pop) return;
    if (editor.getAttribute("contenteditable") === "false") {
      closeMention(ui);
      return;
    }
    const found = mentionQueryAtCaret(editor);
    if (!found) {
      closeMention(ui);
      return;
    }
    const assets = listedPromptAssets(ui);
    const q = found.query.toLowerCase();
    const matched = assets.filter((asset) => (
      !q
      || asset.token.toLowerCase().includes(q)
      || String(asset.alias || "").toLowerCase().includes(q)
      || String(asset.fileLabel || "").toLowerCase().includes(q)
      || KIND_LABEL[asset.kind].includes(q)
    ));
    pop.innerHTML = "";
    if (!matched.length) {
      pop.hidden = true;
      return;
    }
    matched.forEach((asset, index) => {
      const rowEl = document.querySelector(`[data-asset-uid="${CSS.escape(asset.uid)}"]`);
      const preview = rowEl ? rowPreviewUrl(rowEl, asset.kind) : "";
      const item = el(`<button type="button" class="yby-mention-item" role="option" data-index="${index}">
        <span class="yby-mention-thumb"></span>
        <span class="yby-mention-text"><strong>${escapeHtml(asset.chipLabel)}</strong><small>${escapeHtml(asset.token)}${asset.fileLabel ? " · " + escapeHtml(asset.fileLabel) : ""}</small></span>
      </button>`);
      const thumb = item.querySelector(".yby-mention-thumb");
      if (asset.kind === "image" && preview) {
        const img = document.createElement("img");
        img.src = preview;
        img.alt = "";
        thumb.appendChild(img);
      } else {
        thumb.textContent = asset.kind === "audio" ? "♪" : asset.kind === "video" ? "▶" : "图";
      }
      item.addEventListener("mousedown", (event) => {
        event.preventDefault();
        applyMention(ui, found, asset);
      });
      pop.appendChild(item);
    });
    pop.hidden = false;
    pop.dataset.active = "0";
    pop.querySelector(".yby-mention-item")?.classList.add("is-active");
  }

  function applyMention(ui, found, asset) {
    const editor = $(ui.promptEditor);
    if (!editor || !found) return;
    const range = document.createRange();
    range.setStart(found.node, found.start);
    range.setEnd(found.node, found.end);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    range.deleteContents();
    closeMention(ui);
    insertPromptChip(ui, asset);
  }

  function wireMentionEditor(ui) {
    const editor = $(ui.promptEditor);
    if (!editor || editor.dataset.studioMention === "1") return;
    editor.dataset.studioMention = "1";
    editor.addEventListener("click", (event) => {
      if (editor.getAttribute("contenteditable") === "false") return;
      const chip = event.target?.closest?.(".media-prompt-chip");
      if (chip && editor.contains(chip)) {
        const range = document.createRange();
        range.setStartAfter(chip);
        range.collapse(true);
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
        editor.focus();
        return;
      }
      if (document.activeElement !== editor) {
        editor.focus();
        const sel = window.getSelection();
        if (sel && (!sel.rangeCount || !editor.contains(sel.anchorNode))) {
          const range = document.createRange();
          range.selectNodeContents(editor);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    });
    const shellEl = editor.closest(".media-prompt-shell");
    shellEl?.addEventListener("click", (event) => {
      if (editor.getAttribute("contenteditable") === "false") return;
      if (event.target.closest(".yby-mention-pop") || editor.contains(event.target)) return;
      editor.focus();
    });
    editor.addEventListener("input", () => renderMention(ui));
    editor.addEventListener("keyup", (event) => {
      if (["ArrowDown", "ArrowUp", "Enter", "Escape", "Tab"].includes(event.key)) return;
      renderMention(ui);
    });
    editor.addEventListener("keydown", (event) => {
      const pop = editor.closest(".media-prompt-shell")?.querySelector(".yby-mention-pop");
      if (!pop || pop.hidden) return;
      const items = [...pop.querySelectorAll(".yby-mention-item")];
      if (!items.length) return;
      let active = Number(pop.dataset.active || 0);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        active = (active + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
        pop.dataset.active = String(active);
        items.forEach((item, i) => item.classList.toggle("is-active", i === active));
        items[active].scrollIntoView({ block: "nearest" });
      } else if (event.key === "Enter" || event.key === "Tab") {
        const found = mentionQueryAtCaret(editor);
        const assets = listedPromptAssets(ui);
        const query = found?.query?.toLowerCase() || "";
        const matched = assets.filter((asset) => (
          !query
          || asset.token.toLowerCase().includes(query)
          || String(asset.alias || "").toLowerCase().includes(query)
          || String(asset.fileLabel || "").toLowerCase().includes(query)
          || KIND_LABEL[asset.kind].includes(query)
        ));
        const pick = matched[active];
        if (found && pick) {
          event.preventDefault();
          applyMention(ui, found, pick);
        }
      } else if (event.key === "Escape") {
        event.preventDefault();
        closeMention(ui);
      }
    });
    editor.addEventListener("paste", (event) => {
      const text = event.clipboardData?.getData("text/plain") || "";
      if (!/@(图片|视频|音频)\d+/.test(text)) return;
      const assets = listedPromptAssets(ui);
      if (!assets.length) return;
      event.preventDefault();
      const frag = buildPromptFragmentWithChips(ui, text, assets);
      const sel = window.getSelection();
      if (sel && sel.rangeCount && editor.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const last = frag.lastChild;
        range.insertNode(frag);
        if (last) {
          range.setStartAfter(last);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } else {
        editor.appendChild(frag);
      }
      decoratePromptChips(ui);
      syncMediaPromptField(ui);
    });
    document.addEventListener("click", (event) => {
      if (!event.target.closest(".yby-mention-pop") && !editor.contains(event.target)) closeMention(ui);
    });
  }

  function buildPromptFragmentWithChips(ui, rawText, assetsList) {
    const assets = assetsList || listedPromptAssets(ui);
    const byToken = Object.fromEntries(assets.map((a) => [a.token, a]));
    const frag = document.createDocumentFragment();
    const lines = String(rawText || "").replace(/\r\n/g, "\n").split("\n");
    lines.forEach((line, lineIdx) => {
      if (lineIdx > 0) frag.appendChild(document.createElement("br"));
      const re = /@(图片|视频|音频)(\d+)/g;
      let lastIdx = 0;
      let m;
      while ((m = re.exec(line)) !== null) {
        const token = m[0];
        const asset = byToken[token];
        let seg = line.slice(lastIdx, m.index);
        if (!asset) {
          frag.appendChild(document.createTextNode(seg + token));
          lastIdx = m.index + token.length;
          continue;
        }
        let withAlias = false;
        if (asset.alias && seg.endsWith(asset.alias)) {
          seg = seg.slice(0, seg.length - asset.alias.length);
          withAlias = true;
        }
        if (seg) frag.appendChild(document.createTextNode(seg));
        const chip = document.createElement("span");
        chip.className = "media-prompt-chip";
        chip.contentEditable = "false";
        chip.dataset.assetUid = asset.uid;
        chip.dataset.kind = asset.kind;
        if (withAlias) chip.dataset.withAlias = "1";
        chip.textContent = asset.chipLabel;
        frag.appendChild(chip);
        frag.appendChild(document.createTextNode("\u00a0"));
        lastIdx = m.index + token.length;
      }
      if (lastIdx < line.length) frag.appendChild(document.createTextNode(line.slice(lastIdx)));
    });
    return frag;
  }

  function kindFromAssetType(type) {
    const t = String(type || "").toLowerCase();
    if (t === "image") return "image";
    if (t === "video") return "video";
    if (t === "audio") return "audio";
    return "";
  }

  const assetLibStateMap = new WeakMap();
  function getAssetLibState(ui) {
    let st = assetLibStateMap.get(ui);
    if (!st) {
      st = { model: "", groups: [], selectedGroupId: "", selectedStatus: "", drawerMode: "", liveness: null };
      assetLibStateMap.set(ui, st);
    }
    return st;
  }

  function assetLibRoot(ui) {
    if (ui?.main) {
      const docked = document.querySelector(".yby-right-dock .yby-asset-library");
      if (docked) return docked;
    }
    return $(ui.assetsWrap)?.parentElement?.querySelector(".yby-asset-library") || null;
  }

  function assetStatusLabel(status) {
    const s = String(status || "");
    if (s === "Active") return "可用";
    if (s === "Processing") return "审核中";
    if (s === "Failed") return "未通过";
    return s || "未知";
  }

  function assetModelScopeLabel(modelId) {
    const m = mediaModelById(modelId);
    if (m?.provider === "official" || m?.supportsOfficialAssets) return `模型独立库 · ${m.label || modelId}`;
    return "画质增强版素材库";
  }

  function wireAssetLibraryPanel(ui, panel) {
    const st = getAssetLibState(ui);
    panel.querySelector(".yby-lib-refresh")?.addEventListener("click", () => { void loadAssetLibrary(ui, { reloadGroups: true }); });
    panel.querySelector(".yby-lib-new-group")?.addEventListener("click", () => openAssetLibDrawer(ui, st.drawerMode === "group" ? "" : "group"));
    panel.querySelector(".yby-lib-new-asset")?.addEventListener("click", () => openAssetLibDrawer(ui, st.drawerMode === "asset" ? "" : "asset"));
    panel.querySelector(".yby-lib-liveness")?.addEventListener("click", () => openAssetLibDrawer(ui, st.drawerMode === "liveness" ? "" : "liveness"));
    panel.querySelectorAll(".yby-lib-statuses .yby-lib-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        st.selectedStatus = btn.dataset.status || "";
        panel.querySelectorAll(".yby-lib-statuses .yby-lib-pill").forEach((b) => b.classList.toggle("is-active", b === btn));
        void loadAssetLibrary(ui, { reloadGroups: false });
      });
    });
  }

  function renderAssetLibraryGroups(ui) {
    const panel = assetLibRoot(ui);
    const wrap = panel?.querySelector(".yby-lib-groups");
    if (!wrap) return;
    const st = getAssetLibState(ui);
    wrap.innerHTML = "";
    const addTab = (id, label, tag, deletable) => {
      const box = el(`<span class="yby-lib-group-item${st.selectedGroupId === id ? " is-active" : ""}">
        <button type="button" class="yby-lib-pill${st.selectedGroupId === id ? " is-active" : ""}">${escapeHtml(label)}${tag ? ` <em>${escapeHtml(tag)}</em>` : ""}</button>
        ${deletable ? `<button type="button" class="yby-lib-group-del" title="删除此素材组" aria-label="删除此素材组">×</button>` : ""}
      </span>`);
      box.querySelector(".yby-lib-pill").addEventListener("click", () => {
        st.selectedGroupId = id;
        renderAssetLibraryGroups(ui);
        void loadAssetLibrary(ui, { reloadGroups: false });
      });
      box.querySelector(".yby-lib-group-del")?.addEventListener("click", async (event) => {
        event.stopPropagation();
        if (!window.confirm(`确定删除素材组「${label}」及其下素材吗？`)) return;
        const model = String($(ui.model)?.value || "").trim();
        try {
          await request("/api/customer/assets", { method: "POST", body: JSON.stringify({ Action: "DeleteAssetGroup", model, Id: id }) });
          if (st.selectedGroupId === id) st.selectedGroupId = "";
          setMediaStatus("video", `已删除素材组「${label}」`, "success", ui);
          await loadAssetLibrary(ui, { reloadGroups: true });
        } catch (err) {
          setMediaStatus("video", err.message || "删除素材组失败", "error", ui);
        }
      });
      wrap.appendChild(box);
    };
    addTab("", "全部分组", "", false);
    for (const g of st.groups) {
      const isFace = String(g.GroupType || "") === "LivenessFace";
      addTab(String(g.Id), String(g.Name || g.Id), isFace ? "真人" : "", true);
    }
  }

  function openAssetLibDrawer(ui, mode) {
    const panel = assetLibRoot(ui);
    const drawer = panel?.querySelector(".yby-lib-drawer");
    if (!drawer) return;
    const st = getAssetLibState(ui);
    st.drawerMode = mode || "";
    if (!st.drawerMode) {
      drawer.hidden = true;
      drawer.innerHTML = "";
      return;
    }
    const model = String($(ui.model)?.value || "").trim();
    if (!model) {
      setMediaStatus("video", "请先选择视频模型", "error", ui);
      return;
    }
    drawer.hidden = false;
    if (st.drawerMode === "group") {
      drawer.innerHTML = `<div class="yby-lib-form">
        <div class="yby-lib-form-head"><strong>新建 AIGC 素材分组</strong><button type="button" class="secondary yby-lib-close">收起</button></div>
        <div class="yby-lib-form-grid">
          <input type="text" class="yby-grp-name" maxlength="64" placeholder="分组名称（必填，如：古装角色、主角分镜）" />
          <input type="text" class="yby-grp-desc" maxlength="300" placeholder="分组说明（可选）" />
          <button type="button" class="yby-grp-submit">创建分组</button>
        </div>
      </div>`;
      drawer.querySelector(".yby-lib-close").addEventListener("click", () => openAssetLibDrawer(ui, ""));
      drawer.querySelector(".yby-grp-submit").addEventListener("click", async (event) => {
        const btn = event.currentTarget;
        const name = String(drawer.querySelector(".yby-grp-name").value || "").trim();
        const desc = String(drawer.querySelector(".yby-grp-desc").value || "").trim();
        if (!name) return setMediaStatus("video", "请填写分组名称", "error", ui);
        btn.disabled = true;
        try {
          const res = await request("/api/customer/assets", {
            method: "POST",
            body: JSON.stringify({ Action: "CreateAssetGroup", model, Name: name, ...(desc ? { Description: desc } : {}), GroupType: "AIGC" }),
          });
          st.selectedGroupId = String(res?.result?.Id || "");
          openAssetLibDrawer(ui, "");
          setMediaStatus("video", `已创建素材分组「${name}」`, "success", ui);
          await loadAssetLibrary(ui, { reloadGroups: true });
        } catch (err) {
          setMediaStatus("video", err.message || "创建分组失败", "error", ui);
        } finally { btn.disabled = false; }
      });
      return;
    }
    if (st.drawerMode === "asset") {
      const aigcGroups = st.groups.filter((g) => String(g.GroupType || "AIGC") === "AIGC");
      const allGroups = st.groups;
      const opts = allGroups.length
        ? allGroups.map((g) => `<option value="${escapeHtml(g.Id)}"${String(g.Id) === st.selectedGroupId ? " selected" : ""}>${escapeHtml(g.Name || g.Id)}${g.GroupType === "LivenessFace" ? "（真人）" : ""}</option>`).join("")
        : `<option value="__auto__">自动新建「默认素材组」</option>`;
      drawer.innerHTML = `<div class="yby-lib-form">
        <div class="yby-lib-form-head"><strong>上传素材入库（长期复用）</strong><button type="button" class="secondary yby-lib-close">收起</button></div>
        <div class="yby-lib-form-grid yby-lib-asset-grid">
          <select class="yby-ast-group">${opts}</select>
          <select class="yby-ast-type">
            <option value="Image">图片（PNG/JPG/WebP）</option>
            <option value="Video">视频（MP4/MOV）</option>
            <option value="Audio">音频（WAV/MP3）</option>
          </select>
          <input type="text" class="yby-ast-name" maxlength="64" placeholder="素材名称/简称（如：常何1、鱼钥匙）" />
          <input type="file" class="yby-ast-file" accept="${ACCEPT.image},${ACCEPT.video},${ACCEPT.audio}" />
          <input type="url" class="yby-ast-url" placeholder="或直接填公网 https:// 文件地址（选本地文件后将自动上传）" />
          <button type="button" class="yby-ast-submit">提交入库</button>
        </div>
        <p class="yby-panel-hint">提示：${aigcGroups.length ? "上传后将提交平台审核，审核通过（可用）后即可一键加入任意镜头。" : "当前还没有分组，提交时会自动为您创建「默认素材组」。"}</p>
      </div>`;
      drawer.querySelector(".yby-lib-close").addEventListener("click", () => openAssetLibDrawer(ui, ""));
      const fileInput = drawer.querySelector(".yby-ast-file");
      const typeSelect = drawer.querySelector(".yby-ast-type");
      const nameInput = drawer.querySelector(".yby-ast-name");
      const urlInput = drawer.querySelector(".yby-ast-url");
      fileInput.addEventListener("change", () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        const k = detectFileKind(f);
        if (k === "image") typeSelect.value = "Image";
        else if (k === "video") typeSelect.value = "Video";
        else if (k === "audio") typeSelect.value = "Audio";
        if (!nameInput.value.trim()) nameInput.value = fileStem(f.name);
      });
      drawer.querySelector(".yby-ast-submit").addEventListener("click", async (event) => {
        const btn = event.currentTarget;
        let groupId = drawer.querySelector(".yby-ast-group").value;
        const assetType = typeSelect.value;
        const kind = kindFromAssetType(assetType);
        const name = String(nameInput.value || "").trim();
        let url = String(urlInput.value || "").trim();
        const file = fileInput.files?.[0];
        if (!file && !/^https:\/\//i.test(url)) {
          return setMediaStatus("video", "请选择本地文件或填写公网 https:// 地址", "error", ui);
        }
        btn.disabled = true;
        try {
          if (groupId === "__auto__") {
            const gRes = await request("/api/customer/assets", {
              method: "POST",
              body: JSON.stringify({ Action: "CreateAssetGroup", model, Name: "默认素材组", GroupType: "AIGC" }),
            });
            groupId = String(gRes?.result?.Id || "");
            if (!groupId) throw new Error("自动创建默认素材组失败");
          }
          if (file) {
            const up = await uploadLocalMedia(file, kind, (msg) => setMediaStatus("video", msg, "pending", ui));
            url = String(up?.url || "");
          }
          setMediaStatus("video", "正在提交素材入库…", "pending", ui);
          await request("/api/customer/assets", {
            method: "POST",
            body: JSON.stringify({ Action: "CreateAsset", model, GroupId: groupId, AssetType: assetType, URL: url, ...(name ? { Name: name } : {}) }),
          });
          st.selectedGroupId = groupId;
          st.selectedStatus = "";
          openAssetLibDrawer(ui, "");
          setMediaStatus("video", "素材已提交入库，审核通过后即可点击「加入镜头」", "success", ui);
          await loadAssetLibrary(ui, { reloadGroups: true });
        } catch (err) {
          setMediaStatus("video", err.message || "素材入库失败", "error", ui);
        } finally { btn.disabled = false; }
      });
      return;
    }
    if (st.drawerMode === "liveness") {
      const cur = st.liveness;
      drawer.innerHTML = `<div class="yby-lib-form">
        <div class="yby-lib-form-head"><strong>真人活体核验（创建真人素材组）</strong><button type="button" class="secondary yby-lib-close">收起</button></div>
        <div class="yby-lib-form-grid">
          <input type="text" class="yby-live-name" maxlength="64" value="${escapeHtml(cur?.name || "")}" placeholder="真人备注名（可选，如：演员张三，用于区分多人）" />
          <button type="button" class="yby-live-start">${cur?.h5Link ? "重新生成核验链接" : "1. 生成 H5 核验链接"}</button>
        </div>
        ${cur?.h5Link ? `<div class="yby-live-step2">
          <p class="yby-panel-hint">2. 请真人本人在手机或浏览器打开下方 H5 链接完成活体核验（约 30 分钟内有效）：</p>
          <div class="yby-live-link-row">
            <input type="text" readonly value="${escapeHtml(cur.h5Link)}" />
            <a class="button secondary" href="${escapeHtml(cur.h5Link)}" target="_blank" rel="noopener">打开核验</a>
            <button type="button" class="secondary yby-live-copy">复制链接</button>
            <button type="button" class="yby-live-claim">3. 已完成核验，领取分组</button>
          </div>
        </div>` : `<p class="yby-panel-hint">每位真人单独核验一次即可获得专属「真人」素材组，后续可向该组上传该真人照片入库使用。</p>`}
      </div>`;
      drawer.querySelector(".yby-lib-close").addEventListener("click", () => openAssetLibDrawer(ui, ""));
      drawer.querySelector(".yby-live-start").addEventListener("click", async (event) => {
        const btn = event.currentTarget;
        const name = String(drawer.querySelector(".yby-live-name").value || "").trim();
        btn.disabled = true;
        try {
          const cb = /^https:\/\//i.test(window.location.origin) ? `${window.location.origin}/` : "https://www.ybyun.com.cn/";
          const res = await request("/api/customer/assets", {
            method: "POST",
            body: JSON.stringify({ Action: "CreateVisualValidateSession", model, CallbackURL: cb, ...(name ? { Name: name } : {}) }),
          });
          st.liveness = { token: res?.result?.BytedToken || "", h5Link: res?.result?.H5Link || "", name };
          openAssetLibDrawer(ui, "liveness");
          setMediaStatus("video", "已生成真人活体核验链接，完成核验后点击「领取分组」", "success", ui);
        } catch (err) {
          setMediaStatus("video", err.message || "生成核验链接失败", "error", ui);
        } finally { btn.disabled = false; }
      });
      drawer.querySelector(".yby-live-copy")?.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(cur.h5Link); setMediaStatus("video", "已复制 H5 核验链接", "success", ui); }
        catch { window.prompt("复制 H5 核验链接：", cur.h5Link); }
      });
      drawer.querySelector(".yby-live-claim")?.addEventListener("click", async (event) => {
        const btn = event.currentTarget;
        const name = String(drawer.querySelector(".yby-live-name").value || "").trim();
        btn.disabled = true;
        try {
          const res = await request("/api/customer/assets", {
            method: "POST",
            body: JSON.stringify({ Action: "GetVisualValidateResult", model, BytedToken: cur.token, ...(name ? { Name: name } : {}) }),
          });
          st.selectedGroupId = String(res?.result?.GroupId || "");
          st.liveness = null;
          openAssetLibDrawer(ui, "");
          setMediaStatus("video", "真人活体核验已通过，已为您创建真人素材组！", "success", ui);
          await loadAssetLibrary(ui, { reloadGroups: true });
        } catch (err) {
          setMediaStatus("video", err.message || "核验尚未完成，请完成 H5 活体后再试", "error", ui);
        } finally { btn.disabled = false; }
      });
    }
  }

  async function loadAssetLibrary(ui, opts = {}) {
    ensureStudioMounts(ui);
    const root = assetLibRoot(ui);
    const panel = root?.querySelector(".yby-lib-grid");
    if (!root || !panel) return;
    const model = String($(ui.model)?.value || "").trim();
    const st = getAssetLibState(ui);
    const scopeEl = root.querySelector(".yby-lib-scope");
    if (scopeEl) scopeEl.textContent = model ? assetModelScopeLabel(model) : "请先选择模型";
    if (!model) {
      panel.innerHTML = `<span class="muted">请先选择模型</span>`;
      return;
    }
    const modelChanged = st.model !== model;
    if (modelChanged) {
      st.model = model;
      st.selectedGroupId = "";
      st.groups = [];
      st.liveness = null;
      if (st.drawerMode) openAssetLibDrawer(ui, "");
    }
    panel.innerHTML = `<span class="muted">正在加载素材库…</span>`;
    try {
      if (modelChanged || opts.reloadGroups !== false) {
        const grpRes = await request("/api/customer/assets", {
          method: "POST",
          body: JSON.stringify({ Action: "ListAssetGroups", model, PageNumber: 1, PageSize: 100 }),
        });
        st.groups = grpRes?.result?.Items || [];
        if (st.selectedGroupId && !st.groups.some((g) => String(g.Id) === st.selectedGroupId)) {
          st.selectedGroupId = "";
        }
        renderAssetLibraryGroups(ui);
      }
      const filter = {};
      if (st.selectedGroupId) filter.GroupIds = [st.selectedGroupId];
      if (st.selectedStatus) filter.Statuses = [st.selectedStatus];
      const data = await request("/api/customer/assets", {
        method: "POST",
        body: JSON.stringify({ Action: "ListAssets", model, Filter: filter, PageNumber: 1, PageSize: 60 }),
      });
      const items = data?.result?.Items || [];
      if (!items.length) {
        panel.innerHTML = `<span class="muted">${st.groups.length ? "当前筛选下暂无素材，可点击上方「+ 上传入库」添加。" : "当前模型通道还没有素材组，点击「+ 上传入库」或「+ 新建分组」即可创建。"}</span>`;
        return;
      }
      panel.innerHTML = "";
      for (const item of items) {
        const kind = kindFromAssetType(item.AssetType);
        if (!kind) continue;
        const id = String(item.Id || "");
        if (!id) continue;
        const name = String(item.Name || id);
        const status = String(item.Status || "Active");
        const isActive = status === "Active";
        const errMsg = String(item.Error?.Message || "").trim();
        const cover = String(item.URL || item.CoverURL || item.CoverUrl || "");
        const card = el(`<article class="yby-lib-card" data-kind="${kind}" data-status="${escapeHtml(status)}">
          <div class="yby-lib-card-main">
            <span class="yby-lib-thumb">${kind === "audio" ? "♪" : kind === "video" ? "▶" : "图"}</span>
            <div class="yby-lib-meta">
              <div class="yby-lib-meta-top">
                <strong title="${escapeHtml(name)}">${escapeHtml(name)}</strong>
                <span class="yby-lib-badge" data-status="${escapeHtml(status)}">${escapeHtml(assetStatusLabel(status))}</span>
              </div>
              <small title="asset://${escapeHtml(id)}">${escapeHtml(KIND_LABEL[kind])} · asset://${escapeHtml(id)}</small>
              ${errMsg ? `<small class="yby-lib-err" title="${escapeHtml(errMsg)}">${escapeHtml(errMsg)}</small>` : ""}
            </div>
          </div>
          <div class="yby-lib-card-ops">
            <button type="button" class="yby-lib-op-use"${isActive ? "" : " disabled"}>加入镜头</button>
            <button type="button" class="secondary yby-lib-op-copy">复制 ID</button>
            <button type="button" class="yby-task-danger yby-lib-op-del">删除</button>
          </div>
        </article>`);
        if (kind === "image" && /^https:\/\//i.test(cover)) {
          const img = document.createElement("img");
          img.src = cover;
          img.alt = "";
          card.querySelector(".yby-lib-thumb").textContent = "";
          card.querySelector(".yby-lib-thumb").appendChild(img);
        }
        card.querySelector(".yby-lib-op-use")?.addEventListener("click", () => {
          if (!isActive) return;
          addLibraryAsset(ui, { kind, id, name, cover });
        });
        card.querySelector(".yby-lib-op-copy")?.addEventListener("click", async () => {
          const ref = `asset://${id}`;
          try { await navigator.clipboard.writeText(ref); setMediaStatus("video", `已复制 ${ref}`, "success", ui); }
          catch { window.prompt("复制素材 ID：", ref); }
        });
        card.querySelector(".yby-lib-op-del")?.addEventListener("click", async () => {
          if (!window.confirm(`确定删除素材「${name}」吗？`)) return;
          try {
            await request("/api/customer/assets", { method: "POST", body: JSON.stringify({ Action: "DeleteAsset", model, Id: id }) });
            setMediaStatus("video", `已删除素材「${name}」`, "success", ui);
            await loadAssetLibrary(ui, { reloadGroups: false });
          } catch (err) {
            setMediaStatus("video", err.message || "删除素材失败", "error", ui);
          }
        });
        panel.appendChild(card);
      }
      if (!panel.children.length) {
        panel.innerHTML = `<span class="muted">当前模型还没有可引用的图片、视频或音频素材。</span>`;
      }
    } catch (error) {
      panel.innerHTML = `<span class="muted">${escapeHtml(error.message || "素材库暂时无法加载")}</span>`;
    }
  }

  function addLibraryAsset(ui, item) {
    const model = mediaModelById($(ui.model)?.value);
    const limits = mediaAssetLimits(model);
    const maxes = { image: limits.maxImages, video: limits.maxVideos, audio: limits.maxAudios };
    const list = $(item.kind === "image" ? ui.imageList : item.kind === "video" ? ui.videoList : ui.audioList);
    const count = list?.querySelectorAll(`.media-${item.kind}-row`).length || 0;
    let row = [...(list?.querySelectorAll(`.media-${item.kind}-row`) || [])].find((entry) => !mediaRowHasAnyValue(entry, item.kind));
    if (!row) {
      if (count >= maxes[item.kind]) {
        setMediaStatus("video", `${KIND_LABEL[item.kind]}已达到上限`, "error", ui);
        return;
      }
      row = item.kind === "image" ? addVideoImageRow(ui) : addVideoLinkRow(ui, item.kind);
    }
    const urlInput = row.querySelector(item.kind === "image" ? ".media-image-url" : `.media-${item.kind}-url`);
    if (urlInput) urlInput.value = `asset://${item.id}`;
    if (item.cover && /^https:\/\//i.test(item.cover)) row.dataset.previewUrl = item.cover;
    const alias = row.querySelector(".media-asset-alias");
    if (alias && !String(alias.value || "").trim()) alias.value = fileStem(item.name) || item.name;
    if (ui?.main) setActiveAssetKind(ui, item.kind);
    syncVideoAssetUi(ui);
    setMediaStatus("video", `已加入${KIND_LABEL[item.kind]}，可在提示词中用 @ 引用`, "success", ui);
  }

  function taskTime(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  const taskListState = { tasks: [], days: 0, status: "", query: "", timer: null };

  function wireTaskFilterPanel(ui, panel) {
    panel.querySelector(".yby-task-refresh")?.addEventListener("click", () => { void loadTaskList(ui); });
    panel.querySelectorAll(".yby-task-days .yby-lib-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        taskListState.days = Number(btn.dataset.days || 0);
        panel.querySelectorAll(".yby-task-days .yby-lib-pill").forEach((b) => b.classList.toggle("is-active", b === btn));
        renderTaskListItems(ui);
      });
    });
    panel.querySelector(".yby-task-status-filter")?.addEventListener("change", (event) => {
      taskListState.status = String(event.target.value || "");
      renderTaskListItems(ui);
    });
    panel.querySelector(".yby-task-search")?.addEventListener("input", (event) => {
      taskListState.query = String(event.target.value || "").trim().toLowerCase();
      renderTaskListItems(ui);
    });
  }

  function scheduleTaskAutoRefresh(ui) {
    if (taskListState.timer) {
      clearTimeout(taskListState.timer);
      taskListState.timer = null;
    }
    const hasActive = taskListState.tasks.some((t) => {
      const s = String(t.normalizedStatus || t.status || "").toLowerCase();
      return ["queued", "running", "processing", "submitted"].includes(s);
    });
    if (!hasActive) return;
    taskListState.timer = setTimeout(() => {
      if (document.hidden) {
        scheduleTaskAutoRefresh(ui);
        return;
      }
      void loadTaskList(ui);
    }, 10000);
  }

  async function loadTaskList(ui) {
    if (!ui?.main) return;
    ensureStudioMounts(ui);
    const box = document.querySelector(".yby-task-list .yby-task-items");
    if (!box) return;
    try {
      const data = await request("/api/customer/media/tasks?limit=80");
      taskListState.tasks = data?.tasks || [];
      renderTaskListItems(ui);
      scheduleTaskAutoRefresh(ui);
    } catch (error) {
      box.innerHTML = `<span class="muted">${escapeHtml(error.message || "任务列表暂时无法加载")}</span>`;
    }
  }

  function renderTaskListItems(ui) {
    const panel = document.querySelector(".yby-task-list");
    const box = panel?.querySelector(".yby-task-items");
    if (!box) return;
    const nowMs = Date.now();
    const filtered = taskListState.tasks.filter((task) => {
      const st = String(task.normalizedStatus || task.status || "").toLowerCase();
      if (taskListState.status === "active" && !["queued", "running", "processing", "submitted"].includes(st)) return false;
      if (taskListState.status === "succeeded" && !["succeeded", "succeed", "completed"].includes(st)) return false;
      if (taskListState.status === "failed" && !["failed", "expired", "cancelled"].includes(st)) return false;
      if (taskListState.days > 0) {
        const ts = Date.parse(task.createdAt || 0);
        if (!Number.isFinite(ts)) return false;
        if (taskListState.days === 1) {
          const d = new Date(ts);
          const today = new Date();
          if (d.toDateString() !== today.toDateString()) return false;
        } else if (nowMs - ts > taskListState.days * 86400_000) {
          return false;
        }
      }
      if (taskListState.query) {
        const hay = `${task.taskId || ""} ${task.model || ""} ${task.consoleInput?.prompt || ""}`.toLowerCase();
        if (!hay.includes(taskListState.query)) return false;
      }
      return true;
    });
    const countEl = panel?.querySelector(".yby-task-count");
    const activeCnt = taskListState.tasks.filter((t) => ["queued", "running", "processing", "submitted"].includes(String(t.normalizedStatus || t.status || "").toLowerCase())).length;
    if (countEl) {
      countEl.textContent = activeCnt ? `${filtered.length} 条 · ${activeCnt} 进行中（自动刷新）` : `${filtered.length} / ${taskListState.tasks.length} 条`;
    }
    const dockBadge = document.querySelector('.yby-dock-badge[data-badge="tasks"]');
    if (dockBadge) {
      dockBadge.hidden = !taskListState.tasks.length;
      dockBadge.textContent = activeCnt ? `${activeCnt}⏳` : String(taskListState.tasks.length);
      dockBadge.classList.toggle("is-running", activeCnt > 0);
    }
    if (!filtered.length) {
      box.innerHTML = `<span class="muted">${taskListState.tasks.length ? "当前筛选条件下暂无匹配任务" : "暂无近期视频任务"}</span>`;
      return;
    }
    box.innerHTML = "";
    for (const task of filtered) {
        const status = task.normalizedStatus || task.status || "";
        const prompt = String(task.consoleInput?.prompt || "").trim();
        const card = el(`<article class="yby-task-card" data-status="${escapeHtml(status)}">
          <div class="yby-task-preview"></div>
          <div class="yby-task-body">
            <div class="yby-task-top">
              <strong>${escapeHtml(task.model || "视频任务")}</strong>
              <span class="yby-task-status">${escapeHtml(statusLabel(status))}</span>
            </div>
            <p class="yby-task-prompt">${escapeHtml(prompt || (task.isDraft ? "Draft 预览任务" : "（无提示词）"))}</p>
            <p class="yby-task-meta">${escapeHtml(taskTime(task.createdAt) || "")}${task.taskId ? " · " + escapeHtml(task.taskId) : ""}</p>
            <div class="yby-task-actions"></div>
          </div>
        </article>`);
        const preview = card.querySelector(".yby-task-preview");
        if (task.url) {
          const vid = document.createElement("video");
          vid.src = task.url;
          vid.muted = true;
          vid.playsInline = true;
          vid.preload = "metadata";
          vid.controls = false;
          preview.appendChild(vid);
        } else if (task.lastFrameUrl) {
          const img = document.createElement("img");
          img.src = task.lastFrameUrl;
          img.alt = "";
          preview.appendChild(img);
        } else {
          preview.textContent = "…";
        }
        const actions = card.querySelector(".yby-task-actions");
        const addBtn = (label, className, handler) => {
          const btn = el(`<button type="button" class="${className}">${escapeHtml(label)}</button>`);
          btn.addEventListener("click", handler);
          actions.appendChild(btn);
        };
        if (task.url) {
          addBtn("预览", "secondary", () => {
            renderMediaResult("video", { ...task, status: "succeeded" }, ui);
            switchRightDockTab("result");
            $(`#${ui.resultId}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          });
          addBtn("下载", "secondary", () => {
            const a = document.createElement("a");
            a.href = task.url;
            a.target = "_blank";
            a.rel = "noopener";
            a.download = "";
            document.body.appendChild(a);
            a.click();
            a.remove();
          });
        }
        if (task.canUpgradeDraft) {
          addBtn("生成正片 1080P", "", () => prepareDraftFinal(ui, task));
        }
        addBtn("详情", "secondary", () => openTaskDetailModal(ui, task));
        addBtn("回填参数", "secondary", () => refillFromTask(ui, task));
        if (task.canCancel) {
          addBtn("取消", "yby-task-danger", () => { void cancelOrHideTask(ui, task, "cancel"); });
        } else if (task.canDelete) {
          addBtn("删除记录", "yby-task-danger", () => { void cancelOrHideTask(ui, task, "delete"); });
        }
        preview.style.cursor = "pointer";
        preview.title = "点击查看详情与大屏预览";
        preview.addEventListener("click", () => openTaskDetailModal(ui, task));
        box.appendChild(card);
      }
  }

  function formatDurationDiff(startIso, endIso) {
    const a = Date.parse(startIso || 0);
    const b = Date.parse(endIso || 0);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return "—";
    const sec = Math.round((b - a) / 1000);
    return sec < 60 ? `${sec} 秒` : `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`;
  }

  function openTaskDetailModal(ui, task) {
    document.querySelector(".yby-modal-backdrop")?.remove();
    const status = task.normalizedStatus || task.status || "";
    const req = task.arkRequest || {};
    const usage = task.usage || task.arkView?.usage || {};
    const billing = task.billing || {};
    const prompt = String(task.consoleInput?.prompt || "").trim();
    const assets = Array.isArray(task.consoleInput?.assets) ? task.consoleInput.assets : [];
    const tokens = usage.total_tokens || usage.completion_tokens || "";
    const costText = billing.amountCny != null
      ? `¥${Number(billing.amountCny).toFixed(4)}`
      : (billing.costCny != null ? `¥${Number(billing.costCny).toFixed(4)}` : (billing.status || "—"));
    const modal = el(`<div class="yby-modal-backdrop" role="dialog" aria-modal="true" aria-label="任务详情">
      <div class="yby-modal">
        <div class="yby-modal-head">
          <div class="yby-modal-title">
            <strong>${escapeHtml(task.model || "视频任务详情")}</strong>
            <span class="yby-task-status" data-status="${escapeHtml(status)}">${escapeHtml(statusLabel(status))}</span>
            ${task.isDraft ? `<span class="yby-lib-badge" data-status="Processing">Draft 样片</span>` : ""}
          </div>
          <button type="button" class="secondary yby-modal-close" aria-label="关闭">×</button>
        </div>
        <div class="yby-modal-body">
          ${task.url ? `<div class="yby-modal-player"><video src="${escapeHtml(task.url)}" controls playsinline></video></div>` : ""}
          <div class="yby-modal-meta-grid">
            <div><span>任务 ID</span><code>${escapeHtml(task.taskId || "—")}</code></div>
            <div><span>创建时间</span><strong>${escapeHtml(taskTime(task.createdAt) || "—")}</strong></div>
            <div><span>完成 / 耗时</span><strong>${escapeHtml(taskTime(task.finishedAt) || "—")}（${escapeHtml(formatDurationDiff(task.createdAt, task.finishedAt))}）</strong></div>
            <div><span>输出规格</span><strong>${escapeHtml([req.resolution, req.ratio, req.duration != null ? `${req.duration}s` : ""].filter(Boolean).join(" · ") || "默认")}</strong></div>
            <div><span>计费 / Token</span><strong>${escapeHtml(costText)}${tokens ? ` · ${escapeHtml(String(tokens))} tokens` : ""}</strong></div>
            <div><span>声音 / 水印</span><strong>${req.generate_audio === false ? "无声" : "含声音"} · ${req.watermark ? "有水印" : "无水印"}</strong></div>
          </div>
          ${task.error ? `<div class="yby-modal-error"><strong>失败原因：</strong>${escapeHtml(typeof task.error === "string" ? task.error : (task.error.message || JSON.stringify(task.error)))}</div>` : ""}
          <div class="yby-modal-section">
            <strong>提示词</strong>
            <p class="yby-modal-prompt">${escapeHtml(prompt || "（无提示词 / Draft 升级成片）")}</p>
          </div>
          ${assets.length ? `<div class="yby-modal-section">
            <strong>引用素材（${assets.length}）</strong>
            <div class="yby-modal-assets">${assets.map((a, idx) => `<span class="yby-lib-pill">${escapeHtml(`${KIND_LABEL[a.kind] || a.kind}${idx + 1}`)}${a.alias ? ` · ${escapeHtml(a.alias)}` : ""}</span>`).join("")}</div>
          </div>` : ""}
          <details class="yby-modal-json">
            <summary>查看原始任务 JSON</summary>
            <pre>${escapeHtml(JSON.stringify(task, null, 2))}</pre>
          </details>
        </div>
        <div class="yby-modal-foot"></div>
      </div>
    </div>`);
    const close = () => modal.remove();
    modal.querySelector(".yby-modal-close").addEventListener("click", close);
    modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
    const onKey = (e) => { if (e.key === "Escape") { close(); document.removeEventListener("keydown", onKey); } };
    document.addEventListener("keydown", onKey);
    const foot = modal.querySelector(".yby-modal-foot");
    const addOp = (label, cls, fn) => {
      const b = el(`<button type="button" class="${cls}">${escapeHtml(label)}</button>`);
      b.addEventListener("click", fn);
      foot.appendChild(b);
    };
    if (task.canUpgradeDraft) addOp("生成正片 1080P", "yby-btn-primary", () => { close(); prepareDraftFinal(ui, task); });
    if (task.lastFrameUrl) addOp("用尾帧续拍", "secondary", () => { close(); continueFromLastFrame(ui, task.lastFrameUrl); });
    addOp("回填参数", "secondary", () => { close(); refillFromTask(ui, task); });
    if (task.taskId) {
      addOp("复制任务 ID", "secondary", async () => {
        try { await navigator.clipboard.writeText(task.taskId); setMediaStatus("video", `已复制 ${task.taskId}`, "success", ui); }
        catch { window.prompt("复制任务 ID：", task.taskId); }
      });
    }
    if (task.url) {
      addOp("复制视频链接", "secondary", async () => {
        try { await navigator.clipboard.writeText(task.url); setMediaStatus("video", "已复制视频链接", "success", ui); }
        catch { window.prompt("复制视频链接：", task.url); }
      });
      foot.appendChild(el(`<a class="button secondary" href="${escapeHtml(task.url)}" target="_blank" rel="noopener" download>下载视频</a>`));
    }
    document.body.appendChild(modal);
  }

  function prepareDraftFinal(ui, task) {
    if ($(ui.model) && task.model) {
      const select = $(ui.model);
      const match = [...select.options].find((opt) => opt.value === task.model || opt.value.endsWith(task.model));
      if (match) select.value = match.value;
    }
    if ($(ui.draftTaskId)) $(ui.draftTaskId).value = task.taskId;
    if ($(ui.draft)) $(ui.draft).checked = false;
    applyMediaSelectValue($(ui.resolution), "1080p", "1080p");
    updateVideoModelUi(ui);
    setMediaStatus("video", "已填入 Draft 任务并设为 1080p，确认后点击「生成视频」即可生成正片（将按成片计费）", "pending", ui);
    $(ui.submitId ? `#${ui.submitId}` : "#mediaVideoSubmit")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function setPromptText(ui, text) {
    const editor = $(ui.promptEditor);
    if (editor) {
      editor.innerHTML = "";
      const raw = String(text || "");
      if (raw) {
        editor.appendChild(buildPromptFragmentWithChips(ui, raw));
        decoratePromptChips(ui);
      }
      setPromptEditorEmptyState(editor);
    }
    if ($(ui.prompt)) $(ui.prompt).value = text || "";
    syncMediaPromptField(ui);
  }

  function refillFromTask(ui, task) {
    const input = task.consoleInput || {};
    const req = task.arkRequest || {};
    if ($(ui.model) && task.model) {
      const select = $(ui.model);
      const match = [...select.options].find((opt) => opt.value === task.model || opt.value.endsWith(task.model));
      if (match) select.value = match.value;
    }
    if ($(ui.draftTaskId)) $(ui.draftTaskId).value = input.draftTaskId || "";
    updateVideoModelUi(ui);
    const lists = {
      image: $(ui.imageList),
      video: $(ui.videoList),
      audio: $(ui.audioList),
    };
    for (const [kind, list] of Object.entries(lists)) {
      list?.querySelectorAll(`.media-${kind}-row`).forEach((row) => row.remove());
    }
    const assets = Array.isArray(input.assets) ? input.assets : [];
    for (const item of assets) {
      const kind = ["image", "video", "audio"].includes(item.kind) ? item.kind : "";
      if (!kind) continue;
      const row = kind === "image"
        ? addVideoImageRow(ui, { role: item.role, url: item.url || "" })
        : addVideoLinkRow(ui, kind, { url: item.url || "" });
      if (!row) continue;
      if (item.alias) {
        const alias = row.querySelector(".media-asset-alias");
        if (alias) alias.value = item.alias;
      }
      if (item.fileName) {
        const nameEl = row.querySelector(".yby-file-name");
        if (nameEl && item.url) {
          nameEl.textContent = item.fileName;
          nameEl.classList.add("has-file");
        }
      }
    }
    if (!assets.some((item) => item.kind === "image")) addVideoImageRow(ui);
    if (!assets.some((item) => item.kind === "video")) addVideoLinkRow(ui, "video");
    if (!assets.some((item) => item.kind === "audio")) addVideoLinkRow(ui, "audio");
    if (input.mode !== "draft_final") setPromptText(ui, input.prompt || "");
    else setPromptText(ui, "");
    if (req.resolution) applyMediaSelectValue($(ui.resolution), String(req.resolution), String(req.resolution));
    if (req.ratio) applyMediaSelectValue($(ui.ratio), String(req.ratio), String(req.ratio));
    if (req.duration != null && req.duration !== "") applyMediaSelectValue($(ui.duration), String(req.duration), String(req.duration));
    if ($(ui.audio) && typeof req.generate_audio === "boolean") $(ui.audio).checked = req.generate_audio;
    if ($(ui.watermark) && typeof req.watermark === "boolean") $(ui.watermark).checked = req.watermark;
    if ($(ui.draft) && typeof req.draft === "boolean") $(ui.draft).checked = req.draft;
    if ($(ui.seed) && req.seed != null) $(ui.seed).value = req.seed;
    if ($(ui.omniType) && req.omni_reference_task_type) $(ui.omniType).value = req.omni_reference_task_type;
    updateVideoModelUi(ui);
    setMediaStatus("video", "已回填原提示词与素材，请确认后重新提交（将按新任务计费）", "pending", ui);
    $(ui.promptEditor)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function cancelOrHideTask(ui, task, action) {
    const label = action === "cancel" ? "取消该排队中的任务并退回冻结金额" : "在控制台中隐藏这条任务记录";
    if (!window.confirm(`确定要${label}吗？`)) return;
    try {
      await request(`/api/customer/media/tasks/${encodeURIComponent(task.taskId)}`, { method: "DELETE" });
      setMediaStatus("video", action === "cancel" ? "任务已取消，冻结金额已退回" : "已删除控制台记录", "success", ui);
      await loadTaskList(ui);
    } catch (error) {
      setMediaStatus("video", error.message || "操作失败", "error", ui);
    }
  }

  function updateHintCopy(ui) {
    const model = mediaModelById($(ui.model)?.value);
    const limits = mediaAssetLimits(model);
    const official = model?.provider === "official" || model?.supportsOfficialAssets;
    if ($(ui.imageLimit)) {
      setText(ui.imageLimit, [
        `最多 ${limits.maxImages} 张`,
        "格式 PNG/JPG/WebP，可作首尾帧",
        "可上传或填 https / 素材 ID",
      ].join("\n"));
    }
    if ($(ui.videoLimit)) {
      setText(ui.videoLimit, [
        `最多 ${limits.maxVideos} 个，${limits.clipMin}–${limits.clipMax} 秒`,
        "格式 MP4/MOV，每段与合计同限",
        "可上传或填 https / 素材 ID",
      ].join("\n"));
    }
    if ($(ui.audioLimit)) {
      setText(ui.audioLimit, official
        ? [
            `最多 ${limits.maxAudios} 段，${limits.clipMin}–${limits.clipMax} 秒`,
            `格式 WAV/MP3，${limits.audioOnly ? "2.5 支持仅音频" : "2.0 不能只传音频"}`,
            "可上传或填 https / 素材 ID",
          ].join("\n")
        : [
            `最多 ${limits.maxAudios} 段，${limits.clipMin}–${limits.clipMax} 秒`,
            "可上传或填 https / 本通道素材 ID",
            "请勿填写带日期模型的素材",
          ].join("\n"));
    }
    if ($(ui.referenceHint) && official) {
      setText(ui.referenceHint, "可上传本地图片、视频、音频（生成临时 https 链接，约 48 小时有效），或填写公网 https / 本模型素材 ID。Seedance 2.0 / 2.5 可将普通真人公网 https 图片直接作为参考图。请勿填写画质增强版素材库中的 asset://。首帧与尾帧可同时添加，但不能与参考图、参考视频或参考音频混用；混用会被拒绝且不扣费。");
    } else if ($(ui.referenceHint)) {
      setText(ui.referenceHint, "可上传本地图片（以及可公开访问的视频/音频链接），或填写公网 https / asset://。网页直传不接受未核验真人照；画质增强版的真人素材请使用本通道素材库中已核验的素材 ID。请勿将带日期模型的素材用于画质增强版。");
    }
  }

  // ---- wrap existing functions (do not replace prompt-ref serialization) ----
  const origBuild = buildConsoleVideoPayload;
  buildConsoleVideoPayload = async function wrappedBuildConsoleVideoPayload(ui, requestId) {
    const payload = await origBuild(ui, requestId);
    const draftTaskId = String($(ui.draftTaskId)?.value || "").trim();
    payload.ui_mode = draftTaskId ? "draft_final" : (payload.omni_reference_task_type || "omni");
    payload.ui_assets = collectUiAssets(ui);
    return payload;
  };

  const origAddImage = addVideoImageRow;
  addVideoImageRow = function wrappedAddVideoImageRow(ui, preset) {
    const row = origAddImage(ui, preset);
    if (row) {
      applyAssetRowPlaceholders(row, "image");
      ensureRowFilePicker(ui, row, "image");
    }
    if (preset?.alias && row) {
      const alias = row.querySelector(".media-asset-alias");
      if (alias && !alias.value) alias.value = preset.alias;
    }
    return row;
  };

  const origAddLink = addVideoLinkRow;
  addVideoLinkRow = function wrappedAddVideoLinkRow(ui, kind, preset) {
    const row = origAddLink(ui, kind, preset);
    if (row) {
      applyAssetRowPlaceholders(row, kind);
      ensureRowFilePicker(ui, row, kind);
    }
    if (preset?.alias && row) {
      const alias = row.querySelector(".media-asset-alias");
      if (alias && !alias.value) alias.value = preset.alias;
    }
    return row;
  };

  const origSync = syncVideoAssetUi;
  function rowLooksFilled(row, kind) {
    if (typeof mediaRowHasAnyValue === "function" && mediaRowHasAnyValue(row, kind)) return true;
    const fileSel = kind === "image" ? ".media-image-file" : kind === "video" ? ".media-video-file" : ".media-audio-file";
    return Boolean(row.querySelector(fileSel)?.files?.[0]);
  }

  function syncEmptyRowRemoveButtons(ui) {
    for (const kind of ["image", "video", "audio"]) {
      const list = $(kind === "image" ? ui.imageList : kind === "video" ? ui.videoList : ui.audioList);
      const rows = [...(list?.querySelectorAll(`.media-${kind}-row`) || [])];
      rows.forEach((row) => {
        const btn = row.querySelector(".media-asset-remove");
        if (!btn) return;
        const hide = rows.length === 1 && !rowLooksFilled(row, kind);
        btn.hidden = hide;
      });
    }
  }

  function decoratePromptChips(ui) {
    const editor = $(ui.promptEditor);
    if (!editor) return;
    const assets = listedPromptAssets(ui);
    const byUid = Object.fromEntries(assets.map((a) => [a.uid, a]));
    editor.querySelectorAll(".media-prompt-chip").forEach((chip) => {
      const uid = chip.dataset.assetUid || "";
      const asset = byUid[uid];
      if (!asset) {
        chip.classList.add("is-missing");
        return;
      }
      chip.classList.remove("is-missing");
      const row = document.querySelector(`[data-asset-uid="${CSS.escape(uid)}"]`);
      const preview = row ? rowPreviewUrl(row, asset.kind) : "";
      const label = asset.alias || asset.token.replace(/^@/, "");
      const sub = asset.alias ? asset.token.replace(/^@/, "") : "";
      const sig = `${asset.kind}|${preview}|${label}|${sub}`;
      if (chip.dataset.chipSig === sig) return;
      chip.dataset.chipSig = sig;
      chip.classList.add("has-thumb");
      chip.title = asset.alias ? `${asset.alias}${asset.token}（点击或退格可删除）` : asset.token;
      chip.innerHTML = "";
      const thumb = document.createElement("span");
      thumb.className = "yby-chip-thumb";
      if (asset.kind === "image" && preview) {
        const img = document.createElement("img");
        img.src = preview;
        img.alt = "";
        thumb.appendChild(img);
      } else {
        thumb.textContent = asset.kind === "audio" ? "♪" : asset.kind === "video" ? "▶" : "图";
      }
      const txt = document.createElement("span");
      txt.className = "yby-chip-label";
      txt.textContent = label;
      chip.appendChild(thumb);
      chip.appendChild(txt);
      if (sub) {
        const badge = document.createElement("span");
        badge.className = "yby-chip-idx";
        badge.textContent = sub;
        chip.appendChild(badge);
      }
    });
  }

  const origInsertChip = insertPromptChip;
  insertPromptChip = function wrappedInsertPromptChip(ui, asset) {
    const res = origInsertChip(ui, asset);
    decoratePromptChips(ui);
    return res;
  };

  syncVideoAssetUi = function wrappedSyncVideoAssetUi(ui) {
    origSync(ui);
    updateHintCopy(ui);
    syncEmptyRowRemoveButtons(ui);
    renderFilmstrip(ui);
    decoratePromptChips(ui);
  };

  const origUpdate = updateVideoModelUi;
  updateVideoModelUi = function wrappedUpdateVideoModelUi(ui) {
    const prev = $(ui.model)?.dataset.currentModelId || "";
    origUpdate(ui);
    updateHintCopy(ui);
    syncEmptyRowRemoveButtons(ui);
    renderFilmstrip(ui);
    decoratePromptChips(ui);
    syncModeBarState(ui);
    wireMentionEditor(ui);
    const next = $(ui.model)?.dataset.currentModelId || $(ui.model)?.value || "";
    if (next && next !== prev) void loadAssetLibrary(ui);
  };

  function continueFromLastFrame(ui, frameUrl) {
    if (!frameUrl) return;
    applyVideoMode(ui, "frames", { userAction: true });
    const list = $(ui.imageList);
    list?.querySelectorAll(".media-image-row").forEach((r) => r.remove());
    const row = addVideoImageRow(ui, { role: "first_frame", url: frameUrl, alias: "上一镜尾帧" });
    if (row) row.dataset.previewUrl = frameUrl;
    syncVideoAssetUi(ui);
    setMediaStatus("video", "已将上一镜尾帧填入首帧，写好下一镜提示词即可续拍", "success", ui);
    $(ui.promptEditor)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function enhanceResultActions(ui, payload) {
    const box = $(ui?.resultId ? `#${ui.resultId}` : "#mediaVideoResult");
    if (!box) return;
    box.querySelector(".yby-result-quickbar")?.remove();
    const url = String(payload?.url || payload?.result?.[0]?.url || "").trim();
    const lastFrame = String(payload?.lastFrameUrl || payload?.last_frame_url || "").trim();
    const taskId = String(payload?.taskId || payload?.id || "").trim();
    const isDraft = Boolean(payload?.canUpgradeDraft || payload?.isDraft || payload?.arkRequest?.draft);
    if (!url && !lastFrame && !isDraft) return;
    const bar = el(`<div class="yby-result-quickbar"></div>`);
    const mk = (label, cls, fn) => {
      const b = el(`<button type="button" class="${cls}">${escapeHtml(label)}</button>`);
      b.addEventListener("click", fn);
      bar.appendChild(b);
    };
    if (isDraft && taskId) {
      mk("生成正片 1080P", "yby-btn-primary", () => prepareDraftFinal(ui, { taskId, model: payload?.model }));
      mk("样片修改 480P", "secondary", () => {
        if (payload?.consoleInput) refillFromTask(ui, payload);
        if ($(ui.draftTaskId)) $(ui.draftTaskId).value = "";
        if ($(ui.draft)) $(ui.draft).checked = true;
        applyMediaSelectValue($(ui.resolution), "480p", "480p");
        modeStateMap.set(ui, "omni");
        updateVideoModelUi(ui);
        setMediaStatus("video", "已切回 480P 样片修改模式，调整提示词或素材后即可重新出样", "pending", ui);
        $(ui.promptEditor)?.focus();
      });
    }
    if (lastFrame) {
      mk("用尾帧续拍", "secondary", () => continueFromLastFrame(ui, lastFrame));
    }
    if (url) {
      mk("复制视频链接", "secondary", async () => {
        try { await navigator.clipboard.writeText(url); setMediaStatus("video", "已复制视频链接", "success", ui); }
        catch { window.prompt("复制视频链接：", url); }
      });
      const openA = el(`<a class="button secondary" href="${escapeHtml(url)}" target="_blank" rel="noopener">新窗口打开</a>`);
      bar.appendChild(openA);
    }
    box.appendChild(bar);
  }

  const origRender = renderMediaResult;
  renderMediaResult = function wrappedRenderMediaResult(kind, payload, ui) {
    origRender(kind, payload, ui);
    if (kind === "video") {
      const target = ui && ui.main === false ? VIDEO_MEDIA_UI[1] : VIDEO_MEDIA_UI[0];
      if ((target?.main ?? true) && (payload?.url || payload?.status)) switchRightDockTab("result");
      enhanceResultActions(target || currentUi(), payload);
      void loadTaskList(currentUi());
      if (target && target !== currentUi()) void loadTaskList(target);
    }
  };

  function enhanceExistingRows(ui) {
    ensureStudioMounts(ui);
    $(ui.imageList)?.querySelectorAll(".media-image-row").forEach((row) => { applyAssetRowPlaceholders(row, "image"); ensureRowFilePicker(ui, row, "image"); });
    $(ui.videoList)?.querySelectorAll(".media-video-row").forEach((row) => { applyAssetRowPlaceholders(row, "video"); ensureRowFilePicker(ui, row, "video"); });
    $(ui.audioList)?.querySelectorAll(".media-audio-row").forEach((row) => { applyAssetRowPlaceholders(row, "audio"); ensureRowFilePicker(ui, row, "audio"); });
    wireMentionEditor(ui);
    syncEmptyRowRemoveButtons(ui);
    renderFilmstrip(ui);
  }

  if (typeof loadMediaConfig === "function") {
    const origLoadMediaConfig = loadMediaConfig;
    loadMediaConfig = async function wrappedLoadMediaConfig(...args) {
      const res = await origLoadMediaConfig.apply(this, args);
      if (typeof state !== "undefined" && state?.user) {
        void loadAssetLibrary(currentUi(), { reloadGroups: true });
        void loadTaskList(currentUi());
      }
      return res;
    };
  }

  function boot() {
    VIDEO_MEDIA_UI.forEach((ui) => enhanceExistingRows(ui));
    if (typeof state !== "undefined" && state?.user) {
      void loadAssetLibrary(currentUi(), { reloadGroups: true });
      void loadTaskList(currentUi());
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
