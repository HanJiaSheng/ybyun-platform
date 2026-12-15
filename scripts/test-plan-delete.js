const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const server = fs.readFileSync(path.join(root, "portal", "server.js"), "utf8");
const app = fs.readFileSync(path.join(root, "portal", "public", "app.js"), "utf8");

function assertContains(source, value, label) {
  if (!source.includes(value)) {
    throw new Error(`${label} missing: ${value}`);
  }
}

assertContains(server, 'pathname.startsWith("/api/plans/") && req.method === "DELETE"', "plan delete route");
assertContains(server, "删除套餐", "plan delete audit");
assertContains(app, "delete-plan", "plan delete button");
assertContains(app, "确定删除这个套餐吗？", "plan delete confirmation");
assertContains(app, 'method: "DELETE"', "plan delete request");

console.log("plan delete checks passed");
