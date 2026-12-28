import type { ConstructionPlane, FitGeometry, FitGeometryResult, FitMode, FitSelection, Scene, SketchState } from "@pamatcad/sdk";
import type { Point, Viewport } from "../viewport";
import type { WorldPoint } from "../measure-overlay";
import { editorTheme } from "../theme";

export class FitGeometryControls {
  preview?: FitGeometryResult;
  private sections: ConstructionPlane[] = [];
  private local: Point[][] = [];
  private world: WorldPoint[][] = [];
  private frame?: SketchState["frame"];
  private source: HTMLSelectElement;
  private scope: HTMLSelectElement;
  private contour: HTMLSelectElement;
  private from: HTMLInputElement;
  private to: HTMLInputElement;
  private output: HTMLOutputElement;

  constructor(private panel:HTMLElement, private scene:Scene, private viewport:Viewport, private changed:()=>void) {
    this.source=panel.querySelector("#fit-source")!;
    this.scope=panel.querySelector("#fit-scope")!;
    this.contour=panel.querySelector("#fit-contour")!;
    this.from=this.field("from");
    this.to=this.field("to");
    this.output=panel.querySelector("#fit-result")!;
    panel.querySelector("#sketch-fit")!.addEventListener("input",e=>{
      if (e.target===this.source) this.load();
      else {
        if (e.target===this.contour || e.target===this.scope) this.from.value=this.to.value="";
        this.refresh();
      }
    });
    panel.querySelector<HTMLButtonElement>("#fit-reverse")!.onclick=()=>{
      [this.from.value,this.to.value]=[this.to.value,this.from.value];
      this.refresh();
    };
  }

  private field(id:string){return this.panel.querySelector<HTMLInputElement>("#fit-"+id)!;}
  private get section(){return this.sections[this.source.selectedIndex];}

  activate(state:SketchState){
    const frame=this.frame=state.frame;
    const dot=(a:WorldPoint,b:WorldPoint)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
    this.sections=this.scene.construction.planes.filter(({frame:f,contours})=>
      contours?.length && Math.hypot(dot(f.normal,frame.u),dot(f.normal,frame.v))<=1e-12 &&
      Math.abs(dot(f.origin.map((x,i)=>x-frame.origin[i]) as WorldPoint,frame.normal))<=1e-7);
    const names = new Map<string, number>();
    this.source.replaceChildren(...this.sections.map(p => {
      const n = (names.get(p.name) ?? 0) + 1;
      names.set(p.name, n);
      const label = p.name.replace(/^Cross Section(?= |$)/, "Section");
      const option = new Option(n > 1 ? label + " (" + n + ")" : label, p.reference.id);
      option.title = p.name;
      return option;
    }));
    const support = state.sketch.plane;
    if ("id" in support && this.sections.some(p => p.reference.id === support.id)) this.source.value = support.id;
    this.scope.value="all";
    this.load();
  }

  private load(){
    const source=this.section, target=this.frame!;
    this.source.title=source?.name ?? "";
    this.from.value=this.to.value="";
    this.world=(source?.contours??[]).map(path=>path.map(([u,v])=>
      source.frame.origin.map((x,i)=>x+u*source.frame.u[i]+v*source.frame.v[i]) as WorldPoint));
    this.local=this.world.map(path=>path.map(p=>[target.u,target.v].map(axis=>
      axis.reduce((sum,v,i)=>sum+v*(p[i]-target.origin[i]),0)) as Point));
    this.contour.replaceChildren(...this.local.map((_,i)=>new Option("Contour "+(i+1),String(i))));
    this.refresh();
  }

  private get path(){return this.local[this.contour.selectedIndex]??[];}
  private get closed(){
    const p=this.path,a=p[0],b=p.at(-1);
    return !!b && a[0]===b[0] && a[1]===b[1];
  }

