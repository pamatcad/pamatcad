// Runs against the actual native editor transport and tool window.
async function testFilletNative() {
  const find=id=>document.getElementById(id);
  const wait=async(check,label)=>{const end=Date.now()+60000;while(!check()){if(Date.now()>end)throw Error(label+": "+find("status").textContent);await new Promise(ok=>setTimeout(ok,30));}};
  const idle=()=>wait(()=>find("progress").hidden,"Fillet idle");
  const ready=()=>wait(()=>find("apply")&&!find("apply").disabled&&find("progress").hidden,"Fillet preview");
  const check=(condition,label)=>{if(!condition)throw Error(label);};
  let serial=0;
  const run=async source=>{
    if(find("output-dock").hidden)find("toggle-output").click();
    const marker="fillet-native-"+(++serial);find("js").value=`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()}`;find("console-form").requestSubmit();
    await wait(()=>!find("js").disabled&&find("console-output").lastElementChild?.textContent.includes(marker),"Fillet script");
    return JSON.parse(find("console-output").lastElementChild.textContent).value;
  };
  await wait(()=>find("menu-new")&&!find("new-sketch").disabled,"Initialize editor");find("menu-new").click();await idle();
  await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});await s.complete();const f=await core.solid.extrude(await s.regions.only(),{length1:10});const p=await scene.getProxyFor(f.newSolids[0]);await core.solid.fillet([p.edges[0].edge],{radius:2});');
  check(find("fillet").closest('[aria-label="Edit"]'),"Fillet belongs in Solid Edit");
  const edit=async()=>{[...document.querySelectorAll(".timeline-feature")].at(-1).dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:200,clientY:500}));[...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.trim()==="Edit").click();await ready();};
  await edit();check(find("fillet-radius").value==="2 mm","Restore radius");
  find("fillet-radius").value="-1";find("fillet-radius").dispatchEvent(new Event("input",{bubbles:true}));await idle();check(find("apply").disabled,"Reject negative radius");
  find("fillet-radius").value="1 mm";find("fillet-radius").dispatchEvent(new Event("input",{bubbles:true}));await ready();find("apply").click();await idle();
  const value=await run('return(await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;');
  check(Math.abs(value-(1000-10*(1-Math.PI/4)))<1e-6,"Native fillet edited volume");
  await edit();find("cancel").click();await idle();
  return {fillet:"constant radius, validation, native preview, timeline editing and cancel passed"};
}
