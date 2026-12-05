import type { ConstructionPath, Scene } from "@pamatcad/sdk";

// Recreate the reported save files through public commands, including the
// original path-plane attachments. Scale only the profile for valid variants.
export async function reportedSweep(scene: Scene, kind: "spline" | "roundedPolygon" | "roundedCircle", scale=1, offset=0, bendRadius=2) {
  const pathSketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const spine:ConstructionPath={curves:[]};let attachment:ConstructionPath;
  if(kind==="spline"){
    const spline=await pathSketch.primitives.add("spline",{fit:true,points:[
      [-15.841336885922765,6.221490063587015],[-5.190474223930964,10.957691933570484],
      [8.70413625034719,8.931272427326586],[1.1222177462776777,-12.535702065575894],
      [13.0444784160976,-12.6770650208443],[20.26289217804853,-11.890557149903945],
      [18.666424517322255,-17.767651442284052],[10.10147974827614,-22.25630528000027],
      [14.469833928204151,-23.200462160963458],
    ]});
    spine.curves.push({type:"sketch",curve:spline.curves[0]!});attachment=spine;
  }else{
    const x0=-12.181672997237571,x1=14.856698895027629,y0=-16.02382596685884,y1=4.7090814917150645,r=bendRadius;
    const lines=[];
    for(const [from,to]of [
      [[x1-r,y1],[x0+r,y1]],[[x0,y1-r],[x0,y0+r]],
      [[x0+r,y0],[x1-r,y0]],[[x1,y0+r],[x1,y1-r]],
    ]as [number,number][][]){
      const line=await pathSketch.primitives.add("line",{from:from!,to:to!});
      lines.push({type:"sketch" as const,curve:line.curves[0]!});
    }
    for(const [x,y,start,end]of [[x0+r,y1-r,Math.PI/2,Math.PI],[x1-r,y1-r,Math.PI/2,0],
      [x0+r,y0+r,Math.PI,3*Math.PI/2],[x1-r,y0+r,-Math.PI/2,0]]){
      const arc=await pathSketch.primitives.add("arc",{center:[x!,y!],radius:r,start:start!*180/Math.PI,end:end!*180/Math.PI});
      spine.curves.push({type:"sketch",curve:arc.curves[0]!});
    }
    spine.curves.push(...lines);attachment={curves:[lines[kind==="roundedCircle"?1:3]!]};
  }
  await pathSketch.complete();
  const plane=await scene.construction.create({type:"pathPlane",path:attachment,percentage:kind==="spline"?100:50});
  if(!("id"in plane&&plane.operation.type==="construction"&&plane.operation.resolved?.type==="plane"))throw Error("Missing Sweep attachment plane");
  const frame=plane.operation.resolved.frame;
  const sketch=await scene.sketches.create({sceneId:scene.id,id:plane.id});
  let area=0,centroid:[number,number]=[0,0];
  if(kind==="roundedCircle"){
    centroid=[2.233193347133083*scale+offset,0.7287986917146085*scale];
    const radius=1.7252050013981464*scale;area=Math.PI*radius*radius;
    await sketch.primitives.add("circle",{center:centroid,diameter:2*radius});
  }else{
    const points:(readonly[number,number])[]=kind==="spline"?[
      [0,0],[0.5977043808810916,2.109523946563463],[-2.2593899766687215,2.047592026347651],
      [-3.045826301860082,1.0270049176370364],[-2.497797559639329,-0.21357925288079116],
      [-1.2683609853948077,-0.9412228445544812],[-0.2506845622395327,-0.4480822883439544],
    ]:[[-2.539709944751385,1.2525897790055376],[3.5372064917127073,2.1337620856353716],
      [4.897272099447511,-0.9569233425414212],[1.361144682320445,-3.3844095303867308],
      [-2.7570355662983435,-3.1208995165745703]];
    for(let i=0;i<points.length;i++){
      const p=points[i]!,q=points[(i+1)%points.length]!;
      const from:[number,number]=[p[0]*scale+offset,p[1]*scale],to:[number,number]=[q[0]*scale+offset,q[1]*scale];
      await sketch.primitives.add("line",{from,to});
      const cross=from[0]*to[1]-to[0]*from[1];area+=cross/2;
      centroid[0]+=(from[0]+to[0])*cross;centroid[1]+=(from[1]+to[1])*cross;
    }
    centroid=[centroid[0]/(6*area),centroid[1]/(6*area)];area=Math.abs(area);
  }
  await sketch.complete();
  return {spine,profile:await sketch.regions.only(),sketch,frame,area,centroid};
}
