import * as T from "three";
import { editorTheme, type ThemeDefinition } from "../theme";
import type { CamProgram, CamSetup, CamFrame, BodyProxy } from "@pamatcad/sdk";
import type { DocumentView } from "./forms";
import { node, mm, Panel, button, select, strip } from "./panel";
import type { Viewport } from "../viewport";

type V = [number, number, number];
const vec = (p: V) => new T.Vector3(...p);
const basis = (f: CamFrame) => new T.Matrix4().makeBasis(vec(f.x), vec(f.y), vec(f.z)).setPosition(vec(f.origin));
function box(body: BodyProxy, world: T.Matrix4) {
  const bounds = new T.Box3();
  for (let i = 0; i < body.positions.length; i += 3)
    bounds.expandByPoint(new T.Vector3().fromArray(body.positions, i).applyMatrix4(world));
  return bounds;
}
export function previewFrame(doc: DocumentView, s: CamSetup): CamFrame | undefined {
  const z = vec(s.z).normalize(),
    y = z.clone().cross(vec(s.x)).normalize(),
    x = y.clone().cross(z);
  if (!x.length()) return;
  const inv = new T.Matrix4().makeBasis(x, y, z).invert();
  const b = new T.Box3();
  for (const id of s.stock ? [s.stock] : s.models) {
    const proxy = doc.proxies.get(id);
    if (proxy) b.union(box(proxy, inv));
  }
  if (b.isEmpty()) return;
  if (!s.stock) {
    const side = mm(s.side), top = mm(s.top), bottom = mm(s.bottom);
    if (![side, top, bottom].every(Number.isFinite)) return;
    b.min.sub(new T.Vector3(side, side, bottom));
    b.max.add(new T.Vector3(side, side, top));
  }
  const zero = b.getSize(new T.Vector3()).multiply(vec(s.anchor)).add(b.min);
  return {
    origin: zero.clone().applyMatrix4(inv.invert()).toArray(),
    x: x.toArray(),
    y: y.toArray(),
    z: z.toArray(),
    min: b.min.sub(zero).toArray(),
    max: b.max.sub(zero).toArray(),
  };
}
export function pickZero(
  view: Viewport,
  doc: DocumentView,
  setup: CamSetup,
  panel: Panel,
  tab: HTMLElement,
  grid: HTMLElement,
) {
  const buttons = Array.from({ length: 9 }, (_, i) => {
    const b = button(panel.root, "", () => grid.querySelectorAll("button")[i].click());
    b.className = "cam-anchor";
    return b;
  });
  let last = "", cached: CamFrame | undefined;
  function position() {
    if (!panel.root.isConnected) return;
    const key = JSON.stringify([setup.x,setup.z,setup.anchor,setup.models,setup.stock,setup.top,setup.bottom,setup.side]);
    if (key !== last) {
      last = key;
      cached = previewFrame(doc,setup);
    }
    const f = tab.hidden ? undefined : cached;
    const transform = f ? basis(f) : undefined;
    const bounds = document.getElementById("model-canvas")!.getBoundingClientRect();
    const points = grid.querySelectorAll("button");
    buttons.forEach((b, i) => {
      if (!f || !transform || !points[i]) { b.hidden = true; return; }
      const anchor = JSON.parse(points[i].dataset.anchor!) as V;
      const world = vec(f.max).sub(vec(f.min)).multiply(vec(anchor)).add(vec(f.min)).applyMatrix4(transform);
      const [x, y, w] = view.projectToClient(world.toArray());
      if (w <= 0 || x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) { b.hidden=true; return; }
      b.hidden = false;
      b.style.left = x + "px";
      b.style.top = y + "px";
      b.ariaLabel = "Pick stock zero " + anchor.join(", ");
      b.setAttribute("aria-pressed", points[i].getAttribute("aria-pressed")!);
    });
    requestAnimationFrame(position);
  }
  position();
}
function mesh(body: BodyProxy, inv: T.Matrix4) {
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.BufferAttribute(body.positions.slice(), 3));
  g.setIndex(new T.BufferAttribute(body.triangles.slice(), 1));
  return g.applyMatrix4(inv);
}
function cuboid(a: T.Vector3, b: T.Vector3) {
  const size = b.clone().sub(a),
    center = a.clone().lerp(b, 0.5);
  return new T.BoxGeometry(size.x, size.y, size.z).translate(...center.toArray());
}
function translucent(layer: T.Group, g: T.BufferGeometry, role: keyof ThemeDefinition["colors"], opacity: number) {
  const color = editorTheme.definition.colors[role];
  const faces = new T.Mesh(g,
    new T.MeshBasicMaterial({ color, opacity, transparent: true, depthWrite: false, side: T.DoubleSide }));
  const edges = new T.LineSegments(new T.EdgesGeometry(g),
    new T.LineBasicMaterial({ color, transparent: true, opacity: 0.8 }));
  faces.userData.camColor = edges.userData.camColor = role;
  layer.add(faces, edges);
}
export function display(
  viewport: Viewport,
  doc: DocumentView,
  s: CamSetup,
  program?: CamProgram,
  stock = true,
  hidden = new Set<string>(),
  simulation = false,
) {
  const f = program?.frame ?? previewFrame(doc, s);
  if (!f) {
    viewport.setCam();
    return;
  }
  const layer = new T.Group(),
    transform = basis(f),
    inv = transform.clone().invert();
  layer.applyMatrix4(transform);
  const from = vec(f.min),
    to = vec(f.max);
  const stockBody = s.stock ? doc.proxies.get(s.stock) : undefined;
  if (stock && !simulation)
    translucent(layer, stockBody ? mesh(stockBody, inv) : cuboid(from, to), "camStock", 0.18);
  const hide = s.stock ? [s.stock] : [];
  for (const fix of s.fixtures) {
    const b = doc.proxies.get(fix.body);
    if (!b) continue;
    hide.push(fix.body);
    translucent(layer, mesh(b, inv), "camFixture", 0.55);
    const radial = mm(fix.radial), axial = mm(fix.axial);
    if (Number.isFinite(radial) && Number.isFinite(axial) && (axial || radial)) {
      const ext = box(b, inv).expandByVector(new T.Vector3(radial, radial, axial));
      translucent(layer, cuboid(ext.min, ext.max), "camClearance", 0.08);
    }
  }
  const axes = new T.AxesHelper(Math.max(2, from.distanceTo(to) * 0.18));
  layer.add(axes);
  if (simulation) hide.push(...s.models);
  // Keep the path geometry and the simulation cursor intact on palette changes.
  const roles = {
    rapid: "camRapid", retract: "camRetract", plunge: "camPlunge",
    ramp: "camRamp", cut: "camCut", lead: "camLead",
  } as const;
  const purposes: (keyof typeof roles)[] = [];
  let ink: T.Float32BufferAttribute | undefined;
  if (program) {
    const points: number[] = [];
    for (const path of program.paths) {
      if (hidden.has(path.id)) continue;
      path.moves.forEach((m, i) => {
        if (!i) return;
        points.push(...path.moves[i - 1].to, ...m.to);
        purposes.push(m.purpose);
      });
    }
    if (points.length) {
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.Float32BufferAttribute(points, 3));
      ink = new T.Float32BufferAttribute(points.length, 3);
      g.setAttribute("color", ink);
      const lines = new T.LineSegments(g, new T.LineBasicMaterial({
        vertexColors: true, transparent: true, depthTest: false, opacity: simulation ? 0.22 : 0.9,
      }));
      lines.renderOrder = 10;
      layer.add(lines);
    }
  }
  const paint = ({colors}: ThemeDefinition) => {
    for (const item of layer.children) {
      const role = item.userData.camColor as keyof typeof colors | undefined;
      if (role && (item instanceof T.Mesh || item instanceof T.Line)) item.material.color.set(colors[role]);
    }
    if (!ink) return;
    const palette = Object.fromEntries(Object.entries(roles).map(([purpose, role]) => [purpose, new T.Color(colors[role])]));
    for (const [i, purpose] of purposes.entries()) {
      const {r,g,b} = palette[purpose];
      ink.setXYZ(i*2, r,g,b);
      ink.setXYZ(i*2+1, r,g,b);
    }
    ink.needsUpdate = true;
  };
  paint(editorTheme.definition);
  layer.addEventListener("removed", editorTheme.subscribe(paint));
  viewport.setCam(layer, hide);
  return layer;
}

