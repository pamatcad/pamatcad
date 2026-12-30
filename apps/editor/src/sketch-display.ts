import { formatDimension, unitScale } from "./formula-input";
import sketchPivot from "./icons/handle-sketch-pivot.svg?raw";
import * as T from "three";
import { dashedLine } from "./dashed-line";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { dimensionLayout } from "./sketch-dimensions";
import { constraintBuckets, constraintIconSize, layoutConstraintBuckets, type ConstraintBucket } from "./sketch-constraint-layout";
import { constraintHighlights } from "./tools/sketch-constraints";
import type { ConstraintKind, SketchProxy, SketchState, LengthUnit, PatternDirection, ConstructionAxis } from "@pamatcad/sdk";
import type { ThemeDefinition } from "./theme";
export type SketchPick = {
  kind: "geometry" | "dimension" | "constraint" | "text" | "pattern" | "patternOutput";
  id: string;
};
export type SketchDisplayOptions = {
  move?: { source: SketchProxy; copy?: boolean };
  lengthUnit?: LengthUnit;
  dragging?: string;
  dragSource?: SketchProxy;
  patternHighlight?: string;
  patternInputs?: string[];
  patternDirections?: Pick<PatternDirection, "line" | "axis" | "reverse">[];
  patternAxes?: ConstructionAxis[];
  lines: boolean;
  points: boolean;
  constraints: boolean;
  dimensions: boolean;
  construction: boolean;
  projections: boolean;
  highlight: "none" | "constrained" | "partial" | "unconstrained";
};
export const sketchDisplayDefaults: SketchDisplayOptions = { lines: true, points: true, constraints: true, dimensions: true, construction: true, projections: true, highlight: "none" };
const constraintIcons = import.meta.glob<string>("./icons/sketch-*.svg", { query: "?raw", import: "default", eager: true });

// Only straight lines have two samples. Clip in model space so crossing lines
// and curves that merely line up on screen keep their construction strokes.
export function clippedConstructionLines(curves: SketchProxy["curves"]) {
  const clipped = new Map<string, [T.Vector3Tuple, T.Vector3Tuple][]>();
  const guides = curves.filter(c => c.construction && c.points.length === 2);
  if (!guides.length) return clipped;
  const solids = curves.filter(c => !c.construction && c.points.length === 2);
  const tolerance = 1e-7;
  const a = new T.Vector3(), b = new T.Vector3(), cross = new T.Vector3();
  for (const guide of guides) {
    const origin = new T.Vector3(...guide.points[0]);
    const direction = new T.Vector3(...guide.points[1]).sub(origin);
    const length = direction.length();
    if (length <= tolerance) continue;
    direction.divideScalar(length);
    const covered: [number, number][] = [];
    for (const solid of solids) {
      a.fromArray(solid.points[0]).sub(origin);
      b.fromArray(solid.points[1]).sub(origin);
      if (cross.crossVectors(direction, a).lengthSq() > tolerance ** 2 ||
          cross.crossVectors(direction, b).lengthSq() > tolerance ** 2) continue;
      const x = direction.dot(a), y = direction.dot(b);
      const start = Math.max(0, Math.min(x, y)), end = Math.min(length, Math.max(x, y));
      if (end - start > tolerance) covered.push([start, end]);
    }
    if (!covered.length) continue;
    const point = (distance: number) => origin.clone().addScaledVector(direction, distance).toArray();
    const spans: [T.Vector3Tuple, T.Vector3Tuple][] = [];
    let cursor = 0;
    for (const [start, end] of covered.sort((a, b) => a[0] - b[0])) {
      if (start - cursor > tolerance) spans.push([point(cursor), point(start)]);
      cursor = Math.max(cursor, end);
    }
    if (length - cursor > tolerance) spans.push([point(cursor), guide.points[1]]);
    clipped.set(guide.entity.id, spans);
  }
  return clipped;
}

