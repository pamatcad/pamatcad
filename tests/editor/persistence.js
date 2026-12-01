// Shared browser/native end-to-end persistence scenario. Only platform pickers are substituted.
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
  const openHome=async()=>{find("document-home").click();await wait(()=>!find("document-home-panel").hidden&&find("document-home-panel").querySelector(".recent-document"),"Home recents");};
  const native=!!window.__TAURI_INTERNALS__;
  const savedPicker=window.showSaveFilePicker;
  if(!native)window.showSaveFilePicker=undefined; // Exercise the actual download fallback and IndexedDB writes.
  try {
    await wait(()=>!find("menu-new").disabled,"New document enabled");find("menu-new").click();
    await wait(()=>!find("menu-new").disabled&&find("features").children.length===0,"Empty document");
    const name=find("document-tabs").querySelector('[aria-selected="true"]').textContent;
    const created=await run(`const width=await scene.parameters.add({name:"width",unit:"mm",formula:"10"});
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      const rect=await s.primitives.add("rectangle",{from:[0,0],to:[10,5]});
      const dimension=await s.dimensions.add("length",{line:rect.lines[0],mode:"driving",value:"width"});
      await s.dimensions.add("length",{line:rect.lines[1],mode:"driving",value:5});await s.complete();
      const profile=await s.regions.only();const base=await core.solid.extrude(profile,{length1:5});await core.solid.extrude(profile,{length1:1,mode:"cut"});
      const cap=await base.faces.endCap1({profile}).only();const support=await scene.sketches.create(cap);await support.primitives.add("line",{from:[0,0],to:[1,0]});await support.complete();
      for(const [x,y] of [[20,24],[30,32]]){const r=await scene.sketches.create(scene.construction.builtin.planes.xy);await r.primitives.add("rectangle",{from:[x,0],to:[y,6]});await r.complete();await core.solid.revolve(await r.regions.only(),{type:"construction",axis:scene.construction.builtin.axes.y},{mode:"newBody",extent:{type:"partial",angle1:90}});}
      const state=await s.state();return {sketch:s.id,support:support.id,cap,dimension:dimension.id,parameter:width.id,body:base.newSolids[0].id,constraints:state.constraints.length,dof:state.status.degreesOfFreedom,volumes:await Promise.all((await scene.bodies.all()).map(async b=>(await (await scene.bodies.get(b.id)).properties()).volume.value))};`);
    check(created.volumes.length===3,"Three independent solids");
    await openHome();
    const card=[...document.querySelectorAll('.recent-document[data-kind="autosave"]')].find(card=>card.querySelector("strong").textContent===name);
    check(card,"Committed features autosave");const recovery=card.dataset.fileId;
    await card.querySelector("img").decode();check(card.querySelector("img").naturalWidth===512,"Generated thumbnail");
    check(card.querySelector("time").dateTime&&card.textContent.includes("Autosave"),"Date and autosave label");
    card.querySelector(".recent-open").click();
    await wait(()=>find("document-home-panel").hidden&&!find("js").disabled,"Open recovery");
    const reopened=await run(`const s=await scene.sketches.get(${JSON.stringify(created.sketch)}), state=await s.state();return {constraints:state.constraints.length,dof:state.status.degreesOfFreedom,volumes:await Promise.all((await scene.bodies.all()).map(async b=>(await (await scene.bodies.get(b.id)).properties()).volume.value))};`);
    check(reopened.constraints===created.constraints&&reopened.dof===created.dof,"Sketch constraints survive reopening");
    reopened.volumes.forEach((v,i)=>check(Math.abs(v-created.volumes[i])<1e-6,"Saved geometry retained"));
    const restoredFace=await run(`const face={...${JSON.stringify(created.cap)},sceneId:scene.id}, body=await scene.bodies.get(face.bodyId), proxy=await scene.getProxyFor({sceneId:scene.id,id:body.id});
      return {properties:await body.faces.properties(face),support:(await(await scene.sketches.get(${JSON.stringify(created.support)})).state()).sketch.plane,faces:proxy.faces};`);
    check(restoredFace.support.faceKey===created.cap.faceKey&&restoredFace.properties.centroid[2]===5,"Semantic support survives reopening");
    check(restoredFace.faces.some(f=>f.face.faceKey===created.cap.faceKey&&f.faceKeys.includes(created.cap.faceKey)),"Restored viewport faces retain their semantic identities");
    const modified=await run(`await scene.parameters.update(${JSON.stringify(created.parameter)},{formula:"12"});const s=await scene.sketches.get(${JSON.stringify(created.sketch)});await s.edit();await s.dimensions.update(${JSON.stringify(created.dimension)},{value:"width + 2"});await s.complete();return {volume:(await (await scene.bodies.get(${JSON.stringify(created.body)})).properties()).volume.value,width:(await s.dimensions.get(${JSON.stringify(created.dimension)})).computed.value};`);
    check(Math.abs(modified.volume-280)<1e-6&&Math.abs(modified.width-14)<1e-7,"Restored constraints and parameters remain editable");
    find("menu-save").click();await wait(()=>find("status").textContent==="Document saved","Manual save");
    await openHome();
    const manual=[...document.querySelectorAll('.recent-document[data-kind="manual"]')].find(card=>card.querySelector("strong").textContent===name);
    check(manual&&manual.querySelector(".recent-remove").textContent==="Remove from recents","Manual save removal label");
    const manualId=manual.dataset.fileId;
    manual.querySelector(".recent-remove").click();await wait(()=>!document.querySelector(`[data-file-id="${CSS.escape(manualId)}"]`),"Remove manual recent");
    if(native){const stored=await window.__TAURI_INTERNALS__.invoke("document_storage",{request:{type:"read",id:manualId}});check(stored.base64.length>100,"Manual file remains on disk");}
    else {const stored=await persistenceStoredFile(manualId);check(stored&&!stored.listed&&stored.file.size>100,"Manual file remains in IndexedDB");}
    const recoveryCard=document.querySelector(`[data-file-id="${CSS.escape(recovery)}"]`);check(recoveryCard,"Latest recovery is retained separately");
    recoveryCard.querySelector(".recent-remove").click();await wait(()=>!document.querySelector(`[data-file-id="${CSS.escape(recovery)}"]`),"Delete autosave");
    if(native){let gone=false;try{await window.__TAURI_INTERNALS__.invoke("document_storage",{request:{type:"read",id:recovery}});}catch{gone=true;}check(gone,"Recovery file removed from disk");}
    else check(!await persistenceStoredFile(recovery),"Recovery file removed from IndexedDB");
    find("document-home-panel").querySelector('[data-home="close"]').click();
    // A subsequent feature produces a new recoverable file, used by the browser reload test.
    await run(`await scene.parameters.update(${JSON.stringify(created.parameter)},{formula:"13"});return {ok:true};`);
    await openHome();
    const latest=[...document.querySelectorAll('.recent-document[data-kind="autosave"]')].find(card=>card.querySelector("strong").textContent===name);
    check(latest&&latest.dataset.fileId!==recovery,"New edit creates a new recovery after deletion");
    return {persistence:"passed",recovery:latest.dataset.fileId,manual:manualId,body:created.body,sketch:created.sketch,parameter:created.parameter,expectedVolume:300};
  } finally {if(!native)window.showSaveFilePicker=savedPicker;}
}
function persistenceStoredFile(id) {
  return new Promise((resolve,reject)=>{const open=indexedDB.open("pamatcad-documents",1);open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,request=db.transaction("files").objectStore("files").get(id);request.onsuccess=()=>{resolve(request.result);db.close();};request.onerror=()=>reject(request.error);};});
}
