const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { EventEmitter } = require("node:events");
const { createPersonalMuse } = require("../personal-muse");

function harness(listen) {
  const writes = [], updates = [];
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  child.stdin.on("data", line => writes.push(JSON.parse(line)));
  const chat = createPersonalMuse(() => child, listen);
  const emit = obj => child.stdout.write(JSON.stringify(obj) + "\n");
  const send = (action, data={}, socket=1) => chat.handle(socket, {action, epoch:7, ...data}, v=>updates.push(v));
  return {chat, writes, updates, emit, send};
}

test("personal Muse requires a paired join, explicit sharing and the current viewer generation", async () => {
  const {chat, writes, updates, emit, send} = harness();
  await send("join");
  emit({kind:"state", connected:true, shared:false, epoch:6});
  await send("insert", {text:"blocked",id:"1",epoch:6});
  emit({kind:"view", epoch:6, frame:"private",rev:1});
  assert.equal(updates.at(-1).phase,"private");
  emit({kind:"state", connected:true, shared:true, epoch:7});
  await send("tap", {x:800,y:20,rev:1});
  await send("tap", {x:799,y:352,rev:1});
  await send("tap", {x:20,y:20,rev:1,epoch:6});
  await send("tap", {x:20,y:20,rev:1}, 2);
  assert.deepEqual(writes,[{action:"join"}]);
  await send("tap", {x:51,y:23,rev:2});
  assert.deepEqual(writes.at(-1),{action:"tap",x:51,y:23,rev:2,epoch:7});
  await send("insert", {text:"hello\r\ntest\tline",id:"123"});
  assert.equal(writes.at(-1).text,"hello  test line");
  await send("ask",{text:"old prompt",id:"1"});
  assert.equal(writes.length,3);
  chat.leave(1);
  assert.equal(chat.status().sharing,false);
  emit({kind:"view",frame:"old",epoch:7,rev:3});
  assert.equal(updates.some(v=>v.frame),false);
  chat.stop();
});

test("only one frame is in flight, leave invalidates late events", async () => {
  const {chat, updates, emit, send, writes} = harness();
  await send("join");
  emit({kind:"state", connected:true, shared:true, epoch:7});
  emit({kind:"view", epoch:7, frame:"first",rev:3});
  emit({kind:"view", epoch:7, frame:"second",rev:4});
  assert.equal(updates.filter(v=>v.frame).length,1);
  await send("ack",{rev:3});
  assert.deepEqual(writes.at(-1),{action:"ack",epoch:7,rev:3});
  emit({kind:"view", epoch:7, frame:"next",rev:5});
  assert.equal(updates.filter(v=>v.frame).length,2);
  await send("leave");
  emit({kind:"view", epoch:7, frame:"late",rev:6});
  assert.equal(updates.filter(v=>v.frame).length,2);
  chat.stop();
});

test("revoking PC sharing aborts dictation and discards its late transcript", async () => {
  let finish, active;
  const {chat, emit, send, updates} = harness((signal, listening) => {
    active = signal; listening();
    return new Promise(resolve=>{finish=resolve;});
  });
  await send("join");
  emit({kind:"state", connected:true, shared:true, epoch:7});
  const job = send("listen");
  assert.equal(updates.at(-1).phase,"listening");
  emit({kind:"state", connected:true, shared:false, epoch:8});
  assert.equal(active.aborted,true);
  finish("late");
  await job;
  assert.equal(updates.at(-1).phase,"private");
  assert.equal(updates.some(v=>v.transcript),false);
  chat.stop();
});
