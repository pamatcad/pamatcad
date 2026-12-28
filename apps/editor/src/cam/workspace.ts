import { confirmAction } from "../confirmation";
import type { CamProgram, CamState, CamSetup, CamStep, CamAction, CamKind } from "@pamatcad/sdk";
import type { Viewport } from "../viewport";
import { node, button, input, diameterLabel, Panel, report, strip, download, select, choices } from "./panel";
import { type DocumentView, operationForm, setupForm, warning } from "./forms";
import { library, uid, manager } from "./library";
import { display, simulate } from "./display";

export class CamWorkspace {
  ready?: Promise<void>;
  private doc?: DocumentView;
  private tree = document.getElementById("cam-tree")!;
  private state: CamState = { groups: [] };
  private current = "";
  private selected = new Set<string>();
  private hidden = new Set<string>();
  private showStock = true;
  private showPaths = true;
  private panel?: Panel;
  private stop?: () => void;
  private serial = 0;
  private program?: CamProgram;
  private message = "";
  private get group() {
    return this.state.groups.find((g) => g.setup.id === this.current);
  }
  constructor(private view: Viewport) {
    for (const action of document.querySelectorAll<HTMLButtonElement>("[data-cam]")) {
      action.onclick = () => void this.run(action.dataset.cam!).catch(report);
    }
    window.addEventListener("storage", () => {
      if (this.doc) this.render();
    });
  }
  activate(doc?: DocumentView) {
    if (this.doc === doc) return;
    this.close();
    this.doc = doc;
    this.tree.hidden = !doc;
    this.state = { groups: [] };
    this.program = undefined;
    this.selected.clear();
    this.hidden.clear();
    this.message = "";
    this.view.setCam();
    const token = ++this.serial;
    this.ready = undefined;
    if (!doc) return;
    this.render();
    this.ready = doc.scene.cam
      .state()
      .then((state) => {
        if (token !== this.serial) return;
        this.state = state;
        this.choose(this.group?.setup.id ?? state.groups[0]?.setup.id ?? "");
      })
      .catch(report);
  }
  invalidate() {
    if (this.doc) {
      const d = this.doc;
      this.activate(undefined);
      this.activate(d);
    }
  }
  private close() {
    this.stop?.();
    this.stop = undefined;
    this.panel?.dispose();
    this.panel = undefined;
    this.draw();
  }
  private open(title: string) {
    this.close();
    this.panel = new Panel(title, this.doc!.scene, () => this.close());
    return this.panel;
  }
  private choose(id: string) {
    this.current = id;
    this.selected.clear();
    this.hidden.clear();
    this.program = undefined;
    this.message = "";
    this.serial++;
    this.close();
    this.render();
  }
  private draw() {
    const g = this.group;
    if (!this.doc || !g) this.view.setCam();
    else
      display(
        this.view,
        this.doc,
        g.setup,
        this.showPaths ? this.program : undefined,
        this.showStock,
        this.hidden,
      );
  }
  private render() {
    const root = this.tree;
    root.replaceChildren();
    const heading = strip(root);
    node("strong", heading, "Manufacturing");
    button(heading, "+ Setup", () => this.setup());
    for (const g of this.state.groups) {
      const bar = node("div", root);
      bar.className = "cam-line";
      const b = button(bar, g.setup.name, () => this.choose(g.setup.id));
      b.setAttribute("aria-pressed", String(g === this.group));
      b.ondblclick = () => this.setup(g.setup);
      button(bar, "⋯", () => {
        this.choose(g.setup.id);
        this.menu();
      }).ariaLabel = "Setup actions";
      b.oncontextmenu = (e) => {
        e.preventDefault();
        this.choose(g.setup.id);
        this.menu();
      };
      if (g !== this.group) continue;
      node(
        "small",
        root,
        g.setup.machine.name + " · G" + g.setup.workOffset + " · " + g.setup.fixtures.length + " fixtures",
      );
      input(root, "Stock", this.showStock, (v) => {
        this.showStock = v === "true";
        this.draw();
      });
      for (const [index, step] of g.steps.entries()) {
        const op = step.operation;
        const row = node("div", root);
        row.className = "cam-line cam-step";
        row.draggable = true;
        row.ondragstart = (e) => e.dataTransfer?.setData("text/x-pamatcad-step", op.id);
        row.ondragover = (e) => e.preventDefault();
        row.ondrop = (e) => {
          e.preventDefault();
          const id = e.dataTransfer?.getData("text/x-pamatcad-step");
          if (id) void this.edit("move", String(index), id).catch(report);
        };
        const issue = warning(op.tool);
        const ready = this.program?.paths.some((p) => p.id === op.id);
        const title = (issue ? "⚠ " : step.suppressed ? "– " : ready ? "✓ " : "○ ") + op.name + ", " + diameterLabel(op.tool);
        const select = node("button", row, title);
        select.type = "button";
        select.title = [issue, op.tool.name, step.suppressed ? "Suppressed" : ready ? "Ready" : "Generate path"]
          .filter(Boolean)
          .join(" · ");
        select.setAttribute("aria-pressed", String(this.selected.has(op.id)));
        select.classList.toggle("warning", !!issue);
        select.onclick = (e) => {
          if (!(e.ctrlKey || e.metaKey || e.shiftKey)) this.selected.clear();
          if (this.selected.has(op.id)) this.selected.delete(op.id);
          else this.selected.add(op.id);
          root
            .querySelectorAll(".cam-step button:first-child")
            .forEach((b, i) => b.setAttribute("aria-pressed", String(this.selected.has(g.steps[i].operation.id))));
        };
        select.ondblclick = () => this.operation(step.kind, step);
        select.oncontextmenu = (e) => {
          e.preventDefault();
          this.menu(step);
        };
        const eye = node("input", row);
        eye.type = "checkbox";
        eye.checked = !this.hidden.has(op.id);
        eye.ariaLabel = "Show " + op.name;
        eye.onchange = () => {
          if (eye.checked) this.hidden.delete(op.id);
          else this.hidden.add(op.id);
          this.draw();
        };
        button(row, "⋯", () => this.menu(step)).ariaLabel = op.name + " actions";
      }
    }
    const message = node("output", root, this.message);
    message.id = "cam-message";
    message.ariaLive = "polite";
  }
  private menu(step?: CamStep) {
    const group = this.group!;
    const id = step?.operation.id;
    const panel = this.open(step?.operation.name ?? group.setup.name);
    const p = panel.body;
    const name = input(p, "Name", step?.operation.name ?? group.setup.name, () => {});
    button(p, "Rename", () => this.edit("rename", name.value, id));
    const bar = strip(p);
    button(bar, "Edit", () => (step ? this.operation(step.kind, step) : this.setup(group.setup)));
    button(bar, "Duplicate", () => this.edit("duplicate", uid(), id));
    if (step) {
      button(bar, step.suppressed ? "Enable" : "Suppress", () =>
        this.edit("suppress", String(!step.suppressed), id),
      );
      if (warning(step.operation.tool)) {
        node("small", p, "⚠ " + warning(step.operation.tool) + " · Saved values are still in use.");
      }
    }
    button(bar, "Delete", async () => {
      if (await confirmAction("Delete " + name.value + "?", "Delete", "Delete " + (step ? "operation" : "setup"))) return this.edit("remove", "", id);
    });
    const index = step ? group.steps.indexOf(step) : this.state.groups.indexOf(group);
    button(bar, "Up", () => this.edit("move", String(Math.max(0, index - 1)), id));
    button(bar, "Down", () => this.edit("move", String(index + 1), id));
    for (const cmd of ["Generate path", "Simulate", "Generate G-code"])
      button(p, cmd, () => {
        this.close();
        this.selected = new Set(id ? [id] : []);
        this.render();
        return this.run(cmd);
      });
  }
  private async edit(action: CamAction, value: string, step?: string) {
    const doc = this.doc!;
    const state = await doc.scene.cam.edit({ setup: this.current, step, action, value });
    if (doc !== this.doc) return;
    this.state = state;
    this.choose(this.group?.setup.id ?? state.groups[0]?.setup.id ?? "");
  }
  private setup(old?: CamSetup) {
    const doc = this.doc!;
    const panel = this.open(old ? "Edit setup" : "New setup");
    setupForm(
      panel,
      this.view,
      doc,
      old,
      this.state.groups.length + 1,
      (s) => display(this.view, doc, s),
      async (setup) => {
        const state = await doc.scene.cam.setup({ setup });
        if (doc !== this.doc) return;
        this.state = state;
        this.choose(setup.id);
      },
    );
  }
  private operation(kind: CamKind, step?: CamStep) {
    const doc = this.doc!,
      g = this.group!;
    const panel = this.open(kind === "pocket" ? "Pocket" : "Contour");
    operationForm(panel, doc, g.setup, kind, step?.operation, async (operation) => {
      const state = await doc.scene.cam[kind]({ setup: g.setup.id, operation });
      if (doc !== this.doc) return;
      this.state = state;
      this.choose(g.setup.id);
      await this.generate([]);
    });
  }
  private async generate(ids: string[]) {
    const token = ++this.serial;
    const g = this.group!;
    this.message = "Generating…";
    this.render();
    button(this.tree, "Cancel", () => {
      this.serial++;
      this.message = "Generation cancelled";
      this.render();
    });
    try {
      const program = await this.doc!.scene.cam.generate({ setup: g.setup.id, steps: ids });
      if (token !== this.serial) return;
      this.program = program;
      this.showPaths = true;
      this.message = [
        program.paths.length +
          (program.paths.length === 1 ? " path · " : " paths · ") +
          program.paths.reduce((sum, p) => sum + p.seconds, 0).toFixed(1) +
          " s",
        ...program.warnings,
      ].join("\n");
      this.draw();
      return program;
    } catch (error) {
      if (token === this.serial) {
        this.program = undefined;
        this.draw();
        this.message = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (token === this.serial) this.render();
    }
  }
  private async run(cmd: string) {
    const doc = this.doc;
    if (!doc) return;
    if (cmd === "New setup") {
      this.setup();
      return;
    }
    if (["Machines", "Tool library", "Posts"].includes(cmd)) {
      manager(
        this.open(cmd),
        cmd === "Machines" ? "machines" : cmd === "Posts" ? "posts" : "tools",
        () => {
          this.close();
          this.render();
        },
        async (source,split) => {
          if (!this.group) throw Error("Create a setup and step for the test program");
          const files = await doc.scene.cam.generateGcode({
            setup: this.current,
            steps: [...this.selected],
            source,split,
          });
          return files.map((f) => f.content).join("\n");
        },
      );
      return;
    }
    if (!this.group) throw Error("Create a setup first");
    if (cmd === "Edit setup") {
      this.setup(this.group.setup);
      return;
    }
    if (cmd === "Contour" || cmd === "Pocket") {
      this.operation(cmd === "Contour" ? "contour" : "pocket");
      return;
    }
    this.close();
    if (cmd === "Show paths" && this.program) {
      this.showPaths = !this.showPaths;
      this.draw();
      return;
    }
    let ids = [...this.selected];
    // Preview and simulation can include missing prerequisites automatically.
    // Never add unselected operations to machine output.
    if (cmd !== "Generate G-code" && ids.length) {
      const steps=this.group.steps.filter(s=>!s.suppressed);
      const last=steps.findLastIndex(s=>s.operation.remaining&&ids.includes(s.operation.id));
      if(last>=0)ids=steps.filter((s,i)=>i<=last||ids.includes(s.operation.id)).map(s=>s.operation.id);
    }
    const program = await this.generate(ids);
    if (!program?.paths.some(p=>p.moves.length)) return;
    if (cmd === "Simulate") {
      this.stop = simulate(this.open("Simulate"), this.view, doc, this.group.setup, program);
    } else if (cmd === "Generate G-code") this.export(doc, program, ids);
  }
  private export(doc: DocumentView, program: CamProgram, steps: string[]) {
    const panel = this.open("Generate G-code");
    const p = panel.body,
      posts = library().posts;
    node("strong", p, program.machine.name + " · G" + program.workOffset);
    for (const path of program.paths)
      node("small", p, path.name + " · " + path.tool.name + " · " + path.seconds.toFixed(1) + " s");
    const post = select(p, "Post", program.machine.post, choices(posts), id => {
      outputs.replaceChildren();
      split.checked=posts.find(p=>p.id===id)?.split ?? true;
    });
    const split = input(p, "Split on tool change", posts.find(p=>p.id===post.value)?.split ?? program.machine.split, () => outputs.replaceChildren());
    const outputs = node("section", p);
    node(
      "small",
      p,
      "Review work zero, spindle, tools, fixture clearances and output before running. Simulation shows the pre-posted path.",
    );
    panel.save("Generate", async () => {
      const chosen = posts.find((v) => v.id === post.value);
      if (!chosen) throw Error("Select an available post");
      const files = await doc.scene.cam.generateGcode({
        setup: program.setup,
        steps,
        source: chosen.id === "grbl" ? undefined : chosen.source,
        split: split.checked,
      });
      outputs.replaceChildren();
      for (const f of files) {
        button(outputs, "Save " + f.name, () => download(f.name, f.content));
        const area = node("textarea", outputs);
        area.readOnly = true;
        area.value = f.content;
      }
    });
  }
}
