// Isolate desktop browsing from IPC so preview completion can be controlled precisely.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright-core";

const server=await createServer({root:resolve("apps/editor"),configFile:false,mode:"desktop",optimizeDeps:{noDiscovery:true,include:[]},server:{host:"127.0.0.1",port:0,preTransformRequests:false,hmr:false,watch:null}});
await server.listen();
const browser=await chromium.launch({channel:process.env.CHROME_BIN?undefined:"chrome",executablePath:process.env.CHROME_BIN});
try {
  const page=await browser.newPage();
  await page.route("**/store-browser-test",route=>route.fulfill({contentType:"text/html",body:'<!doctype html><div id="host" style="height:600px"></div>'}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/store-browser-test`);
  await page.evaluate(async()=>{
    const {initStoreBrowser}=await import("/src/files/store-browser.ts");
    window.pending=[];window.activePreviews=0;window.peakPreviews=0;window.browsed=[];
    const entry=(id,name,size)=>({id,name,size,kind:"manual",modifiedAt:1,openedAt:1,thumbnail:""});
    const sizes=[20001,30000000,0,20000,undefined,900000];
    const storage={
      async list(){return [];},
      async status(id){
        if(id.endsWith("/child"))return {total:2e12,available:350e6};
        return {total:5e11,available:58e9};
      },
      async browse(id="file:/home",options={}){
        window.browsed.push({id,...options});
        return {id,name:id==="file:/home"?"Home":"Child",parent:id==="file:/home"?null:"file:/home",
          folders:id==="file:/home"?[{id:"file:/home/child",name:"Child",parent:id}]:[],
          files:id==="file:/home"?[entry(id+"/A.txt","A.txt",0),...sizes.map((size,i)=>entry(`${id}/Model${i}.pamatcad`,`Model${i}`,size))]:[entry(id+"/Child.pamatcad","Child model with a very long name that needs truncation",30000000)]};
      },
      thumbnail(id){window.activePreviews++;window.peakPreviews=Math.max(window.peakPreviews,window.activePreviews);return new Promise(resolve=>window.pending.push({id,resolve:preview=>{window.activePreviews--;resolve(preview);}}));},
    };
    window.storeBrowser=initStoreBrowser(document.getElementById("host"),storage,{}, {mode:"home"});
    await window.storeBrowser.refresh();
  });
  await page.getByRole("tab",{name:"Local",exact:true}).click();
  await page.waitForFunction(()=>window.pending.length===2);
  assert.match(await page.locator(".store-status").textContent(),/500 GB total, 58 GB free/);
  assert.equal(await page.locator(".store-warning").count(),0);
  assert.equal(await page.getByText("A.txt",{exact:true}).count(),0,"3D mode hides other files");
  assert.deepEqual(await page.locator('.store-folder-browser > div').evaluateAll(nodes=>nodes.map(node=>node.className)),["recent-documents store-models","store-folders"]);
  const display=async name=>{
    await page.getByRole("button",{name:"Local browser actions",exact:true}).click();
    await page.getByRole("menuitem",{name:"Show...",exact:true}).focus();
    await page.keyboard.press("ArrowRight");
    await page.getByRole("menuitemradio",{name,exact:true}).click();
  };
  await display("All files");
  assert.equal(await page.locator(".recent-document strong").last().textContent(),"A.txt");
  assert.deepEqual(await page.locator('.store-folder-browser > div').evaluateAll(nodes=>nodes.map(node=>node.className)),["recent-documents store-models","store-folders","recent-documents store-other-files"]);
  const path=await page.locator('.store-location').boundingBox(),content=await page.locator('.store-content').boundingBox();
  assert.ok(path.y>=content.y+content.height,"Path stays below browser content");
  assert.equal(await page.getByRole('textbox',{name:'Filter files and folders'}).evaluate(el=>el.tagName),'TEXTAREA');
  await page.getByRole('combobox',{name:'Sort files'}).selectOption('name-desc');
  assert.equal(await page.locator('.store-models strong').first().textContent(),'Model5');
  const sort=page.getByRole('combobox',{name:'Sort files'});
  await sort.selectOption({label:'Largest first'});
  assert.deepEqual(await page.locator('.store-models strong').allTextContents(),['Model1','Model5','Model0','Model3','Model2','Model4']);
  assert.deepEqual(await page.locator('.store-models .recent-size').allTextContents(),['30 MB','900 KB','20 KB','20 KB','0 B']);
  await sort.selectOption({label:'Smallest first'});
  assert.deepEqual(await page.locator('.store-models strong').allTextContents(),['Model2','Model3','Model0','Model5','Model1','Model4']);
  assert.equal(await page.locator('.recent-document strong').last().textContent(),'A.txt');
  assert.equal(await page.locator('[aria-busy="true"]').count(),0,"Navigation does not await thumbnails");
  const stale="data:image/png;base64,c3RhbGU=";
  await page.evaluate(stale=>{for(const job of window.pending.splice(0))job.resolve(stale);},stale);
  assert.equal(await page.locator(`img[src="${stale}"]`).count(),0);
  await display("3D files");
  await page.waitForFunction(()=>window.pending.length===2);
  await page.locator(".store-folder").getByRole("button",{name:"Child",exact:true}).click();
  await page.getByText(/^Child model/).waitFor();
  assert.ok(await page.locator('.store-models .recent-document').evaluate(card=>{
    const name=card.querySelector('strong'),size=card.querySelector('.recent-size'),menu=card.querySelector('.store-more');
    return name.scrollWidth>name.clientWidth&&name.getBoundingClientRect().right<=size.getBoundingClientRect().left
      &&size.getBoundingClientRect().right<=menu.getBoundingClientRect().left&&size.textContent==="30 MB";
  }),"Long filenames truncate before the size and action menu");
  assert.match(await page.locator(".store-status").textContent(),/2 TB total, 350 MB free/);
  assert.equal(await page.locator(".store-location").textContent(),"/home/child");
  assert.equal(await page.locator('[aria-busy="true"]').count(),0);
  await page.evaluate(stale=>{for(const job of window.pending.splice(0))job.resolve(stale);},stale);
  await page.waitForFunction(()=>window.pending.length===1&&window.pending[0].id.endsWith("/Child.pamatcad"));
  assert.equal(await page.locator(`img[src="${stale}"]`).count(),0,"Late previews cannot update a new folder");
  assert.equal(await page.evaluate(()=>window.peakPreviews),2,"Navigation retains a bounded preview queue");
  await page.getByRole("button",{name:"Local browser actions",exact:true}).click();
  assert.equal(await page.getByRole("menuitemcheckbox",{name:"Show hidden files and folders",exact:true}).getAttribute("aria-checked"),"false");
  await page.getByRole("menuitemcheckbox",{name:"Show hidden files and folders",exact:true}).click();
  assert.equal(await page.evaluate(()=>window.browsed.at(-1).showHidden),true);
  await page.evaluate(()=>window.storeBrowser.suspend());
  await page.evaluate(stale=>{for(const job of window.pending.splice(0))job.resolve(stale);},stale);
  assert.equal(await page.evaluate(()=>window.pending.length),0,"Suspending stops queued previews");
  assert.equal(await page.locator(`img[src="${stale}"]`).count(),0);
  await page.evaluate(()=>window.storeBrowser.dispose());
  console.log("Store browser: grouped files/folders, toolbar submenu, bottom path, filtering/sorting, hidden entries and responsive previews passed");
} finally {
  await browser.close();await server.close();
}
