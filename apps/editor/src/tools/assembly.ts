import { Matrix4, Vector3 } from "three";
import type { AlignReference, AlignSnap, AngleUnit, AssemblyAxis, AssemblyConstraint, AssemblyJoint,
  AssemblyPair, AssemblyReference, AssemblyResult, BodyProxy, CollisionMode, Feature, Formula,
  FormulaUnit, JointCoordinates, JointKind, LengthUnit, MoveSpace, Parts, ScalarUnit, Scene, SketchProxy } from "@pamatcad/sdk";
import { FormulaInput, formatDimension, unitScale } from "../formula-input";
import { GeometrySelector, bodyLabel } from "../geometry-selector";
import { datumId, datumItem, datumNames, pathIds, type PartOccurrence } from "../parts";
import { selectionOwner, type SelectionFilter, type SelectionItem } from "../selection";
import type { ToolHandle } from "../tool-handles";
import type { ToolInput } from "../tool-window";
import { alignmentItem, alignmentName, alignmentPick, curveMarkers, snapLabels } from "./align";
import { edgeField } from "./edge-handles";
import { MoveHandles } from "./move-handles";

export const assemblyLabels = {
  assemblyJoint:"Joint", assemblyConstraint:"Constrain", assemblyConnector:"Joint Origin",
  assemblyRigidGroup:"Rigid Group", assemblyFlexibility:"Subassembly Flexibility",
  assemblyPosition:"Position", assemblyMove:"Assembly Move", assemblyDrive:"Drive",
  assemblyMotionLink:"Motion Link", assemblyGuidedChain:"Guided Chain",
  assemblyInterference:"Interference", assemblyInspect:"Inspect Assembly",
};
export type AssemblyToolKind = keyof typeof assemblyLabels;
export function isAssemblyTool(value:string):value is AssemblyToolKind {
  return Object.hasOwn(assemblyLabels,value);
}
type Authoring = Exclude<AssemblyToolKind,"assemblyInterference"|"assemblyInspect">;
type Operation = Extract<Feature["operation"],{type:Authoring}>;
function isAssemblyOperation(op:Feature["operation"]):op is Operation {
  return isAssemblyTool(op.type);
}
type Mate = AssemblyConstraint["type"];
type Slot = "a"|"b"|"c"|"d"|"origin"|"z"|"x"|"pivot";
type Pick = {ref:AssemblyReference; item?:SelectionItem};
type Callbacks = {
  handles(handles?:ToolHandle[]):void;
  previewAssembly(result?:AssemblyResult):PartOccurrence[]|undefined;
  assemblyAxes(origin:[number,number,number],ends:[number,number,number][]):void;
  pixelLength():number;
  discardPreview():Promise<void>;
  changed(live?:boolean):void;
  status(text:string):void;
};
const axisNames = {x:"Travel X",y:"Travel Y",z:"Travel Z",rx:"Rotate X",ry:"Rotate Y",rz:"Rotate Z"};
const axesByJoint:Record<JointKind,AssemblyAxis[]> = {
  rigid:[], revolute:["rz"], slider:["z"], cylindrical:["z","rz"],
  planar:["x","y","rz"], ball:["rx","ry","rz"], pinSlot:["x","rz"],
};
function availableAxes(joint:AssemblyJoint) {
  const magnitude=(value:Formula<FormulaUnit>|undefined)=>typeof value==="object"?
    value.computed.value*unitScale[value.computed.unit]:value;
  return axesByJoint[joint.type].filter(axis=>{
    if((axis==="rx"||axis==="ry")&&magnitude(joint.maxSwing)===0)return false;
    const limit=joint.coordinates?.[axis];
    return limit?.lock===undefined&&
      (limit?.min===undefined||limit?.max===undefined||magnitude(limit.min)!==magnitude(limit.max));
  });
}
export function canDrive(op:Feature["operation"]){
  return op.type==="assemblyJoint"&&!op.inputs.suppressed&&availableAxes(op.inputs).length>0;
}
export function activeRevolute(f:Feature){
  return f.operation.type==="assemblyJoint"&&f.operation.inputs.type==="revolute"&&!f.operation.inputs.suppressed;
}
const jointNames:Record<JointKind,string> = {rigid:"Rigid",revolute:"Revolute",slider:"Slider",
  cylindrical:"Cylindrical",planar:"Planar",ball:"Ball",pinSlot:"Pin-slot"};
const constraints:Record<Mate,string> = {
  coincident:"Coincident", coaxial:"Coaxial", mate:"Mate", flush:"Flush", parallel:"Parallel",
  perpendicular:"Perpendicular",distance:"Distance",angle:"Angle", pointOnLine:"Point on line",
  pointOnPlane:"Point on plane", lineInPlane:"Line in plane", insert:"Insert", orientation:"Orientation",
  midpoint:"Midpoint", symmetry:"Symmetry", width:"Width", profileCenter:"Profile center",
};
const offsetMates:Mate[] = ["mate","flush","distance","pointOnPlane","lineInPlane","insert","profileCenter","width"];
const flipMates:Mate[] = ["coaxial","mate","flush","parallel","insert","orientation","profileCenter"];
const spinMates:Mate[] = ["coaxial","insert","profileCenter"];
const limits = {initial:"Initial",min:"Minimum",max:"Maximum",home:"Home",lock:"Lock at"};
const xyz = ["X","Y","Z"];
const pathKey = (ids?:string[]) => ids?.length ? "|"+ids.join("|") : "";
export function assemblyLabel(feature:Feature){
  const op=feature.operation;
  if(!isAssemblyOperation(op))return feature.id;
  const input=op.inputs;
  const name="name" in input && input.name || assemblyLabels[op.type];
  const kind=op.type==="assemblyJoint"?jointNames[op.inputs.type]:op.type==="assemblyConstraint"?constraints[op.inputs.type]:"";
  return name+(kind?" ("+kind+")":"")+("suppressed" in input&&input.suppressed?" (suppressed)":"");
}
export function assemblyPaths(op:Operation, features:Feature[]):string[] {
  const refPath=(ref:AssemblyReference|undefined):string=>{
    if(!ref)return "";
    if("geometry" in ref)return pathKey(ref.path);
    const origin=features.find(f=>f.id===ref.connector)?.operation;
    return origin?.type==="assemblyConnector"?pathKey(origin.inputs.origin.path):"";
  };
  if(op.type==="assemblyDrive"||op.type==="assemblyMotionLink"||op.type==="assemblyGuidedChain"){
    const ids=op.type==="assemblyDrive"?[op.inputs.joint]:
      [op.inputs.driver,op.type==="assemblyMotionLink"?op.inputs.follower:op.inputs.idler];
    const paths=ids.flatMap(id=>{
      const joint=features.find(f=>f.id===id)?.operation;
      return joint?.type==="assemblyJoint"?assemblyPaths(joint,features):[];
    });
    if(op.type==="assemblyGuidedChain")paths.push(...op.inputs.paths.map(pathKey));
    return [...new Set(paths)];
  }
  const input=op.inputs;
  if("paths" in input)return input.paths.map(pathKey);
  if("path" in input)return [pathKey(input.path)];
  if("origin" in input)return [refPath(input.origin)].filter(Boolean);
  if("a" in input)return [input.a,input.b,...("c" in input?[input.c,input.d]:[])].map(refPath).filter(Boolean);
  return [];
}

