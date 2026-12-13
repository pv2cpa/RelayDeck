const test = require("node:test");
const assert = require("node:assert/strict");
const { launchDashboard } = require("../launch");
for (const state of ["ready","active","stopped","waiting"]) {
  test("device startup when " + state, async () => {
    const calls = [];
    const launch = launchDashboard("test-device", {
      env: {}, trackChild() {}, log() {},
      adb: async args => { assert.deepEqual(args.slice(0,3), ["-s","test-device","shell"]); return state; },
      run(exe,args,options,done) { calls.push(args.slice(1)); done(null); }
    });
    if (state === "waiting") await assert.rejects(launch, /Waiting/);
    else await launch;
    assert.deepEqual(calls,state === "ready" ? [["--serial","test-device","--guarded","--seconds","0"]] : []);
  });
}
