import * as T from "three";
import { dashedLine, updateDashOffsets } from "./dashed-line";
import type { FitDiagnostics, GuidePanel, MeshRegionData, SolidMaterial } from "@pamatcad/sdk";
import { studioMap, shadeSolid } from "./solid-shading";
import type { MoveDisplay } from "./tools/solid-pattern";
import type { jointMarkers } from "./tools/assembly";
import {datumItem, type PartOccurrence} from "./parts";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { clippedConstructionLines, SketchDisplay, type SketchDisplayOptions, type SketchPick } from "./sketch-display";
import type { EdgeRef, FittedPlane, MeshPlaneSamples, ConstructionPlane, ConstructionPoint, ConstructionGeometry, PlaneDisplay, PlaneRef, ConstructionAxis, BodyProxy, SketchProxy, SketchState, PlaneFrame } from "@pamatcad/sdk";
import type { ThemeDefinition } from "./theme";
import { accepts, selectionKey, selectionOwner, type SelectionItem, type SelectionFilter } from "./selection";
import { ToolHandles, type ToolHandle } from "./tool-handles";
import { MeasureOverlay, type MeasureAnnotation, type WorldPoint } from "./measure-overlay";
import { SketchCursor } from "./sketch-cursor";
import { readViewportSettings, type ViewportSettings } from "./settings";
import type { LengthUnit } from "@pamatcad/sdk";
import { formatDimension, unitScale } from "./formula-input";
import resizeGrip from "./icons/handle-plane-resize.svg?raw";
import planePivot from "./icons/handle-sketch-pivot.svg?raw";

export type Point = [number, number];
export type Rectangle = { from: Point; to: Point };
export type Hit = { point: Point | null; item?: SelectionItem; additive: boolean; doubleClick?: boolean; picks: SketchPick[]; client: Point; world?: WorldPoint; meshKey?: string; meshSample?: {proxy: BodyProxy; triangle: number; matrix: T.Matrix4} };
export type ViewState = {
  mode: "orthographic" | "perspective";
  position: [number, number, number];
  target: [number, number, number];
  span: number;
  zoom: number;
  up?: [number, number, number];
};

const iso = new T.Vector3(1, -1, 1);
const worldUp = new T.Vector3(0, 0, 1);
const gizmoSize = 120;
const cubeSize = 1.45;
const xy = new T.Plane(new T.Vector3(0, 0, 1), 0);

function discard(group: T.Object3D) {
  group.traverse((object) => {
    if (object instanceof T.Mesh || object instanceof T.Line || object instanceof T.Points || object instanceof T.Sprite) {
      if (!(object instanceof T.Sprite)) object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => { if ("map" in material) material.map?.dispose(); material.dispose(); });
    }
  });
  group.clear();
}

function styleProfile(profile: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>, theme: ThemeDefinition) {
  const selected = profile.userData.selected || profile.userData.preview;
  const construction = !!profile.userData.plane;
  const region = !!profile.userData.region;
  const emphasized = selected || (construction || region) && profile.userData.hovered;
  profile.material.color.set(construction ? (emphasized ? theme.colors.selection : theme.colors.construction)
    : region && emphasized ? theme.colors.sketchEdge : theme.colors.sketch);
  profile.material.opacity = region && !selected && emphasized ? .25
    : construction ? selected ? .4 : emphasized ? .25 : .55 : emphasized ? theme.opacity.selectedFill : theme.opacity.fill;
  if (profile.userData.fitted) profile.material.opacity = .13;
  const section = profile.userData.object?.contours;
  if (section) profile.material.opacity = emphasized ? .09 : .025;
  if (profile.userData.dimmed) profile.material.opacity *= 0.25;
  const sectionPreview = section && profile.userData.fitted;
  if (sectionPreview) {
    profile.material.opacity = profile.userData.dimmed ? .065 : .16;
    if (!section.length) profile.material.color.set(0xf06452);
  }
  for (const edge of profile.children) {
    if (edge.userData.section && edge instanceof LineSegments2) {
      const preview = profile.userData.fitted;
      edge.material.color.set(preview || emphasized ? theme.colors.highlight : theme.colors.sketchEdge);
      edge.material.linewidth = preview || emphasized ? 3 : 2;
      continue;
    }
    if (section && edge instanceof T.Sprite) edge.visible = !!emphasized && !profile.userData.fitted;
    if (sectionPreview && edge instanceof LineSegments2) {
      edge.visible = true;
      edge.material.linewidth = profile.userData.dimmed ? 1 : 1.8;
      edge.material.color.set(section.length ? theme.colors.constructionEdge : 0xf06452);
      continue;
    }
    if (section && edge instanceof LineSegments2) edge.visible = !!emphasized;
    if (edge instanceof LineSegments2 && region) {
      edge.visible = !!emphasized;
      edge.material.color.set(selected ? theme.colors.highlight : theme.colors.sketchEdge);
      edge.material.linewidth = selected ? 2 : 1.5;
    }
    if(construction && edge instanceof LineSegments2 && !profile.userData.fitted)
      edge.material.linewidth=emphasized?1.65:1;
    if (edge instanceof T.Line || (construction && edge instanceof LineSegments2)) edge.material.color.set(construction
      ? (emphasized ? theme.colors.highlight : theme.colors.constructionEdge)
      : (selected ? theme.colors.highlight : theme.colors.sketchEdge));
    if (edge instanceof T.Sprite) edge.material.color.set(emphasized ? theme.colors.highlight : theme.colors.foreground);
  }
}

