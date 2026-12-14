import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { BodyProxy, Scene, SketchProxy } from "@pamatcad/sdk";
import { selectionKey, type SelectionItem } from "./selection";

type DocumentView = { scene: Scene; proxies: Map<string, BodyProxy>; sketches: Map<string, SketchProxy> };
type Change = { sceneId: string; scene: ConstructorParameters<typeof Scene>[1] | null; documentChanged: boolean; closed: boolean };
type Step = { kind: "before"; method: string; sceneId?: string; label?: string; inputs: Record<string, unknown> };
type Event = { session: number; token: number } & (
  | { kind: "connect"; name: string; client: string }
  | { kind: "disconnect" | "cancel" | "editor.get_selection" | "editor.get_messages" | "editor.wait_for_input" }
  | { kind: "editor.set_activity"; text: string }
  | Step
  | { kind: "after"; change: Change | null; success: boolean; sketchId?: string }
);
type Message = { text: string; sceneId?: string; selection: SelectionItem[] };
type Session = {
  id: number; name: string; codex: boolean; thread: string; mode: string;
  paused: boolean; stopped: boolean; draft: string; sending: boolean; delivery: string;
  activity: string; summary: string; messages: Message[]; waiting?: number;
  step?: Step; pending?: number; ready?: boolean; approvedSketch?: string;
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
  apply(change: Change, visual: boolean): Promise<void>;
}) {
  const get = <T extends HTMLElement = HTMLElement>(key: string) => document.getElementById("mcp-" + key) as T;
  const panel = get("panel"), connection = get("connection"), activity = get("activity");
  const sessions = new Map<number, Session>();
  const chooser = get<HTMLSelectElement>("session"), mode = get<HTMLSelectElement>("mode");
  const pause = get<HTMLButtonElement>("pause"), stop = get<HTMLButtonElement>("stop");
  const message = get<HTMLTextAreaElement>("message"), send = get<HTMLButtonElement>("send");
  const thread = get<HTMLInputElement>("thread"), codex = get<HTMLDetailsElement>("codex");
  const reply = (token: number, value: unknown = {}) => invoke("editor_mcp_reply", {token, value});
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
    mode.disabled = pause.disabled = stop.disabled = message.disabled = s.stopped;
    pause.title = s.paused ? "Resume" : "Pause";
    pause.setAttribute("aria-label",pause.title);
    const review = !!s.pending && needsReview(s);
    activity.textContent = s.stopped ? "Stopped" : (review ? "Next step · " : "") + (s.activity || s.summary || "Ready");
    get("review").hidden = !review || s.paused || !s.ready;
    get("delivery").textContent = s.delivery;
    send.disabled = s.stopped || s.sending || !s.draft.trim();
    codex.hidden = !s.codex;
    codex.querySelector("summary")!.textContent = s.thread ? "Codex thread · " + s.thread.slice(0,8) : "Link Codex thread";
    selection();
  }
  function select(s?: Session) {
    current = s;
    chooser.replaceChildren(...[...sessions.values()].map(item => new Option(item.name + " · " + item.id, String(item.id))));
    chooser.hidden = sessions.size < 2;
    chooser.value = String(s?.id);
    thread.value = s?.thread ?? "";
    message.value = s?.draft ?? "";
    codex.open = false;
    render();
    ui.redraw();
  }
  function needsReview(s: Session) {
    const step = s.step;
    if (s.mode !== "Step by step" || !step || step.inputs.preview === true) return false;
    const sketch = step.inputs.sketch as {id?: string} | undefined;
    return !(s.approvedSketch && step.method.startsWith("sketch.") && step.method !== "sketch.edit"
      && s.approvedSketch === JSON.stringify([step.sceneId, sketch?.id]));
  }
  function collect(s: Session) {
    const messages = s.messages.splice(0);
    if (messages.length) s.delivery = "Delivered via MCP";
    render();
    return {messages};
  }
  function proceed(s: Session, confirmed = false) {
    if (!s.pending) return;
    const token = s.pending;
    if (s.stopped || s.messages.length) {
      s.pending = undefined;
      s.highlight = s.step = undefined;
      s.activity = s.summary = "";
      s.approvedSketch = undefined;
      void reply(token, s.stopped ? {message:"User stopped this session. Do not retry."}
        : {message:"User changed the instructions. Replan before continuing.", ...collect(s)});
      ui.redraw();
    } else if (s.ready && !s.paused && (confirmed || !needsReview(s))) {
      s.pending = undefined;
      if (s.mode !== "Autonomous" && !ui.prepare(s.step?.sceneId)) {
        s.highlight = s.step = undefined;
        s.activity = "Finish the active editor tool first";
        void reply(token, {message:s.activity});
        ui.redraw();
      } else void reply(token);
    }
    render();
  }

  chooser.onchange = () => select(sessions.get(Number(chooser.value)));
  mode.onchange = () => {
    const s = current!;
    s.mode = mode.value;
    if (s.mode === "Autonomous") { s.highlight = undefined; ui.redraw(); }
    proceed(s);
    render();
  };
  pause.onclick = () => { const s = current!; s.paused = !s.paused; proceed(s); render(); };
  stop.onclick = () => {
    const s = current!;
    s.stopped = true;
    s.highlight = undefined;
    if (s.waiting) void reply(s.waiting, {message:"User stopped this session."});
    s.waiting = undefined;
    proceed(s);
    render();
    ui.redraw();
  };
  get("confirm").onclick = () => proceed(current!,true);
  get("adjust").onclick = () => {
    message.placeholder = "Describe what to change…";
    message.focus();
  };
  message.onblur = () => { message.placeholder = "Message the agent…"; };
  thread.oninput = () => { current!.thread = thread.value.trim(); render(); };
  message.oninput = () => { current!.draft = message.value; render(); };
  panel.onkeydown = event => {
    event.stopPropagation();
    if (event.target === message && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send.click();
    }
  };
  get<HTMLFormElement>("form").onsubmit = async event => {
    event.preventDefault();
    const s = current!;
    if (send.disabled) return;
    const item = {text:s.draft.trim(), sceneId:ui.active()?.scene.id, selection:structuredClone(ui.selection())};
    s.draft = message.value = "";
    message.placeholder = "Message the agent…";
    if (s.waiting || s.pending || !s.thread) {
      s.messages.push(item);
      s.delivery = "Queued for MCP";
      if (s.waiting) {
        void reply(s.waiting, collect(s));
        s.waiting = undefined;
      } else proceed(s);
    } else {
      s.sending = true;
      s.delivery = "Sending…";
      render();
      try {
        await invoke("send_codex_message", {thread:s.thread, text:item.text + "\nPamatCAD context: " +
          JSON.stringify({sceneId:item.sceneId,selection:item.selection})});
        s.delivery = "Sent to Codex";
      } catch (error) {
        s.delivery = String(error);
        s.draft = [item.text,s.draft].filter(Boolean).join("\n");
        if (current === s) message.value = s.draft;
      } finally { s.sending = false; }
    }
    render();
  };

  await listen<Event>("editor-mcp", async ({payload:e}) => {
    if (e.kind === "connect") {
      const session: Session = {id:e.session, name:e.name, codex:/codex/i.test(e.client + " " + e.name),
        mode:"Interactive", thread:"", paused:false, stopped:false, draft:"", sending:false,
        delivery:"", activity:"", summary:"", messages:[]};
      sessions.set(e.session, session);
      select(current ?? session);
      return;
    }
    const s = sessions.get(e.session);
    if (!s) return;
    if (e.kind === "disconnect") {
      sessions.delete(s.id);
      select(current === s ? sessions.values().next().value : current);
      return;
    }
    if (e.kind === "cancel") {
      if (s.waiting === e.token) s.waiting = undefined;
      if (s.pending === e.token) {
        s.pending = s.highlight = s.step = undefined;
        s.activity = s.summary = "";
        ui.redraw();
      }
      render();
      return;
    }
    if (s.stopped && e.kind !== "after") return reply(e.token, {message:"User stopped this session. Do not retry."});
    switch (e.kind) {
      case "editor.get_selection": return reply(e.token, {sceneId:ui.active()?.scene.id, selection:ui.selection()});
      case "editor.get_messages": return reply(e.token, collect(s));
      case "editor.wait_for_input":
        if (s.messages.length) return reply(e.token, collect(s));
        s.waiting = e.token;
        window.setTimeout(() => {
          if (s.waiting !== e.token || !sessions.has(s.id)) return;
          s.waiting = undefined;
          void reply(e.token, collect(s));
        },25000);
        return;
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
          if (current !== s && (current?.pending || current?.draft || panel.contains(document.activeElement))) {
            s.pending = s.step = undefined;
            s.activity = "Another agent is using the editor";
            return reply(e.token, {message:s.activity});
          }
          if (current !== s) select(s);
          if (!ui.prepare(e.sceneId)) {
            s.pending = s.step = undefined;
            s.activity = "Finish the active editor tool first";
            render();
            return reply(e.token,{message:s.activity});
          }
          const doc = ui.active();
          if (doc) s.highlight = {sceneId:doc.scene.id,items:references(doc,e.inputs)};
          ui.redraw();
          render();
          if (!needsReview(s)) await new Promise(resolve => setTimeout(resolve,200));
          if (s.pending !== e.token || !sessions.has(s.id)) return;
        }
        s.ready = true;
        proceed(s);
        return;
      }
      case "after": {
        const step = s.step;
        s.highlight = undefined;
        s.step = undefined;
        if (e.success && e.sketchId && s.mode === "Step by step") {
          s.approvedSketch = JSON.stringify([step?.sceneId,e.sketchId]);
        } else if (e.success && (step?.method === "sketch.complete" || step?.method === "sketch.cancel")) {
          s.approvedSketch = undefined;
        }
        try {
          ui.redraw();
          if (e.change) await ui.apply(e.change, s.mode !== "Autonomous");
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
