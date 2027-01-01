import { Line3, Triangle, Vector3 } from "three";
import type { BodyProxy, ConstructionPath, EdgeRef, FaceRef, Formula, FormulaUnit, ProxyFace, Scene, SketchPatternParameters, SketchProxy, SketchState, SolidPatternLayout } from "@pamatcad/sdk";
import { selectionKey } from "../selection";
import { unitScale, type FormulaInput } from "../formula-input";
import positionGrip from "../icons/handle-fillet-position.svg?raw";
import type { ToolHandle } from "../tool-handles";
import arrow from "../icons/handle-edge-distance.svg?raw";
import angle from "../icons/handle-chamfer-angle.svg?raw";

export function sourceFace(body:BodyProxy, ref:FaceRef) {
  const key=selectionKey({kind:"face",ref,revision:body.revision});
  return body.faces.find(face=>("faceKey" in ref && face.faceKeys.includes(ref.faceKey)) ||
    selectionKey({kind:"face",ref:face.face,revision:body.revision})===key);
}

/** Project the area center (or a point on the opening rim) back onto the retained surface. */
export function faceStation(body:BodyProxy, face:ProxyFace, rim?:Vector3) {
  const triangle=new Triangle(), center=new Vector3(), sample=new Vector3();
  const start=face.firstTriangle*3,end=start+face.triangleCount*3;
  const read=(i:number)=>{
    triangle.a.fromArray(body.positions,body.triangles[i]*3);
    triangle.b.fromArray(body.positions,body.triangles[i+1]*3);
    triangle.c.fromArray(body.positions,body.triangles[i+2]*3);
  };
  if(rim)center.copy(rim);
  else {
    let total=0;
    for(let i=start;i<end;i+=3){
      read(i);
      const area=triangle.getArea();
      center.addScaledVector(triangle.getMidpoint(sample),area);total+=area;
    }
    if(!total)return;
    center.divideScalar(total);
  }
  const origin=new Vector3(),normal=new Vector3(),tangent=new Vector3();
  let best=Infinity;
  for(let i=start;i<end;i+=3){
    read(i);
    const distance=triangle.closestPointToPoint(center,sample).distanceToSquared(center);
    if(distance>=best || !triangle.getArea())continue;
    best=distance;origin.copy(sample);
    const weights=triangle.getBarycoord(origin,new Vector3())!;
    normal.set(0,0,0);
    for(let j=0;j<3;j++)normal.addScaledVector(sample.fromArray(body.normals,body.triangles[i+j]*3),weights.getComponent(j));
    if(!normal.lengthSq())triangle.getNormal(normal);
    normal.normalize();
    tangent.subVectors(triangle.b,triangle.a).projectOnPlane(normal).normalize();
    if(distance<1e-14)break;
  }
  if(Number.isFinite(best))return {origin,normal,tangent,center};
}

/** Source-edge samples, before the preview replaces the corner. */
export function edgeTrack(body:BodyProxy | undefined, ref:EdgeRef, supports?:FaceRef[]) {
  // A saved pattern can survive an edge renumbering through its supporting faces.
  if(body && body.revision!==ref.revision && supports?.length){
    const adjacent=supports.map(face=>sourceFace(body,face));
    const matches=body.edges.filter(e=>adjacent.every(face=>face?.edgeIds.includes(e.edge.edgeId)));
    if(matches.length===1)ref=matches[0].edge;
  }
  const edge=body?.edges.find(e=>e.edge.edgeId===ref.edgeId);
  if(!body || !edge || edge.pointCount<2)return;
  const points=Array.from({length:edge.pointCount},(_,i)=>new Vector3().fromArray(body.edgePoints,(edge.firstPoint+i)*3));
  if(edge.closed && !points[0].equals(points[points.length-1]))points.push(points[0]);
  const lengths=[0];
  for(let i=1;i<points.length;i++)lengths.push(lengths[i-1]+points[i].distanceTo(points[i-1]));
  const total=lengths[lengths.length-1];
  if(!total)return;
  const faces=body.faces.filter(face=>face.edgeIds.includes(ref.edgeId));
  const samples=points.map((p,i)=>({point:p.toArray(),at:lengths[i]/total}));
  return {samples, at(position:number,reference?:FaceRef){
    const distance=Math.max(0,Math.min(1,position))*total;
    let i=1;
    while(i<points.length-1 && lengths[i]<distance)i++;
    const a=points[i-1], b=points[i], along=b.clone().sub(a).normalize();
    const origin=a.clone().lerp(b,(distance-lengths[i-1])/(lengths[i]-lengths[i-1] || 1));
    // The third vertex of the nearest boundary triangle points into its face.
    // This also chooses the correct side at a concave edge or an inner rim.
    let reversed=false;
    const directions=faces.map(face=>{
      let best=Infinity;
      const direction=new Vector3(), vertices=[new Vector3(),new Vector3(),new Vector3()];
      for(let j=face.firstTriangle;j<face.firstTriangle+face.triangleCount;j++){
        for(let k=0;k<3;k++)vertices[k].fromArray(body.positions,3*body.triangles[3*j+k]);
        for(let k=0;k<3;k++){
          const v=vertices[k], w=vertices[(k+1)%3];
          const forward=v.distanceToSquared(a)+w.distanceToSquared(b), backward=v.distanceToSquared(b)+w.distanceToSquared(a);
          const score=Math.min(forward,backward);
          if(score>=best)continue;
          best=score;
          if(face===faces[0])reversed=backward<forward;
          direction.subVectors(vertices[(k+2)%3],v).projectOnPlane(along).normalize();
        }
        if(best<1e-14)break;
      }
      return direction;
    });
    if(directions.length!==2 || directions.some(d=>!d.lengthSq()))return;
    if(reference && "faceKey" in reference ? faces[1].faceKeys.includes(reference.faceKey) : directions[1].z<directions[0].z)
      directions.reverse();
    const [first,second]=directions;
    return {origin,along,first,second,reversed};
  }};
}

