import type { Core } from "@pamatcad/sdk";
import { reportedSweep } from "./sweep.js";

// Shared by the opt-in native/WASM runner and the browser worker benchmark.
export async function measureSweeps(core: Core) {
  const warmups=4,measured=20,results=[];
  const cases=[
    {name:"inverted line/arc",indices:[5,2],scale:1,offset:0,radius:2,reject:true},
    {name:"inverted line/arc/line",indices:[5,2,6],scale:1,offset:0,radius:2,reject:true},
    {name:"inverted closed path",indices:[0,1,2,3,4,5,6,7],scale:1,offset:0,radius:2,reject:true},
    {name:"normal rounded path",indices:[0,1,2,3,4,5,6,7],scale:1,offset:0,radius:5,reject:false},
    {name:"large centered overlap",indices:[0,1,2,3,4,5,6,7],scale:2,offset:-4.466386694266166,radius:0.2,reject:false},
  ];
  for(const c of cases){
    const scene=await core.scene.create(c.name);
    try{
      const a=await reportedSweep(scene,"roundedCircle",c.scale,c.offset,c.radius);
      const spine={curves:c.indices.map(i=>a.spine.curves[i]!)},before=JSON.stringify(await scene.timeline.list());
      const samples=[];let referenceVolume:number|undefined;
      for(let i=0;i<warmups+measured;i++){
        const start=performance.now();
        if(c.reject){
          let failure="";
          try{await core.solid.sweep(a.profile,spine,{},{preview:true});}catch(e){failure=e instanceof Error?e.message:String(e);}
          if(!failure.includes("section folds back through a bend"))throw Error("Expected folded-section rejection: "+failure);
          const end=performance.now();samples.push({operationMs:end-start,proxyMs:0,totalMs:end-start});
        }else{
          const preview=await core.solid.sweep(a.profile,spine,{},{preview:true}),built=performance.now();
          const proxy=await scene.getProxyFor(preview.newSolids[0]!,{preview:true,revision:preview.revision}),meshed=performance.now();
          referenceVolume??=preview.newSolidProperties[0]!.volume.value;
          if(Math.abs(referenceVolume-preview.newSolidProperties[0]!.volume.value)>1e-6||proxy.faces.length!==8)
            throw Error("Sweep geometry changed during timing");
          await scene.discardPreview();
          samples.push({operationMs:built-start,proxyMs:meshed-built,totalMs:performance.now()-start});
        }
      }
      if(JSON.stringify(await scene.timeline.list())!==before||(await scene.bodies.all()).length)throw Error("Sweep preview changed committed state");
      if(!c.reject){
        const length=2*(27.0383718922652+20.732907458573905-4*c.radius)+2*Math.PI*c.radius;
        const expected=c.scale===2?3519.779704470:a.area*(length-2*Math.PI*a.centroid[0]);
        if(Math.abs(referenceVolume!-expected)>0.002)throw Error("Wrong Sweep volume");
        const feature=await core.solid.sweep(a.profile,spine),body=await scene.bodies.get(feature.newSolids[0]!.id);
        if(Math.abs((await body.properties()).volume.value-referenceVolume!)>1e-6||(await body.faces.all()).length!==8)
          throw Error("Sweep commit disagrees with preview");
      }
      const summary:Record<string,{first:number;median:number;p95:number}>={};
      for(const key of ["operationMs","proxyMs","totalMs"]as const){
        const times=samples.slice(warmups).map(s=>s[key]).sort((a,b)=>a-b);
        summary[key]={first:samples[0]![key],median:(times[9]!+times[10]!)/2,p95:times[18]!};
      }
      results.push({name:c.name,rejected:c.reject,volume:referenceVolume,summary,samples});
    }finally{await scene.close();}
  }
  return{warmups,measured,results};
}
