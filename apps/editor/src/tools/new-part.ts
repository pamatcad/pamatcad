import type { ToolInput } from "../tool-window";
import type { Scene } from "@pamatcad/sdk";
import { selectionOwner, type SelectionItem } from "../selection";

export class NewPartTool {
  readonly filter = "all";
  readonly pending = false;
  readonly profiles: SelectionItem[] = [];
  originalSelection: SelectionItem[] = [];
  editFeature?: string;
  private readonly name: HTMLInputElement;
  private readonly list: HTMLElement;
  private readonly hint: HTMLElement;

  constructor(panel: HTMLElement, private scene: Scene, private parent: string | null,
    private members: Map<string, {label: string; item: SelectionItem}>, suggestedName: string,
    private changed: () => void) {
    this.name = panel.querySelector("#part-name")!;
    this.name.value = suggestedName;
    this.name.oninput = () => this.update();
    this.list = panel.querySelector("#part-members")!;
    this.hint = panel.querySelector("#part-hint")!;
  }

  get selection() { return this.profiles; }
  get ready() { return !!this.name.value.trim() && this.profiles.length > 0; }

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
    const id = selectionOwner(item), member = this.members.get(id);
    if (!member) return;
    const index = this.profiles.findIndex(selected => selectionOwner(selected) === id);
    if (index >= 0) this.profiles.splice(index, 1);
    else this.profiles.push(member.item);
    this.update();
  }

  private update() {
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
      remove.onclick = () => this.select(item);
      row.append(label, remove);
      this.list.append(row);
    }
    this.hint.hidden = this.profiles.length > 0;
    this.changed();
  }

  load(feature: ToolInput) {
    if (feature.operation.type !== "part" || feature.operation.inputs.action.type !== "create") throw Error("Expected a Part creation");
    const action = feature.operation.inputs.action;
    this.name.value = action.name;
    this.editFeature = feature.id;
    this.seed(action.objects.flatMap(id => this.members.get(id)?.item ?? []));
  }

  get reviewInputs() {
    return {sceneId: this.scene.id, action: {type: "create" as const, name: this.name.value.trim(),
      parent: this.parent, objects: this.profiles.map(selectionOwner)}};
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
