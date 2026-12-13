const test = require("node:test");
const assert = require("node:assert/strict");
const { dashboardLink } = require("../dashboard-link");

const attachment = { transport: "transport_id:17" };
const timedOut = () => Object.assign(new Error("USB timeout"), { timedOut: true });

test("stalled USB requires two timeouts, exact transport and a cooldown", async () => {
  const calls = [];
  const link = dashboardLink({ adb: async args => {
    calls.push(args);
    if (args[2] === "shell") throw timedOut();
  }, log() {}, port: 8891, now: () => 200000 });
  await link.check("unit", attachment, () => true);
  assert.deepEqual(calls.map(args => args[2]), ["shell", "shell", "reconnect"]);
  assert.deepEqual(calls[2], ["-t", "17", "reconnect"]);
  await assert.rejects(link.check("unit", attachment, () => true), /timeout/);
  assert.equal(calls.length, 4);
  await assert.rejects(link.check("other", { transport: "other" }, () => true), /timeout/);
  assert.equal(calls.length, 5);
});

test("a responsive shell only gets a tunnel repair, a returning heartbeat cancels recovery", async () => {
  for (const result of ["SHELL_READY\r\r\nRelayDeck", "SHELL_READY\n", "late"]) {
    let needed = true;
    const calls = [];
    const link = dashboardLink({ log() {}, port: 8891, adb: async args => {
      calls.push(args[2]);
      if (result === "late") {
        if (calls.length === 2) needed = false;
        throw timedOut();
      }
      return result;
    } });
    await link.check("unit", attachment, () => needed);
    if (result === "late") assert.deepEqual(calls, ["shell", "shell"]);
    else if (result.includes("RelayDeck")) assert.deepEqual(calls, ["shell"]);
    else assert.deepEqual(calls, ["shell", "reverse"]);
  }
});