/** Use the directed proxy curves for picking and drawing. The kernel evaluates the exact percentage. */
export function pathTrack(source:ConstructionPath,scene:Scene,sketches:Map<string,SketchProxy>,bodies:Map<string,BodyProxy>,
  guide:HTMLElement, pattern?:{sketch?:SketchState}) {
  // Extend both ends from the first directed curve, matching the path traversal in the kernel.
  const curves=source.curves.map((c,i)=>{
    if(c.type==="helix")return scene.construction.helices.find(h=>h.reference.id===c.helix.id)?.points;
    if(c.type==="sketch")return sketches.get(c.curve.sketchId)?.curves.find(s=>s.entity.id===c.curve.id)?.points;
    const edge=edgeTrack(bodies.get(c.edge.bodyId),c.edge,pattern ? c.faces : undefined);
    // Proxy samples use increasing curve parameters. The solid uses the first face's edge winding.
    const points=edge?.samples.map(p=>p.point);
    if(pattern && i===0 && edge?.at(0)?.reversed)points?.reverse();
    return points;
  }).map(line=>line?.map(p=>new Vector3(...p))??[]);
  if(!curves.length || curves.some(c=>c.length<2))return;
  const path=curves.shift()!;
  const first=source.curves[0];
  const geometry=first.type==="sketch" ? pattern?.sketch?.entities.find(e=>e.reference.id===first.curve.id)?.geometry : undefined;
  // Display samples of a clockwise sketch arc can run opposite to its defining endpoints.
  if(geometry?.type==="arc" && first.type==="sketch"){
    const from=sketches.get(first.curve.sketchId)?.points.find(p=>p.entity.id===geometry.from);
    if(from){
      const start=new Vector3(...from.position);
      if(start.distanceToSquared(path.at(-1)!)<start.distanceToSquared(path[0]))path.reverse();
    }
  }
  const seam=path[0];
  const near=(a:Vector3,b:Vector3)=>a.distanceToSquared(b)<1e-12;
  while(curves.length){
    const i=curves.findIndex(c=>[c[0],c[c.length-1]].some(p=>near(p,path[0])||near(p,path[path.length-1])));
    if(i<0)return;
    const [c]=curves.splice(i,1);
    if(near(c[0],path[path.length-1]) || near(c[c.length-1],path[path.length-1])){
      if(!near(c[0],path[path.length-1]))c.reverse();
      path.push(...c.slice(1));
    }else{
      if(!near(c[c.length-1],path[0]))c.reverse();
      path.unshift(...c.slice(0,-1));
    }
  }
  if(source.reverse)path.reverse();
  const closed=near(path[0],path.at(-1)!);
  const slide:{point:[number,number,number];at:number}[]=[];
  const orient=(start?:Vector3,reference?:Vector3,tangent?:Vector3)=>{
    if(start && closed){
      // Closed chains may have been extended at either end. Keep the kernel's seam.
      path.pop();
      const seam=path.reduce((best,p,i)=>p.distanceToSquared(start)<path[best].distanceToSquared(start)?i:best,0);
      if(seam)path.push(...path.splice(0,seam));
      path.push(path[0]);
    }else if(start && start.distanceToSquared(path.at(-1)!)<start.distanceToSquared(path[0]))path.reverse();
    let length=0;
    for(let i=0;i<path.length;i++){
      if(i)length+=path[i].distanceTo(path[i-1]);
      slide[i]={point:path[i].toArray(),at:length};
    }
    if(!length)return false;
    for(const sample of slide)sample.at/=length;
    if(closed && reference){
      // Match the evaluated plane tangent, or the quarter point on paths without a tangent.
      const line=new Line3(),point=new Vector3();
      let best=Infinity,reverse=false;
      for(let i=1;i<path.length;i++){
        line.set(path[i-1],path[i]);
        const t=line.closestPointToPointParameter(reference,true);
        const gap=line.at(t,point).distanceToSquared(reference);
        if(gap>=best)continue;
        best=gap;
        reverse=tangent ? line.delta(point).dot(tangent)<0 : slide[i-1].at+t*(slide[i].at-slide[i-1].at)>.5;
      }
      if(reverse){
        path.reverse();slide.reverse();
        for(const sample of slide)sample.at=1-sample.at;
      }
    }
    if(source.curves.length===1 && geometry?.type==="arc")return geometry.radius*Math.abs(geometry.end-geometry.start);
    if(source.curves.length===1 && geometry?.type==="circle")return geometry.radius*2*Math.PI;
    return length;
  };
  const input:NonNullable<ToolHandle["inputs"]>[number]={element:guide,offset:[0,0],draw:project=>{
    const p=project(path[0].toArray()),line=path.map(v=>project(v.toArray()).toArray()).join(" ");
    for(const segment of guide.querySelectorAll("polyline"))segment.setAttribute("points",line);
    const start=guide.querySelector("svg > circle")!;
    start.setAttribute("cx",String(p.x));start.setAttribute("cy",String(p.y));
  }};
  return {path,slide,input,closed,orient,seam};
}

