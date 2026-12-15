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

assertContains(server, 'pathname.startsWith("/api/plans/") && req.method === "PUT"', "plan update route");
assertContains(server, "更新套餐", "plan update audit");
assertContains(app, "edit-plan", "plan edit button");
assertContains(app, "planFormMode", "plan edit mode state");
assertContains(app, "/api/plans/${state.planFormMode.id}", "plan update request");
assertContains(html, 'id="planFormTitle"', "plan form title");
assertContains(html, 'id="planSubmitBtn"', "plan submit button");
assertContains(html, 'id="planCancelEdit"', "plan cancel edit button");

console.log("plan edit checks passed");
