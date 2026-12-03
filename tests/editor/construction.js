// Runs in the actual desktop webview using the same API and editor controls.
async function testConstructionNative() {
  const find=id=>document.getElementById(id);
  const wait=async(check,label)=>{const end=Date.now()+60000;while(!check()){if(Date.now()>end)throw Error(label+": "+find("status").textContent);await new Promise(r=>setTimeout(r,30));}};
  const idle=()=>wait(()=>find("progress").hidden,"Construction idle");
  const ready=()=>wait(()=>find("apply")&&!find("apply").disabled&&find("progress").hidden,"Construction preview");
  const check=(condition,label)=>{if(!condition)throw Error(label);};
  let serial=0;
  const run=async source=>{
    if(find("output-dock").hidden)find("toggle-output").click();const marker="construction-native-"+(++serial);
    find("js").value=`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()};`;
    find("console-form").requestSubmit();
    await wait(()=>!find("js").disabled&&find("console-output").lastElementChild?.textContent.includes(marker),"Construction script");
    return JSON.parse(find("console-output").lastElementChild.textContent).value;
  };
  await wait(()=>find("menu-new")&&!find("new-sketch").disabled,"Initialize construction editor");
  find("menu-new").click();await idle();
  await run('await scene.parameters.add({name:"height",unit:"mm",formula:5});');
  document.querySelector('[data-construction="offsetPlane"]').click();await idle();
  find("construction-tab").click();
  [...find("object-list").querySelectorAll("button")].find(b=>b.textContent==="XY plane").click();await ready();
  find("construction-value").value="-height";find("construction-value").dispatchEvent(new Event("input",{bubbles:true}));await ready();
  await wait(()=>!!document.querySelector('[data-handle="construction-offset"]'),"Construction uses a thin distance handle");
  find("apply").click();await idle();
  let result=await run('const objects=await scene.construction.list();return objects.planes.find(p=>p.name==="Offset plane 1");');
  check(Math.abs(result.frame.origin[2]+5)<1e-8,"Desktop offset formula");
  const feature=document.querySelector(".timeline-feature"),rect=feature.getBoundingClientRect();feature.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:rect.x,clientY:rect.y}));
  [...document.querySelectorAll('.timeline-menu [role="menuitem"]')].find(b=>b.textContent==="Edit").click();await ready();
  find("construction-value").value="height * 2";find("construction-value").dispatchEvent(new Event("input",{bubbles:true}));await ready();find("apply").click();await idle();
  result=await run('const objects=await scene.construction.list(),plane=objects.planes.find(p=>p.name==="Offset plane 1");await scene.construction.resizePlane(plane.reference,{minU:-3,maxU:17,minV:-9,maxV:12});const opened=await core.scene.open((await scene.save()).file.base64);const saved=(await opened.scene.construction.list()).planes.find(p=>p.reference.id===plane.reference.id);await opened.scene.close();return saved;');
  check(Math.abs(result.frame.origin[2]-10)<1e-8&&result.display.minU===-3&&result.display.maxV===12,"Desktop construction edit and saved bounds");
  return {construction:{directButtons:true,formulas:true,handles:true,edit:true,persistence:true}};
}
