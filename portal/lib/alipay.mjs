// 支付宝官方直连(电脑网站支付 alipay.trade.page.pay)的封装 helpers。
// 设计参照 lib/invoice.mjs:集中放支付相关逻辑,不塞进 server.js。
// 由 portal/server.js 导入。涉及:SDK 客户端构建、电脑网站支付下单、回调验签。
//
// 密钥模式:普通公钥模式(appId + 应用私钥 + 支付宝公钥,RSA2)。
// 沙箱/正式靠 config.endpoint 切换:
//   正式: https://openapi.alipay.com
//   沙箱: https://openapi-sandbox.dl.alipaydev.com
//
// 文档:
//   pageExecute: https://opendocs.alipay.com/open/028r8t
//   异步通知:    https://opendocs.alipay.com/open/203/105286

import { AlipaySdk } from "alipay-sdk";

/**
 * 从 store.meta.payment.alipay 配置对象,规范化出 SDK 需要的初始化参数。
 * 兼容私钥带/不带 PEM 头、PKCS1/PKCS8(优先 PKCS8,密钥工具默认产出)。
 * @param {Object} alipay store.meta.payment.alipay
 * @returns {Object|null} 缺关键字段返回 null
 */
export function buildAlipayClient(alipay = {}) {
  const appId = String(alipay.appId || "").trim();
  const privateKey = normalizePem(String(alipay.appPrivateKey || "").trim(), "PRIVATE KEY");
  const alipayPublicKey = normalizePem(String(alipay.alipayPublicKey || "").trim(), "PUBLIC KEY");
  if (!appId || !privateKey || !alipayPublicKey) return null;

  const endpoint = (alipay.endpoint || "https://openapi.alipay.com").replace(/\/+$/, "");
  // pageExecute 拼表单 action 用的是 config.gateway(不是 endpoint);沙箱必须显式给 gateway,
  // 否则 SDK 默认走正式网关 https://openapi.alipay.com/gateway.do,沙箱 APPID 在正式环境会报错。
  const gateway = alipay.gateway || `${endpoint}/gateway.do`;
  return new AlipaySdk({
    appId,
    privateKey,
    alipayPublicKey,
    signType: alipay.signType || "RSA2",
    keyType: alipay.keyType || "PKCS8",
    endpoint,
    gateway,
  });
}

/**
 * 把裸 base64 私钥/公钥串补上 PEM 头尾(如果原本没有)。
 * SDK 要求传入 PEM 格式;但后台设置里粘贴的常常是去头尾的纯 base64。
 * @param {string} key 原始密钥串
 * @param {"PRIVATE KEY"|"PUBLIC KEY"} label PEM 标签
 * @returns {string}
 */
function normalizePem(key, label) {
  if (!key) return "";
  if (key.includes("-----BEGIN")) return key; // 已是 PEM 格式
  // 去掉所有换行和空白,按 64 字符折行(PEM 规范)
  const flat = key.replace(/\s+/g, "");
  const lines = flat.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
}

/**
 * 电脑网站支付下单:生成一段自动提交的支付表单 HTML。
 * 前端拿到后写入新窗口的 document,表单会自动 submit 跳到支付宝收银台。
 *
 * @param {Object} alipay store.meta.payment.alipay(完整配置,含密钥)
 * @param {Object} param
 * @param {string} param.outTradeNo 商户订单号(平台内部 order.id)
 * @param {string} param.subject 订单标题(如"盈倍云账户充值")
 * @param {number|string} param.amount 金额,单位元(如 100 或 "0.01")
 * @param {string} [param.notifyUrl] 异步通知地址
 * @param {string} [param.returnUrl] 同步跳转地址
 * @returns {Promise<string>} 表单 HTML 字符串
 * @throws {Error} 配置不全或 SDK 报错
 */
export async function createPagePay(alipay, { outTradeNo, subject, amount, notifyUrl, returnUrl } = {}) {
  const client = buildAlipayClient(alipay);
  if (!client) throw new Error("支付宝配置不完整(缺少 appId/私钥/公钥)");
  if (!outTradeNo) throw new Error("缺少商户订单号 outTradeNo");
  if (!(Number(amount) > 0)) throw new Error("支付金额必须大于 0");

  const bizContent = {
    out_trade_no: outTradeNo,
    product_code: "FAST_INSTANT_TRADE_PAY",
    subject: subject || "账户充值",
    total_amount: formatAmount(amount),
  };

  const opts = { bizContent };
  if (notifyUrl) opts.notifyUrl = notifyUrl;
  if (returnUrl) opts.returnUrl = returnUrl;

  // pageExecute(method, httpMethod, params) — POST 返回自动提交的表单 HTML
  const html = await client.pageExecute("alipay.trade.page.pay", "POST", opts);
  if (!html || typeof html !== "string") throw new Error("支付宝下单未返回表单");
  return html;
}

/**
 * 校验支付宝异步通知签名。验签通过才能信任回调内容。
 * 注意:支付宝回调可能 GET / POST form-urlencoded,本函数只做"给定参数对象"的验签。
 * 参数对象的解析(GET query 或 POST body)由调用方完成,可复用 server.js 的 readEpayParams。
 *
 * @param {Object} alipay store.meta.payment.alipay(含支付宝公钥)
 * @param {Object} params 支付宝回调的全部参数(含 sign、sign_type)
 * @returns {boolean} true=验签通过
 */
export function verifyNotify(alipay, params = {}) {
  const client = buildAlipayClient(alipay);
  if (!client) return false;
  if (!params.sign) return false;
  try {
    // checkNotifySignV2:不做 value decode,适配大多数回调场景(README 推荐)
    return Boolean(client.checkNotifySignV2(params));
  } catch {
    return false;
  }
}

/**
 * 把金额规范化为支付宝要求的字符串格式(最多 2 位小数,单位元)。
 * @param {number|string} amount
 * @returns {string}
 */
function formatAmount(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) throw new Error(`无效的支付金额: ${amount}`);
  return n.toFixed(2);
}
