import { formatDimension } from "./formula-input";
import * as T from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { dimensionLayout } from "./sketch-dimensions";
import { constraintBuckets, constraintIconSize, layoutConstraintBuckets, type ConstraintBucket } from "./sketch-constraint-layout";
import { constraintHighlights } from "./tools/sketch-constraints";
import type { ConstraintKind, SketchProxy, SketchState, PatternDirection, ConstructionAxis } from "@pamatcad/sdk";
import type { ThemeDefinition } from "./theme";
export type SketchPick = {
  kind: "geometry" | "dimension" | "constraint" | "text" | "pattern" | "patternOutput";
  id: string;
};
export type SketchDisplayOptions = {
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
export class SketchDisplay extends T.Group {
  inputs: { element: HTMLElement; position: [number, number, number]; dimension?: string; avoid?: [number, number] }[] = [];
  private labels: T.Sprite[] = [];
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
    const emphasized = (id:string) => selected.has(id) || patternInputs.has(id) || patternOutputs.has(id);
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
      if (patternInputs.has(id)) return theme.colors.highlight;
      if (patternOutputs.has(id)) return theme.colors.sketchPatternOutput;
      if (selected.has(id) || id === hover || textOwners.get(id) === hover && hover !== undefined) {
        return theme.colors.highlight;
      }
      if (lostProjectionEntities.has(id)) return theme.colors.error;
      if (related.geometry.has(id)) return relatedColor;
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
      for (const curve of proxy.curves) {
        if (!patternInputs.has(curve.entity.id) && !patternOutputs.has(curve.entity.id) && (!options.lines || curve.construction && !options.construction || curve.projected && !options.projections)) {
          continue;
        }
        const material = curve.construction ? new T.LineDashedMaterial({ color: color(curve.entity.id, curve.projected), dashSize: 1, gapSize: 0.7, depthTest: false, toneMapped: false }) : new T.LineBasicMaterial({ color: color(curve.entity.id, curve.projected), depthTest: false, toneMapped: false });
        const line = new T.Line(new T.BufferGeometry().setFromPoints(curve.points.map(p => new T.Vector3(...p))), material);
        // Keep native curve picking; both visible widths use CSS pixels on high-DPI screens.
        material.visible = false;
        line.computeLineDistances();
        const owner = textOwners.get(curve.entity.id);
        line.userData.pick = patternOwners.has(curve.entity.id) ? {kind:"patternOutput",id:patternOwners.get(curve.entity.id)!} : owner ? { kind: "text", id: owner } : { kind: "geometry", id: curve.entity.id };
        line.renderOrder = emphasized(curve.entity.id) ? 10.5 : related.geometry.has(curve.entity.id) ? 10.25 : 10;
        this.add(line);
        const segments = curve.points.slice(1).flatMap((p, i) => [...curve.points[i], ...p]);
        const stroke = new LineSegments2(new LineSegmentsGeometry().setPositions(segments), new LineMaterial({
          color: material.color, linewidth: emphasized(curve.entity.id) ? 2 : related.geometry.has(curve.entity.id) ? 1.5 : 1, worldUnits: false, depthTest: false, depthWrite: false, transparent: true,
          toneMapped: false, dashed: curve.construction, dashSize: 1, gapSize: 3,
        }));
        stroke.computeLineDistances();
        stroke.raycast = () => {};
        stroke.userData.pick = line.userData.pick;
        stroke.renderOrder = line.renderOrder;
        this.add(stroke);
      }
    }
    if (options.points || patternInputs.size || patternOutputs.size) {
      const independent = new Set(state.splines.flatMap(s => s.fitPoints.filter(p => p.mode === "independent").map(p => p.point.id)));
      for (const point of proxy.points) {
        if (textOwners.has(point.entity.id)) continue;
        if (!patternInputs.has(point.entity.id) && !patternOutputs.has(point.entity.id) && (!options.points || point.construction && !options.construction || point.projected && !options.projections)) {
          continue;
        }
        const marker = new T.Points(new T.BufferGeometry().setFromPoints([new T.Vector3(...point.position)]), new T.PointsMaterial({ color: color(point.entity.id, point.projected), size: emphasized(point.entity.id) ? 14 : related.geometry.has(point.entity.id) ? 10.5 : 7, map: independent.has(point.entity.id) ? this.squarePointTexture : this.pointTexture, alphaTest: 0.4, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
        marker.userData.pick = patternOwners.has(point.entity.id) ? {kind:"patternOutput",id:patternOwners.get(point.entity.id)!} : { kind: "geometry", id: point.entity.id };
        marker.renderOrder = emphasized(point.entity.id) ? 11.5 : related.geometry.has(point.entity.id) ? 11.25 : 11;
        this.add(marker);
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
        const emphasized = selected.has(dimension.id) || dimension.id === hover || this.inputs.some(input => input.dimension === dimension.id);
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
        for (const arrow of layout.arrows) {
          const head = new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial({ color, side: T.DoubleSide, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
          head.userData.pick = pick; head.renderOrder = 9; this.add(head);
          this.arrows.push({ head, tip: world(arrow.tip), direction: new T.Vector3(...proxy.frame.u).multiplyScalar(arrow.direction[0]).addScaledVector(new T.Vector3(...proxy.frame.v), arrow.direction[1]), normal: new T.Vector3(...proxy.frame.normal) });
        }
        const value = formatDimension(dimension.computed.value);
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
  private constraintTexture(kind: ConstraintKind | "gridPattern" | "circularPattern" | "alongLinePattern", emphasis: string | undefined, theme: ThemeDefinition): T.Texture {
    const palette = [theme.colors.sketchConstraint, theme.colors.constructionEdge, theme.colors.geometryHighlight, theme.colors.highlight, theme.colors.sketchRelated, theme.colors.background].join("|");
    if (palette !== this.iconTheme) {
      for (const texture of this.iconTextures.values()) texture.dispose();
      this.iconTextures.clear(); this.iconTheme = palette;
    }
    const key = `${kind}:${emphasis ?? "normal"}`, cached = this.iconTextures.get(key);
    if (cached) return cached;
    const name = kind.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase());
    const source = constraintIcons[`./icons/sketch-${kind.endsWith("Pattern") ? "" : "constraint-"}${name}.svg`];
    const color = emphasis ?? theme.colors.sketchConstraint;
    const style = `<style>.icon-solid-edge{stroke:${color}}.icon-solid-edge-fill{fill:${color}}.icon-construction{stroke:${emphasis ?? theme.colors.constructionEdge}}.icon-geometry-highlight{stroke:${emphasis ?? theme.colors.geometryHighlight}}</style>`;
    const image = new Image(), texture = new T.Texture(image);
    texture.colorSpace = T.SRGBColorSpace;
    image.onload = () => { texture.needsUpdate = true; this.invalidate(); };
    // Render the original editable SVG at 4× display resolution, including its fill/dash details.
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source.replace("<svg ", '<svg width="72" height="72" ').replace(">", ">" + style));
    this.iconTextures.set(key, texture);
    return texture;
  }
  private label(text: string, position: T.Vector3, pick: SketchPick, color: string, theme: ThemeDefinition) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    ctx.font = `500 22px ${theme.typography.fontFamily}`;
    canvas.width = Math.ceil(ctx.measureText(text).width) + 8;
    canvas.height = 32;
    ctx.font = `500 22px ${theme.typography.fontFamily}`;
    ctx.fillStyle = theme.colors.background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = color;
    ctx.textBaseline = "middle";
    ctx.fillText(text, 4, 16);
    const texture = new T.CanvasTexture(canvas);
    texture.colorSpace = T.SRGBColorSpace;
    const sprite = new T.Sprite(new T.SpriteMaterial({ map: texture, depthTest: false, transparent: true, toneMapped: false }));
    sprite.position.copy(position);
    sprite.userData.anchor = position.clone();
    sprite.userData.pick = pick;
    sprite.userData.width = canvas.width / 2;
    sprite.userData.height = canvas.height / 2;
    sprite.renderOrder = 12;
    this.labels.push(sprite);
    this.add(sprite);
  }
  updateScale(scale: number, camera: T.Camera, width: number, height: number) {
    // Line distances are world-space; keep construction dots in CSS pixels.
    for (const node of this.children) if (node instanceof LineSegments2 && node.material.dashed) {
      node.material.dashScale = 1 / scale;
    }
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
      const p = new T.Vector3(...position).project(camera);
      const w = element.offsetWidth, h = element.offsetHeight;
      let x = Math.max(w / 2 + 4, Math.min(width - w / 2 - 4, (p.x + 1) * width / 2));
      let y = Math.max(h / 2 + 4, Math.min(height - h / 2 - 4, (1 - p.y) * height / 2));
      while (placed.some(r => Math.abs(r.x - x) < (r.w + w) / 2 && Math.abs(r.y - y) < (r.h + h) / 2)) y += h + 4;
      if (avoid && Math.abs(x - avoid[0]) < w / 2 + 8 && Math.abs(y - avoid[1]) < h / 2 + 8) {
        if (avoid[0] + 8 + w <= width - 4) x = avoid[0] + 8 + w / 2;
        else if (avoid[0] - 8 - w >= 4) x = avoid[0] - 8 - w / 2;
        else if (avoid[1] + 8 + h <= height - 4) y = avoid[1] + 8 + h / 2;
        else y = Math.max(h / 2 + 4, avoid[1] - 8 - h / 2);
      }
      element.style.left = x + "px";
      element.style.top = y + "px";
      placed.push({ x, y, w, h });
      if (element instanceof HTMLTextAreaElement && element.isConnected && element.validationMessage &&
          (element === document.activeElement || element.classList.contains("sketch-dimension-input"))) {
        invalid = true;
        const error = this.dimensionError;
        if (error.textContent !== element.validationMessage) error.textContent = element.validationMessage;
        if (error.parentElement !== element.parentElement) element.after(error);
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
  picks(ray: T.Raycaster): SketchPick[] {
    const result: SketchPick[] = [];
    // Match visible stacking: a label drawn over geometry is the first selection.
    const hits = ray.intersectObjects(this.children, false).sort((a, b) =>
      b.object.renderOrder - a.object.renderOrder || a.distance - b.distance);
    for (const hit of hits) {
      const pick = hit.object.userData.pick as SketchPick | undefined;
      if (["constraint", "pattern"].includes(pick?.kind ?? "") && !hit.object.visible) continue;
      if (pick && !result.some(p => p.id === pick.id && p.kind === pick.kind)) {
        result.push(pick);
      }
    }
    return result;
  }
}