export class AssemblyTool {
  private slot:Slot|"paths"|undefined;
  private paths:string[]=[];
  private picks:Partial<Record<Slot,Pick>>={};
  private selectors=new Map<string,GeometrySelector>();
  private fields=new Map<string,FormulaInput>();
  private optional=new Set<FormulaInput>();
  private active=true;
  private version=0;
  private task?:Promise<void>;
  private command?:Operation;
  private result?:AssemblyResult;
  private move?:MoveHandles;
  private grips=new Map<string,ReturnType<typeof edgeField>>();
  private highlighted?:AssemblyPair;
  private inspectedFrame=-1;
  private readonly body:HTMLElement;
  private readonly report:HTMLElement;
  private readonly error:HTMLElement;
  originalSelection:SelectionItem[]=[];
  editFeature?:string;
  pending=false;
  constructor(private panel:HTMLElement, readonly kind:AssemblyToolKind, private scene:Scene,
    private parts:Parts|undefined,private occurrences:PartOccurrence[],private features:Feature[],
    private sketches:Map<string,SketchProxy>, private bodies:Map<string,BodyProxy>,private cb:Callbacks,
    private context?:string, selected?:string,private coordinates?:AssemblyResult["coordinates"]){
    this.body=panel.querySelector(".tool-fields")!;
    this.report=this.get("report");
    this.error=this.get("error");
    const start=this.section();
    const wheels=kind==="assemblyMotionLink"||kind==="assemblyGuidedChain";
    if(kind==="assemblyJoint"||kind==="assemblyConstraint"||kind==="assemblyPosition"||wheels||
       kind==="assemblyConnector"||kind==="assemblyRigidGroup") {
      const field=document.createElement("input");
      field.id="assembly-name"; field.type="text";
      field.value=assemblyLabels[kind]+" "+(features.filter(f=>f.operation.type===kind).length+1);
      this.row(start,"Name",field);
      field.oninput=()=>this.changed(true);
    }
    const chooser=(type:Authoring)=>Object.fromEntries(features.filter(f=>f.operation.type===type)
      .map(f=>[f.id,assemblyLabel(f)]));
    if(kind==="assemblyConnector"){
      this.pick(start,"origin","Origin");
      this.pick(start,"z","Z direction (optional)");
      this.pick(start,"x","X direction (optional)");
      this.slot="origin";
    }
    if(kind==="assemblyJoint"||kind==="assemblyConstraint"){
      const joint=kind==="assemblyJoint";
      this.options(start,"type","Type",joint?jointNames:constraints);
      if(joint)this.options(start,"placement","Placement",{place:"Place",asBuilt:"As built"});
      const refs=this.section();
      const names=chooser("assemblyConnector");
      for(const slot of (joint?["a","b"]:["a","b","c","d"]) as Slot[])this.pick(refs,slot,slot.toUpperCase(),names);
      this.slot="a";
      const fields=this.section();
      this.check(fields,"flip","Flip");
      if(!joint){
        this.options(fields,"mode","Mode",{exact:"Exact",limits:"Limits"});
        for(const [key,text] of [["min","Minimum"],["max","Maximum"]]){
          this.number(fields,key+"Distance",text,"length",true);
          this.number(fields,key+"Angle",text,"angle",true);
        }
      }
      this.number(fields,"offset","Offset","length");
      this.number(fields,"angle",joint?"Rotation":"Angle","angle");
      if(joint){
        this.number(fields,"maxSwing","Cone limit","angle",true);
        this.get("maxSwing").dataset.tooltip="Maximum angle between the joint Z axes, from 0 to 180 degrees.";
        const hint=document.createElement("small");
        hint.id="assembly-freedom";
        fields.append(hint);
        for(const [axis,label] of Object.entries(axisNames)){
          const section=this.section(label);
          section.id="assembly-axis-"+axis;
          for(const [key,title] of Object.entries(limits)){
            this.number(section,axis+"-"+key,title,axis.startsWith("r")?"angle":"length",true);
          }
        }
      }else this.check(fields,"lock","Lock rotation");
    }
    if(kind==="assemblyRigidGroup"||kind==="assemblyMove"||kind==="assemblyFlexibility"||kind==="assemblyInterference"){
      this.pick(start,"paths",kind==="assemblyFlexibility"?"Subassembly":kind==="assemblyInterference"?"Parts (empty for all)":"Parts");
      this.slot="paths";
      if(kind==="assemblyFlexibility")this.check(start,"flexible","Flexible",true);
      if(kind==="assemblyMove"){
        this.options(start,"space","Coordinates",{local:"Local",parent:"Parent",world:"World"});
        this.pick(start,"pivot","Pivot (default origin)");
        for(const prefix of ["translate","rotate"]){
          const section=this.section();
          for(const axis of xyz)this.number(section,prefix+axis,(prefix==="translate"?"Translate ":"Rotate ")+axis,prefix==="translate"?"length":"angle");
        }
        this.move=new MoveHandles(this.fields,()=>this.handles(),()=>this.changed(true),()=>this.get("pivot").querySelector("button")!.click());
      }
    }
    if(kind==="assemblyPosition"){
      this.options(start,"restore","Position",{"":"Capture current",...chooser("assemblyPosition")});
    }
    if(wheels){
      const chain=kind==="assemblyGuidedChain";
      const joints=Object.fromEntries(features.filter(activeRevolute).map(f=>[f.id,assemblyLabel(f)]));
      this.options(start,"driver","Driver",joints);
      this.options(start,chain?"idler":"follower",chain?"Idler":"Follower",joints);
      const driver=this.get<HTMLSelectElement>("driver");
      if(selected&&selected in joints)driver.value=selected;
      const parameters=this.section();
      const hint=document.createElement("small");
      hint.id="assembly-freedom";
      if(chain){
        this.number(parameters,"pitch","Pin pitch","length").load(12);
        this.number(parameters,"teeth","Teeth per wheel","scalar").load(12);
        this.get("teeth").dataset.tooltip="Use equal wheels with an even number of teeth, at least four. The center distance must be a whole number of pitches.";
        this.number(parameters,"offset","Axial offset","length");
        this.get("offset").dataset.tooltip="Shift the links along the driver axis.";
      }else{
        this.number(parameters,"ratio","Ratio","scalar").load(1);
        hint.textContent="Follower angle = driver angle × ratio + phase. Use a negative ratio to reverse rotation.";
      }
      this.number(parameters,"phase","Phase","angle");
      if(chain){
        const links=this.section();
        this.pick(links,"paths","Chain links in order");
        this.slot="paths";
        const actions=document.createElement("div");
        actions.className="align-buttons";
        const range=document.createElement("button");
        range.id="assembly-range";range.type="button";range.textContent="Fill range";
        range.dataset.tooltip="Pick the first and last link. Add the Parts between them in tree order.";
        range.onclick=()=>{
          const parts=this.occurrences.filter(o=>!o.parentPath).map(o=>o.path);
          const [a,b]=this.paths.map(p=>parts.indexOf(p));
          this.paths=a<=b?parts.slice(a,b+1):parts.slice(b,a+1).reverse();
          this.changed();
        };
        const reverse=document.createElement("button");
        reverse.id="assembly-reverse";reverse.type="button";reverse.textContent="Reverse order";
        reverse.onclick=()=>{this.paths.reverse();this.changed()};
        actions.append(range,reverse);
        hint.textContent="Shift-click Parts in order from the idler toward the driver on the lower run. Use Fill range for consecutive Parts. Place each origin midway between the pins, with +X toward the next pin. To spin the idler, add a 1:1 Motion Link.";
        links.append(actions,hint);
      }else parameters.append(hint);
    }
    if(kind==="assemblyDrive"){
      const joints=Object.fromEntries(features.filter(f=>canDrive(f.operation)).map(f=>[f.id,assemblyLabel(f)]));
      this.options(start,"joint","Joint",joints);
      const current=features.find(f=>f.id===selected)?.operation;
      if((current?.type==="assemblyMotionLink"||current?.type==="assemblyGuidedChain")&&!current.inputs.suppressed)
        selected=current.inputs.driver;
      if(selected&&selected in joints)this.get<HTMLSelectElement>("joint").value=selected;
      this.options(start,"axis","Coordinate",axisNames);
      this.check(start,"home","Return home");
      for(const [axis,label] of Object.entries(axisNames)){
        const field=this.number(start,axis,label,axis.startsWith("r")?"angle":"length");
        this.grips.set(axis,edgeField("assembly-grip-"+axis,label,field,()=>this.handles()));
      }
      this.driveDefaults();
      this.get("joint").onchange=()=>{this.driveDefaults();this.changed()};
    }
    if(kind==="assemblyMove"||kind==="assemblyDrive"){
      const section=this.section("Motion");
      this.options(section,"reach","Target",{stopAtBoundary:"Stop at boundary",exact:"Exact"});
      this.get("reach").dataset.tooltip=kind==="assemblyMove"
        ?"Stop at boundary projects linear drags onto supported guides. Exact requires the full requested transform."
        :"Stop at boundary accepts a partial move. Exact requires the full requested value.";
      this.options(section,"collision","Collision",{stop:"Stop at contact",detect:"Detect",off:"Off"});
      this.get("collision").dataset.tooltip="Check closed solids, including hidden Parts and root solids.";
      this.number(section,"clearance","Clearance","length");
      this.get("apply").textContent=kind==="assemblyMove"?"Capture":"Apply";
      if(kind==="assemblyMove")this.get("cancel").textContent="Revert";
    }
    if(kind==="assemblyInterference"||kind==="assemblyInspect"){
      if(kind==="assemblyInterference")this.number(start,"clearance","Clearance","length");
      else start.remove();
      this.get("apply").hidden=true;
      this.get("cancel").textContent="Close";
    }
    if(kind==="assemblyJoint"||kind==="assemblyConstraint"||kind==="assemblyRigidGroup"||wheels)
      this.check(this.section(),"suppressed","Suppress");
  }

