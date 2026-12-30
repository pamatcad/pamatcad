import { Matrix4 } from "three";
import type { PartAction, PartDatum, PartInstance, Parts, SketchProxy } from "@pamatcad/sdk";
import type { SelectionItem } from "./selection";

export const datumNames:Record<PartDatum,string>={
  frame:"Origin",point:"Origin point",x:"X axis",y:"Y axis",z:"Z axis",xy:"XY plane",xz:"XZ plane",yz:"YZ plane"
};
export const datumKinds=Object.keys(datumNames) as PartDatum[];
export const datumId=(datum:PartDatum,path="")=>"@origin:"+datum+path;
export const pathIds=(path?:string)=>path?.split("|").filter(Boolean)??[];

// Virtual picks stay scoped to an occurrence. They never become construction features.
export function datumItem(sceneId:string,id:string):SelectionItem|undefined {
  if(!id.startsWith("@origin:"))return;
  const [kind,...path]=id.slice(8).split("|");
  const datum=datumKinds.find(d=>d===kind);
  if(!datum)return;
  const base={datum,partPath:path.length?"|"+path.join("|"):undefined};
  if(datum==="point"||datum==="frame")return {...base,kind:"point",ref:{sceneId,id}};
  if(datum.length===1)return {...base,kind:"axis",ref:{sceneId,id}};
  return {...base,kind:"plane",id};
}

export type PartOccurrence = {
  path: string;
  parentPath?: string;
  instance: string;
  part: string;
  label: string;
  qualifiedName: string;
  grounded: boolean;
  origin: [number, number, number];
  world: Matrix4;
};

function matrix([x, y, z]: PartInstance["placement"]) {
  return new Matrix4().set(...x, ...y, ...z, 0, 0, 0, 1);
}

export function partOccurrences(parts: Parts): PartOccurrence[] {
  const result: PartOccurrence[] = [];
  const children = new Map<string | null, [string, PartInstance][]>();
  const entries = Object.entries(parts.instances).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
  for (const [id, instance] of entries) {
    if (!instance) continue;
    const siblings = children.get(instance.parent) ?? [];
    children.set(instance.parent, siblings);
    siblings.push([id, instance]);
  }

  function visit(parent: string | null, root?: PartOccurrence) {
    const counts = new Map<string, number>();
    for (const [instance, item] of children.get(parent) ?? []) {
      if (parts.removedOccurrences?.includes((root?.path ?? "") + "|" + instance)) continue;
      const number = (counts.get(item.part) ?? 0) + 1;
      counts.set(item.part, number);
      const path=(root?.path ?? "") + "|" + instance;
      const placement = parts.placements?.[path] ?? item.placement;
      const local = matrix(placement);
      const label = (parts.definitions[item.part] ?? item.part) + " · " + number;
      const occurrence: PartOccurrence = {
        instance,
        part: item.part,
        parentPath: root?.path,
        path,
        grounded: item.grounded,
        label,
        origin: [placement[0][3], placement[1][3], placement[2][3]],
        qualifiedName: root ? root.qualifiedName + " / " + label : label,
        world: root ? root.world.clone().multiply(local) : local,
      };
      result.push(occurrence);
      visit(item.part, occurrence);
    }
  }

  visit(null);
  return result;
}

export function previewOccurrences(parts: Parts, action: Pick<Extract<PartAction, { type: "place" }>, "instances" | "resolved" | "copy">) {
  const instances = { ...parts.instances };
  if (action.resolved) {
    const transform = matrix(action.resolved);
    for (const id of action.instances) {
      const source = instances[id];
      if (!source) continue;
      const elements = matrix(source.placement).premultiply(transform).elements;
      const row = (i: number): [number, number, number, number] =>
        [elements[i], elements[4 + i], elements[8 + i], elements[12 + i]];
      instances[action.copy ? "preview/" + id : id] = { ...source, placement: [row(0), row(1), row(2)] };
    }
  }
  return partOccurrences({ ...parts, instances });
}

export function previewSketches(sketches: Map<string, SketchProxy>, action: Extract<PartAction, { type: "moveSketches" }>) {
  const view = new Map(sketches);
  const transform = action.resolved;
  if (!transform) return view;
  type XYZ = [number, number, number];
  const apply = (v: XYZ, point = true): XYZ => transform.map(
    row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2] + (point ? row[3] : 0),
  ) as XYZ;
  for (const id of action.sketches) {
    const source = sketches.get(id);
    if (!source) continue;
    const frame = source.frame;
    view.set(action.copy ? "preview/" + id : id, {
      ...source,
      frame: { origin: apply(frame.origin), u: apply(frame.u, false), v: apply(frame.v, false), normal: apply(frame.normal, false) },
      curves: source.curves.map(c => ({ ...c, points: c.points.map(p => apply(p)) })),
      points: source.points.map(p => ({ ...p, position: apply(p.position) })),
      regions: source.regions?.map(r => ({
        ...r, boundary: r.boundary.map(p => apply(p)), holes: r.holes.map(h => h.map(p => apply(p))),
      })) ?? null,
    });
  }
  return view;
}

export function choosePart(title: string, choices: { id: string; name: string }[], initial?: string): Promise<string | null> {
  const dialog = document.createElement("dialog");
  dialog.className = "store-name-dialog";
  dialog.setAttribute("aria-label", title);
  const heading = document.createElement("h2");
  heading.textContent = title;
  const form = document.createElement("form");
  form.method = "dialog";
  const select = document.createElement("select");
  select.setAttribute("aria-label", title);
  for (const { id, name } of choices) select.add(new Option(name, id));
  if (initial && choices.some(c => c.id === initial)) select.value = initial;
  const apply = document.createElement("button");
  apply.textContent = "Apply";
  apply.disabled = !choices.length;
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.onclick = () => dialog.close();
  form.onsubmit = event => {
    event.preventDefault();
    dialog.close("apply");
  };
  const label = document.createElement("label");
  label.append(title === "Move to Part" ? "Destination Part" : "Part", select);
  const fullName = document.createElement("small");
  const showName = () => {
    fullName.textContent = select.selectedOptions[0]?.text ?? "";
    fullName.hidden = false;
    fullName.hidden = fullName.offsetHeight <= parseFloat(getComputedStyle(fullName).lineHeight);
  };
  select.onchange = showName;
  const footer = document.createElement("footer");
  footer.append(cancel, apply);
  form.append(label, fullName, footer);
  dialog.append(heading, form);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === "apply" ? select.value : null);
    };
    dialog.showModal();
    showName();
    select.focus();
  });
}
