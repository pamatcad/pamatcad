import type { ToolInput } from "../tool-window";
import type { AlignReference, BodyProxy, PartOrigin, Parts, Scene, SketchProxy } from "@pamatcad/sdk";
import { datumNames, pathIds } from "../parts";
import { GeometrySelector } from "../geometry-selector";
import { alignmentItem, alignmentPick } from "./origin-picker";
import { selectionOwner, type SelectionItem } from "../selection";

type FrameSlot="point"|"z"|"x";
const fields={point:"Origin point",z:"Z direction",x:"X reference"};

export class NewPartTool {
  get filter(){return this.slot?"align" as const:"all" as const}
  private slot?:FrameSlot;
  private frame:Partial<Record<FrameSlot,AlignReference>>={};
  private picks:Partial<Record<FrameSlot,SelectionItem>>={};
  private selectors=new Map<FrameSlot,GeometrySelector>();
  private origin:HTMLSelectElement;
  private custom:HTMLElement;
  readonly pending = false;
  readonly profiles: SelectionItem[] = [];
  originalSelection: SelectionItem[] = [];
  editFeature?: string;
  private readonly name: HTMLInputElement;
  private readonly list: HTMLElement;
  private readonly hint: HTMLElement;

  constructor(panel: HTMLElement, private scene: Scene, private parent: string | null,
    private members: Map<string, {label: string; item: SelectionItem}>, suggestedName: string,
    private changed: () => void,private context:string|undefined,private parts:Parts|undefined,
    private bodies:Map<string,BodyProxy>,private sketches:Map<string,SketchProxy>) {
    this.name = panel.querySelector("#part-name")!;
    this.name.value = suggestedName;
    this.name.oninput = () => this.update();
    this.list = panel.querySelector("#part-members")!;
    this.hint = panel.querySelector("#part-hint")!;
    this.origin=panel.querySelector("#part-origin")!;
    this.custom=panel.querySelector("#part-custom")!;
    this.origin.onchange=()=>{
      this.slot=this.origin.value==="custom"?"point":undefined;
      this.update();
    };
    for(const slot of Object.keys(fields) as FrameSlot[]){
      const id="part-"+slot;
      GeometrySelector.populate(panel.querySelector("#"+id)!,id,fields[slot]);
      this.selectors.set(slot,new GeometrySelector(panel,id,()=>{
        this.slot=slot;this.update();
      },()=>{
        delete this.frame[slot];delete this.picks[slot];this.slot=slot;this.update();
      }));
    }
    panel.querySelector<HTMLButtonElement>("#part-select-members")!.onclick=()=>{this.slot=undefined;this.update()};
  }

  get selection() { return this.origin.value==="custom"?[...this.profiles,...Object.values(this.picks)]:this.profiles; }
  get ready() {
    return !!this.name.value.trim() && this.profiles.length > 0 &&
      (this.origin.value!=="custom"||!!(this.frame.point&&this.frame.z&&this.frame.x));
  }

  seed(items: SelectionItem[]) {
    this.originalSelection = [...items];
    for (const id of new Set(items.map(selectionOwner))) {
      const member = this.members.get(id);
      if (member) this.profiles.push(member.item);
    }
    this.update();
  }

  select(item?: SelectionItem) {
    if (!item) return;
    if(this.slot){
      const pick=alignmentPick(item,this.scene,this.bodies,this.sketches,this.parts,this.context);
      if(!pick)return;
      const g=pick.ref.geometry;
      if(this.slot==="point"&&(g.type==="plane"||g.type==="axis"||g.type==="cylinder"||g.type==="datum"&&g.datum!=="point"&&g.datum!=="frame")){
        this.hint.textContent="Choose a vertex, point, edge midpoint or circular center.";
        this.hint.hidden=false;return;
      }
      this.frame[this.slot]=pick.ref;this.picks[this.slot]=pick.item??item;
      this.slot=(["point","z","x"] as const).find(s=>!this.frame[s]);
      this.update();return;
    }
    const id = selectionOwner(item), member = this.members.get(id);
    if (!member) return;
    const index = this.profiles.findIndex(selected => selectionOwner(selected) === id);
    if (index >= 0) this.profiles.splice(index, 1);
    else this.profiles.push(member.item);
    this.update();
  }

  private update() {
    this.custom.hidden=this.origin.value!=="custom";
    for(const [slot,selector] of this.selectors){
      const g=this.frame[slot]?.geometry;
      const label=!g?"":g.type==="datum"?datumNames[g.datum]:g.type==="curve"?g.at==="center"?"Circle center":slot==="point"?"Midpoint":"Curve tangent":
        g.type==="point"?g.point.type==="vertex"?"Vertex":"Point":g.type==="plane"?"Plane normal":g.type==="cylinder"?"Cylinder axis":"Axis";
      selector.show(g?[label]:[],this.slot===slot);
    }
    this.hint.textContent="Select bodies, sketches or construction geometry.";
    this.list.replaceChildren();
    for (const item of this.profiles) {
      const member = this.members.get(selectionOwner(item))!;
      const row = document.createElement("div");
      row.className = "extrude-pick-group";
      const label = document.createElement("span");
      label.className = "extrude-pick";
      label.textContent = member.label;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "extrude-clear";
      remove.textContent = "×";
      remove.setAttribute("aria-label", "Remove " + member.label);
      remove.onclick = () => {this.slot=undefined;this.select(item)};
      row.append(label, remove);
      this.list.append(row);
    }
    this.hint.hidden = this.profiles.length > 0;
    this.changed();
  }

  load(feature: ToolInput) {
    if (feature.operation.type !== "part" || feature.operation.inputs.action.type !== "create") throw Error("Expected a Part creation");
    const action = feature.operation.inputs.action;
    this.origin.value=action.frame?.type??"geometryCenter";
    if(action.frame?.type==="custom"){
      const {point,z,x}=action.frame;
      this.frame={point,z,x};
      for(const slot of this.selectors.keys()){
        const item=alignmentItem(action.frame[slot],this.scene.id,this.bodies);
        if(item)this.picks[slot]=item;
      }
    }
    this.name.value = action.name;
    this.editFeature = feature.id;
    this.seed(action.objects.flatMap(id => this.members.get(id)?.item ?? []));
  }

  get reviewInputs() {
    const frame:PartOrigin|undefined=this.origin.value==="custom"
      ? {type:"custom",context:pathIds(this.context),point:this.frame.point!,z:this.frame.z!,x:this.frame.x!}
      : this.origin.value==="parent"?{type:"parent"}:undefined;
    return {sceneId: this.scene.id, action: {type: "create" as const, name: this.name.value.trim(),
      parent: this.parent, objects: this.profiles.map(selectionOwner),frame}};
  }
  async apply() {
    const result = await this.scene.parts.apply(this.reviewInputs.action, this.editFeature);
    if (!("id" in result)) throw Error("Expected a committed Part");
    return result;
  }

  resume() { this.update(); }
  suspend() {}
  close() {}
  async cancel() {}
}