export function edgeField(id:string, prefix:string, field:FormulaInput, resize:()=>void) {
  const element=document.createElement("label"), input=document.createElement("textarea");
  element.className="edge-field";element.textContent=prefix;
  input.id=id;input.rows=1;element.append(input);
  field.bind(input,resize);
  return {element,input,field};
}

export function edgeDimension(id:string,label:string,entry:ReturnType<typeof edgeField>,origin:Vector3,direction:Vector3,
  tangent:Vector3,edge:NonNullable<ToolHandle["edge"]>,factor=1):ToolHandle {
  const {element,input,field}=entry,angular=field.dimension==="angle";
  input.setAttribute("aria-label",label+" formula");input.dataset.tooltip=label;
  const min=edge.signed ? -Infinity : angular ? .1 : edge.dimension ? .0001 : .001, max=angular ? 179.9 : Infinity;
  return {id,label,origin:origin.toArray(),direction:direction.toArray(),tangent:tangent.toArray(),
    kind:angular?"angle":"length",value:field.value,unit:field.unit,factor,min,max,edge,
    artwork:angular?angle:arrow,inputs:[{element,offset:[0,0]}],
    change:value=>field.setFromHandle(Math.min(max,Math.max(min,value)),input)};
}

/** The pattern tools resolve their own geometry. Their grips share the same formula and drag semantics. */
export function patternHandles(p: SketchPatternParameters | Exclude<SolidPatternLayout,{type:"transform"}>,
  marker: ToolHandle, fields: Map<string,FormulaInput>, canvas: Map<string,ReturnType<typeof edgeField>>,
  { directions, radius = 0, track, preview = true }: {
    directions?: (Vector3 | undefined)[]; radius?: number;
    track?: ReturnType<typeof pathTrack>; preview?: boolean;
  }): ToolHandle[] {
  // Read the evaluated preview without replacing the expression currently being typed.
  const value = (f: Formula<FormulaUnit>) => typeof f === "object" ? f.computed.value * unitScale[f.computed.unit] : Number(f);
  const field = (key: string, prefix: string, label: string, formula: Formula<FormulaUnit>) => {
    let entry = canvas.get(key);
    if (!entry) {
      entry = edgeField("pattern-canvas-" + key, prefix, fields.get("pattern-" + key) ?? fields.get(key)!, () => {});
      canvas.set(key, entry);
    }
    if (typeof formula === "object" && entry.field.expression === formula.expression &&
        document.activeElement !== entry.input && document.activeElement !== entry.field.input) {
      entry.field.load(formula);
    }
    entry.element.firstChild!.textContent = prefix;
    entry.input.setAttribute("aria-label", label + " formula");
    entry.input.dataset.tooltip = label;
    return entry;
  };
  if (p.type === "alongLine" || p.type === "line") {
    if (!track) return [];
    const length = track.orient(track.closed ? track.seam : undefined);
    if (!length) return [];
    const {path,slide} = track;
    const spacing = p.mode === "spacing", limit = length / (spacing ? value(p.count) : 1);
    if (!Number.isFinite(limit) || limit <= 0) return [];
    const distance = preview ? value(p.distance) : limit;
    for (const sample of slide) sample.at *= length;
    const j = slide.findIndex(sample => sample.at >= Math.min(length, distance));
    if (j < 1) return [];
    const t = (Math.min(distance,length) - slide[j-1].at) / (slide[j].at - slide[j-1].at);
    const point = path[j-1].clone().lerp(path[j],t);
    const label = spacing ? "Path spacing" : "Total path length";
    const entry = field("distance",spacing ? "Spacing" : "Total",label,p.distance);
    marker.origin = path[0].toArray();
    marker.inputs!.push(track.input);
    return [marker, {
      id:"pattern-distance", label, kind:"length", unit:entry.field.unit, value:distance, min:.001, max:limit,
      origin:point.toArray(), direction:path[j].clone().sub(path[j-1]).normalize().toArray(), tangent:marker.direction,
      edge:{slide}, artwork:positionGrip, inputs:[{element:entry.element,offset:[0,0]}],
      change:v => entry.field.setFromHandle(Math.min(limit,Math.max(.001,v)),entry.input),
    }];
  }

  const handles = [marker], normal = new Vector3(...marker.direction);
  if (p.type === "grid" || p.type === "rectangular") {
    const origin = new Vector3(...marker.origin);
    p.directions.forEach((d,i) => {
      const direction = directions?.[i];
      if (!direction?.lengthSq()) return;
      direction.normalize().multiplyScalar(d.reverse ? -1 : 1);
      for (const side of ["positive","negative"] as const) {
        const settings = d[side];
        if (!settings || !value(settings.count)) continue;
        const sign = side === "positive" ? 1 : -1;
        const key = p.type === "grid" ? `length-${i}-${side}` :
          (i ? "second" : "axis") + (sign > 0 ? "Length" : "BackLength");
        const label = `Direction ${i+1} ${side} ${p.mode === "spacing" ? "spacing" : "total length"}`;
        const prefix = p.directions.length === 1 && !d.negative ? (p.mode === "spacing" ? "Spacing" : "Total")
          : `D${i+1}${d.negative ? sign > 0 ? "+" : "−" : ""}`;
        const grip = edgeDimension((p.type === "grid" ? "sketch-pattern-" : "solid-pattern-") + key,label,field(key,prefix,label,settings.length),origin,
          direction.clone().multiplyScalar(sign),normal,{hideStation:true});
        grip.value = value(settings.length);
        handles.push(grip);
      }
    });
    return handles;
  }

  const radial = new Vector3(...marker.tangent);
  const tangent = normal.cross(radial), count = value(p.count);
  const full = p.mode === "full", both = !full && count > 1;
  const start = full ? 0 : value(p.startAngle!), end = both ? value(p.endAngle!) : start;
  for (const key of full ? ["count"] : both ? ["end","start"] : ["start"]) {
    const first = key === "start", side = first && both ? 2 : 1;
    const label = full ? "Circular pattern count" : first ? "Start angle" : "End angle";
    const entry = field(key,full ? "Copies" : first ? "Start" : "End",label,full ? p.count : first ? p.startAngle! : p.endAngle!);
    const other = first ? end : start;
    handles.push({
      id:"pattern-" + key, label, kind:"angle", origin:marker.origin, direction:radial.toArray(), tangent:tangent.toArray(),
      unit:entry.field.unit, value:full ? count : first ? start : end,
      min:full ? 0 : both ? other-360 : -Infinity, max:full ? 10000 : both ? other+360 : Infinity,
      revolve:{radius,side,symmetric:false,from:both ? start : undefined,evenSpacing:full},
      inputs:[{element:entry.element,offset:[0,0]}], change:v => entry.field.setFromHandle(v,entry.input),
    });
  }
  return handles;
}
