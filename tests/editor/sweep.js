// Shared control checks for the browser and native editor transports.
async function testSweepEditorControls() {
  const find=id=>document.getElementById(id);
  const wait=async(check,label)=>{const end=Date.now()+60000;while(!check()){if(Date.now()>end)throw Error(label+": "+find("status").textContent);await new Promise(ok=>setTimeout(ok,30));}};
  const idle=()=>wait(()=>find("progress").hidden,"Sweep idle");
  const ready=()=>wait(()=>find("apply")&&!find("apply").disabled&&find("progress").hidden,"Sweep preview");
  const check=(condition,label)=>{if(!condition)throw Error(label);};
  let serial=0;
  const run=async source=>{window.sweepTestAction="Run script "+(serial+1);
    if(find("output-dock").hidden)find("toggle-output").click();
    const marker="sweep-check-"+(++serial);find("js").value=`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()}`;find("console-form").requestSubmit();
    await wait(()=>!find("js").disabled&&find("console-output").lastElementChild?.textContent.includes(marker),"Sweep script");
    return JSON.parse(find("console-output").lastElementChild.textContent).value;
  };
  const change=async(id,value,event="change")=>{window.sweepTestAction=id+"="+value;find(id).value=value;find(id).dispatchEvent(new Event(event,{bubbles:true}));await idle();};
  const edit=async()=>{window.sweepTestAction="Edit feature";[...document.querySelectorAll(".timeline-feature")].at(-1).dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:200,clientY:500}));[...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.trim()==="Edit").click();await ready();};
  const volume=()=>run('return(await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;');
  await wait(()=>find("sweep")&&!find("sweep").disabled,"Initialize Sweep");find("menu-new").click();await idle();
  find("sweep").click();await idle();check(find("apply").disabled,"Missing geometry disables Apply");check(find("sweep-mode").value==="auto","New Sweep defaults to Auto");find("cancel").click();await idle();
  await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[-2,-1],to:[2,1]});await s.complete();const p=await scene.sketches.create(scene.construction.builtin.planes.xz),l=await p.primitives.add("line",{from:[0,0],to:[0,20]});await p.complete();await core.solid.sweep(await s.regions.only(),{curves:[{type:"sketch",curve:l.curves[0]}]},{section:{type:"scale",endPercent:50}});');
  await edit();check(find("end-percent").value==="50","Restore taper percentage");
  for(const mode of ["frenet","fixedFrame","discrete","correctedFrenet"]){await change("sweep-orientation",mode);await ready();}
  for(const [mode,selector]of [["fixedBinormal","axis"],["supportSurface","support"],["guide","guide"]]){
    await change("sweep-orientation",mode);check(!find(selector+"-selection").hidden,"Show "+selector+" selector");check(find("apply").disabled,"Require "+selector);
  }
  check(find("guide-contact").options.length===3&&find("guide-correspondence").options.length===2,"Guide choices");
  await change("sweep-orientation","correctedFrenet");await ready();
  await change("sweep-section","sections");check(document.querySelectorAll(".sweep-station").length===1,"Add final section");check(find("apply").disabled,"Require station profile");
  find("add-section").click();await idle();check(document.querySelectorAll(".sweep-station").length===2,"Add another station");document.querySelector(".sweep-remove-section").click();await idle();
  await change("sweep-section","scale");await ready();
  await change("sweep-transition","round");await ready();await change("sweep-alignment","preserve");check(find("apply").disabled,"Reject round with preserved inclination");
  await change("sweep-transition","miter");await ready();await change("sweep-alignment","normalToPath");await ready();
  await change("end-percent","0","input");check(find("apply").disabled,"Reject zero percentage");
  await change("end-percent","100 + 50","input");await ready();await change("rotation","30deg","input");await ready();
  const tab=document.querySelector('#document-tabs [aria-selected="true"]').dataset.document;find("menu-new").click();await idle();document.querySelector(`#document-tabs [data-document="${tab}"]`).click();await ready();check(find("sweep-orientation").value==="correctedFrenet","Resume Sweep draft");
  find("cancel").click();await idle();check(Math.abs(await volume()-280/3)<1e-5,"Cancel keeps original volume");
  await edit();await change("end-percent","100 + 50","input");await ready();find("apply").click();await idle();check(Math.abs(await volume()-760/3)<1e-5,"Apply percentage geometry");
  await edit();find("end-percent").focus();check(find("end-percent").value==="100 + 50","Restore formula expression");
  for(const value of ["50","100","200"]){find("end-percent").value=value;find("end-percent").dispatchEvent(new Event("input",{bubbles:true}));}
  await ready();find("apply").click();await idle();check(Math.abs(await volume()-1120/3)<1e-5,"Apply latest preview only");
  check(document.querySelectorAll(".timeline-feature").length===3,"Editing replaces Sweep feature");
  find("menu-new").click();await idle();
  await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("circle",{center:[2,0],diameter:2});await s.complete();const path=async x=>{const p=await scene.sketches.create(scene.construction.builtin.planes.xz),l=await p.primitives.add("line",{from:[x,0],to:[x,20]});await p.complete();return{curves:[{type:"sketch",curve:l.curves[0]}]};};const spine=await path(0),guide=await path(3);await core.solid.sweep(await s.regions.only(),spine,{orientation:{type:"guide",path:guide}});');
  await edit();check(find("pick-guide").textContent.includes("Sketch 3"),"Restore guide selection");
  for(const correspondence of ["length","normalPlane"]){await change("guide-correspondence",correspondence);await ready();for(const contact of ["none","contact","border"]){await change("guide-contact",contact);await ready();}}
  find("apply").click();await idle();check(Math.abs(await volume()-20*Math.PI)<1e-3,"Guide-contact geometry");
  return {sweep:"orientation controls, taper formulas, sections, errors, document switching, preview, Apply/Cancel and timeline editing passed"};
}
