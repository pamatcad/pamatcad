import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export async function testPersistence(browser,url) {
  const page=await browser.newPage({viewport:{width:1280,height:840},acceptDownloads:true});
  page.on("pageerror",error=>console.error(error));
  try {
    await page.goto(url);await page.waitForFunction(()=>document.getElementById("loading-screen").hidden);
    assert.equal(await page.locator(".menubar #runtime").count(),0);
    await page.addScriptTag({path:"tests/editor/persistence.js"});
    const download=page.waitForEvent("download",{timeout:60000});
    const [result,file]=await Promise.all([page.evaluate(()=>testPersistenceEditor()),download]);
    assert.ok(file.suggestedFilename().endsWith(".pamatcad"));assert.equal(await file.failure(),null);
    await page.reload();await page.waitForFunction(()=>document.getElementById("loading-screen").hidden);
    await page.getByRole("button",{name:"Home",exact:true}).click();
    await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Autosave$/}).click();
    const card=page.locator(`[data-file-id="${result.recovery}"]`);
    const preview=await card.locator(".recent-preview img").evaluate(async image=>{
      await image.decode();
      const canvas=document.createElement("canvas");
      canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
      const ctx=canvas.getContext("2d");ctx.drawImage(image,0,0);
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      const {width,height}=canvas;
      let left=width,right=0,top=height,bottom=0;
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        if(!pixels[4*(y*width+x)+3])continue;
        left=Math.min(left,x);right=Math.max(right,x);
        top=Math.min(top,y);bottom=Math.max(bottom,y);
      }
      const coverage=Math.max((right-left+1)/width,(bottom-top+1)/height);
      return {image:[width,height,pixels[3],pixels.some((v,i)=>i%4===3&&v===255)],coverage};
    });
    assert.deepEqual(preview.image,[512,384,0,true],"Saved thumbnail has visible geometry and a transparent background");
    assert.ok(Math.abs(preview.coverage-0.9)<0.01,"Projected geometry fills 90% of the limiting dimension");
    await card.locator(".recent-open").click();
    await page.waitForFunction(()=>document.getElementById("document-home-panel").hidden&&!document.getElementById("js").disabled);
    if (!await page.locator("#js").isVisible()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`return (await (await scene.bodies.get(${JSON.stringify(result.body)})).properties()).volume.value`);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(expected=>Math.abs(Number(document.querySelector("#console-output > :last-child")?.textContent)-expected)<1e-6,result.expectedVolume);
    const activeTab=()=>page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
    const tabCount=()=>page.locator('#document-tabs [role="tab"]').count();
    const recoveryTab=await activeTab(),recoveryTabs=await tabCount();
    await page.getByRole("button",{name:"Home",exact:true}).click();
    await card.locator(".recent-open").click();
    await page.locator("#document-home-panel").waitFor({state:"hidden"});
    assert.equal(await activeTab(),recoveryTab);
    assert.equal(await tabCount(),recoveryTabs);
    await page.addScriptTag({path:"tests/editor/persistence.js"});
    const stored=()=>page.evaluate(async id=>{const record=await persistenceStoredFile(id);return {modifiedAt:record.modifiedAt,bytes:Array.from(new Uint8Array(await record.file.arrayBuffer()))};},result.recovery);
    const run=async source=>{
      await page.locator("#js").fill(source);await page.locator("#js").press("Enter");
      await page.waitForFunction(()=>!document.getElementById("js").disabled);
    };
    const flush=async()=>{
      await page.getByRole("button",{name:"Home",exact:true}).click();
      await page.locator("#document-home-panel").waitFor({state:"visible"});
      await page.getByRole("button",{name:"Back to editor",exact:true}).click();
    };
    const before=await stored();
    await run(`const profile=await (await scene.sketches.get(${JSON.stringify(result.sketch)})).regions.only();await core.solid.extrude(profile,{length1:2,mode:"newBody"},{preview:true});await scene.discardPreview();try{await core.solid.extrude(profile,{length1:"unknownLength"});throw new Error("Expected failure");}catch(error){if(error.message==="Expected failure")throw error;}return "Excluded previews and failures";`);
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==='Excluded previews and failures');
    await flush();assert.deepEqual(await stored(),before,"Previews and rejected operations do not autosave");
    await page.evaluate(()=>document.getElementById("menu-save").click());
    await page.locator('.store-dialog .store-location').waitFor();
    await page.locator('.store-dialog-close').click();
    assert.deepEqual(await stored(),before,"Cancelled picker preserves recovery");
    await page.evaluate(()=>{
      window.persistencePut=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(value,...args){if(this.name==="files"&&value.kind==="autosave")throw new DOMException("Simulated quota exhaustion","QuotaExceededError");return window.persistencePut.call(this,value,...args);};
    });
    let recoveryCopy;
    try {
      await run(`await scene.parameters.update(${JSON.stringify(result.parameter)},{formula:"14"});return (await (await scene.bodies.get(${JSON.stringify(result.body)})).properties()).volume.value;`);
      await page.waitForFunction(()=>document.getElementById("console-output").textContent.includes("Autosave failed:"));
      await flush();assert.deepEqual(await stored(),before,"Failed storage write preserves the previous archive");
      await run(`return (await (await scene.bodies.get(${JSON.stringify(result.body)})).properties()).volume.value;`);
      await page.waitForFunction(()=>Math.abs(Number(document.querySelector("#console-output > :last-child")?.textContent)-320)<1e-6);
      const name=await page.evaluate(async id=>(await persistenceStoredFile(id)).name,result.recovery);
      await page.locator('#web-menu summary[aria-controls="file-menu-items"]').click();
      [recoveryCopy]=await Promise.all([page.waitForEvent("download"),page.locator("#menu-download").click()]);
      assert.equal(recoveryCopy.suggestedFilename(),name+".pamatcad");
      assert.equal(await page.locator("#menu-save").textContent(),"Save...");
      assert.deepEqual(await stored(),before,"Download preserves the last successful autosave");
    } finally {await page.evaluate(()=>{IDBObjectStore.prototype.put=window.persistencePut;delete window.persistencePut;});}
    await run(`await scene.parameters.update(${JSON.stringify(result.parameter)},{formula:"15"});return "Storage recovered";`);
    await flush();assert.notDeepEqual(await stored(),before,"Later writes recover after storage failure");

    // Make the fit the last edit before reload. A later tracked command could
    // otherwise hide a missing recovery write by saving the whole scene.
    await run(`return (await core.mesh.fitCurvedSurface({sceneId:scene.id,method:"curveNetwork",
      boundary:[[0,0,0],[40,0,0],[40,20,0],[0,20,0]].map(position=>({position,sharp:true})),
      nodes:[{type:"boundary",segment:3,parameter:.25},{type:"boundary",segment:1,parameter:.75}],
      lines:[[0,1]],offsetMode:"normal",offset:0})).id;`);
    const fit=page.locator('.timeline-feature[data-icon="meshFitCurvedSurface"]');
    await fit.waitFor();
    await flush();

    const upload=async(archive=file)=>{
      const chooser=page.waitForEvent("filechooser");
      await page.evaluate(()=>document.getElementById("menu-upload").click());
      await (await chooser).setFiles(await archive.path());
    };
    await upload(recoveryCopy);
    await page.waitForFunction(id=>document.querySelector('#document-tabs [aria-selected="true"]').dataset.document!==id&&!document.getElementById("js").disabled,recoveryTab);
    await run(`return (await (await scene.bodies.get(${JSON.stringify(result.body)})).properties()).volume.value;`);
    await page.waitForFunction(()=>Math.abs(Number(document.querySelector("#console-output > :last-child")?.textContent)-320)<1e-6);

    // Upload the downloaded saved file; it enters Autosave until explicitly saved.
    const tabs=await tabCount();
    await upload();
    await page.waitForFunction(count=>document.querySelectorAll('#document-tabs [role="tab"]').length>count&&!document.getElementById("js").disabled,tabs);
    await run(`return (await (await scene.bodies.get(${JSON.stringify(result.savedBody)})).properties()).volume.value;`);
    await page.waitForFunction(()=>Math.abs(Number(document.querySelector("#console-output > :last-child")?.textContent)-280)<1e-6);
    const uploadedTab=await activeTab();
    await run(`await scene.parameters.update(${JSON.stringify(result.savedParameter)},{formula:"15"});return "Edited upload";`);
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==="Edited upload");
    await page.locator(`#document-tabs [data-document="${recoveryTab}"]`).click();
    await upload();
    await page.waitForFunction(id=>document.querySelector('#document-tabs [aria-selected="true"]').dataset.document===id,uploadedTab);
    assert.equal(await tabCount(),tabs+1);
    await run(`return (await (await scene.bodies.get(${JSON.stringify(result.savedBody)})).properties()).volume.value;`);
    await page.waitForFunction(()=>Math.abs(Number(document.querySelector("#console-output > :last-child")?.textContent)-340)<1e-6);
    await page.getByRole("button",{name:"Home",exact:true}).click();
    await page.locator('.recent-document[data-kind="autosave"]').first().waitFor();
    const storedByName=async name=>page.evaluate(async name=>new Promise((resolve,reject)=>{
      const request=indexedDB.open("pamatcad-documents");request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const all=db.transaction("files").objectStore("files").getAll();all.onsuccess=()=>{resolve(all.result.filter(f=>f.kind==="manual"&&f.name===name).map(({file,...metadata})=>({...metadata,size:file.size})));db.close();};};
    }),name);
    const action=async id=>page.evaluate(id=>document.getElementById(id).click(),id);
    const saveDialog=async(name,{copy=false,preserve=true}={})=>{
      await action(copy?"menu-save-as":"menu-save");await page.locator('.store-dialog .store-location').waitFor();
      await page.locator('.store-dialog input[aria-label="Filename"]').fill(name);
      const bounds=await page.locator('.store-dialog').boundingBox(),heading=await page.locator('.store-dialog h2').boundingBox(),submit=await page.locator('.store-dialog .store-save button[type="submit"]').boundingBox();
      assert.ok(bounds.width>900&&heading.y>=bounds.y&&submit.y+submit.height<=bounds.y+bounds.height,"Save heading and controls stay within the wide modal");
      const path=await page.locator('.store-dialog .store-location').boundingBox();assert.ok(path.y>=submit.y+submit.height,'Path is at the bottom, below Save controls');
      const panes=await page.locator('.store-dialog .store-split').boundingBox(),tree=await page.locator('.store-dialog .store-tree').boundingBox();
      assert.ok(Math.abs(tree.width-(panes.width-16)/4)<1,"Folder tree occupies one quarter of the split");

      if(copy){assert.equal(await page.locator('.store-dialog .store-save input[type="checkbox"]').isChecked(),true);await page.locator('.store-dialog .store-save input[type="checkbox"]').setChecked(preserve);}
      if(copy&&process.env.PAMATCAD_PERSISTENCE_SCREENSHOT)await page.screenshot({path:process.env.PAMATCAD_PERSISTENCE_SCREENSHOT.replace(/\.png$/,'-save.png')});
    };
    await page.getByRole('button',{name:'Back to editor',exact:true}).click();
    await page.evaluate(()=>{
      window.requests=0;
      Object.defineProperty(navigator,"storage",{configurable:true,value:{
        estimate:async()=>({quota:window.requests>=2?900e9:600e9,usage:542e9}),
        persisted:async()=>window.requests>=2,
        persist:async()=>++window.requests>=2,
      }});
    });
    await saveDialog("Stored model");
    const status=page.locator('.store-dialog .store-status');
    await status.getByText('600 GB quota, about 58 GB available').waitFor();
    assert.equal(await page.evaluate(()=>window.requests),0);
    await status.getByRole('button',{name:'Enable persistent storage'}).click();
    await status.getByText(/declined persistent storage/).waitFor();
    await status.getByRole('button',{name:'Try again'}).click();
    await status.getByText(/Persistent storage enabled/).waitFor();
    await status.getByText('900 GB quota, about 358 GB available').waitFor();
    await page.locator('.store-dialog').getByRole('button',{name:'Local browser actions',exact:true}).click();
    await page.locator('.store-dialog').getByRole('menuitem',{name:'New folder',exact:true}).click();
    await page.locator('.store-name-dialog input').fill('Projects');await page.locator('.store-name-dialog').getByRole('button',{name:'Create folder',exact:true}).click();
    await page.locator('.store-dialog .store-folder').getByRole('button',{name:'Projects',exact:true}).click();
    await page.locator('.store-dialog .store-location').filter({hasText:/^Local\/Projects$/}).waitFor();
    await status.getByText(/Persistent storage enabled/).waitFor();
    assert.equal(await page.evaluate(()=>window.requests),2);
    await page.locator('.store-dialog .store-save button[type="submit"]').click();await page.locator('.store-dialog').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.getElementById('status').textContent==='Document saved'&&!document.getElementById('menu-new').disabled);
    const original=(await storedByName('Stored model'))[0];assert.ok(original.parent&&original.parent!=='root');
    assert.equal(await page.locator('#menu-save').textContent(),'Save');assert.equal(await page.locator('#menu-close').isHidden(),true);
    await page.locator('#web-menu summary[aria-controls="file-menu-items"]').click();
    const [savedCopy]=await Promise.all([page.waitForEvent("download"),page.locator("#menu-download").click()]);
    assert.equal(savedCopy.suggestedFilename(),"Stored model.pamatcad");
    await run(`await scene.parameters.update(${JSON.stringify(result.savedParameter)},{formula:"16"});return "Changed saved document";`);
    await page.evaluate(()=>{window.originalStorePut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,...args){if(this.name==='files'&&value.kind==='manual')throw new DOMException('Simulated full store','QuotaExceededError');return window.originalStorePut.call(this,value,...args);};});
    try {
      await action('menu-save');await page.waitForFunction(()=>document.getElementById('status').textContent.startsWith('Save failed:')&&!document.getElementById('menu-new').disabled);
      assert.equal((await storedByName('Stored model'))[0].modifiedAt,original.modifiedAt);
    } finally {await page.evaluate(()=>{IDBObjectStore.prototype.put=window.originalStorePut;delete window.originalStorePut;});}
    await action('menu-save');await page.waitForFunction(()=>document.getElementById('status').textContent==='Document saved'&&!document.getElementById('menu-new').disabled);
    assert.equal(await page.locator('.store-dialog').count(),0);assert.equal((await storedByName('Stored model'))[0].id,original.id);
    assert.ok((await storedByName('Stored model'))[0].modifiedAt>original.modifiedAt);
    await saveDialog('Copy',{copy:true});await page.locator('.store-dialog .store-save button[type="submit"]').click();await page.locator('.store-dialog').waitFor({state:'detached'});await page.waitForFunction(()=>document.getElementById('status').textContent==='Document saved'&&!document.getElementById('menu-new').disabled);
    assert.equal((await storedByName('Stored model')).length,1);assert.equal((await storedByName('Copy')).length,1);
    await saveDialog('Moved',{copy:true,preserve:false});await page.locator('.store-dialog .store-save button[type="submit"]').click();await page.locator('.store-dialog').waitFor({state:'detached'});await page.waitForFunction(()=>document.getElementById('status').textContent==='Document saved'&&!document.getElementById('menu-new').disabled);
    assert.equal((await storedByName('Copy')).length,0);assert.equal((await storedByName('Moved')).length,1);
    await action('menu-rename');await page.locator('.store-name-dialog input').fill('Renamed');await page.locator('.store-name-dialog button[type="submit"]').click();
    await page.waitForFunction(()=>document.querySelector('#document-tabs [aria-selected="true"]').textContent==='Renamed');
    assert.equal((await storedByName('Moved')).length,0);assert.equal((await storedByName('Renamed')).length,1);
    const renamedId=(await storedByName('Renamed'))[0].id;
    await saveDialog('Renamed',{copy:true,preserve:false});
    await page.locator('.store-dialog .store-save button[type="submit"]').click();
    await page.locator('.confirmation .destructive').click();await page.locator('.store-dialog').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.getElementById('status').textContent==='Document saved'&&!document.getElementById('menu-new').disabled);
    assert.equal((await storedByName('Renamed'))[0].id,renamedId);
    const savedTab=await activeTab(),savedTabs=await tabCount();
    await page.locator(`#document-tabs [data-document="${recoveryTab}"]`).click();
    await action('menu-open');
    await page.locator('.store-dialog [role="tab"]').filter({hasText:/^Recents$/}).click();
    await page.locator(`.store-dialog [data-file-id="${renamedId}"] .recent-open`).click();
    await page.locator('.store-dialog').waitFor({state:'detached'});
    assert.equal(await activeTab(),savedTab);
    assert.equal(await tabCount(),savedTabs);

    await page.getByRole('button',{name:'Home',exact:true}).click();
    assert.equal(await page.locator('#document-home').getAttribute('aria-pressed'),'true');
    await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Local$/}).click();
    await page.locator('#document-home-panel .store-location').waitFor();
    await page.locator('input[aria-label="Local color"]').fill('#218744');await page.locator('input[aria-label="Local color"]').dispatchEvent('change');
    assert.equal(await page.locator('#document-tabs [aria-selected="true"] .store-dot').evaluate(e=>e.style.background),'rgb(33, 135, 68)');
    await page.getByRole('button',{name:'Add a cloud store',exact:true}).click();
    await page.getByText('Cloud storage is not available yet.').waitFor();
    assert.equal(await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Cloud/}).count(),0);
    // Existing placeholders from older versions remain removable.
    await page.evaluate(()=>localStorage.setItem('pamatcad.ui.cloud-stores',JSON.stringify([{id:'cloud-test',name:'Cloud 1'}])));
    await page.locator('input[aria-label="Local color"]').dispatchEvent('change');
    await action('menu-save-as');await page.locator('.store-dialog .store-location').waitFor();
    assert.equal(await page.locator('.store-dialog').getByRole('button',{name:'Add a cloud store',exact:true}).count(),0);
    await page.locator('.store-dialog [role="tab"]').filter({hasText:/^Cloud 1$/}).click();assert.equal(await page.locator('.store-dialog .store-save button[type="submit"]').isDisabled(),true);
    await page.locator('.store-dialog-close').click();
    await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Cloud 1$/}).click({button:'right'});
    await page.locator('.store-context-menu:popover-open').getByRole('menuitem',{name:'Remove',exact:true}).click();
    assert.equal(await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Cloud 1$/}).count(),0);
    await page.getByRole('button',{name:'Back to editor',exact:true}).click();
    await action('menu-delete');await page.locator('.confirmation [value="cancel"]').click();assert.equal((await storedByName('Renamed')).length,1);
    await action('menu-delete');await page.locator('.confirmation .destructive').click();await page.waitForFunction(()=>!document.getElementById('menu-new').disabled);
    assert.equal((await storedByName('Renamed')).length,0);
    await page.reload();await page.waitForFunction(()=>document.getElementById('loading-screen').hidden);await page.getByRole('button',{name:'Home',exact:true}).click();
    assert.equal(await page.locator('input[aria-label="Local color"]').inputValue(),'#218744');
    await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Local$/}).click();
    await page.locator('#document-home-panel .store-folder').getByRole('button',{name:'Projects',exact:true}).waitFor();
    await page.locator('#document-home-panel .store-folder').getByRole('button',{name:'Projects',exact:true}).click();
    await page.getByRole('button',{name:'Local browser actions',exact:true}).click();
    await page.getByRole('menuitem',{name:'New file',exact:true}).click();await page.locator('.store-dialog .store-location').waitFor();
    await page.locator('.store-dialog input[aria-label="Filename"]').fill('Blank');await page.locator('.store-dialog .store-save button[type="submit"]').click();await page.locator('.store-dialog').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.getElementById('status').textContent==='Document saved'&&!document.getElementById('menu-new').disabled);
    const blank=(await storedByName('Blank'))[0];assert.equal(blank.parent,original.parent);
    await page.getByRole('button',{name:'Home',exact:true}).click();await page.locator('.store-folder-browser [data-file-id="'+blank.id+'"]').waitFor();
    await page.getByRole('textbox',{name:'Filter files and folders',exact:true}).fill('not found');assert.equal(await page.locator('.store-folder-browser .recent-document').count(),0);
    await page.getByRole('textbox',{name:'Filter files and folders',exact:true}).fill('');await page.getByRole('combobox',{name:'Sort files',exact:true}).selectOption('name-desc');
    assert.deepEqual(await page.locator('.store-folder-browser .recent-document strong').allTextContents(),['Stored model','Blank']);
    const saved=(await storedByName('Stored model'))[0];
    assert.ok(saved.size>blank.size);
    const sortFiles=page.getByRole('combobox',{name:'Sort files',exact:true});
    await sortFiles.selectOption({label:'Smallest first'});
    assert.deepEqual(await page.locator('.store-models strong').allTextContents(),['Blank','Stored model']);
    await sortFiles.selectOption({label:'Largest first'});
    assert.deepEqual(await page.locator('.store-models strong').allTextContents(),['Stored model','Blank']);
    const blankCard=page.locator('.store-folder-browser [data-file-id="'+blank.id+'"]');
    assert.equal(await blankCard.locator('.recent-size').getAttribute('title'),await page.evaluate(size=>size.toLocaleString()+" bytes",blank.size));
    const {modified,more}=await blankCard.evaluate(card=>({modified:card.querySelector('time').getBoundingClientRect().toJSON(),more:card.querySelector('.store-more').getBoundingClientRect().toJSON()}));
    assert.ok(modified.x+modified.width<=more.x||modified.y+modified.height<=more.y,'Modified does not overlap the action control');
    await blankCard.locator('.store-more').click();
    const menu=page.locator('.store-context-menu:popover-open');
    const menuLabels=await menu.getByRole('menuitem').allTextContents();
    await page.keyboard.press('Escape');assert.equal(await menu.count(),0);
    assert.equal(await blankCard.locator('.store-more').evaluate(el=>el===document.activeElement),true);
    await blankCard.click({button:'right'});assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),menuLabels);
    if(process.env.PAMATCAD_PERSISTENCE_SCREENSHOT)await page.screenshot({path:process.env.PAMATCAD_PERSISTENCE_SCREENSHOT.replace(/\.png$/,'-menu.png')});
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Up',exact:true}).click();await page.locator('.store-folder').filter({hasText:'Projects'}).waitFor();
    const projects=page.locator('.store-folder').filter({hasText:'Projects'});
    await projects.getByRole('button',{name:'Projects folder actions',exact:true}).click();
    await page.keyboard.press('Escape');
    await projects.getByRole('button',{name:'Projects',exact:true}).click();
    await page.getByRole('button',{name:'Local browser actions',exact:true}).click();
    await page.getByRole('menuitem',{name:'New folder',exact:true}).click();
    await page.locator('.store-name-dialog input').fill('Parts');
    await page.locator('.store-name-dialog button[type="submit"]').click();
    await page.locator('.store-folder').getByRole('button',{name:'Parts',exact:true}).click();
    const location=page.locator('#document-home-panel .store-location');
    await location.filter({hasText:'Local/Projects/Parts'}).waitFor();
    await page.locator('.store-tree').getByRole('button',{name:'Projects',exact:true}).click({button:'right'});
    await page.locator('.store-context-menu:popover-open').getByRole('menuitem',{name:'Rename...',exact:true}).click();
    await page.locator('.store-name-dialog input').fill('Models');await page.locator('.store-name-dialog button[type="submit"]').click();
    await location.filter({hasText:'Local/Models/Parts'}).waitFor();
    assert.equal(await location.getAttribute('title'),'Local/Models/Parts');
    await page.getByRole('button',{name:'Up',exact:true}).click();
    await location.filter({hasText:/^Local\/Models$/}).waitFor();
    await page.getByRole('button',{name:'Up',exact:true}).click();
    await page.locator('.store-folder').getByRole('button',{name:'Models',exact:true}).waitFor();
    assert.equal((await storedByName('Blank'))[0].parent,original.parent,'Folder rename preserves browser IDs');
    assert.equal(await page.getByRole('button',{name:'Delete folder',exact:true}).count(),0);
    await page.locator('.store-folder').filter({hasText:'Models'}).click({button:'right'});
    await page.locator('.store-context-menu:popover-open').getByRole('menuitem',{name:'Remove',exact:true}).click();
    await page.locator('.confirmation .destructive').click();
    await page.waitForFunction(()=>!document.querySelector('.store-browser[aria-busy="true"]'));
    assert.equal((await storedByName('Stored model')).length,0);assert.equal((await storedByName('Blank')).length,0);
    assert.equal(await page.locator('#document-tabs [role="tab"]').filter({hasText:/^Blank$/}).count(),0);
    await page.evaluate(()=>new Promise((resolve,reject)=>{
      const r=indexedDB.open('pamatcad-documents');r.onsuccess=()=>{const db=r.result,tx=db.transaction('folders','readwrite');for(let i=0;i<40;i++)tx.objectStore('folders').put({id:'scroll-'+i,name:'Folder '+String(i).padStart(2,'0'),parent:'root'});tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>reject(tx.error);};
    }));
    if(!await page.locator('#document-home-panel').isVisible())await page.getByRole('button',{name:'Home',exact:true}).click();
    await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Recents$/}).click();
    await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Local$/}).click();
    const tree=page.locator('#document-home-panel .store-tree');
    if(await tree.getByRole('button',{name:'Expand Local',exact:true}).count())await tree.getByRole('button',{name:'Expand Local',exact:true}).click();
    await tree.getByRole('button',{name:'Folder 39',exact:true}).waitFor();
    const pinned=page.locator('#document-home-panel .store-status');
    await pinned.waitFor();
    const position=await pinned.boundingBox();
    const scroll=await tree.evaluate(el=>{el.scrollTop=220;return el.scrollTop;});assert.ok(scroll>0);
    assert.ok(await page.locator('.store-folder-browser').evaluate(el=>{el.scrollTop=320;return el.scrollTop;})>0);
    assert.deepEqual(await pinned.boundingBox(),position,'Storage status stays pinned below the tree');
    await page.evaluate(()=>Object.defineProperty(navigator,'storage',{configurable:true,value:undefined}));
    await tree.getByRole('button',{name:'Folder 10',exact:true}).evaluate(el=>el.click());
    await page.waitForFunction(()=>document.querySelector('.store-tree .selected')?.textContent==='Folder 10'&&!document.querySelector('.store-browser[aria-busy="true"]'));
    assert.equal(await tree.evaluate(el=>el.scrollTop),scroll,'Folder changes retain tree scroll');
    await pinned.getByText(/Persistent storage is unavailable/).waitFor();
    assert.match(await pinned.textContent(),/Space information unavailable/);
    assert.equal(await pinned.locator('button').count(),0);
    await page.evaluate(()=>delete navigator.storage);
    await page.getByRole('button',{name:'Up',exact:true}).click();
    await page.evaluate(()=>new Promise(resolve=>{const r=indexedDB.open('pamatcad-documents');r.onsuccess=()=>{const db=r.result,tx=db.transaction('folders','readwrite');for(let i=0;i<40;i++)tx.objectStore('folders').delete('scroll-'+i);tx.oncomplete=()=>{db.close();resolve();};};}));
    if(process.env.PAMATCAD_PERSISTENCE_SCREENSHOT){if(!await page.locator('#document-home-panel').isVisible())await page.getByRole('button',{name:'Home',exact:true}).click();await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Local$/}).click();await page.locator('#document-home-panel .store-location').waitFor();await page.screenshot({path:process.env.PAMATCAD_PERSISTENCE_SCREENSHOT});}
    if(await page.locator('#document-home-panel').isVisible())await page.getByRole('button',{name:'Back to editor',exact:true}).click();
    if(!await page.locator('#js').isVisible())await page.locator('#toggle-output').click();
    const closingName=await page.locator('#document-tabs [aria-selected="true"]').textContent();
    // Keep a real IndexedDB writer pending while the first autosave and Close are requested.
    await page.evaluate(()=>new Promise((resolve,reject)=>{
      const request=indexedDB.open('pamatcad-documents');request.onerror=()=>reject(request.error);request.onsuccess=()=>{
        const db=request.result,tx=db.transaction('files','readwrite'),store=tx.objectStore('files');window.releaseStoreLock=false;
        const hold=()=>{const r=store.get('hold');r.onsuccess=()=>{if(!window.releaseStoreLock)hold();};};hold();tx.oncomplete=()=>db.close();resolve();
      };
    }));
    try {
      await run('await scene.parameters.add({name:"pendingSave",unit:"mm",formula:"1"});return "Pending recovery";');
      const count=await page.locator('#document-tabs [role="tab"]').count();await action('menu-close');
      await page.locator('.confirmation .destructive').click();
      await page.evaluate(()=>{window.releaseStoreLock=true;});
      await page.waitForFunction(count=>document.querySelectorAll('#document-tabs [role="tab"]').length===count-1&&!document.getElementById('menu-new').disabled,count);
      assert.equal(await page.evaluate(name=>new Promise(resolve=>{const r=indexedDB.open('pamatcad-documents');r.onsuccess=()=>{const db=r.result,all=db.transaction('files').objectStore('files').getAll();all.onsuccess=()=>{resolve(all.result.filter(f=>f.kind==='autosave'&&f.name===name).length);db.close();};};}),closingName),0);
    } finally {await page.evaluate(()=>{window.releaseStoreLock=true;});}
    const legacy=await browser.newPage();
    try {
      await legacy.goto(url);await legacy.waitForFunction(()=>document.getElementById('loading-screen').hidden);
      await legacy.evaluate(async base64=>new Promise((resolve,reject)=>{
        const request=indexedDB.open('pamatcad-documents',1);request.onupgradeneeded=()=>request.result.createObjectStore('files',{keyPath:'id'});request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{const db=request.result,tx=db.transaction('files','readwrite');tx.objectStore('files').put({id:'legacy-file',name:'Legacy',kind:'manual',modifiedAt:Date.now(),openedAt:Date.now(),thumbnail:'',listed:false,file:new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))])});tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>reject(tx.error);};
      }),(await readFile(await file.path())).toString('base64'));
      await legacy.getByRole('button',{name:'Home',exact:true}).click();await legacy.locator('[role="tab"]').filter({hasText:/^Local$/}).click();
      await legacy.locator('[data-file-id="legacy-file"] .recent-size').waitFor();
      await legacy.locator('[data-file-id="legacy-file"] .recent-open').click();await legacy.waitForFunction(()=>!document.getElementById('menu-new').disabled&&document.querySelector('#document-tabs [aria-selected="true"]').textContent==='Legacy');
      assert.equal(await legacy.locator('#menu-save').textContent(),'Save');
      assert.equal(await legacy.evaluate(()=>new Promise(resolve=>{const r=indexedDB.open('pamatcad-documents');r.onsuccess=()=>{const db=r.result;resolve(db.version);db.close();};})),2);
      const initialTabs=await legacy.locator('#document-tabs [role="tab"]').count();
      const archives=[await readFile(await file.path()),Buffer.from(before.bytes)];
      assert.notDeepEqual(archives[0],archives[1]);
      for (const [index,buffer] of archives.entries()) {
        const picker=legacy.waitForEvent("filechooser");
        await legacy.evaluate(()=>document.getElementById("menu-upload").click());
        await (await picker).setFiles({name:"Same name.pamatcad",mimeType:"application/octet-stream",buffer});
        await legacy.waitForFunction(count=>document.querySelectorAll('#document-tabs [role="tab"]').length===count && !document.getElementById("menu-new").disabled,initialTabs+index+1);
      }

      const home = legacy.locator("#document-home-panel");
      const autosaveCards = '.recent-document[data-kind="autosave"]';
      const discardLabel = "Discard all auto saves";
      await legacy.reload();
      await legacy.waitForFunction(()=>document.getElementById("loading-screen").hidden);
      await legacy.getByRole("button", {name:"Home", exact:true}).click();
      await home.getByRole("tab", {name:"Autosave", exact:true}).click();
      await home.locator(autosaveCards).nth(1).waitFor();
      await page.setViewportSize({ width: 800, height: 600 });
      assert.ok(await home.locator(autosaveCards).evaluateAll(cards => cards.every(card =>
        card.querySelector("time").getBoundingClientRect().bottom <= card.getBoundingClientRect().bottom
      )), "Home scrolls tall grids without clipping document names and timestamps");
      await page.setViewportSize({ width: 1280, height: 840 });
      const ids = await home.locator(autosaveCards).evaluateAll(cards => cards.map(card => card.dataset.fileId));
      assert.equal(ids.length, 2);
      const [openRecovery, closedRecovery] = ids;
      await home.locator(`[data-file-id="${openRecovery}"] .recent-open`).click();
      await home.waitFor({state:"hidden"});
      await legacy.waitForFunction(()=>!document.getElementById("menu-new").disabled);
      await legacy.getByRole("button", {name:"Home", exact:true}).click();
      await home.getByRole("tab", {name:"Recents", exact:true}).click();
      await home.locator('[data-file-id="legacy-file"] .recent-open').click();
      await home.waitFor({state:"hidden"});
      await legacy.waitForFunction(()=>!document.getElementById("menu-new").disabled);
      assert.equal(await legacy.locator('#document-tabs [aria-selected="true"]').textContent(), "Legacy");
      const tabsBeforeDiscard = await legacy.locator('#document-tabs [role="tab"]').count();
      await legacy.getByRole("button", {name:"Home", exact:true}).click();
      await home.getByRole("tab", {name:"Autosave", exact:true}).click();
      const discard = home.getByRole("button", {name:discardLabel, exact:true});
      await discard.click();
      await legacy.locator(".confirmation").press("Escape");
      await home.locator('.store-browser[aria-busy="true"]').waitFor({state:"hidden"});
      const afterCancel = await home.locator(autosaveCards).evaluateAll(cards => cards.map(card => card.dataset.fileId));
      assert.deepEqual(new Set(afterCancel), new Set(ids));

      await home.getByRole("button", {name:"Back to editor", exact:true}).click();
      await legacy.evaluate(()=>document.getElementById("menu-open").click());
      const openDialog = legacy.getByRole("dialog", {name:"Open document"});
      const discardInDialog = openDialog.getByRole("button", {name:discardLabel, exact:true});
      const closedCard = openDialog.locator(`[data-file-id="${closedRecovery}"]`);
      await closedCard.waitFor();
      await discardInDialog.click();
      await legacy.locator(".confirmation .destructive").click();
      await closedCard.waitFor({state:"detached"});
      assert.deepEqual(await openDialog.locator(autosaveCards).evaluateAll(cards => cards.map(card => card.dataset.fileId)), [openRecovery]);
      await openDialog.getByRole("tab", {name:"Recents", exact:true}).click();
      await openDialog.locator('[data-file-id="legacy-file"]').waitFor();
      assert.equal(await discardInDialog.count(), 0);
      assert.equal(await legacy.locator('#document-tabs [role="tab"]').count(), tabsBeforeDiscard);
    } finally {await legacy.close();}
    await page.getByRole("button",{name:"Home",exact:true}).click();
    await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Autosave$/}).click();
    await card.locator(".recent-open").click();
    await fit.waitFor();
    await saveDialog("Offset check");
    await page.locator('.store-dialog .store-save button[type="submit"]').click();
    await page.waitForFunction(()=>document.getElementById("status").textContent==="Document saved"&&!document.getElementById("menu-new").disabled);
    await fit.click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await page.locator("#guide-settings summary").click();
    await page.locator("#fit-offset").fill("1 mm");
    await page.waitForFunction(()=>!document.getElementById("apply").disabled);
    assert.ok(!(await page.title()).endsWith("*"),"A validated preview leaves the saved document clean");
    await page.locator("#apply").click();
    await page.locator("#tool-panel").waitFor({state:"hidden"});
    await page.waitForFunction(()=>!document.getElementById("menu-new").disabled);
    assert.ok((await page.title()).endsWith("*"),"Apply marks an edited fit as unsaved");
    const closeTab=page.locator('#document-tabs [aria-selected="true"] + .close-document');
    await closeTab.click();
    await page.locator('.confirmation[open] [value="cancel"]').click();
    await action("menu-save");
    await page.waitForFunction(()=>document.getElementById("status").textContent==="Document saved"&&!document.getElementById("menu-new").disabled);
    assert.ok(!(await page.title()).endsWith("*"));
    await closeTab.click();
    await fit.waitFor({state:"detached"});
    await page.getByRole("button",{name:"Home",exact:true}).click();
    await page.locator('#document-home-panel [role="tab"]').filter({hasText:/^Recents$/}).click();
    await page.locator(".recent-document").filter({hasText:"Offset check"}).locator(".recent-open").click();
    await fit.click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await page.locator("#guide-settings summary").click();
    assert.equal(await page.locator("#fit-offset").inputValue(),"1 mm");
    await page.locator("#cancel").click();
    await page.locator("#tool-panel").waitFor({state:"hidden"});
    if(!await page.locator("#js").isVisible()) await page.locator("#toggle-output").click();
    await run(`const after=(await scene.timeline.list()).at(-1).id;
      return (await scene.timeline.branches.create({after,name:"Alternative fit"})).id;`);
    await page.locator(".timeline-current-branch").filter({hasText:"Alternative fit"}).waitFor();
    await action("menu-save");
    await page.waitForFunction(()=>document.getElementById("status").textContent==="Document saved"&&!document.getElementById("menu-new").disabled);
    await run('return (await scene.timeline.branches.activate((await scene.timeline.status()).branch)).branch;');
    assert.ok(!(await page.title()).endsWith("*"),"Reselecting the current branch is a no-op");
    await run('return (await scene.timeline.branches.activate("main")).branch;');
    assert.ok((await page.title()).endsWith("*"),"Switching the saved branch requires Save");
    await closeTab.click();
    await page.locator('.confirmation[open] [value="cancel"]').click();
    console.log("Persistence: archive editing, folders, migration, save/copy/move, rename/delete, upload/download, bulk autosave discard, colors, cancellation and write failures passed");
  }catch(error){
    console.error(await page.evaluate(()=>({status:document.getElementById('status')?.textContent,errors:[...document.querySelectorAll('.home-error')].filter(e=>!e.hidden).map(e=>e.textContent),output:document.getElementById('console-output')?.textContent.slice(-1200)})));
    await page.screenshot({path:'/tmp/pamatcad-persistence-failure.png'});throw error;
  }finally{await page.close();}
}
