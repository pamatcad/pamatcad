import type { LoftConnection } from "@pamatcad/sdk";

type XYZ = [number, number, number];
export type ProjectLoftPoint = (point: XYZ) => [number, number, number];

function wrap(value: number) {
  const result = value - Math.floor(value);
  return result < 1e-10 || result > 1 - 1e-10 ? 0 : result;
}

export function profileTrack(row: LoftConnection[]) {
  const open = row.at(-1)?.parameter === 1;
  const samples = row.flatMap((point, i) => {
    const next = row[(i+1)%row.length];
    const width = wrap(next.parameter-point.parameter) || 1;
    const points = [point.position, ...(point.samples ?? [])];
    return points.map((position, j) => ({
      parameter:open ? point.parameter+width*j/points.length : wrap(point.parameter+width*j/points.length), position,
      stop:j===0,
    }));
  }).sort((a,b)=>a.parameter-b.parameter);
  return {
    samples,
    nearest(screen: ReturnType<ProjectLoftPoint>[], x: number, y: number) {
      let best = Infinity, at = 0, snapDistance = 5, snap: number | undefined;
      for (const [i,a] of samples.entries()) {
        if(open && i===samples.length-1)break;
        const b=samples[(i+1)%samples.length];
        const [ax,ay,aw]=screen[i], [bx,by,bw]=screen[(i+1)%samples.length];
        const dx=bx-ax, dy=by-ay;
        const fromStart=Math.hypot(x-ax,y-ay);
        if(a.stop && fromStart<snapDistance){snapDistance=fromStart;snap=a.parameter;}
        const t=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy || 1)));
        const distance=Math.hypot(x-ax-t*dx,y-ay-t*dy);
        if(distance>=best)continue;
        best=distance;
        // Interpolate the boundary parameter in world space under a perspective camera.
        const fraction=t*aw/((1-t)*bw+t*aw);
        at=open ? a.parameter+fraction*(b.parameter-a.parameter) : wrap(a.parameter+fraction*(wrap(b.parameter-a.parameter) || 1));
      }
      return snap ?? at;
    },
    position(parameter: number): XYZ {
      if(open && parameter>=1)return samples.at(-1)!.position;
      let low=0, high=samples.length;
      while(low<high){
        const mid=(low+high)>>>1;
        if(samples[mid].parameter<=parameter)low=mid+1;else high=mid;
      }
      const a=samples[(low+samples.length-1)%samples.length], b=samples[low%samples.length];
      const t=wrap(parameter-a.parameter)/(wrap(b.parameter-a.parameter) || 1);
      return a.position.map((v,i)=>v+(b.position[i]-v)*t) as XYZ;
    },
  };
}

export function draggedPairing(points: LoftConnection[], active: LoftConnection, parameter: number, group: boolean) {
  const shift=parameter-active.parameter;
  if (points.at(-1)?.parameter===1) {
    const pairs=points.map((p,i):[number,number]=>[p.source,
      i>0 && i<points.length-1 && !p.guided && (group || p===active) ? p.parameter+shift : p.parameter]);
    if (pairs.some((p,i)=>i>0 && p[1]-pairs[i-1][1]<1e-7))return;
    return pairs;
  }
  const pairs=points.map((p):[number,number]=>[p.source,
    !p.guided && (group || p===active) ? wrap(p.parameter+shift) : p.parameter]);
  // One trip around the target boundary must still visit the points in source order.
  if(pairs.length>1){
    let turn=0;
    for(const [i,pair] of pairs.entries()){
      const distance=wrap(pairs[(i+1)%pairs.length][1]-pair[1]);
      if(distance<1e-7)return;
      turn+=distance;
    }
    if(Math.abs(turn-1)>1e-7)return;
  }
  return pairs;
}
