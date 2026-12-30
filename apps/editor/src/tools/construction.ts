import type { ToolInput } from "../tool-window";
import * as T from "three";
import type { Scene, BodyProxy, SketchProxy, ConstructionDefinition, ConstructionGuide, ConstructionGeometry, ConstructionCurve, ConstructionPointInput, SketchSupport, RevolveAxis, Formula, LengthUnit, AngleUnit, ScalarUnit } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { GeometrySelector, selectGeometry } from "../geometry-selector";
import { accepts, type SelectionItem, type SelectionFilter } from "../selection";
import type { ToolHandle } from "../tool-handles";
import { edgeField, pathTrack, sourceFace } from "./edge-handles";
import pivot from "../icons/handle-sketch-pivot.svg?raw";
import depthArrow from "../icons/handle-extrude-depth.svg?raw";
import positionGrip from "../icons/handle-fillet-position.svg?raw";
import pathGuide from "../icons/handle-sweep-path.svg?raw";
import planeGuide from "../icons/handle-plane-guide.svg?raw";
import reverseIcon from "../icons/reverse-direction.svg?raw";
import planeIcon from "../icons/construction-plane.svg?raw";
import axisIcon from "../icons/construction-axis.svg?raw";
import pointIcon from "../icons/construction-point.svg?raw";

type Kind = ConstructionDefinition["type"];
export const constructionTools: Record<Kind, {name:string; group:"plane"|"axis"|"point"; input:string; filter:SelectionFilter; reference?:string; value?:"Offset"|"Angle"|"Percentage"; count?:number}> = {
  offsetPlane:{name:"Offset plane",group:"plane",input:"Plane or planar face",filter:"support",value:"Offset"},
  anglePlane:{name:"Plane at angle",group:"plane",input:"Straight line or axis",filter:"axis",reference:"Reference plane",value:"Angle"},
  tangentPlane:{name:"Tangent plane",group:"plane",input:"Cylindrical face",filter:"faces",value:"Angle"},
  midplane:{name:"Midplane",group:"plane",input:"Straight line",filter:"curves"},
  threePointPlane:{name:"Plane through three points",group:"plane",input:"Three points",filter:"points",count:3},
  pathPlane:{name:"Plane at path",group:"plane",input:"Path",filter:"curves",value:"Percentage"},
  circleAxis:{name:"Axis through circle / cylinder",group:"axis",input:"Circle, circular cap or cylindrical face",filter:"circle"},
  twoPointAxis:{name:"Axis through two points",group:"axis",input:"Two points",filter:"points",count:2},
  normalAxis:{name:"Axis perpendicular to plane",group:"axis",input:"Point",filter:"points",reference:"Plane or planar face"},
  midpoint:{name:"Midpoint",group:"point",input:"Straight line",filter:"curves"},
  pathPoint:{name:"Point at path",group:"point",input:"Path",filter:"curves",value:"Percentage"},
};
const icons={plane:planeIcon,axis:axisIcon,point:pointIcon};
const toolIcons = import.meta.glob<string>("../icons/construction-tool-*.svg", { query: "?raw", import: "default", eager: true });
export function initConstructionRibbon(start:(kind:Kind)=>void) {
  const toolbar=document.querySelector("#construction-ribbon .tools")!;
  for(const [kind,spec] of Object.entries(constructionTools)) {
    const button=document.createElement("button");button.type="button";button.disabled=true;
    button.dataset.construction=kind;button.dataset.tooltip=button.dataset.tooltipName=spec.name;button.dataset.tooltipCommand="scene.construction.create";
    button.setAttribute("aria-label",spec.name);
    button.innerHTML=toolIcons[`../icons/construction-tool-${kind.replace(/[A-Z]/g,c=>"-"+c.toLowerCase())}.svg`];
    button.querySelector("svg")!.setAttribute("aria-hidden","true");
    const label=document.createElement("span");label.className="ribbon-command-label";label.textContent=spec.name;button.append(label);
    button.onclick=()=>start(kind as Kind);toolbar.append(button);
  }
}

