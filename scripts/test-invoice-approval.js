const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const server = fs.readFileSync(path.join(root, "portal", "server.js"), "utf8");
const app = fs.readFileSync(path.join(root, "portal", "public", "app.js"), "utf8");
const html = fs.readFileSync(path.join(root, "portal", "public", "index.html"), "utf8");

function assertContains(source, value, label) {
  if (!source.includes(value)) {
    throw new Error(`${label} missing: ${value}`);
  }
}

assertContains(server, '"approved"', "approved invoice status");
assertContains(server, "approvedAt", "invoice approval timestamp");
assertContains(server, "审批通过发票申请", "invoice approval audit");
assertContains(app, "approve-invoice", "approve invoice button");
assertContains(app, "invoiceStatusLabel", "invoice status label helper");
assertContains(app, 'status: "approved"', "approve invoice request");
assertContains(app, 'invoice.status !== "rejected"', "customer duplicate invoice guard");
assertContains(html, "发票审批", "admin invoice approval title");

console.log("invoice approval checks passed");
