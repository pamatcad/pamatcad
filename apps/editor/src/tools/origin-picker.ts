import { Matrix4, Vector3 } from "three";
import type { AlignGeometry, AlignGuide, AlignReference, AlignSnap, BodyProxy, Parts, Scene, SketchProxy } from "@pamatcad/sdk";
import { datumId, datumItem, datumNames, pathIds, type PartOccurrence } from "../parts";
import { selectionKey, selectionOwner, type SelectionItem } from "../selection";
import { edgeTrack, faceStation, sourceFace } from "./edge-handles";

type Point = [number,number,number];
export type OriginPick = {ref:AlignReference; item?:SelectionItem; position?:Point};
export const snapLabels={start:"Start",end:"End",midpoint:"Midpoint",line:"Line",center:"Center",percentage:"Percentage"};
const labels={origin:"Part origin",axis:"Axis",cylinder:"Cylinder axis",plane:"Plane",faceCenter:"Face center",point:"Point"};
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

export function alignmentPick(item:SelectionItem,scene:Scene,bodies:Map<string,BodyProxy>,sketches:Map<string,SketchProxy>,parts?:Parts,context?:string,at?:AlignSnap):OriginPick|undefined{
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
    geometry=curved?{type:"cylinder",face:item.ref}:at==="center"?{type:"faceCenter",face:item.ref}:{type:"plane",plane:item.ref};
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
  else if(g.type==="plane"||g.type==="cylinder"||g.type==="faceCenter"){
    const f=g.type==="plane"?g.plane:g.face;
    item="id" in f?{kind:"plane",id:f.id}:{kind:"face",ref:f,revision:bodies.get(f.bodyId)?.revision??""};
  }
  if(g.type==="datum")item=datumItem(sceneId,datumId(g.datum,ref.path?.length?"|"+ref.path.join("|"):undefined));
  if(item&&ref.path?.length)item.partPath="|"+ref.path.join("|");
  return item;
}

export class OriginPicker {
  private markers=document.createElement("div");
  private candidates:OriginPick[]=[];
  private snap?:OriginPick;
  private trackKey="";
  private intoContext=new Matrix4();

  constructor(private scene:Scene,private sketches:Map<string,SketchProxy>,private bodies:Map<string,BodyProxy>,
    private project:(point:Point)=>Point,private parts:Parts|undefined,private occurrences:PartOccurrence[],private context?:string){
    this.setOccurrences(occurrences);
    this.markers.className="align-markers";
  }
  dispose(){this.markers.remove();this.clearHover()}
  setOccurrences(occurrences:PartOccurrence[]){
    this.occurrences=occurrences;
    const current=occurrences.find(p=>p.path===this.context);
    if(current)this.intoContext.copy(current.world).invert();
    else this.intoContext.identity();
    this.clearHover();
  }
  transform(path?:string){
    const item=this.occurrences.find(p=>p.path===path);
    const transform=this.intoContext.clone();
    return item?transform.multiply(item.world):transform;
  }
  track(item:SelectionItem,fraction=.5){
    return curveMarkers(item,this.bodies,this.sketches,fraction);
  }
  position(p:OriginPick):Point|undefined{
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
      if(body&&face){
        const station=faceStation(body,face);
        v=g.type==="faceCenter"?station?.center:station?.origin;
      }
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
  pick(item:SelectionItem,at?:AlignSnap){
    if(this.snap?.item===item)return this.snap;
    return alignmentPick(item,this.scene,this.bodies,this.sketches,this.parts,this.context,at);
  }
  clearHover(){this.candidates=[];this.snap=undefined;this.trackKey=""}
  hover(event:PointerEvent,item:SelectionItem|undefined,slot:string,faceCenters:boolean,axisOnly=false){
    const nearest=()=>{
      let best:OriginPick|undefined,d=10;
      for(const p of this.candidates)if(p.position){
        const [x,y,w]=this.project(p.position),dist=Math.hypot(event.clientX-x,event.clientY-y);
        if(w>0&&dist<d){best=p;d=dist}
      }
      return best;
    };
    this.snap=nearest();
    if(this.snap)return this.snap.item;
    const key=item?slot+(item.partPath??"")+selectionKey(item):"";
    if(item?.kind==="face"&&faceCenters){
      if(key===this.trackKey)return item;
      const pick=this.pick(item,"center"),body=this.bodies.get(item.ref.bodyId);
      const face=body&&sourceFace(body,item.ref);
      if(pick?.ref.geometry.type==="faceCenter"&&body&&face){
        this.trackKey=key;this.candidates=[];
        const transform=this.transform(pick.item?.partPath);
        pick.position=faceStation(body,face)?.center.applyMatrix4(transform).toArray();
        if(pick.position)this.candidates.push(pick);
        const boundary=new Set(face.edgeIds);
        for(const edge of body.edges){
          if(edge.pointCount<3||!boundary.has(edge.edge.edgeId))continue;
          const rim:SelectionItem={kind:"edge",ref:edge.edge,partPath:pick.item?.partPath};
          const center=this.track(rim).get("center")?.applyMatrix4(transform);
          if(!center)continue;
          // A disk or concentric rims need just one crosshair.
          if(this.candidates.some(p=>p.position&&center.distanceToSquared(new Vector3(...p.position))<1e-10))continue;
          this.candidates.push({...this.pick(rim,"center")!,position:center.toArray()});
        }
        this.snap=nearest();
        return this.snap?.item??item;
      }
      // Crossing the cylindrical wall of a hole must keep its rim center reachable.
      if(!this.candidates.length)this.trackKey=key;
    }
    if(item?.kind==="edge"||item?.kind==="sketchCurve"){
      if(key!==this.trackKey){
        this.trackKey=key;this.candidates=[];
        for(const [type,position] of this.track(item)){
          if(type==="line" || type!=="center" && axisOnly)continue;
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
        const [x,y]=this.project(center.position);
        if(Math.hypot(x-event.clientX,y-event.clientY)>Math.max(28,...this.candidates.map(p=>{
          const [a,b]=this.project(p.position!);return Math.hypot(x-a,y-b)+12;
        })))this.clearHover();
      }
    }
    return this.snap?.item??item;
  }
  drawMarkers(hovering:boolean,chosen:[OriginPick|undefined,string,Point?][],guide?:AlignGuide){
    if(!hovering)this.clearHover();
    if(!this.markers.isConnected)document.getElementById("viewport")!.append(this.markers);
    let count=0;
    const marker=(p:OriginPick|undefined,role:string,exact?:Point)=>{
      const pos=exact??p?.position;
      if(!pos||!p)return;
      const [x,y,w]=this.project(pos);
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
    for(const [pick,label,position] of chosen)marker(pick,label,position);
    const link=this.markers.style;
    if(guide){
      const [x,y,a]=this.project(guide.from),[u,v,b]=this.project(guide.to);
      link.setProperty("--from-x",x+"px");link.setProperty("--from-y",y+"px");
      link.setProperty("--length",(a>0&&b>0?Math.hypot(u-x,v-y):0)+"px");
      link.setProperty("--direction",Math.atan2(v-y,u-x)+"rad");
    }else link.removeProperty("--length");
    while(this.markers.children.length>count)this.markers.lastChild!.remove();
  }
}
