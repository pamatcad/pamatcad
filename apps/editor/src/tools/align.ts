import { Matrix4, Vector3 } from "three";
import type { AlignGeometry, AlignGuide, AlignMode, AlignReference, AlignSnap, AngleUnit,
  BodyProxy, Formula, LengthUnit, Parts, Scene, SketchProxy, SolidAlign, Transport } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { bodyLabel, GeometrySelector } from "../geometry-selector";
import { datumId, datumItem, datumNames, pathIds, type PartOccurrence } from "../parts";
import { selectionOwner, selectionKey, type SelectionItem, type SelectionFilter } from "../selection";
import type { ToolHandle } from "../tool-handles";
import type { ToolInput } from "../tool-window";
import { edgeField, edgeTrack, faceStation, sourceFace } from "./edge-handles";
import type { MoveDisplay } from "./solid-pattern";

type Slot = "from" | "to" | "sourceDirection" | "targetDirection" | "rotationAxis";
type Point = [number,number,number];
type Callbacks = {
  changed(live?:boolean):void; discardPreview():Promise<void>; status(text:string):void;
  project(p:Point):Point; handles(items?:ToolHandle[]):void;
  preview(bodies?:BodyProxy[],removed?:string[],move?:MoveDisplay):void;
  previewInstances(action?:{type:"place";instances:string[];copy:boolean;resolved:MoveDisplay["matrix"]}, assembly?:import("@pamatcad/sdk").AssemblyResult):void;
};
type Pick = {ref:AlignReference; item?:SelectionItem; position?:Point};
const slots:Record<Slot,string>={from:"From",to:"To",sourceDirection:"From direction",targetDirection:"To direction",rotationAxis:"Rotation axis"};
export const snapLabels={start:"Start",end:"End",midpoint:"Midpoint",line:"Line",center:"Center",percentage:"Percentage"};
const labels={origin:"Part origin",axis:"Axis",cylinder:"Cylinder axis",plane:"Plane",point:"Point"};
export function alignmentName(g:AlignGeometry){
  if(g.type==="datum")return g.datum==="frame"?"Coordinate system":datumNames[g.datum];
  return g.type==="curve"?typeof g.at==="string"?snapLabels[g.at]:g.at.percentage+"%":labels[g.type];
}

// Screen markers are suggestions only. The core resolves the selected rule on the exact curve.
export function curveMarkers(item:SelectionItem,bodies:Map<string,BodyProxy>,sketches:Map<string,SketchProxy>,fraction=.5){
  const points=item.kind==="edge"?edgeTrack(bodies.get(item.ref.bodyId),item.ref)?.samples.map(p=>new Vector3(...p.point)):
    item.kind==="sketchCurve"?sketches.get(item.ref.sketchId)?.curves.find(c=>c.entity.id===item.ref.id)?.points.map(p=>new Vector3(...p)):[];
  const result=new Map<string,Vector3>();
  if(!points)return result;
  const a=points[0],z=points.at(-1);
  if(!a||!z||points.length<2)return result;
  const closed=a.distanceToSquared(z)<1e-14;
  if(!closed){result.set("start",a);result.set("end",z)}
  const lengths=points.map((p,i)=>i?p.distanceTo(points[i-1]):0);
  let remaining=lengths.reduce((x,y)=>x+y,0)*fraction;
  for(let i=1;i<points.length;i++){
    if(remaining<=lengths[i]){
      const mid=points[i-1].clone().lerp(points[i],remaining/(lengths[i]||1));
      result.set("midpoint",mid);
      if(points.length===2)result.set("line",mid);
      break;
    }
    remaining-=lengths[i];
  }
  if(points.length>=3){
    const u=points[Math.floor((points.length-1)/3)||1].clone().sub(a);
    const v=points[closed?Math.floor(2*(points.length-1)/3):points.length-1].clone().sub(a);
    const n=u.clone().cross(v);
    if(n.lengthSq()>1e-18){
      const center=v.clone().cross(n).multiplyScalar(u.lengthSq())
        .addScaledVector(n.clone().cross(u),v.lengthSq()).multiplyScalar(.5/n.lengthSq()).add(a);
      const r=center.distanceTo(a),tol=Math.max(1e-5,r*1e-4);
      n.normalize();
      if(points.every(p=>Math.abs(p.distanceTo(center)-r)<tol&&Math.abs(n.dot(p)-n.dot(a))<tol))result.set("center",center);
    }
  }
  return result;
}

