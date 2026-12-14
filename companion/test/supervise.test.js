const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

for (const code of [1, 0, 98, 99]) {
  test("supervisor handles exit " + code, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-test-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "stub.js"), [
      'const fs = require("node:fs");',
      'fs.appendFileSync("starts", "x");',
      'if (fs.statSync("starts").size === 1) process.exit(' + code + ');'
    ].join("\n"));
    const entry = JSON.stringify(require.resolve("../supervise"));
    const run = spawnSync(process.execPath, ["-e", 'require(' + entry + ').supervise("stub.js")'], {
      cwd: dir, env: { ...process.env, APPDATA: dir }, timeout: 8000, encoding: "utf8"
    });
    assert.equal(run.status, code === 1 ? 0 : code, run.stderr);
    assert.equal(fs.readFileSync(path.join(dir, "starts"), "utf8"), code === 1 ? "xx" : "x");
  });
}