  pick(point:Point){
    if (this.scope.value==="all") return;
    let best=12*this.viewport.pixelLength, contour=-1, vertex=-1;
    for (const [index,path] of this.local.entries()) {
      for (let i=1;i<path.length;i++) {
        const a=path[i-1], b=path[i], x=b[0]-a[0], y=b[1]-a[1];
        const t=Math.min(1,Math.max(0,((point[0]-a[0])*x+(point[1]-a[1])*y)/(x*x+y*y)));
        const distance=Math.hypot(point[0]-a[0]-t*x,point[1]-a[1]-t*y);
        if (distance<best) {best=distance;contour=index;vertex=t<0.5?i-1:i;}
      }
    }
    if (contour<0) return;
    if (this.contour.selectedIndex!==contour) this.from.value=this.to.value="";
    this.contour.selectedIndex=contour;
    if (this.scope.value==="interval") {
      if (this.closed && vertex===this.path.length-1) vertex=0;
      if (this.from.value && !this.to.value) this.to.value=String(vertex+1);
      else {this.from.value=String(vertex+1); this.to.value="";}
    }
    this.refresh();
  }

  private selection():FitSelection|undefined {
    if (!this.section) return;
    if (this.scope.value==="all") return "all";
    const contour=this.contour.selectedIndex;
    if (this.scope.value==="contour") return {contour};
    const from=this.from.valueAsNumber-1,to=this.to.valueAsNumber-1;
    if (from!==to && this.from.validity.valid && this.to.validity.valid && Number.isInteger(from) && Number.isInteger(to))
      return {interval:{contour,from,to}};
  }

  input():Omit<FitGeometry,"sketch">|undefined {
    const selection=this.selection(),toleranceMm=this.field("tolerance").valueAsNumber;
    if (!selection || !(toleranceMm>0)) return;
    return {section:this.section.reference,selection,mode:this.field("mode").value as FitMode,toleranceMm,
      fixed:this.field("fixed").checked, dimensions:this.field("dimensions").checked,
      horizontalVertical:this.field("hv").checked,tangency:this.field("tangent").checked};
  }

  refresh(){
    this.preview = undefined;
    this.contour.parentElement!.hidden=this.scope.value==="all";
    this.panel.querySelector<HTMLElement>("#fit-endpoints")!.hidden=this.scope.value!=="interval";
    this.from.max=this.to.max=String(this.path.length-Number(this.closed));
    this.field("hv").disabled=this.field("tangent").disabled=this.field("fixed").checked;
    const selection=this.selection();
    this.output.value=!this.section?"Create a Cross Section in Mesh, then sketch on its plane."
      : !selection?"Pick two different endpoints on a contour." : !this.input()?"Enter a positive tolerance.":"";
    const colors=editorTheme.definition.colors;
    const lines=this.world.map(points=>({points, color:colors.constructionEdge,width:2}));
    const path=this.world[this.contour.selectedIndex];
    if (selection && selection!=="all") {
      let points=path;
      if ("interval" in selection) {
        const {from,to}=selection.interval;
        points=from<to ? path.slice(from,to+1) : this.closed ? path.slice(from,-1).concat(path.slice(0,to+1)) : path.slice(to,from+1);
      }
      lines.push({points,color:colors.highlight,width:4});
    } else if (path && !selection && this.from.value && this.from.validity.valid) {
      const i=this.from.valueAsNumber-1;
      const p=path[i],v=this.frame!.v,d=this.viewport.pixelLength*6;
      lines.push({points:[-d,d].map(t=>p.map((x,k)=>x+t*v[k]) as WorldPoint),color:colors.highlight,width:4});
    }
    this.viewport.setDraftLines(lines,colors.constructionEdge);
    this.changed();
  }
  result(state: SketchState) {
    if (!this.preview) return;
    const {curves, maxDeviationMm} = this.preview;
    const fitted = new Set(curves.map(c => c.id));
    const counts = new Map<string, number>();
    for (const {reference, geometry} of state.entities) {
      if (fitted.has(reference.id)) counts.set(geometry.type, (counts.get(geometry.type) ?? 0) + 1);
    }
    const summary = [...counts].map(([type, count]) => count + " " + type + (count === 1 ? "" : "s")).join(", ");
    const error = maxDeviationMm > 0 && maxDeviationMm < 1e-6 ? "< 0.000001" : Number(maxDeviationMm.toPrecision(4));
    this.output.value = summary + "\nMax sample deviation " + error + " mm";
  }
  clear() {
    this.preview = undefined;
    this.viewport.setDraftLines([],editorTheme.definition.colors.constructionEdge);
  }
}