export function alignmentPick(item:SelectionItem,scene:Scene,bodies:Map<string,BodyProxy>,sketches:Map<string,SketchProxy>,parts?:Parts,context?:string,at?:AlignSnap):Pick|undefined{
  let geometry:AlignGeometry;
  if(item.datum)return {item,ref:{path:pathIds(item.partPath),geometry:{type:"datum",datum:item.datum}}};
  if(item.kind==="edge"||item.kind==="sketchCurve"){
    const curve=item.kind==="edge"?{type:"edge" as const,edge:item.ref}:{type:"sketch" as const,curve:item.ref};
    if(!at){
      const marks=curveMarkers(item,bodies,sketches);
      at=marks.has("center")?"center":"midpoint";
    }
    geometry={type:"curve",curve,at};
  }else if(item.kind==="vertex")geometry={type:"point",point:{type:"vertex",vertex:item.ref}};
  else if(item.kind==="sketchPoint")geometry={type:"point",point:{type:"sketch",point:item.ref}};
  else if(item.kind==="point")geometry={type:"point",point:{type:"construction",point:item.ref}};
  else if(item.kind==="axis")geometry={type:"axis",axis:item.ref};
  else if(item.kind==="plane")geometry={type:"plane",plane:{sceneId:scene.id,id:item.id}};
  else if(item.kind==="face"){
    const body=bodies.get(item.ref.bodyId),face=body&&sourceFace(body,item.ref);
    let curved=false;
    if(body&&face){
      const start=face.firstTriangle*3;
      const normal=new Vector3().fromArray(body.normals,3*body.triangles[start]),v=new Vector3();
      for(let i=start+1;i<start+face.triangleCount*3;i++)if(normal.dot(v.fromArray(body.normals,body.triangles[i]*3))<.99999){curved=true;break}
    }
    geometry=curved?{type:"cylinder",face:item.ref}:{type:"plane",plane:item.ref};
  }else return;
  const owner=parts?.owners[selectionOwner(item)];
  const path=item.partPath??(owner?context:undefined);
  item={...item,partPath:path};
  return {item,ref:{path:pathIds(path),geometry}};
}

export function alignmentItem(ref:AlignReference,sceneId:string,bodies:Map<string,BodyProxy>){
  const g=ref.geometry;
  let item:SelectionItem|undefined;
  if(g.type==="curve"){
    const c=g.curve;
    if(c.type==="edge")item={kind:"edge",ref:c.edge};
    if(c.type==="sketch")item={kind:"sketchCurve",ref:c.curve};
  }else if(g.type==="point"){
    const p=g.point;
    item=p.type==="construction"?{kind:"point",ref:p.point}:p.type==="sketch"?{kind:"sketchPoint",ref:p.point}:{kind:"vertex",ref:p.vertex};
  }else if(g.type==="axis")item={kind:"axis",ref:g.axis};
  else if(g.type==="plane"||g.type==="cylinder"){
    const f=g.type==="plane"?g.plane:g.face;
    item="id" in f?{kind:"plane",id:f.id}:{kind:"face",ref:f,revision:bodies.get(f.bodyId)?.revision??""};
  }
  if(g.type==="datum")item=datumItem(sceneId,datumId(g.datum,ref.path?.length?"|"+ref.path.join("|"):undefined));
  if(item&&ref.path?.length)item.partPath="|"+ref.path.join("|");
  return item;
}

