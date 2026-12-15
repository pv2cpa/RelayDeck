const {spawn}=require("node:child_process");
const path=require("node:path");
const readline=require("node:readline");
let worker,pending;
function readLimits(){
  if(pending)return pending;
  if(!worker){
    const proc=worker=spawn(process.env.RELAY_PYTHON || "python.exe",
      [path.join(__dirname,"usage-desktop.py"),process.execPath],{windowsHide:true,stdio:["pipe","pipe","pipe"]});
    proc.stderr.resume();
    const fail=()=>{
      if(worker!==proc)return;
      worker=null;
      proc.stdin.destroy();
      proc.finish?.({rows:[],status:"Usage reader unavailable"});
    };
    proc.on("error",fail);
    proc.stdin.on("error",fail);
    proc.on("close",fail);
    proc.failed=fail;
    readline.createInterface({input:proc.stdout}).on("line",line=>{
      try{proc.finish?.(JSON.parse(line))}catch{fail()}
    });
  }
  const proc=worker;
  pending=new Promise(resolve=>{
    const timer=setTimeout(proc.failed,26000);
    proc.finish=result=>{
      clearTimeout(timer);
      proc.finish=null;
      pending=null;
      resolve(result);
    };
    proc.stdin.write("read\n");
  });
  return pending;
}
function stopUsage(){worker?.stdin.end()}
module.exports={readLimits,stopUsage};