  private get<T extends HTMLElement=HTMLElement>(id:string){
    return this.panel.querySelector<T>("#"+(id==="apply"||id==="cancel"?"":"assembly-")+id)!;
  }
  private read<T extends string=string>(id:string){
    return this.get<HTMLSelectElement>(id).value as T;
  }
  private checked(id:string){return this.get<HTMLInputElement>(id).checked}
  private section(title?:string){
    const box=document.createElement("section");box.className="extrude-section";
    if(title){const heading=document.createElement("h3");heading.textContent=title;box.append(heading)}
    this.body.insertBefore(box,this.report);
    return box;
  }
  private row(section:HTMLElement,label:string,input:HTMLElement){
    const row=document.createElement("label");row.className="extrude-row";
    const text=document.createElement("span");text.textContent=label;
    if(input instanceof HTMLInputElement && input.type==="checkbox")row.append(input,text);
    else row.append(text,input);
    section.append(row);
  }
  private options(section:HTMLElement,id:string,label:string,choices:Record<string,string>){
    const field=document.createElement("select");field.id="assembly-"+id;
    for(const [value,title] of Object.entries(choices))field.add(new Option(title,value));
    this.row(section,label,field);
    field.onchange=()=>this.changed();
  }
  private check(section:HTMLElement,id:string,label:string,checked=false){
    const field=document.createElement("input");field.id="assembly-"+id;field.type="checkbox";field.checked=checked;
    this.row(section,label,field);
    field.onchange=()=>this.changed();
  }
  private number(section:HTMLElement,id:string,label:string,dimension:"angle"|"length"|"scalar",optional=false){
    const input=document.createElement("textarea");input.id="assembly-"+id;input.rows=1;
    input.value=optional?"":"0";
    this.row(section,label,input);
    const field=new FormulaInput(input,dimension,this.scene,()=>this.changed(true),{optional});
    this.fields.set(id,field);
    if(optional)this.optional.add(field);
    return field;
  }