export class AlignTool {
  private slot:Slot|"moving"="from";
  private picks:Partial<Record<Slot,Pick>>={};
  private selectors=new Map<string,GeometrySelector>();
  private moving:string[]=[];
  private active=true;
  private running=false;
  private version=0;
  private task?:Promise<void>;
  private command?:SolidAlign;
  private guide?:AlignGuide;
  private angle:FormulaInput;
  private offset:FormulaInput;
  private angleLabel:ReturnType<typeof edgeField>;
  private offsetLabel:ReturnType<typeof edgeField>;
  private flip=false;
  private markers=document.createElement("div");
  private candidates:Pick[]=[];
  private snap?:Pick;
  private trackKey="";
  private original=new Matrix4();
  originalSelection:SelectionItem[]=[];
  editFeature?:string;

  constructor(private panel:HTMLElement,private scene:Scene,private transport:Transport,
    private sketches:Map<string,SketchProxy>,private bodies:Map<string,BodyProxy>,private cb:Callbacks,
    private parts:Parts|undefined,private occurrences:PartOccurrence[],private context?:string){
    const current=occurrences.find(p=>p.path===context);
    if(current)this.original.copy(current.world).invert();
    this.markers.className="align-markers";
    this.angle=new FormulaInput(this.get("angle"),"angle",scene,()=>this.change(true));
    this.offset=new FormulaInput(this.get("offset"),"length",scene,()=>this.change(true));
    this.angleLabel=edgeField("align-angle-grip","Rotation",this.angle,()=>this.handles());
    this.offsetLabel=edgeField("align-offset-grip","Offset",this.offset,()=>this.handles());
    for(const slot of ["moving",...Object.keys(slots)] as (Slot|"moving")[]){
      const row=this.get(slot);
      GeometrySelector.populate(row,"align-"+slot,slot==="moving"?"Moving":slots[slot]);
      if(slot==="rotationAxis")row.querySelector("h3")!.textContent="Rotation axis (optional)";
      this.selectors.set(slot,new GeometrySelector(panel,"align-"+slot,()=>{
        this.slot=slot;
        // Pick against the feature inputs, even when a preview covers the target.
        this.clearPreview();this.clearHover();this.refresh();this.cb.changed();
      },()=>{
        if(slot==="moving"){this.moving=[];delete this.picks.from}
        else delete this.picks[slot];
        this.slot=slot;this.change();
      }));
      if(slot==="moving")continue;
      const snap=document.createElement("select"),percent=document.createElement("input");
      snap.setAttribute("aria-label",slots[slot]+" origin");snap.className="align-snap";
      for(const [key,text] of Object.entries(snapLabels))snap.add(new Option(text,key));
      percent.type="number";percent.min="0";percent.max="100";percent.step="any";percent.value="50";
      percent.setAttribute("aria-label",slots[slot]+" percentage");percent.className="align-percent";
      row.append(snap,percent);
      snap.onchange=percent.oninput=()=>{
        const pick=this.picks[slot];
        if(pick?.ref.geometry.type!=="curve")return;
        pick.ref.geometry.at=snap.value==="percentage"?{percentage:percent.valueAsNumber}:snap.value as AlignSnap;
        pick.position=this.position(pick);this.change();
      };
    }
    this.get("type").onchange=()=>{
      this.moving=[];this.picks={};this.slot="from";this.change();
    };
    this.get("mode").onchange=()=>{
      const mode=this.mode;
      for(const slot of ["from","to"] as const){
        const p=this.picks[slot],g=p?.ref.geometry;
        if(!p||g?.type!=="curve")continue;
        if(mode==="axisToAxis"&&p.item){
          const marks=this.track(p.item);
          if(marks.has("line"))g.at="line";
          else if(marks.has("center"))g.at="center";
        }
        else if((mode==="pointAndDirection"||mode==="pointToPoint")&&g.at==="line")g.at="midpoint";
        p.position=this.position(p);
      }
      this.slot=this.picks.from?"to":"from";this.clearHover();this.change();
    };
    this.get("directions").onchange=()=>{this.slot=this.secondary?"sourceDirection":"to";this.change()};
    this.get("copy").onchange=()=>this.change();
    this.get("flip").onclick=()=>{this.flip=!this.flip;this.change()};
    for(const [button,step] of [["minus",-90],["plus",90]] as const)this.get(button).onclick=()=>this.angle.setFromHandle(this.angle.value+step);
  }
  private get<T extends HTMLElement=HTMLElement>(id:string){return this.panel.querySelector<T>("#align-"+id)!}
  private get instances(){return this.get<HTMLSelectElement>("type").value==="instances"}
  private get mode(){return this.get<HTMLSelectElement>("mode").value as AlignMode}
  private get secondary(){return this.get<HTMLInputElement>("directions").checked}
  private get pointOnly(){
    if(this.mode!=="auto")return this.mode==="pointToPoint";
    const refs=[this.picks.from?.ref.geometry,this.picks.to?.ref.geometry];
    return refs.some(g=>g?.type==="point"||g?.type==="datum"&&g.datum==="point"||g?.type==="curve"&&g.at!=="center"&&g.at!=="line");
  }
  private get matchingFrames(){
    return this.mode==="frameToFrame" || this.mode==="auto" && [this.picks.from,this.picks.to].every(p=>
      p?.ref.geometry.type==="datum"&&p.ref.geometry.datum==="frame");
  }
  get pickedPartPaths(){return this.instances?this.occurrences.filter(p=>this.moving.includes(p.instance)).map(p=>p.path):[]}
  get selection():SelectionItem[]{
    const {from,to,sourceDirection,targetDirection,rotationAxis}=this.picks;
    const selected=[from,to,...(this.pointOnly?[rotationAxis]:this.secondary&&!this.matchingFrames?[sourceDirection,targetDirection]:[])];
    const picks=selected.flatMap(p=>p?.item?[p.item]:[]);
    if(!this.instances)for(const id of this.moving)picks.push({kind:"body",id,partPath:this.context,booleanTool:!!this.guide});
    return picks;
  }
  get profiles(){return this.selection}
  get filter():SelectionFilter{return this.slot==="moving"?this.instances?"parts":"solidBodies":"align"}
  get ready(){return !!this.command&&!this.running}
  get pending(){return this.running}
  get reviewInputs(){return this.command}
  private movedInstance(path?:string){
    return this.occurrences.find(o=>o.parentPath===this.context&&(o.path===path||path?.startsWith(o.path+"|")));
  }
  private toggle(id:string,additive:boolean){
    this.moving=!additive?[id]:this.moving.includes(id)?this.moving.filter(s=>s!==id):[...this.moving,id];
    if(!this.picks.from&&this.slot!=="moving")this.slot="from";
    this.change();
  }
  pickInstance(path:string,additive=false){
    const occurrence=this.movedInstance(path);
    if(this.slot==="moving"&&this.instances){
      if(occurrence)this.toggle(occurrence.instance,additive);
      return;
    }
    if(this.slot==="moving")return;
    if(this.slot==="from"&&!this.moving.length&&occurrence)this.get<HTMLSelectElement>("type").value="instances";
    const item=this.occurrences.find(p=>p.path===path);
    if(item)this.select(datumItem(this.scene.id,datumId("frame",path)));
  }
  private transform(path?:string){
    const item=this.occurrences.find(p=>p.path===path);
    return item?this.original.clone().multiply(item.world):this.original;
  }
  private track(item:SelectionItem,fraction=.5){
    return curveMarkers(item,this.bodies,this.sketches,fraction);
  }
  private position(p:Pick):Point|undefined{
    const g=p.ref.geometry,item=p.item;
    let v:Vector3|undefined;
    if(g.type==="origin"||g.type==="datum")return new Vector3().applyMatrix4(this.transform(p.ref.path?.length?"|"+p.ref.path.join("|"):undefined)).toArray();
    if(!item)return;
    if(g.type==="curve"){
      const points=this.track(item,typeof g.at==="string" ? .5 : g.at.percentage/100);
      v=points.get(typeof g.at==="string"?g.at:"midpoint");
    }else if(item.kind==="vertex"){
      const pt=this.bodies.get(item.ref.bodyId)?.vertices.find(v=>v.vertex.vertexId===item.ref.vertexId);
      if(pt)v=new Vector3(...pt.position);
    }else if(item.kind==="face"){
      const body=this.bodies.get(item.ref.bodyId),face=body&&sourceFace(body,item.ref);
      if(body&&face)v=faceStation(body,face)?.origin;
    }else if(item.kind==="sketchPoint"){
      const point=this.sketches.get(item.ref.sketchId)?.points.find(p=>p.entity.id===item.ref.id);
      if(point)v=new Vector3(...point.position);
    }else if(item.kind==="point"){
      const point=this.scene.construction.points.find(p=>p.reference.id===item.ref.id);
      if(point)v=new Vector3(...point.position);
    }else if(item.kind==="axis"){
      const axis=this.scene.construction.axes.find(a=>a.reference.id===item.ref.id);
      if(axis)v=new Vector3(...axis.geometry.origin);
    }else if(item.kind==="plane"){
      const plane=this.scene.construction.planes.find(a=>a.reference.id===item.id);
      if(plane)v=new Vector3(...plane.frame.origin);
    }
    return v?.applyMatrix4(this.transform(item.partPath)).toArray();
  }
  private pick(item:SelectionItem,at?:AlignSnap):Pick|undefined{
    if(!at&&(item.kind==="edge"||item.kind==="sketchCurve")){
      const marks=this.track(item);
      at=marks.has("center")?"center":marks.has("line")&&
        (this.mode==="axisToAxis"||this.mode==="auto"||this.slot!=="from"&&this.slot!=="to")?"line":"midpoint";
    }
    return alignmentPick(item,this.scene,this.bodies,this.sketches,this.parts,this.context,at);
  }
  private clearHover(){this.candidates=[];this.snap=undefined;this.trackKey=""}
  hover(event:PointerEvent,item?:SelectionItem){
    const nearest=()=>{
      let best:Pick|undefined,d=10;
      for(const p of this.candidates)if(p.position){
        const [x,y,w]=this.cb.project(p.position),dist=Math.hypot(event.clientX-x,event.clientY-y);
        if(w>0&&dist<d){best=p;d=dist}
      }
      return best;
    };
    this.snap=nearest();
    if(this.snap)return this.snap.item;
    if(item?.kind==="edge"||item?.kind==="sketchCurve"){
      const key=this.slot+(item.partPath??"")+selectionKey(item);
      if(key!==this.trackKey){
        this.trackKey=key;this.candidates=[];
        for(const [type,position] of this.track(item)){
          if(type==="line" || type!=="center" && this.mode==="axisToAxis" && (this.slot==="from"||this.slot==="to"))continue;
          const p=this.pick(item,type as AlignSnap)!;
          p.position=position.clone().applyMatrix4(this.transform(item.partPath)).toArray();
          this.candidates.push(p);
        }
      }
      this.snap=nearest();
    }else if(this.candidates.length){
      // Keep center targets reachable while crossing the space inside a rim.
      const center=this.candidates.find(p=>p.ref.geometry.type==="curve"&&p.ref.geometry.at==="center");
      if(!center?.position)this.clearHover();
      else{
        const [x,y]=this.cb.project(center.position);
        if(Math.hypot(x-event.clientX,y-event.clientY)>Math.max(28,...this.candidates.map(p=>{
          const [a,b]=this.cb.project(p.position!);return Math.hypot(x-a,y-b)+12;
        })))this.clearHover();
      }
    }
    return item;
  }
  drawMarkers(hovering:boolean){
    if(!this.active)return;
    if(!hovering)this.clearHover();
    if(!this.markers.isConnected)document.getElementById("viewport")!.append(this.markers);
    let count=0;
    const marker=(p:Pick|undefined,role:string,exact?:Point)=>{
      const pos=exact??p?.position;
      if(!pos||!p)return;
      const [x,y,w]=this.cb.project(pos);
      if(w<=0)return;
      const g=p.ref.geometry;
      const type=g.type==="datum"?g.datum==="frame"?"frame":g.datum==="point"?"endpoint":g.datum.length===1?"axis":"plane":
        g.type==="curve"?g.at==="line"?"line":g.at==="center"?"center":g.at==="start"||g.at==="end"?"endpoint":"midpoint":
        g.type==="cylinder"||g.type==="axis"?"axis":g.type==="plane"?"plane":g.type==="point"?"endpoint":"center";
      const el=(this.markers.children[count++] as HTMLElement|undefined)??this.markers.appendChild(document.createElement("span"));
      el.className="align-marker "+(role?"chosen ":"")+(p===this.snap?"snapped":"");
      el.dataset.origin=type;el.dataset.role=role;
      el.style.left=x+"px";el.style.top=y+"px";
      const label=role|| (p===this.snap?alignmentName(g):"");
      if(el.textContent!==label)el.textContent=label;
    };
    for(const p of this.candidates)marker(p,"");
    marker(this.picks.from,"From",this.guide?.from);marker(this.picks.to,"To",this.guide?.to);
    const link=this.markers.style;
    if(this.guide){
      const [x,y,a]=this.cb.project(this.guide.from),[u,v,b]=this.cb.project(this.guide.to);
      link.setProperty("--from-x",x+"px");link.setProperty("--from-y",y+"px");
      link.setProperty("--length",(a>0&&b>0?Math.hypot(u-x,v-y):0)+"px");
      link.setProperty("--direction",Math.atan2(v-y,u-x)+"rad");
    }else link.removeProperty("--length");
    if(this.secondary&&!this.pointOnly&&!this.matchingFrames){
      marker(this.picks.sourceDirection,"From direction");marker(this.picks.targetDirection,"To direction");
    }
    while(this.markers.children.length>count)this.markers.lastChild!.remove();
  }
  private accept(p:Pick){
    if(this.slot==="moving")return;
    if(this.slot==="from"&&!this.moving.length){
      const instance=this.movedInstance(p.item?.partPath??("|"+(p.ref.path??[]).join("|")));
      if(this.instances&&instance)this.moving=[instance.instance];
      else if(!this.instances&&p.item&&this.bodies.get(selectionOwner(p.item))?.kind==="solid"&&p.item.partPath===this.context)this.moving=[selectionOwner(p.item)];
      else if(!this.instances&&instance){
        this.get<HTMLSelectElement>("type").value="instances";this.moving=[instance.instance];
      }
    }
    p.position??=this.position(p);
    this.picks[this.slot]=p;
    if(this.slot==="from")this.slot=this.moving.length?"to":"moving";
    else if(this.slot==="sourceDirection")this.slot="targetDirection";
    this.clearHover();this.change();
  }
  select(item?:SelectionItem,additive=false){
    if(!this.active||!item)return;
    if(item.kind==="body"){
      const occurrence=this.movedInstance(item.partPath);
      if(occurrence){
        if(!this.moving.length)this.get<HTMLSelectElement>("type").value="instances";
        if(this.instances)this.toggle(occurrence.instance,additive);
      }else if(!this.instances&&this.bodies.get(item.id)?.kind==="solid")this.toggle(item.id,additive);
      return;
    }
    const p=this.snap?.item===item?this.snap:this.pick(item);
    if(p)this.accept(p);
  }
  async seed(items:SelectionItem[],keys:string[]=[]){
    this.originalSelection=items;
    const instances=new Set<string>();
    for(const key of keys){
      const [path,id]=key.split("#");
      if(id&&!this.bodies.has(id))continue;
      const occurrence=this.movedInstance(path);
      if(occurrence)instances.add(occurrence.instance);
    }
    if(instances.size){
      this.get<HTMLSelectElement>("type").value="instances";
      this.moving=[...instances];
    }else this.moving=items.filter(item=>item.kind==="body"&&this.bodies.get(item.id)?.kind==="solid").map(selectionOwner);
    for(const item of items.filter(i=>i.kind!=="body").slice(0,2)){
      const key=keys.find(k=>k.endsWith("#"+selectionOwner(item)));
      this.select(key?{...item,partPath:key.split("#")[0]}:item);
    }
    this.change();
  }
  async load(feature:ToolInput){
    if(feature.operation.type!=="align")throw Error("Expected Align");
    this.editFeature=feature.id;
    const input=feature.operation.inputs,objects=input.objects;
    this.get<HTMLSelectElement>("type").value=objects.type;
    this.moving=objects.type==="instances"?objects.instances:objects.bodies.map(b=>b.id);
    this.get<HTMLSelectElement>("mode").value=input.mode??"auto";
    this.get<HTMLInputElement>("copy").checked=!!input.copy;
    this.get<HTMLInputElement>("directions").checked=!!input.sourceDirection;
    this.angle.load(input.rotation??0);this.offset.load(input.offset??0);this.flip=!!input.flip;
    for(const slot of Object.keys(slots) as Slot[]){
      const ref=input[slot];if(!ref)continue;
      const item=alignmentItem(ref,this.scene.id,this.bodies);
      const p:Pick={ref:structuredClone(ref),item};
      this.picks[slot]=p;p.position=this.position(p);
    }
    this.slot="to";this.change();
  }
  private refresh(){
    this.selectors.get("moving")!.show(this.moving.map(id=>this.instances?
      this.occurrences.find(o=>o.instance===id)?.qualifiedName??id:bodyLabel(id,this.bodies)),this.slot==="moving");
    const parent=this.occurrences.find(o=>o.path===this.context);
    const count=parent?this.occurrences.filter(o=>o.part===parent.part).length:1;
    this.get("owner").textContent=count>1?"Changes all "+count+" instances of this Part.":"";
    const point=this.pointOnly;
    for(const slot of Object.keys(slots) as Slot[]){
      const row=this.get(slot);
      const hidden=slot==="rotationAxis"?!point:slot==="sourceDirection"||slot==="targetDirection"?point||this.matchingFrames||!this.secondary:false;
      row.hidden=hidden;
      if(hidden&&this.slot===slot)this.slot="to";
      const p=this.picks[slot],g=p?.ref.geometry;
      const snap=row.querySelector("select")!,percent=row.querySelector("input")!;
      snap.hidden=g?.type!=="curve";percent.hidden=true;
      if(g?.type==="curve"){
        snap.value=typeof g.at==="string"?g.at:"percentage";
        const marks=p?.item&&this.track(p.item);
        for(const option of snap.options)option.hidden=!!marks&&option.value!=="percentage"&&!marks.has(option.value)&&!option.selected;
        if(typeof g.at!=="string"){
          percent.hidden=false;
          if(percent.valueAsNumber!==g.at.percentage&&document.activeElement!==percent)percent.value=String(g.at.percentage);
        }
      }
      const owner=p?.item&&selectionOwner(p.item);
      const instance=p?.ref.path?.length?this.occurrences.find(o=>o.path==="|"+p.ref.path!.join("|")):undefined;
      const label=g?[alignmentName(g),owner&&this.bodies.has(owner)?bodyLabel(owner,this.bodies):"",instance?.label].filter(Boolean).join(", "):"";
      this.selectors.get(slot)!.show(g?[label]:[],this.slot===slot);
    }
    this.get("turn").hidden=point&&!this.picks.rotationAxis;
    this.get("flip").hidden=point;
    this.get("flip").setAttribute("aria-pressed",String(this.flip));
    this.get("directions-row").hidden=point||this.matchingFrames;
    this.get("offset-row").hidden=point;
  }
  private handles(){
    const g=this.guide;
    if(!g?.axis||!g.radial){this.cb.handles();return}
    const normal=new Vector3(...g.axis),radial=new Vector3(...g.radial);
    const handles:ToolHandle[]=[];
    for(const entry of g.mode==="pointToPoint"?[this.angleLabel]:[this.angleLabel,this.offsetLabel]){
      const {element,input,field}=entry;
      const turn=field===this.angle;
      const origin=new Vector3(...g.pivot);
      if(!turn)origin.addScaledVector(normal,-field.value);
      let before=field.expression,previous=field.value;
      handles.push({
        id:turn?"align-rotation":"align-distance",kind:turn?"angle":"length",label:turn?"Rotation":"Offset",
        origin:origin.toArray(),direction:turn?g.radial:g.axis,tangent:turn?normal.clone().cross(radial).toArray():g.radial,
        unit:field.unit,value:field.value,min:-Infinity,max:Infinity,
        revolve:turn?{side:1,radius:0,symmetric:false,compact:true}:undefined,
        inputs:[{element,offset:turn?[0,0]:[-86,-32]}],
        begin:()=>{before=field.expression;previous=field.value},
        change:value=>field.setFromHandle(value,input),
        finish:cancelled=>{if(cancelled){field.load(before,previous);this.change(true)}}
      })
    }
    this.cb.handles(handles);
  }
  private change(live=false){
    this.version++;this.command=undefined;
    this.get("error").textContent="";
    if(!live)this.refresh();
    if(this.active&&!this.running)this.task=this.preview();
    this.cb.changed(live);
  }
  private clearPreview(){
    this.guide=undefined;this.cb.previewInstances();this.cb.preview();this.cb.handles();
  }
  private async preview(){
    const version=this.version,current=()=>this.active&&this.version===version;
    this.running=true;
    try{
      const {from,to,sourceDirection,targetDirection,rotationAxis}=this.picks;
      const directional=!this.pointOnly,secondary=directional&&this.secondary&&!this.matchingFrames;
      if(!from||!to||!this.moving.length||secondary&&(!sourceDirection||!targetDirection)){
        this.clearPreview();return;
      }
      if(directional||rotationAxis)await this.angle.evaluate();
      if(directional)await this.offset.evaluate();
      if(!current())return;
      const command:SolidAlign={
        sceneId:this.scene.id,context:pathIds(this.context),
        objects:this.instances?{type:"instances",instances:this.moving}:{type:"bodies",bodies:this.moving.map(id=>({id,sceneId:this.scene.id}))},
        from:from.ref,to:to.ref,mode:this.mode,copy:this.get<HTMLInputElement>("copy").checked,flip:directional&&this.flip,
        rotation:directional||rotationAxis?this.angle.expression as Formula<AngleUnit>:undefined,
        offset:directional?this.offset.expression as Formula<LengthUnit>:undefined,
        rotationAxis:directional?undefined:rotationAxis?.ref,
        sourceDirection:secondary?sourceDirection?.ref:undefined,targetDirection:secondary?targetDirection?.ref:undefined,
      };
      const result=await this.transport.request("solid.align",{...command,editFeature:this.editFeature,preview:true});
      if(!current())return;
      const op=result.operation;
      if(op.type!=="align"||!op.guide||!op.resolved)throw Error("Missing alignment preview");
      this.command=command;this.guide=op.guide;
      if(command.objects.type==="instances"){
        this.cb.preview();
        this.cb.previewInstances({type:"place",instances:this.moving,copy:!!command.copy,resolved:op.resolved},op.assembly);
      }else{
        this.cb.previewInstances();
        this.cb.preview(this.moving.map(id=>this.bodies.get(id)!),[],{matrix:op.resolved,copy:!!command.copy});
      }
      this.handles();
      this.cb.status("Align preview");
    }catch(error){
      if(current()){
        this.command=undefined;this.clearPreview();
        this.get("error").textContent=error instanceof Error?error.message:String(error);
      }
    }finally{
      this.running=false;
      if(this.active&&version!==this.version)this.task=this.preview();
      else if(this.active)this.cb.changed();
    }
  }
  async apply(){
    if(!this.command||!this.ready)throw Error("Wait for a valid alignment preview");
    return this.transport.request("solid.align",{...this.command,editFeature:this.editFeature});
  }
  async cancel(){this.close(false);await this.task;await this.cb.discardPreview()}
  suspend(){this.active=false;this.version++;this.markers.remove();this.clearHover()}
  resume(){this.active=true;this.change()}
  close(discard=true){
    this.suspend();this.angle.invalidate();this.offset.invalidate();
    if(discard)void this.task?.then(()=>this.cb.discardPreview()).catch(e=>this.cb.status(String(e)));
  }
}
