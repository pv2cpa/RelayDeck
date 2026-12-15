const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

test("isolated reader handles missing CLIs and reports Cursor remaining percentages", {
  skip: process.platform !== "win32"
}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relaydeck-test-"));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const dir = path.join(root, "RelayDeck", "CursorUsage");
  fs.mkdirSync(dir, {recursive:true});
  fs.writeFileSync(path.join(dir,"limits.json"), JSON.stringify({
    checkedAt: new Date(), reset: new Date(Date.now()+3600000),
    values: {totalPercentUsed:30, autoPercentUsed:100, apiPercentUsed:0}
  }));
  const run = spawnSync(process.execPath, ["-e",
    'const u=require("./usage"); u.readLimits().then(r=>{console.log(JSON.stringify(r));u.stopUsage()})'
  ], {cwd:path.join(__dirname,".."), encoding:"utf8", timeout:30000,
    env:{...process.env, LOCALAPPDATA:root}});
  assert.equal(run.status,0,run.stderr);
  const result = JSON.parse(run.stdout);
  assert.deepEqual(result.rows.map(r=>r.amount),["70%","0%","100%"]);
  assert.match(result.status,/Codex.*Gemini.*unavailable/);
});
