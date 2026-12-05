import {chromium} from "playwright-core";
import {createRequire} from "node:module";
import {resolve} from "node:path";
import {mkdir,writeFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {cpus} from "node:os";
const require=createRequire(resolve("apps/editor/package.json"));
const {createServer}=await import(require.resolve("vite"));
const server=await createServer({root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),mode:"web",server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error"});
await server.listen();let browser;
try{
  browser=await chromium.launch({channel:process.env.CHROME_BIN?undefined:"chrome",executablePath:process.env.CHROME_BIN,args:["--enable-unsafe-swiftshader"]});
  const page=await browser.newPage();
  await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
  const result=await page.evaluate(async({sdk,scenario})=>{
    const {Core}=await import(sdk),{editorTransport}=await import("/src/runtime/transport.ts");
    const {measureSweeps}=await import(scenario),core=new Core(editorTransport(()=>{}));
    try{return await measureSweeps(core);}finally{core.close();}
  },{sdk:"/@fs/"+resolve("sdk/javascript/src/index.ts"),scenario:"/@fs/"+resolve("tests/support/sweep-timing.ts")});
  for(const c of result.results)console.log(JSON.stringify({name:c.name,summary:c.summary}));
  const path=`reports/performance/${new Date().toISOString().replace(/[:.]/g,"-")}-browser-sweep.json`;
  await mkdir("reports/performance",{recursive:true});
  await writeFile(path,JSON.stringify({runtime:"browser",build:"release WASM",browser:browser.version(),cpu:cpus()[0]?.model,
    revision:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),
    dirty:!!execFileSync("git",["status","--porcelain"],{encoding:"utf8"}).trim(),...result},null,2)+"\n");
  console.log("Performance results:",path);
}finally{await browser?.close();await server.close();}
