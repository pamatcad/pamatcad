# Sweep

Use Extrude's compact tool window, geometry selectors, formula fields, preview scheduling and Apply/Cancel lifecycle. Place Sweep beside Revolve in Solid/Create; use one editable SVG for ribbon, tool header and timeline.

Select closed sketch regions or planar faces, then a connected path. Shift-click explicitly adds path curves; Reverse changes traversal. Orientation offers Corrected Frenet, Frenet, Fixed frame, Fixed binormal, Support surface, Guide and Discrete. Show the frame, axis, support faces or guide selectors only for their applicable modes. Guide adds contact and correspondence choices.

In any path picker, double-click a sketch curve or body edge to select its tangent chain in both directions. Shift-double-click adds the chain. Selection stays in one sketch or body and stops at gaps, corners, ambiguous tangent branches or a closed loop. The editor estimates tangency within 1° from display samples. The first curve sets traversal direction.

Placement offers perpendicular alignment or preserved inclination and an Initial rotation formula. Section offers Constant, Percentage taper and Multiple sections. Percentage taper shows End size (%) with default 100; 50 halves dimensions and 200 doubles them. Additional sections pair a profile selector with a path-position percentage. Sharp corners offers Transformed, Miter and Round. Explain incompatible combinations beside their controls; do not silently substitute modes.

Reuse result/target controls, source-sketch hiding, document state and timeline editing. Acceptance cases are in the [command contract](../api/command/solid/sweep/spec.md).

## Reproducible examples

From the repository root, build and start the native server:

```sh
npm run build
target/debug/pamatcad serve --transport ws --listen 127.0.0.1:8787
```

In another terminal at the repository root, run the following to generate `.pamatcad` files and JPEG previews in `/tmp/pamatcad-sweeps`. Change the URL and output directory arguments as needed. Open a generated document and use timeline Edit to compare settings.

```sh
node --input-type=module - ws://127.0.0.1:8787 /tmp/pamatcad-sweeps <<'JS'
import { Core } from "./sdk/javascript/dist/index.js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
const core=await Core.connect(process.argv[2]??"ws://127.0.0.1:8787");
const output=resolve(process.argv[3]??"/tmp/pamatcad-sweeps");await mkdir(output,{recursive:true});
async function profile(scene,x,r=2,rect=false,support=scene.construction.builtin.planes.xy){
  const s=await scene.sketches.create(support);await s.primitives.add(rect?"rectangle":"circle",rect?{from:[x-r,-r/2],to:[x+r,r/2]}:{center:[x,0],diameter:r*2});await s.complete();return s.regions.only();
}
async function path(scene,points,support=scene.construction.builtin.planes.xz){
  const s=await scene.sketches.create(support),curves=[];
  for(let i=1;i<points.length;i++){const l=await s.primitives.add("line",{from:points[i-1],to:points[i]});curves.push({type:"sketch",curve:l.curves[0]});}await s.complete();return{curves};
}
async function sweep(scene,name,p,spine,options={}){
  const f=await core.solid.sweep(p,spine,options);await scene.features.metadata(f.id,{name,color:null});return f;
}
async function save(scene,name,target=[0,0,15]){
  const hiddenObjects=[...Object.values(scene.construction.builtin.planes).map(p=>p.id),...(await scene.timeline.list()).filter(e=>e.type==="sketch").map(e=>e.id)];
  const saved=await scene.save(JSON.stringify({hiddenObjects,objectTab:"Bodies"}));await writeFile(join(output,name+".pamatcad"),Buffer.from(saved.file.base64,"base64"));
  const image=await scene.capture({format:"jpeg",camera:{target,fromDirection:[1,-2,1.3]}});await writeFile(join(output,name+".jpg"),Buffer.from(image.bytes));
  console.log(join(output,name+".pamatcad"));await scene.close();
}
try {
  const basics=await core.scene.create("Sweep — taper and corners");
  for(const [i,endPercent]of [50,100,200].entries()){
    const x=i*15;await sweep(basics,`End size ${endPercent}%`,await profile(basics,x),await path(basics,[[x,0],[x,25]]),{section:{type:"scale",endPercent}});
  }
  for(const [i,transition]of ["miter","round"].entries()){
    const x=50+i*25;await sweep(basics,transition==="miter"?"Miter corner":"Round corner",await profile(basics,x,1.5,true),await path(basics,[[x,0],[x,15],[x+15,15]]),{transition});
  }
  await save(basics,"sweep-taper-corners",[45,0,12.5]);

  const frames=await core.scene.create("Sweep — orientation modes");
  for(const [i,type]of ["correctedFrenet","frenet","fixedFrame","fixedBinormal","discrete"].entries()){
    const x=i*20,p=await profile(frames,x,2,true),spine=await path(frames,[[x,0],[x,12],[x+8,25]]);
    const orientation=type==="fixedBinormal"?{type,axis:{type:"construction",axis:frames.construction.builtin.axes.y}}:{type};
    await sweep(frames,type,p,spine,{orientation,transition:"miter",placement:{rotation:15}});
  }
  await save(frames,"sweep-frames",[44,0,12.5]);

  const guides=await core.scene.create("Sweep — guide and surface");
  for(const [i,contact]of ["none","contact","border"].entries()){
    const x=i*15,p=await profile(guides,x+2,1),spine=await path(guides,[[x,0],[x,20]]),guide=await path(guides,[[x+3,0],[x+3,20]]);
    await sweep(guides,`Guide: ${contact}`,p,spine,{orientation:{type:"guide",path:guide,contact,correspondence:"length"}});
  }
  const base=await profile(guides,55,8),cylinder=await core.solid.extrude(base,{length1:20});await guides.features.metadata(cylinder.id,{name:"Support cylinder",color:"#7f98a8"});
  const body=await guides.bodies.get(cylinder.newSolids[0].id),faces=await body.faces.all();let support;
  for(const f of faces)if((await body.faces.properties(f)).surface==="cylinder")support=f;
  const proxy=await guides.getProxyFor(cylinder.newSolids[0]),edge=proxy.edges.find(e=>e.pointCount>4&&Array.from(proxy.edgePoints.slice(e.firstPoint*3,(e.firstPoint+e.pointCount)*3)).every((n,i)=>i%3!==2||Math.abs(n)<1e-6));
  await sweep(guides,"Surface support",await profile(guides,0,0.8,false,guides.construction.builtin.planes.yz),{curves:[{type:"edge",edge:edge.edge}]},{orientation:{type:"supportSurface",faces:[support]}});
  await save(guides,"sweep-guides-support",[30,0,10]);

  const sections=await core.scene.create("Sweep — multiple sections"),start=await profile(sections,0,3),middle=await profile(sections,0,1.5),end=await profile(sections,0,4);
  await sweep(sections,"Sections at 0, 50 and 100%",start,await path(sections,[[0,0],[0,30]]),{section:{type:"sections",sections:[{profile:middle,percentage:50},{profile:end,percentage:100}]}});
  await save(sections,"sweep-sections");
} finally {core.close();}
JS
```

New editor sweeps start in Auto; editing preserves the stored mode, and omitted API modes retain New body. Verify touching geometry joins and disjoint geometry creates a body.