export class SketchDisplay extends T.Group {
  inputs: { element: HTMLElement; position: [number, number, number]; dimension?: string; avoid?: [number, number] }[] = [];
  private labels: T.Sprite[] = [];
  private hovered?: { id: string; node: T.Object3D; order: number; material: LineMaterial | T.PointsMaterial; color: number; width: number };
  private dimensionError = document.createElement("small");
  private patternSprites: T.Sprite[] = [];
  private directionGuides: {line:T.LineSegments; anchor:T.Vector3; direction:T.Vector3; normal:T.Vector3}[] = [];
  private arrows: { head: T.Mesh; tip: T.Vector3; direction: T.Vector3; normal: T.Vector3 }[] = [];
  private pointTexture: T.CanvasTexture;
  private squarePointTexture: T.CanvasTexture;
  private buckets: ConstraintBucket[] = [];
  private constraintSprites = new Map<string, T.Sprite>();
  private iconTextures = new Map<string, T.Texture>();
  private iconTheme = "";
  constructor(private invalidate: () => void = () => {}) {
    super();
    this.dimensionError.className = "sketch-dimension-error";
    this.dimensionError.setAttribute("aria-hidden", "true");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.beginPath();
    ctx.arc(16, 16, 12, 0, Math.PI * 2);
    ctx.fill();
    this.pointTexture = new T.CanvasTexture(canvas);
    const square = document.createElement("canvas");
    square.width = square.height = 32;
    const squareContext = square.getContext("2d")!;
    squareContext.fillStyle = "white"; squareContext.fillRect(4,4,24,24);
    this.squarePointTexture = new T.CanvasTexture(square);
  }
  clearDisplay() {
    this.traverse(node => {
      if (node instanceof T.Mesh || node instanceof T.Line || node instanceof T.Points || node instanceof T.Sprite || node instanceof LineSegments2) {
        if ("geometry" in node) {
          node.geometry.dispose();
        }
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        for (const material of materials) {
          if ("map" in material && material.map instanceof T.Texture && material.map !== this.pointTexture && material.map !== this.squarePointTexture && ![...this.iconTextures.values()].includes(material.map)) {
            material.map.dispose();
          }
          material.dispose();
        }
      }
    });
    this.clear();
    this.hovered = undefined;
    this.labels = [];
    this.patternSprites = [];
    this.directionGuides = [];
    this.arrows = [];
    this.buckets = [];
    this.constraintSprites.clear();
  }
  set(state: SketchState, proxy: SketchProxy, selected: Set<string>, options: SketchDisplayOptions, theme: ThemeDefinition, hover?: string) {
    this.clearDisplay();
    const textOwners = new Map(state.texts.flatMap(t => [...t.geometry.points, ...t.geometry.curves].map(r => [r.id, t.id] as const)));
    selected = new Set([...selected, ...[...textOwners].filter(([, owner]) => selected.has(owner)).map(([id]) => id)]);
    for (const text of state.texts) if (selected.has(text.id)) for (const ref of Object.values(text.frame ?? {})) selected.add(ref.id);
    const related = constraintHighlights(state, selected);
    const relatedColor = theme.colors.sketchRelated;
    const entities = new Map(state.entities.map(e => [e.reference.id, e]));
    type FitPoint = SketchState["splines"][number]["fitPoints"][number];
    const fitPoints = new Map<string, FitPoint>(), tips = new Map<string, FitPoint>();
    const tangents = new Map<string, FitPoint>();
    const poles = new Set<string>(), ends = new Set<string>(), polygon = new Set<string>();
    const original = new Set<string>();
    for (const spline of state.splines) {
      if (!spline.fitPoints.length) {
        const entity = entities.get(spline.curve.id), curve = entity?.geometry;
        if (entity?.projected || curve?.type !== "spline" || curve.fit || !spline.envelope.length) continue;
        for (const id of curve.points) poles.add(id);
        if (!curve.closed) {
          ends.add(curve.points[0]); ends.add(curve.points.at(-1)!);
        }
        const drag = options.dragSource && options.dragging;
        if (drag && curve.points.includes(drag)) original.add(spline.curve.id);
        for (const ref of spline.envelope) {
          polygon.add(ref.id);
          const line = entities.get(ref.id)?.geometry;
          if (drag && line?.type === "line" && (line.from === drag || line.to === drag)) original.add(ref.id);
        }
        continue;
      }
      for (const knot of spline.fitPoints) {
        fitPoints.set(knot.point.id,knot);
        for (const tip of [knot.incoming,knot.outgoing]) if (tip) tips.set(tip.id,knot);
      }
      for (const ref of spline.envelope) {
        const line = entities.get(ref.id)?.geometry;
        if (line?.type !== "line") continue;
        const knot = tips.get(line.from) ?? tips.get(line.to);
        if (knot) tangents.set(ref.id,knot);
      }
    }
    const focus = options.dragging ?? (selected.size === 1 ? selected.values().next().value : undefined);
    const pole = options.dragSource && options.dragging && poles.has(options.dragging) ? options.dragging : undefined;
    const start = pole && options.dragSource?.points.find(p => p.entity.id === pole);
    const activeKnot = focus && (fitPoints.get(focus) ?? tips.get(focus) ?? tangents.get(focus))?.point.id;
    const radius = this.inputs.find(input => input.element.id === "sketch-radius")?.dimension;
    const fillet = radius && state.dimensions.find(d => d.id === radius)?.parameters.curve?.id;
    const linked = (id: string) => {
      const geometry = entities.get(id)?.geometry;
      if (!geometry) {
        return [];
      }
      if (geometry.type === "point") {
        return [id];
      }
      if (geometry.type === "line") {
        return [geometry.from, geometry.to];
      }
      if (geometry.type === "spline") {
        return geometry.points;
      }
      return [geometry.center];
    };
    const patternOwners = new Map(state.patterns.flatMap(p => p.instances.flatMap(i => Object.values(i.entities).map(r => [r!.id,p.id] as const))));
    const activePattern = state.patterns.find(p => p.id === options.patternHighlight);
    const parameterInputs = activePattern ? [ ...activePattern.parameters.sources, ...(activePattern.parameters.type === "grid" ? activePattern.parameters.directions.flatMap(d=>d.line?[d.line]:[]) : activePattern.parameters.type === "circular" ? [activePattern.parameters.center] : activePattern.parameters.path) ].map(r=>r.id) : [];
    const patternInputs = new Set([...parameterInputs, ...options.patternInputs ?? []]);
    const expand = (ids: Set<string>) => {
      for (const id of ids) {
        for (const point of linked(id)) ids.add(point);
        const g = entities.get(id)?.geometry; if (g?.type === "arc") {ids.add(g.from);ids.add(g.to);}
        const spline = state.splines.find(s=>s.curve.id===id);
        if(spline) for(const r of [...spline.envelope,...spline.fitPoints.flatMap(p=>[p.point,...p.incoming?[p.incoming]:[],...p.outgoing?[p.outgoing]:[]])]) ids.add(r.id);
      }
    };
    expand(patternInputs);
    const patternOutputs = new Set(activePattern?.instances.flatMap(i=>Object.values(i.entities).map(r=>r!.id)) ?? []);
    const move = options.move;
    const originals = move?.copy ? new Set([...move.source.curves, ...move.source.points].map(p => p.entity.id)) : undefined;
    const moved = (id: string) => !!move && (originals ? !originals.has(id) : selected.has(id));
    const emphasized = (id:string) => id === pole || selected.has(id) || patternInputs.has(id) || patternOutputs.has(id);
    const fixed = new Set(state.constraints.filter(c => c.kind === "fix").flatMap(c =>
      [...(c.parameters.points ?? []), ...(c.parameters.curves ?? [])].flatMap(r => {
        const geometry = entities.get(r.id)?.geometry;
        return [r.id, ...linked(r.id), ...(geometry?.type === "arc" ? [geometry.from, geometry.to] : [])];
      })));
    const freedoms = new Map(state.status.entities.map(e => [e.entity.id, e]));
    const textFreedom = new Map(state.texts.filter(t => t.frame).map(t => [t.id, {
      degreesOfFreedom: freedoms.get(t.frame!.left.id)?.degreesOfFreedom ?? 3,
      unconstrainedDegreesOfFreedom: 3,
    }]));
    const lostProjectionEntities = new Set(state.projections.flatMap(p => p.warning ? p.entities.map(ref => ref.id) : []));
    const color = (id: string, projected: boolean) => {
      if (moved(id)) return theme.colors.success;
      if (options.patternInputs && selected.has(id)) return theme.colors.measureSelection;
      if (patternInputs.has(id)) return theme.colors.highlight;
      if (patternOutputs.has(id)) return theme.colors.sketchPatternOutput;
      if (id === pole || selected.has(id)) return theme.colors.measureSelection;
      if (id === fillet) return theme.colors.success;
      if (id === hover || textOwners.get(id) === hover && hover !== undefined) {
        return theme.colors.highlight;
      }
      if (lostProjectionEntities.has(id)) return theme.colors.error;
      if (related.geometry.has(id)) return relatedColor;
      if (tips.has(id) || tangents.has(id) || poles.has(id) || polygon.has(id)) return theme.colors.handleEdge;
      if (projected) {
        return theme.colors.sketchProjected;
      }
      const freedom = textFreedom.get(textOwners.get(id) ?? id) ?? freedoms.get(id);
      const geometry = entities.get(id)?.geometry;
      const isFixed = fixed.has(id) || geometry?.type === "line" && linked(id).every(p => fixed.has(p));
      const status = isFixed || freedom?.degreesOfFreedom === 0 ? "constrained" : freedom && freedom.degreesOfFreedom < freedom.unconstrainedDegreesOfFreedom ? "partial" : "unconstrained";
      if (options.highlight === status) return theme.colors.geometryHighlight;
      if (isFixed) return theme.colors.fixed;
      return status === "constrained" ? theme.colors.constrained : status === "partial" ? theme.colors.partiallyConstrained : theme.colors.unconstrained;
    };
    if (options.lines || patternInputs.size || patternOutputs.size) {
      const normalWidth = devicePixelRatio >= 2 ? 1.5 : 1;
      const source = start ? options.dragSource : move && !move.copy ? move.source : undefined;
      if (options.lines && source) {
        const ids = start ? original : selected;
        for (const curve of source.curves) {
          if (!ids.has(curve.entity.id) || curve.points.length < 2 || curve.construction && !options.construction || curve.projected && !options.projections) continue;
          const segments = curve.points.slice(1).flatMap((p,i) => [...curve.points[i], ...p]);
          const helper = start && polygon.has(curve.entity.id);
          const ghost = dashedLine(segments, {color:theme.colors.sketchAnnotation, linewidth:helper ? 1 : 1.3, dashSize:helper ? 2 : 5, gapSize:4, opacity:helper ? .48 : .63, depthTest:false});
          ghost.renderOrder = 8;
          this.add(ghost);
        }
      }
      const visible = proxy.curves.filter(c => patternInputs.has(c.entity.id) || patternOutputs.has(c.entity.id) ||
        options.lines && (!c.construction || options.construction) && (!c.projected || options.projections));
      const clipped = clippedConstructionLines(visible);
      for (const curve of visible) {
        const id = curve.entity.id;
        const pattern = patternInputs.has(id) || patternOutputs.has(id);
        const spans = clipped.get(id);
        const material = new T.LineBasicMaterial({ color: color(id, curve.projected), depthTest: false, toneMapped: false });
        const line = new T.Line(new T.BufferGeometry().setFromPoints(curve.points.map(p => new T.Vector3(...p))), material);
        // Keep native curve picking independent of the visible stroke width in CSS pixels.
        material.visible = false;
        const owner = textOwners.get(id);
        line.userData.pick = patternOwners.has(id) ? { kind: "patternOutput", id: patternOwners.get(id)! } : owner ? { kind: "text", id: owner } : { kind: "geometry", id };
        line.renderOrder = emphasized(id) ? 10.5 : related.geometry.has(id) ? 10.25 : 10;
        // Only double-click queries the original guide. Use disconnected segments
        // for regular hits so the gap between two visible ends stays unpickable.
        if (spans) line.userData.overlapOnly = true;
        this.add(line);
        if (spans?.length === 0) continue;
        const segments = spans ? spans.flat(2) : curve.points.slice(1).flatMap((p, i) => [...curve.points[i], ...p]);
        if (spans) {
          const geometry = new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(segments, 3));
          const visibleLine = new T.LineSegments(geometry, material);
          visibleLine.userData.pick = line.userData.pick;
          visibleLine.renderOrder = line.renderOrder;
          this.add(visibleLine);
        }
        const preview = moved(id) || pattern;
        const tangent = tangents.get(id);
        const linewidth = preview ? 2 : selected.has(id) ? 3 : id === fillet ? 2.4 : line.userData.pick.id === hover ? 2
          : tangent ? tangent.point.id === activeKnot ? 1.8 : 1.35 : polygon.has(id) ? 1.35 : related.geometry.has(id) ? 1.5 : normalWidth;
        const style = {
          color: material.color, linewidth, worldUnits: false, depthTest: false, depthWrite: false, transparent: true,
          toneMapped: false,
        };
        const stroke = tangent?.mode === "independent" || polygon.has(id) ? dashedLine(segments, {...style, dashSize:4, gapSize:3})
          : curve.construction && !tangent ? dashedLine(segments, style)
          : new LineSegments2(new LineSegmentsGeometry().setPositions(segments), new LineMaterial(style));
        stroke.raycast = () => {};
        stroke.userData.pick = line.userData.pick;
        stroke.userData.hoverable = !preview && !selected.has(id);
        stroke.renderOrder = line.renderOrder;
        this.add(stroke);
      }
    }
    if (options.points || patternInputs.size || patternOutputs.size) {
      if (options.points && move && !move.copy) {
        const source = move.source.points.filter(p => selected.has(p.entity.id) &&
          (!p.construction || options.construction) && (!p.projected || options.projections));
        if (source.length) {
          const ghost = new T.Points(new T.BufferGeometry().setFromPoints(source.map(p => new T.Vector3(...p.position))),
            new T.PointsMaterial({color:theme.colors.sketchAnnotation, size:7, map:this.pointTexture, sizeAttenuation:false,
              transparent:true, opacity:0.63, depthTest:false, depthWrite:false, toneMapped:false}));
          ghost.renderOrder = 8;
          ghost.raycast = () => {};
          this.add(ghost);
        }
      }
      const grips: T.Vector3[] = [], squares: T.Vector3[] = [], endsOfCurves: T.Vector3[] = [];
      const selectedSquares: T.Vector3[] = [], selectedEnds: T.Vector3[] = [];
      for (const point of proxy.points) {
        if (textOwners.has(point.entity.id)) continue;
        if (!patternInputs.has(point.entity.id) && !patternOutputs.has(point.entity.id) && (!options.points || point.construction && !options.construction || point.projected && !options.projections)) {
          continue;
        }
        const id = point.entity.id, fit = fitPoints.get(id), tip = tips.get(id);
        const control = poles.has(id) && !fit && !tip;
        const square = control && !ends.has(id);
        const picked = control && (selected.has(id) || id === pole) && !moved(id) && !patternInputs.has(id) && !patternOutputs.has(id);
        const position = new T.Vector3(...point.position);
        const size = control ? picked ? 30 : 20 : tip ? emphasized(id) ? 23 : 21 : emphasized(id) ? 14 : fit || related.geometry.has(id) ? 10.5 : 7;
        const marker = new T.Points(new T.BufferGeometry().setFromPoints([position]), new T.PointsMaterial({
          color: color(id, point.projected), size, map: square || fit?.mode === "independent" ? this.squarePointTexture : this.pointTexture,
          alphaTest: 0.4, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
        marker.userData.pick = patternOwners.has(point.entity.id) ? {kind:"patternOutput",id:patternOwners.get(point.entity.id)!} : { kind: "geometry", id: point.entity.id };
        marker.userData.hoverable = !emphasized(point.entity.id) && !moved(point.entity.id);
        marker.renderOrder = emphasized(point.entity.id) ? 11.5 : related.geometry.has(point.entity.id) ? 11.25 : 11;
        this.add(marker);
        if (control) {
          // Include the corners of the 15 px grip without expanding other sketch pick targets.
          marker.raycast = (ray, hits) => {
            const threshold = ray.params.Points.threshold;
            ray.params.Points.threshold = threshold * (square ? 11 : 8) / 6;
            try { T.Points.prototype.raycast.call(marker, ray, hits); }
            finally { ray.params.Points.threshold = threshold; }
          };
          const batch = picked ? (square ? selectedSquares : selectedEnds) : (square ? squares : endsOfCurves);
          batch.push(position);
          if (start && id === pole) {
            const from = new T.Vector3(...start.position), delta = position.clone().sub(from);
            if (delta.lengthSq() > 1e-18) {
              const guide = dashedLine([...start.position,...point.position], {color:theme.colors.sketchAnnotation, linewidth:1.3, dashSize:2, gapSize:3, opacity:.7, depthTest:false});
              guide.renderOrder=8; this.add(guide);
              const outline = document.createElement("canvas");
              outline.width = outline.height = 40;
              const ctx = outline.getContext("2d")!;
              ctx.strokeStyle = theme.colors.sketchAnnotation; ctx.lineWidth = 3; ctx.setLineDash([6,6]);
              if (square) ctx.rect(5,5,30,30); else ctx.arc(20,20,15,0,Math.PI*2);
              ctx.stroke();
              const texture = new T.CanvasTexture(outline);
              texture.colorSpace = T.SRGBColorSpace;
              const ghost = new T.Points(new T.BufferGeometry().setFromPoints([from]),new T.PointsMaterial({
                map:texture, size:20, sizeAttenuation:false, transparent:true, opacity:.75, depthTest:false, depthWrite:false, toneMapped:false }));
              ghost.renderOrder=8.5; ghost.raycast=()=>{}; this.add(ghost);
              const unit = options.lengthUnit ?? "mm";
              const values = [proxy.frame.u,proxy.frame.v].map(axis => {
                const value = formatDimension(delta.dot(new T.Vector3(...axis))/unitScale[unit]);
                return (Number(value)>0 ? "+" : "") + value + " " + unit;
              });
              this.label(values,position,marker.userData.pick,theme.colors.handleEdge,theme,from);
            }
          }
          continue;
        }
        if (fit && id === activeKnot && fit.mode === "aligned") {
          const pivot = new T.Points(marker.geometry, new T.PointsMaterial({
            map:this.constraintTexture("pivot",color(id,point.projected),theme), size:24, sizeAttenuation:false,
            transparent:true, depthTest:false, depthWrite:false, toneMapped:false }));
          pivot.renderOrder=11.9; pivot.raycast=()=>{}; this.add(pivot);
        }
        if (!tip) continue;
        grips.push(position);
        if (activeKnot === tip.point.id && options.dimensions) {
          const knot = entities.get(tip.point.id)?.geometry, end = entities.get(id)?.geometry;
          if (knot?.type !== "point" || end?.type !== "point") continue;
          const length = Math.hypot(knot.position[0]-end.position[0],knot.position[1]-end.position[1]);
          const unit = options.lengthUnit ?? "mm";
          const anchor = new T.Vector3(...proxy.frame.origin).addScaledVector(new T.Vector3(...proxy.frame.u),knot.position[0]).addScaledVector(new T.Vector3(...proxy.frame.v),knot.position[1]);
          this.label(formatDimension(length/unitScale[unit])+" "+unit, position, marker.userData.pick, theme.colors.handleEdge, theme, anchor);
        }
      }
      // Batch screen-sized fills and dots. Only the original points participate in picking.
      for (const points of [grips,endsOfCurves,squares,selectedEnds,selectedSquares]) {
        if (!points.length) continue;
        const picked = points === selectedEnds || points === selectedSquares;
        const shape = points === squares || points === selectedSquares ? this.squarePointTexture : this.pointTexture;
        const layers = picked
          ? [[26,theme.colors.background,11.6],[20,theme.colors.measureSelection,11.7],[6,theme.colors.background,11.8]] as const
          : [[points === grips ? 16 : 15,theme.colors.handle,11.6],[6,theme.colors.handleEdge,11.7]] as const;
        for (const [size,ink,order] of layers) {
          const layer = new T.Points(new T.BufferGeometry().setFromPoints(points), new T.PointsMaterial({
            color:ink, size, map:size===6 ? this.pointTexture : shape, sizeAttenuation:false, transparent:true, depthTest:false, depthWrite:false, toneMapped:false }));
          layer.raycast=()=>{}; layer.renderOrder=order; this.add(layer);
        }
      }
    }
    if (options.points) for (const text of state.texts) {
      if (text.parameters.construction && !options.construction) continue;
      const [x, y] = text.parameters.origin;
      const position = new T.Vector3(...proxy.frame.origin).addScaledVector(new T.Vector3(...proxy.frame.u), x).addScaledVector(new T.Vector3(...proxy.frame.v), y);
      const marker = new T.Points(new T.BufferGeometry().setFromPoints([position]), new T.PointsMaterial({ color: color(text.id, false), size: selected.has(text.id) ? 14 : 7, map: this.pointTexture, alphaTest: 0.4, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
      marker.userData.pick = { kind: "text", id: text.id }; marker.renderOrder = 10.9;
      this.add(marker);
    }
    if (options.dimensions) {
      for (const dimension of state.dimensions) {
        const layout = dimensionLayout(state, dimension);
        if (!layout) continue;
        const world = (p: [number, number]) => new T.Vector3(...proxy.frame.origin).addScaledVector(new T.Vector3(...proxy.frame.u), p[0]).addScaledVector(new T.Vector3(...proxy.frame.v), p[1]);
        const input = this.inputs.find(input => input.dimension === dimension.id);
        const grip = input?.element.parentElement?.classList.contains("edge-field");
        if (grip && dimension.kind === "radius") continue;
        const emphasized = selected.has(dimension.id) || dimension.id === hover || !!input;
        const color = emphasized ? theme.colors.highlight : theme.colors.sketchAnnotation;
        const pick: SketchPick = { kind: "dimension", id: dimension.id };
        const geometry = new T.BufferGeometry().setFromPoints(layout.segments.flatMap(s => s.map(world)));
        geometry.setAttribute("color", new T.Float32BufferAttribute(layout.segments.flatMap((_, i) => {
          const alpha = layout.extensions.has(i) ? 0.55 : 1;
          return [1, 1, 1, alpha, 1, 1, 1, alpha];
        }), 4));
        const lines = new T.LineSegments(geometry, new T.LineBasicMaterial({ color, vertexColors: true, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
        lines.userData.pick = pick;
        lines.renderOrder = 9;
        this.add(lines);
        // Keep the dimension line pickable for placement while the grip supplies its own ticks and leader.
        if (grip) { lines.material.visible = false; continue; }
        for (const arrow of layout.arrows) {
          const head = new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial({ color, side: T.DoubleSide, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
          head.userData.pick = pick; head.renderOrder = 9; this.add(head);
          this.arrows.push({ head, tip: world(arrow.tip), direction: new T.Vector3(...proxy.frame.u).multiplyScalar(arrow.direction[0]).addScaledVector(new T.Vector3(...proxy.frame.v), arrow.direction[1]), normal: new T.Vector3(...proxy.frame.normal) });
        }
        const value = formatDimension(dimension.computed.value * layout.valueScale);
        const unit = dimension.computed.unit === "deg" ? "°" : " " + dimension.computed.unit;
        this.label(`${dimension.parameters.name ? dimension.parameters.name + " = " : ""}${dimension.parameters.mode === "driven" ? "(" : ""}${layout.prefix}${value}${unit}${dimension.parameters.mode === "driven" ? ")" : ""}`, world(layout.label), pick, emphasized || dimension.parameters.mode === "driven" ? color : theme.colors.sketchDimension, theme);
      }
    }
    const directions = options.patternDirections ?? (activePattern?.parameters.type === "grid" ? activePattern.parameters.directions : []);
    for(const d of directions) {
      const g=d.line && entities.get(d.line.id)?.geometry;
      const axis=d.axis && options.patternAxes?.find(a=>a.reference.id===d.axis!.id)?.geometry;
      let a: [number,number,number] | undefined, b: [number,number,number] | undefined;
      if(g && g.type==="line") {
        a=proxy.points.find(p=>p.entity.id===g.from)?.position;b=proxy.points.find(p=>p.entity.id===g.to)?.position;
      } else if(axis) {
        const normal=new T.Vector3(...proxy.frame.normal), direction=new T.Vector3(...axis.direction);
        direction.addScaledVector(normal,-direction.dot(normal));
        if(direction.lengthSq()<1e-14)continue;
        a=[...proxy.frame.origin];b=new T.Vector3(...a).add(direction.normalize()).toArray() as [number,number,number];
      }
      if(!a||!b)continue;
      const direction=new T.Vector3(...b).sub(new T.Vector3(...a)).normalize().multiplyScalar(d.reverse?-1:1);
      const line=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({color:theme.colors.highlight,depthTest:false,depthWrite:false,toneMapped:false}));
      line.renderOrder=12;line.raycast=()=>{};this.add(line);
      this.directionGuides.push({line,anchor:new T.Vector3(...a).add(new T.Vector3(...b)).multiplyScalar(.5),direction,normal:new T.Vector3(...proxy.frame.normal)});
    }
    const anchorCounts = new Map<string,number>();
    for (const pattern of state.patterns) {
      const refs=new Set(pattern.parameters.sources.map(r=>r.id)); expand(refs);
      const anchor=proxy.points.find(p=>refs.has(p.entity.id))?.position ?? proxy.curves.find(c=>refs.has(c.entity.id))?.points[0];
      if(!anchor) continue;
      const key=anchor.join(","), index=anchorCounts.get(key) ?? 0;anchorCounts.set(key,index+1);
      const highlighted=selected.has(pattern.id)||pattern.id===hover||options.patternHighlight===pattern.id;
      const name=pattern.parameters.type==="grid"?"gridPattern":pattern.parameters.type==="circular"?"circularPattern":"alongLinePattern";
      const texture=this.constraintTexture(name,highlighted?theme.colors.highlight:undefined,theme);
      const sprite=new T.Sprite(new T.SpriteMaterial({map:texture,depthTest:false,depthWrite:false,transparent:true,toneMapped:false}));
      sprite.userData.pick={kind:"pattern",id:pattern.id};sprite.userData.anchor=new T.Vector3(...anchor);sprite.userData.index=index;
      sprite.renderOrder=12;this.patternSprites.push(sprite);this.add(sprite);
    }
    if (options.constraints) {
      this.buckets = constraintBuckets(state, proxy);
      for (const bucket of this.buckets) for (const constraint of bucket.constraints) {
        const color = selected.has(constraint.id) || constraint.id === hover ? theme.colors.highlight
          : related.constraints.has(constraint.id) ? relatedColor : undefined;
        const texture = this.constraintTexture(constraint.kind, color, theme);
        const sprite = new T.Sprite(new T.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
        sprite.userData.pick = { kind: "constraint", id: constraint.id };
        sprite.userData.bucket = bucket.key;
        sprite.userData.icon = constraint.kind;
        sprite.renderOrder = 8.5;
        this.constraintSprites.set(`${bucket.key}:${constraint.id}`, sprite);
        this.add(sprite);
      }
    }
  }
  private constraintTexture(kind: ConstraintKind | "gridPattern" | "circularPattern" | "alongLinePattern" | "pivot", emphasis: string | undefined, theme: ThemeDefinition): T.Texture {
    const palette = [theme.colors.sketchConstraint, theme.colors.constructionEdge, theme.colors.geometryHighlight, theme.colors.highlight, theme.colors.sketchRelated, theme.colors.background].join("|");
    if (palette !== this.iconTheme) {
      for (const texture of this.iconTextures.values()) texture.dispose();
      this.iconTextures.clear(); this.iconTheme = palette;
    }
    const key = `${kind}:${emphasis ?? "normal"}`, cached = this.iconTextures.get(key);
    if (cached) return cached;
    const name = kind.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase());
    const color = emphasis ?? theme.colors.sketchConstraint;
    const source = kind === "pivot" ? sketchPivot.replaceAll("currentColor",color).replaceAll("var(--background)",theme.colors.background)
      : constraintIcons[`./icons/sketch-${kind.endsWith("Pattern") ? "" : "constraint-"}${name}.svg`];
    const style = `<style>.icon-solid-edge{stroke:${color}}.icon-solid-edge-fill{fill:${color}}.icon-construction{stroke:${emphasis ?? theme.colors.constructionEdge}}.icon-geometry-highlight{stroke:${emphasis ?? theme.colors.geometryHighlight}}</style>`;
    const image = new Image(), texture = new T.Texture(image);
    texture.colorSpace = T.SRGBColorSpace;
    image.onload = () => { texture.needsUpdate = true; this.invalidate(); };
    // Render the original editable SVG at 4× display resolution, including its fill/dash details.
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source.replace("<svg ", '<svg width="72" height="72" ').replace(">", ">" + style));
    this.iconTextures.set(key, texture);
    return texture;
  }
  private label(text: string | string[], position: T.Vector3, pick: SketchPick, color: string, theme: ThemeDefinition, from?: T.Vector3) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    ctx.font = `500 22px ${theme.typography.fontFamily}`;
    if (Array.isArray(text)) {
      const font = `500 26px ${theme.typography.fontFamily}`;
      ctx.font = font;
      canvas.width = Math.max(188,...text.map(value=>Math.ceil(ctx.measureText(value).width)+72));
      canvas.height = 112;
      ctx.font = font; ctx.textBaseline = "middle";
      for (const [i,value] of text.entries()) {
        const top = 60*i;
        ctx.beginPath(); ctx.roundRect(1,top+1,canvas.width-2,50,6);
        ctx.fillStyle=theme.colors.background; ctx.fill();
        ctx.fillStyle=theme.colors.handle; ctx.globalAlpha=.13; ctx.fill(); ctx.globalAlpha=1;
        ctx.strokeStyle=color; ctx.lineWidth=2; ctx.stroke();
        ctx.fillStyle=color; ctx.textAlign="left"; ctx.fillText(i ? "Y" : "X",16,top+26);
        ctx.textAlign="right"; ctx.fillText(value,canvas.width-16,top+26);
      }
    } else {
      canvas.width = Math.ceil(ctx.measureText(text).width) + (from ? 24 : 8);
      canvas.height = from ? 44 : 32;
      ctx.font = `500 22px ${theme.typography.fontFamily}`;
      ctx.fillStyle = theme.colors.background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (from) {
        ctx.strokeStyle=color; ctx.lineWidth=2;
        ctx.beginPath(); ctx.roundRect(1,1,canvas.width-2,canvas.height-2,6); ctx.stroke();
      }
      ctx.fillStyle = color;
      ctx.textBaseline = "middle";
      ctx.fillText(text, from ? 12 : 4, canvas.height/2);
    }
    const texture = new T.CanvasTexture(canvas);
    texture.colorSpace = T.SRGBColorSpace;
    const sprite = new T.Sprite(new T.SpriteMaterial({ map: texture, depthTest: false, transparent: true, toneMapped: false }));
    sprite.position.copy(position);
    sprite.userData.anchor = position.clone();
    sprite.userData.pick = pick;
    if (from) {
      if (Array.isArray(text)) sprite.userData.displacement = {from, values:text};
      else sprite.userData.tangent=from;
      sprite.raycast=()=>{};
    }
    sprite.userData.width = canvas.width / 2;
    sprite.userData.height = canvas.height / 2;
    sprite.renderOrder = 12;
    this.labels.push(sprite);
    this.add(sprite);
  }
  updateScale(scale: number, camera: T.Camera, width: number, height: number) {
    for(const guide of this.directionGuides) {
      const start=guide.anchor.clone(),tip=start.clone().addScaledVector(guide.direction,28*scale),back=tip.clone().addScaledVector(guide.direction,-7*scale),side=guide.direction.clone().cross(guide.normal).multiplyScalar(3*scale);
      guide.line.geometry.dispose();guide.line.geometry=new T.BufferGeometry().setFromPoints([start,tip,back.clone().add(side),tip,tip,back.clone().sub(side)]);
    }
    for (const arrow of this.arrows) {
      const back = arrow.tip.clone().addScaledVector(arrow.direction, 5.6 * scale);
      const side = arrow.direction.clone().cross(arrow.normal).multiplyScalar(1.9 * scale);
      arrow.head.geometry.setFromPoints([back.clone().add(side), arrow.tip, back.clone().sub(side)]);
      arrow.head.geometry.computeBoundingSphere();
    }
    const placed: {
      x: number;
      y: number;
      w: number;
      h: number;
    }[] = [];
    let invalid = false;
    for (const { element, position, avoid } of this.inputs) {
      const grip = element.parentElement?.classList.contains("edge-field") ? element.parentElement : undefined;
      if (grip && (!element.matches(":invalid") || element !== document.activeElement)) continue;
      const p = new T.Vector3(...position).project(camera);
      const w = (grip ?? element).offsetWidth, h = (grip ?? element).offsetHeight;
      let x = Math.max(w / 2 + 4, Math.min(width - w / 2 - 4, (p.x + 1) * width / 2));
      let y = Math.max(h / 2 + 4, Math.min(height - h / 2 - 4, (1 - p.y) * height / 2));
      while (placed.some(r => Math.abs(r.x - x) < (r.w + w) / 2 && Math.abs(r.y - y) < (r.h + h) / 2)) y += h + 4;
      if (avoid && Math.abs(x - avoid[0]) < w / 2 + 8 && Math.abs(y - avoid[1]) < h / 2 + 8) {
        if (avoid[0] + 8 + w <= width - 4) x = avoid[0] + 8 + w / 2;
        else if (avoid[0] - 8 - w >= 4) x = avoid[0] - 8 - w / 2;
        else if (avoid[1] + 8 + h <= height - 4) y = avoid[1] + 8 + h / 2;
        else y = Math.max(h / 2 + 4, avoid[1] - 8 - h / 2);
      }
      if (grip) { x = grip.offsetLeft; y = grip.offsetTop; }
      else { element.style.left = x + "px"; element.style.top = y + "px"; }
      placed.push({ x, y, w, h });
      if (element instanceof HTMLTextAreaElement && element.isConnected && element.validationMessage &&
          (element === document.activeElement || element.classList.contains("sketch-dimension-input"))) {
        invalid = true;
        const error = this.dimensionError;
        if (error.textContent !== element.validationMessage) error.textContent = element.validationMessage;
        if (error.parentElement !== (grip ?? element).parentElement) (grip ?? element).after(error);
        const below = y + h / 2 + 4;
        error.style.left = Math.max(4, Math.min(x - w / 2, width - error.offsetWidth - 4)) + "px";
        error.style.top = (below + error.offsetHeight < height ? below : Math.max(4, y - h / 2 - 4 - error.offsetHeight)) + "px";
      }
    }
    if (!invalid) this.dimensionError.remove();
    for (const label of this.labels) {
      label.visible = label.userData.pick.kind !== "dimension" || !this.inputs.some(input => input.dimension === label.userData.pick.id);
      if (!label.visible) continue;
      label.scale.set(label.userData.width * scale, label.userData.height * scale, 1);
      const projected = (label.userData.anchor as T.Vector3).clone().project(camera);
      const x = (projected.x + 1) * width / 2, y = (1 - projected.y) * height / 2;
      const chosen = { x, y, w: label.userData.width + 6, h: label.userData.height + 4 };
      if (label.userData.displacement) {
        const start = (label.userData.displacement.from as T.Vector3).clone().project(camera);
        const side = start.x > projected.x ? -1 : 1;
        const offset = chosen.w/2+23;
        chosen.x += side*offset;
        if (chosen.x < chosen.w/2 || chosen.x > width-chosen.w/2) chosen.x = x-side*offset;
        chosen.y = Math.max(chosen.h/2, Math.min(height-chosen.h/2,y));
        const pixel = new T.Vector3(projected.x+2/width,projected.y,projected.z).unproject(camera).distanceTo(label.userData.anchor);
        label.scale.set(label.userData.width*pixel, label.userData.height*pixel, 1);
      } else if (label.userData.tangent) {
        const knot = (label.userData.tangent as T.Vector3).clone().project(camera);
        const side = Math.abs(knot.y-projected.y) < .02 ? Math.sign(knot.x-projected.x) : Math.sign(knot.y-projected.y);
        chosen.y += 30 * (side || 1);
        if (chosen.y < chosen.h/2 || chosen.y > height-chosen.h/2) chosen.y = y-30*(side || 1);
      }
      placed.push(chosen);
      label.position.set(chosen.x / width * 2 - 1, 1 - chosen.y / height * 2, projected.z).unproject(camera);
    }
    for(const sprite of this.patternSprites) {
      const p=(sprite.userData.anchor as T.Vector3).clone().project(camera);
      sprite.visible=Number.isFinite(p.x+p.y+p.z)&&p.z>=-1&&p.z<=1;
      const x=p.x+(22+sprite.userData.index*22)*2/width, y=p.y-26*2/height;
      sprite.position.set(x,y,p.z).unproject(camera);
      const pixel=new T.Vector3(x+2/width,y,p.z).unproject(camera).distanceTo(sprite.position);
      sprite.scale.setScalar(18*pixel);
    }
    for (const layout of layoutConstraintBuckets(this.buckets, camera, width, height)) {
      for (const position of layout.positions) {
        const sprite = this.constraintSprites.get(`${layout.bucket.key}:${position.constraint.id}`)!;
        sprite.visible = Number.isFinite(position.x + position.y + position.z) && position.z >= -1 && position.z <= 1;
        if (!sprite.visible) continue;
        sprite.position.set(position.x / width * 2 - 1, 1 - position.y / height * 2, position.z).unproject(camera);
        const pixel = new T.Vector3((position.x + 1) / width * 2 - 1, 1 - position.y / height * 2, position.z).unproject(camera).distanceTo(sprite.position);
        sprite.scale.setScalar(constraintIconSize * pixel);
      }
    }
  }
  hoverGeometry(pick: SketchPick | undefined, color: string) {
    const id = pick?.kind === "geometry" ? pick.id : undefined;
    if (this.hovered?.id === id) return;
    if (this.hovered) {
      const { node, order, material, color, width } = this.hovered;
      node.renderOrder = order;
      material.color.setHex(color);
      if (material instanceof LineMaterial) material.linewidth = width;
      this.hovered = undefined;
    }
    if (id === undefined) return;
    const node = this.children.find(n => n.userData.hoverable && n.userData.pick.id === id);
    if (!(node instanceof LineSegments2 || node instanceof T.Points)) return;
    const material = node.material;
    this.hovered = { id, node, order: node.renderOrder, material, color: material.color.getHex(), width: material instanceof LineMaterial ? material.linewidth : 0 };
    // Draw above coincident peers but below selected geometry in the same layer.
    node.renderOrder = Math.floor(node.renderOrder) + .4;
    material.color.set(color);
    if (material instanceof LineMaterial) material.linewidth = 2;
  }
  picks(ray: T.Raycaster, pixelLength: number, width: number, height: number, includeCovered = false): SketchPick[] {
    ray.params.Line.threshold = ray.params.Points.threshold = pixelLength * 6;
    this.updateMatrixWorld(true);
    const result: SketchPick[] = [];
    const targets = this.children.filter(n => n.visible && n.userData.pick && (includeCovered || !n.userData.overlapOnly));
    const hits = ray.intersectObjects(targets, false);
    if (!hits.length) return result;
    // Measure against the projected segment, not the depth of the ray hit.
    const pointer = ray.ray.at(1, new T.Vector3()).project(ray.camera);
    const segment = new T.Line3(), origin = new T.Vector3(), nearest = new T.Vector3();
    const candidates = hits.map(({ object, index }) => {
      const pick = object.userData.pick as SketchPick;
      let pixels = 0;
      if (index !== undefined && (object instanceof T.Line || object instanceof T.Points)) {
        const positions = object.geometry.getAttribute("position");
        const project = (v: T.Vector3, i: number) => {
          v.fromBufferAttribute(positions, i).applyMatrix4(object.matrixWorld).project(ray.camera).sub(pointer);
          v.set(v.x * width / 2, v.y * height / 2, 0);
        };
        project(segment.start, index);
        if (object instanceof T.Line) {
          project(segment.end, index + 1);
          segment.closestPointToPoint(origin, true, nearest);
          pixels = nearest.length();
        } else pixels = segment.start.length();
      }
      // Keep point, curve and annotation priority. Break near-ties in favor
      // of the current target until another is over one CSS pixel closer.
      const priority = object.userData.overlapOnly ? 0 : pick.kind === "geometry" ? Math.floor(object.renderOrder) : object.renderOrder;
      const current = pick.kind === "geometry" && this.hovered?.id === pick.id;
      return { pick, priority, score: pixels - (current ? 1 : 0), current, object };
    });
    candidates.sort((a, b) => b.priority - a.priority || a.score - b.score || Number(b.current) - Number(a.current) ||
      b.object.renderOrder - a.object.renderOrder || b.object.id - a.object.id);
    for (const { pick } of candidates) {
      if (!result.some(p => p.id === pick.id && p.kind === pick.kind)) result.push(pick);
    }
    return result;
  }
}
