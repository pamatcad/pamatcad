import type { Formula, FormulaUnit } from "@pamatcad/sdk";
import { Matrix4, MathUtils, Vector3 } from "three";
import pivotMarker from "../icons/handle-sketch-pivot.svg?raw";
import type { FormulaInput } from "../formula-input";
import type { ToolHandle } from "../tool-handles";

/** One set of translation, plane, pivot and rotation grips for rigid placements. */
export class MoveHandles {
  private readonly moveFields = new Map<string, HTMLLabelElement>();
  moveInput = "rotateZ";
  private movePivot: HTMLButtonElement;
  constructor(private fields: Map<string, FormulaInput>, private showHandles: () => void,
    private change: () => void, pickPivot?: () => void) {
    for (const [id, field] of this.fields) {
      if (!id.startsWith("translate") && !id.startsWith("rotate")) continue;
      const label = document.createElement("label");
      label.className = "sketch-move-field";
      const axis = document.createElement("span");
      axis.textContent = (id.startsWith("rotate") ? "∠" : "") + id.slice(-1);
      const input = document.createElement("textarea");
      input.id = "move-canvas-" + id;
      input.rows = 1;
      input.setAttribute("aria-label", (id.startsWith("rotate") ? "Rotate " : "Translate ") + id.slice(-1));
      label.append(axis, input);
      this.moveFields.set(id, label);
      field.bind(input, () => {});
      field.input.onfocus = () => {
        this.moveInput = id;
        this.showHandles();
      };
    }
    this.movePivot = document.createElement("button");
    this.movePivot.type = "button";
    this.movePivot.className = "sketch-move-pivot";
    this.movePivot.innerHTML = pivotMarker;
    const source = document.createElement("span");
    source.innerHTML = pivotMarker;
    this.movePivot.append(source);
    this.movePivot.disabled = !pickPivot;
    this.movePivot.setAttribute("aria-label", this.movePivot.disabled ? "Origin" : "Pick pivot");
    this.movePivot.dataset.tooltip = this.movePivot.getAttribute("aria-label")!;
    this.movePivot.onclick = pickPivot ?? null;
  }
  get focused() {
    return [...this.moveFields.values()].some(label => label.contains(document.activeElement));
  }
  handles(source: [number,number,number], basis: Matrix4) {
    const axes = ["X","Y","Z"];
    const directions=axes.map((_,i)=>new Vector3().setFromMatrixColumn(basis,i).normalize().toArray());
    const position=new Vector3(...source);
    for(const [i,axis] of axes.entries())position.addScaledVector(new Vector3(...directions[i]),this.fields.get("translate"+axis)!.value);
    const origin=position.toArray();
    const activeAxis = this.moveInput.startsWith("plane")
      ? axes.find(axis => !this.moveInput.includes(axis))! : this.moveInput.slice(-1);
    const handles: ToolHandle[] = [];
    for (const [i,axis] of axes.entries()) for (const kind of ["length","plane","angle"] as const) {
      if (kind === "angle" && axis !== activeAxis) continue;
      const j = (i+1)%3, k = (i+2)%3;
      const pair = [Math.min(j,k),Math.max(j,k)];
      const name = kind === "plane" ? pair.map(n => axes[n]).join("") : axis;
      const id = (kind === "plane" ? "plane" : kind === "angle" ? "rotate" : "translate") + name;
      const ids = kind === "plane" ? pair.map(n => "translate"+axes[n]) : [id];
      const fields = ids.map(key => this.fields.get(key)!);
      const direction = new Vector3(...directions[kind === "plane" ? pair[0] : kind === "angle" ? j : i]);
      const tangent = new Vector3(...directions[kind === "plane" ? pair[1] : k]);
      // The command applies X, then Y, then Z. Only later rotations move this ring's basis.
      if (kind === "angle") for (let n = i+1; n < axes.length; n++) {
        const turn = MathUtils.degToRad(this.fields.get("rotate"+axes[n])!.value);
        const normal = new Vector3(...directions[n]).multiplyScalar(Math.sign(basis.determinant()));
        direction.applyAxisAngle(normal, turn);
        tangent.applyAxisAngle(normal, turn);
      }
      const labels = ids.map(key => this.moveFields.get(key)!);
      let original: {expression:Formula<FormulaUnit>; value:number}[];
      handles.push({
        id, kind, style:"move", origin, rotationAxis:activeAxis, axisLabel:kind === "length" ? axis : undefined,
        label:kind === "angle" ? "Rotate around "+axis : kind === "plane" ? "Move in "+name : "Move along "+axis,
        direction:direction.toArray(), tangent:tangent.toArray(),
        value:fields[0].value, value2:fields[1]?.value, unit:fields[0].unit,
        inputs:this.moveInput === id ? labels.map(element => ({element,offset:[0,-40]})) : [],
        begin:() => { original = fields.map(field => ({expression:field.expression, value:field.value})); },
        activate:() => { this.moveInput = id; this.showHandles(); },
        change:(value,second) => {
          fields.forEach((field,index) => {
            const next = index ? second! : value;
            if (next !== field.value) field.setFromHandle(next, labels[index].querySelector("textarea")!);
          });
        },
        finish:cancelled => {
          if (!cancelled) {
            const input = labels[0].querySelector("textarea")!;
            if (!labels.some(label => label.contains(document.activeElement))) {
              input.focus({preventScroll:true});
              input.select();
            }
            return;
          }
          if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
          fields.forEach((field,index) => field.load(original[index].expression, original[index].value));
          this.change();
        },
      });
    }
    handles.push({ id:"move-pivot", style:"point", kind:"plane", label:"Pick pivot", origin, guideFrom:source,
      direction:directions[0], tangent:directions[1], unit:this.fields.get("translateX")!.unit, value:0,
      inputs:[{element:this.movePivot!,offset:[0,0]}], change:()=>{} });
    return handles;
  }
}
