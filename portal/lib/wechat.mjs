// 微信支付 V3 Native 扫码支付的封装 helpers。
// 设计参照 lib/alipay.mjs:集中放支付逻辑,零第三方依赖(Node 20 原生 crypto + fetch)。
// 由 portal/server.js 导入。涉及:V3 签名、Native 下单、主动查单、回调验签+解密。
//
// 文档:
//   Native 下单: https://pay.weixin.qq.com/docs/merchant/apis/native-payment/native-prepay.html
//   签名生成:    https://pay.weixin.qq.com/docs/merchant/development/interface-rules/signature-generation.html
//   证书和回调:  https://pay.weixin.qq.com/docs/merchant/development/interface-rules/certificate-callback-decryption-verification.html

import crypto from "node:crypto";

const HOST = "api.mch.weixin.qq.com";

/**
 * 规范化 PEM 格式私钥(后台粘贴的常是去头尾的纯 base64)。
 */
function normalizePrivateKey(key) {
  if (!key) return "";
  if (key.includes("-----BEGIN")) return key;
  const flat = String(key).replace(/\s+/g, "");
  const lines = flat.match(/.{1,64}/g) || [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----`;
}

function normalizeCert(key) {
  if (!key) return "";
  if (key.includes("-----BEGIN")) return key;
  const flat = String(key).replace(/\s+/g, "");
  const lines = flat.match(/.{1,64}/g) || [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----`;
}

function randomStr(n = 32) {
  return crypto.randomBytes(n).toString("hex").slice(0, n);
}

/**
 * 生成微信支付 V3 的 Authorization 头签名值。
 * 签名串格式: HTTP方法\nURL路径(含query)\n时间戳\n随机串\n请求体(无则空)\n
 * 算法: SHA256withRSA,商户私钥签名,Base64 编码。
 */
function buildAuthorization({ method, urlPath, body, mchId, serialNo, privateKey }) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomStr();
  const bodyStr = body ? JSON.stringify(body) : "";
  const signStr = `${method}\n${urlPath}\n${timestamp}\n${nonce}\n${bodyStr}\n`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signStr);
  const signature = signer.sign(normalizePrivateKey(privateKey), "base64");
  return `WECHATPAY2-SHA256-RSA2048 mchid="${mchId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${serialNo}",signature="${signature}"`;
}

/**
 * Native 扫码下单:调微信 V3 接口,返回二维码链接 code_url。
 * 前端拿到 code_url 后渲染成二维码,用户微信扫码付款。
 *
 * @param {Object} wechat store.meta.payment.wechat(完整配置)
 * @param {Object} param
 * @param {string} param.outTradeNo 商户订单号(平台内部 order.id)
 * @param {string} param.description 订单描述
 * @param {number|string} param.amount 金额,单位元(如 100 或 "0.01")
 * @param {string} [param.notifyUrl] 异步通知地址
 * @returns {Promise<string>} code_url(weixin://wxpay/bizpayurl?pr=xxx)
 * @throws {Error} 配置不全或下单失败
 */
export async function createNativePay(wechat = {}, { outTradeNo, description, amount, notifyUrl } = {}) {
  const appId = String(wechat.appId || "").trim();
  const mchId = String(wechat.mchId || "").trim();
  const apiV3Key = String(wechat.apiV3Key || "").trim();
  const serialNo = String(wechat.serialNo || "").trim();
  const privateKey = wechat.privateKey;
  if (!appId || !mchId || !apiV3Key || !serialNo || !privateKey)
    throw new Error("微信支付配置不完整(缺少 appId/mchId/apiV3Key/serialNo/privateKey)");
  if (!outTradeNo) throw new Error("缺少商户订单号 outTradeNo");
  const fen = Math.round(Number(amount) * 100);
  if (!(fen > 0)) throw new Error("支付金额必须大于 0");

  const urlPath = "/v3/pay/transactions/native";
  const body = {
    appid: appId,
    mchid: mchId,
    description: description || "账户充值",
    out_trade_no: outTradeNo,
    time_expire: undefined, // 不设过期,靠前端轮询超时
    amount: { total: fen, currency: "CNY" },
  };
  if (notifyUrl) body.notify_url = notifyUrl;

  const authorization = buildAuthorization({
    method: "POST", urlPath, body, mchId, serialNo, privateKey,
  });
  const resp = await fetch(`https://${HOST}${urlPath}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: authorization,
    },
    body: JSON.stringify(body),
  });
  const text = await resp.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!resp.ok) {
    const msg = json?.message || json?.raw || `微信下单失败 HTTP ${resp.status}`;
    throw new Error(msg);
  }
  if (!json.code_url) throw new Error("微信下单未返回 code_url");
  return json.code_url;
}

/**
 * 主动查单:用商户订单号查微信支付状态。
 * 用于没有异步回调(HTTP 裸 IP 场景)时的兜底入账:前端轮询调此函数。
 *
 * @returns {Promise<Object|null>} { trade_state, transaction_id, amount:{total} } 或 null(查不到)
 */
export async function queryByOutTradeNo(wechat = {}, outTradeNo) {
  const mchId = String(wechat.mchId || "").trim();
  const serialNo = String(wechat.serialNo || "").trim();
  const privateKey = wechat.privateKey;
  if (!mchId || !serialNo || !privateKey || !outTradeNo) return null;

  const urlPath = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${mchId}`;
  const authorization = buildAuthorization({
    method: "GET", urlPath, body: null, mchId, serialNo, privateKey,
  });
  try {
    const resp = await fetch(`https://${HOST}${urlPath}`, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: authorization },
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

/**
 * AES-256-GCM 解密微信回调/查单返回的加密资源。
 * 微信用 apiV3Key 作 AES key,nonce + associatedData 作 GCM 参数。
 *
 * @param {string} ciphertext Base64 密文
 * @param {string} nonce 32位随机串
 * @param {string} associatedData 附加数据(通常 "transaction")
 * @param {string} apiV3Key 32位 APIv3 密钥
 * @returns {Object} 解密后的 JSON 对象
 */
export function decryptResource(ciphertext, nonce, associatedData, apiV3Key) {
  const key = Buffer.from(apiV3Key, "utf8");
  const authTagLen = 16;
  const data = Buffer.from(ciphertext, "base64");
  const authTag = data.subarray(data.length - authTagLen);
  const encrypted = data.subarray(0, data.length - authTagLen);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "utf8"));
  decipher.setAuthTag(authTag);
  decipher.setAAD(Buffer.from(associatedData || "", "utf8"));
  const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  return JSON.parse(plain);
}

/**
 * 验证微信异步回调签名(用微信支付平台证书公钥)。
 * 微信回调带 Wechatpay-Signature 头,签名串 = 时间戳\n随机串\n原始body\n。
 *
 * @param {Object} wechat store.meta.payment.wechat(含 platformCert)
 * @param {Object} headers 回调请求头(小写键)
 * @param {string} rawBody 原始请求体字符串
 * @returns {boolean} true=验签通过
 */
export function verifyNotifySignature(wechat = {}, headers = {}, rawBody = "") {
  const cert = normalizeCert(wechat.platformCert);
  if (!cert) return false;
  const sig = headers["wechatpay-signature"];
  const timestamp = headers["wechatpay-timestamp"];
  const nonce = headers["wechatpay-nonce"];
  if (!sig || !timestamp || !nonce) return false;
  const signStr = `${timestamp}\n${nonce}\n${rawBody}\n`;
  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(signStr);
  try {
    return verifier.verify(cert, sig, "base64");
  } catch {
    return false;
  }
}
