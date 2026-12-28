import type {
  BodyProxy,
  CamGeometry,
  CamHeight,
  CamKind,
  CamOperation,
  CamSetup,
  CamTool,
  Scene,
} from "@pamatcad/sdk";
import { bodyLabel } from "../geometry-selector";
import { pickZero } from "./display";
import type { Viewport } from "../viewport";
import { Vector3 } from "three";
import { selectionOwner, type SelectionItem } from "../selection";
import { node, button, diameterLabel, input, field, select, choices, strip, tabs, Panel } from "./panel";
import { library, uid } from "./library";

export type DocumentView = { scene: Scene; proxies: Map<string, BodyProxy>; selection: SelectionItem[] };
type V = [number, number, number];
const vec = (v: V) => new Vector3(...v);
export function direction(doc: DocumentView): V {
  const pick = doc.selection.at(-1);
  if (!pick) throw Error("Select an edge, planar face or axis");
  if (pick.kind === "axis") {
    const axis = doc.scene.construction.axes.find((a) => a.reference.id === pick.ref.id);
    if (axis) return axis.geometry.direction;
  }
  const body = doc.proxies.get(selectionOwner(pick));
  if (body && pick.kind === "edge") {
    const edge = body.edges.find((e) => e.edge.edgeId === pick.ref.edgeId);
    if (edge && !edge.closed) {
      const at = (i: number) => new Vector3().fromArray(body.edgePoints, 3 * i);
      return at(edge.firstPoint + edge.pointCount - 1)
        .sub(at(edge.firstPoint))
        .normalize()
        .toArray();
    }
  }
  if (body && pick.kind === "face") {
    const ref = pick.ref;
    const face = body.faces.find((f) =>
      "faceKey" in ref
        ? f.faceKeys.includes(ref.faceKey)
        : "faceId" in ref && "faceId" in f.face && f.face.faceId === ref.faceId,
    );
    if (face) {
      const normal = (i: number) => new Vector3().fromArray(body.normals, 3 * body.triangles[i]);
      const n = normal(face.firstTriangle * 3);
      for (let i = 0; i < face.triangleCount * 3; i++)
        if (n.dot(normal(face.firstTriangle * 3 + i)) < 0.99999) throw Error("Select a planar face");
      return n.normalize().toArray();
    }
  }
  throw Error("Pick a model edge, planar face or axis");
}
export function setupForm(
  panel: Panel,
  view: Viewport,
  doc: DocumentView,
  old: CamSetup | undefined,
  index: number,
  preview: (s: CamSetup) => void,
  save: (s: CamSetup) => Promise<void>,
) {
  const lib = library();
  const bodies = [...doc.proxies.keys()].filter((k) => !k.startsWith("mesh-"));
  const picked = () => [...new Set(doc.selection.map(selectionOwner).filter((k) => bodies.includes(k)))];
  const setup: CamSetup = structuredClone(
    old ?? {
      id: uid(),
      name: "Setup " + index,
      machine: lib.machines[0],
      tools: lib.tools,
      models: picked().length ? picked() : bodies,
      fixtures: [],
      side: 0,
      top: 0,
      bottom: 0,
      x: [1, 0, 0],
      z: [0, 0, 1],
      anchor: [0, 0, 1],
      workOffset: 54,
    },
  );
  const [general, stock, orientation, fixtures, tools] = tabs(panel.body, [
    "Model",
    "Stock",
    "Axes",
    "Fixtures",
    "Tools",
  ]);
  field(general, "Name", setup, "name");
  const machines = [setup.machine, ...lib.machines.filter((m) => m.id !== setup.machine.id)];
  select(
    general,
    "Machine",
    setup.machine.id,
    choices(machines),
    (v) => (setup.machine = structuredClone(lib.machines.find((m) => m.id === v) ?? machines[0])),
  );
  select(
    general,
    "Work offset",
    String(setup.workOffset),
    [54, 55, 56, 57, 58, 59].map((n) => [String(n), "G" + n]),
    (v) => (setup.workOffset = +v),
  );
  node("h3", general, "Model bodies");
  if (!bodies.length) node("small", general, "Create a solid in the Solid workbench first.");
  const models = node("div", general);
  function drawBodies() {
    models.replaceChildren();
    for (const id of bodies)
      input(models, bodyLabel(id, doc.proxies), setup.models.includes(id), (v) => {
        setup.models = setup.models.filter((k) => k !== id);
        if (v === "true") setup.models.push(id);
        preview(setup);
      });
    preview(setup);
  }
  button(general, "Use selected bodies", () => {
    setup.models = picked();
    drawBodies();
  });
  const pad = node("section", stock);
  panel.formula(pad, "Sides", setup, "side", "mm", () => preview(setup));
  panel.formula(pad, "Top", setup, "top", "mm", () => preview(setup));
  panel.formula(pad, "Bottom", setup, "bottom", "mm", () => preview(setup));
  const stockField = select(stock, "Stock", setup.stock ?? "", [["", "Relative box"], ...bodies.map(id => [id, bodyLabel(id, doc.proxies)] as [string, string])], (v) => {
    setup.stock = v || undefined;
    pad.hidden = !!v;
    preview(setup);
  });
  stock.prepend(stockField.parentElement!);
  pad.hidden = !!setup.stock;
  const axes = node("div", orientation);
  function drawAxes() {
    axes.replaceChildren();
    for (const k of ["z", "x"] as const) {
      const bar = strip(axes);
      node("strong", bar, k.toUpperCase() + " · " + setup[k].map((a) => +a.toFixed(3)).join(", "));
      button(bar, "Use selection", () => {
        setup[k] = direction(doc);
        drawAxes();
      });
      button(bar, "Reverse", () => {
        setup[k] = vec(setup[k]).negate().toArray();
        drawAxes();
      });
    }
    preview(setup);
  }
  let side =
    setup.anchor[2] === 1
      ? "Top"
      : setup.anchor[2] === 0
        ? "Bottom"
        : setup.anchor[0] === 0
          ? "Left"
          : setup.anchor[0] === 1
            ? "Right"
            : setup.anchor[1] === 0
              ? "Front"
              : "Back";
  const sides = ["Bottom", "Top", "Front", "Back", "Left", "Right"];
  select(orientation, "Zero face", side, sides, (v) => {
    side = v;
    drawZero();
  });
  const grid = node("div", orientation);
  grid.className = "cam-zero";
  function drawZero() {
    grid.replaceChildren();
    const n = sides.indexOf(side),
      axis = 2 - Math.floor(n / 2);
    for (const y of [1, 0.5, 0])
      for (const x of [0, 0.5, 1]) {
        const a = [x, y];
        a.splice(axis, 0, n % 2);
        const b = button(grid, "●", () => {
          setup.anchor = a as V;
          drawZero();
          preview(setup);
        });
        b.dataset.anchor = JSON.stringify(a);
        b.ariaLabel = "Zero " + a.join(", ");
        b.setAttribute("aria-pressed", String(String(a) === String(setup.anchor)));
      }
  }
  function drawFixtures() {
    fixtures.replaceChildren();
    button(fixtures, "Add selected fixtures", () => {
      for (const id of picked())
        if (!setup.fixtures.some((f) => f.body === id)) {
          setup.fixtures.push({ body: id, radial: 0, axial: 0 });
          setup.models = setup.models.filter((k) => k !== id);
        }
      drawFixtures();
      drawBodies();
    });
    for (const fix of setup.fixtures) {
      const bar = strip(fixtures);
      node("strong", bar, bodyLabel(fix.body, doc.proxies));
      button(bar, "Remove", () => {
        setup.fixtures = setup.fixtures.filter((f) => f !== fix);
        drawFixtures();
        preview(setup);
      });
      panel.formula(fixtures, "Radial", fix, "radial", "mm", () => preview(setup));
      panel.formula(fixtures, "Axial", fix, "axial", "mm", () => preview(setup));
    }
  }
  for (const tool of [...lib.tools, ...setup.tools.filter((t) => !lib.tools.some((u) => u.id === t.id))]) {
    input(
      tools,
      tool.name,
      setup.tools.some((t) => t.id === tool.id),
      (v) => {
        setup.tools = setup.tools.filter((t) => t.id !== tool.id);
        if (v === "true") setup.tools.push(tool);
      },
    );
  }
  drawBodies();
  drawAxes();
  drawZero();
  drawFixtures();
  pickZero(view, doc, setup, panel, orientation, grid);
  panel.save("Save setup", () => save(setup));
}