function rectangleObject({ from: [x, y], to: [u, v] }: Rectangle, selected: boolean, theme: ThemeDefinition, planeId?: string) {
  const geometry = new T.PlaneGeometry(Math.abs(u - x), Math.abs(v - y));
  const profile = new T.Mesh(
    geometry,
    new T.MeshBasicMaterial({
      transparent: true,
      side: T.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  profile.position.set((x + u) / 2, (y + v) / 2, 0);
  const edges = new T.EdgesGeometry(geometry);
  if (planeId === undefined) profile.add(new T.LineSegments(edges, new T.LineBasicMaterial()));
  else {
    const fitted = planeId.startsWith("fit-preview");
    profile.userData.plane = planeId;
    profile.userData.fitted = fitted;
    profile.userData.dimmed = planeId.startsWith("fit-preview:");
    profile.material.depthTest = !fitted;
    const border = dashedLine(edges.attributes.position.array as Float32Array, {
      dashSize: fitted ? 3 : 2, gapSize: 4, depthTest: !fitted, opacity: profile.userData.dimmed ? .4 : 1,
    });
    border.renderOrder = fitted ? 2 : 1;
    profile.add(border);
    edges.dispose();
  }
  profile.userData.selected = selected;
  styleProfile(profile, theme);
  return profile;
}

// Draw triangle boundaries in the surface pass so they follow the same depth,
// opacity and selection as the fill, without creating selectable CAD edges.
function shadeMeshFacets(material: T.MeshStandardMaterial, ink: T.Color, pixelRatio: T.Uniform<number>) {
  material.onBeforeCompile = shader => {
    shader.uniforms.meshInk = new T.Uniform(ink);
    shader.uniforms.meshPixelRatio = pixelRatio;
    shader.vertexShader = `varying vec3 meshCorner;\n` + shader.vertexShader.replace(
      "#include <project_vertex>",
      `#include <project_vertex>
       meshCorner = vec3(0.0);
       meshCorner[gl_VertexID % 3] = gl_Position.w;`,
    );
    shader.fragmentShader = `
      varying vec3 meshCorner;
      uniform vec3 meshInk;
      uniform float meshPixelRatio;
    ` + shader.fragmentShader.replace("#include <opaque_fragment>", `
      // Undo perspective interpolation to measure distances in screen pixels.
      vec3 bary = meshCorner * gl_FragCoord.w;
      vec3 dx = dFdx(bary), dy = dFdy(bary);
      vec3 slope = sqrt(dx * dx + dy * dy) * meshPixelRatio;
      vec3 distances = bary / max(slope, vec3(1e-8));
      float nearest = min(min(distances.x, distances.y), distances.z);
      // Each slope is the reciprocal altitude. Fade dense or edge-on facets
      // as their projected inradius drops below three CSS pixels.
      float radius = 1.0 / max(slope.x + slope.y + slope.z, 1e-8);
      float coverage = (1.0 - smoothstep(0.0, 0.85, nearest)) * smoothstep(0.65, 3.0, radius);
      float inkStrength = 0.65;
      #if defined(MESH_BASE) && !defined(USE_COLOR)
        // A view-space key keeps facets readable on the unlit side of a mesh.
        float key = max(dot(normal, normalize(vec3(-0.45, 0.55, 0.8))), 0.0);
        outgoingLight = 0.75 * outgoingLight + 0.60 * key * diffuseColor.rgb;
        inkStrength = 0.50;
      #endif
      outgoingLight = mix(outgoingLight, meshInk, inkStrength * coverage);
      #include <opaque_fragment>
    `);
  };
}

export type RegionDisplay = "normal" | "regions" | "surfaces";
const surfaceColors: Record<string, number> = {
  plane: 0x72abe3, cylinder: 0x62c69a, cone: 0xf2ab50, sphere: 0xae91df,
  torus: 0xb797e2, smooth: 0xe59ec4, unknown: 0xeb7269,
};

class SolidDisplay extends T.Mesh<T.BufferGeometry, T.MeshStandardMaterial[]> {
  private readonly meshInk?: T.Color;
  finish?: SolidMaterial;
  private throughEdges = false;
  private replacedByPreview = false;
  private picks: SelectionItem[] = [];
  private edgeHighlight?: LineSegments2;
  private edgeHighlightKey = "";
  private hover?: SelectionItem;
  private edgeHover?: LineSegments2;
  private edgeHoverKey = "";

  constructor(
    readonly proxy: BodyProxy & {sweepFaults?: number[]},
    private preview: boolean,
    private theme: ThemeDefinition,
  ) {
    const isMesh = proxy.meshName !== undefined;
    let geometry = new T.BufferGeometry();
    geometry.setAttribute("position", new T.BufferAttribute(proxy.positions, 3));
    geometry.setIndex(new T.BufferAttribute(proxy.triangles, 1));
    // Only the display needs independent triangle corners. Flat shading
    // computes normals from the surface, so expand positions alone.
    if (isMesh) geometry = geometry.toNonIndexed();
    else geometry.setAttribute("normal", new T.BufferAttribute(proxy.normals, 3));
    geometry.addGroup(0, proxy.triangles.length, 0);
    const material = new (isMesh || preview ? T.MeshStandardMaterial : T.MeshPhysicalMaterial)({
      flatShading: isMesh,
      side: T.DoubleSide,
      roughness: isMesh ? 0.94 : 0.82,
      // Only CAD edges use a separate pass. Biasing the mesh fill lets
      // steep, thin triangles show through adjacent faces at the cut rim.
      polygonOffset: !isMesh,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    const highlighted = material.clone();
    super(geometry, [material, highlighted, material.clone()]);
    if (proxy.kind==="surface") {
      const rims=new Set<number>(), shared=new Set<number>();
      for (const f of proxy.faces) for(const id of f.edgeIds) {
        if(rims.has(id)) shared.add(id);
        rims.add(id);
      }
      this.userData.freeEdges=new Set([...rims].filter(id=>!shared.has(id)));
      const base=this.material[0];
      base.customProgramCacheKey=()=>"surface-sides";
      base.onBeforeCompile=shader=>{
        shader.fragmentShader=shader.fragmentShader.replace("#include <color_fragment>",
          "#include <color_fragment>\nif (!gl_FrontFacing) diffuseColor.rgb *= vec3(1.16,0.72,0.51);");
      };
    }
    if (isMesh) {
      this.meshInk = new T.Color();
      if (!preview) material.defines = { ...material.defines, MESH_BASE: 1 };
      const pixelRatio = new T.Uniform(1);
      this.onBeforeRender = renderer => { pixelRatio.value = renderer.getPixelRatio(); };
      for (const layer of this.material) shadeMeshFacets(layer, this.meshInk, pixelRatio);
    }
    for (const range of proxy.edges) {
      const line = new T.BufferGeometry();
      const begin = range.firstPoint * 3;
      line.setAttribute(
        "position",
        new T.BufferAttribute(proxy.edgePoints.subarray(begin, begin + range.pointCount * 3), 3),
      );
      const stroke = new T.LineBasicMaterial();
      const edge = range.closed ? new T.LineLoop(line, stroke) : new T.Line(line, stroke);
      edge.userData.edge = range.edge;
      this.add(edge);
    }
    this.setTheme(theme);
  }

  private regionDisplay: RegionDisplay = "normal";
  private regionData?: MeshRegionData;

  showRegions(mode: RegionDisplay, regionData: MeshRegionData | undefined) {
    if (!this.meshInk || (mode === this.regionDisplay && regionData === this.regionData)) return;
    this.regionDisplay = mode;
    this.regionData = regionData;
    const base = this.material[0];
    const enabled = !!regionData && mode !== "normal";
    if (enabled && regionData) {
      // Mesh display vertices already have independent triangle corners.
      // Keep triangle indices stable for picking, with one draw for all colors.
      const colors = new Map<number, T.Color>();
      for (const region of regionData.items) {
        const color = mode === "surfaces" ? new T.Color(surfaceColors[region.surface] ?? 0x63c6d3) :
          new T.Color().setHSL((region.id * 0.618034) % 1, 0.58, 0.63, T.SRGBColorSpace);
        colors.set(region.id, color);
      }
      const attribute = this.geometry.getAttribute("color") ??
        new T.BufferAttribute(new Uint8Array(this.proxy.triangles.length * 3), 3, true);
      regionData.triangleRegions.forEach((id, i) => {
        const c = colors.get(id)!;
        for (let j = 0; j < 3; j++) attribute.setXYZ(i * 3 + j, c.r, c.g, c.b);
      });
      attribute.needsUpdate = true;
      this.geometry.setAttribute("color", attribute);
    }
    if (base.vertexColors !== enabled) {
      base.vertexColors = enabled;
      base.needsUpdate = true;
    }
  }

  setTheme(theme: ThemeDefinition) {
    this.theme = theme;
    const surface = this.proxy.kind==="surface" ? theme.colors.sketch : this.meshInk ? theme.colors.meshSurface : this.finish?.appearance.color ?? theme.colors.surface;
    this.meshInk?.set(this.preview ? theme.colors.previewEdge : theme.colors.meshEdge);
    this.material[0].color.set(this.material[0].vertexColors ? 0xffffff : this.preview ? theme.colors.preview : surface);
    const selectedEdge = this.userData.booleanTool ? theme.colors.onAccent :
      this.userData.measureSelection ? theme.colors.measureSelection : theme.colors.highlight;
    const [base, selected, hover] = this.material;
    if (this.userData.sketchContext) base.color.lerp(new T.Color(theme.colors.sketchBackground), 0.8);
    selected.color.set(this.userData.booleanTool ? theme.colors.accent :
      this.userData.measureSelection ? theme.colors.measureSelection : theme.colors.selection);
    if (!this.userData.booleanTool) selected.color.lerp(base.color, 1 - theme.opacity.selectedFill);
    if (this.proxy.sweepFaults?.length) selected.color.set(theme.colors.error);
    hover.color.copy(base.color).lerp(selected.color, 0.5);
    if (this.userData.activePart) base.color.lerp(selected.color, 0.22);
    const opacity = this.userData.trimDiscarded ? 0.15 : this.userData.dimmed ? 0.22 : this.userData.booleanTool ? 0.45 :
      this.userData.fitPreview ? Math.min(0.55, theme.opacity.preview) : this.preview ? theme.opacity.preview : 1;
    for (const material of this.material) {
      material.visible = !this.replacedByPreview;
      material.opacity = opacity;
      if (material.transparent !== (opacity < 1)) material.needsUpdate = true;
      material.transparent = opacity < 1;
      material.depthWrite = opacity === 1;
    }
    for (const edge of this.children) {
      if (!(edge instanceof T.Line)) continue;
      const selected = this.userData.selected || this.picks.some((pick) => pick.kind === "edge" && pick.ref.edgeId === edge.userData.edge.edgeId);
      const hovered = this.hover?.kind === "body" || (this.hover?.kind === "edge" && this.hover.ref.edgeId === edge.userData.edge.edgeId);
      // Retain the thin line for raycasting while the wider stroke handles drawing.
      edge.visible = !this.replacedByPreview && !(selected && this.edgeHighlight?.visible) && !(hovered && this.edgeHover?.visible);
      edge.material.color.set(selected ? selectedEdge : this.preview ? theme.colors.previewEdge : this.userData.freeEdges?.has(edge.userData.edge.edgeId) ? theme.colors.sketchEdge : theme.colors.edge);
      edge.material.opacity = opacity;
      if (edge.material.transparent !== (opacity < 1)) edge.material.needsUpdate = true;
      edge.material.transparent = opacity < 1;
      edge.material.depthWrite = opacity === 1;
    }
    this.edgeHighlight?.material.color.set(selectedEdge);
    this.edgeHover?.material.color.set(this.preview ? theme.colors.previewEdge : theme.colors.edge).lerp(new T.Color(theme.colors.highlight), 0.5);
    for (const stroke of [this.edgeHighlight, this.edgeHover]) if (stroke) {
      stroke.material.depthTest = !this.throughEdges;
      stroke.renderOrder = this.throughEdges ? 5 : 1;
    }
  }

  showOriginal(pickEdges: boolean, replaced: boolean) {
    // Keep consumed Boolean tools visible as selectable outlines during preview.
    this.throughEdges = pickEdges || (replaced && !!this.userData.booleanTool);
    this.replacedByPreview = this.throughEdges && replaced;
    this.setTheme(this.theme);
    return !replaced || this.throughEdges;
  }

  highlight(selection: SelectionItem[], hover?: SelectionItem, painted?: ReadonlySet<number>) {
    this.hover = hover && selectionOwner(hover) === this.proxy.body.id ? hover : undefined;
    this.picks = selection.filter((item) => {
      if (item.kind === "face" && "faceKey" in item.ref) {
        const key = item.ref.faceKey;
        return this.proxy.faces.some(f => f.faceKeys.includes(key));
      }
      return (item.kind === "face" || item.kind === "edge") && item.ref.bodyId === this.proxy.body.id;
    });
    const selectedBody = selection.find(item => item.kind === "body" && item.triangle === undefined && item.region === undefined && item.id === this.proxy.body.id);
    const whole = !!selectedBody;
    this.userData.booleanTool = selectedBody?.kind === "body" && selectedBody.booleanTool;
    this.userData.selected = whole;
    const selected = new Set(this.picks.map(selectionKey));
    this.geometry.clearGroups();
    const polygons = selection.filter(item => item.kind === "body" && item.id === this.proxy.body.id && item.triangle !== undefined);
    const triangleHover = this.hover?.kind === "body" ? this.hover.triangle : undefined;
    const regions = selection.flatMap(p => p.kind === "body" && p.id === this.proxy.body.id && p.region !== undefined ? [p.region] : []);
    const hoveredRegion = this.hover?.kind === "body" ? this.hover.region : undefined;
    if (this.regionData && (regions.length || hoveredRegion !== undefined) && !whole) {
      const chosen = new Set(regions);
      const labels = this.regionData.triangleRegions;
      let start = 0, material = -1;
      for (let i = 0; i < labels.length; i++) {
        const next = painted?.has(i) || chosen.has(labels[i]) ? 1 : labels[i] === hoveredRegion ? 2 : 0;
        if (next === material) continue;
        if (i > start) this.geometry.addGroup(start * 3, (i - start) * 3, material);
        start = i;
        material = next;
      }
      this.geometry.addGroup(start * 3, (labels.length - start) * 3, material);
    } else if (polygons.length || triangleHover !== undefined) {
      const selectedTriangles = new Set(painted);
      for (const item of polygons) if (item.kind === "body") selectedTriangles.add(item.triangle!);
      const indices = new Set(selectedTriangles);
      if (triangleHover !== undefined) indices.add(triangleHover);
      let start = 0;
      for (const index of [...indices].sort((a,b) => a-b)) {
        const offset = index*3;
        if (offset >= this.proxy.triangles.length) continue;
        if (offset > start) this.geometry.addGroup(start,offset-start,0);
        this.geometry.addGroup(offset,3,selectedTriangles.has(index) ? 1 : 2);
        start = offset+3;
      }
      if (start < this.proxy.triangles.length) this.geometry.addGroup(start,this.proxy.triangles.length-start,0);
    } else if (painted?.size) {
      let start = 0;
      for (const index of [...painted].sort((a,b) => a-b)) {
        const offset = index*3;
        if (offset >= this.proxy.triangles.length) continue;
        if (offset > start) this.geometry.addGroup(start,offset-start,0);
        const previous = this.geometry.groups.at(-1);
        if (previous?.materialIndex === 1) previous.count += 3;
        else this.geometry.addGroup(offset,3,1);
        start = offset+3;
      }
      if (start < this.proxy.triangles.length) this.geometry.addGroup(start,this.proxy.triangles.length-start,0);
    } else if (whole || !this.proxy.faces.length) this.geometry.addGroup(0, this.proxy.triangles.length, whole ? 1 : 0);
    else for (const range of this.proxy.faces) {
      const key = selectionKey({ kind: "face", ref: range.face, revision: this.proxy.revision });
      const start = range.firstTriangle * 3, count = range.triangleCount * 3;
      const namedSelected = range.faceKeys.some(k => selected.has("face:" + this.proxy.body.sceneId + ":" + k));
      const failed = "faceId" in range.face && this.proxy.sweepFaults?.includes(range.face.faceId);
      const material = failed || selected.has(key) || namedSelected ? 1 : this.hover &&
        (this.hover.kind === "body" || selectionKey(this.hover) === key) ? 2 : 0;
      const previous = this.geometry.groups.at(-1);
      if (previous?.materialIndex === material && previous.start + previous.count === start) previous.count += count;
      else this.geometry.addGroup(start, count, material);
    }
    const edges = new Set(this.picks.filter((pick) => pick.kind === "edge").map((pick) => pick.ref.edgeId));
    const hoveredEdges = new Set(this.proxy.edges.filter(({ edge }) => !whole && !edges.has(edge.edgeId) &&
      (this.hover?.kind === "body" || (this.hover?.kind === "edge" && this.hover.ref.edgeId === edge.edgeId))).map(({ edge }) => edge.edgeId));
    for (const hovering of [false, true]) {
      const active = hovering ? hoveredEdges : edges;
      const all = !hovering && whole;
      const key = all ? "*" : [...active].sort((a, b) => a - b).join(",");
      let stroke = hovering ? this.edgeHover : this.edgeHighlight;
      if (key && key !== (hovering ? this.edgeHoverKey : this.edgeHighlightKey)) {
        const positions: number[] = [];
        for (const range of this.proxy.edges) {
          if (!all && !active.has(range.edge.edgeId)) continue;
          const segments = range.pointCount - (range.closed ? 0 : 1);
          for (let i = 0; i < segments; i++) {
            const a = (range.firstPoint + i) * 3;
            const b = (range.firstPoint + (i + 1) % range.pointCount) * 3;
            const points = this.proxy.edgePoints;
            positions.push(points[a], points[a + 1], points[a + 2], points[b], points[b + 1], points[b + 2]);
          }
        }
        if (positions.length) {
          if (!stroke) {
            stroke = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({
              linewidth: hovering ? 1.5 : 2, worldUnits: false, depthTest: true, depthWrite: false,
              polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
            }));
            stroke.renderOrder = 1;
            // This stroke only changes display; the original edge proxies handle picking.
            stroke.raycast = () => {};
            this.add(stroke);
            if (hovering) this.edgeHover = stroke; else this.edgeHighlight = stroke;
          }
          const geometry = stroke.geometry;
          let start = geometry.getAttribute("instanceStart") as T.InterleavedBufferAttribute | undefined;
          if (!start || start.count * 6 < positions.length) {
            if (start) geometry.dispose();
            geometry.setPositions(new Float32Array(positions.length));
            start = geometry.getAttribute("instanceStart") as T.InterleavedBufferAttribute;
            start.data.setUsage(T.DynamicDrawUsage);
          }
          start.data.array.set(positions);
          start.data.needsUpdate = true;
          geometry.instanceCount = positions.length / 6;
          geometry.computeBoundingBox();
          geometry.computeBoundingSphere();
        } else if (stroke) stroke.geometry.instanceCount = 0;
        if (hovering) this.edgeHoverKey = key; else this.edgeHighlightKey = key;
      }
      if (stroke) stroke.visible = !!key;
    }
    this.setTheme(this.theme);
  }

}

function cubeFace(label: string, theme: ThemeDefinition, material = new T.MeshLambertMaterial({
  polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
})) {
  const canvas = (material.map?.image as HTMLCanvasElement | undefined) ?? document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const c = canvas.getContext("2d")!;
  c.fillStyle = theme.colors.gizmoFace;
  c.fillRect(0, 0, 128, 128);
  c.fillStyle = theme.colors.foreground;
  c.font = `500 24px ${theme.typography.fontFamily}`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(label, 64, 64);
  material.map ??= new T.CanvasTexture(canvas);
  material.map.colorSpace = T.SRGBColorSpace;
  material.map.needsUpdate = true;
  return material;
}

function cubeAxes(theme: ThemeDefinition) {
  const length = cubeSize * 1.18;
  const axes = new T.AxesHelper(length);
  axes.position.setScalar(-cubeSize / 2);
  // Keep the axis leading to a far corner visible through the cube at lower contrast.
  axes.add(new T.LineSegments(axes.geometry, new T.LineBasicMaterial({
    vertexColors: true, transparent: true, opacity: theme.opacity.occluded, depthFunc: T.GreaterDepth, depthWrite: false,
  })));
  for (let i = 0; i < 3; i++) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const map = new T.CanvasTexture(canvas);
    map.colorSpace = T.SRGBColorSpace;
    const label = new T.Sprite(new T.SpriteMaterial({ map, depthWrite: false }));
    label.userData.axis = i;
    label.position.setComponent(i, length + 0.16);
    label.scale.setScalar(0.36);
    axes.add(label);
  }
  return axes;
}

function styleAxes(axes: T.AxesHelper, theme: ThemeDefinition) {
  const colors = [theme.colors.axisX, theme.colors.axisY, theme.colors.axisZ] as const;
  axes.setColors(...colors);
  for (const child of axes.children) {
    if (child instanceof T.Line) child.material.opacity = theme.opacity.occluded;
    if (!(child instanceof T.Sprite)) continue;
    const map = child.material.map!;
    const canvas = map.image as HTMLCanvasElement;
    const c = canvas.getContext("2d")!;
    const i = child.userData.axis as number;
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.fillStyle = colors[i];
    c.font = `500 60px ${theme.typography.fontFamily}`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("XYZ"[i], 32, 32);
    map.needsUpdate = true;
  }
}

export class Viewport {
  readonly scene = new T.Scene();
  private renderer = new T.WebGLRenderer({ antialias: true });
  private orthographic = new T.OrthographicCamera(-30, 30, 30, -30, 0.01, 100000);
  private perspective = new T.PerspectiveCamera(45, 1, 0.01, 100000);
  private camera: T.OrthographicCamera | T.PerspectiveCamera = this.orthographic;
  private orbit: OrbitControls;
  private grid = new T.Mesh(new T.PlaneGeometry(1, 1), new T.ShaderMaterial({
    uniforms: { spacing: { value: 1 }, extent: { value: 1 }, offset: { value: new T.Vector2() }, ink: { value: new T.Color() }, majorInk: { value: new T.Color() } },
    vertexShader: `varying vec2 gridPoint;
      uniform float extent; uniform vec2 offset;
      void main() {
        gridPoint = position.xy * extent + offset;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `varying vec2 gridPoint;
      uniform float spacing; uniform vec3 ink; uniform vec3 majorInk;
      void main() {
        vec2 coordinate = gridPoint / spacing;
        vec2 distanceToLine = abs(fract(coordinate + 0.5) - 0.5) / max(fwidth(coordinate), vec2(0.00001));
        float alpha = 1.0 - min(min(distanceToLine.x, distanceToLine.y), 1.0);
        float nearest = distanceToLine.x < distanceToLine.y ? coordinate.x : coordinate.y;
        float major = 1.0 - step(0.5, mod(floor(nearest + 0.5), 5.0));
        gl_FragColor = vec4(mix(ink, majorInk, major), alpha);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, side: T.DoubleSide,
  }));
  private viewportSettings = readViewportSettings();
  private gridScale?: HTMLElement;
  private axes = new T.Group();
  private origins = new T.Group();
  private originKey = "";
  pickPartPivot = false;
  private triad: T.AxesHelper;
  private sketches = new T.Group();
  private helices = new T.Group();
  private sketchCurves = new T.Group();
  private construction = new T.Group();
  private constructionPoints = new T.Group();
  private sourcePoints = new T.Group();
  private constructionObjects: {planes:ConstructionPlane[];axes:ConstructionAxis[];points:ConstructionPoint[]} = {planes:[],axes:[],points:[]};
  onPlaneResize?: (plane:PlaneRef,display:PlaneDisplay)=>Promise<void>;
  lengthUnit:LengthUnit="mm";
  private planeControls=document.createElement("div");
  private readonly planeEdges=["minV","maxU","maxV","minU"] as const;
  private planeDrag?: {plane:ConstructionPlane; edge:keyof PlaneDisplay; pointer:number; initial:PlaneDisplay; start:number};
  private hidden = new Set<string>();
  private previewHidden = new Set<string>();
  private measureOverlay: MeasureOverlay;
  private surfaceHit?: WorldPoint;
  private sampleMeshKey?: string;
  private meshSample?: Hit["meshSample"];
  private bodies = new T.Group();
  private camHidden = new Set<string>();
  private camLayer = new T.Group();
  setCam(layer?: T.Group, hidden: string[] = []) {
    discard(this.camLayer);
    if (layer) this.camLayer.add(layer);
    this.camHidden = new Set(hidden);
    this.setVisibility(this.hidden);
  }
  private draft = new T.Group();
  private fitDiagnostics = new T.Group();
  private guidePanels = new T.Group();
  private preview = new T.Group();
  private gizmo = new T.Scene();
  private gizmoCamera = new T.OrthographicCamera(-1.75, 1.75, 1.75, -1.75, 0.1, 20);
  private cube: T.Mesh<T.BoxGeometry, T.MeshLambertMaterial[]>;
  private cubeEdges: LineSegments2;
  private hemisphere = new T.HemisphereLight(undefined, undefined, 2);
  private light = new T.DirectionalLight(undefined, 2.1);
  private cubeLight = new T.DirectionalLight(undefined, 0.8);
  private ambient = new T.AmbientLight(undefined, 2.7);
  private ray = new T.Raycaster();
  private span = 60;
  private down = new T.Vector2();
  private orbitDrag?: { pointer: number; last: T.Vector2; face?: T.Vector3; moved: boolean };
  private sketchMode = false;
  pickVertices = false;
  highlightPickedPoints = false;
  private sketchFrame?: PlaneFrame;
  sectionPickFrame?: PlaneFrame;
  private sketchDisplay = new SketchDisplay(() => this.render());
  private sketchDisplayState?: [SketchState, SketchProxy, Set<string>, SketchDisplayOptions, string?];
  private selection: SelectionItem[] = [];
  private timelineHighlight: SelectionItem[] = [];
  private timelineRevealed = new Set<string>();

  private get displayedSelection() {
    return this.timelineHighlight.length ? [...this.selection, ...this.timelineHighlight] : this.selection;
  }

  private get picksOriginalEdges() {
    return this.filter === "fillet" || this.filter === "chamfer" || this.filter === "surfaceEdges" || this.filter === "sharedEdges";
  }

  private highlightPreview(solid: SolidDisplay) {
    solid.userData.trimDiscarded = this.filter === "trimRegions" &&
      this.selection.some(item => item.kind === "body" && item.id === solid.proxy.body.id);
    const faces = this.filter === "chamfer" || this.filter === "offsetFace" || this.filter === "moveFaces" || this.filter === "shellFaces" ? this.selection.filter(item => item.kind === "face") : [];
    solid.highlight(faces, this.picksOriginalEdges ? undefined : this.hover);
  }

  private isTemporarilyRevealed(id: string) {
    return this.hidden.has(id) && this.timelineRevealed.has(id);
  }

  private referenceVisible(id: string) {
    return !this.hidden.has(id) || this.timelineRevealed.has(id);
  }
  private hover?: SelectionItem;
  private hoverPointer?: PointerEvent;
  pickMeshPivot=false;
  regionDisplay: RegionDisplay = "normal";
  regionPreview?: { id: string; data: MeshRegionData | undefined; pickResult: boolean };
  slotBody?: string;
  paintedTriangles?: ReadonlySet<number>;
  onPaintTriangle?: (index: number) => void;
  private filter: SelectionFilter = "all";
  private handles: ToolHandles;
  private renderPending = false;
  private commandCursor: SketchCursor;

  constructor(
    private host: HTMLElement,
    onClick: (hit: Hit) => void,
    onMove: (point: Point | null) => void,
    private theme: ThemeDefinition,
  ) {
    this.triad = cubeAxes(theme);
    this.cube = new T.Mesh(
      // BoxGeometry's four upright side textures use Y-up. Rotate that frame into CAD's Z-up frame.
      new T.BoxGeometry(cubeSize, cubeSize, cubeSize).rotateX(Math.PI / 2),
      ["RIGHT", "LEFT", "TOP", "BOTTOM", "FRONT", "BACK"].map((label) => cubeFace(label, theme)),
    );
    // Draw shared edges once in screen space, rather than a border on each face texture.
    const edges = new T.EdgesGeometry(this.cube.geometry);
    this.cubeEdges = new LineSegments2(new LineSegmentsGeometry().fromEdgesGeometry(edges), new LineMaterial({
      linewidth: 1, worldUnits: false, depthTest: true, depthWrite: false, transparent: true, toneMapped: false,
    }));
    edges.dispose();
    this.cubeEdges.raycast = () => {};
    this.cubeEdges.renderOrder = 1;
    this.cube.add(this.cubeEdges);
    const canvas = this.renderer.domElement;
    this.gridScale = host.querySelector<HTMLElement>("#grid-scale") ?? undefined;
    host.style.setProperty("--gizmo-size", `${gizmoSize}px`);
    canvas.id = "model-canvas";
    host.prepend(canvas);
    this.planeControls.className="plane-controls";
    this.planeControls.setAttribute("aria-hidden","true");
    host.append(this.planeControls);
    this.measureOverlay = new MeasureOverlay(host);
    this.commandCursor = new SketchCursor(canvas, e => this.inGizmo(e) || !!this.orbitDrag);
    // Moving between displays can change density without resizing the host.
    const updatePixelRatio = () => {
      const ratio = Math.min(devicePixelRatio, 2);
      if (ratio !== this.renderer.getPixelRatio()) {
        this.renderer.setPixelRatio(ratio);
        if (this.sketchDisplayState) this.showSketch(...this.sketchDisplayState);
        else this.render();
      }
      matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", updatePixelRatio, { once: true });
    };
    updatePixelRatio();
    this.renderer.autoClear = false;
    this.orthographic.up.set(0, 0, 1);
    this.perspective.up.copy(this.orthographic.up);
    this.orbit = this.createOrbitControls();
    // Capture both orbit gestures before OrbitControls or geometry editing sees them.
    canvas.addEventListener("pointerdown", e => {
      if (!this.orbit.enabled || this.orbitDrag) return;
      let face: T.Vector3 | undefined;
      if (e.button === 0 && this.inGizmo(e)) {
        const r = canvas.getBoundingClientRect();
        this.gizmoCamera.updateMatrixWorld();
        this.ray.setFromCamera(new T.Vector2(2 * (e.clientX - r.right + gizmoSize) / gizmoSize - 1,
          1 - 2 * (e.clientY - r.top) / gizmoSize), this.gizmoCamera);
        face = this.ray.intersectObject(this.cube)[0]?.face?.normal.clone();
        if (!face) return;
      } else if (e.button !== 1 || !(e.shiftKey || e.ctrlKey || e.metaKey)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      this.orbitDrag = { pointer: e.pointerId, last: new T.Vector2(e.clientX, e.clientY), face, moved: false };
      canvas.setPointerCapture(e.pointerId);
    }, true);
    canvas.addEventListener("pointermove", e => {
      const drag = this.orbitDrag;
      if (!drag || drag.pointer !== e.pointerId) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const dx = e.clientX - drag.last.x, dy = e.clientY - drag.last.y;
      if (!drag.moved && drag.face && Math.hypot(dx, dy) <= 4) return;
      if (!dx && !dy) return;
      drag.moved = true;
      drag.last.set(e.clientX, e.clientY);
      this.rotateView(dx, dy, drag.face ? Math.PI / gizmoSize : 2 * Math.PI / canvas.clientHeight);
    }, true);
    const endOrbit = (e: PointerEvent) => {
      const drag = this.orbitDrag;
      if (!drag || drag.pointer !== e.pointerId) return;
      e.stopImmediatePropagation();
      this.orbitDrag = undefined;
      if (drag.moved) this.orbit = this.createOrbitControls(this.orbit);
      else if (e.type === "pointerup" && drag.face) this.orient(drag.face, this.viewZoom, worldUp);
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    };
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"] as const) canvas.addEventListener(event, endOrbit, true);
    this.handles = new ToolHandles(host, canvas, () => this.camera, (enabled) => { this.orbit.enabled = enabled; }, () => this.render(), theme.colors.handle, theme.colors.handleEdge, theme.colors.background);
    this.scene.add(this.handles.group);
    this.scene.onBeforeRender = (_, __, camera) => {
      const { clientWidth, clientHeight } = this.host;
      updateDashOffsets(this.sketchCurves, camera, clientWidth, clientHeight);
      updateDashOffsets(this.sketchDisplay, camera, clientWidth, clientHeight);
      if (this.handles.group.children.length) updateDashOffsets(this.handles.group, camera, clientWidth, clientHeight);
    };
    this.scene.add(this.camLayer, this.grid, this.axes, this.bodies, this.sketches, this.sketchCurves, this.helices, this.construction, this.constructionPoints, this.sourcePoints, this.draft, this.guidePanels, this.fitDiagnostics, this.preview, this.sketchDisplay);
    this.scene.add(this.origins);
    this.light.position.set(-3, -5, 8);
    this.scene.add(this.hemisphere, this.light);
    this.cubeLight.position.set(-3, 4, 6);
    this.gizmoCamera.add(this.cubeLight);
    this.gizmo.add(this.cube, this.triad, this.gizmoCamera, this.ambient);
    this.setTheme(theme);
    const observer = new ResizeObserver(() => this.resize());
    observer.observe(host);
    this.home();
    const clearHover = () => { this.hoverPointer = undefined; this.setHover(); this.render(); };
    host.addEventListener("pointerdown", e => {
      // The sketch click must resolve the same near-tie as the last hover.
      if (e.button === 0 && (this.align || this.sketchDisplayState && e.target === canvas)) return;
      clearHover();
    }, true);
    host.addEventListener("pointerleave", clearHover);
    canvas.addEventListener("pointerleave", clearHover);
    canvas.addEventListener("pointercancel", clearHover);
    canvas.addEventListener("pointerdown", e=>{
      if(e.button!==0||this.sketchMode||this.filter!=="all")return;
      const hit=this.planeBorder(e);if(!hit)return;
      const start=this.planeCoordinate(e,hit.plane,hit.edge);if(start===undefined)return;
      e.preventDefault();e.stopImmediatePropagation();this.down.set(Infinity,Infinity);
      this.planeDrag={...hit,pointer:e.pointerId,initial:{...hit.plane.display},start};
      this.orbit.enabled=false;canvas.setPointerCapture(e.pointerId);this.render();
    },true);
    canvas.addEventListener("pointermove",e=>{
      const drag=this.planeDrag;
      if(!drag){if(!this.sketchMode&&this.filter==="all")canvas.style.cursor=this.planeBorder(e)?.cursor??"";return;}
      if(drag.pointer!==e.pointerId)return;e.preventDefault();e.stopImmediatePropagation();
      const coordinate=this.planeCoordinate(e,drag.plane,drag.edge);if(coordinate===undefined)return;
      const d={...drag.initial},minimum=drag.edge.startsWith("min"),other=(minimum?"max":"min")+drag.edge.slice(3) as keyof PlaneDisplay;
      const value=drag.initial[drag.edge]+coordinate-drag.start;
      d[drag.edge]=minimum?Math.min(value,d[other]-.001):Math.max(value,d[other]+.001);
      drag.plane.display=d;const objects=this.constructionObjects;this.setConstruction(objects.planes,objects.axes,objects.points);
    },true);
    const finishPlane=(cancelled:boolean)=>{
      const drag=this.planeDrag;if(!drag)return;this.planeDrag=undefined;this.orbit.enabled=true;
      this.render();
      if(canvas.hasPointerCapture(drag.pointer))canvas.releasePointerCapture(drag.pointer);
      const restore=()=>{drag.plane.display=drag.initial;const o=this.constructionObjects;this.setConstruction(o.planes,o.axes,o.points);};
      if(cancelled)restore();else void this.onPlaneResize?.(drag.plane.reference,drag.plane.display).catch(restore);
    };
    for(const type of ["pointerup","pointercancel"] as const)canvas.addEventListener(type,e=>{if(this.planeDrag?.pointer===e.pointerId){e.preventDefault();e.stopImmediatePropagation();finishPlane(type==="pointercancel");}},true);
    window.addEventListener("keydown",e=>{if(e.key==="Escape"&&this.planeDrag){e.preventDefault();e.stopImmediatePropagation();finishPlane(true);}},true);
    let brush: number | undefined;
    const paint = (e: PointerEvent) => {
      if (this.filter !== "paintTriangles" || this.inGizmo(e)) return;
      this.point(e);
      const hit = this.ray.intersectObjects(this.bodies.children.filter(node =>
        node.visible && !node.userData.contextOnly && node instanceof SolidDisplay), false)[0];
      if (hit?.object instanceof SolidDisplay && hit.object.proxy.body.id === this.slotBody && hit.faceIndex != null)
        this.onPaintTriangle?.(hit.faceIndex);
    };
    canvas.addEventListener("pointerdown", e => {
      if (this.filter !== "paintTriangles" || e.button !== 0 || this.inGizmo(e) || !this.orbit.enabled) return;
      this.down.set(Infinity, Infinity);
      brush = e.pointerId;
      canvas.setPointerCapture(brush);
      paint(e);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
      canvas.addEventListener(type, e => { if (brush === e.pointerId) brush = undefined; });
    // Mouse events carry the platform click count. Pointer events report zero.
    let doubleClick = false;
    canvas.addEventListener("mousedown", e => { doubleClick = e.button === 0 && e.detail === 2; });
    canvas.addEventListener("pointerdown", (e) => {
      doubleClick = false;
      if (brush === undefined && e.button === 0) this.down.set(e.clientX, e.clientY);
    });
    canvas.addEventListener("pointerup", (e) => {
      if (e.button !== 0 || this.down.distanceTo(new T.Vector2(e.clientX, e.clientY)) > 4) return;
      const { right, top } = canvas.getBoundingClientRect();
      const x = e.clientX - (right - gizmoSize);
      const y = e.clientY - top;
      if (x >= 0 && x < gizmoSize && y >= 0 && y < gizmoSize) {
        this.ray.setFromCamera(
          new T.Vector2((x / gizmoSize) * 2 - 1, 1 - (y / gizmoSize) * 2),
          this.gizmoCamera,
        );
        const face = this.ray.intersectObject(this.cube)[0]?.face;
        if (face) this.orient(face.normal, this.viewZoom, worldUp);
        return;
      }
      const point = this.point(e);
      if (this.sectionPickFrame) {
        onClick({point,additive:false,picks:[],client:[e.clientX,e.clientY]});
        return;
      }
      const item = this.pick(e);
      if(this.pointedPart) {this.onPickPart?.(this.pointedPart,e.shiftKey);return;}
      if (this.sketchMode || !item || accepts(this.filter, item)) onClick({ point, item, additive: e.shiftKey, doubleClick, picks: this.filter === "measure" || this.filter === "calibration" || this.filter === "meshSamples" || this.filter === "slotSamples" ? [] : this.sketchPicks(e), client: [e.clientX, e.clientY], world: this.surfaceHit, meshKey: this.sampleMeshKey, meshSample: this.meshSample });
    });
    canvas.addEventListener("pointermove", (e) => {
      if (brush === e.pointerId && e.buttons === 1) { paint(e); return; }
      // Navigation must not update a sketch's in-progress drawing parameters.
      if (e.buttons & ~1 || this.inGizmo(e)) { clearHover(); return; }
      onMove(this.point(e));
      if (e.buttons || !this.orbit.enabled) { clearHover(); return; }
      this.hoverPointer = e;
      this.render();
    });
  }

  private planeCoordinate(event:PointerEvent,plane:ConstructionPlane,edge:keyof PlaneDisplay) {
    this.point(event);const f=plane.frame,origin=new T.Vector3(...f.origin),normal=new T.Vector3(...f.normal);
    const point=this.ray.ray.intersectPlane(new T.Plane().setFromNormalAndCoplanarPoint(normal,origin),new T.Vector3());
    return point?.sub(origin).dot(new T.Vector3(...(edge.endsWith("U")?f.u:f.v)));
  }
  // Paint and hit-test the same projected borders. A whole border stays draggable.
  private *planeOutlines(width:number,height:number) {
    if(this.sketchMode || this.filter!=="all" || !this.selection.length)return;
    for(const node of this.construction.children){
      if(!node.visible||node.userData.contextOnly||!this.selection.some(i=>i.kind==="plane"&&i.id===node.userData.plane))continue;
      const plane=node.userData.object as ConstructionPlane,{frame:f,display:d}=plane;
      const origin=new T.Vector3(...f.origin),u=new T.Vector3(...f.u),v=new T.Vector3(...f.v);
      const screen=(x:number,y:number)=>{
        const p=origin.clone().addScaledVector(u,x).addScaledVector(v,y).project(this.camera);
        return new T.Vector2((p.x+1)*width/2,(1-p.y)*height/2);
      };
      const corners=[screen(d.minU,d.minV),screen(d.maxU,d.minV),screen(d.maxU,d.maxV),screen(d.minU,d.maxV)];
      if(corners.every(p=>p.x<0)||corners.every(p=>p.x>width)||corners.every(p=>p.y<0)||corners.every(p=>p.y>height))continue;
      yield {plane,corners,origin:screen(0,0)};
    }
  }
  private planeBorder(event:PointerEvent):{plane:ConstructionPlane;edge:keyof PlaneDisplay;cursor:string}|undefined {
    const bounds=this.renderer.domElement.getBoundingClientRect(),pointer=new T.Vector2(event.clientX-bounds.left,event.clientY-bounds.top);
    let nearest=7,hit:{plane:ConstructionPlane;edge:keyof PlaneDisplay;cursor:string}|undefined;
    for(const {plane,corners} of this.planeOutlines(bounds.width,bounds.height)){
      for(const [i,edge] of this.planeEdges.entries()){
        const start=corners[i],delta=corners[(i+1)%4].clone().sub(start);if(delta.lengthSq()<1)continue;
        const t=T.MathUtils.clamp(pointer.clone().sub(start).dot(delta)/delta.lengthSq(),0,1);
        const distance=pointer.distanceTo(start.clone().addScaledVector(delta,t));
        if(distance>=nearest)continue;
        const cursor=["ns","nesw","ew","nwse"][Math.round(delta.angle()*4/Math.PI)%4]+"-resize";
        nearest=distance;hit={plane,edge,cursor};
      }
    }
    return hit;
  }
  private drawPlaneGrips(width:number,height:number) {
    let count=0;
    for(const {plane,corners,origin} of this.planeOutlines(width,height)){
      let controls=this.planeControls.children[count++] as HTMLElement|undefined;
      if(!controls){
        controls=document.createElement("div");
        for(const edge of this.planeEdges){
          const grip=document.createElement("span");
          grip.className="plane-resize";grip.dataset.border=edge;grip.innerHTML=resizeGrip;
          controls.append(grip);
        }
        const marker=document.createElement("span"),tag=document.createElement("span");
        marker.className="construction-pivot";marker.innerHTML=planePivot;
        tag.className="edge-field plane-size";
        controls.append(marker,tag);
        this.planeControls.append(controls);
      }
      for(const [i,edge] of this.planeEdges.entries()){
        const grip=controls.children[i] as HTMLElement, a=corners[i],b=corners[(i+1)%4];
        const delta=b.clone().sub(a);
        grip.hidden=delta.lengthSq()<1;
        grip.classList.toggle("active",this.planeDrag?.plane===plane&&this.planeDrag.edge===edge);
        grip.style.left=(a.x+b.x)/2+"px";grip.style.top=(a.y+b.y)/2+"px";
        grip.style.transform="translate(-50%,-50%) rotate("+delta.angle()+"rad)";
      }
      const marker=controls.children[4] as HTMLElement,tag=controls.children[5] as HTMLElement;
      marker.style.left=origin.x+"px";marker.style.top=origin.y+"px";
      const {minU,maxU,minV,maxV}=plane.display,scale=unitScale[this.lengthUnit];
      const size=formatDimension((maxU-minU)/scale)+" × "+formatDimension((maxV-minV)/scale)+" "+this.lengthUnit;
      if(tag.textContent!==size)tag.textContent=size;
      const top=corners.reduce((a,b)=>a.y<b.y?a:b);
      tag.style.left=T.MathUtils.clamp(top.x,tag.offsetWidth/2+4,width-tag.offsetWidth/2-4)+"px";
      tag.style.top=Math.max(16,top.y-22)+"px";
    }
    while(this.planeControls.childElementCount>count)this.planeControls.lastElementChild!.remove();
  }
  private inGizmo(e: { clientX: number; clientY: number }) {
    const { right, top } = this.renderer.domElement.getBoundingClientRect();
    return e.clientX >= right - gizmoSize && e.clientX <= right && e.clientY >= top && e.clientY < top + gizmoSize;
  }
  onPickPart?: (path:string,additive:boolean)=>void;
  onPickJoint?: (id:string,drive?:boolean)=>void;
  align?: import("./tools/align").AlignTool | import("./tools/assembly").AssemblyTool;
  private pointedPart?:string;
  private pick(e: PointerEvent): SelectionItem | undefined {
    this.pointedPart=undefined;
    this.surfaceHit = undefined;
    this.sampleMeshKey = undefined;
    this.meshSample = undefined;
    const canvas = this.renderer.domElement;
    const { right, top } = canvas.getBoundingClientRect();
    if (e.clientX >= right - gizmoSize && e.clientY < top + gizmoSize) return;
    this.point(e);
    this.handles.group.updateMatrixWorld(true);
    const overHandle = this.ray.intersectObjects(this.handles.group.children, true).length > 0;
    if (this.sketchDisplayState && e === this.hoverPointer) {
      const hit = overHandle || this.sketchDisplayState[4] !== undefined ? undefined
        : this.sketchDisplay.picks(this.ray, this.pixelLength, canvas.clientWidth, canvas.clientHeight)[0];
      this.sketchDisplay.hoverGeometry(hit, this.theme.colors.highlight);
    }
    if (overHandle) return;
    if(this.origins.children.length && ["align","all","support","points","axis","planes"].includes(this.filter)){
      this.ray.params.Line.threshold = 3 * this.pixelLength;
      const hits=this.ray.intersectObjects(this.origins.children.filter(n=>n.visible),true)
        .map(h=>h.object.userData.item as SelectionItem|undefined)
        .filter((i):i is SelectionItem=>!!i&&accepts(this.filter,i));
      const hit=hits.find(i=>i.kind==="point")??hits.find(i=>i.kind==="axis")??hits[0];
      if(hit)return hit;
    }
    if (this.filter === "paintTriangles") return;
    if (this.filter === "trimRegions") {
      const hit = this.ray.intersectObjects(this.preview.children.filter(node =>
        node.visible && node instanceof SolidDisplay && !node.userData.contextOnly), false)[0];
      if (hit?.object instanceof SolidDisplay) {
        this.surfaceHit = hit.object.worldToLocal(hit.point.clone()).toArray();
        return {kind: "body", id: hit.object.proxy.body.id};
      }
      return;
    }
    if (this.filter === "calibration") {
      if (e.type === "pointerup") {
        const source = this.slotBody && this.previewHidden.has(this.slotBody) ? this.preview : this.bodies;
        const hit = this.ray.intersectObjects(source.children.filter(node =>
          node.visible && node instanceof SolidDisplay && !node.userData.contextOnly && node.proxy.body.id === this.slotBody), false)[0];
        this.surfaceHit = hit?.point.toArray();
      }
      return;
    }
    if (this.filter === "meshSamples" || this.filter === "slotSamples") {
      // Markers stay pickable through the fitted plane, including off-surface samples.
      let nearest = 7;
      let marker: SelectionItem | undefined;
      for (const node of this.constructionPoints.children) {
        const item = node.userData.item as SelectionItem;
        if (!node.visible || node.userData.inactiveSample || !accepts(this.filter, item)) continue;
        const [x, y, w] = this.projectToClient(node.position.toArray());
        const distance = Math.hypot(x - e.clientX, y - e.clientY);
        if (w > 0 && distance < nearest) {
          nearest = distance;
          marker = item;
        }
      }
      if (marker) return marker;
      // The viewport already renders all occurrences in active-part coordinates.
      if (e.type === "pointerup") {
        if (this.filter === "meshSamples") {
          const hit = this.meshHit();
          this.sampleMeshKey = hit?.object.userData.key;
          this.meshSample = hit?.sample;
          this.surfaceHit = hit?.point.toArray();
          return;
        }
        const hit = this.ray.intersectObjects(this.bodies.children.filter(node =>
          node.visible && node instanceof SolidDisplay && !node.userData.contextOnly), false)[0];
        if (hit?.object instanceof SolidDisplay) {
          const id = hit.object.proxy.body.id;
          if (this.slotBody && this.slotBody !== id) return;
          this.surfaceHit = hit.point.toArray();
          return {kind:"body", id};
        }
      }
      return;
    }
    const bodies = this.filter === "offsetFace" || this.filter === "moveFaces"
      ? [...this.bodies.children.filter(body => body.visible), ...this.preview.children.filter(body => body.visible)]
      : this.bodies.children.filter((body) => body.visible ||
      (!["all", "support", "measure", "slotCutoff"].includes(this.filter) && body instanceof SolidDisplay &&
        this.occurrenceVisible(body) && !this.hidden.has(body.proxy.body.id)));
    const tolerance = (4 * this.span) / (this.viewZoom * canvas.clientHeight);
    this.ray.params.Line.threshold = tolerance;
    if(this.pickPartPivot || this.filter==="align"&&this.align?.kind!=="align"){
      // Grab actual vertices in the picked occurrence before reducing edges to midpoints.
      const candidates=bodies.filter((b):b is SolidDisplay=>b instanceof SolidDisplay&&b.proxy.kind==="solid"&&!b.userData.partPath?.includes("|preview/"));
      const nearest=this.ray.intersectObjects(candidates,false)[0]?.distance??Infinity;
      const point=new T.Vector3();
      let best:SelectionItem|undefined,depth=Infinity;
      for(const body of candidates)for(const vertex of body.proxy.vertices){
        point.fromArray(vertex.position).applyMatrix4(body.matrixWorld);
        const distance=this.ray.ray.origin.distanceTo(point);
        if(distance<depth&&distance<=nearest+tolerance*2&&this.ray.ray.distanceToPoint(point)<tolerance*2){
          best={kind:"vertex",ref:vertex.vertex,partPath:body.userData.partPath};
          depth=distance;
        }
      }
      if(best)return this.align?this.align.hover(e,best):best;
    }
    if (this.filter === "align") {
      // Keep the occurrence path alongside the definition-local reference.
      const hits=this.ray.intersectObjects(bodies.filter(b=>b instanceof SolidDisplay&&b.proxy.kind==="solid"&&!b.userData.partPath?.includes("|preview/")),true);
      const nearest=hits[0]?.distance??Infinity;
      const edge=hits.find(h=>h.object instanceof T.Line&&h.object.userData.edge&&h.distance<=nearest+tolerance);
      const hit=edge??hits[0];
      const pick=(item?:SelectionItem)=>this.align?this.align.hover(e,item):item;
      if(hit?.object instanceof T.Line && hit.object.parent instanceof SolidDisplay && hit.object.userData.edge)
        return pick({kind:"edge",ref:hit.object.userData.edge,partPath:hit.object.parent.userData.partPath});
      const sources=[...this.constructionPoints.children,...this.sourcePoints.children,...this.sketchCurves.children,...this.axes.children];
      const source=this.ray.intersectObjects(sources.filter(o=>o.visible&&!o.userData.partPath?.includes("|preview/")),false)
        .find(h=>h.distance<=nearest+tolerance || h.object.userData.overlay);
      if(source){
        const {item,axis,entity,partPath}=source.object.userData;
        if(item)return pick({...item,partPath});
        if(axis)return pick({kind:"axis",ref:axis,partPath});
        if(entity)return pick({kind:"sketchCurve",ref:entity,partPath});
      }
      if(hit?.object instanceof SolidDisplay&&hit.faceIndex!=null){
        const {proxy,userData}=hit.object;
        const triangle=hit.faceIndex,face=proxy.faces.find(f=>triangle>=f.firstTriangle&&triangle<f.firstTriangle+f.triangleCount);
        if(face)return pick({kind:"face",ref:face.face,revision:proxy.revision,partPath:userData.partPath});
      }
      const plane=this.ray.intersectObjects(this.construction.children.filter(p=>p.visible),false)[0]?.object;
      return pick(plane?{kind:"plane",id:plane.userData.plane,partPath:plane.userData.partPath}:undefined);
    }
    if (this.filter === "bendLine") {
      // The sketch may be on either skin, including the hidden side of the sheet.
      const curve = this.ray.intersectObjects(this.sketchCurves.children.filter(n =>
        n.visible && n instanceof T.Line && n.geometry.getAttribute("position").count === 2 &&
        !n.userData.contextOnly && !this.isTemporarilyRevealed(n.userData.sketch)), false)[0];
      if (curve) return {kind:"sketchCurve",ref:curve.object.userData.entity};
      return;
    }
    if(this.filter==="parts" || this.filter==="all" && this.occurrences.length) {
      const candidates = [...bodies, ...this.sketches.children, ...this.sketchCurves.children,
        ...this.helices.children, ...this.axes.children, ...this.construction.children, ...this.constructionPoints.children];
      const hit = this.ray.intersectObjects(candidates.filter(node => node.visible &&
        (this.filter !== "parts" || node.userData.partPath)), false)[0];
      if (this.filter === "parts" || hit?.object.userData.contextOnly && hit.object.userData.partPath) {
        this.pointedPart = hit?.object.userData.partPath;
        return;
      }
    }
    const hits = this.ray.intersectObjects(bodies.filter(body=>!body.userData.contextOnly &&
      (this.filter !== "solidBodies" || body instanceof SolidDisplay && body.proxy.kind === "solid")), ["all","axis","curves","surfaceProfiles","circle","points","measure"].includes(this.filter));
    if (this.picksOriginalEdges) {
      // Pick the original topology even while its replacement preview is displayed.
      // Screen-space distance keeps the target width stable in perspective and orthographic views.
      const bounds = canvas.getBoundingClientRect();
      const pointer = new T.Vector2(e.clientX - bounds.left, e.clientY - bounds.top);
      const candidates: {ref: EdgeRef; pixels: number; depth: number; visible: boolean}[] = [];
      const project = (point: T.Vector3) => {
        const p = point.clone().project(this.camera);
        return new T.Vector2((p.x + 1) * bounds.width / 2, (1 - p.y) * bounds.height / 2);
      };
      const nearestFace = hits[0]?.distance ?? Infinity;
      for (const body of bodies) if (!body.userData.contextOnly && body instanceof SolidDisplay) for (const edge of body.proxy.edges) {
        if (this.filter === "surfaceEdges" && body.proxy.kind !== "surface") continue;
        const points = body.proxy.edgePoints;
        for (let i = 0; i < edge.pointCount - (edge.closed ? 0 : 1); i++) {
          const a = new T.Vector3().fromArray(points, (edge.firstPoint + i) * 3);
          const b = new T.Vector3().fromArray(points, (edge.firstPoint + (i + 1) % edge.pointCount) * 3);
          const pa = project(a), delta = project(b).sub(pa);
          const t = delta.lengthSq() ? T.MathUtils.clamp(pointer.clone().sub(pa).dot(delta) / delta.lengthSq(), 0, 1) : 0;
          const pixels = pointer.distanceTo(pa.addScaledVector(delta, t));
          if (pixels > 6) continue;
          const point = a.lerp(b, t), depth = point.clone().sub(this.ray.ray.origin).dot(this.ray.ray.direction);
          if (depth <= 0) continue;
          candidates.push({ref:edge.edge, pixels, depth, visible:depth <= nearestFace + tolerance * 2});
        }
      }
      candidates.sort((a,b) => Number(b.visible) - Number(a.visible) || a.pixels - b.pixels || a.depth - b.depth);
      if (this.filter === "sharedEdges") {
        for (const {ref} of candidates) {
          const body = bodies.find(b => b instanceof SolidDisplay && b.proxy.body.id === ref.bodyId);
          if (body instanceof SolidDisplay && body.proxy.faces.filter(f => f.edgeIds.includes(ref.edgeId)).length === 2)
            return {kind: "edge", ref};
        }
        return;
      }
      if (candidates.length) return {kind:"edge",ref:candidates[0].ref};
    }
    if(["all","points","measure"].includes(this.filter)) {
      const points=this.ray.intersectObjects([...this.constructionPoints.children,...this.sourcePoints.children].filter(n=>n.visible && (this.pickPartPivot || !n.userData.contextOnly) && !this.isTemporarilyRevealed(selectionOwner(n.userData.item))),false);
      const nearest=hits[0]?.distance??Infinity;
      const point=points.find(p=>p.distance<=nearest+tolerance*2 || this.filter==="points"&&p.object.userData.item.kind==="sketchPoint");
      if(point && this.pickPartPivot)return {...point.object.userData.item,partPath:point.object.userData.partPath};
      if(point)return point.object.userData.item as SelectionItem;
    }
    if(this.pickMeshPivot){
      const hit=hits[0];
      if(hit?.object instanceof SolidDisplay && hit.object.proxy.meshName!==undefined && hit.faceIndex != null){
        const {proxy}=hit.object;
        let best=tolerance, vertexId:number|undefined;
        // Map the displayed triangle back to the original indexed mesh.
        for (let corner = 0; corner < 3; corner++) {
          const i = proxy.triangles[hit.faceIndex * 3 + corner];
          const p=new T.Vector3().fromArray(proxy.positions,i*3).applyMatrix4(hit.object.matrixWorld);
          const distance=this.ray.ray.distanceToPoint(p);
          if(distance<=best){vertexId=i;best=distance;}
        }
        if(vertexId!==undefined)return {kind:"vertex",ref:{sceneId:proxy.body.sceneId,bodyId:proxy.body.id,revision:proxy.revision,vertexId}};
      }
    }
    if (this.pickVertices || this.filter==="points" || this.filter==="measure") {
      const nearestDistance = hits[0]?.distance ?? Infinity;
      for (const body of bodies) if (!body.userData.contextOnly && body instanceof SolidDisplay) for (const vertex of body.proxy.vertices) {
        const position=new T.Vector3(...vertex.position);
        if (this.ray.ray.distanceToPoint(position)<=tolerance && position.distanceTo(this.ray.ray.origin)<=nearestDistance+tolerance*2)
          return {kind:"vertex",ref:vertex.vertex};
      }
    }
    const sketch = ["all", "profiles", "regions", "surfaceProfiles"].includes(this.filter)
      ? this.ray.intersectObjects(this.sketches.children.filter((node) => node.visible && !node.userData.contextOnly && !this.isTemporarilyRevealed(node.userData.sketch)), false)[0] : undefined;
    const nearest = hits[0];
    if (this.filter === "slotCutoff" || this.filter === "planes") {
      const datum = this.ray.intersectObjects(this.construction.children.filter(node =>
        node.visible && !node.userData.contextOnly && node.userData.plane !== undefined), false)[0];
      if (datum && (this.filter === "planes" || !nearest || datum.distance < nearest.distance - tolerance))
        return {kind:"plane", id:datum.object.userData.plane};
      if (this.filter === "planes") return;
      if (nearest?.object instanceof SolidDisplay && nearest.object.proxy.meshName !== undefined && nearest.faceIndex != null)
        return {kind:"body", id:nearest.object.proxy.body.id, triangle:nearest.faceIndex};
    }
    const hit = hits.find((h) => h.object instanceof T.Line && h.distance <= nearest.distance + tolerance) ?? nearest;
    if(this.filter==="curves"||this.filter==="surfaceProfiles"||this.filter==="all"){
      const curve=this.ray.intersectObjects(this.helices.children.filter(h=>h.visible&&!h.userData.preview&&!h.userData.contextOnly),false)[0];
      if(curve&&(!hit||curve.distance<=hit.distance+tolerance||this.filter==="curves"))return curve.object.userData.item;
    }
    const axisHits = ["all", "axis"].includes(this.filter)
      ? this.ray.intersectObjects(this.axes.children.filter(node => node.visible && !node.userData.contextOnly && !this.isTemporarilyRevealed(node.userData.axis.id)), false) : [];
    const axis = axisHits.find(hit => hit.object.userData.overlay) ?? axisHits[0];
    if (axis && this.filter === "axis") return {kind: "axis", ref: axis.object.userData.axis};
    if (["all","axis","curves","surfaceProfiles","circle","points","planarSketches"].includes(this.filter)) {
      const curve = this.ray.intersectObjects(this.sketchCurves.children.filter(n => n.visible && (this.filter !== "planarSketches" || !n.userData.spatial) && !n.userData.contextOnly && !this.isTemporarilyRevealed(n.userData.sketch)), false)[0];
      if (curve && (!hit || curve.distance < hit.distance - tolerance ||
        ((["axis","curves","surfaceProfiles","circle"].includes(this.filter) || !(hit.object instanceof T.Line)) && curve.distance <= hit.distance + tolerance)) &&
        (!sketch || curve.distance <= sketch.distance + tolerance)) return {kind: "sketchCurve", ref: curve.object.userData.entity};
    }
    // A coplanar sketch fill must not steal a visible solid edge or face. The
    // profile field still prefers sketch regions when configuring an extrusion.
    if (sketch && (!hit || sketch.distance < hit.distance - tolerance ||
      (["profiles", "regions", "surfaceProfiles"].includes(this.filter) && sketch.distance <= hit.distance + 1e-6))) {
      return { kind: "region", ref: sketch.object.userData.region };
    }
    if (axis && (axis.object.userData.overlay || (!hit || axis.distance < hit.distance - tolerance)
      && (!sketch || axis.distance < sketch.distance - tolerance))) return {kind: "axis", ref: axis.object.userData.axis};
    if (hit?.object instanceof T.Line && hit.object.parent instanceof SolidDisplay) {
      if (this.filter === "measure") this.surfaceHit = hit.point.toArray();
      return { kind: "edge", ref: hit.object.userData.edge };
    } else if (hit?.object instanceof SolidDisplay && hit.faceIndex != null) {
      if (this.filter === "meshRegions" || (this.filter === "all" && this.regionDisplay !== "normal" && hit.object.proxy.regions)) {
        const { id } = hit.object.proxy.body;
        if (hit.object.proxy.meshName === undefined) return;
        const preview = this.regionPreview;
        const source = preview?.id === id && preview.pickResult ? preview.data : hit.object.proxy.regions;
        return {kind:"body", id, region:source?.triangleRegions[hit.faceIndex]};
      }
      if (this.filter === "bodies" || this.filter === "solidBodies" || (this.filter==="all" && hit.object.proxy.meshName!==undefined)) return { kind: "body", id: hit.object.proxy.body.id };
      if (this.filter === "slotWalls" && this.slotBody !== hit.object.proxy.body.id) return;
      if (this.filter === "shellFaces" && this.selection.find(item => item.kind === "body")?.id !== hit.object.proxy.body.id) return;
      const triangle = hit.faceIndex;
      const range = hit.object.proxy.faces.find((f) => triangle >= f.firstTriangle && triangle < f.firstTriangle + f.triangleCount);
      if (range && (this.filter === "offsetFace" || this.filter === "moveFaces") && hit.object.parent === this.preview) {
        for (const original of this.bodies.children) {
          if (!(original instanceof SolidDisplay) || original.userData.contextOnly) continue;
          if (this.filter === "offsetFace" && original.proxy.body.id !== hit.object.proxy.body.id) continue;
          const input = original.proxy.faces.find(face => "faceKey" in face.face && range.faceKeys.includes(face.face.faceKey));
          if (input) return { kind:"face", ref:input.face, revision:original.proxy.revision };
        }
        return;
      }
      if (range) {
        if (this.filter === "measure" || this.filter === "faces") this.surfaceHit = hit.point.toArray();
        return { kind: "face", ref: range.face, revision: hit.object.proxy.revision };
      }
    } else {
      const plane = ["all", "support", "splitCutters"].includes(this.filter) ? this.ray.intersectObjects(this.construction.children.filter((node) => node.visible && !node.userData.contextOnly && !this.isTemporarilyRevealed(node.userData.plane)), false)[0] : undefined;
      if (plane) return { kind: "plane", id: plane.object.userData.plane };
    }
  }

  private setHover(item?: SelectionItem) {
    if (!this.hoverPointer) this.sketchDisplay.hoverGeometry(undefined, this.theme.colors.highlight);
    if (item && (!accepts(this.filter, item) || !["face", "edge", "body", "plane", "axis", "sketchCurve", "region", "point", "sketchPoint", "vertex"].includes(item.kind))) item = undefined;
    if (this.hover?.partPath===item?.partPath && (this.hover && selectionKey(this.hover)) === (item && selectionKey(item))) return;
    const previous = this.hover;
    this.hover = item;
    this.highlightAxes();
    this.updatePointStyles();
    for (const profile of this.sketches.children) if (profile instanceof T.Mesh) {
      profile.userData.hovered = item?.kind === "region" && selectionKey(item) === selectionKey({kind: "region", ref: profile.userData.region});
      styleProfile(profile, this.theme);
    }
    this.highlightSketchCurves();
    const selection = this.displayedSelection;
    for (const solid of [...this.bodies.children, ...this.preview.children]) if (solid instanceof SolidDisplay &&
      ((previous && selectionOwner(previous) === solid.proxy.body.id) || (item && selectionOwner(item) === solid.proxy.body.id))) {
      if (solid.parent === this.bodies) this.highlightBody(solid,selection,item);
      else this.highlightPreview(solid);
    }
    for (const plane of this.construction.children) if (plane instanceof T.Mesh) {
      plane.userData.hovered = item?.kind === "plane" && item.id === plane.userData.plane;
      styleProfile(plane, this.theme);
    }
  }

  private highlightAxes() {
    const selection = this.displayedSelection;
    for (const node of this.axes.children) if (node instanceof T.Line) {
      const id = node.userData.axis.id;
      const display = this.sketchDisplayState, pattern = display?.[0].patterns.find(p => p.id === display[3].patternHighlight);
      const directions = display?.[3].patternDirections ?? (pattern?.parameters.type === "grid" ? pattern.parameters.directions : []);
      const input = directions.some(d => d.axis?.id === id);
      const selected = this.partSelected(node) || input || id==="construction-preview" || selection.some(item => item.kind === "axis" && item.ref.id === id);
      node.visible = this.occurrenceVisible(node) && (input || this.referenceVisible(id));
      const hovered = this.hover?.kind === "axis" && this.hover.ref.id === id;
      const color = selected ? this.theme.colors.highlight : this.theme.colors[node.userData.color as keyof ThemeDefinition["colors"]];
      node.material.color.set(color);
      for (const child of node.children) {
        if (child instanceof LineSegments2) { child.material.color.set(color); child.material.linewidth = selected ? 2.5 : hovered ? 2 : 1.5; }
        if (child instanceof T.Sprite) child.material.color.set(color);
      }
    }
  }

  private highlightSketchCurves() {
    const selection = this.displayedSelection;
    for (const line of this.sketchCurves.children) if (line instanceof T.Line) {
      const key = selectionKey({kind: "sketchCurve", ref: line.userData.entity});
      const selected = this.partSelected(line) || selection.some(item => selectionKey(item) === key || item.kind === "sketch" && item.id === line.userData.sketch);
      const hovered = this.hover && selectionKey(this.hover) === key;
      const material = line.material as T.LineBasicMaterial;
      let stroke = line.children.find(child => child instanceof LineSegments2) as LineSegments2 | undefined;
      const construction = material instanceof T.LineDashedMaterial;
      const bendLine = this.filter === "bendLine" && line.geometry.getAttribute("position").count === 2;
      if ((construction || selected || hovered || bendLine) && !stroke) {
        const points = line.geometry.getAttribute("position"), positions: number[] = [];
        for (let i = 1; i < points.count; i++) positions.push(points.getX(i-1), points.getY(i-1), points.getZ(i-1), points.getX(i), points.getY(i), points.getZ(i));
        if (positions.length) {
          const options = {
            linewidth: 2, worldUnits: false, depthTest: true, depthWrite: false,
            polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
          };
          stroke = construction ? dashedLine(positions, options)
            : new LineSegments2(new LineSegmentsGeometry().setPositions(positions), new LineMaterial(options));
          stroke.renderOrder = 1;
          stroke.raycast = () => {};
          line.add(stroke);
        }
      }
      material.color.set(this.theme.colors.sketchEdge);
      if (stroke) {
        stroke.visible = construction || bendLine || !!(selected || hovered);
        stroke.material.depthTest = !bendLine;
        stroke.renderOrder = bendLine ? 5 : 1;
        if (construction) stroke.material.linewidth = selected || hovered ? 2 : 1;
        stroke.material.color.copy(material.color).lerp(new T.Color(this.theme.colors.highlight), selected ? 1 : hovered ? .5 : 0);
      }
      // The original line stays pickable; only its thin rendering is replaced.
      material.visible = !stroke?.visible;
    }
  }

  setTheme(theme: ThemeDefinition) {
    this.theme = theme;
    if (this.sketchDisplayState) { const [state, proxy, selected, options, hover] = this.sketchDisplayState; this.sketchDisplay.set(state, proxy, selected, options, theme, hover); }
    this.commandCursor.setTheme();
    this.handles.color = theme.colors.handle;
    this.handles.edgeColor = theme.colors.handleEdge;
    this.handles.background = theme.colors.background;
    for (const curve of this.helices.children)
      if (curve.userData.preview && curve instanceof LineSegments2) curve.material.color.set(theme.colors.highlight);
    this.hemisphere.color.set(theme.colors.light);
    this.hemisphere.groundColor.set(theme.colors.groundLight);
    for (const light of [this.light, this.cubeLight, this.ambient]) light.color.set(theme.colors.light);
    styleAxes(this.triad, theme);
    this.cubeEdges.material.color.set(theme.colors.gizmoEdge);
    ["RIGHT", "LEFT", "TOP", "BOTTOM", "FRONT", "BACK"].forEach((label, i) => {
      cubeFace(label, theme, this.cube.material[i]);
    });
    this.grid.material.uniforms.ink.value.set(theme.colors.grid);
    this.grid.material.uniforms.majorInk.value.set(theme.colors.gridMajor);
    for (const group of [this.sketches, this.draft, this.construction]) {
      for (const profile of group.children) {
        if (profile instanceof T.Mesh) styleProfile(profile, theme);
      }
    }
    for (const panel of this.guidePanels.children) if (panel instanceof T.Mesh) {
      panel.material.color.set(theme.colors.preview);
      panel.material.opacity = Math.min(.55,theme.opacity.preview)*(panel.userData.dimmed ? .25 : 1);
    }
    for (const group of [this.bodies, this.preview]) {
      for (const solid of group.children) {
        if (solid instanceof SolidDisplay) solid.setTheme(theme);
      }
    }
    this.setSelection(this.selection);
  }

  sketchPicks(e: {clientX: number; clientY: number}, includeCovered = false): SketchPick[] {
    if (this.orbitDrag || this.inGizmo(e)) return [];
    this.point(e);
    // Selection may rebuild icons between the two clicks, before the next frame.
    this.sketchDisplay.updateScale(this.pixelLength, this.camera, this.host.clientWidth, this.host.clientHeight);
    return this.sketchDisplay.picks(this.ray, this.pixelLength, this.host.clientWidth, this.host.clientHeight, includeCovered);
  }

  get pixelLength() { return this.span / this.viewZoom / Math.max(1, this.host.clientHeight); }
  get gridSpacing() {
    const base = this.viewportSettings.gridBase === "imperial" ? 25.4 : 1;
    let visibleSize = this.pixelLength * this.host.clientWidth;
    const frame = this.sketchMode ? this.sketchFrame : undefined;
    const origin = new T.Vector3(...(frame?.origin ?? [0, 0, 0]));
    const u = new T.Vector3(...(frame?.u ?? [1, 0, 0]));
    const v = new T.Vector3(...(frame?.v ?? [0, 1, 0]));
    const plane = new T.Plane().setFromNormalAndCoplanarPoint(new T.Vector3().crossVectors(u, v).normalize(), origin);
    const ray = new T.Raycaster();
    this.camera.updateMatrixWorld();
    ray.setFromCamera(new T.Vector2(-1, 0), this.camera);
    const left = ray.ray.intersectPlane(plane, new T.Vector3());
    ray.setFromCamera(new T.Vector2(1, 0), this.camera);
    const right = ray.ray.intersectPlane(plane, new T.Vector3());
    if (left && right) {
      const direction = right.sub(left);
      visibleSize = Math.abs(direction.dot(u)) + Math.abs(direction.dot(v));
    }
    const target = Math.max(visibleSize / (11 * base), 1e-12);
    const power = 10 ** Math.floor(Math.log10(target));
    const choices = [1, 2, 5, 10].map(value => value * power);
    return base * choices.reduce((best, value) =>
      Math.abs(Math.log(value / target)) < Math.abs(Math.log(best / target)) ? value : best);
  }

  setViewportSettings(settings: ViewportSettings) {
    this.viewportSettings = settings;
    this.resize();
  }

  private updateViewLimits() {
    const aspect = this.host.clientWidth / Math.max(1, this.host.clientHeight);
    const maxHeight = this.viewportSettings.size / Math.max(1, aspect);
    this.orbit.minZoom = this.span / maxHeight;
    this.orbit.maxZoom = Math.max(200, this.orbit.minZoom);
    this.orbit.minDistance = this.camera === this.perspective ? this.perspectiveHomeDistance / this.orbit.maxZoom : 0;
    this.orbit.maxDistance = this.camera === this.perspective ? this.perspectiveHomeDistance / this.orbit.minZoom : Infinity;
    this.orthographic.far = Math.max(100000, this.viewportSettings.size * 10);
    this.perspective.far = Math.max(100000, this.viewportSettings.size * 10);
    if (this.camera === this.orthographic) {
      const direction = this.camera.position.clone().sub(this.orbit.target).normalize();
      this.camera.position.copy(this.orbit.target).addScaledVector(direction, Math.max(100, this.viewportSettings.size * 2));
      this.orthographic.zoom = Math.max(this.orthographic.zoom, this.orbit.minZoom);
    }
    this.perspective.updateProjectionMatrix();
    this.orthographic.updateProjectionMatrix();
    this.orbit.update();
  }

  point(e: {clientX: number; clientY: number}): Point | null {
    if (this.orbitDrag || this.inGizmo(e)) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    this.camera.updateMatrixWorld();
    this.ray.setFromCamera(
      new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2),
      this.camera,
    );
    const frame = this.sketchMode ? this.sketchFrame : this.sectionPickFrame;
    const plane = frame ? new T.Plane().setFromNormalAndCoplanarPoint(new T.Vector3(...frame.normal), new T.Vector3(...frame.origin)) : xy;
    if (this.sectionPickFrame && Math.abs(plane.normal.dot(this.ray.ray.direction)) < 1e-6) return null;
    const p = this.ray.ray.intersectPlane(plane, new T.Vector3());
    if (!p) return null;
    if (!frame) return [p.x, p.y];
    p.sub(new T.Vector3(...frame.origin));
    return [p.dot(new T.Vector3(...frame.u)), p.dot(new T.Vector3(...frame.v))];
  }

  private resize() {
    const w = this.host.clientWidth,
      h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.orthographic.top = this.span / 2;
    this.orthographic.bottom = -this.orthographic.top;
    this.orthographic.right = (this.span * w) / h / 2;
    this.orthographic.left = -this.orthographic.right;
    this.orthographic.updateProjectionMatrix();
    this.perspective.aspect = w / h;
    this.perspective.updateProjectionMatrix();
    this.updateViewLimits();
    this.render();
  }

  // Distance at which the perspective frustum is one home-view span tall at the orbit target.
  private get perspectiveHomeDistance() {
    return this.span / (2 * Math.tan(T.MathUtils.degToRad(this.perspective.fov / 2)));
  }

  private get viewZoom() {
    return this.camera === this.orthographic
      ? this.orthographic.zoom
      : this.perspectiveHomeDistance / this.orbit.getDistance();
  }

  private rotateView(dx: number, dy: number, sensitivity: number) {
    // Post-multiply in camera coordinates so dragging follows the screen even upside down.
    const axis = new T.Vector3(-dy, -dx, 0);
    const angle = axis.length() * sensitivity;
    const distance = this.orbit.getDistance();
    this.camera.quaternion.multiply(new T.Quaternion().setFromAxisAngle(axis.normalize(), angle)).normalize();
    this.camera.position.set(0, 0, distance).applyQuaternion(this.camera.quaternion).add(this.orbit.target);
    this.camera.up.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
    this.render();
  }

  private createOrbitControls(previous?: OrbitControls) {
    // OrbitControls caches camera.up at construction. Recreate it when that axis changes.
    previous?.dispose();
    const position = this.camera.position.clone(), quaternion = this.camera.quaternion.clone();
    const orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.camera.position.copy(position);
    this.camera.quaternion.copy(quaternion);
    this.camera.updateMatrixWorld();
    orbit.mouseButtons = { LEFT: null, MIDDLE: T.MOUSE.PAN, RIGHT: null };
    orbit.minZoom = previous?.minZoom ?? 0.02;
    orbit.maxZoom = previous?.maxZoom ?? 200;
    if (previous) {
      orbit.target.copy(previous.target);
      orbit.enabled = previous.enabled;
      orbit.enableRotate = previous.enableRotate;
      orbit.minDistance = previous.minDistance;
      orbit.maxDistance = previous.maxDistance;
    }
    orbit.addEventListener("change", () => this.render());
    orbit.addEventListener("start", () => { this.hoverPointer = undefined; this.setHover(); this.render(); });
    return orbit;
  }

  setCameraMode(mode: "orthographic" | "perspective") {
    const next = mode === "orthographic" ? this.orthographic : this.perspective;
    if (this.camera === next) return;
    const direction = this.camera.position.clone().sub(this.orbit.target);
    const zoom = this.viewZoom;
    next.up.copy(this.camera.up);
    this.camera = next;
    this.orbit.object = next;
    this.updateViewLimits();
    this.orient(direction, zoom);
  }

  private orient(direction: T.Vector3, zoom = this.viewZoom, up = this.camera.up) {
    const normal = direction.clone().normalize();
    // Top and Bottom have exact normals and opposite screen-up directions.
    if (Math.abs(normal.dot(up)) > 1 - 1e-12) {
      up = Math.abs(normal.y) > 0.9 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, normal.z < 0 ? -1 : 1, 0);
    }
    if (!this.camera.up.equals(up)) {
      this.camera.up.copy(up);
      this.orbit = this.createOrbitControls(this.orbit);
    }
    let distance = this.perspectiveHomeDistance / zoom;
    if (this.camera === this.orthographic) {
      distance = Math.max(100, this.viewportSettings.size * 2);
      this.orthographic.zoom = zoom;
      this.orthographic.updateProjectionMatrix();
    }
    this.camera.position.copy(this.orbit.target).addScaledVector(normal, distance);
    this.camera.lookAt(this.orbit.target);
    this.orbit.update();
    this.render();
  }

  home(keepDirection = false) {
    const direction = keepDirection ? this.camera.position.clone().sub(this.orbit.target) : undefined;
    const bounds = new T.Box3();
    for (const group of [this.sketches, this.sketchCurves, this.bodies, this.preview]) {
      for (const child of group.children) if (child.visible) bounds.expandByObject(child);
    }
    this.orbit.target.set(0, 0, 0);
    this.span = 60;
    if (!bounds.isEmpty()) {
      bounds.getCenter(this.orbit.target);
      const aspect = this.host.clientWidth / Math.max(1, this.host.clientHeight);
      this.span = Math.max(12, (bounds.getSize(new T.Vector3()).length() * 1.4) / Math.min(1, aspect));
    }
    this.orbit.minDistance = this.camera === this.perspective ? this.perspectiveHomeDistance / this.orbit.maxZoom : 0;
    this.orbit.maxDistance = this.camera === this.perspective ? this.perspectiveHomeDistance / this.orbit.minZoom : Infinity;
    this.orient(direction ?? (this.sketchMode ? worldUp : iso), 1, keepDirection ? this.camera.up : worldUp);
    this.resize();
  }

  frameObject(id: string) {
    const origin=this.origins.children.find(node=>node.userData.id===id);
    if(origin){
      const target=new T.Vector3().setFromMatrixPosition(origin.matrix);
      this.camera.position.sub(this.orbit.target).add(target);
      this.orbit.target.copy(target);
      this.orbit.update();
      this.render();
      return;
    }
    const bounds = new T.Box3();
    const nodes = [...this.bodies.children, ...this.sketches.children, ...this.sketchCurves.children,
      ...this.helices.children, ...this.axes.children, ...this.construction.children, ...this.constructionPoints.children];
    for (const node of nodes) {
      const item = node.userData.item as SelectionItem | undefined;
      if (!(node instanceof SolidDisplay && node.proxy.body.id === id) && node.userData.sketch !== id &&
          node.userData.region?.id !== id && node.userData.axis?.id !== id && node.userData.plane !== id &&
          !(item && selectionOwner(item) === id)) continue;
      if (node instanceof T.Mesh || node instanceof T.Line) {
        node.geometry.computeBoundingBox();
        if (node.geometry.boundingBox) { node.updateWorldMatrix(true, false); bounds.union(node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld)); }
      } else bounds.expandByObject(node);
    }
    if (bounds.isEmpty()) return;
    const direction = this.camera.position.clone().sub(this.orbit.target);
    bounds.getCenter(this.orbit.target);
    const aspect = this.host.clientWidth / Math.max(1, this.host.clientHeight);
    this.span = Math.max(12, bounds.getSize(new T.Vector3()).length() * 1.4 / Math.min(1, aspect));
    this.updateViewLimits();
    this.orient(direction, 1);
    this.resize();
  }

  sketching(enabled: boolean) {
    if (this.sketchMode !== enabled) {
      this.sketchMode = enabled;
      for (const solid of this.bodies.children) if (solid instanceof SolidDisplay) {
        solid.userData.sketchContext = enabled;
        solid.setTheme(this.theme);
      }
    }
    this.orbit.enableRotate = true;
    if (!enabled) { this.sketchFrame = undefined; this.sketchDisplay.clearDisplay(); this.sketchDisplayState = undefined; }
    if (!enabled) { this.commandCursor.set(); this.setVisibility(this.hidden); this.highlightAxes(); }
  }
  setSketchCursor(symbol?: string, drawing = false) { this.commandCursor.set(symbol, drawing); }
  setSketchFrame(frame: PlaneFrame) { this.sketchFrame = frame; }
  setSketchInputs(inputs: SketchDisplay["inputs"] = []) {
    this.sketchDisplay.inputs = inputs;
    this.render();
  }
  alignSketch(fit?: SketchProxy, view = this.captureView()) {
    if (!this.sketchFrame) return;
    const normal = new T.Vector3(...this.sketchFrame.normal).normalize();
    // Perspective rays meet at the eye. Orthographic rays are parallel, even for offset planes.
    const from = view.mode === "perspective" ? this.sketchFrame.origin : view.target;
    const towardCamera = new T.Vector3(...view.position).sub(new T.Vector3(...from)).normalize();
    if (towardCamera.dot(normal) < -1e-12) normal.negate();
    const up = new T.Vector3(0, 0, 1).addScaledVector(normal, -normal.z);
    if (up.lengthSq() < 1e-12) up.set(0, 1, 0).addScaledVector(normal, -normal.y);
    up.normalize();
    this.orbit.target.fromArray(this.sketchFrame.origin);
    if (fit) {
      const bounds = new T.Box3();
      for (const curve of fit.curves) for (const point of curve.points) bounds.expandByPoint(new T.Vector3(...point));
      for (const point of fit.points) if (point.entity.id !== "origin") bounds.expandByPoint(new T.Vector3(...point.position));
      if (!bounds.isEmpty()) {
        bounds.getCenter(this.orbit.target);
        const aspect = this.host.clientWidth / Math.max(1, this.host.clientHeight);
        this.span = Math.max(12, bounds.getSize(new T.Vector3()).length() * 1.25 / Math.min(1, aspect));
        this.orbit.minDistance = this.camera === this.perspective ? this.perspectiveHomeDistance / this.orbit.maxZoom : 0;
        this.orbit.maxDistance = this.camera === this.perspective ? this.perspectiveHomeDistance / this.orbit.minZoom : Infinity;
        this.camera.zoom = 1;
        this.camera.updateProjectionMatrix();
        this.orient(normal, 1, up);
        this.resize();
        return;
      }
    }
    this.orient(normal, this.viewZoom, up);
  }
  showSketch(state: SketchState, proxy: SketchProxy, selected: Set<string>, options: SketchDisplayOptions, hover?: string) {
    this.sketchDisplayState = [state, proxy, selected, options, hover];
    this.setVisibility(this.hidden);
    this.sketchDisplay.set(state, proxy, selected, options, this.theme, hover);
    this.highlightAxes();
    this.setSketchFrame(proxy.frame);
    this.render();
  }
  captureView(): ViewState {
    return { mode: this.camera === this.orthographic ? "orthographic" : "perspective",
      position: this.camera.position.toArray(), target: this.orbit.target.toArray(),
      span: this.span, zoom: this.camera.zoom, up: this.camera.up.toArray() };
  }
  restoreView(view: ViewState) {
    const previousUp = this.camera.up.clone();
    this.camera = view.mode === "orthographic" ? this.orthographic : this.perspective;
    this.orbit.object = this.camera;
    this.span = view.span;
    const up = new T.Vector3(...(view.up ?? [0, 0, 1]));
    this.camera.up.copy(up);
    if (!previousUp.equals(up)) this.orbit = this.createOrbitControls(this.orbit);
    this.camera.position.fromArray(view.position);
    this.camera.zoom = view.zoom;
    this.orbit.target.fromArray(view.target);
    this.orbit.minDistance = this.camera === this.perspective ? this.perspectiveHomeDistance / this.orbit.maxZoom : 0;
    this.orbit.maxDistance = this.camera === this.perspective ? this.perspectiveHomeDistance / this.orbit.minZoom : Infinity;
    this.orbit.update();
    this.resize();
  }
  setVisibility(hidden: Set<string>) {
    this.hidden = new Set(hidden);
    this.updatePointStyles();
    this.updateReferenceVisibility();
    for (const node of this.axes.children) node.visible = this.occurrenceVisible(node) && this.referenceVisible(node.userData.axis.id);
    for (const node of this.bodies.children) {
      if (node instanceof SolidDisplay) {
        const original = node.showOriginal(this.picksOriginalEdges || this.filter === "sheetFaces", this.previewHidden.has(node.proxy.body.id));
        node.visible = original && !this.camHidden.has(node.proxy.body.id) && this.occurrenceVisible(node) && !this.hidden.has(node.proxy.body.id);
      }
    }
    for (const node of this.preview.children) {
      if (node instanceof SolidDisplay) node.visible = this.occurrenceVisible(node) && !hidden.has(node.proxy.body.id);
    }
    this.render();
  }

  private updateReferenceVisibility() {
    for(const node of this.origins.children)node.visible=this.occurrenceVisible(node);
    for(const node of this.helices.children)if(!node.userData.preview)node.visible=this.occurrenceVisible(node)&&this.referenceVisible(node.userData.item.id);
    for (const node of this.sketches.children) node.visible = this.occurrenceVisible(node) && this.referenceVisible(node.userData.sketch);
    for (const node of this.sketchCurves.children) node.visible = this.occurrenceVisible(node) && this.referenceVisible(node.userData.sketch) && node.userData.sketch !== this.sketchDisplayState?.[1].sketch.id;
    for (const node of this.construction.children) node.visible = this.occurrenceVisible(node) && (this.filter === "planes" || this.filter === "slotCutoff" || this.referenceVisible(node.userData.plane) || (["slotSamples", "slotWalls", "paintTriangles"].includes(this.filter) && this.selection.some(item => item.kind === "plane" && item.id === node.userData.plane)));
  }
  setThreadAnnotations(items: import("@pamatcad/sdk").ThreadAnnotation[]) {
    for (const solid of this.bodies.children) {
      if (!(solid instanceof SolidDisplay)) continue;
      const old = solid.getObjectByName("thread-annotations");
      if (old) { discard(old); old.removeFromParent(); }
      for (const thread of items) {
        if (thread.bodyId !== solid.proxy.body.id) continue;
        const group = solid.getObjectByName("thread-annotations") ?? new T.Group();
        group.name = "thread-annotations";
        if (!group.parent) solid.add(group);
        const {origin, normal, u, v} = thread.frame;
        const steps = Math.max(12, Math.ceil(Math.abs(thread.length / thread.lead) * 96));
        for (let start = 0; start < thread.starts; start++) {
          const points = [];
          for (let i = 0; i <= steps; i++) {
            const distance = thread.length * i / steps;
            const z = thread.start + distance;
            const a = thread.phase + 2 * Math.PI * (distance / thread.lead + start / thread.starts);
            const radius = thread.radius + thread.slope * z;
            points.push(new T.Vector3(...origin).addScaledVector(new T.Vector3(...normal), z)
              .addScaledVector(new T.Vector3(...u), radius * Math.cos(a))
              .addScaledVector(new T.Vector3(...v), radius * Math.sin(a)));
          }
          const line = new T.Line(new T.BufferGeometry().setFromPoints(points),
            new T.LineBasicMaterial({color: 0x327e83, depthWrite: false}));
          // Bias towards the camera to avoid flicker on the triangulated wall.
          line.material.onBeforeCompile = shader => {
            shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>",
              "#include <project_vertex>\n gl_Position.z -= 0.00002 * gl_Position.w;");
          };
          line.renderOrder = 2;
          group.add(line);
        }
      }
    }
    this.render();
  }

  setHelices(items:import("@pamatcad/sdk").ConstructionHelix[],preview?:[number,number,number][]){
    discard(this.helices);
    const add=(id:string,points:[number,number,number][],draft:boolean)=>{
      for(const occurrence of this.placements(id)){
        const line=draft
          ? new LineSegments2(new LineSegmentsGeometry().setPositions(points.slice(1).flatMap((p,i)=>[...points[i],...p])),
            new LineMaterial({color:this.theme.colors.highlight,linewidth:2.25,depthTest:false,depthWrite:false,transparent:true}))
          : new T.Line(new T.BufferGeometry().setFromPoints(points.map(p=>new T.Vector3(...p))),new T.LineBasicMaterial({color:0x249d91}));
        line.userData.item={kind:"helix",id};line.userData.preview=draft;
        this.helices.add(line);if(!draft)this.place(line,occurrence);
        line.visible=draft||this.referenceVisible(id);
      }
    };
    for(const h of items)add(h.reference.id,h.points,false);
    if(preview)add("helix-preview",preview,true);
    this.render();
  }

  setConstruction(planes: ConstructionPlane[], axes: ConstructionAxis[] = [], points:ConstructionPoint[] = [], remember=true, previewExtent?:ArrayLike<number>) {
    if(remember)this.constructionObjects={planes,axes,points};
    discard(this.constructionPoints);
    for(const point of points) for(const occurrence of this.placements(point.reference.id)){
      this.addPoint(this.constructionPoints,{kind:"point",ref:point.reference},point.position);
      if (point.reference.sceneId === "preview" && point.reference.id.startsWith("inactive:")) {
        this.constructionPoints.children.at(-1)!.userData.inactiveSample = true;
      }
      if(point.reference.sceneId!=="preview") this.place(this.constructionPoints.children.at(-1)!,occurrence);
      if(point.reference.id==="construction-path-start"){
        const canvas=document.createElement("canvas");canvas.width=84;canvas.height=36;
        const context=canvas.getContext("2d")!;context.font=`600 24px ${this.theme.typography.fontFamily}`;
        context.fillStyle="white";context.textAlign="center";context.fillText("Start",42,26);
        const label=new T.Sprite(new T.SpriteMaterial({map:new T.CanvasTexture(canvas),color:this.theme.colors.success,depthTest:false,depthWrite:false}));
        label.center.set(.5,1.6);label.scale.set(14,6,1);label.renderOrder=3;label.raycast=()=>{};
        this.constructionPoints.children.at(-1)!.add(label);
      }
    }
    discard(this.axes);
    for (const axis of axes) for(const occurrence of this.placements(axis.reference.id)) {
      const origin = new T.Vector3(...axis.geometry.origin), direction = new T.Vector3(...axis.geometry.direction).normalize();
      const preview=axis.reference.id==="construction-preview";
      const overlay=preview||!axis.reference.id.includes(":origin:");
      let extent=preview?previewExtent:undefined;
      if(!preview&&overlay) {
        // Datum axes are infinite. Fit their display to intersected visible
        // bodies, rather than a fixed segment at the surface's parameter origin.
        const corners:number[]=[],forward=new T.Ray(origin,direction),backward=new T.Ray(origin,direction.clone().negate());
        for(const solid of this.bodies.children)if(solid instanceof SolidDisplay&&solid.visible) {
          if(!solid.geometry.boundingBox)solid.geometry.computeBoundingBox();
          const box=solid.geometry.boundingBox!;
          if(forward.intersectsBox(box)||backward.intersectsBox(box))for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z])corners.push(x,y,z);
        }
        if(corners.length)extent=corners;
      }
      let min=0,max=14;
      if(extent?.length) {
        min=Infinity;max=-Infinity;
        const point=new T.Vector3();
        for(let i=0;i<extent.length;i+=3){const distance=point.fromArray(extent,i).sub(origin).dot(direction);min=Math.min(min,distance);max=Math.max(max,distance);}
        const padding=Math.max((max-min)*.2,this.pixelLength*12);
        min-=padding;max+=padding;
        // The circular caps can hide an axially longer line in an oblique
        // view. Extend past the body's screen silhouette as well.
        this.camera.updateMatrixWorld();
        const w=this.host.clientWidth,h=this.host.clientHeight,center=origin.clone().addScaledVector(direction,(min+max)/2);
        const projected=center.clone().project(this.camera),next=center.clone().add(direction).project(this.camera);
        const screenDirection=new T.Vector2((next.x-projected.x)*w/2,-(next.y-projected.y)*h/2);
        if(screenDirection.length()>1e-6) {
          screenDirection.normalize();let low=Infinity,high=-Infinity;
          for(let i=0;i<extent.length;i+=3){point.fromArray(extent,i).project(this.camera);const distance=((point.x-projected.x)*w*screenDirection.x-(point.y-projected.y)*h*screenDirection.y)/2;low=Math.min(low,distance);high=Math.max(high,distance);}
          const margin=Math.max((high-low)*.2,12),ray=new T.Raycaster();
          for(const distance of [low-margin,high+margin]) {
            ray.setFromCamera(new T.Vector2(projected.x+screenDirection.x*distance*2/w,projected.y-screenDirection.y*distance*2/h),this.camera);
            const cosine=direction.dot(ray.ray.direction),denominator=1-cosine*cosine;
            if(denominator>1e-8){const delta=origin.clone().sub(ray.ray.origin),t=(delta.dot(ray.ray.direction)*cosine-delta.dot(direction))/denominator;min=Math.min(min,t);max=Math.max(max,t);}
          }
        }
      }
      const start=origin.clone().addScaledVector(direction,min),end=origin.clone().addScaledVector(direction,max);
      const line = new T.Line(new T.BufferGeometry().setFromPoints([start,end]), new T.LineBasicMaterial());
      // Keep the original line as the pick proxy; the shared wide stroke owns display.
      line.material.visible = false;
      const stroke = new LineSegments2(new LineSegmentsGeometry().setPositions([...start.toArray(), ...end.toArray()]),
        new LineMaterial({worldUnits: false, transparent:overlay, depthTest:!overlay, depthWrite: false, linewidth: 2}));
      stroke.renderOrder=overlay?2:0;
      stroke.raycast = () => {};
      line.add(stroke);
      const canvas = document.createElement("canvas"), context = canvas.getContext("2d")!;
      context.font = `600 24px ${this.theme.typography.fontFamily}`;
      canvas.width = Math.ceil(context.measureText(axis.name).width) + 16; canvas.height = 40;
      context.font = `600 24px ${this.theme.typography.fontFamily}`;
      context.fillStyle = "white"; context.textAlign = "center"; context.textBaseline = "middle";
      context.fillText(axis.name, canvas.width / 2, canvas.height / 2);
      const map = new T.CanvasTexture(canvas); map.colorSpace = T.SRGBColorSpace;
      const label = new T.Sprite(new T.SpriteMaterial({map, transparent: true, depthTest:false, depthWrite: false, toneMapped: false}));
      label.renderOrder=3;
      label.userData.axisLabel = axis.name;
      label.position.copy(end);
      label.center.set(-.1, .5);
      label.raycast = () => {};
      line.add(label);
      line.userData.axis = axis.reference;
      line.userData.overlay=overlay;
      line.userData.color = axis.reference.id === `${axis.reference.sceneId}:origin:x` ? "axisX"
        : axis.reference.id === `${axis.reference.sceneId}:origin:y` ? "axisY"
        : axis.reference.id === `${axis.reference.sceneId}:origin:z` ? "axisZ" : "constructionEdge";
      line.visible = this.referenceVisible(axis.reference.id);
      if(overlay && !preview) this.place(line,occurrence);
      this.axes.add(line);
    }
    this.highlightAxes();
    discard(this.construction);
    for (const plane of planes) for(const occurrence of this.placements(plane.reference.id)) {
      const id=plane.reference.id, {minU,maxU,minV,maxV}=plane.display;
      const node = rectangleObject({from:[minU,minV],to:[maxU,maxV]},this.displayedSelection.some(s=>s.kind==="plane"&&s.id===id),this.theme,id);
      const frame=plane.frame;
      node.position.fromArray(frame.origin).addScaledVector(new T.Vector3(...frame.u),(minU+maxU)/2).addScaledVector(new T.Vector3(...frame.v),(minV+maxV)/2);
      node.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(new T.Vector3(...frame.u),new T.Vector3(...frame.v),new T.Vector3(...frame.normal)));
      if (plane.contours?.length) {
        const vertices:number[] = [];
        for (const path of plane.contours) for (let i=1;i<path.length;i++) {
          for (const [u,v] of [path[i-1],path[i]]) vertices.push(u-(minU+maxU)/2,v-(minV+maxV)/2,0);
        }
        const stroke = new LineSegments2(new LineSegmentsGeometry().setPositions(vertices),
          new LineMaterial({transparent:true,depthTest:false,depthWrite:false}));
        stroke.userData.section = true;
        stroke.renderOrder = 3;
        stroke.raycast = () => {};
        node.add(stroke);
      }
      node.userData.object = plane;
      node.userData.preview = id === "construction-preview" || node.userData.fitted;
      node.userData.hovered=this.hover?.kind==="plane"&&this.hover.id===id;
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d")!;
      context.font = `600 24px ${this.theme.typography.fontFamily}`;
      canvas.width = Math.ceil(context.measureText(plane.name).width)+16; canvas.height = 40;
      context.fillStyle = "white"; // Alpha glyph, tinted by the shared foreground material.
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.font = `600 24px ${this.theme.typography.fontFamily}`;
      context.fillText(plane.name, canvas.width/2, canvas.height/2);
      const map = new T.CanvasTexture(canvas);
      map.colorSpace = T.SRGBColorSpace;
      const label = new T.Sprite(new T.SpriteMaterial({ map, transparent: true, depthTest:false, depthWrite: false, toneMapped: false }));
      label.renderOrder=3;
      label.raycast=()=>{};
      label.visible = !node.userData.fitted;
      label.userData.planeLabel = plane.name;
      label.center.set(0, 1);
      label.position.set((minU-maxU)/2, (maxV-minV)/2, 0.001);
      node.add(label);
      styleProfile(node, this.theme);
      node.visible = this.referenceVisible(id);
      if(!id.includes(":origin:") && plane.reference.sceneId!=="preview") this.place(node,occurrence);
      this.construction.add(node);
    }
    this.updatePointStyles();
    this.render();
  }
  setSamplePreview(groups: MeshPlaneSamples[], activeKey: number, fitted: FittedPlane[]) {
    const { planes, axes, points } = this.constructionObjects;
    const previews = fitted.map(({key, frame, display, contours}) => ({
      contours,
      reference: { sceneId: "preview", id: key === activeKey ? "fit-preview" : "fit-preview:" + key },
      name: "", frame, display,
    }));
    const markers = groups.flatMap(({key, points}) => points.map((position, index) => ({
      reference: { sceneId: "preview", id: key === activeKey ? String(index) : `inactive:${key}:${index}` },
      name: "", position,
    })));
    this.setConstruction([...planes, ...previews], axes, [...points, ...markers], false);
  }
  setConstructionPreview(geometry?:ConstructionGeometry,start?:[number,number,number],extent?:ArrayLike<number>) {
    const {planes,axes,points}=this.constructionObjects,id="construction-preview",reference={sceneId:"preview",id};
    this.setConstruction(geometry?.type==="plane"?[...planes,{reference,name:"Preview",frame:geometry.frame,display:{minU:-10,maxU:10,minV:-10,maxV:10}}]:planes,
      geometry?.type==="axis"?[...axes,{reference,name:"Preview",geometry:geometry.geometry}]:axes,
      [...points,...(geometry?.type==="point"?[{reference,name:"Preview",position:geometry.position}]:[]),...(start?[{reference:{sceneId:"preview",id:"construction-path-start"},name:"Path start",position:start}]:[])],false,extent);
  }
  private addPoint(group:T.Group,item:SelectionItem,position:[number,number,number]) {
    const node=new T.Mesh(new T.SphereGeometry(1,10,8),new T.MeshBasicMaterial({color:this.theme.colors.constructionEdge}));
    node.position.fromArray(position);node.userData.item=item;group.add(node);
  }
  private updatePointStyles() {
    const selection = this.displayedSelection;
    for(const group of [this.constructionPoints,this.sourcePoints])for(const point of group.children)if(point instanceof T.Mesh){
      const item=point.userData.item as SelectionItem,key=selectionKey(item),selected=this.partSelected(point)||selection.some(s=>selectionKey(s)===key),hover=this.hover&&selectionKey(this.hover)===key;
      point.visible=this.occurrenceVisible(point)&&this.referenceVisible(selectionOwner(item))&&(!this.sketchMode||item.kind==="point")&&(item.kind==="point"||item.kind==="sketchPoint"||this.filter==="points"||this.filter==="measure"||selected);
      const sample = (this.filter === "meshSamples" || this.filter === "slotSamples") && accepts(this.filter, item);
      const picked=this.highlightPickedPoints && selected && this.selection.some(s=>selectionKey(s)===key);
      const overlay=picked || sample || item.kind==="sketchPoint"&&this.filter==="points";
      if(point.material.transparent!==overlay)point.material.needsUpdate=true;
      point.material.transparent=overlay || !!point.userData.dimmed;point.material.depthTest=!overlay;point.material.depthWrite=!overlay;point.renderOrder=picked?5:overlay?(selected||hover?4:2):0;
      if (sample) {
        point.renderOrder = point.userData.inactiveSample ? 4 : 5;
        point.material.opacity = point.userData.inactiveSample ? .42 : 1;
        point.material.color.set(hover ? this.theme.colors.highlight : this.theme.colors.measureSelection);
        continue;
      }
      point.material.color.set(picked || selected && this.filter === "measure" ? this.theme.colors.measureSelection :
        selected || hover || item.kind === "point" && item.ref.sceneId === "preview"
          ? this.theme.colors.highlight : this.theme.colors.constructionEdge);
    }
  }
  setSketches(records: Map<string, SketchProxy>) {
    discard(this.sketches);
    discard(this.sketchCurves);
    discard(this.sourcePoints);
    for(const proxy of records.values()) for(const occurrence of this.placements(proxy.sketch.id)) for(const point of proxy.points) {
      this.addPoint(this.sourcePoints,{kind:"sketchPoint",ref:point.entity},point.position);
      this.place(this.sourcePoints.children.at(-1)!,occurrence);
    }
    for(const node of this.bodies.children)if(node instanceof SolidDisplay && !node.userData.contextOnly)for(const point of node.proxy.vertices)this.addPoint(this.sourcePoints,{kind:"vertex",ref:point.vertex},point.position);
    for (const [id, proxy] of records) {
      const clipped = clippedConstructionLines(proxy.curves);
      for (const occurrence of this.placements(proxy.sketch.id)) for (const curve of proxy.curves) {
        for (const points of clipped.get(curve.entity.id) ?? [curve.points]) {
          const material = curve.construction
            ? new T.LineDashedMaterial({color: this.theme.colors.sketchEdge, visible: false})
            : new T.LineBasicMaterial({color: this.theme.colors.sketchEdge});
          const line = new T.Line(new T.BufferGeometry().setFromPoints(points.map(p => new T.Vector3(...p))), material);
          line.userData.sketch = id; line.userData.entity = curve.entity; line.userData.spatial = proxy.spatial;
          line.visible = !this.hidden.has(id) && id !== this.sketchDisplayState?.[1].sketch.id;
          this.place(line,occurrence);
          this.sketchCurves.add(line);
        }
      }
    }
    for (const [id, proxy] of records) for (const occurrence of this.placements(proxy.sketch.id)) for (const region of proxy.regions ?? []) {
      const origin = new T.Vector3(...proxy.frame.origin), u = new T.Vector3(...proxy.frame.u), v = new T.Vector3(...proxy.frame.v);
      const points = region.boundary.map((point) => {
        const p = new T.Vector3(...point).sub(origin);
        return new T.Vector2(p.dot(u), p.dot(v));
      });
      const shape = new T.Shape(points);
      shape.holes = region.holes.map(loop => new T.Path(loop.map(point => {
        const p = new T.Vector3(...point).sub(origin);
        return new T.Vector2(p.dot(u), p.dot(v));
      })));
      const geometry = new T.ShapeGeometry(shape);
      const matrix = new T.Matrix4().makeBasis(u, v, new T.Vector3(...proxy.frame.normal)).setPosition(origin);
      geometry.applyMatrix4(matrix);
      const profile = new T.Mesh(geometry, new T.MeshBasicMaterial({ transparent: true, side: T.DoubleSide,
        depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
      const positions: number[] = [];
      for (const loop of [region.boundary, ...region.holes]) for (let i = 0; i < loop.length; i++) positions.push(...loop[i], ...loop[(i + 1) % loop.length]);
      const boundary = new LineSegments2(new LineSegmentsGeometry().setPositions(positions), new LineMaterial({worldUnits: false, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1}));
      boundary.renderOrder = 1;
      boundary.raycast = () => {};
      profile.add(boundary);
      profile.userData.sketch = id;
      profile.userData.region = region.region;
      profile.visible = !this.hidden.has(id);
      this.place(profile,occurrence);
      this.sketches.add(profile);
    }
    this.setSelection(this.selection);
  }

  setSelection(selection: SelectionItem[], filter: SelectionFilter = this.filter, timelineHighlight = this.timelineHighlight) {
    this.selection = selection;
    this.timelineHighlight = timelineHighlight;
    this.timelineRevealed = new Set(timelineHighlight.filter(item =>
      item.kind === "sketch" || item.kind === "plane" || item.kind === "axis" || item.kind === "point").map(selectionOwner));
    this.filter = filter;
    const displayed = this.displayedSelection;
    if (this.hover && !accepts(filter, this.hover)) this.hover = undefined;
    this.updateReferenceVisibility();
    this.highlightAxes();
    this.updatePointStyles();
    this.highlightSketchCurves();
    for (const solid of this.bodies.children) if (solid instanceof SolidDisplay) {
      this.highlightBody(solid,displayed,this.hover);
      const original = solid.showOriginal(this.picksOriginalEdges || this.filter === "sheetFaces", this.previewHidden.has(solid.proxy.body.id));
      solid.visible = original && !this.camHidden.has(solid.proxy.body.id) && this.occurrenceVisible(solid) && !this.hidden.has(solid.proxy.body.id);
    }
    for (const solid of this.preview.children) if (solid instanceof SolidDisplay) this.highlightPreview(solid);
    const keys = new Set(displayed.map(selectionKey));
    for(const line of this.helices.children)if(line instanceof T.Line&&!line.userData.preview){
      const id=line.userData.item.id;
      line.visible=this.referenceVisible(id)&&this.occurrenceVisible(line);
      line.material.color.setHex(keys.has("helix:"+id)||this.hover?.kind==="helix"&&this.hover.id===id?0xe58732:0x249d91);
    }
    for (const profile of this.sketches.children) if (profile instanceof T.Mesh) {
      profile.userData.selected = this.partSelected(profile) || keys.has("sketch:" + profile.userData.sketch) ||
        keys.has(selectionKey({ kind: "region", ref: profile.userData.region }));
      profile.userData.hovered = this.hover?.kind === "region" && selectionKey(this.hover) === selectionKey({kind: "region", ref: profile.userData.region});
      styleProfile(profile, this.theme);
    }
    for (const plane of this.construction.children) if (plane instanceof T.Mesh) {
      plane.userData.selected = this.partSelected(plane) || keys.has("plane:" + plane.userData.plane);
      plane.userData.hovered = this.hover?.kind === "plane" && this.hover.id === plane.userData.plane;
      styleProfile(plane, this.theme);
    }
    this.render();
  }

  projectToClient(point: [number,number,number]): [number,number,number] {
    const clip = new T.Vector4(...point,1).applyMatrix4(this.camera.matrixWorldInverse).applyMatrix4(this.camera.projectionMatrix);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return [rect.left+(1+clip.x/clip.w)*rect.width/2, rect.top+(1-clip.y/clip.w)*rect.height/2, clip.w];
  }
  setMeasurements(annotations: MeasureAnnotation[] = []) {
    this.measureOverlay.set(annotations);
    this.render();
  }

  setHandles(handles: ToolHandle[] = []) { this.handles.set(handles); this.render(); }

  private owners: Record<string,string|undefined> = {};
  private occurrences: PartOccurrence[] = [];
  private activePath?: string;
  selectedPartPaths: string[] = [];

  private partSelected(node: T.Object3D) {
    const path = node.userData.partPath as string | undefined;
    return !!path && this.selectedPartPaths.some(selected => path === selected || path.startsWith(selected + "|") ||
      node instanceof SolidDisplay && selected === path + "#" + node.proxy.body.id);
  }

  reframePartCamera(previous?: PartOccurrence, next?: PartOccurrence) {
    const frame = next ? next.world.clone().invert() : new T.Matrix4();
    if (previous) frame.multiply(previous.world);
    this.camera.position.applyMatrix4(frame);
    this.orbit.target.applyMatrix4(frame);
    this.camera.up.transformDirection(frame);
    this.orbit = this.createOrbitControls(this.orbit);
    this.camera.lookAt(this.orbit.target);
    this.orbit.update();
  }
  private assemblyToLocal = new T.Matrix4();
  private joints?:ReturnType<typeof jointMarkers>;
  private jointButtons:HTMLButtonElement[]=[];
  private jointWorlds?:Map<string,T.Matrix4>;

  setJointMarkers(joints:ReturnType<typeof jointMarkers>|undefined,selected:string|undefined,mode:"select"|"drive"|"passive"){
    if(this.joints!==joints){
      for(const button of this.jointButtons)button.remove();
      this.joints=joints;
      this.jointButtons=(joints??[]).map(joint=>{
        const button=document.createElement("button");
        button.type="button";
        button.className="joint-marker";
        button.dataset.joint=joint.id;
        button.dataset.kind=joint.kind;
        button.dataset.tooltip=joint.label;
        button.setAttribute("aria-label",joint.label);
        button.innerHTML=joint.icon;
        button.onclick=()=>this.onPickJoint?.(joint.id);
        if(joint.drivable)button.ondblclick=()=>this.onPickJoint?.(joint.id,true);
        button.hidden=true;
        this.host.append(button);
        return button;
      });
    }
    joints?.forEach((joint,i)=>{
      const button=this.jointButtons[i];
      button.setAttribute("aria-pressed",String(joint.id===selected));
      button.disabled=mode==="passive"||mode==="drive"&&!joint.drivable;
      // Let the active grip and geometry tools receive pointer events beneath the marker.
      button.style.pointerEvents=mode==="passive"||mode==="drive"&&joint.id===selected?"none":"";
    });
  }

  private drawJointMarkers(width:number,height:number){
    if(!this.joints?.length)return;
    this.jointWorlds??=new Map(this.occurrences.map(o=>[o.path,o.world]));
    const p=new T.Vector3();
    for(const [i,joint] of this.joints.entries()){
      const button=this.jointButtons[i],world=this.jointWorlds.get(joint.path);
      if(joint.path&&!world){button.hidden=true;continue}
      p.copy(joint.origin);
      if(world)p.applyMatrix4(world);
      p.applyMatrix4(this.assemblyToLocal).project(this.camera);
      button.hidden=Math.abs(p.z)>1||Math.abs(p.x)>1||Math.abs(p.y)>1;
      if(!button.hidden){
        button.style.left=(1+p.x)*width/2+"px";
        button.style.top=(1-p.y)*height/2+"px";
      }
    }
  }

  setPartContext(owners: Record<string,string|undefined> = {}, occurrences: PartOccurrence[] = [], activePath?: string, drivePreview = false) {
    this.owners = owners;
    this.jointWorlds=undefined;
    this.occurrences = occurrences;
    this.activePath = activePath;
    this.assemblyToLocal.identity();
    const active = occurrences.find(item => item.path === activePath);
    if (active) this.assemblyToLocal.copy(active.world).invert();
    if (drivePreview) {
      // Drive changes only occurrence transforms. Retain the triangulations,
      // materials and pick objects until the next document refresh.
      this.setHover();
      const placements = new Map(occurrences.map(o => [o.path, o.world]));
      this.jointWorlds=placements;
      const matrix = new T.Matrix4();
      for (const group of [this.bodies, this.sketches, this.sketchCurves, this.sourcePoints,
          this.helices, this.axes, this.construction, this.constructionPoints]) {
        for (const node of group.children) {
          const world = placements.get(node.userData.partPath);
          if (!world) continue;
          matrix.copy(world);
          if (node.userData.definitionMatrix) matrix.multiply(node.userData.definitionMatrix);
          matrix.decompose(node.position, node.quaternion, node.scale);
          node.updateMatrix();
        }
      }
      this.render();
    }
  }

  // Keep the datum geometry in definition coordinates. The whole group follows
  // the same occurrence matrix as its solids, including live placement previews.
  setOrigins(sceneId:string, visible:Iterable<string>) {
    const references=Array.from(visible,id=>datumItem(sceneId,id)).flatMap(item=>{
      if(!item?.datum||item.datum==="frame")return [];
      const occurrence=item.partPath?this.occurrences.find(o=>o.path===item.partPath):undefined;
      return item.partPath&&!occurrence?[]:[{item,occurrence}];
    });
    const colors=[this.theme.colors.axisX,this.theme.colors.axisY,this.theme.colors.axisZ];
    const key=JSON.stringify([sceneId,references.map(r=>selectionOwner(r.item)),colors,this.theme.colors.primary]);
    // Reuse meshes and label textures while dragging a placement handle.
    const reuse=key===this.originKey;
    this.originKey=key;
    if(!reuse)discard(this.origins);
    for(const [index,{item,occurrence}] of references.entries()){
      const frame=reuse?this.origins.children[index]:new T.Group();
      frame.userData.id=selectionOwner(item);
      frame.userData.partPath=item.partPath;
      frame.visible=this.occurrenceVisible(frame);
      frame.matrixAutoUpdate=false;
      frame.matrix.copy(this.assemblyToLocal);
      if(occurrence)frame.matrix.multiply(occurrence.world);
      frame.matrixWorldNeedsUpdate=true;
      if(reuse)continue;
      const shape=new T.Group();
      const solid=(geometry:T.BufferGeometry,color:string)=>{
        const mesh=new T.Mesh(geometry,new T.MeshBasicMaterial({color,transparent:true,depthTest:false,depthWrite:false,side:T.DoubleSide}));
        mesh.renderOrder=10;mesh.userData.item=item;shape.add(mesh);return mesh;
      };
      if(item.kind==="point"){
        solid(new T.SphereGeometry(5,16,10),this.theme.colors.primary).renderOrder=12;
      }else if(item.kind==="axis"){
        const i="xyz".indexOf(item.datum!);
        const shaft=solid(new T.CylinderGeometry(1.7,1.7,54,10),colors[i]);
        shaft.position.y=27;
        solid(new T.ConeGeometry(4.5,12,12),colors[i]).position.y=60;
        const source=this.triad.children.find(c=>c instanceof T.Sprite&&c.userData.axis===i) as T.Sprite;
        const label=new T.Sprite(new T.SpriteMaterial({map:source.material.map!.clone(),depthTest:false,depthWrite:false,toneMapped:false}));
        label.position.y=76;label.scale.setScalar(15);
        label.renderOrder=12;label.userData.item=item;shape.add(label);
        shape.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),new T.Vector3().setComponent(i,1));
      }else{
        const i=item.datum==="yz"?0:item.datum==="xz"?1:2;
        const panel=solid(new T.PlaneGeometry(34,34),colors[i]);
        panel.material.opacity=.19;panel.position.set(21,21,0);panel.renderOrder=8;
        const rim=new T.LineSegments(new T.EdgesGeometry(panel.geometry),new T.LineBasicMaterial({color:colors[i],transparent:true,depthTest:false,depthWrite:false}));
        rim.renderOrder=9;rim.userData.item=item;panel.add(rim);
        if(i===0)shape.rotation.y=-Math.PI/2;
        if(i===1)shape.rotation.x=Math.PI/2;
      }
      frame.add(shape);this.origins.add(frame);
    }
  }

  private placements(id: string): (PartOccurrence | undefined)[] {
    const owner = this.owners[id];
    return owner ? this.occurrences.filter(item => item.part === owner) : [undefined];
  }

  private place(node: T.Object3D, occurrence?: PartOccurrence) {
    // Points and construction planes can have their own local transform.
    // Reapply it absolutely so repeated previews never accumulate drift.
    if (occurrence && !(node instanceof SolidDisplay) &&
        (node.position.lengthSq() || node.quaternion.w !== 1 || node.scale.x !== 1 || node.scale.y !== 1 || node.scale.z !== 1)) {
      node.updateMatrix();
      node.userData.definitionMatrix = node.matrix.clone();
    }
    node.userData.partPath = occurrence?.path;
    node.userData.contextOnly = occurrence?.path !== this.activePath;
    node.userData.activePart = !!this.activePath && (occurrence?.path === this.activePath || occurrence?.path.startsWith(this.activePath + "|"));
    node.userData.dimmed = !!this.activePath && !node.userData.activePart;
    if (node.userData.dimmed && !(node instanceof SolidDisplay)) {
      node.traverse(child => {
        if ("material" in child && child.material instanceof T.Material) {
          child.material.transparent = true;
          child.material.opacity *= 0.25;
        }
      });
    }
    const matrix = this.assemblyToLocal.clone();
    if (occurrence) matrix.multiply(occurrence.world);
    node.applyMatrix4(matrix);
  }

  private occurrenceVisible(node: T.Object3D) {
    const path = node.userData.partPath as string | undefined;
    if (!path) return true;
    if (node instanceof SolidDisplay && this.hidden.has(path + "#" + node.proxy.body.id)) return false;
    for (const id of this.hidden) if(id===path || path.startsWith(id+"|")) return false;
    return true;
  }

  private highlightBody(solid:SolidDisplay,selection:SelectionItem[],hover?:SelectionItem) {
    // Removal has a preview with no regions. Only fall back to the committed data on other bodies.
    solid.showRegions(this.regionDisplay, this.regionPreview?.id === solid.proxy.body.id ? this.regionPreview.data : solid.proxy.regions);
    solid.userData.measureSelection = this.filter === "measure";
    solid.userData.sketchContext = this.sketchMode;
    if(this.align || this.filter==="align") {
      const path=solid.userData.partPath;
      const selected=selection.filter(p=>p.partPath===path);
      if(this.partSelected(solid))selected.push({kind:"body",id:solid.proxy.body.id});
      solid.highlight(selected,hover?.partPath===path?hover:undefined);
    } else if (this.partSelected(solid)) {
      solid.highlight([{kind:"body",id:solid.proxy.body.id}],hover);
    } else {
      const picks = this.filter === "shellFaces" ? selection.filter(item => item.kind === "face") : selection;
      solid.highlight(solid.userData.contextOnly ? [] : picks,
        solid.userData.contextOnly ? undefined : hover,
        !solid.userData.contextOnly && solid.proxy.body.id === this.slotBody ? this.paintedTriangles : undefined);
    }
  }

  private studio?: T.WebGLRenderTarget;
  private massMarker?: HTMLElement;

  markCenter(center?: [number,number,number]) {
    this.massMarker?.remove();
    this.massMarker = undefined;
    if (!center) return;
    const local = new T.Vector3(...center).applyMatrix4(this.assemblyToLocal);
    const [x,y] = this.projectToClient(local.toArray());
    const marker = document.createElement("div");
    marker.className = "mass-marker";
    marker.style.left = x + "px";
    marker.style.top = y + "px";
    document.body.append(marker);
    this.massMarker = marker;
  }

  private meshHit(key?: string) {
    const hit = this.ray.intersectObjects(this.bodies.children.filter(node =>
      node.visible && node instanceof SolidDisplay && node.proxy.meshName !== undefined &&
      (key === undefined || node.userData.key === key)), false)[0];
    if (!hit || !(hit.object instanceof SolidDisplay)) return;
    const sample = hit.faceIndex == null ? undefined :
      {proxy: hit.object.proxy, triangle: hit.faceIndex, matrix: hit.object.matrixWorld};
    return {object: hit.object, point: hit.point, sample};
  }

  meshPointAt(clientX: number, clientY: number, key?: string) {
    const bounds = this.renderer.domElement.getBoundingClientRect();
    if (clientX < bounds.left || clientX > bounds.right || clientY < bounds.top || clientY > bounds.bottom ||
        this.orbitDrag || this.inGizmo({ clientX, clientY })) return;
    this.point({ clientX, clientY });
    const hit = this.meshHit(key);
    if (hit) return {position: hit.point.toArray(), meshKey: hit.object.userData.key as string, meshSample: hit.sample};
  }

  solidAt(event: MouseEvent) {
    if (this.inGizmo(event)) return;
    this.point(event);
    const hit = this.ray.intersectObjects(this.bodies.children.filter(node => node.visible),false)[0]?.object;
    if (!(hit instanceof SolidDisplay) || hit.proxy.meshName !== undefined) return;
    const path = hit.userData.partPath;
    return path ? path + "#" + hit.proxy.body.id : hit.proxy.body.id;
  }

  setBodies(records: Map<string, BodyProxy>, materials?: Map<string,SolidMaterial>) {
    this.setHover();
    const existing = new Map(this.bodies.children.filter((node): node is SolidDisplay => node instanceof SolidDisplay)
      .map(node => [node.userData.key as string, node]));
    for (const [id, proxy] of records) for (const occurrence of this.placements(id)) {
      const key = (occurrence?.path ?? "") + ":" + id;
      let solid = existing.get(key);
      if (solid?.proxy === proxy) existing.delete(key);
      else {
        solid = new SolidDisplay(proxy, false, this.theme);
        this.bodies.add(solid);
      }
      solid.userData.key = key;
      solid.finish = materials?.get(id);
      if (solid.finish && solid.material[0] instanceof T.MeshPhysicalMaterial) {
        this.studio ??= studioMap(this.renderer);
        shadeSolid(solid.material[0], solid.geometry, this.studio.texture, solid.finish.appearance);
      }
      solid.position.set(0,0,0);
      solid.quaternion.identity();
      solid.scale.setScalar(1);
      this.place(solid, occurrence);
      this.highlightBody(solid,this.displayedSelection);
    }
    for (const stale of existing.values()) { stale.removeFromParent(); discard(stale); }
    this.setVisibility(this.hidden);
  }
  setIntersectionPreview(proxy?: SketchProxy) {
    this.setDraftLines(proxy?.curves ?? [], this.theme.colors.highlight);
  }
  setDraftLines(curves: {points: WorldPoint[]; color?: T.ColorRepresentation; width?: number; dashed?: boolean}[], color: T.ColorRepresentation) {
    discard(this.draft);
    for (const curve of curves) {
      const positions: number[] = [];
      for (let i = 1; i < curve.points.length; i++) positions.push(...curve.points[i-1], ...curve.points[i]);
      const line = new LineSegments2(new LineSegmentsGeometry().setPositions(positions),
        new LineMaterial({ color: curve.color ?? color, linewidth: curve.width ?? 2, depthTest: false,
          dashed:!!curve.dashed, dashSize:.5, gapSize:.35 }));
      if (curve.dashed) {
        const length=curve.points.slice(1).reduce((sum,p,i)=>sum+new T.Vector3(...p).distanceTo(new T.Vector3(...curve.points[i])),0);
        line.material.dashScale=10/Math.max(1e-8,length);
        line.computeLineDistances();
      }
      // Released seams must stay above the original edge selection stroke.
      line.renderOrder = this.filter === "sharedEdges" ? 6 : 2;
      this.place(line, this.occurrences.find(item => item.path === this.activePath));
      this.draft.add(line);
    }
    this.render();
  }
  // A complete list of panel IDs with vertex data only for replacements.
  // Kept outside the pickable bodies and the frequently redrawn guide lines.
  setGuidePanels(panels: GuidePanel[] = []) {
    const group = this.guidePanels;
    if (!group.children.length && !panels.length) return;
    const retained = new Set(panels.filter(p=>!p.positions).map(p=>p.id));
    for (const mesh of [...group.children]) {
      if (retained.has(mesh.userData.panelId)) continue;
      group.remove(mesh);
      discard(mesh);
    }
    const active = this.occurrences.find(item=>item.path===this.activePath);
    const placements = active ? this.occurrences.filter(item=>item.part===active.part) : [undefined];
    for (const panel of panels) {
      if (!panel.positions || !panel.normals) continue;
      const n = Math.sqrt(panel.positions.length);
      const indices: number[] = [];
      for (let i=0; i<n-1; ++i) for (let j=0; j<n-1; ++j) {
        const a = i*n+j;
        indices.push(a,a+n,a+n+1,a,a+n+1,a+1);
      }
      const geometry = new T.BufferGeometry();
      geometry.setAttribute("position",new T.Float32BufferAttribute(panel.positions.flat(),3));
      geometry.setAttribute("normal",new T.Float32BufferAttribute(panel.normals.flat(),3));
      geometry.setIndex(indices);
      for (const occurrence of placements) {
        const material = new T.MeshStandardMaterial({color:this.theme.colors.preview,side:T.DoubleSide,
          transparent:true,opacity:Math.min(.55,this.theme.opacity.preview),depthTest:false,depthWrite:false});
        const mesh = new T.Mesh(geometry,material);
        mesh.userData.panelId = panel.id;
        this.place(mesh,occurrence);
        group.add(mesh);
      }
    }
    this.render();
  }

  // Separate from the pickable bodies and from guides redrawn on hover.
  setFitDiagnostics(data?: FitDiagnostics) {
    if (!data && !this.fitDiagnostics.children.length) return;
    discard(this.fitDiagnostics);
    if (data) {
      const group = new T.Group();
      const colors = this.theme.colors;
      const overlay = {transparent:true, depthWrite:false, depthTest:false};
      const geometry = (points: WorldPoint[]) => new T.BufferGeometry()
        .setAttribute("position", new T.Float32BufferAttribute(points.flat(), 3));
      const patch = (points: WorldPoint[], color: string, opacity: number, order: number) => {
        if (!points.length) return;
        const mesh = new T.Mesh(geometry(points),
          new T.MeshBasicMaterial({...overlay, color, opacity, side:T.DoubleSide}));
        mesh.renderOrder = order;
        group.add(mesh);
      };
      patch(data.rejectedTriangles, colors.preview, .35, 0);
      patch(data.tightBendTriangles, colors.measureSelection, .74, 1);
      patch(data.reversedTriangles, colors.error, .75, 1);
      if (data.collapsePoints.length) {
        // A junction can sit directly under a draggable fit point.
        // Leave the red ring visible beyond the handle on both themes.
        const junction = !data.rejectedTriangles.length;
        const material = new T.PointsMaterial({...overlay, color:colors.error,
          size:junction ? 28 : 9, sizeAttenuation:false});
        if (junction) {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 64;
          const ctx = canvas.getContext("2d")!;
          ctx.strokeStyle = "white";
          ctx.lineWidth = 8;
          ctx.beginPath();
          ctx.arc(32,32,26,0,Math.PI*2);
          ctx.stroke();
          material.map = new T.CanvasTexture(canvas);
        }
        const markers = new T.Points(geometry(data.collapsePoints),material);
        markers.renderOrder = 2;
        group.add(markers);
      }
      const segments: number[] = [];
      for (const path of data.intersections)
        for (let i=1; i<path.length; i++) segments.push(...path[i-1], ...path[i]);
      if (segments.length) {
        const lines = new LineSegments2(new LineSegmentsGeometry().setPositions(segments),
          new LineMaterial({...overlay, color:colors.error, linewidth:4}));
        lines.renderOrder = 2;
        group.add(lines);
      }
      this.place(group, this.occurrences.find(item => item.path === this.activePath));
      this.fitDiagnostics.add(group);
    }
    this.render();
  }
  setDraft(rect?: Rectangle) {
    discard(this.draft);
    if (rect) this.draft.add(rectangleObject(rect, true, this.theme));
    this.render();
  }
  setPreview(proxies: BodyProxy[] = [], removed: string[] = [], move?: MoveDisplay, overlay = false) {
    this.previewHidden = new Set(move?.copy ? removed : [...removed, ...proxies.map(proxy => proxy.body.id)]);
    const active = this.occurrences.find(item => item.path === this.activePath);
    const placements = proxies.flatMap(proxy => {
      const owner = this.owners[proxy.body.id] ?? active?.part;
      const occurrences = owner ? this.occurrences.filter(i => i.part === owner) : [undefined];
      return occurrences.map(occurrence => ({ proxy, occurrence }));
    });
    const reuse = move && this.preview.children.length === placements.length &&
      placements.every(({ proxy, occurrence }, i) => {
        const solid = this.preview.children[i];
        return solid instanceof SolidDisplay && solid.proxy === proxy && solid.userData.partPath === occurrence?.path;
      });
    if (!reuse) discard(this.preview);
    const matrix = move && new T.Matrix4().set(...move.matrix[0], ...move.matrix[1], ...move.matrix[2], 0, 0, 0, 1);
    for (const [i, { proxy, occurrence }] of placements.entries()) {
      const solid = reuse ? this.preview.children[i] as SolidDisplay : new SolidDisplay(proxy, true, this.theme);
      if (matrix) {
        matrix.decompose(solid.position, solid.quaternion, solid.scale);
      }
      this.place(solid, occurrence);
      if (!reuse) {
        solid.userData.fitPreview = overlay;
        this.highlightPreview(solid);
        // Fitted sheets can coincide with or pass just below the sampled mesh.
        if (overlay) {
          for (const material of solid.material) material.depthTest = false;
          for (const edge of solid.children) if (edge instanceof T.Line) {
            edge.material.depthTest = false;
            edge.renderOrder = 1;
          }
        }
        this.preview.add(solid);
      }
    }
    this.setVisibility(this.hidden);
  }

  captureScreenshot({ includeUi }: { includeUi: boolean }): HTMLCanvasElement {
    const ratio = this.renderer.getPixelRatio();
    const width = this.host.clientWidth, height = this.host.clientHeight;
    const gl = this.renderer.getContext();
    const limit = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
    if (!width || !height || width * devicePixelRatio > limit || height * devicePixelRatio > limit) {
      throw new Error("The viewport is too large or empty to capture at native resolution.");
    }
    try {
      this.renderer.setPixelRatio(devicePixelRatio);
      this.renderFrame(includeUi);
      const source = this.renderer.domElement;
      const image = document.createElement("canvas");
      const bounds = this.host.getBoundingClientRect();
      image.width = Math.floor(bounds.width * devicePixelRatio);
      image.height = Math.floor(bounds.height * devicePixelRatio);
      const context = image.getContext("2d");
      if (!context) throw new Error("Could not create the screenshot canvas.");
      // Copy synchronously before WebGL's drawing buffer is discarded.
      context.drawImage(source, 0, 0);
      return image;
    } finally {
      this.renderer.setPixelRatio(ratio);
      this.renderFrame();
    }
  }

  /** Schedule a display-only refresh, including resized canvas formula fields. */
  render() {
    if (this.renderPending) return;
    this.renderPending = true;
    requestAnimationFrame(() => {
      this.renderPending = false;
      this.renderFrame();
    });
  }

  diagnosticFrame() {
    const start = performance.now();
    const submit = this.renderFrame(true, true);
    if (submit === undefined) throw new Error("Open a document to measure the viewport.");
    return { preparation: submit - start, submission: performance.now() - submit };
  }

  private renderFrame(includeUi = true, measure = false) {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.camera.updateMatrixWorld();
    const spacing = this.gridSpacing;
    if (this.gridScale && includeUi) {
      const imperial = this.viewportSettings.gridBase === "imperial";
      const base = imperial ? 25.4 : 1;
      const target = Math.max(this.pixelLength * w / (12 * base), 1e-12);
      const power = 10 ** Math.floor(Math.log10(target));
      const choices = [1, 2, 2.5, 5, 7.5, 10].map(value => value * power);
      const distance = base * choices.reduce((best, value) =>
        Math.abs(Math.log(value / target)) < Math.abs(Math.log(best / target)) ? value : best);
      const unit = imperial ? "in" : distance >= 1000 ? "m" : distance >= 10 ? "cm" : "mm";
      const factor = unit === "in" ? 25.4 : unit === "m" ? 1000 : unit === "cm" ? 10 : 1;
      const value = Number((distance / factor).toPrecision(8));
      const label = `${value} ${unit}`;
      this.gridScale.querySelector<HTMLElement>(".grid-scale-line")!.style.width = `${value * factor / this.pixelLength}px`;
      this.gridScale.querySelector<HTMLElement>(".grid-scale-label")!.textContent = label;
      this.gridScale.setAttribute("aria-label", `Scale: ${label}`);
    }
    const frame = this.sketchMode ? this.sketchFrame : undefined;
    const origin = new T.Vector3(...(frame?.origin ?? [0, 0, 0]));
    const u = new T.Vector3(...(frame?.u ?? [1, 0, 0]));
    const v = new T.Vector3(...(frame?.v ?? [0, 1, 0]));
    const normal = new T.Vector3().crossVectors(u, v).normalize();
    const offset = this.orbit.target.clone().sub(origin);
    this.grid.position.copy(origin)
      .addScaledVector(u, Math.round(offset.dot(u) / spacing) * spacing)
      .addScaledVector(v, Math.round(offset.dot(v) / spacing) * spacing);
    this.grid.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(u, v, normal));
    // Cover the intersection of the grid plane and the complete camera frustum.
    // A view almost parallel to the plane can see much farther than its target.
    const corners = Array.from({ length: 8 }, (_, index) =>
      new T.Vector3(index & 1 ? 1 : -1, index & 2 ? 1 : -1, index & 4 ? 1 : -1).unproject(this.camera));
    const center = this.grid.position;
    let radius = spacing * 2;
    for (let i = 0; i < corners.length; i++) for (const bit of [1, 2, 4]) {
      if (i & bit) continue;
      const a = corners[i], b = corners[i | bit];
      const da = a.clone().sub(origin).dot(normal), db = b.clone().sub(origin).dot(normal);
      if (da * db > 0 || da === db) continue;
      const intersection = a.clone().lerp(b, da / (da - db)).sub(center);
      radius = Math.max(radius, Math.abs(intersection.dot(u)), Math.abs(intersection.dot(v)));
    }
    const gridExtent = (radius + spacing) * 2;
    this.grid.scale.setScalar(gridExtent);
    this.grid.material.uniforms.spacing.value = spacing;
    this.grid.material.uniforms.extent.value = gridExtent;
    this.grid.material.uniforms.offset.value.set(
      Math.round(offset.dot(u) / spacing) * spacing,
      Math.round(offset.dot(v) / spacing) * spacing,
    );
    // Plane bounds stay in model units; labels, dots and point markers stay readable.
    const depth = -new T.Vector3().applyMatrix4(this.camera.matrixWorldInverse).z;
    const pixel = this.camera instanceof T.PerspectiveCamera
      ? 2 * Math.max(this.camera.near, depth) * Math.tan(T.MathUtils.degToRad(this.camera.fov / 2)) / this.camera.zoom / h
      : this.pixelLength;
    for(const frame of this.origins.children){
      const z=-new T.Vector3().setFromMatrixPosition(frame.matrix).applyMatrix4(this.camera.matrixWorldInverse).z;
      const scale=this.camera instanceof T.PerspectiveCamera
        ? 2*Math.max(this.camera.near,z)*Math.tan(T.MathUtils.degToRad(this.camera.fov/2))/this.camera.zoom/h : pixel;
      frame.children[0].scale.setScalar(scale);
    }
    for (const group of [this.constructionPoints, this.sourcePoints]) for (const point of group.children) {
      if ((this.filter === "meshSamples" || this.filter === "slotSamples") && accepts(this.filter, point.userData.item)) {
        const size = this.camera instanceof T.PerspectiveCamera
          ? 2 * -point.position.clone().applyMatrix4(this.camera.matrixWorldInverse).z *
            Math.tan(T.MathUtils.degToRad(this.camera.fov / 2)) / this.camera.zoom / h : pixel;
        point.scale.setScalar(size * 5);
      } else point.scale.setScalar(pixel * 3);
    }
    this.construction.scale.setScalar(1);
    if(includeUi)this.drawPlaneGrips(w,h);
    for (const plane of this.construction.children) for (const label of plane.children) if (label instanceof T.Sprite) {
      const image=label.material.map!.image as HTMLCanvasElement;
      const {minU,maxU,minV,maxV}=(plane.userData.object as ConstructionPlane).display;
      label.position.set((minU-maxU)/2, (maxV-minV)/2, 0.001);
      const depth=-plane.localToWorld(label.position.clone()).applyMatrix4(this.camera.matrixWorldInverse).z;
      const size=this.camera instanceof T.PerspectiveCamera
        ? 2*Math.max(this.camera.near,depth)*Math.tan(T.MathUtils.degToRad(this.camera.fov/2))/this.camera.zoom/h : this.pixelLength;
      if(plane.userData.plane==="construction-preview" || plane.userData.selected){
        const corner=plane.localToWorld(label.position.clone()).project(this.camera);
        const center=plane.getWorldPosition(new T.Vector3()).project(this.camera);
        // Position the caption outside the sloping border and clear of the size readout.
        label.center.set(corner.x<center.x?1.06:-.06,corner.y<center.y?1.12:.45);
      }else{
        label.center.set(0,1);
        label.position.x+=Math.min(size*3,(maxU-minU)/4);
        label.position.y-=Math.min(size*3,(maxV-minV)/4);
      }
      label.scale.set(image.width*size/2,image.height*size/2,1);
    }
    this.construction.updateMatrixWorld(true);
    for (const axis of this.axes.children) for (const label of axis.children) if (label instanceof T.Sprite) {
      const depth = -label.getWorldPosition(new T.Vector3()).applyMatrix4(this.camera.matrixWorldInverse).z;
      const size = this.camera instanceof T.PerspectiveCamera
        ? 2 * Math.max(this.camera.near, depth) * Math.tan(T.MathUtils.degToRad(this.camera.fov / 2)) / this.camera.zoom / h : this.pixelLength;
      const image = label.material.map!.image as HTMLCanvasElement;
      label.scale.set(image.width * size / 2, image.height * size / 2, 1);
    }
    this.handles?.update();
    this.sketchDisplay.updateScale(this.pixelLength,this.camera,w,h);
    if (this.hoverPointer) this.setHover(this.pick(this.hoverPointer));
    const submit = measure ? performance.now() : undefined;
    this.renderer.setViewport(0, 0, w, h);
    this.renderer.setClearColor(this.theme.colors.background);
    this.renderer.clear();
    const handlesVisible = this.handles.group.visible;
    try {
      if (!includeUi) this.handles.group.visible = false;
      this.renderer.render(this.scene, this.camera);
    } finally {
      this.handles.group.visible = handlesVisible;
    }
    if (!includeUi) return;
    this.drawJointMarkers(w,h);
    this.align?.drawMarkers(!!this.hoverPointer);
    this.measureOverlay.update(point => this.projectToClient(point));
    this.gizmoCamera.quaternion.copy(this.camera.quaternion);
    this.gizmoCamera.position.set(0, 0, 5).applyQuaternion(this.camera.quaternion);
    this.renderer.clearDepth();
    this.renderer.setViewport(w - gizmoSize, h - gizmoSize, gizmoSize, gizmoSize);
    this.renderer.render(this.gizmo, this.gizmoCamera);
    return submit;
  }
}