// A column holds every solid interval at its XY centre. Removing above the cutter
// tip preserves lower cavities. The display resolution never drives the planner.
function columns(frame: CamFrame, body: BodyProxy | undefined, res: number) {
  const min = vec(frame.min),
    max = vec(frame.max),
    size = max.clone().sub(min);
  const pitch = Math.max(size.x, size.y) / res,
    nx = Math.ceil(size.x / pitch),
    ny = Math.ceil(size.y / pitch);
  const dx = size.x / nx,
    dy = size.y / ny;
  const cells: { low: number; high: number; index: number }[][] = [];
  let count = 0;
  const solid = body
    ? new T.Mesh(mesh(body, basis(frame).invert()), new T.MeshBasicMaterial({ side: T.DoubleSide }))
    : undefined;
  if (solid) {
    solid.geometry.computeBoundingBox();
    solid.geometry.computeBoundingSphere();
  }
  const ray = new T.Raycaster(new T.Vector3(), new T.Vector3(0, 0, -1));
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const cell: (typeof cells)[number] = [];
      if (!solid) cell.push({ low: min.z, high: max.z, index: count++ });
      else {
        ray.ray.origin.set(min.x + (i + 0.5) * dx, min.y + (j + 0.5) * dy, max.z + 1);
        const zs = ray
          .intersectObject(solid, false)
          .map((h) => h.point.z)
          .filter((z, k, a) => !k || Math.abs(z - a[k - 1]) > 1e-6);
        for (let k = 1; k < zs.length; k += 2) cell.push({ low: zs[k], high: zs[k - 1], index: count++ });
      }
      cells.push(cell);
    }
  solid?.geometry.dispose();
  solid?.material.dispose();
  const blocks = new T.InstancedMesh(
    new T.BoxGeometry(1, 1, 1),
    new T.MeshStandardMaterial({ color: editorTheme.definition.colors.camSimulation, roughness: 0.8 }),
    count,
  );
  blocks.userData.camColor = "camSimulation";
  blocks.frustumCulled = false;
  const matrix = new T.Matrix4(),
    heights = new Float64Array(nx * ny);
  function set(i: number, j: number, z: number) {
    const k = i + j * nx;
    if (z >= heights[k]) return;
    heights[k] = z;
    for (const c of cells[k]) {
      const top = Math.max(c.low, Math.min(c.high, z));
      matrix
        .makeScale(dx, dy, top - c.low)
        .setPosition(min.x + (i + 0.5) * dx, min.y + (j + 0.5) * dy, (top + c.low) / 2);
      if (top === c.low) matrix.makeScale(0, 0, 0);
      blocks.setMatrixAt(c.index, matrix);
    }
  }
  function reset() {
    heights.fill(Infinity);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) set(i, j, max.z);
    blocks.instanceMatrix.needsUpdate = true;
  }
  reset();
  function cut(a: T.Vector3, b: T.Vector3, r: number) {
    const vx = b.x - a.x,
      vy = b.y - a.y,
      len = vx * vx + vy * vy;
    const loX = Math.max(0, Math.floor((Math.min(a.x, b.x) - r - min.x) / dx)),
      hiX = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x) + r - min.x) / dx));
    const loY = Math.max(0, Math.floor((Math.min(a.y, b.y) - r - min.y) / dy)),
      hiY = Math.min(ny - 1, Math.floor((Math.max(a.y, b.y) + r - min.y) / dy));
    for (let j = loY; j <= hiY; j++)
      for (let i = loX; i <= hiX; i++) {
        const x = min.x + (i + 0.5) * dx - a.x,
          y = min.y + (j + 0.5) * dy - a.y;
        const t = len ? (x * vx + y * vy) / len : 0,
          perp = (x - vx * t) ** 2 + (y - vy * t) ** 2;
        if (perp > r * r) continue;
        const dt = len ? Math.sqrt((r * r - perp) / len) : 1;
        if (t + dt < 0 || t - dt > 1) continue;
        const u = b.z < a.z ? Math.min(1, t + dt) : Math.max(0, t - dt);
        set(i, j, a.z + (b.z - a.z) * u);
      }
    blocks.instanceMatrix.needsUpdate = true;
  }
  return { blocks, cut, reset };
}
export function simulate(panel: Panel, view: Viewport, doc: DocumentView, s: CamSetup, program: CamProgram) {
  const layer = display(view, doc, s, program, false, new Set(), true)!;
  const stockBody=s.stock ? doc.proxies.get(s.stock) : undefined;
  let stock = columns(program.frame, stockBody, 128);
  const tool = new T.Mesh(
    new T.CylinderGeometry(0.5, 0.5, 1, 32).rotateX(Math.PI / 2),
    new T.MeshStandardMaterial({ color: editorTheme.definition.colors.camTool }),
  );
  tool.userData.camColor = "camTool";
  layer.add(stock.blocks, tool);
  let total = 0;
  const starts: number[] = [];
  const moves = program.paths.flatMap((path) => {
    starts.push(total);
    return path.moves.map((m, i) => {
      const from = vec(path.moves[Math.max(0, i - 1)].to),
        start = total;
      total += m.seconds + (i === 0 ? program.machine.delay : 0);
      return { path, m, start, end: total, from };
    });
  });
  const bar = strip(panel.body);
  let cursor = 0,
    time = 0,
    speed = 1,
    playing = false,
    last = 0,
    frame = 0;
  button(bar, "⏮", () => seek(0));
  button(bar, "Previous", () => seek(starts.findLast((v) => v < time - 0.001) ?? 0));
  const play = button(bar, "Play", () => {
    playing = !playing;
    play.textContent = playing ? "Pause" : "Play";
    if (playing) {
      if (time >= total) seek(0);
      last = performance.now();
      frame = requestAnimationFrame(tick);
    } else cancelAnimationFrame(frame);
  });
  button(bar, "Next", () => seek(starts.find((v) => v > time + 0.001) ?? total));
  const slider = node("input", panel.body);
  slider.type = "range";
  slider.ariaLabel = "Simulation time";
  slider.min = "0";
  slider.step = "any";
  slider.max = String(total);
  slider.oninput = () => seek(+slider.value);
  select(
    panel.body,
    "Playback",
    "1",
    [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8, 16].map((v) => [String(v), (v < 1 ? "1/" + 1 / v : v) + "×"]),
    (v) => (speed = +v),
  );
  select(panel.body, "Resolution","128",[["64","Coarse"],["128","Standard"],["256","Fine"]],v=>{
    layer.remove(stock.blocks);
    stock.blocks.dispose();stock.blocks.geometry.dispose();stock.blocks.material.dispose();
    stock=columns(program.frame,stockBody,+v);
    layer.add(stock.blocks);
    cursor=0;
    seek(time);
  });
  const info = node("output", panel.body);
  function seek(value: number) {
    if (value < time) {
      cursor = 0;
      stock.reset();
    }
    time = value;
    slider.value = String(value);
    while (cursor < moves.length) {
      const { m, path, from, start, end } = moves[cursor];
      const pt = from.clone().lerp(vec(m.to), end === start ? 1 : Math.min(1, (time - start) / (end - start)));
      if (m.feed > 0 && time > 0) stock.cut(from, pt, path.diameter / 2);
      tool.position.copy(pt);
      tool.position.z += mm(path.tool.stickout) / 2;
      tool.scale.set(path.diameter, path.diameter, mm(path.tool.stickout));
      info.textContent =
        path.name +
        " · " +
        path.tool.name +
        " · " +
        time.toFixed(1) +
        " / " +
        total.toFixed(1) +
        " s · " +
        m.feed +
        " mm/min · " +
        Math.round(path.preset.rpm) +
        " RPM · XYZ " +
        pt
          .toArray()
          .map((n) => n.toFixed(2))
          .join(", ");
      if (end > time) break;
      cursor++;
    }
    view.render();
  }
  function tick(now: number) {
    seek(Math.min(total, time + ((now - last) * speed) / 1000));
    last = now;
    if (time < total && playing) frame = requestAnimationFrame(tick);
    else {
      playing = false;
      play.textContent = "Play";
    }
  }
  seek(0);
  return () => {
    playing = false;
    cancelAnimationFrame(frame);
    stock.blocks.dispose();
  };
}
