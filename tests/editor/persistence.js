// Shared browser/native end-to-end persistence scenario using the store browser.
async function testPersistenceEditor() {
  const find=id=>document.getElementById(id);
  const check=(value,message)=>{if(!value)throw new Error(message);};
  const wait=async(condition,message)=>{const start=Date.now();while(!await condition()){if(Date.now()-start>90000)throw new Error(message+": "+find("status").textContent);await new Promise(resolve=>setTimeout(resolve,30));}};
  const run=async(source)=>{
    await wait(()=>!find("js").disabled,"Console ready");
    const count=find("console-output").children.length;find("js").value=source;find("console-form").requestSubmit();
    await wait(()=>!find("js").disabled&&find("console-output").children.length>count+1,"Console result");
    const result=find("console-output").lastElementChild.textContent;
    try{return JSON.parse(result);}catch{throw new Error(result);}
  };
  const openHome=async()=>{find("document-home").click();await wait(()=>!find("document-home-panel").hidden&&find("document-home").getAttribute("aria-pressed")==="true"&&!document.querySelector('.store-browser[aria-busy="true"]'),"Home recents");};
  const native=!!window.__TAURI_INTERNALS__;
  const nativeInvoke=native?window.__TAURI_INTERNALS__.invoke:undefined;
  const closeState=accept=>nativeInvoke("close_test_state",{accept});
  const savedFileMode=localStorage.getItem("pamatcad.ui.store-file-mode");
  try {
    await wait(()=>find("menu-new")&&!find("menu-new").disabled,"New document enabled");find("menu-new").click();
    await wait(()=>!find("menu-new").disabled&&find("features").children.length===0,"Empty document");
    const name=find("document-tabs").querySelector('[aria-selected="true"]').textContent;
    const unsavedId=find("document-tabs").querySelector('[aria-selected="true"]').dataset.document;
    const createModel=`const width=await scene.parameters.add({name:"width",unit:"mm",formula:"10"});
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      const rect=await s.primitives.add("rectangle",{from:[0,0],to:[10,5]});
      const dimension=await s.dimensions.add("length",{line:rect.lines[0],mode:"driving",value:"width"});
      await s.dimensions.add("length",{line:rect.lines[1],mode:"driving",value:5});await s.complete();
      const profile=await s.regions.only();const base=await core.solid.extrude(profile,{length1:5});await core.solid.extrude(profile,{length1:1,mode:"cut"});
      const cap=await base.faces.endCap1({profile}).only();const support=await scene.sketches.create(cap);await support.primitives.add("line",{from:[0,0],to:[1,0]});await support.complete();
      for(const [x,y] of [[20,24],[30,32]]){const r=await scene.sketches.create(scene.construction.builtin.planes.xy);await r.primitives.add("rectangle",{from:[x,0],to:[y,6]});await r.complete();await core.solid.revolve(await r.regions.only(),{type:"construction",axis:scene.construction.builtin.axes.y},{mode:"newBody",extent:{type:"partial",angle1:90}});}
      const state=await s.state();return {sketch:s.id,support:support.id,cap,dimension:dimension.id,parameter:width.id,body:base.newSolids[0].id,constraints:state.constraints.length,dof:state.status.degreesOfFreedom,volumes:await Promise.all((await scene.bodies.all()).map(async b=>(await (await scene.bodies.get(b.id)).properties()).volume.value))};`;
    const created=await run(createModel);
    check(created.volumes.length===3,"Three independent solids");
    await openHome();
    [...find("document-home-panel").querySelectorAll('[role="tab"]')].find(tab=>tab.textContent==="Autosave").click();
    await wait(()=>document.querySelector('.recent-document[data-kind="autosave"]'),"Autosave preview");
    const card=[...document.querySelectorAll('.recent-document[data-kind="autosave"]')].find(card=>card.querySelector("strong").textContent===name);
    check(card,"Committed features autosave");const recovery=card.dataset.fileId;
    await card.querySelector("img").decode();check(card.querySelector("img").naturalWidth===512,"Generated thumbnail");
    check(card.querySelector("time").dateTime&&card.textContent.includes("Autosave"),"Date and autosave label");
    check(card.querySelector(".recent-size")?.textContent.endsWith("B"),"Autosave file size");
    card.querySelector(".recent-open").click();
    await wait(()=>find("document-home-panel").hidden&&!find("js").disabled,"Open recovery");
    check(find("document-tabs").querySelector('[aria-selected="true"]').dataset.document===unsavedId,"Opening an active recovery reuses its tab");
    const reopened=await run(`const s=await scene.sketches.get(${JSON.stringify(created.sketch)}), state=await s.state();return {constraints:state.constraints.length,dof:state.status.degreesOfFreedom,volumes:await Promise.all((await scene.bodies.all()).map(async b=>(await (await scene.bodies.get(b.id)).properties()).volume.value))};`);
    check(reopened.constraints===created.constraints&&reopened.dof===created.dof,"Sketch constraints survive reopening");
    reopened.volumes.forEach((v,i)=>check(Math.abs(v-created.volumes[i])<1e-6,"Saved geometry retained"));
    const restoredFace=await run(`const face={...${JSON.stringify(created.cap)},sceneId:scene.id}, body=await scene.bodies.get(face.bodyId), proxy=await scene.getProxyFor({sceneId:scene.id,id:body.id});
      return {properties:await body.faces.properties(face),support:(await(await scene.sketches.get(${JSON.stringify(created.support)})).state()).sketch.plane,faces:proxy.faces};`);
    check(restoredFace.support.faceKey===created.cap.faceKey&&restoredFace.properties.centroid[2]===5,"Semantic support survives reopening");
    check(restoredFace.faces.some(f=>f.face.faceKey===created.cap.faceKey&&f.faceKeys.includes(created.cap.faceKey)),"Restored viewport faces retain their semantic identities");
    const modified=await run(`await scene.parameters.update(${JSON.stringify(created.parameter)},{formula:"12"});const s=await scene.sketches.get(${JSON.stringify(created.sketch)});await s.edit();await s.dimensions.update(${JSON.stringify(created.dimension)},{value:"width + 2"});await s.complete();await scene.timeline.recompute({scope:"active"});await scene.timeline.seek((await scene.timeline.status()).head);return {volume:(await (await scene.bodies.get(${JSON.stringify(created.body)})).properties()).volume.value,width:(await s.dimensions.get(${JSON.stringify(created.dimension)})).computed.value};`);
    check(Math.abs(modified.volume-280)<1e-6&&Math.abs(modified.width-14)<1e-7,"Restored constraints and parameters remain editable");
    find("menu-save").click();
    await wait(()=>document.querySelector('.store-dialog .store-location')?.textContent&&!document.querySelector('.store-dialog .store-save button[type="submit"]').disabled,"Save browser ready");
    check(![...document.querySelectorAll('.store-dialog [role="tab"]')].some(tab=>["Recents","Autosave"].includes(tab.textContent)),"Save excludes flat lists");
    const savedName=name+" saved";
    document.querySelector('.store-dialog input[aria-label="Filename"]').value=savedName;
    document.querySelector('.store-dialog .store-save').requestSubmit();
    await wait(()=>find("status").textContent==="Document saved"&&!find("menu-new").disabled,"Manual save");
    check(find("menu-save").textContent==="Save","Saved file menu state");
    check(document.title===`PamatCAD · ${savedName}`,"Window title uses the saved filename");
    const savedTab=find("document-tabs").querySelector('[aria-selected="true"]');
    const savedId=savedTab.dataset.document;
    savedTab.closest('.document-tab-group').querySelector('.close-document').click();
    await wait(()=>!find("document-tabs").querySelector(`[data-document="${savedId}"]`),"Close unchanged saved file");
    check(native ? (await closeState(null))[0].length===0 : !document.querySelector(".confirmation[open]"),"No discard prompt after saving");
    await openHome();
    [...find("document-home-panel").querySelectorAll('[role="tab"]')].find(tab=>tab.textContent==="Recents").click();
    await wait(()=>[...document.querySelectorAll('.recent-document[data-kind="manual"]')].some(card=>card.querySelector('strong').textContent===savedName),"Saved file available");
    const steps=[];
    const replay=[];
    const observer=new MutationObserver(records=>{
      for(const record of records) {
        const match=/^Restoring saved steps (\d+)\/(\d+)$/.exec(record.addedNodes[0]?.textContent);
        if(match) steps.push([Number(match[1]), Number(match[2])]);
        const text=record.addedNodes[0]?.textContent;
        if(text?.startsWith("Replaying file commands")) replay.push(text);
      }
    });
    observer.observe(find("status"),{childList:true});
    [...document.querySelectorAll('.recent-document[data-kind="manual"]')].find(card=>card.querySelector('strong').textContent===savedName).querySelector('.recent-open').click();
    await wait(()=>find("document-home-panel").hidden&&!find("js").disabled,"Reopen saved file");
    observer.disconnect();
    check(steps.length>0&&steps.every(([current,total],i)=>current===i+1&&total===steps.length),"Restore progress counts each saved step");
    check(!find("progress").hasAttribute("value"),"Restore clears progress for later operations");
    await openHome();
    [...find("document-home-panel").querySelectorAll('[role="tab"]')].find(tab=>tab.textContent==="Recents").click();
    await wait(()=>document.querySelector('.recent-document[data-kind="manual"]')&&!document.querySelector('.store-browser[aria-busy="true"]'),"Recents saved file");
    const manual=[...document.querySelectorAll('.recent-document[data-kind="manual"]')].find(card=>card.querySelector("strong").textContent===savedName);
    check(manual,"Saved file listed in Recents");const manualId=manual.dataset.fileId;
    check(manual.querySelector(".recent-size")?.textContent.endsWith("B"),"Recent file size");
    manual.querySelector(".store-more").click();
    [...document.querySelectorAll('.store-context-menu:popover-open button')].find(b=>b.textContent==="Download").click();
    await wait(()=>!document.querySelector('.store-browser[aria-busy="true"]'),"Download complete");
    manual.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:200,clientY:200}));
    [...document.querySelectorAll('.store-context-menu:popover-open button')].find(b=>b.textContent==="Remove from recents").click();
    await wait(()=>!document.querySelector(`[data-file-id="${CSS.escape(manualId)}"]`),"Remove manual recent");
    if(native){
      const invoke=request=>window.__TAURI_INTERNALS__.invoke("document_storage",{request});
      const stored=await invoke({type:"read",id:manualId});
      const preview=await invoke({type:"thumbnail",id:manualId});
      check(preview.startsWith("data:image/png;base64,")&&preview===stored.entry.thumbnail,"Worker extracts archive thumbnail");
      check(await invoke({type:"thumbnail",id:manualId})===preview,"Thumbnail cache reused");
      const local=await invoke({type:"browse"});
      check(local.files.find(file=>file.id===manualId)?.size===atob(stored.base64).length,"Desktop size matches archive bytes");
      const space=await invoke({type:"status",id:local.id});
      check(space.total>0&&space.available>=0&&space.available<=space.total,"Local filesystem capacity");
      const unindexed=local.id+"/Thumbnail.pamatcad";
      await invoke({type:"download",id:manualId,destination:unindexed.slice(5)});
      check(await invoke({type:"thumbnail",id:unindexed})===preview,"Unindexed archive preview extracted");
      await invoke({type:"write",base64:btoa("PK\x03\x04invalid"),thumbnail:"",name:"Thumbnail",destination:unindexed.slice(5)});
      check(await invoke({type:"thumbnail",id:unindexed})==="","Changed invalid archive invalidates thumbnail cache");
      await invoke({type:"download",id:manualId,destination:unindexed.slice(5)});
      check(await invoke({type:"thumbnail",id:unindexed})===preview,"Changed valid archive recovers its thumbnail");
      await invoke({type:"delete",id:unindexed,folder:false});
      await invoke({type:"createFolder",parent:local.id,name:".hidden"});
      await invoke({type:"write",base64:stored.base64,thumbnail:"",name:"notes",destination:local.id.slice(5)+"/A-notes.txt"});
      [...find("document-home-panel").querySelectorAll('[role="tab"]')].find(tab=>tab.textContent==="Local").click();
      await wait(()=>document.querySelector('.store-toolbar-menu')&&!document.querySelector('.store-browser[aria-busy="true"]'),"Desktop browser menu");
      await wait(()=>document.querySelector('.store-status')?.textContent.includes(" free"),"Local disk status");
      const menuItem=(role,label)=>[...document.querySelectorAll(`.store-context-menu:popover-open [role="${role}"]`)].find(b=>b.textContent.replace('✓','')===label);
      const display=async label=>{
        document.querySelector('.store-toolbar-menu').click();menuItem('menuitem','Show...').click();menuItem('menuitemradio',label).click();
        await wait(()=>!document.querySelector('.store-browser[aria-busy="true"]'),"File display updated");
      };
      await display('3D files');
      document.querySelector('.store-toolbar-menu').click();
      check(menuItem('menuitemcheckbox','Show hidden files and folders').getAttribute('aria-checked')==='false',"Hidden entries default off");
      document.querySelector('.store-context-menu:popover-open').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(!document.querySelector('.store-folders')?.textContent.includes('.hidden'),"Hidden folders omitted");
      const names=()=>[...document.querySelectorAll('.store-folder-browser .recent-document strong')].map(e=>e.textContent);
      check(!names().includes("A-notes.txt"),"3D mode hides other files");
      await display('All files');
      check(names().at(-1)==="A-notes.txt","Other files stay after 3D files and folders");
      check(document.querySelector(".store-other-files .recent-size")?.textContent.endsWith("B"),"Other desktop files show sizes");
      document.querySelector('.store-toolbar-menu').click();menuItem('menuitemcheckbox','Show hidden files and folders').click();
      await wait(()=>document.querySelector('.store-folders')?.textContent.includes('.hidden'),"Hidden folder menu toggle");
      const groups=[...document.querySelector('.store-folder-browser').children].map(el=>el.className);
      check(groups[0].includes('store-models')&&groups[1]==='store-folders'&&groups[2].includes('store-other-files'),"3D files, folders, other files order");
      const sort=document.querySelector('[aria-label="Sort files"]'),reference=document.createElement('select');reference.style.all='revert';reference.innerHTML='<option>Name A–Z</option>';document.body.append(reference);
      const style=getComputedStyle(sort),nativeStyle=getComputedStyle(reference);
      check(style.padding===nativeStyle.padding&&style.minHeight===nativeStyle.minHeight&&style.borderTopWidth===nativeStyle.borderTopWidth,"Sort uses native sizing and borders");reference.remove();
      const capture=document.querySelector('[data-action="screenshot-app"]');capture.click();
      await wait(()=>!capture.disabled,"Native browser screenshot");
      await invoke({type:"delete",id:local.id+"/.hidden",folder:true});
      await invoke({type:"delete",id:local.id+"/A-notes.txt",folder:false});
    }
    if(native){const stored=await window.__TAURI_INTERNALS__.invoke("document_storage",{request:{type:"read",id:manualId}});check(stored.base64.length>100,"Manual file remains on disk");}
    else {const stored=await persistenceStoredFile(manualId);check(stored&&!stored.listed&&stored.file.size>100,"Manual file remains in IndexedDB");}
    if(native){let gone=false;try{await window.__TAURI_INTERNALS__.invoke("document_storage",{request:{type:"read",id:recovery}});}catch{gone=true;}check(gone,"Saved recovery removed from disk");}
    else check(!await persistenceStoredFile(recovery),"Saved recovery removed from IndexedDB");
    [...find("document-home-panel").querySelectorAll('[role="tab"]')].find(tab=>tab.textContent==="Autosave").click();
    find("document-home-panel").querySelector('[data-home="close"]').click();
    // Editing a saved file remains dirty but must not create another recovery.
    await run(`await scene.parameters.update(${JSON.stringify(created.parameter)},{formula:"13"});return {ok:true};`);
    find("document-tabs").querySelector('[aria-selected="true"]').closest('.document-tab-group').querySelector('.close-document').click();
    if(native){
      await wait(async()=>(await closeState(null))[0].length===1,"Unsaved document confirmation");
      check((await closeState(null))[0][0]===`Discard unsaved changes to "${savedName}"?`,"Changed file prompt uses the saved filename");
    } else {
      await wait(()=>document.querySelector(".confirmation[open]"),"Unsaved document confirmation");
      const dialog=document.querySelector(".confirmation[open]");
      const prompt=dialog.querySelector("p").textContent;
      dialog.querySelector('[value="cancel"]').click();
      await wait(()=>!dialog.isConnected,"Close discard confirmation");
      check(prompt===`Discard unsaved changes to "${savedName}"?`,"Changed file prompt uses the saved filename");
    }
    if(native){
      find("menu-new").click();
      await wait(()=>!find("menu-new").disabled&&find("document-tabs").querySelector('[aria-selected="true"]').textContent!==savedName+"*","Open clean inactive-document test tab");
      const cleanId=find("document-tabs").querySelector('[aria-selected="true"]').dataset.document;
      await nativeInvoke("request_editor_close");
      await wait(async()=>(await closeState(null))[0].length===2,"App close confirmation");
      check((await closeState(null))[0][1].includes(savedName)&&(await closeState(null))[1]===0,"App close includes inactive dirty document and cancellation keeps app open");
      await closeState(true);
      await nativeInvoke("request_editor_close");
      await wait(async()=>(await closeState(null))[1]===1,"Confirmed app close");
      check((await closeState(null))[0][2].includes(savedName),"Confirming app close proceeds once");
      find("document-tabs").querySelector(`[data-document="${cleanId}"]`).closest('.document-tab-group').querySelector('.close-document').click();
      await wait(()=>!find("document-tabs").querySelector(`[data-document="${cleanId}"]`)&&!find("menu-new").disabled,"Close clean tab");
    }
    await openHome();
    await wait(()=>!document.querySelector('.store-browser[aria-busy="true"]'),"Saved edit storage settled");
    check(![...document.querySelectorAll('.recent-document[data-kind="autosave"]')].some(card=>card.querySelector("strong").textContent===savedName),"Saved document edits do not create autosaves");
    find("document-home-panel").querySelector('[data-home="close"]').click();
    find("menu-save").click();
    await wait(()=>find("status").textContent==="Document saved"&&!find("menu-new").disabled,"Save subsequent edits");
    const reopenedId=find("document-tabs").querySelector('[aria-selected="true"]').dataset.document;
    find("document-tabs").querySelector('[aria-selected="true"]').closest('.document-tab-group').querySelector('.close-document').click();
    await wait(()=>!find("document-tabs").querySelector(`[data-document="${reopenedId}"]`)&&!find("menu-new").disabled,"Close saved edits");
    check(native ? (await closeState(null))[0].length===3 : !document.querySelector(".confirmation[open]"),"Manual Save clears the dirty state");
    if(native){
      // Rename the cached ZIP member in both headers to force replay of the saved definitions.
      const saved=await nativeInvoke("document_storage",{request:{type:"read",id:manualId}});
      const base64=btoa(atob(saved.base64).replaceAll("scene.json","stale.json"));
      await nativeInvoke("document_storage",{request:{type:"write",base64,thumbnail:saved.entry.thumbnail,
        name:savedName,destination:manualId.slice(5)}});
      await openHome();
      [...find("document-home-panel").querySelectorAll('[role="tab"]')].find(tab=>tab.textContent==="Recents").click();
      const selector=`[data-file-id="${CSS.escape(manualId)}"] .recent-open`;
      await wait(()=>document.querySelector(selector),"Replay file available");
      observer.observe(find("status"),{childList:true});
      document.querySelector(selector).click();
      await wait(()=>find("document-home-panel").hidden&&!find("js").disabled,"Replay saved file");
      observer.disconnect();
      check(replay[0]===`Replaying file commands 1/${steps.length} (Sketch)`&&
        replay[1]===`Replaying file commands 2/${steps.length} (Extrude)`,"Replay shows the current command: "+replay.join(", "));
    }
    // Create a separate autosave to exercise restart recovery.
    find("menu-new").click();
    await wait(()=>!find("menu-new").disabled&&find("features").children.length===0,"New recovery document");
    const recoveryName=find("document-tabs").querySelector('[aria-selected="true"]').textContent;
    const draft=await run(createModel);
    await run(`await scene.parameters.update(${JSON.stringify(draft.parameter)},{formula:"13"});const s=await scene.sketches.get(${JSON.stringify(draft.sketch)});await s.edit();await s.dimensions.update(${JSON.stringify(draft.dimension)},{value:"width + 2"});await s.complete();await scene.timeline.seek((await scene.timeline.status()).head);await scene.timeline.recompute({scope:"active"});return {ok:true};`);
    await openHome();
    [...find("document-home-panel").querySelectorAll('[role="tab"]')].find(tab=>tab.textContent==="Autosave").click();
    await wait(()=>document.querySelector('.recent-document[data-kind="autosave"]'),"New recovery preview");
    const latest=[...document.querySelectorAll('.recent-document[data-kind="autosave"]')].find(card=>card.querySelector("strong").textContent===recoveryName);
    check(latest&&latest.dataset.fileId!==recovery,"The never-saved copy still autosaves");
    return {persistence:"passed",recovery:latest.dataset.fileId,manual:manualId,body:draft.body,sketch:draft.sketch,parameter:draft.parameter,expectedVolume:300,
      savedBody:created.body,savedParameter:created.parameter};
  } finally {
    if(savedFileMode===null)localStorage.removeItem("pamatcad.ui.store-file-mode");else localStorage.setItem("pamatcad.ui.store-file-mode",savedFileMode);}
}
function persistenceStoredFile(id) {
  return new Promise((resolve,reject)=>{const open=indexedDB.open("pamatcad-documents");open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,request=db.transaction("files").objectStore("files").get(id);request.onsuccess=()=>{resolve(request.result);db.close();};request.onerror=()=>reject(request.error);};});
}
