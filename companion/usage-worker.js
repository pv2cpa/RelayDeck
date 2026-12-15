"use strict";
const {spawn,execFile}=require("node:child_process");
const path=require("node:path");
const {promisify}=require("node:util");
const readline=require("node:readline");
const local=process.env.LOCALAPPDATA;
const options={windowsHide:true,timeout:12000};
const clock=new Intl.DateTimeFormat("en-US",{hour:"numeric",minute:"2-digit"});
const day=new Intl.DateTimeFormat("en-US",{weekday:"short"});
function row(provider,period,left,reset){
  if(!Number.isFinite(left)||!Number.isFinite(reset)||reset<=Date.now())return;
  left=Math.min(1,Math.max(0,left));
  const prefix=new Date(reset).toDateString()===new Date().toDateString()?"":day.format(reset)+" ";
  return {provider,period,left,amount:(left>0&&left<.01?"<1":Math.round(left*100))+"%",reset:prefix+clock.format(reset),stale:false};
}
let client;
function codex(){
  if(!client){
    const child=spawn(path.join(local,"Programs","OpenAI","Codex","bin","codex.exe"),["app-server"],
      {windowsHide:true,stdio:["pipe","pipe","ignore"]});
    const state=client={child,id:1};
    const send=msg=>child.stdin.write(JSON.stringify(msg)+"\n");
    state.fail=()=>{
      if(client!==state)return;
      client=null;
      clearTimeout(state.timer);
      state.reject?.(new Error("Codex unavailable"));
      child.kill();
    };
    child.on("error",state.fail);
    child.stdin.on("error",state.fail);
    child.once("close",state.fail);
    readline.createInterface({input:child.stdout}).on("line",line=>{
      let msg;
      try{msg=JSON.parse(line)}catch{return}
      if(client!==state||msg.id!==state.id)return;
      if(msg.error)return state.fail();
      if(msg.id===1){
        send({method:"initialized"});
        state.ready=true;
        state.query();
        return;
      }
      clearTimeout(state.timer);
      const q=msg.result?.rateLimits;
      state.resolve([q?.primary,q?.secondary].map((w,i)=>Number.isFinite(w?.usedPercent)&&
        row("Codex",i?"Weekly":"5 hours",1-w.usedPercent/100,w.resetsAt*1000)).filter(Boolean));
    });
    state.query=()=>send({id:++state.id,method:"account/rateLimits/read",params:{}});
    send({id:1,method:"initialize",params:{clientInfo:{name:"relaydeck",version:"1"}}});
  }
  return new Promise((resolve,reject)=>{
    Object.assign(client,{resolve,reject,timer:setTimeout(client.fail,12000)});
    if(client.ready)client.query();
  });
}
async function gemini(){
  const {stdout}=await promisify(execFile)(path.join(local,"agy","bin","agy.exe"),["usage","--json"],options);
  const buckets=JSON.parse(stdout).command.data.groups.flatMap(g=>g.buckets);
  return ["gemini-5h","gemini-weekly"].map((id,i)=>{
    const b=buckets.find(x=>x.id===id);
    return row("Gemini",i?"Weekly":"5 hours",b?.remaining_fraction,Date.parse(b?.reset_time));
  }).filter(Boolean);
}
const cursorFile=path.join(local,"RelayDeck","CursorUsage","limits.json");
const cursorReader=path.join(__dirname,"..","native","cursor-usage","bin","Release","net8.0-windows","CursorUsage.exe");
let lastAttempt=0;
async function cursor(){
  const read=async()=>JSON.parse(await require("node:fs/promises").readFile(cursorFile,"utf8"));
  let data=await read();
  const now=Date.now();
  if(now-Date.parse(data.checkedAt)>=120000 && now-lastAttempt>=120000){
    lastAttempt=now;
    try{
      await promisify(execFile)(cursorReader,[],{windowsHide:true,timeout:22000});
      data=await read();
    }catch{ /* Keep a visibly stale result through short outages. */ }
  }
  const age=Date.now()-Date.parse(data.checkedAt);
  if(!Number.isFinite(age)||age>600000)return [];
  return [["totalPercentUsed","Overall"],["autoPercentUsed","Cursor Models"],["apiPercentUsed","Other Models"]].flatMap(([key,label])=>{
    const used=data.values?.[key];
    if(!Number.isFinite(used))return [];
    const item=row("Cursor",label,1-used/100,Date.parse(data.reset));
    return item?[{...item,stale:age>150000}]:[];
  });
}
let pending,checked=0,last;
async function refresh(){
  const results=await Promise.allSettled([codex(),gemini(),cursor()]);
  const rows=results.flatMap(r=>r.value||[]);
  const missing=["Codex","Gemini","Cursor"].filter((_,i)=>!results[i].value?.length);
  const status=missing.length?missing.join(" + ")+" unavailable / Tap to retry":rows.some(r=>r.stale)?"Cursor delayed  /  Tap to refresh":"Live limits  /  Tap to refresh";
  checked=Date.now();
  return last={rows,status};
}
function readLimits(){
  if(last&&Date.now()-checked<10000)return Promise.resolve(last);
  return pending??=refresh().finally(()=>{pending=null});
}

const input=readline.createInterface({input:process.stdin});
input.on("line",async line=>{
  if(line==="read")process.stdout.write(JSON.stringify(await readLimits())+"\n");
});
input.on("close",()=>{client?.child.kill();process.exit(0)});
