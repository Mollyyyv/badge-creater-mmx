const http=require("node:http");
const {spawn}=require("node:child_process");
const os=require("node:os"); const path=require("node:path"); const fs=require("node:fs");
(async()=>{
  const PORT=9777;
  const prof=await fs.promises.mkdtemp(path.join(os.tmpdir(),"probe-"));
  const exe=process.env.EDGE_PATH||"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  const child=spawn(exe,["--headless=new","--disable-gpu","--no-first-run","--no-default-browser-check",
    "--allow-file-access-from-files","--use-gl=swiftshader","--enable-unsafe-swiftshader",
    "--window-size=1600,1000","--remote-debugging-port="+PORT,"--user-data-dir="+prof,
    "http://127.0.0.1:8080/index.html"],{stdio:"ignore"});
  const get=u=>new Promise((res,rej)=>http.get(u,r=>{let b="";r.on("data",d=>b+=d);r.on("end",()=>res(b));}).on("error",rej));
  let target=null;
  for(let i=0;i<60&&!target;i++){
    await new Promise(r=>setTimeout(r,250));
    try{ const l=JSON.parse(await get("http://127.0.0.1:"+PORT+"/json/list")); target=l.find(t=>t.type==="page"); }catch(e){}
  }
  if(!target){ console.log("NO TARGET"); child.kill(); process.exit(1); }
  console.log("WSURL:"+target.webSocketDebuggerUrl);
  fs.writeFileSync(".probe-ws.txt", target.webSocketDebuggerUrl, "utf8");
  fs.writeFileSync(".probe-port.txt", String(PORT), "utf8");
  await new Promise(r=>setTimeout(r,6000));
  child.kill();
  process.exit(0);
})();
