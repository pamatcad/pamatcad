import type { CamMachine, CamPreset, CamTool } from "@pamatcad/sdk";
import { node, button, mm, field, select, choices, strip, Panel, download, report } from "./panel";
import illustration from "../icons/cam-machine.svg?url";
import machineSvg from "../icons/cam-machine.svg?raw";
import { ribbonImage } from "../theme";
import grbl from "../../../../src/core/src/cam/grbl.js?raw";

export const uid = () => crypto.randomUUID();
const key = "pamatcad.cam.library.v1";
export const machine: CamMachine = {
  id: "xyz",
  name: "Desktop XYZ",
  travel: [400, 400, 80],
  velocity: [3000, 3000, 800],
  acceleration: [200, 200, 100],
  capacity: 1,
  variable: true,
  manual: false,
  minRpm: 1000,
  maxRpm: 24000,
  delay: 0,
  post: "grbl",
  split: true,
};
const preset: CamPreset = {
  id: "default",
  name: "Default",
  feed: 600,
  perTooth: false,
  surface: false,
  rpm: 12000,
  plunge: 120,
  ramp: 240,
};
const mill: CamTool = {
  id: "mill",
  revision: "1",
  name: "Flat end mill 6 mm",
  diameter: 6,
  inches: false,
  flutes: 2,
  cuttingLength: 18,
  stickout: 24,
  shank: 6,
  centreCutting: true,
  presets: [preset],
};
type Post = { id: string; name: string; split: boolean; source: string };
const postHeader = "// PamatCAD post settings ";
function portable(post: Post) {
  return postHeader + JSON.stringify({version:1,name:post.name,split:post.split}) + "\n" + post.source;
}
export type Library = { machines: CamMachine[]; tools: CamTool[]; posts: Post[] };
export function library(): Library {
  const raw = localStorage.getItem(key);
  // Global presets rebind symbols by name when a different document uses them.
  const data: Library = raw ? JSON.parse(raw, (key, value) => key === "references" ? undefined : value) : structuredClone({ machines: [], tools: [mill], posts: [] });
  // System presets always follow the bundled version.
  data.machines = [machine, ...data.machines.filter(m=>m.id!=="xyz")];
  data.posts = [{id:"grbl",name:"Generic GRBL 1.1",source:grbl,split:true},...data.posts.filter(p=>p.id!=="grbl")];
  return data;
}
export function manager(
  panel: Panel,
  kind: keyof Library,
  done: () => void,
  preview: (source: string, split:boolean) => Promise<string>,
) {
  const lib = library();
  const list = lib[kind];
  let item: CamTool | CamMachine | Post = structuredClone(list[0]);
  const p = panel.body;
  let presetIndex = 0;
  function load(value: typeof item) {
    item = structuredClone(value);
    presetIndex = 0;
    render();
  }
  function render() {
    p.replaceChildren();
    select(
      p,
      "Library",
      item.id,
      [
        ...list.map((i) => [i.id, i.name] as [string, string]),
        ...(!list.some((i) => i.id === item.id) ? [[item.id, "Unsaved"] as [string, string]] : []),
      ],
      (id) => load(list.find((i) => i.id === id)!),
    );
    const actions = strip(p);
    button(actions, "New", () =>
      load({
        ...structuredClone(list[0]),
        id: uid(),
        name: "New " + (kind === "posts" ? "post" : kind === "tools" ? "tool" : "machine"),
      }),
    );
    button(actions, "Duplicate", () => load({ ...item, name: item.name + " copy", id: uid() }));
    const protectedItem = item.id === "xyz" || item.id === "grbl";
    const form = node("fieldset", p);
    form.disabled = protectedItem;
    if (protectedItem) node("small", form, "System preset · Duplicate to edit");
    field(form, "Name", item, "name");
    if ("travel" in item) {
      const m = item;
      const img = node("img", form);
      img.src = illustration;
      img.srcset = ribbonImage(machineSvg, "machine");
      img.alt = "Flat-bed XYZ router";
      const note = node("small", form);
      const dimensions = () =>
        (note.textContent = "2.5D XYZ, " + m.travel.map(v => mm(v)).join(" × ") + " mm, one mounted tool");
      dimensions();
      node("h3", form, "Travel");
      m.travel.forEach((_, i) => panel.formula(form, "XYZ"[i], m.travel, i, "mm", dimensions));
      for (const [title, values] of [
        ["Velocity (mm/min)", m.velocity],
        ["Acceleration (mm/s²)", m.acceleration],
      ] as const) {
        node("h3", form, title);
        values.forEach((_, i) => {
          const f = field(form, "XYZ"[i], values, i);
          f.min = "0.001";
        });
      }
      node("h3", form, "Spindle");
      field(form, "Manual control", m, "manual");
      field(form, "Variable speed", m, "variable").onchange = render;
      if (m.variable) field(form, "Min RPM", m, "minRpm");
      field(form, m.variable ? "Max RPM" : "Fixed RPM", m, "maxRpm");
      field(form, "Spin-up (s)", m, "delay");
      select(form, "Post", m.post, choices(lib.posts), (v) => {
        m.post = v;
        m.split = lib.posts.find(p=>p.id===v)?.split ?? true;
      });
    } else if ("presets" in item) {
      const tool = item;
      panel.formula(form, "Diameter", tool, "diameter", tool.inches ? "in" : "mm",
        () => form.dispatchEvent(new Event("input")));
      select(form, "Diameter unit", tool.inches ? "in" : "mm", ["mm", "in"], (s) => {
        if (typeof tool.diameter === "number") tool.diameter *= s === "in" ? 1 / 25.4 : 25.4;
        tool.inches = s === "in";
        render();
      });
      const n = field(form, "Flutes", tool, "flutes");
      n.step = "1";
      n.min = "1";
      panel.formula(form, "Cutting length", tool, "cuttingLength");
      panel.formula(form, "Stickout", tool, "stickout");
      panel.formula(form, "Shank Ø", tool, "shank");
      field(form, "Centre cutting", tool, "centreCutting");
      node("h3", form, "Feeds and speeds");
      const speed = tool.presets[presetIndex];
      select(form, "Preset", speed.id, choices(tool.presets), (v) => {
        presetIndex = tool.presets.findIndex((p) => p.id === v);
        render();
      });
      button(form, "Add preset", () => {
        presetIndex = tool.presets.push({ ...preset, id: uid(), name: "New preset" }) - 1;
        render();
      });
      const copies = lib.tools.flatMap((t) => t.presets.map((p) => ({ p, name: t.name + " · " + p.name })));
      select(
        form,
        "Copy from",
        "",
        [["", "Choose preset"], ...copies.map((c, i) => [String(i), c.name] as [string, string])],
        (v) => {
          if (v) {
            presetIndex = tool.presets.push({ ...copies[+v].p, id: uid() }) - 1;
            render();
          }
        },
      );
      field(form, "Preset name", speed, "name");
      field(form, "Surface speed", speed, "surface").onchange = render;
      field(form, speed.surface ? "Speed (m/min)" : "Spindle RPM", speed, "rpm");
      field(form, "Feed per tooth", speed, "perTooth").onchange = render;
      field(form, speed.perTooth ? "Feed (mm/tooth)" : "Feed (mm/min)", speed, "feed");
      field(form, "Plunge (mm/min)", speed, "plunge");
      field(form, "Ramp (mm/min)", speed, "ramp");
      const note = node("small", form);
      form.oninput = () => {
        const diameter = mm(tool.diameter, tool.inches);
        const rpm = speed.surface ? (speed.rpm * 1000) / (Math.PI * diameter) : speed.rpm;
        const feed = speed.feed * (speed.perTooth ? rpm * tool.flutes : 1);
        note.textContent =
          Math.round(rpm) +
          " RPM · " +
          ((rpm * Math.PI * diameter) / 1000).toFixed(2) +
          " m/min · " +
          feed.toFixed(1) +
          " mm/min · " +
          (feed / (rpm * tool.flutes)).toFixed(4) +
          " mm/tooth";
      };
      form.dispatchEvent(new Event("input"));
    } else {
      const post = item;
      field(form, "Split on tool change", post, "split");
      const area = node("textarea", form);
      area.ariaLabel = "JavaScript source";
      area.value = post.source;
      area.spellcheck = false;
      area.oninput = () => (post.source = area.value);
      button(actions, "Download", () => download(post.name.replace(/[^a-z0-9._ -]/gi, "_") + ".js", portable(post)));
      const file = node("input", p);
      file.type = "file";
      file.accept = ".js";
      file.hidden = true;
      button(actions, "Upload", () => file.click());
      file.onchange = async () => {
        const f = file.files?.[0];
        if (!f) return;
        if (f.size > 524288) return report("Maximum source size is 512 KiB");
        let source = await f.text();
        let name=f.name.replace(/\.js$/i,""),split=true;
        if(source.startsWith(postHeader)){
          const end=source.indexOf("\n");
          try{
            const info=JSON.parse(source.slice(postHeader.length,end));
            if(info.version!==1||typeof info.name!=="string"||typeof info.split!=="boolean") throw Error();
            name=info.name;
            split=info.split;
            source=source.slice(end+1);
          }catch{return report("Invalid post settings")}
        }
        load({id:uid(),name,source,split});
      };
      button(actions, "Test", async () => {
        const text = await preview(post.source,post.split);
        const box = node("textarea", p);
        box.readOnly = true;
        box.value = text;
      });
    }
    save.disabled = protectedItem;
  }
  const save = panel.save("Save", () => {
    if (!item.name.trim()) return;
    if ("travel" in item && item.travel.some(v => !(mm(v) >= 0.001))) throw Error("Check machine travel");
    if ("revision" in item) {
      if (
        !(mm(item.diameter, item.inches) >= 0.001 * (item.inches ? 25.4 : 1)) ||
        !(mm(item.cuttingLength) > 0) ||
        !(mm(item.stickout) >= mm(item.cuttingLength)) ||
        !(mm(item.shank) > 0) ||
        item.presets.some((p) => [p.rpm, p.feed, p.plunge, p.ramp].some((v) => v <= 0))
      )
        throw Error("Check tool lengths and positive cutting speeds");
      if (JSON.stringify(list.find((i) => i.id === item.id)) !== JSON.stringify(item)) item.revision = uid();
    }
    const index = list.findIndex((i) => i.id === item.id);
    list[index < 0 ? list.length : index] = item;
    localStorage.setItem(key, JSON.stringify({
      machines:lib.machines.filter(m=>m.id!=="xyz"),
      tools:lib.tools,
      posts:lib.posts.filter(p=>p.id!=="grbl")
    }));
    done();
  });
  render();
}
