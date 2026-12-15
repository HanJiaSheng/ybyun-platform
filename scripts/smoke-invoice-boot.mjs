// 启动冒烟:用临时数据目录(含老格式 invoice)启服务,触发 normalizeStore,验证迁移 + 新字段。
// 运行:node scripts/smoke-invoice-boot.mjs(从仓库根)
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

const TMP = join(process.cwd(), "_smoke_data");
await rm(TMP, { recursive: true, force: true });
await mkdir(TMP, { recursive: true });

const store = {
  meta: { appName: "smoke", smtp: { enabled: false }, payment: {} },
  plans: [],
  users: [
    { id: "u1", email: "a@b.c", role: "user", status: "active", balance: 0, passwordHash: "x", apiKeys: [] },
  ],
  orders: [
    { id: "o1", userId: "u1", status: "paid", amount: 29, planName: "Lite", type: "plan_recharge" },
    { id: "o2", userId: "u1", status: "paid", amount: 99, planName: "Pro", type: "plan_recharge" },
  ],
  invoices: [
    // 老格式:只有 orderId,没有 orderIds
    { id: "inv1", orderId: "o1", userId: "u1", status: "pending", amount: 29, title: "T", email: "a@b.c" },
  ],
  usage: [],
  auditLogs: [],
};
await writeFile(join(TMP, "store.json"), JSON.stringify(store));

const env = {
  ...process.env,
  DATA_DIR: TMP,
  PORT: "3399",
  ADMIN_EMAIL: "admin@local",
  ADMIN_PASSWORD: "x",
};
const child = spawn("node", ["portal/server.js"], { env, cwd: process.cwd() });
child.stdout.on("data", () => {});
child.stderr.on("data", (d) => process.stderr.write(d));

const probe = async () => {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch("http://127.0.0.1:3399/api/public-config");
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};

try {
  const bootOk = await probe();
  const after = JSON.parse(await readFile(join(TMP, "store.json"), "utf8"));
  const inv = after.invoices[0];
  const usr = after.users[0];
  const checks = {
    boot_http200: bootOk,
    invoice_orderIds_isArray_with_o1: Array.isArray(inv.orderIds) && inv.orderIds.includes("o1"),
    invoice_orderId_back_compat: inv.orderId === "o1",
    invoice_orderNames_isArray: Array.isArray(inv.orderNames),
    invoice_consolidated_false: inv.consolidated === false,
    invoice_kind_default: inv.kind === "enterprise",
    user_invoiceTitles_array: Array.isArray(usr.invoiceTitles),
  };
  console.log(checks);
  const allPass = Object.values(checks).every(Boolean);
  console.log(allPass ? "SMOKE PASS" : "SMOKE FAIL");
  process.exitCode = allPass ? 0 : 1;
} finally {
  child.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 400));
  await rm(TMP, { recursive: true, force: true });
}