  private pick(parent:HTMLElement,slot:Slot|"paths",title:string,connectors:Record<string,string>={}){
    const row=document.createElement("div");row.id="assembly-"+slot;parent.append(row);
    GeometrySelector.populate(row,"assembly-"+slot,title);
    this.selectors.set(slot,new GeometrySelector(this.panel,"assembly-"+slot,()=>{
      this.slot=slot;
      this.cb.previewAssembly();this.cb.handles();
      this.refresh();this.cb.changed();
    },()=>{
      if(slot==="paths")this.paths=[];
      else delete this.picks[slot];
      this.slot=slot;this.changed();
    }));
    if(slot==="paths")return;
    if(Object.keys(connectors).length){
      const choice=document.createElement("select");
      choice.setAttribute("aria-label",title+" joint origin");
      choice.add(new Option("Pick geometry",""));
      for(const [id,label] of Object.entries(connectors))choice.add(new Option(label,id));
      choice.onchange=()=>{
        if(choice.value)this.accept(slot,{ref:{connector:choice.value}});
        else {delete this.picks[slot];this.slot=slot;this.changed()}
      };
      row.append(choice);
    }
    const snap=document.createElement("select");
    snap.className="align-snap";snap.setAttribute("aria-label",title+" snap");
    for(const [value,text] of Object.entries(snapLabels))snap.add(new Option(text,value));
    const percent=document.createElement("input");
    percent.className="align-percent";percent.type="number";percent.min="0";percent.max="100";percent.step="any";percent.value="50";
    percent.setAttribute("aria-label",title+" percentage");
    snap.onchange=percent.oninput=()=>{
      const ref=this.picks[slot]?.ref;
      if(ref&&"geometry" in ref&&ref.geometry.type==="curve"){
        ref.geometry.at=snap.value==="percentage"?{percentage:percent.valueAsNumber}:snap.value as AlignSnap;
        this.changed();
      }
    };
    row.append(snap,percent);
  }

