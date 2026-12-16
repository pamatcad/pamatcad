import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { BodyProxy, Feature, Scene, SketchProxy } from "@pamatcad/sdk";
import { selectionKey, type SelectionItem } from "./selection";

type DocumentView = { scene: Scene; proxies: Map<string, BodyProxy>; sketches: Map<string, SketchProxy> };
type Draft = {sceneId: string; id: string};
type Change = { sceneId: string; scene: ConstructorParameters<typeof Scene>[1] | null; documentChanged: boolean; closed: boolean };
export type Review = {
  editable(enabled: boolean): void;
  changed(): boolean;
  finish(decision: "apply" | "reject" | "close"): Promise<object>;
};
export type Step = { operation?: Feature["operation"]; kind: "before"; method: string; sceneId?: string; label?: string; inputs: Record<string, unknown> };
type Event = { session: number; token: number } & (
  | { kind: "connect"; name: string }
  | { kind: "disconnect" | "cancel" | "editor.get_selection" }
  | { kind: "editor.set_activity"; text: string }
  | Step
  | { kind: "after"; change: Change | null; success: boolean; sketchId?: string }
);
type Session = {
  id: number; name: string; mode: string;
  paused: boolean; stopped: boolean;
  activity: string; summary: string;
  step?: Step; pending?: number; ready?: boolean; draft?: Draft;
  window?: Review; closing?: boolean; timer?: number;
  highlight?: { sceneId: string; items: SelectionItem[] };
};

// Resolve nested modeling inputs against the actual scene. A region and a curve
// have the same wire shape, as do body, plane and sketch references.
function references(doc: DocumentView, inputs: unknown) {
  const items = new Map<string, SelectionItem>();
  const add = (item: SelectionItem) => items.set(selectionKey(item), item);
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const ref = value as Record<string, unknown>;
    const { sceneId, id, bodyId, sketchId } = ref;
    if (sceneId === doc.scene.id && typeof sceneId === "string") {
      if (typeof bodyId === "string") {
        const proxy = doc.proxies.get(bodyId);
        if (!proxy) return;
        const revision = proxy.revision;
        if (typeof ref.edgeId === "number" && ref.revision === revision) {
          add({kind:"edge", ref:{sceneId, bodyId, revision, edgeId:ref.edgeId}});
        } else if (typeof ref.vertexId === "number" && ref.revision === revision) {
          add({kind:"vertex", ref:{sceneId, bodyId, revision, vertexId:ref.vertexId}});
        } else if (typeof ref.faceKey === "string") {
          add({kind:"face", revision, ref:{sceneId, bodyId, faceKey:ref.faceKey}});
        } else if (typeof ref.faceId === "number") {
          add({kind:"face", revision, ref:{sceneId, bodyId, faceId:ref.faceId}});
        } else if (ref.origin) {
          add({kind:"face", revision, ref:value as Extract<SelectionItem,{kind:"face"}>["ref"]});
        }
        return;
      }
      if (typeof id === "string") {
        if (typeof sketchId === "string") {
          const sketch = doc.sketches.get(sketchId);
          const entity = {sceneId, sketchId, id};
          if (sketch?.regions?.some(r => r.region.id === id)) add({kind:"region", ref:entity});
          else if (sketch?.points.some(p => p.entity.id === id)) add({kind:"sketchPoint", ref:entity});
          else if (sketch?.curves.some(c => c.entity.id === id)) add({kind:"sketchCurve", ref:entity});
        } else if (doc.proxies.has(id)) add({kind:"body", id});
        else if (doc.sketches.has(id)) add({kind:"sketch", id});
        else if (doc.scene.construction.planes.some(p => p.reference.id === id)) add({kind:"plane", id});
        else if (doc.scene.construction.axes.some(a => a.reference.id === id)) add({kind:"axis", ref:{sceneId,id}});
        else if (doc.scene.construction.points.some(p => p.reference.id === id)) add({kind:"point", ref:{sceneId,id}});
      }
    }
    Object.values(ref).forEach(visit);
  }
  visit(inputs);
  return [...items.values()];
}