function geometry(doc: DocumentView): CamGeometry[] {
  const items: CamGeometry[] = [];
  for (const pick of doc.selection) {
    switch (pick.kind) {
      case "face": {
        const ref = pick.ref;
        const face =
          "faceId" in ref
            ? doc.proxies.get(ref.bodyId)?.faces.find((f) => "faceId" in f.face && f.face.faceId === ref.faceId)
            : undefined;
        const key = face?.faceKeys.length === 1 ? face.faceKeys[0] : undefined;
        items.push({ kind: "face", face: key ? { sceneId: ref.sceneId, bodyId: ref.bodyId, faceKey: key } : ref });
        break;
      }
      case "edge":
        items.push({ kind: "edge", edge: pick.ref });
        break;
      case "region":
        items.push({ kind: "region", region: pick.ref });
        break;
      case "sketchCurve":
        items.push({ kind: "curve", curve: pick.ref });
        break;
    }
  }
  return items;
}
export function warning(tool: CamTool) {
  const shared = library().tools.find((t) => t.id === tool.id);
  return !shared
    ? "Library tool unavailable"
    : shared.revision !== tool.revision
      ? "Library tool or preset has changed"
      : "";
}
export function operationForm(
  panel: Panel,
  doc: DocumentView,
  s: CamSetup,
  kind: CamKind,
  old: CamOperation | undefined,
  save: (op: CamOperation) => Promise<void>,
) {
  const height = (offset: number): CamHeight => ({ reference: "stockTop", offset: String(offset) });
  const sharedTools = library().tools;
  const available = s.tools.map(t => sharedTools.find(u => u.id === t.id && u.revision !== t.revision) ?? t);
  const first = old?.tool ?? available[0];
  if (!first) throw Error("Add a tool to this setup first");
  const pocket = kind === "pocket";
  const op: CamOperation = structuredClone(
    old ?? {
      id: uid(),
      name: pocket ? "Pocket" : "Contour",
      tool: first,
      preset: first.presets[0].id,
      overrides: {},
      geometry: geometry(doc),
      side: "right",
      climb: true,
      reverse: false,
      remaining: false,
      radial: 0,
      axial: 0,
      clearance: height(5),
      retract: height(3),
      feedHeight: height(1),
      top: height(0),
      bottom: height(-1),
      stepdown: "1",
      stepover: "0.6 * tool.diameter",
      entry: "plunge",
      rampAngle: 3,
      leadIn: 0,
      leadOut: 0,
      tabs: [],
    },
  );
  const cutter = () => op.tool;
  const [tool, geo, heights, passes, link] = tabs(panel.body, [
    "Tool",
    "Geometry",
    "Heights",
    "Passes",
    "Linking",
  ]);
  function drawTool() {
    tool.replaceChildren();
    field(tool, "Name", op, "name");
    select(tool, "End mill", op.tool.id, choices(available), (id) => {
      op.tool = structuredClone(available.find((t) => t.id === id)!);
      op.preset = op.tool.presets[0].id;
      op.overrides = {};
      drawTool();
      void panel.evaluateFormulas(true).catch(() => {});
    });
    const msg = warning(op.tool);
    if (msg) {
      node("small", tool, "⚠ " + msg);
      const shared = library().tools.find((t) => t.id === op.tool.id);
      if (shared)
        button(tool, "Update from library", () => {
          op.tool = structuredClone(shared);
          if (!shared.presets.some((p) => p.id === op.preset)) op.preset = shared.presets[0].id;
          drawTool();
          void panel.evaluateFormulas(true).catch(() => {});
        });
    }
    node(
      "small",
      tool,
      diameterLabel(op.tool) + ", " + op.tool.flutes + " flutes",
    );
    select(tool, "Preset", op.preset, choices(op.tool.presets), (v) => {
      op.preset = v;
      drawTool();
    });
    const preset = op.tool.presets.find((p) => p.id === op.preset)!;
    for (const k of ["rpm", "feed", "plunge", "ramp"] as const) {
      const names = {
        rpm: preset.surface ? "Speed (m/min)" : "RPM",
        feed: preset.perTooth ? "Feed (mm/tooth)" : "Feed (mm/min)",
        plunge: "Plunge (mm/min)",
        ramp: "Ramp (mm/min)",
      };
      if (k === "rpm" && !s.machine.variable) {
        node("small", tool, "Fixed spindle · " + s.machine.maxRpm + " RPM");
        continue;
      }
      const f = input(tool, names[k], op.overrides[k] ?? preset[k], (v) => {
        op.overrides[k] = +v;
        reset.hidden = false;
      });
      f.min = "0.00001";
      const reset = button(tool, "Reset " + names[k], () => {
        delete op.overrides[k];
        drawTool();
      });
      reset.hidden = op.overrides[k] == null;
    }
  }
  drawTool();
  const picked = node("small", geo);
  function summary() {
    picked.textContent =
      op.geometry.map((g) => g.kind).join(" · ") ||
      "Select model edges, faces or sketch geometry in the viewport.";
  }
  button(geo, "Use selected geometry", () => {
    op.geometry = geometry(doc);
    summary();
  });
  summary();
  if (!pocket) {
    const side = select(
      geo,
      "Cutter side",
      op.side,
      ["left", "centre", "right"],
      (v) => (op.side = v as CamOperation["side"]),
    );
    button(geo, "Flip side", () => {
      side.value = op.side = op.side === "left" ? "right" : "left";
    });
  }
  field(geo, "Reverse traversal", op, "reverse");
  field(geo, "Climb milling", op, "climb");
  select(
    geo,
    "Stock source",
    op.remaining ? "Remaining" : "Original",
    ["Original", "Remaining"],
    (s) => (op.remaining = s === "Remaining"),
  );
  for (const [k, name] of [
    ["clearance", "Clearance"],
    ["retract", "Retract"],
    ["feedHeight", "Feed"],
    ["top", "Top"],
    ["bottom", "Bottom"],
  ] as const) {
    const h = op[k];
    select(
      heights,
      name,
      h.reference,
      [
        ["stockTop", "Stock top"],
        ["stockBottom", "Stock bottom"],
        ["modelTop", "Model top"],
        ["modelBottom", "Model bottom"],
        ["geometry", "Geometry"],
        ["zero", "Setup zero"],
      ],
      (v) => (h.reference = v as CamHeight["reference"]),
    );
    panel.formula(heights, "Offset", h, "offset", "mm", undefined, cutter);
  }
  panel.formula(passes, "Max stepdown", op, "stepdown", "mm", undefined, cutter);
  if (pocket) panel.formula(passes, "Stepover", op, "stepover", "mm", undefined, cutter);
  panel.formula(passes, "Radial stock", op, "radial", "mm", undefined, cutter);
  panel.formula(passes, "Axial stock", op, "axial", "mm", undefined, cutter);
  if (!pocket) {
    const list = node("section", passes);
    const draw = () => {
      list.replaceChildren();
      for (const t of op.tabs) {
        const f = input(list, "Position (%)", t.position * 100, (v) => (t.position = +v / 100));
        f.min = "0";
        f.max = "100";
        panel.formula(list, "Width", t, "width", "mm", undefined, cutter);
        panel.formula(list, "Height", t, "height", "mm", undefined, cutter);
        button(list, "Remove tab", () => {
          op.tabs = op.tabs.filter((a) => a !== t);
          draw();
        });
      }
    };
    button(passes, "Add holding tab", () => {
      op.tabs.push({ position: 1 / (op.tabs.length + 2), width: 3, height: 0.5 });
      draw();
    });
    draw();
  }
  select(link, "Entry", op.entry, ["plunge", "ramp", "helix"], (v) => (op.entry = v as CamOperation["entry"]));
  panel.formula(link, "Ramp angle", op, "rampAngle", "deg");
  if (!pocket) {
    panel.formula(link, "Lead-in", op, "leadIn", "mm", undefined, cutter);
    panel.formula(link, "Lead-out", op, "leadOut", "mm", undefined, cutter);
  }
  panel.save("Save and generate", () => save(op));
}