  private pathName(key:string){
    return key?this.occurrences.find(o=>o.path===key)?.qualifiedName??key:"Root";
  }
  private get supportsFlip(){
    if(this.mate!=="perpendicular"&&this.mate!=="parallel")return flipMates.includes(this.mate);
    const kinds=[this.picks.a,this.picks.b].map(p=>{
      if(!p||!("geometry" in p.ref))return;
      const g=p.ref.geometry;
      if(g.type==="plane"||g.type==="datum"&&g.datum.length===2)return "plane";
      if(g.type==="axis"||g.type==="cylinder"||g.type==="datum"&&g.datum.length===1||
        g.type==="curve"&&(g.at==="center"||g.at==="line"))return "line";
    });
    return (this.mate==="perpendicular")===(kinds.includes("plane")&&kinds.includes("line"));
  }
  private get limited(){return (this.mate==="angle"||this.mate==="distance")&&this.read("mode")==="limits"}
  private get mate(){return this.read<Mate>("type")}
  private get joint(){return this.read<JointKind>("type")}
  private get axis(){return this.read<AssemblyAxis>("axis")}
  private get refs():Slot[]{
    if(this.kind==="assemblyConnector")return ["origin","z","x"];
    if(this.kind==="assemblyJoint")return ["a","b"];
    if(this.kind==="assemblyMove")return ["pivot"];
    if(this.kind!=="assemblyConstraint")return [];
    if(this.mate==="width"||this.mate==="insert")return ["a","b","c","d"];
    if(this.mate==="symmetry"||this.mate==="midpoint")return ["a","b","c"];
    return ["a","b"];
  }
  get selection():SelectionItem[]{
    const picks=this.refs.flatMap(slot=>this.picks[slot]?.item??[]);
    const hit=this.highlighted;
    if(hit)for(const [id,path] of [[hit.bodyA,hit.a],[hit.bodyB,hit.b]])picks.push({kind:"body",id,partPath:path||undefined});
    return picks;
  }
  get profiles(){return this.selection}
  get pickedPartPaths(){return this.highlighted?[this.highlighted.a,this.highlighted.b].filter(Boolean):this.paths}
  get filter():SelectionFilter{return this.slot==="paths"?"parts":"align"}
  get ready(){return !!this.command&&!this.pending}
  get reviewInputs(){return this.command?.inputs}
  private driveDefaults(){
    const id=this.read("joint");
    const op=this.features.find(f=>f.id===id)?.operation;
    const available=op?.type==="assemblyJoint"?availableAxes(op.inputs):[];
    const select=this.get<HTMLSelectElement>("axis");select.replaceChildren();
    for(const axis of available)select.add(new Option(axisNames[axis],axis));
    for(const axis of available)this.fields.get(axis)!.load(this.coordinates?.[id]?.[axis]??0);
  }
  private refresh(){
    const show=(id:string,visible:boolean)=>this.get(id).closest("label")!.hidden=!visible;
    if(this.kind==="assemblyMotionLink"||this.kind==="assemblyGuidedChain"){
      const driver=this.read("driver");
      const other=this.get<HTMLSelectElement>(this.kind==="assemblyMotionLink"?"follower":"idler");
      for(const option of other.options)option.disabled=option.value===driver;
      if(other.value===driver)other.value=[...other.options].find(o=>!o.disabled)?.value??"";
      if(this.kind==="assemblyGuidedChain"){
        this.get<HTMLButtonElement>("range").disabled=this.paths.length!==2||
          !this.paths.every(path=>this.occurrences.some(o=>o.path===path&&!o.parentPath));
        this.get<HTMLButtonElement>("reverse").disabled=this.paths.length<2;
      }
    }
    if(this.kind==="assemblyJoint"||this.kind==="assemblyConstraint"){
      const joint=this.kind==="assemblyJoint",asBuilt=joint&&this.read("placement")==="asBuilt";
      show("offset",joint?!asBuilt:!this.limited&&offsetMates.includes(this.mate));
      show("angle",joint?!asBuilt:!this.limited&&this.mate==="angle");
      show("flip",joint?!asBuilt:this.supportsFlip);
      if(!joint){
        show("mode",this.mate==="angle"||this.mate==="distance");
        this.get("offset").closest("label")!.querySelector("span")!.textContent=this.mate==="distance"?"Distance":"Offset";
        for(const side of ["min","max"]){
          show(side+"Distance",this.limited&&this.mate==="distance");
          show(side+"Angle",this.limited&&this.mate==="angle");
        }
      }
      if(joint){
        const axes=axesByJoint[this.joint];
        show("maxSwing",this.joint==="ball");
        this.get("freedom").textContent=axes.length?
          "Free motion is "+axes.map(axis=>axisNames[axis].toLowerCase()).join(", ")+". Leave unused limits blank.":
          "Both Parts move together.";
        for(const axis of Object.keys(axisNames))this.get("axis-"+axis).hidden=!axes.includes(axis as AssemblyAxis);
      }else show("lock",spinMates.includes(this.mate));
      const labels:{[key:string]:string[]}={
        width:["Tab face A","Tab face B","Wall A","Wall B"],insert:["Shaft","Hole","Seat A (optional)","Seat B (optional)"],
        midpoint:["Point","Start point","End point"],symmetry:["First","Second","Symmetry plane"],
        pointOnLine:["Point","Line"],pointOnPlane:["Point","Plane"],lineInPlane:["Line","Plane"],
      };
      const names=labels[this.read("type")]??["Moving","Reference"];
      if(this.slot&&this.slot!=="paths"&&!this.refs.includes(this.slot))this.slot="a";
      this.refs.forEach((slot,i)=>{
        const row=this.get(slot);
        row.querySelector("h3")!.textContent=names[i];
        row.querySelector(".extrude-pick")!.setAttribute("aria-label",names[i]);
        row.querySelector(".extrude-clear")!.setAttribute("aria-label","Clear "+names[i]);
      });
    }
    for(const [key,selector] of this.selectors){
      if(key==="paths"){
        const labels=this.paths.map(path=>this.pathName(path));
        if(this.kind==="assemblyGuidedChain"&&labels.length>1){
          selector.show(labels.map((label,i)=>(i+1)+". "+label),this.slot===key,labels.length+" links, first "+labels[0]);
        }else selector.show(labels,this.slot===key);
        continue;
      }
      const slot=key as Slot,row=this.get(slot);
      row.hidden=!this.refs.includes(slot);if(row.hidden)continue;
      const pick=this.picks[slot],ref=pick?.ref;
      const connector=ref&&"connector" in ref?ref.connector:"";
      const choice=row.querySelector<HTMLSelectElement>("select:not(.align-snap)");
      if(choice)choice.value=connector;
      const g=ref&&"geometry" in ref?ref.geometry:undefined;
      const snap=row.querySelector<HTMLSelectElement>(".align-snap")!,percent=row.querySelector<HTMLInputElement>(".align-percent")!;
      snap.hidden=g?.type!=="curve";percent.hidden=g?.type!=="curve"||typeof g.at==="string";
      if(g?.type==="curve"){
        snap.value=typeof g.at==="string"?g.at:"percentage";
        const marks=pick?.item&&curveMarkers(pick.item,this.bodies,this.sketches);
        for(const option of snap.options)option.hidden=!!marks&&option.value!=="percentage"&&!marks.has(option.value)&&!option.selected;
        if(typeof g.at!=="string"&&document.activeElement!==percent)percent.value=String(g.at.percentage);
      }
      const feature=connector?this.features.find(f=>f.id===connector):undefined;
      const active=slot===this.slot;
      if(connector)selector.show([feature?assemblyLabel(feature):"Missing joint origin"],active);
      else if(ref&&"geometry" in ref){
        const owner=pick?.item&&selectionOwner(pick.item);
        const label=[this.pathName(pathKey(ref.path)),owner&&this.bodies.has(owner)?bodyLabel(owner,this.bodies):"",
          ref.geometry.type==="datum"?datumNames[ref.geometry.datum]:alignmentName(ref.geometry)];
        selector.show([label.filter(Boolean).join(", ")],active);
      }else selector.show([],active,"Select "+row.querySelector("h3")!.textContent!.toLowerCase()+"…");
    }
    if(this.kind==="assemblyDrive"){
      for(const axis of Object.keys(axisNames))show(axis,axis===this.axis&&!this.checked("home"));
    }
    if(this.kind==="assemblyDrive"||this.kind==="assemblyMove")show("clearance",this.read("collision")!=="off");
  }
  private accept(slot:Slot,pick:Pick){
    this.picks[slot]=pick;
    const refs=this.refs;
    const next=refs[refs.indexOf(slot)+1];
    this.slot=slot==="pivot"?"paths":next??slot;
    this.changed();
  }
  pickRelationship(id:string){
    if(this.kind==="assemblyInspect"){
      [...this.report.querySelectorAll("button")].find(button=>button.dataset.id===id)?.click();
      return;
    }
    const feature=this.features.find(f=>f.id===id);
    if(!feature)return;
    const op=feature.operation;
    if(op.type==="assemblyConnector"&&this.slot&&this.slot!=="paths"&&
      (this.kind==="assemblyConstraint"||this.kind==="assemblyJoint"))this.accept(this.slot,{ref:{connector:id}});
    if((this.kind==="assemblyMotionLink"||this.kind==="assemblyGuidedChain")&&activeRevolute(feature)){
      this.get<HTMLSelectElement>("driver").value=id;
      this.changed();
    }
    if(this.kind==="assemblyDrive"&&canDrive(op)){
      this.get<HTMLSelectElement>("joint").value=id;
      this.driveDefaults();this.changed();
    }
  }
  pickInstance(path:string,additive=false){
    if(!this.active||!this.occurrences.some(o=>o.path===path))return;
    if(this.slot==="paths"){
      this.paths=!additive||this.kind==="assemblyFlexibility"?[path]:
        this.paths.includes(path)?this.paths.filter(p=>p!==path):[...this.paths,path];
      if(this.kind==="assemblyFlexibility")this.get<HTMLInputElement>("flexible").checked=!this.parts?.flexible?.includes(path);
      this.changed();
    }else if(this.slot)this.select(datumItem(this.scene.id,datumId("frame",path)));
  }
  select(item?:SelectionItem,additive=false){
    if(!item||!this.active||!this.slot)return;
    if(item.kind==="body"||this.slot==="paths"){
      if(item.partPath)this.pickInstance(item.partPath,additive);
      return;
    }
    let at:AlignSnap|undefined;
    if(item.kind==="edge"||item.kind==="sketchCurve"){
      const marks=curveMarkers(item,this.bodies,this.sketches);
      const line=this.slot==="z"||this.slot==="x"||this.kind==="assemblyConstraint"&&
        ["pointOnLine","lineInPlane","parallel","perpendicular","coaxial","angle"].includes(this.mate);
      at=marks.has("center")?"center":line&&marks.has("line")?"line":"midpoint";
    }
    const p=alignmentPick(item,this.scene,this.bodies,this.sketches,this.parts,this.context,at);
    if(p)this.accept(this.slot,p);
  }
  async seed(items:SelectionItem[],keys:string[]=[]){
    this.originalSelection=items;
    if(this.kind==="assemblyGuidedChain"){
      const paths=[...keys.map(k=>k.split("#")[0]),...items.flatMap(item=>item.partPath??[])];
      this.paths=[...new Set(paths.filter(p=>this.occurrences.some(o=>o.path===p)))];
      this.changed();
      return;
    }
    for(const item of items)this.select(item,true);
    if(!items.length)for(const key of keys)this.pickInstance(key.split("#")[0],true);
    this.changed();
  }
  async load(feature:ToolInput){
    this.editFeature=feature.id;
    const op=feature.operation;
    if(!isAssemblyOperation(op)||op.type!==this.kind)throw Error("Select an assembly operation");
    const input=op.inputs;
    const set=(id:string,value?:string)=>{if(value!==undefined)this.get<HTMLSelectElement>(id).value=value};
    const check=(id:string,value?:boolean)=>this.get<HTMLInputElement>(id).checked=!!value;
    const load=(id:string,value?:Formula<FormulaUnit>)=>{if(value!==undefined)this.fields.get(id)!.load(value)};
    const pick=(slot:Slot,ref?:AssemblyReference)=>{
      if(ref)this.picks[slot]={ref:structuredClone(ref),item:"geometry" in ref?alignmentItem(ref,this.scene.id,this.bodies):undefined};
    };
    if("name" in input)set("name",input.name??"");
    if("suppressed" in input)check("suppressed",input.suppressed);
    if("paths" in input)this.paths=input.paths.map(pathKey);
    if("a" in input){
      pick("a",input.a);pick("b",input.b);
      set("type",input.type);check("flip",input.flip);load("offset",input.offset);
    }
    if(op.type==="assemblyMove"||op.type==="assemblyDrive"){
        set("collision",op.inputs.collision?.mode??"stop");load("clearance",op.inputs.collision?.clearance);
        set("reach",op.inputs.reach??"exact");
    }
    switch(op.type){
      case "assemblyJoint":
        set("placement",op.inputs.placement??"place");load("angle",op.inputs.rotation);
        load("maxSwing",op.inputs.maxSwing);
        for(const [axis,values] of Object.entries(op.inputs.coordinates??{}))
          for(const [key,value] of Object.entries(values))load(axis+"-"+key,value as Formula<FormulaUnit>);
        break;
      case "assemblyConstraint":
        pick("c",op.inputs.c);pick("d",op.inputs.d);
        for(const key of ["minDistance","maxDistance","minAngle","maxAngle"] as const){
          if(op.inputs[key]!==undefined){set("mode","limits");load(key,op.inputs[key])}
        }
        load("angle",op.inputs.angle);check("lock",op.inputs.lockRotation);break;
      case "assemblyConnector":pick("origin",op.inputs.origin);pick("x",op.inputs.x);pick("z",op.inputs.z);break;
      case "assemblyPosition":set("restore",op.inputs.restore);break;
      case "assemblyMotionLink":
        set("driver",op.inputs.driver);set("follower",op.inputs.follower);
        load("ratio",op.inputs.ratio);load("phase",op.inputs.phase);break;
      case "assemblyGuidedChain":
        set("driver",op.inputs.driver);set("idler",op.inputs.idler);
        load("pitch",op.inputs.pitch);load("teeth",op.inputs.teeth);
        load("offset",op.inputs.offset);load("phase",op.inputs.phase);break;
      case "assemblyFlexibility":this.paths=[pathKey(op.inputs.path)];check("flexible",op.inputs.flexible);break;
      case "assemblyMove":
        pick("pivot",op.inputs.pivot);
        for(const [i,axis] of xyz.entries()){
          load("translate"+axis,op.inputs.translation[i]);
          load("rotate"+axis,op.inputs.rotation[i]);
        }
        set("space",op.inputs.space??"local");break;
      case "assemblyDrive":
        set("joint",op.inputs.joint);this.driveDefaults();set("axis",op.inputs.axis);
        check("home",op.inputs.home);load(op.inputs.axis,op.inputs.angle??op.inputs.distance);break;
    }
    this.changed();
  }