function describe(step: Step) {
  const names: Record<string,string> = {
    "scene.create":"Create document", "scene.open":"Open document", "scene.close":"Close document",
    "scene.save":"Save document", "sketch.edit":"Edit sketch", "scene.history.undo":"Undo", "scene.history.redo":"Redo",
  };
  const name = step.label ?? names[step.method] ?? step.method.split(".").at(-1)!.replace(/[A-Z]/g, c => " " + c.toLowerCase());
  const parameters = step.inputs.parameters ?? step.inputs;
  const details = Object.entries(parameters).filter(([key, value]) =>
    !["sceneId","preview","base64"].includes(key) && ["string","number","boolean"].includes(typeof value))
    .map(([key, value]) => key + " " + value);
  if (Array.isArray(step.inputs.edges)) details.push(step.inputs.edges.length + (step.inputs.edges.length === 1 ? " edge" : " edges"));
  return name[0].toUpperCase() + name.slice(1) + (details.length ? " · " + details.join(", ") : "");
}

export async function initMcp(ui: {
  active(): DocumentView | undefined;
  selection(): SelectionItem[];
  redraw(): void;
  prepare(id?: string): boolean;
  present(step: Step, decide: (apply: boolean) => void, draft?: string): Promise<Review | undefined>;
  discardDraft(draft: Draft): Promise<void>;
  apply(change: Change, visual: boolean): Promise<void>;
}) {
  const get = <T extends HTMLElement = HTMLElement>(key: string) => document.getElementById("mcp-" + key) as T;
  const panel = get("panel"), connection = get("connection"), activity = get("activity");
  const sessions = new Map<number, Session>();
  const chooser = get<HTMLSelectElement>("session"), mode = get<HTMLSelectElement>("mode");
  const pause = get<HTMLButtonElement>("pause"), stop = get<HTMLButtonElement>("stop");
  const reply = (token: number, value: unknown = {}) => invoke("editor_mcp_reply", {token, value});
  const delay = get<HTMLSelectElement>("delay");
  delay.value = localStorage.getItem("pamatcad.mcp.delay") ?? "1000";
  delay.onchange = () => {
    localStorage.setItem("pamatcad.mcp.delay", delay.value);
    if (current?.mode === "Interactive") void proceed(current);
  };
  let current: Session | undefined;

  function selection() {
    if (!current) return;
    const count = ui.selection().length;
    get("selection").textContent = count ? count + " selected" : "";
  }
  function render() {
    const s = current;
    panel.hidden = !s;
    if (!s) return;
    panel.dataset.state = s.stopped ? "stopped" : s.paused ? "paused" : "working";
    connection.title = (s.stopped ? "Stopped" : s.paused ? "Paused" : "Connected to") + " " + s.name;
    connection.textContent = connection.title;
    mode.value = s.mode;
    get("timing").hidden = s.mode !== "Interactive";
    chooser.disabled = !!s.window || !!s.step || !!s.closing;
    mode.disabled = pause.disabled = s.stopped || !!s.closing;
    stop.disabled = s.stopped || !!s.closing;
    pause.title = s.paused ? "Resume" : "Pause";
    pause.setAttribute("aria-label",pause.title);
    const review = !!s.pending && needsReview(s);
    activity.textContent = s.stopped ? "Stopped" : (review ? "Next step · " : "") + (s.activity || s.summary || "Ready");
    const actionable = review && !s.paused && !!s.ready && !s.closing;
    get("review").hidden = !actionable || !!s.window;
    s.window?.editable(actionable);
    selection();
  }
  function select(s?: Session) {
    current = s;
    chooser.replaceChildren(...[...sessions.values()].map(item => new Option(item.name + " · " + item.id, String(item.id))));
    chooser.hidden = sessions.size < 2;
    chooser.value = String(s?.id);
    render();
    ui.redraw();
  }
  function usesDraft(s: Session, step: Step) {
    const ref = step.inputs.sketch as Partial<Draft> | undefined;
    return !!s.draft && ref?.sceneId === s.draft.sceneId && ref.id === s.draft.id;
  }
  function assembling(s: Session) {
    const step = s.step;
    return step && (step.method === "sketch.create" || step.method === "sketch.edit" ||
      (step.method.startsWith("sketch.") && step.method !== "sketch.complete" && usesDraft(s,step)));
  }
  function needsReview(s: Session) {
    return s.mode === "Step by step" && !!s.step && !assembling(s) && s.step.inputs.preview !== true;
  }
  async function closeWindow(s: Session, decision: "apply" | "reject" | "close") {
    const tool = s.window;
    if (decision === "reject" && s.draft) {
      const draft = s.draft;
      s.draft = undefined;
      if (!tool) await ui.discardDraft(draft);
    }
    if (!tool) return {};
    tool.editable(false);
    s.window = undefined;
    try {
      return await tool.finish(decision);
    } catch (error) {
      if (decision === "apply") s.window = tool;
      throw error;
    }
  }
  async function proceed(s: Session, decision?: "confirm" | "reject") {
    clearTimeout(s.timer);
    if (s.closing || !s.ready || !s.pending) return;
    const token = s.pending;
    if (!s.stopped && !decision) {
      if (s.paused || needsReview(s)) return render();
      if (s.mode === "Interactive" && !s.step?.inputs.preview) {
        s.timer = window.setTimeout(() => {
          if (s.pending === token && !s.paused && !needsReview(s)) void proceed(s, "confirm");
        }, Number(delay.value));
        return render();
      }
    }
    const reject = s.stopped || decision === "reject";
    s.closing = true;
    render();
    let value: object = {};
    try {
      if (reject || !assembling(s) || s.step?.method === "sketch.cancel" || s.mode === "Autonomous") {
        value = await closeWindow(s, reject ? "reject" : decision && needsReview(s) ? "apply" : "close");
      }
      if (s.pending !== token) return;
      if (reject || s.stopped) {
        s.highlight = s.step = undefined;
        s.draft = undefined;
        s.activity = s.summary = "";
        value = {message: s.stopped ? "User stopped this session. Do not retry." : "User rejected this step. Do not retry it."};
        ui.redraw();
      } else if (!s.window && s.mode !== "Autonomous" && !ui.prepare(s.step?.sceneId)) {
        s.highlight = s.step = undefined;
        s.activity = "Finish the active editor tool first";
        value = {message:s.activity};
        ui.redraw();
      }
      s.pending = undefined;
      // Release the UI lock in finally before the host can send the next step.
      return reply(token,value);
    } catch (error) {
      s.activity = String(error);
      if (s.pending === token && (reject || !needsReview(s))) {
        s.pending = s.highlight = s.step = undefined;
        return reply(token,{message:s.activity});
      }
    } finally {
      s.closing = false;
      render();
    }
  }

  chooser.onchange = () => select(sessions.get(Number(chooser.value)));
  mode.onchange = () => {
    const s = current!;
    if (needsReview(s) && s.window?.changed()) {
      s.activity = "Apply or reject your changes before switching modes";
      return render();
    }
    s.mode = mode.value;
    if (s.mode === "Autonomous") {
      s.highlight = undefined;
      if (!s.pending && s.window) void closeWindow(s, "close").then(render);
      ui.redraw();
    }
    void proceed(s);
    render();
  };
  pause.onclick = () => { const s = current!; s.paused = !s.paused; void proceed(s); render(); };
  stop.onclick = () => {
    const s = current!;
    s.stopped = true;
    s.highlight = undefined;
    if (!s.pending && !s.step) void closeWindow(s,"reject").then(render);
    else void proceed(s);
    render();
    ui.redraw();
  };
  get("confirm").onclick = () => void proceed(current!, "confirm");
  get("reject").onclick = () => void proceed(current!, "reject");
  panel.onkeydown = event => event.stopPropagation();

  await listen<Event>("editor-mcp", async ({payload:e}) => {
    if (e.kind === "connect") {
      const session: Session = {id:e.session, name:e.name, mode:"Interactive",
        paused:false, stopped:false, activity:"", summary:""};
      sessions.set(e.session, session);
      select(current ?? session);
      return;
    }
    const s = sessions.get(e.session);
    if (!s) return;
    if (e.kind === "disconnect") {
      clearTimeout(s.timer);
      s.pending = undefined;
      sessions.delete(s.id);
      if (!s.closing) await closeWindow(s, "reject");
      select(current === s ? sessions.values().next().value : current);
      return;
    }
    if (e.kind === "cancel") {
      if (s.pending === e.token) {
        clearTimeout(s.timer);
        s.pending = s.highlight = s.step = undefined;
        if (!s.closing) await closeWindow(s, "reject");
        s.activity = s.summary = "";
        ui.redraw();
      }
      render();
      return;
    }
    if (s.stopped && e.kind !== "after") return reply(e.token, {message:"User stopped this session. Do not retry."});
    const decide = (apply: boolean) => {
      if (!s.paused && needsReview(s)) void proceed(s, apply ? "confirm" : "reject");
    };
    switch (e.kind) {
      case "editor.get_selection": return reply(e.token, {sceneId:ui.active()?.scene.id, selection:ui.selection()});
      case "editor.set_activity":
        s.summary = e.text.trim();
        s.activity = "";
        render();
        return reply(e.token);
      case "before": {
        s.step = e;
        s.pending = e.token;
        s.ready = false;
        s.activity = [s.summary, describe(e)].filter(Boolean).join(" · ");
        s.summary = "";
        if (s.mode !== "Autonomous") {
          if (current !== s && (current?.step || current?.window || panel.contains(document.activeElement))) {
            s.pending = s.step = undefined;
            s.activity = "Another agent is using the editor";
            return reply(e.token, {message:s.activity});
          }
          if (current !== s) select(s);
          const inDraft = usesDraft(s, e);
          if (s.window ? !inDraft : !ui.prepare(e.sceneId)) {
            s.pending = s.step = undefined;
            s.activity = "Finish the active editor tool first";
            render();
            return reply(e.token,{message:s.activity});
          }
          const doc = ui.active();
          if (doc) s.highlight = {sceneId:doc.scene.id,items:references(doc,e.inputs)};
          ui.redraw();
          render();
          try {
            if (!s.window && (e.operation || inDraft)) {
              s.window = await ui.present(e, decide, inDraft ? s.draft?.id : undefined);
            }
          } catch (error) {
            s.activity = "Preview unavailable · " + String(error);
          }
          if (s.pending !== e.token || !sessions.has(s.id)) {
            await closeWindow(s, "reject");
            return;
          }
        }
        s.ready = true;
        await proceed(s);
        return;
      }
      case "after": {
        const step = s.step;
        s.highlight = undefined;
        s.step = undefined;
        if (e.success && e.sketchId && step?.sceneId) s.draft = {sceneId:step.sceneId, id:e.sketchId};
        if (e.success && (step?.method === "sketch.complete" || step?.method === "sketch.cancel")) s.draft = undefined;
        try {
          ui.redraw();
          if (e.change) await ui.apply(e.change, s.mode !== "Autonomous");
          if (step && e.success && e.sketchId && s.mode !== "Autonomous") {
            s.window = await ui.present(step, decide, e.sketchId);
          }
          if (s.stopped || !sessions.has(s.id)) await closeWindow(s, "reject");
          s.activity = e.success ? "" : "Operation failed";
        } catch (error) {
          s.activity = String(error);
          s.paused = true;
        } finally {
          render();
          await reply(e.token);
        }
      }
    }
  });
  return {selection, highlight: (id: string) => current?.highlight?.sceneId === id ? current.highlight.items : []};
}
