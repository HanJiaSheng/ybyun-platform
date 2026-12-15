(function initYingbeiSupport(global) {
  const faqs = [
    {
      id: "choose-model",
      keywords: ["选择模型", "切换模型", "哪个模型", "模型区别", "模型推荐", "Seedance"],
      answer: "进入“视频生成”后可选择带日期型号 doubao-seedance-2-0-260128、doubao-seedance-2-5-260628，以及画质增强版 doubao-seedance-2.0-adv / 2.5-adv。旧版 doubao-seedance-2.0 以及 Fast / Mini 型号暂时不可用。默认仍使用 2.0 画质增强版，提交前请查看页面价格、时长和分辨率。",
    },
    {
      id: "upload-files",
      keywords: ["上传文件", "参考图", "文件格式", "支持什么素材", "上传不了"],
      answer: "网页视频制作支持 PNG、JPG/JPEG 和 WebP 参考图，单个文件不超过 10MB。网页直传不接受未核验真人照；画质增强版请先通过 API 完成真人核验（LivenessFace）后再引用——同一账号可为多位真人分别核验，每位各一组，组内须为同一个人脸。通过 API 调用 doubao-seedance-2-0-260128 或 doubao-seedance-2-5-260628 时，普通真人公网图片 URL 可直接作为参考图，无需先走素材库或真人核验。上传失败时请检查格式、大小和页面提示。",
    },
    {
      id: "recharge",
      keywords: ["充值", "购买套餐", "余额不足", "怎么买", "付款"],
      answer: "请进入“余额充值”，选择充值金额或可用套餐并按页面提示完成支付。若支付成功后长时间未到账，可以联系人工客服并提供订单时间。",
    },
    {
      id: "usage",
      keywords: ["用量", "扣费", "余额", "token", "消费记录"],
      answer: "进入“余额充值”或“账户中心”可查看余额、近 7 日消费趋势和用量明细；视频任务的模型、状态和结算结果会保留在任务记录中。",
    },
    {
      id: "models",
      keywords: ["支持模型", "有哪些模型", "模型列表", "模型id"],
      answer: "当前开放 4 个 Seedance 视频模型：2 个带日期型号（doubao-seedance-2-0-260128、doubao-seedance-2-5-260628）和 2 个画质增强版（2.0-adv、2.5-adv）。旧版 doubao-seedance-2.0 以及 Fast / Mini 型号暂时不可用。",
    },
    {
      id: "api-key",
      keywords: ["api key", "apikey", "密钥", "接口地址", "base url"],
      answer: "进入“账户中心 → API 密钥”即可创建密钥。密钥只会完整展示一次，请立即保存；Seedance API Base URL 为 https://www.ybyun.com.cn/api/v3。",
    },
    {
      id: "model-error",
      keywords: ["视频失败", "没有结果", "调用失败", "生成中断", "报错", "任务超时"],
      answer: "请确认额度充足，并检查提示词、参考素材、分辨率、比例和时长。持续失败时请联系人工客服，并提供模型名称、任务 ID、发生时间和页面提示。",
    },
    {
      id: "download-result",
      keywords: ["下载视频", "查看视频", "生成结果", "任务结果", "保存视频"],
      answer: "任务完成后可在视频任务记录中打开结果，预览或保存生成视频。任务仍在处理中时请稍后刷新，不要重复提交。",
    },
    {
      id: "human-support",
      keywords: ["人工客服", "转人工", "提交工单", "没人解决", "无法解决"],
      answer: "你可以点击下方“联系人工客服”填写具体情况，我们会保留必要的对话摘要，帮助客服人员定位问题。",
      handoff: true,
    },
  ];

  const quickQuestions = [
    "如何选择 Seedance 模型？",
    "网页端支持上传哪些参考素材？",
    "如何充值和购买套餐？",
    "视频生成失败怎么办？",
  ];

  function normalize(value) {
    return String(value || "").toLowerCase().replace(/[\s，。？！、,.?!:：；;]/g, "");
  }

  function resolve(query, knowledgeEntries = faqs) {
    const normalized = normalize(query);
    const entries = Array.isArray(knowledgeEntries) && knowledgeEntries.length ? knowledgeEntries : faqs;
    let best = null;
    let bestScore = 0;
    for (const faq of entries) {
      const terms = [faq.question, ...(faq.keywords || [])].filter(Boolean);
      const score = terms.reduce((total, keyword) => (
        normalized.includes(normalize(keyword)) || (normalized.length >= 2 && normalize(keyword).includes(normalized))
          ? total + normalize(keyword).length
          : total
      ), 0);
      if (score > bestScore) {
        best = faq;
        bestScore = score;
      }
    }
    if (best) return { ...best, source: "faq" };
    return {
      id: "fallback",
      source: "fallback",
      handoff: true,
      answer: "暂时没有找到与这个问题完全匹配的标准答案。你可以换一种说法，或联系人工客服进一步处理。",
    };
  }

  function isAccountQuery(value) {
    const query = normalize(value);
    return /我的?(api(key)?|apikey|密钥)|我有几个(api)?key|密钥(数量|状态)|我的?(发票|开票)|发票(申请)?状态|我的?(订单|购买记录|充值记录)|订单状态|最近(购买|订单)|我的?(用量|消耗|调用记录)|用了多少(token|额度)|调用(次数|记录)|最近使用|我的?(余额|套餐余量|token|额度)|还剩多少(token|额度)|剩余(token|额度)|余额还有多少|我的?(账户|账号|个人)(信息|资料|情况)?|查询(我的)?(账户|账号)|账号是什么/i.test(query);
  }

  global.YbySupport = Object.freeze({
    name: "盈倍云智能客服",
    mode: "faq",
    version: "seedance-20261120-docs-sync",
    faqs: Object.freeze(faqs),
    quickQuestions: Object.freeze(quickQuestions),
    isAccountQuery,
    resolve,
  });
})(window);