type Callbacks={changed(live?: boolean): void; discardPreview(): Promise<void>;preview(geometry?:ConstructionGeometry,start?:[number,number,number],extent?:ArrayLike<number>):void;handles(items?:ToolHandle[]):void;status(message:string):void};
export class ConstructionTool {
  private items:Record<string,SelectionItem[]>={source:[],reference:[]};
  private slot="source";
  private selectors=new Map<string,GeometrySelector>();
  private field:FormulaInput;
  private canvasField:ReturnType<typeof edgeField>;
  private pivot=document.createElement("span");
  private dial=document.createElement("span");
  private guideArt=document.createElement("div");
  private track?:ReturnType<typeof pathTrack>;
  private cylinder?:{low:number;high:number};
  private version=0;private validVersion=-1;private active=true;private disposed=false;
  private previewTask?:Promise<void>;private request?:ConstructionDefinition;private saved?:ConstructionDefinition;
  private sourceChanged=false;private referenceChanged=false;private reverse=false;
  private geometry?:ConstructionGeometry;
  private guide?:ConstructionGuide;
  pending=false;editFeature?:string;
  constructor(readonly panel:HTMLElement,private scene:Scene,readonly kind:Kind,private sketches:Map<string,SketchProxy>,private bodies:Map<string,BodyProxy>,private callbacks:Callbacks) {
    const spec=constructionTools[kind];panel.querySelector("h2")!.innerHTML=icons[spec.group];panel.querySelector("h2")!.append(spec.name);
    const root=panel.querySelector("#construction-selectors")!;
    for(const [slot,label] of [["source",spec.input],...(spec.reference?[["reference",spec.reference]]:[])]) {
      const section=document.createElement("div");section.className="extrude-section construction-selector";
      section.innerHTML=`<h3>${label}</h3><div class="tool-pick-row"><div class="extrude-pick-group"><button type="button" id="pick-${slot}" class="extrude-pick" aria-label="${label}"><span class="extrude-pick-icon" aria-hidden="true"></span><span class="extrude-pick-label">Select ${label.toLowerCase()}…</span><span class="extrude-pick-change" hidden>Change</span></button><button type="button" id="clear-${slot}" class="extrude-clear" aria-label="Clear ${label.toLowerCase()}" data-tooltip="Clear ${label.toLowerCase()}">×</button></div></div>`;
      root.append(section);
      this.selectors.set(slot,new GeometrySelector(panel,slot,()=>{this.slot=slot;this.update();this.callbacks.changed();},()=>{this.items[slot]=[];this.slot=slot;this.changedSelection();},item=>item.kind==="plane"?scene.construction.planes.find(p=>p.reference.id===item.id)?.name:item.kind==="axis"?scene.construction.axes.find(a=>a.reference.id===item.ref.id)?.name:item.kind==="point"?scene.construction.points.find(p=>p.reference.id===item.ref.id)?.name:undefined));
    }
    const input=panel.querySelector<HTMLTextAreaElement>("#construction-value")!;
    panel.querySelector<HTMLElement>("#construction-value-label")!.hidden=!spec.value;
    panel.querySelector("#construction-value-name")!.textContent=spec.value==="Percentage"?"Position (%)":spec.value??"";
    input.value=spec.value==="Offset"?"10":spec.value==="Angle"?"45":"50";
    this.field=new FormulaInput(input,spec.value==="Offset"?"length":spec.value==="Angle"?"angle":"scalar",scene,()=>this.change(true));
    this.canvasField=edgeField("construction-canvas-value",this.isPath?"%":spec.value==="Angle"?"∠":"D",this.field,()=>{});
    this.canvasField.input.setAttribute("aria-label",spec.name+" formula");
    if(this.isPath)this.canvasField.element.classList.add("path-percentage");
    for(const marker of [this.pivot,this.dial]){
      marker.className="construction-pivot";marker.innerHTML=pivot;marker.setAttribute("aria-hidden","true");
    }
    // The first picked point is also the plane's preview origin.
    if(kind==="threePointPlane")this.pivot.style.color="var(--measure-selection)";
    this.guideArt.className=this.isPath?"sweep-path-guide":"plane-guides";
    this.guideArt.innerHTML=this.isPath?pathGuide:planeGuide;
    this.guideArt.classList.toggle("tangent",kind==="tangentPlane");
    const reverse=panel.querySelector<HTMLButtonElement>("#construction-reverse")!;reverse.innerHTML=reverseIcon;reverse.hidden=!this.isPath;
    if (this.isPath) root.querySelector(".tool-pick-row")!.append(reverse);
    reverse.onclick=()=>{this.reverse=!this.reverse;reverse.setAttribute("aria-pressed",String(this.reverse));this.change();};
    this.update();
  }
  get profiles():SelectionItem[]{return [];}
  get selection(){return this.items[this.slot]!;}
  get ready(){return !this.pending&&this.validVersion===this.version&&!!this.request;}
  get filter():SelectionFilter{return this.slot==="reference"?"support":constructionTools[this.kind].filter;}
  get isPath(){return this.kind==="pathPlane"||this.kind==="pathPoint";}
  private changedSelection(){if(this.slot==="source")this.sourceChanged=true;else this.referenceChanged=true;this.change();}
  async seed(items:SelectionItem[]){for(const item of items)if(accepts(this.filter,item)){await this.select(item,false);break;}this.change();}
  async select(item?:SelectionItem | SelectionItem[],additive=false){
    const items = Array.isArray(item) ? item : item ? [item] : [];
    if(this.disposed||items.some(i=>!accepts(this.filter,i)))return;
    const count=this.slot==="source"?constructionTools[this.kind].count:undefined;
    const current=this.items[this.slot]!;
    this.items[this.slot]=selectGeometry(current,items,count?additive||current.length<count:additive,this.slot==="source"&&(this.isPath||!!count),Array.isArray(item));
    if(count&&this.items[this.slot]!.length>count)this.items[this.slot]=this.items[this.slot]!.slice(-count);
    this.changedSelection();
  }
  private update(){
    for(const [slot,selector]of this.selectors)selector.update(this.items[slot]!,slot===this.slot,this.sketches,this.bodies,undefined,this.kind==="anglePlane"&&slot==="reference"?"Automatic":undefined);
    this.panel.querySelector("#selection-hint")!.textContent=this.isPath?"Double-click a curve for its tangent chain. Shift-click adds curves. Reverse changes the start.":this.kind==="anglePlane"?"At 0°, use the sketch plane or the plane closest to XY containing the line (XZ for vertical lines). Pick a reference plane to override.":"Select "+(this.slot==="reference"?constructionTools[this.kind].reference:constructionTools[this.kind].input)?.toLowerCase()+".";
  }
  private support(item?:SelectionItem):SketchSupport {
    if(item?.kind==="plane"){const p=this.scene.construction.planes.find(p=>p.reference.id===item.id);if(p)return p.reference;}
    if(item?.kind==="face")return item.ref;throw Error("Select a plane or planar face.");
  }
  private curve(item?:SelectionItem):ConstructionCurve {
    if(item?.kind==="helix")return {type:"helix",helix:{sceneId:this.scene.id,id:item.id}};if(item?.kind==="sketchCurve")return {type:"sketch",curve:item.ref};if(item?.kind==="edge")return {type:"edge",edge:item.ref};throw Error("Select a curve.");
  }
  private point(item?:SelectionItem):ConstructionPointInput {
    if(item?.kind==="point")return {type:"construction",point:item.ref};if(item?.kind==="sketchPoint")return {type:"sketch",point:item.ref};if(item?.kind==="vertex")return {type:"vertex",vertex:item.ref};throw Error("Select a point.");
  }
  private line(item?:SelectionItem):RevolveAxis {
    if(item?.kind==="axis")return {type:"construction",axis:item.ref};if(item?.kind==="sketchCurve")return {type:"sketchLine",line:item.ref};if(item?.kind==="edge")return {type:"edge",edge:item.ref};throw Error("Select a straight line or axis.");
  }
  private async build():Promise<ConstructionDefinition>{
    if(constructionTools[this.kind].value)await this.field.evaluate();
    const source=this.items.source!,first=source[0],reference=this.items.reference![0],value=this.field.expression;
    let next:ConstructionDefinition;
    switch(this.kind){
      case "offsetPlane":next={type:this.kind,support:this.support(first),offset:value as Formula<LengthUnit>};break;
      case "anglePlane":next={type:this.kind,line:this.line(first),referencePlane:reference?this.support(reference):null,angle:value as Formula<AngleUnit>};break;
      case "tangentPlane":if(first?.kind!=="face")throw Error("Select a cylindrical face.");next={type:this.kind,face:first.ref,angle:value as Formula<AngleUnit>};break;
      case "midplane":case "midpoint":next={type:this.kind,line:this.curve(first)};break;
      case "threePointPlane":next={type:this.kind,points:[this.point(source[0]),this.point(source[1]),this.point(source[2])]};break;
      case "pathPlane":case "pathPoint":if(!source.length)throw Error("Select a path.");next={type:this.kind,path:{curves:source.map(i=>this.curve(i)),reverse:this.reverse},percentage:value as Formula<ScalarUnit>};break;
      case "circleAxis":next={type:this.kind,source:first?.kind==="face"?{type:"face",face:first.ref}:{type:"curve",curve:this.curve(first)}};break;
      case "twoPointAxis":next={type:this.kind,points:[this.point(source[0]),this.point(source[1])]};break;
      case "normalAxis":next={type:this.kind,point:this.point(first),support:this.support(reference)};break;
    }
    // Keep bound semantic supports while editing only a formula or another slot.
    if(this.saved&&!this.sourceChanged){const old=this.saved;for(const key of ["line","points","point","source","face","path",...(this.kind==="offsetPlane"?["support"]:[])])if(key in old)Object.assign(next,{[key]:(old as unknown as Record<string,unknown>)[key]});}
    if(this.saved&&!this.referenceChanged){for(const key of this.kind==="normalAxis"?["support"]:this.kind==="anglePlane"?["referencePlane"]:[])Object.assign(next,{[key]:(this.saved as unknown as Record<string,unknown>)[key]});}
    if("path" in next)next.path={...next.path,reverse:this.reverse};
    return next;
  }
  async load(feature: ToolInput){
    if(feature.operation.type!=="construction")throw Error("Expected a construction feature");this.editFeature=feature.id;
    const d=feature.operation.definition;this.saved=d;
    const curve=(c:ConstructionCurve):SelectionItem=>c.type==="helix"?{kind:"helix",id:c.helix.id}:c.type==="sketch"?{kind:"sketchCurve",ref:c.curve}:{kind:"edge",ref:c.edge};
    const point=(p:ConstructionPointInput):SelectionItem=>p.type==="construction"?{kind:"point",ref:p.point}:p.type==="sketch"?{kind:"sketchPoint",ref:p.point}:{kind:"vertex",ref:p.vertex};
    const support=(s:SketchSupport):SelectionItem=>"id" in s?{kind:"plane",id:s.id}:{kind:"face",ref:s,revision:""};
    if("support" in d)this.items[this.kind==="offsetPlane"?"source":"reference"]=[support(d.support)];
    if("referencePlane" in d&&d.referencePlane)this.items.reference=[support(d.referencePlane)];
    if("points" in d)this.items.source=d.points.map(point);
    if("point" in d)this.items.source=[point(d.point)];
    if("face" in d)this.items.source=[{kind:"face",ref:d.face,revision:""}];
    if("line" in d){const l=d.line;this.items.source=[l.type==="construction"?{kind:"axis",ref:l.axis}:l.type==="global"?{kind:"axis",ref:this.scene.construction.builtin.axes[l.axis]}:l.type==="sketchLine"?{kind:"sketchCurve",ref:l.line}:curve(l)];}
    if("path" in d){this.items.source=d.path.curves.map(curve);this.reverse=d.path.reverse??false;}
    if("source" in d)this.items.source=[d.source.type!=="curve"?{kind:"face",ref:d.source.face,revision:""}:curve(d.source.curve)];
    if("offset" in d)this.field.load(d.offset);if("angle" in d)this.field.load(d.angle);if("percentage" in d)this.field.load(d.percentage);
    this.panel.querySelector("#construction-reverse")!.setAttribute("aria-pressed",String(this.reverse));this.change();
  }
  private change(live = false) {
    this.version++;
    this.validVersion = -1;
    this.update();
    if (!live) {
      this.track=undefined;this.cylinder=undefined;this.callbacks.handles();
      this.callbacks.changed();
    }
    if (!this.pending) this.previewTask = this.preview();
  }
  private async preview(){
    if(this.pending||!this.active||this.disposed)return;const version=this.version;this.pending=true;this.callbacks.changed(true);
    try{
      const definition=await this.build();if(version!==this.version||!this.active||this.disposed)return;
      const options={preview:true,editFeature:this.editFeature};
      const track=!this.track && "path" in definition
        ? pathTrack(definition.path,this.scene,this.sketches,this.bodies,this.guideArt) : undefined;
      let quarter:T.Vector3|undefined;
      if(track?.closed && definition.type==="pathPoint" && definition.path.curves[0].type==="edge"){
        // Edge proxies omit orientation. A closed edge has identical ends, so sample its
        // direction once per selection, before the actual preview replaces this one.
        const probe=await this.scene.construction.create({...definition,percentage:25},options);
        if(version!==this.version||!this.active||this.disposed)return;
        const pose=probe.operation.type==="construction" && probe.operation.resolved;
        if(pose && pose.type==="point")quarter=new T.Vector3(...pose.position);
      }
      const result=await this.scene.construction.create(definition,options);
      if(version!==this.version||!this.active||this.disposed)return;
      if(result.operation.type!=="construction"||!result.operation.resolved)throw Error("No construction preview returned");
      this.request=definition;this.geometry=result.operation.resolved;this.validVersion=version;
      this.panel.querySelector("#construction-error")!.textContent="";this.guide=result.operation.guide ?? undefined;
      if(track && this.guide){
        const frame=this.geometry.type==="plane"?this.geometry.frame:undefined;
        if(track.orient(new T.Vector3(...this.guide.origin),frame?new T.Vector3(...frame.origin):quarter,
          frame?new T.Vector3(...frame.normal):undefined))this.track=track;
      }
      const source=this.items.source![0];
      const body=source?.kind==="face"&&"faceKey" in source.ref
        ? [...this.bodies.values()].find(p=>p.faces.some(f=>f.faceKeys.includes((source.ref as {faceKey:string}).faceKey)))
        : source&&(source.kind==="face"||source.kind==="edge")?this.bodies.get(source.ref.bodyId):undefined;
      if(this.kind==="tangentPlane" && !this.cylinder && source?.kind==="face" && body && this.guide){
        // The analytic cylinder origin can be anywhere along its axis. Anchor the dial at the wall's end.
        const face=sourceFace(body,source.ref);
        if(face){
          const center=new T.Vector3(...this.guide.origin),axis=new T.Vector3(...this.guide.direction),point=new T.Vector3();
          let low=Infinity,high=-Infinity;
          for(let i=3*face.firstTriangle;i<3*(face.firstTriangle+face.triangleCount);i++){
            const t=point.fromArray(body.positions,3*body.triangles[i]).sub(center).dot(axis);
            low=Math.min(t,low);high=Math.max(t,high);
          }
          if(high>low)this.cylinder={low,high};
        }
      }
      this.callbacks.preview(this.geometry,this.isPath?this.guide?.origin:undefined,body?.positions);this.updateHandles();this.callbacks.status(constructionTools[this.kind].name+" preview");
    }catch(error){if(version===this.version&&this.active&&!this.disposed){
      this.geometry=undefined;this.callbacks.preview();
      // Keep the editor mounted during incomplete expressions and drags through sharp corners.
      if(document.activeElement!==this.canvasField.input && !this.track)this.callbacks.handles();
      this.panel.querySelector("#construction-error")!.textContent=error instanceof Error?error.message:String(error);
      await this.callbacks.discardPreview();
    }}
    finally{this.pending=false;this.callbacks.changed(true);if(!this.disposed && version!==this.version)this.previewTask=this.preview();}
  }
  private updateHandles(){
    const g=this.geometry,guide=this.guide;
    if(!this.active||this.disposed)return;
    if(!g||g.type==="axis"||(!guide&&g.type==="point"))return this.callbacks.handles();
    const position=g.type==="plane"?g.frame.origin:g.position;
    const origin:ToolHandle={id:"construction-origin",label:"Plane origin",kind:"plane",style:"point",
      origin:position,direction:[0,0,1],tangent:[1,0,0],value:0,unit:"mm",change(){},
      inputs:[{element:this.pivot,offset:[0,0]}]};
    if(!guide)return this.callbacks.handles([origin]);
    const {element,input}=this.canvasField;
    const common={label:constructionTools[this.kind].name,value:this.field.value,unit:this.field.unit,
      inputs:[{element,offset:[0,0]}],min:-Infinity,max:Infinity,
      change:(value:number)=>this.field.setFromHandle(value,input)} satisfies Partial<ToolHandle>;
    if(this.request && "path" in this.request){
      const track=this.track;
      if(!track)return this.callbacks.handles();
      const {slide,path}=track, at=this.field.value/100;
      // Point at path has no required tangent. Orient its chevrons along the local segment.
      const j=Math.max(1,slide.findIndex(sample=>sample.at>=at));
      const direction=g.type==="plane"?guide.direction:path[j].clone().sub(path[j-1]).normalize().toArray();
      this.callbacks.handles([
        {...origin,id:"construction-path",label:"Construction path",inputs:[track.input]},
        {...common,id:"construction-position",kind:"length",origin:position,direction,tangent:[0,0,0],
          artwork:positionGrip,edge:{slide},value:at,min:0,max:1,
          change:value=>this.field.setFromHandle(100*T.MathUtils.clamp(value,0,1),input)}
      ]);
      return;
    }
    if(g.type!=="plane")return this.callbacks.handles();
    if(this.kind==="offsetPlane"){
      this.callbacks.handles([
        {...origin,origin:guide.origin,label:"Offset reference"},
        {...common,id:"construction-offset",kind:"length",origin:guide.origin,direction:guide.direction,
          tangent:guide.radial,artwork:depthArrow,extrude:{side:1,sign:1,radius:0}}
      ]);
      return;
    }
    const tangent=this.kind==="tangentPlane", axis=new T.Vector3(...guide.direction);
    const radial=new T.Vector3(...guide.radial);
    // The angle-plane guide is the zero plane's normal. Put the zero ray in that plane.
    if(!tangent)radial.cross(axis).normalize();
    const center=new T.Vector3(...guide.origin), contact=new T.Vector3(...position);
    // Place the dial at the end of the hinge, on the preview's local display border.
    const span=10/Math.max(Math.abs(axis.dot(new T.Vector3(...g.frame.u))),Math.abs(axis.dot(new T.Vector3(...g.frame.v))));
    const {low,high}=this.cylinder??{low:-span,high:span};
    const margin=(high-low)*.175;
    const pivot=center.clone().addScaledVector(axis,high).toArray();
    const radius=tangent?center.distanceTo(contact):10;
    origin.inputs!.push({element:this.guideArt,offset:[0,0],draw:project=>{
      const segment=(p:T.Vector3,padding:number)=>"M"+project(p.clone().addScaledVector(axis,low-padding).toArray()).toArray()+
        "L"+project(p.clone().addScaledVector(axis,high+padding).toArray()).toArray();
      this.guideArt.querySelector(".plane-hinge")!.setAttribute("d",segment(center,margin));
      if(tangent)this.guideArt.querySelector(".plane-contact")!.setAttribute("d",segment(contact,0));
    }});
    this.callbacks.handles([origin,
      {...origin,id:"construction-pivot",label:"Rotation center",origin:pivot,inputs:[{element:this.dial,offset:[0,0]}]},
      {...common,id:"construction-angle",kind:"angle",origin:pivot,direction:radial.toArray(),
        tangent:axis.clone().cross(radial).toArray(),revolve:{radius,side:1,symmetric:false}}
    ]);
  }
  get reviewInputs() { return {sceneId: this.scene.id, definition: this.request}; }
  async apply(){if(!this.ready||!this.request)throw Error("Wait for a valid construction preview.");return this.scene.construction.create(this.request,{editFeature:this.editFeature});}
  async cancel(){this.close(false);await this.previewTask;await this.callbacks.discardPreview();}
  suspend(){this.active=false;this.version++;this.callbacks.handles();}
  resume(){this.active=true;this.change();}
  close(discard = true) {
    this.disposed = true;
    this.version++;
    this.field.invalidate();
    this.callbacks.preview();
    this.callbacks.handles();
    if (discard) void this.previewTask?.then(() => this.callbacks.discardPreview()).catch(error => this.callbacks.status(String(error)));
  }
}
