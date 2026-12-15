// 发票模块的纯逻辑 helpers(无副作用、不 import 重依赖,可被 node --test 直接测)。
// 由 portal/server.js 导入。涉及:税号校验、可开票订单筛选、金额求和、单/多订单模型迁移。

export const INVOICE_STATUSES = ["pending", "approved", "issued", "rejected"];

// 统一社会信用代码字符集(GB 32100-2015):0-9 + 字母,排除易混 I/O/S/Z/V
const TAX_NO_CHARSET = "0123456789ABCDEFGHJKLMNPQRTUWXY";

/**
 * 校验税号。个人(kind="personal")抬头税号可空,任意值都接受;
 * 单位(kind="enterprise" 等)必须是 18 位统一社会信用代码(宽松校验:长度 + 字符集,不校验校验位)。
 * @param {string|undefined|null} taxNo
 * @param {string} kind 抬头类型 personal | enterprise
 * @returns {boolean}
 */
export function isValidTaxNo(taxNo, kind) {
  if (kind === "personal") return true;
  const s = String(taxNo || "").trim().toUpperCase();
  if (s.length !== 18) return false;
  for (const ch of s) {
    if (!TAX_NO_CHARSET.includes(ch)) return false;
  }
  return true;
}

/**
 * 订单金额求和(2 位小数,避免浮点误差)。amount 缺失按 0。
 * @param {Array<{amount?:number}>} orders
 * @returns {number}
 */
export function sumOrderAmount(orders) {
  const total = (Array.isArray(orders) ? orders : []).reduce(
    (acc, o) => acc + Number((o && o.amount) || 0),
    0,
  );
  return Math.round(total * 100) / 100;
}

/**
 * 把发票迁到"多订单"模型。纯函数,返回应确保的字段(不原地改)。
 * - 老发票(单 orderId)→ orderIds:[orderId],保留 orderId=首项,向后兼容旧代码。
 * - 新多单发票(orderIds 数组)→ 去空、保留。
 * @param {{orderId?:string|null, orderIds?:string[]}} invoice
 * @returns {{orderIds:string[], orderId:string|null}}
 */
export function migrateInvoice(invoice) {
  const orderIds =
    Array.isArray(invoice.orderIds) && invoice.orderIds.length
      ? invoice.orderIds.filter(Boolean)
      : invoice.orderId
        ? [invoice.orderId]
        : [];
  return { orderIds, orderId: orderIds[0] ?? null };
}

/**
 * 该订单是否已有"非 rejected"的发票记录(防同一订单重复开票;驳回后可重新申请)。
 * @param {{invoices?:Array<{orderIds?:string[], orderId?:string|null, status:string}>}} store
 * @param {string} orderId
 * @returns {boolean}
 */
export function hasOpenInvoice(store, orderId) {
  return (store.invoices || []).some((inv) => {
    const ids =
      Array.isArray(inv.orderIds) && inv.orderIds.length
        ? inv.orderIds
        : inv.orderId
          ? [inv.orderId]
          : [];
    return ids.includes(orderId) && inv.status !== "rejected";
  });
}

/**
 * 按 orderIds 从 store 选出当前用户可开票的订单。任一不过 → 抛 Error(带具体原因)。
 * 校验:选中非空、订单存在、属于该用户、仅限已付款的套餐消费订单、amount>0、无 open invoice。
 * @param {{orders?:Array}} store
 * @param {string} userId
 * @param {string[]} orderIds
 * @returns {Array} 选中的订单对象数组(去重后,保持首次出现顺序)
 */
export function pickInvoiceOrders(store, userId, orderIds) {
  const ids = Array.from(new Set((orderIds || []).filter(Boolean)));
  if (!ids.length) throw new Error("未选择要开票的订单");
  const orders = store.orders || [];
  const picked = [];
  for (const oid of ids) {
    const order = orders.find((o) => o.id === oid);
    if (!order) throw new Error(`订单 ${oid} 不存在`);
    if (order.userId !== userId) throw new Error(`订单 ${oid} 不属于当前用户`);
    if (order.status !== "paid") throw new Error(`订单 ${oid} 未支付,不可开票`);
    if (order.type !== "plan_purchase") throw new Error(`订单 ${oid} 为充值订单不可开票,仅支持已付款的消费订单`);
    if (!(Number(order.amount) > 0)) throw new Error(`订单 ${oid} 金额为 0,不可开票`);
    if (hasOpenInvoice(store, oid)) throw new Error(`订单 ${oid} 已有进行中/已开具的发票申请`);
    picked.push(order);
  }
  return picked;
}