  private length(id:string){return this.fields.get(id)!.expression as Formula<LengthUnit>}
  private angle(id:string){return this.fields.get(id)!.expression as Formula<AngleUnit>}
  private inputs():Operation|undefined {
    const sceneId=this.scene.id;
    const name=this.get<HTMLInputElement>("name")?.value.trim();
    const suppressed=this.get<HTMLInputElement>("suppressed")?.checked;
    const paths=this.paths.map(pathIds);
    const ref=(key:Slot)=>this.picks[key]?.ref;
    const geometry=(key:Slot)=>ref(key) as AlignReference|undefined;
    const a=ref("a"),b=ref("b");
    const motion=()=>{
      const mode=this.read<CollisionMode>("collision");
      return {reach:this.read<"exact"|"stopAtBoundary">("reach"),collision:{mode,clearance:mode==="off"?undefined:this.length("clearance")}};
    };
    switch(this.kind){
      case "assemblyConnector":{
        const origin=geometry("origin");
        if(origin)return {type:this.kind,inputs:{sceneId,name,origin,z:geometry("z"),x:geometry("x")}};
        break;
      }
      case "assemblyJoint":{
        if(!a||!b)break;
        const axes=axesByJoint[this.joint];
        const coordinates:JointCoordinates={};
        for(const axis of axes){
          const entries=Object.keys(limits).flatMap(key=>{
            const value=this.fields.get(axis+"-"+key)!.expression;
            return typeof value==="string"&&!value.trim()?[]:[[key,value]];
          });
          if(entries.length)coordinates[axis]=Object.fromEntries(entries);
        }
        const placement=this.read<"place"|"asBuilt">("placement");
        const offsets=placement==="place"?{flip:this.checked("flip"),offset:this.length("offset"),rotation:this.angle("angle")}:{};
        const maxSwing=this.joint==="ball"&&this.get<HTMLTextAreaElement>("maxSwing").value.trim()?this.angle("maxSwing"):undefined;
        return {type:this.kind,inputs:{sceneId,name,a,b,type:this.joint,placement,coordinates,maxSwing,suppressed,...offsets}};
      }
      case "assemblyConstraint":{
        if(!a||!b)break;
        const type=this.mate;
        const c=this.refs.includes("c")?ref("c"):undefined,d=this.refs.includes("d")?ref("d"):undefined;
        if(type!=="insert"&&(this.refs.includes("c")&&!c||this.refs.includes("d")&&!d))break;
        const range:Partial<AssemblyConstraint>={};
        if(this.limited){
          const suffix=type==="distance"?"Distance":"Angle";
          for(const bound of ["min","max"]){
            const key=bound+suffix;
            const field=this.fields.get(key)!;
            if(field.input.value.trim())Object.assign(range,{[key]:field.expression});
          }
          if(!Object.keys(range).length)throw Error("Enter a minimum or maximum.");
        }
        return {type:this.kind,inputs:{sceneId,name,type,a,b,c,d,suppressed,...range,
          offset:!this.limited&&offsetMates.includes(type)?this.length("offset"):undefined,
          angle:!this.limited&&type==="angle"?this.angle("angle"):undefined,
          flip:this.supportsFlip?this.checked("flip"):undefined,
          lockRotation:spinMates.includes(type)?this.checked("lock"):undefined}};
      }
      case "assemblyRigidGroup":
        if(paths.length>=2)return {type:this.kind,inputs:{sceneId,name,paths,suppressed}};
        break;
      case "assemblyMotionLink":
        if(this.read("driver")&&this.read("follower"))return {type:this.kind,inputs:{
          sceneId,name,suppressed,driver:this.read("driver"),follower:this.read("follower"),
          ratio:this.fields.get("ratio")!.expression as Formula<ScalarUnit>,phase:this.angle("phase")}};
        break;
      case "assemblyGuidedChain":
        if(paths.length&&this.read("driver")&&this.read("idler"))return {type:this.kind,inputs:{
          sceneId,name,suppressed,driver:this.read("driver"),idler:this.read("idler"),paths,
          pitch:this.length("pitch"),teeth:this.fields.get("teeth")!.expression as Formula<ScalarUnit>,
          phase:this.angle("phase"),offset:this.length("offset")}};
        break;
      case "assemblyFlexibility":
        if(paths.length===1)return {type:this.kind,inputs:{sceneId,path:paths[0],flexible:this.checked("flexible")}};
        break;
      case "assemblyPosition":
        return {type:this.kind,inputs:{sceneId,name,restore:this.read("restore")||undefined}};
      case "assemblyMove":
        if(paths.length)return {type:this.kind,inputs:{sceneId,paths,pivot:geometry("pivot"),space:this.read<MoveSpace>("space"),
          translation:[this.length("translateX"),this.length("translateY"),this.length("translateZ")],
          rotation:[this.angle("rotateX"),this.angle("rotateY"),this.angle("rotateZ")],...motion()}};
        break;
      case "assemblyDrive":{
        if(!this.axis)break;
        const target=this.checked("home")?{home:true}:this.axis.startsWith("r")?{angle:this.angle(this.axis)}:{distance:this.length(this.axis)};
        return {type:this.kind,inputs:{sceneId,joint:this.read("joint"),axis:this.axis,...target,...motion()}};
      }
    }
  }
  private request(op:Operation,preview=false){
    const api=this.scene.assembly;
    const options={preview,editFeature:this.editFeature};
    switch(op.type){
      case "assemblyJoint":return api.joint({...op.inputs,...options});
      case "assemblyConstraint":return api.constraint({...op.inputs,...options});
      case "assemblyConnector":return api.connector({...op.inputs,...options});
      case "assemblyRigidGroup":return api.rigidGroup({...op.inputs,...options});
      case "assemblyMotionLink":return api.motionLink({...op.inputs,...options});
      case "assemblyGuidedChain":return api.guidedChain({...op.inputs,...options});
      case "assemblyFlexibility":return api.flexibility({...op.inputs,...options});
      case "assemblyPosition":return api.position({...op.inputs,...options});
      case "assemblyMove":return api.move({...op.inputs,...options});
      case "assemblyDrive":return api.drive({...op.inputs,...options});
    }
  }
  private changed(live=false){
    const clearHighlight=!!this.highlighted;
    this.version++;this.command=undefined;this.highlighted=undefined;
    this.error.textContent="";
    if(!live)this.refresh();
    if(this.active&&!this.pending)this.task=this.preview();
    this.cb.changed(live&&!clearHighlight);
  }
  private showPairs(pairs:AssemblyPair[]){
    const unit=this.scene.units.length,scale=unitScale[unit];
    for(const pair of pairs){
      const name=(key:string,id:string)=>this.pathName(key)+", "+bodyLabel(id,this.bodies);
      const button=document.createElement("button");button.type="button";button.setAttribute("aria-pressed","false");
      const outcome=pair.volume>0?formatDimension(pair.volume/scale**3)+" "+unit+"³ overlap":
        pair.gap>0?formatDimension(pair.gap/scale)+" "+unit+" gap":"Touching";
      button.textContent=name(pair.a,pair.bodyA)+" / "+name(pair.b,pair.bodyB)+" — "+outcome;
      button.onclick=()=>{
        this.highlighted=this.highlighted===pair?undefined:pair;
        for(const row of this.report.querySelectorAll("button"))row.setAttribute("aria-pressed",String(row===button&&!!this.highlighted));
        this.cb.changed();
      };
      this.report.append(button);
    }
  }
  private clear(){
    this.result=undefined;this.cb.previewAssembly();this.cb.handles();this.report.replaceChildren();
    this.cb.assemblyAxes([0,0,0],[]);
  }
  private showInspection(result:AssemblyResult){
    this.result=result;
    this.report.textContent=result.freedoms+(result.freedoms===1?" assembly degree of freedom":" assembly degrees of freedom");
    let frameIndex=0;
    for(const f of this.features){
      const op=f.operation;
      if(op.type!=="assemblyJoint"&&op.type!=="assemblyConstraint"&&op.type!=="assemblyRigidGroup"&&
        op.type!=="assemblyMotionLink"&&op.type!=="assemblyGuidedChain")continue;
      const frame=op.type==="assemblyJoint"&&!op.inputs.suppressed?frameIndex++:-1;
      const lines=[assemblyLabel(f)];
      if(op.type==="assemblyGuidedChain"||op.type==="assemblyMotionLink"){
        const ids=[op.inputs.driver,op.type==="assemblyGuidedChain"?op.inputs.idler:op.inputs.follower];
        lines.push(ids.map(id=>{
          const joint=this.features.find(f=>f.id===id);
          return joint?assemblyLabel(joint):id;
        }).join(" → "));
        if(op.type==="assemblyGuidedChain")lines.push(op.inputs.paths.length+" links");
      }
      const coords=result.coordinates[f.id];
      if(coords&&op.type==="assemblyJoint"){
        const free=availableAxes(op.inputs);
        for(const axis of axesByJoint[op.inputs.type]){
          const value=coords[axis];if(value===undefined)continue;
          const unit=axis.startsWith("r")?this.scene.units.angle:this.scene.units.length;
          lines.push(axisNames[axis]+" "+formatDimension(value/unitScale[unit])+" "+unit+(free.includes(axis)?"":" (locked)"));
        }
      }
      if(op.result?.warnings)lines.push(...op.result.warnings);
      const button=document.createElement("button");
      button.type="button";button.dataset.id=f.id;button.textContent=lines.join("\n");
      button.setAttribute("aria-pressed","false");
      button.onclick=()=>{
        const selected=button.getAttribute("aria-pressed")!=="true";
        for(const row of this.report.querySelectorAll("button"))row.setAttribute("aria-pressed",String(row===button&&selected));
        this.paths=selected?assemblyPaths(op,this.features):[];
        this.inspectedFrame=selected?frame:-1;
        this.handles();this.cb.changed();
      };
      this.report.append(button);
    }
  }
  private async preview(){
    const version=this.version,current=()=>this.active&&version===this.version;
    this.pending=true;
    try{
      const formulas=[...this.fields.values()].filter(f=>!f.input.closest("[hidden]")&&
        (!this.optional.has(f)||f.input.value.trim()));
      await Promise.all(formulas.map(f=>f.evaluate()));
      if(!current())return;
      if(this.kind==="assemblyInspect"){
        const result=await this.scene.assembly.inspect();
        if(current())this.showInspection(result);
        return;
      }
      if(this.kind==="assemblyInterference"){
        const pairs=await this.scene.assembly.interference({clearance:this.length("clearance"),paths:this.paths.length?this.paths.map(pathIds):undefined});
        if(!current())return;
        this.report.textContent=pairs.length?"Solid contact and clearance results":"No interference or clearance violations found between solids.";
        this.showPairs(pairs);
        return;
      }
      const command=this.inputs();
      if(!command){
        this.clear();
        this.report.textContent=this.kind==="assemblyDrive"?"Add an active joint with a free coordinate.":
          this.kind==="assemblyGuidedChain"?"Choose driver and idler joints, then select the link Parts.":
          this.kind==="assemblyMotionLink"?"Choose two active revolute joints.":
          this.kind==="assemblyRigidGroup"?"Shift-click to add at least two Parts.":"Select the required references.";
        return;
      }
      const response=await this.request(command,true);
      if(!current())return;
      const op=response.operation;
      if(!("result" in op)||!op.result)throw Error("Missing assembly preview");
      this.command=command;
      this.result=op.result;
      const moved=this.cb.previewAssembly(this.result);
      const lines=[this.result.freedoms+(this.result.freedoms===1?" assembly degree of freedom":" assembly degrees of freedom")];
      if(this.result.warnings)lines.push(...this.result.warnings);
      if(command.type==="assemblyDrive"){
        const {axis,joint}=command.inputs;
        const value=this.result.coordinates[joint]?.[axis];
        const unit=axis.startsWith("r")?this.scene.units.angle:this.scene.units.length;
        if(value!=null)lines.push("Achieved "+formatDimension(value/unitScale[unit])+" "+unit);
      }
      if(command.type==="assemblyMove"&&this.result.stop&&xyz.every(s=>!this.fields.get("rotate"+s)!.value)){
        const first=this.occurrences.find(o=>o.path===this.paths[0]);
        const end=moved?.find(o=>o.path===this.paths[0]);
        if(first&&end){
          const space=command.inputs.space;
          const basis=space==="local"?first:space==="parent"?this.occurrences.find(o=>o.path===first.parentPath):undefined;
          const delta=new Vector3().setFromMatrixPosition(end.world).sub(new Vector3().setFromMatrixPosition(first.world));
          if(basis)delta.applyMatrix4(basis.world.clone().setPosition(0,0,0).invert());
          const unit=this.scene.units.length;
          lines.push("Achieved XYZ ("+delta.toArray().map(n=>formatDimension(n/unitScale[unit])).join(", ")+") "+unit);
        }
      }
      if(this.result.stop)lines.push("Stopped by "+this.result.stop);
      this.report.textContent=lines.join(". ");
      this.showPairs(this.result.contacts);
      this.handles();
      this.cb.status(this.report.textContent);
    }catch(error){
      if(current()){
        this.command=undefined;
        this.clear();
        this.error.textContent=error instanceof Error?error.message:String(error);
      }
    }finally{
      this.pending=false;
      if(this.active&&version!==this.version)this.task=this.preview();
      // The Drive result changes the pose and Apply readiness only. A
      // different joint or contact selection still refreshes the tree.
      else if(this.active)this.cb.changed(this.kind==="assemblyDrive");
    }
  }
  private handles(){
    const frame=this.result?.frames[this.kind==="assemblyInspect"?this.inspectedFrame:0];
    const into=this.occurrences.find(o=>o.path===this.context)?.world.clone().invert()??new Matrix4();
    if(this.kind==="assemblyConnector"||this.kind==="assemblyJoint"||this.kind==="assemblyInspect"){
      if(!frame)return this.cb.assemblyAxes([0,0,0],[]);
      const point=new Vector3(frame[0][3],frame[1][3],frame[2][3]).applyMatrix4(into);
      const ends=[0,1,2].map(i=>point.clone().addScaledVector(
        new Vector3(frame[0][i],frame[1][i],frame[2][i]).transformDirection(into),this.cb.pixelLength()*45).toArray());
      return this.cb.assemblyAxes(point.toArray(),ends);
    }
    if(this.move&&this.slot!=="pivot"){
      const first=this.occurrences.find(o=>o.path===this.paths[0]);
      if(!first)return this.cb.handles();
      const space=this.read<MoveSpace>("space");
      const parent=this.occurrences.find(o=>o.path===first.parentPath);
      const basis=into.clone().multiply(space==="local"?first.world:space==="parent"&&parent?parent.world:new Matrix4());
      const origin=frame?new Vector3(frame[0][3],frame[1][3],frame[2][3]):new Vector3().setFromMatrixPosition(first.world);
      return this.cb.handles(this.move.handles(origin.applyMatrix4(into).toArray(),basis));
    }
    if(!frame||this.kind!=="assemblyDrive"||this.checked("home"))return this.cb.handles();
    const {field,input,element}=this.grips.get(this.axis)!;
    const index="xyz".indexOf(this.axis.slice(-1));
    const turn=this.axis.startsWith("r");
    const direction=(i:number)=>new Vector3(frame[0][i],frame[1][i],frame[2][i]).transformDirection(into).toArray();
    const origin=new Vector3(frame[0][3],frame[1][3],frame[2][3]).applyMatrix4(into).toArray();
    let before=field.expression,previous=field.value;
    this.cb.handles([{id:"assembly-drive",label:axisNames[this.axis],kind:turn?"angle":"length",
      origin,direction:direction(turn?(index+1)%3:index),tangent:direction((index+2)%3),
      unit:field.unit,value:field.value,min:-Infinity,max:Infinity,
      revolve:turn?{side:1,radius:0,symmetric:false,compact:true}:undefined,
      inputs:[{element,offset:turn?[0,0]:[-86,-32]}],
      begin:()=>{before=field.expression;previous=field.value},
      change:value=>field.setFromHandle(value,input),
      finish:cancelled=>{if(cancelled){field.load(before,previous);this.changed(true)}}}]);
  }
  async apply(){
    if(!this.ready||!this.command)throw Error("Wait for a valid assembly preview");
    return this.request(this.command);
  }
  async cancel(){this.close(false);await this.task;await this.cb.discardPreview()}
  suspend(){this.active=false;this.version++}
  resume(){this.active=true;this.changed()}
  close(discard=true){
    this.suspend();
    for(const field of this.fields.values())field.invalidate();
    if(discard)void this.task?.then(()=>this.cb.discardPreview()).catch(e=>this.cb.status(String(e)));
  }
}
