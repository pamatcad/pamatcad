import { Line3, Vector3 } from "three";
import type { FitDiagnostics } from "@pamatcad/sdk";
import type { WorldPoint } from "../measure-overlay";
import type { BoundarySpan, CurveEndpoint } from "./mesh-surface-boundary";

// Use the same sampled spans for snapping, displaying and following edits.
// The parameter is local to the span, including the closing span of the loop.
export function onBoundary(segments: BoundarySpan[], {segment, parameter}: CurveEndpoint): WorldPoint {
  const span = segments[segment];
  if (span.fractions) {
    const f=span.fractions;
    const j=f.findIndex(t=>t>=parameter);
    if (j<=0) return span[0];
    return new Vector3(...span[j-1]).lerp(new Vector3(...span[j]),(parameter-f[j-1])/(f[j]-f[j-1])).toArray();
  }
  const t = parameter*(span.length-1);
  const i = Math.min(Math.floor(t), span.length-2);
  return new Vector3(...span[i]).lerp(new Vector3(...span[i+1]), t-i).toArray();
}

// Pick order is independent of camera orientation, including when a guide
// doubles back in the view. Insert into the closest span in model space.
export function nearestSpan(segments: BoundarySpan[], position: WorldPoint) {
  const target = new Vector3(...position), edge = new Line3(), closest = new Vector3();
  let best = Infinity;
  let hit: CurveEndpoint = {segment: 0, parameter: 0};
  for (const [segment, span] of segments.entries()) {
    edge.start.fromArray(span[0]);
    for (let i = 1; i < span.length; i++) {
      edge.end.fromArray(span[i]);
      const t = edge.distanceSq() ? edge.closestPointToPointParameter(target, true) : 0;
      const distance = edge.at(t, closest).distanceToSquared(target);
      if (distance < best) {
        best = distance;
        const f=span.fractions;
        hit = {segment, parameter: f ? f[i-1]+t*(f[i]-f[i-1]) : (i-1+t)/(span.length-1)};
      }
      edge.start.copy(edge.end);
    }
  }
  return hit;
}

// Group traces by the rim intervals between existing anchors. In particular,
// many short triangle intersections can describe one fold in the same panel.
export function suggestGuides(rims: BoundarySpan[][], anchors: CurveEndpoint[], diagnostics: FitDiagnostics) {
  const events = [
    ...diagnostics.intersections.filter(path=>path.length).map(path=>({
      point:path.reduce((v,p)=>v.add(new Vector3(...p)),new Vector3()).divideScalar(path.length), label:"Fold"})),
    ...diagnostics.collapsePoints.map(p=>({point:new Vector3(...p), label:"Collapse"})),
  ];
  const breaks=rims.map((_,i)=>anchors.filter(a=>(a.boundaryIndex??0)===i)
    .map(a=>a.segment+a.parameter).sort((a,b)=>a-b));
  const nearest=(point:Vector3)=>{
    const at=(i:number, span:BoundarySpan, segment:number)=>{
      const a={...nearestSpan([span],point.toArray()),segment,boundaryIndex:i};
      const position=new Vector3(...onBoundary(rims[i],a));
      return {a,position,d:position.distanceTo(point)};
    };
    const sides=rims.flatMap((rim,i)=>rim.map((span,j)=>at(i,span,j))).sort((a,b)=>a.d-b.d);
    const first=sides[0];
    if (!first) return;
    const other=sides.find(({a,position})=>{
      if (a.boundaryIndex!==first.a.boundaryIndex) return true;
      if (rims.length>1) return false;
      const v=first.position.clone().sub(point), w=position.clone().sub(point);
      return a.segment!==first.a.segment && v.dot(w)<-0.25*v.length()*w.length();
    }) ?? (rims.length===1 ? sides.find(({a})=>{
      // A collapse can fall exactly on the rim, leaving no opposing vector.
      const distance=Math.abs(a.segment-first.a.segment);
      return distance>1 && distance<rims[0].length-1;
    }) : undefined);
    if (!other || first.position.distanceTo(other.position)<1e-6) return;
    return [first.a,other.a].sort((a,b)=>a.boundaryIndex-b.boundaryIndex || a.segment-b.segment);
  };
  const groups=new Map<string,typeof events>();
  const interval=(a:CurveEndpoint)=>{
    const i=a.boundaryIndex??0;
    const index=breaks[i].findIndex(x=>x>a.segment+a.parameter);
    return i+"/"+(index<0?0:index);
  };
  for (const event of events) {
    const pair=nearest(event.point);
    if (!pair) continue;
    const key=pair.map(interval).join(",");
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(event);
  }
  return [...groups.values()].flatMap(group=>{
    const center=group.reduce((v,e)=>v.add(e.point),new Vector3()).divideScalar(group.length);
    const ends=nearest(center);
    if (!ends) return [];
    // Avoid very short splits near rim vertices. Stay on the same side of
    // every existing guide, including anchors at the closing vertex.
    for (const a of ends) {
      const t=a.parameter*.75+.125;
      const lo=a.segment+Math.min(t,a.parameter), hi=a.segment+Math.max(t,a.parameter);
      if (!breaks[a.boundaryIndex].some(x=>x>=lo && x<=hi)) a.parameter=t;
      const n=rims[a.boundaryIndex].length;
      if (breaks[a.boundaryIndex].some(x=>{
        const gap=Math.abs(x-a.segment-a.parameter);
        return Math.min(gap,n-gap)<1e-5;
      })) return [];
    }
    return [{ends,label:group[0].label,selected:true}];
  });
}
