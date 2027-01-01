import * as T from "three";
import { SVGLoader, type StrokeStyle } from "three/addons/loaders/SVGLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import lengthArrow from "./icons/handle-length.svg?raw";
import sketchPivot from "./icons/handle-sketch-pivot.svg?raw";
import moveAxis from "./icons/handle-move-axis.svg?raw";
import moveRotate from "./icons/handle-move-rotate.svg?raw";
import movePlane from "./icons/handle-move-plane.svg?raw";
import driveHandle from "./icons/handle-drive.svg?raw";
import type { FormulaUnit } from "@pamatcad/sdk";
import { lengthStep } from "./formula-input";
import { dashedLine } from "./dashed-line";

type XYZ = [number, number, number];
const moveRingRadius = 150; // Matches the track in handle-move-rotate.svg.
export type ToolHandle = {
  id: string;
  label: string;
  kind: "length" | "angle" | "plane";
  origin: XYZ;
  direction: XYZ;
  tangent: XYZ;
  value: number;
  unit: FormulaUnit;
  /** World travel per input unit (one half for symmetric total length). */
  factor?: number;
  drive?: {tone:string; active:boolean; radius:number; arc?:{center:T.Vector2; a:T.Vector2; b:T.Vector2}};
  style?: "move" | "label" | "point";
  artwork?: string;
  axisLabel?: string;
  /** 3D Move has one rotation ring, selected by an axis or plane grip. */
  rotationAxis?: string;
  revolve?: {radius:number; side:number; symmetric:boolean; from?:number; evenSpacing?:boolean; compact?:boolean};
  axisSpan?: number;
  /** Prefer placing formula labels clear of the preview bodies. */
  labelBounds?: T.Box3[];
  /** Side 0 is the start offset. The taper uses the same projected basis for display and dragging. */
  extrude?: {side:number; sign:number; radius:number; arc?:{center:T.Vector2; a:T.Vector2; b:T.Vector2; extent:number}};
  edge?: {
    guide?: XYZ[]; section?: XYZ[]; hideStation?: boolean; toward?: XYZ; signed?: boolean; label?: XYZ;
    /** A mirrored grip shares the primary formula. Extension lines offset a gap in screen pixels. */
    opposite?: boolean; extension?: number;
    slide?: {point: XYZ; at: number}[];
    dimension?: {position:T.Vector2; axis:T.Vector2; scale:number; input:HTMLTextAreaElement};
    arc?: {center:T.Vector2; a:T.Vector2; b:T.Vector2; extent:number};
  };
  guideFrom?: XYZ;
  outline?: number[];
  value2?: number;
  activate?(): void;
  begin?(): void;
  inputs?: {
    element: HTMLElement; offset: [number, number];
    /** A viewport-spanning guide can project several points together on camera changes. */
    draw?(project: (point: XYZ) => T.Vector2): void;
  }[];
  /** Change the gesture direction without relocating the handle. */
  dragSign?: 1 | -1;
  maxStep?: number;
  min?: number;
  max?: number;
  change(value: number, second?: number): void;
  cancelOnEscape?: boolean;
  finish?(cancelled: boolean): void;
  reposition?: {
    start(event: PointerEvent): boolean;
    move(event: PointerEvent): void;
    finish(cancelled: boolean): void;
  };
};

/** Screen-sized 3D controls. Pointer capture takes precedence over camera orbit. */
export class ToolHandles {
  readonly group = new T.Group();
  private items: ToolHandle[] = [];
  private drag?: { handle: ToolHandle; pointer: number; start: T.Vector2; axis: T.Vector2; scale: number; step: number; value: number;
    slide?: {screen:T.Vector2; w:number; at:number}[];
    reposition?: boolean; requested?: number; requested2?: number; second?: number; plane?: { plane: T.Plane; start: T.Vector3 }; angular?: { center: T.Vector2; a: T.Vector2; b: T.Vector2; last: number; total: number } };
  private ray = new T.Raycaster();
  private labels = new Map<string, HTMLButtonElement>();

  constructor(private host: HTMLElement, private canvas: HTMLCanvasElement,
    private camera: () => T.Camera, private orbit: (enabled: boolean) => void, private render: () => void,
    public color: string, public edgeColor: string, public background: string) {
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const bounds = canvas.getBoundingClientRect();
      this.ray.setFromCamera(new T.Vector2((event.clientX - bounds.left) / bounds.width * 2 - 1,
        1 - (event.clientY - bounds.top) / bounds.height * 2), camera());
      const hit = this.ray.intersectObjects(this.group.children, true)[0];
      if (!hit) return;
      let object: T.Object3D | null = hit.object;
      while (object && !object.userData.handle) object = object.parent;
      let handle = object?.userData.handle as ToolHandle | undefined;
      if (handle?.revolve && object) {
        // Both sweeps use one track. Route a track drag to the corresponding signed side.
        const second = this.items.find(item => item.revolve?.side === 2);
        if (second) {
          const local = object.worldToLocal(hit.point);
          const angle = T.MathUtils.radToDeg(Math.atan2(local.y,local.x));
          if (handle.revolve.from !== undefined) {
            // Both sketch angles use the same zero. Take the nearest endpoint across the seam.
            if (Math.cos(T.MathUtils.degToRad(angle-second.value)) > Math.cos(T.MathUtils.degToRad(angle-handle.value))) handle = second;
          } else {
            const split = (Math.abs(handle.value) + 360 - Math.abs(second.value)) / 2;
            if (T.MathUtils.euclideanModulo(angle*Math.sign(handle.value),360) > split) handle = second;
          }
        }
      }
      if (handle) this.start(event, handle);
    }, true);
    canvas.addEventListener("pointermove", (event) => this.move(event), true);
    const stop = (event: PointerEvent) => {
      if (!this.drag || this.drag.pointer !== event.pointerId) return;
      if (event.type === "pointerup") this.move(event);
      event.stopImmediatePropagation();
      const handle = this.drag.handle;
      const reposition = this.drag.reposition;
      this.drag = undefined;
      this.orbit(true);
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      this.render();
      if (reposition) handle.reposition?.finish(event.type !== "pointerup");
      else handle.finish?.(event.type !== "pointerup");
    };
    canvas.addEventListener("pointerup", stop, true);
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !this.drag?.handle.cancelOnEscape) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      stop(new PointerEvent("pointercancel", {pointerId:this.drag.pointer}));
    }, true);
    canvas.addEventListener("pointercancel", stop, true);
    canvas.addEventListener("lostpointercapture", stop, true);
  }

  private project(point: T.Vector3, width=this.canvas.clientWidth, height=this.canvas.clientHeight): T.Vector2 {
    const p = point.clone().project(this.camera());
    return new T.Vector2((p.x + 1) * width / 2, (1 - p.y) * height / 2);
  }

  private mmPerPixel(point: T.Vector3): number {
    const camera = this.camera();
    if (camera instanceof T.OrthographicCamera) return (camera.top - camera.bottom) / camera.zoom / this.canvas.clientHeight;
    if (camera instanceof T.PerspectiveCamera) {
      const depth = -point.clone().applyMatrix4(camera.matrixWorldInverse).z;
      return 2 * Math.max(depth, camera.near) * Math.tan(T.MathUtils.degToRad(camera.fov / 2)) / this.canvas.clientHeight;
    }
    return 1;
  }

  private start(event: PointerEvent, handle: ToolHandle) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const origin = new T.Vector3(...handle.origin);
    const direction = new T.Vector3(...handle.direction);
    const tip = origin.clone().addScaledVector(direction, !handle.drive && handle.style !== "move" && handle.kind === "length" ? handle.value * (handle.factor ?? 1) : 0);
    const mm = this.mmPerPixel(tip);
    let axis = this.project(tip.clone().addScaledVector(direction, mm * 100)).sub(this.project(tip));
    // Looking along the axis, follow the same fallback direction as the arrow.
    const projected = axis.length();
    if (projected < 10) axis = handle.rotationAxis ? new T.Vector2(-1,1).normalize() : new T.Vector2(0, handle.edge?.opposite ? 1 : -(handle.extrude?.sign ?? 1));
    else axis.normalize();
    const scale = handle.edge?.dimension?.scale ?? (handle.kind === "angle" ? 1 : (projected < 10 ? mm : mm * 100 / projected) / (handle.factor ?? 1));
    if (handle.edge?.dimension) axis.copy(handle.edge.dimension.axis);
    if (handle.kind === "angle") axis = new T.Vector2(1, 0);
    this.drag = { handle, pointer: event.pointerId, start: new T.Vector2(event.clientX, event.clientY), axis, scale,
      step: Math.min(handle.maxStep ?? Infinity, handle.kind === "angle" ? 5 : lengthStep(scale, this.canvas.clientHeight, handle.unit, handle.value)), value: handle.value };
    this.drag.second = handle.value2;
    if (handle.edge?.slide) {
      // Keep the original chain and grip offset while preview updates replace the displayed handles.
      const {clientWidth:width,clientHeight:height}=this.canvas, camera=this.camera();
      this.drag.slide=handle.edge.slide.map(({point,at})=>{
        const v=new T.Vector4(...point,1).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
        return {screen:new T.Vector2((1+v.x/v.w)*width/2,(1-v.y/v.w)*height/2),w:v.w,at};
      });
    }
    if (handle.kind === "plane") {
      const plane = new T.Plane().setFromNormalAndCoplanarPoint(direction.clone().cross(new T.Vector3(...handle.tangent)).normalize(), origin);
      const bounds = this.canvas.getBoundingClientRect();
      this.ray.setFromCamera(new T.Vector2((event.clientX-bounds.left)/bounds.width*2-1,1-(event.clientY-bounds.top)/bounds.height*2),this.camera());
      const start = this.ray.ray.intersectPlane(plane,new T.Vector3());
      if (!start) { this.drag = undefined; return; }
      this.drag.plane = { plane, start };
    }
    if (event.altKey && handle.reposition) {
      if (!handle.reposition.start(event)) { this.drag = undefined; return; }
      this.drag.reposition = true;
    }
    if (handle.kind === "angle") {
      const bounds = this.canvas.getBoundingClientRect();
      const arc = handle.extrude?.arc ?? handle.edge?.arc ?? handle.drive?.arc;
      const center = (arc?.center.clone() ?? this.project(origin)).add(new T.Vector2(bounds.left, bounds.top));
      const a = arc?.a ?? this.project(origin.clone().addScaledVector(direction, mm * 42)).sub(this.project(origin));
      const b = arc?.b ?? this.project(origin.clone().addScaledVector(new T.Vector3(...handle.tangent), mm * 42)).sub(this.project(origin));
      if ((handle.rotationAxis || handle.revolve) && Math.abs(a.cross(b)) < .14 * 42 * 42) {
        a.set(42,0); b.set(0,handle.revolve?.side === 2 && handle.revolve.from === undefined ? 42 : -42);
      } else if (handle.revolve && this.camera() instanceof T.PerspectiveCamera) {
        // Remove the unequal perspective scaling of the two projected basis
        // vectors. The angle then follows the pointer around the entire ring.
        const view = this.camera().matrixWorldInverse;
        const depth = origin.clone().applyMatrix4(view).z;
        a.multiplyScalar(origin.clone().addScaledVector(direction,mm*42).applyMatrix4(view).z / depth);
        b.multiplyScalar(origin.clone().addScaledVector(new T.Vector3(...handle.tangent),mm*42).applyMatrix4(view).z / depth);
      }
      if (Math.abs(a.cross(b)) > 20) {
        const start = this.angle(new T.Vector2(event.clientX, event.clientY).sub(center), a, b);
        this.drag.angular = { center, a, b, last: start, total: 0 };
      }
    }
    this.orbit(false);
    this.canvas.setPointerCapture(event.pointerId);
    handle.begin?.();
    handle.activate?.();
  }

  private move(event: PointerEvent) {
    const drag = this.drag;
    if (!drag || drag.pointer !== event.pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (drag.reposition) { drag.handle.reposition!.move(event); this.render(); return; }
    if (drag.slide) {
      if(drag.requested===undefined && event.clientX===drag.start.x && event.clientY===drag.start.y)return;
      const cursor=this.project(new T.Vector3(...drag.handle.origin))
        .add(new T.Vector2(event.clientX,event.clientY).sub(drag.start));
      let best=Infinity, at=drag.value;
      for(let i=1;i<drag.slide.length;i++){
        const a=drag.slide[i-1], b=drag.slide[i], axis=b.screen.clone().sub(a.screen);
        if(axis.lengthSq()<1e-8)continue;
        const t=T.MathUtils.clamp(cursor.clone().sub(a.screen).dot(axis)/axis.lengthSq(),0,1);
        const distance=a.screen.clone().addScaledVector(axis,t).distanceToSquared(cursor);
        if(distance>=best)continue;
        best=distance;
        const fraction=t*a.w/((1-t)*b.w+t*a.w);
        at=T.MathUtils.lerp(a.at,b.at,fraction);
      }
      const value=T.MathUtils.clamp(Math.round(at*1000)/1000,drag.handle.min!,drag.handle.max!);
      if(value!==(drag.requested??drag.value)){drag.requested=value;drag.handle.change(value);}
      return;
    }
    if (drag.plane) {
      const bounds = this.canvas.getBoundingClientRect();
      this.ray.setFromCamera(new T.Vector2((event.clientX-bounds.left)/bounds.width*2-1,1-(event.clientY-bounds.top)/bounds.height*2),this.camera());
      const point = this.ray.ray.intersectPlane(drag.plane.plane,new T.Vector3());
      if (!point) return;
      const delta = point.sub(drag.plane.start);
      const x = drag.value + Math.round(delta.dot(new T.Vector3(...drag.handle.direction))/drag.step)*drag.step;
      const y = (drag.second ?? 0) + Math.round(delta.dot(new T.Vector3(...drag.handle.tangent))/drag.step)*drag.step;
      if ((x !== drag.requested || y !== drag.requested2) && (x !== drag.value || y !== drag.second || drag.requested !== undefined)) {
        drag.requested = x; drag.requested2 = y; drag.handle.change(x,y);
      }
      return;
    }
    let delta = new T.Vector2(event.clientX, event.clientY).sub(drag.start).dot(drag.axis) * drag.scale;
    if (drag.angular) {
      const { center, a, b } = drag.angular;
      const angle = this.angle(new T.Vector2(event.clientX, event.clientY).sub(center), a, b);
      drag.angular.total += Math.atan2(Math.sin(angle-drag.angular.last),Math.cos(angle-drag.angular.last));
      drag.angular.last = angle; delta = T.MathUtils.radToDeg(drag.angular.total);
    }
    if (drag.handle.revolve?.evenSpacing) {
      // The first copy sets the pitch. Keep one slot for the source and avoid a singularity at zero.
      const pitch = 360/(drag.value+1);
      const count = Math.max(drag.handle.min ?? 0,Math.round(360/Math.max(Math.min(pitch,1),pitch+delta))-1);
      if (count !== (drag.requested ?? drag.value)) { drag.requested = count; drag.handle.change(count); }
      return;
    }
    if ((drag.handle.revolve || drag.handle.edge || drag.handle.drive) && !delta && drag.value === drag.handle.value) return;
    let value = drag.handle.style === "move" ? drag.value + Math.round(delta / drag.step) * drag.step : Math.round((drag.value + delta * (drag.handle.dragSign ?? 1)) / drag.step) * drag.step;
    if (drag.handle.kind === "angle" && drag.handle.style !== "move") value = Math.max(drag.handle.min ?? -85, Math.min(drag.handle.max ?? 85, value));
    if (drag.handle.min !== undefined) value = Math.max(drag.handle.min, value);
    if (drag.handle.max !== undefined) value = Math.min(drag.handle.max, value);
    if (drag.handle.style === "move") {
      if (value !== drag.requested && (value !== drag.value || drag.requested !== undefined)) { drag.requested = value; drag.handle.change(value); }
      return;
    }
    if (value === drag.handle.value) return;
    drag.handle.value = value;
    const current = this.items.find((item) => item.id === drag.handle.id);
    if (current) current.value = value;
    if (current?.edge && current.inputs?.length) {
      for (const other of this.items) if (other.inputs === current.inputs) other.value = value;
    }
    drag.handle.change(value);
    this.render();
  }

  private angle(point: T.Vector2, a: T.Vector2, b: T.Vector2) {
    const determinant = a.cross(b);
    return Math.atan2(a.cross(point) / determinant, point.cross(b) / determinant);
  }

  private updateDrive(item: ToolHandle) {
    let label=this.labels.get(item.id);
    if(!label){
      label=document.createElement("button");
      label.type="button";
      label.className="tool-move-access drive-grip";
      label.dataset.handle=item.id;
      label.innerHTML=driveHandle;
      const current=()=>this.items.find(h=>h.id===item.id);
      label.onpointerdown=e=>{const h=current();if(h)this.start(e,h)};
      label.onfocus=()=>current()?.activate?.();
      label.onpointerenter=()=>{if(!this.drag)current()?.activate?.()};
      label.onkeydown=e=>{
        const h=current();if(!h)return;
        if(e.key==="Enter"||e.key===" "){
          e.preventDefault();h.inputs?.[0]?.element.querySelector("textarea")?.focus();
        }else if(["ArrowDown","ArrowUp","ArrowLeft","ArrowRight"].includes(e.key)){
          e.preventDefault();e.stopPropagation();
          const sign=e.key==="ArrowLeft"||e.key==="ArrowDown"?-1:1;
          h.change(T.MathUtils.clamp(h.value+sign*(h.kind==="angle"?5:1),h.min!,h.max!));
        }
      };
      this.labels.set(item.id,label);this.host.append(label);
    }
    const {tone,active,radius}=item.drive!;
    label.dataset.motion=tone;
    label.classList.toggle("active",active);
    label.setAttribute("aria-label",item.label);
    const origin=new T.Vector3(...item.origin),center=this.project(origin),mm=this.mmPerPixel(origin);
    const project=(v:XYZ)=>{
      const point=origin.clone().addScaledVector(new T.Vector3(...v),mm*42);
      const view=this.camera().matrixWorldInverse;
      const delta=this.project(point).sub(center).divideScalar(42);
      if(this.camera() instanceof T.PerspectiveCamera)
        delta.multiplyScalar(point.applyMatrix4(view).z/origin.clone().applyMatrix4(view).z);
      return delta;
    };
    const a=project(item.direction),b=project(item.tangent),turn=item.kind==="angle";
    if(turn){
      // Keep an edge-on ring aligned with the joint but wide enough to pick.
      // Use this same ellipse to recover angles during the drag.
      const area=a.cross(b);
      if(Math.abs(area)<.14){
        const change=(area>0?.14:-.14)-area;
        if(a.lengthSq()>b.lengthSq())b.addScaledVector(new T.Vector2(-a.y,a.x),change/a.lengthSq());
        else a.addScaledVector(new T.Vector2(b.y,-b.x),change/b.lengthSq());
      }
      item.drive!.arc={center,a:a.clone().multiplyScalar(radius),b:b.clone().multiplyScalar(radius)};
    }
    if(!turn&&a.length()<.1)a.set(0,-1);
    const ring=(angle:number)=>a.clone().multiplyScalar(radius*Math.cos(angle)).addScaledVector(b,radius*Math.sin(angle));
    const angle=T.MathUtils.degToRad(item.value);
    const end=turn?ring(angle):a.clone().normalize().multiplyScalar(128);
    const p=center.clone().add(end);
    const point=(v:T.Vector2)=>(v.x-end.x).toFixed(2)+" "+(v.y-end.y).toFixed(2);
    const from=T.MathUtils.degToRad(item.min!),to=T.MathUtils.degToRad(item.max!);
    const limited=to-from<2*Math.PI;
    const track=turn?"M"+Array.from({length:97},(_,i)=>point(ring(limited?from+(to-from)*i/96:i*Math.PI/48))).join(" L"):
      "M"+point(new T.Vector2())+" L0 0";
    const svg=label.querySelector("svg")!;
    for(const path of svg.querySelectorAll(".drive-track"))path.setAttribute("d",track);
    svg.querySelector(".drive-stops")!.setAttribute("d",turn&&limited?[from,to].map(t=>
      "M"+point(ring(t).multiplyScalar(.94))+" L"+point(ring(t).multiplyScalar(1.08))).join(" "):"");
    const pivot=svg.querySelector("circle")!;
    pivot.setAttribute("cx",String(-end.x));pivot.setAttribute("cy",String(-end.y));
    pivot.style.display=active?"":"none";
    svg.querySelector(".drive-back")!.setAttribute("d",turn?"":"M"+point(new T.Vector2())+" L"+point(end.clone().negate()));
    const forward=turn?ring(angle+Math.PI/2):end;
    svg.querySelector(".drive-tip")!.setAttribute("transform","rotate("+T.MathUtils.radToDeg(forward.angle())+")");
    label.hidden=Math.abs(origin.project(this.camera()).z)>1;
    label.style.left=p.x+"px";label.style.top=p.y+"px";
    if(item.inputs?.length)item.inputs[0].element.hidden=label.hidden;
    return {item,label,p,tip:undefined,mirror:undefined};
  }

  private updateMove(item: ToolHandle, knob?: T.Vector2) {
    const origin = new T.Vector3(...item.origin), u = new T.Vector3(...item.direction), v = new T.Vector3(...item.tangent);
    const degrees = item.revolve?.evenSpacing ? 360/(item.value+1) : item.value;
    const mm = this.mmPerPixel(origin), angle = item.kind === "angle" ? T.MathUtils.degToRad(degrees) : 0;
    const ring = !!(item.rotationAxis || item.revolve) && item.kind === "angle";
    let mirror: T.Vector2 | undefined;
    let group = this.group.children.find(node => node.userData.handle.id === item.id);
    if (!group) {
      group = new T.Group();
      const material = (role: "ink" | "fill" | "halo" | "pick") => {
        const result = new T.MeshBasicMaterial({color:role === "fill" ? this.color : this.edgeColor,side:T.DoubleSide,depthTest:false,depthWrite:false,transparent:true,opacity:role === "pick" ? 0 : 1});
        result.userData.role = role; return result;
      };
      const paths = item.revolve?.compact || item.revolve?.side === 2 ? [] : new SVGLoader().parse(item.artwork ?? (item.kind === "angle" ? moveRotate : item.kind === "plane" ? movePlane : moveAxis)).paths;
      for (const path of paths) {
        const style = path.userData!.style as StrokeStyle & { fill?: string; stroke?: string };
        if (style.fill && style.fill !== "none") {
          const fill = new T.Mesh(new T.ShapeGeometry(SVGLoader.createShapes(path)).scale(1,-1,1),material(style.fill === "#fff" ? "fill" : "ink"));
          fill.raycast = () => {}; group.add(fill);
        }
        if (style.stroke && style.stroke !== "none") {
          const curves = path.subPaths.map(subpath => subpath.getPoints(ring ? 96 : 12));
          const role = style.stroke === "#fff" ? "halo" : "ink";
          let line: T.Mesh;
          if (ring) {
            // Screen-space strokes keep the projected graduations legible at grazing angles.
            const segments = curves.flatMap(points => points.slice(1).flatMap((p,i) => [points[i].x,-points[i].y,0,p.x,-p.y,0]));
            const paint = new LineMaterial({
              linewidth:style.strokeWidth, depthTest:false, depthWrite:false, transparent:true,
            });
            paint.userData.role = role;
            line = new LineSegments2(new LineSegmentsGeometry().setPositions(segments), paint);
          } else {
            const parts = curves.map(points => SVGLoader.pointsToStroke(points,style));
            line = new T.Mesh(mergeGeometries(parts)!.scale(1,-1,1),material(role));
            parts.forEach(part => part.dispose());
          }
          line.raycast = () => {}; group.add(line);
          if (item.kind === "angle" && (path.userData!.node as SVGElement).id === "track") {
            for (const points of curves) group.add(new T.Mesh(SVGLoader.pointsToStroke(points,{...style,strokeWidth:16}).scale(1,-1,1),material("pick")));
          }
        }
      }
      if (item.kind === "plane") group.add(new T.Mesh(new T.PlaneGeometry(28,28).translate(20,20,0),material("pick")));
      if (item.kind === "length") {
        const hit = item.rotationAxis ? new T.PlaneGeometry(94,16).translate(58,0,0) : new T.PlaneGeometry(42,28).translate(92,0,0);
        group.add(new T.Mesh(hit,material("pick")));
      }
      group.children.forEach((node, i) => { node.renderOrder = ring ? 10+i : 20+i; });
      if (item.axisLabel && !item.rotationAxis) {
        const guide = dashedLine([12,0,0,73,0,0], {linewidth:1.15, dashSize:2, gapSize:5, depthTest:false});
        guide.renderOrder = 17; group.add(guide);
      }
      if (ring) {
        const zero = dashedLine([0,0,0,moveRingRadius,0,0], {linewidth:1.2, dashSize:4, gapSize:4, depthTest:false});
        const segments = Array.from({length:360},(_,i) => [i,i+1].flatMap(n => {
          const a = T.MathUtils.degToRad(n);
          return [moveRingRadius*Math.cos(a),moveRingRadius*Math.sin(a),0];
        })).flat();
        const options = {depthTest:false, depthWrite:false, transparent:true};
        const ray = new LineSegments2(new LineSegmentsGeometry().setPositions([0,0,0,moveRingRadius,0,0]),new LineMaterial({...options,linewidth:1.3}));
        const outline = new LineSegments2(new LineSegmentsGeometry().setPositions(segments),new LineMaterial({...options,linewidth:4.2}));
        const sweep = new LineSegments2(new LineSegmentsGeometry().setPositions(segments),new LineMaterial({...options,linewidth:2.25}));
        sweep.material.userData.role = "fill";
        for (const [i,part] of [zero,ray,outline,sweep].entries()) {
          part.renderOrder = 15+i; part.raycast = () => {}; group.add(part);
        }
        zero.visible = item.revolve?.side !== 2;
        group.userData.turn = {ray,outline,sweep};
        if (item.revolve?.side === 1) {
          const otherRay = dashedLine([0,0,0,moveRingRadius,0,0], {linewidth:1.3, dashSize:3, gapSize:4, depthTest:false});
          const otherSweep = new LineSegments2(new LineSegmentsGeometry().setPositions(segments),new LineMaterial({...options,linewidth:3}));
          otherRay.renderOrder = 15; otherSweep.renderOrder = 16;
          otherSweep.raycast = () => {};
          group.add(otherRay,otherSweep);
          Object.assign(group.userData.turn, {otherRay,otherSweep});
        }
      }
      if (item.artwork && item.kind === "angle") {
        const zero = dashedLine([0,0,0,64,0,0], {linewidth:1.1, dashSize:3, gapSize:4, depthTest:false});
        const ray = new T.Mesh(new T.PlaneGeometry(24,1.3).translate(52,0,0), material("ink"));
        const sweep = new T.Mesh(new T.RingGeometry(54.2,55.8,360), material("ink"));
        ray.rotation.z = Math.PI/4;
        const ring = dashedLine(Array.from({length:120},(_,i) => [i,i+1].flatMap(n => {
          const a = n*Math.PI/60;
          return [64*Math.cos(a),64*Math.sin(a),0];
        })).flat(), {linewidth:1, dashSize:3, gapSize:4, depthTest:false, opacity:0.55});
        for (const part of [zero,ray,sweep,ring]) { part.renderOrder=18; part.raycast=()=>{}; group.add(part); }
        group.userData.rotation = {zero,ray,sweep,ring};
      }
      this.group.add(group);
    }
    group.userData.handle = item;
    group.position.copy(origin); group.scale.setScalar(mm);
    const anchor = origin.clone();
    if (item.rotationAxis || item.revolve) {
      const center = this.project(origin);
      if (item.kind === "length") {
        // Keep the shaft and ribs facing the camera, including in an axial view.
        const axis = this.project(origin.clone().addScaledVector(u,mm*100)).sub(center);
        if (axis.length() < 10) axis.set(-1,1);
        axis.normalize();
        const short = knob && center.clone().addScaledVector(axis,105).distanceTo(knob) < 29;
        group.scale.x *= short ? .75 : 1;
        group.quaternion.copy(this.camera().quaternion);
        group.rotateZ(Math.atan2(-axis.y,axis.x));
        u.set(1,0,0).applyQuaternion(group.quaternion);
        anchor.addScaledVector(u,group.scale.x*95);
      } else {
        const a = this.project(origin.clone().addScaledVector(u,mm*42)).sub(center);
        const b = this.project(origin.clone().addScaledVector(v,mm*42)).sub(center);
        const edgeOn = Math.abs(a.cross(b)) < .14 * 42 * 42;
        if (item.kind === "angle") {
          if (edgeOn) {
            u.set(1,0,0).applyQuaternion(this.camera().quaternion);
            v.set(0,item.revolve?.side === 2 && item.revolve.from === undefined ? -1 : 1,0).applyQuaternion(this.camera().quaternion);
          }
          const {ray,outline,sweep,otherRay,otherSweep} = group.userData.turn;
          // Leave space outside the profile for the sweep, within a readable screen size.
          const maxRadius = Math.max(132,Math.min(240,this.canvas.clientWidth*.35,this.canvas.clientHeight*.33));
          const radius = item.revolve?.compact
            ? T.MathUtils.clamp(item.revolve.radius/mm,96,Math.min(165,maxRadius)) * (item.revolve.side===2 ? .72 : 1)
            : item.revolve ? T.MathUtils.clamp(item.revolve.radius/mm+42,132,maxRadius) : moveRingRadius;
          group.scale.setScalar(mm * radius / moveRingRadius);
          ray.rotation.z = angle;
          const from = item.revolve?.from ?? 0;
          for (const part of [outline,sweep]) {
            part.rotation.z = Math.min(T.MathUtils.degToRad(from),angle);
            part.geometry.instanceCount = Math.min(360,Math.round(Math.abs(degrees-from)));
          }
          anchor.addScaledVector(u,mm*radius*Math.cos(angle)).addScaledVector(v,mm*radius*Math.sin(angle));
          if (otherSweep) {
            otherRay.visible = otherSweep.visible = !!item.revolve?.symmetric;
            if (otherSweep.visible) {
              otherRay.rotation.z = -angle;
              otherSweep.rotation.z = Math.min(0,-angle);
              otherSweep.geometry.instanceCount = sweep.geometry.instanceCount;
              mirror = this.project(anchor.clone().addScaledVector(v,-2*mm*radius*Math.sin(angle)));
            }
          }
        } else {
          // A plane seen edge-on has no unique drag intersection.
          group.visible = !edgeOn;
          for (const node of group.children) node.layers.mask = edgeOn ? 0 : 1;
          const sx = mm*42/Math.max(1,a.length()), sy = mm*42/Math.max(1,b.length());
          group.scale.set(sx,sy,mm);
          // Use the opposite quadrant of the same plane if the third arrow bisects the grip.
          const normal = u.clone().cross(v);
          if (normal.y < 0) normal.negate();
          const third = this.project(origin.clone().addScaledVector(normal,mm*100)).sub(center);
          const offset = a.normalize().multiplyScalar(31).addScaledVector(b.normalize(),31);
          const flip = third.length() >= 10 && offset.dot(third) > 0 && Math.abs(offset.cross(third.normalize())) < 20;
          const along = flip ? -31 : 31;
          anchor.addScaledVector(u,along*sx).addScaledVector(v,along*sy);
          group.position.copy(anchor).addScaledVector(u,-20*sx).addScaledVector(v,-20*sy);
        }
        group.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(u,v,u.clone().cross(v)));
      }
    } else {
      group.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(u,v,u.clone().cross(v))).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0,0,1),angle));
      if (item.kind === "angle") anchor.addScaledVector(u,mm*64*Math.cos(Math.PI/4+angle)).addScaledVector(v,mm*64*Math.sin(Math.PI/4+angle));
      else if (item.kind === "plane") anchor.addScaledVector(u,mm*20).addScaledVector(v,mm*20);
      else anchor.addScaledVector(u,mm*96);
    }
    if (group.userData.rotation) {
      const {zero,ray,sweep,ring} = group.userData.rotation;
      zero.visible = ray.visible = sweep.visible = !!item.inputs?.length;
      zero.rotation.z = Math.PI/4-angle;
      sweep.rotation.z = Math.PI/4-Math.max(0,angle);
      sweep.geometry.setDrawRange(0, 6*Math.min(360,Math.round(Math.abs(item.value))));
      ring.visible = this.drag?.handle.id === item.id;
    }
    for (const node of group.children) if (node instanceof T.Mesh) {
      const role = node.material.userData.role;
      node.material.color.set(role === "fill" ? this.color : role === "halo" ? this.background : this.edgeColor);
      if (role === "fill" && item.rotationAxis && item.kind !== "angle" && item.axisLabel !== item.rotationAxis && !item.inputs?.length)
        node.material.color.lerp(new T.Color(this.background),.4);
    }
    const p = this.project(anchor);
    let label = this.labels.get(item.id);
    if (!label) {
      label = document.createElement("button"); label.type = "button"; label.className = "tool-move-access"; label.dataset.handle = item.id;
      if (ring) label.classList.add("move-ring-grip");
      if (item.revolve?.side === 1) label.append(document.createElement("span"));
      label.onpointerdown = event => { const current = this.items.find(h => h.id === item.id); if (current) this.start(event,current); };
      label.onfocus = () => this.items.find(h => h.id === item.id)?.activate?.();
      label.onkeydown = event => {
        const handle = this.items.find(h => h.id === item.id);
        if (handle?.revolve && ["ArrowUp","ArrowRight","ArrowDown","ArrowLeft"].includes(event.key)) {
          event.preventDefault(); event.stopPropagation();
          const step = (event.key === "ArrowUp" || event.key === "ArrowRight" ? 1 : -1) * (handle.revolve.evenSpacing ? 1 : 5);
          handle.change(T.MathUtils.clamp(handle.value+step,handle.min!,handle.max!));
          return;
        }
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault(); event.stopPropagation(); handle?.activate?.();
        const element = this.items.find(h => h.id === item.id)?.inputs?.[0]?.element;
        const field = element instanceof HTMLTextAreaElement ? element : element?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
        field?.focus(); field?.select();
      };
      this.labels.set(item.id,label); this.host.append(label);
    }
    label.dataset.tooltip = item.label; label.setAttribute("aria-label",item.label);
    label.style.left = p.x+"px"; label.style.top = p.y+"px"; label.hidden = !group.visible || anchor.clone().project(this.camera()).z > 1;
    if (item.revolve) {
      label.classList.toggle("mirrored", !!mirror && mirror.distanceTo(p)>19);
      if (mirror) {
        label.style.setProperty("--mirror-x", (mirror.x-p.x)+"px");
        label.style.setProperty("--mirror-y", (mirror.y-p.y)+"px");
      }
      const input = item.inputs![0], center = this.project(origin);
      input.element.hidden = label.hidden;
      input.offset = [(p.x < center.x ? -1 : 1)*(input.element.offsetWidth/2+20),p.y < center.y ? -26 : 26];
      if (item.revolve.side === 1) {
        const zero = this.project(origin.clone().addScaledVector(u,group.scale.x*moveRingRadius));
        label.style.setProperty("--zero-x", (zero.x-p.x)+"px");
        label.style.setProperty("--zero-y", (zero.y-p.y)+"px");
        label.classList.toggle("sweep-zero",zero.distanceTo(p)>16);
      }
    }
    return {item, label, p, mirror, tip:item.axisLabel ? this.project(anchor.addScaledVector(u,mm*20)) : undefined};
  }

  /** Place screen-facing labels after all grips have been projected. */
  private layoutMove(grips: ReturnType<ToolHandles["updateMove"]>[]) {
    const bounds = this.canvas.getBoundingClientRect();
    const blocked = [...document.querySelectorAll(".ribbon, #scene-browser, #tool-panel, .view-top, .view-bottom")]
      .flatMap(el => [...el.getClientRects()]).map(r => new DOMRect(r.left-bounds.left,r.top-bounds.top,r.width,r.height));
    const center = this.project(new T.Vector3(...grips[0].item.origin));
    const solids = this.items.find(item => item.labelBounds)?.labelBounds;
    const occupied: DOMRect[] = [];
    if (solids?.length) {
      const camera = this.camera(), view = new T.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      const box = new T.Box3();
      for (const solid of solids) {
        const {min,max} = box.copy(solid).applyMatrix4(view);
        occupied.push(new DOMRect((1+min.x)*bounds.width/2,(1-max.y)*bounds.height/2,
          (max.x-min.x)*bounds.width/2,(max.y-min.y)*bounds.height/2));
      }
    }
    // Keep Scale reachable when its bounding corner passes under the ribbon or off screen.
    for (const {item, p, label} of grips) {
      if (item.id !== "sketch-scale") continue;
      const axis = p.clone().sub(center).normalize();
      const reach = p.distanceTo(center);
      const limit = Math.min(reach, center.distanceTo(new T.Vector2(bounds.width/2,bounds.height/2)) + Math.hypot(bounds.width,bounds.height)/2);
      for (let d=limit; d>=40 && d>limit-Math.hypot(bounds.width,bounds.height); d-=6) {
        const q = center.clone().addScaledVector(axis,d);
        if (q.x<20 || q.y<20 || q.x>bounds.width-20 || q.y>bounds.height-20 ||
          blocked.some(r=>q.x>r.left-20 && q.x<r.right+20 && q.y>r.top-20 && q.y<r.bottom+20)) continue;
        if (d<reach) {
          p.copy(q);
          label.style.left=p.x+"px"; label.style.top=p.y+"px";
          for (const line of label.querySelectorAll(".edge-axis line")) line.setAttribute("y2",String(d));
        }
        break;
      }
    }
    // At a closed turn both endpoints coincide. Keep the second grip on its
    // angular ray while separating the two pointer targets.
    const second = grips.find(g => g.item.revolve?.side === 2);
    if (second) {
      const {p,label} = second;
      const axis = p.clone().sub(center).normalize();
      const delta = p.clone().sub(grips[0].p);
      const shift = Math.sqrt(Math.max(0, 30**2 - delta.cross(axis)**2)) - delta.dot(axis);
      const extend = delta.length() < 30;
      label.classList.toggle("sweep-extended",extend);
      if (extend) {
        p.addScaledVector(axis,shift);
        label.style.left = p.x+"px"; label.style.top = p.y+"px";
        label.style.setProperty("--sweep-leader",shift+"px");
        label.style.setProperty("--sweep-angle",axis.angle()+"rad");
      }
    }
    // Keep axis captions clear of the projected control net.
    if (grips[0].item.id.startsWith("surface-move-")) {
      for (const item of this.items) {
        if (!item.id.startsWith("surface-pole-")) continue;
        const p = this.project(new T.Vector3(...item.origin));
        blocked.push(new DOMRect(p.x - 8, p.y - 8, 16, 16));
      }
    }
    for (const p of [center, ...grips.filter(g => !g.label.hidden).map(g => g.p)]) blocked.push(new DOMRect(p.x-13,p.y-13,26,26));
    for (const {item,p} of grips) {
      if ((!item.extrude && !item.edge) || item.edge?.dimension) continue;
      const arc = item.extrude?.arc ?? item.edge?.arc;
      if (arc) {
        for (let d=item.edge?0:-arc.extent; d<=arc.extent; d+=10) {
          const angle = T.MathUtils.degToRad(d);
          const pt = arc.center.clone().addScaledVector(arc.a, Math.cos(angle)).addScaledVector(arc.b, Math.sin(angle));
          blocked.push(new DOMRect(pt.x-5,pt.y-5,10,10));
        }
        blocked.push(new DOMRect(arc.center.x-6,arc.center.y-6,12,12));
        const mid = arc.center.clone().lerp(p,.5);
        blocked.push(new DOMRect(mid.x-8,mid.y-8,16,16));
      } else {
        const origin = this.project(new T.Vector3(...item.origin));
        blocked.push(new DOMRect(origin.x-12,origin.y-12,24,24));
        const mid = origin.lerp(p,.65);
        blocked.push(new DOMRect(mid.x-10,mid.y-10,20,20));
      }
    }
    if (grips[0].item.rotationAxis || grips[0].item.revolve) {
      const {mirror} = grips[0];
      if (mirror) blocked.push(new DOMRect(mirror.x-12,mirror.y-12,24,24));
      const source = this.items.find(item => item.style === "point")?.guideFrom;
      if (source) {
        const p = this.project(new T.Vector3(...source));
        blocked.push(new DOMRect(p.x-10,p.y-10,20,20));
      }
      for (const {item,p} of grips) if (item.axisLabel) {
        const mid = center.clone().lerp(p,.55);
        blocked.push(new DOMRect(mid.x-10,mid.y-10,20,20));
      }
      const ring = this.group.children.find(node => node.userData.turn)!;
      ring.updateMatrix();
      for (let i=0; i<48; i++) {
        const angle = i*Math.PI/24;
        const p = this.project(new T.Vector3(moveRingRadius*Math.cos(angle),moveRingRadius*Math.sin(angle),0).applyMatrix4(ring.matrix));
        blocked.push(new DOMRect(p.x-6,p.y-6,12,12));
      }
    }
    const fits = (x:number,y:number,w:number,h:number,regions=blocked) =>
      x-w/2 >= 4 && y-h/2 >= 4 && x+w/2 <= bounds.width-4 && y+h/2 <= bounds.height-4 &&
      !regions.some(r => x+w/2+2>r.left && x-w/2-2<r.right && y+h/2+2>r.top && y-h/2-2<r.bottom);
    for (const {item, label, p, tip} of grips) {
      if (!tip) continue;
      const direction = tip.sub(p).normalize();
      const positions = item.rotationAxis ? [[28,0],[0,-25],[0,25],[-15,-24],[-15,24]] : [[20,0],[0,-25],[0,25]];
      const [x,y] = positions.map(([along,across]) =>
        [p.x+direction.x*along-direction.y*across,p.y+direction.y*along+direction.x*across])
        .find(([x,y]) => fits(x,y,9,9)) ?? [p.x+direction.x*20,p.y+direction.y*20];
      label.dataset.axis = item.axisLabel;
      label.style.setProperty("--axis-x",(x-p.x)+"px");
      label.style.setProperty("--axis-y",(y-p.y)+"px");
      blocked.push(new DOMRect(x-9,y-9,18,18));
    }
    for (const {item,p,label} of grips) {
      if (!item.inputs?.length || item.edge?.opposite) continue;
      const fields = item.inputs.map(({element}) => element);
      const w = Math.max(...fields.map(el => el.offsetWidth));
      const h = fields.reduce((size,el) => size+el.offsetHeight+5,-5);
      const [dx,dy] = item.inputs[0].offset;
      const side = p.x < center.x ? -1 : 1;
      const away = side*(w/2+20);
      const options = [[dx,dy],[away,dy],[-away,dy],[0,h/2+26],[0,-h/2-26],
        [away,0],[-away,0],[away,42],[-away,42],...(item.extrude || item.edge ? [[away,-42],[-away,-42]] : []),[0,104],[0,-104],
        [2*away,0],[-2*away,0],[away,104],[-away,104],[away,-104],[-away,-104],
        [0,150],[0,-150],[3*away,0],[-3*away,0]].map(([x,y]) => [
          Math.max(w/2+4,Math.min(bounds.width-w/2-4,p.x+x)),
          Math.max(h/2+4,Math.min(bounds.height-h/2-4,p.y+y)),
        ]);
      const clear = occupied.length ? options.find(([x,y]) => fits(x,y,w,h) && fits(x,y,w,h,occupied)) : undefined;
      const [x,y] = clear ?? options.find(([x,y]) => fits(x,y,w,h)) ?? options[0];
      if (item.extrude || item.revolve || item.edge) blocked.push(new DOMRect(x-w/2,y-h/2,w,h));
      if (item.edge && !item.edge.dimension) {
        const guide=label.querySelector<SVGLineElement>(".edge-leader")!;
        const dx=x-p.x, dy=y-p.y;
        const gap=Math.hypot(Math.max(0,Math.abs(dx)-w/2),Math.max(0,Math.abs(dy)-h/2));
        guide.style.display=item.edge.slide || gap>36?"":"none";
        guide.setAttribute("x2",String(dx));guide.setAttribute("y2",String(dy));
      }
      let top = y-h/2;
      for (const element of fields) {
        element.style.left = x+"px";
        element.style.top = top+element.offsetHeight/2+"px";
        top += element.offsetHeight+5;
      }
    }
  }

  set(items: ToolHandle[]) {
    const previousItems = this.items;
    this.items = items;
    // Sketch fields stay in their live formula container across tool switches.
    const fields = new Set(items.flatMap(item => item.inputs?.filter(input => !input.element.closest(".sketch-live-dimensions") && (item.style !== "move" || item.rotationAxis || input.element.classList.contains("tool-handle-input"))).map(input => input.element) ?? []));
    for (const item of previousItems) {
      for (const { element } of item.inputs ?? []) if (!element.closest(".sketch-live-dimensions") && (item.style !== "move" || item.rotationAxis || element.classList.contains("tool-handle-input")) && !fields.has(element)) element.remove();
    }
    for (const element of fields) if (element.parentElement !== this.host) this.host.append(element);
    if (this.drag && !items.some((item) => item.id === this.drag!.handle.id)) {
      this.drag = undefined;
      this.orbit(true);
    }
    for (const group of [...this.group.children]) {
      const previous = group.userData.handle as ToolHandle;
      const current = items.find(item => item.id === previous.id);
      if (current && current.revolve?.side !== previous.revolve?.side) {
        // A single placement promotes the start grip to owner of the track and zero marker.
        this.labels.get(previous.id)?.remove();
        this.labels.delete(previous.id);
      } else if (current && current.kind === previous.kind && current.style === previous.style && current.artwork === previous.artwork && current.outline === previous.outline) continue;
      group.traverse((object) => {
        if (object instanceof T.Mesh || object instanceof T.Line) {
          object.geometry.dispose();
          object.material.dispose();
        }
      });
      group.removeFromParent();
    }
    for (const [id, label] of this.labels) if (!items.some((item) => item.id === id)) { label.remove(); this.labels.delete(id); }
  }

  update() {
    const occupied: { x: number; y: number; width: number; height: number }[] = [];
    const grips: ReturnType<ToolHandles["updateMove"]>[] = [];
    const ring = this.items.find(item => item.rotationAxis && item.kind === "angle");
    if (ring) grips.push(this.updateMove(ring));
    for (const supplied of this.items) {
      if (supplied === ring) continue;
      if (supplied.drive) { grips.push(this.updateDrive(supplied)); continue; }
      if (supplied.style === "point") {
        const origin = new T.Vector3(...supplied.origin), p = this.project(origin);
        if (supplied.outline?.length) {
          let outline = this.group.children.find(node => node.userData.handle.id === supplied.id) as LineSegments2 | undefined;
          if (!outline) {
            outline = supplied.axisSpan !== undefined
              ? new LineSegments2(new LineSegmentsGeometry().setPositions(supplied.outline),
                  new LineMaterial({linewidth:1.9, depthTest:false, depthWrite:false, transparent:true}))
              : dashedLine(supplied.outline, {linewidth:1.55, dashSize:5, gapSize:4, depthTest:false});
            outline.raycast = () => {};
            outline.renderOrder = 17;
            this.group.add(outline);
          }
          outline.userData.handle = supplied;
          if (supplied.guideFrom) outline.position.copy(origin).sub(new T.Vector3(...supplied.guideFrom));
          outline.material.color.set(getComputedStyle(supplied.inputs![0].element).color);
        }
        for (const {element,draw} of supplied.inputs ?? []) {
          if (draw) {
            const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
            draw(point => this.project(new T.Vector3(...point), width, height));
            continue;
          }
          if (supplied.kind === "plane" && element instanceof HTMLButtonElement) {
            element.dataset.handle = supplied.id;
            // Only two-coordinate points drag. Capturing a pivot click sends it to the canvas.
            element.onpointerdown = supplied.value2 !== undefined ? event => this.start(event, supplied) : null;
          }
          element.style.left = p.x+"px";
          element.style.top = p.y+"px";
          element.hidden = origin.clone().project(this.camera()).z > 1;
          if (supplied.axisSpan !== undefined) {
            const mm = this.mmPerPixel(origin);
            const axis = this.project(origin.clone().addScaledVector(new T.Vector3(...supplied.direction),mm*100)).sub(p);
            const guide = element.querySelector<HTMLElement>(".revolve-axis")!;
            guide.hidden = axis.length() < 5;
            const span = Math.max(186, supplied.axisSpan/mm+64) * axis.length()/100;
            guide.style.setProperty("--axis-length", 2*Math.min(span, this.canvas.clientHeight*.36, 200)+"px");
            guide.style.setProperty("--axis-angle",axis.angle()+"rad");
          }
          if (supplied.guideFrom) {
            const delta = this.project(new T.Vector3(...supplied.guideFrom)).sub(p);
            element.classList.toggle("displaced", delta.length() > 19);
            element.style.setProperty("--guide-length",delta.length()+"px");
            element.style.setProperty("--guide-angle",delta.angle()+"rad");
          }
        }
        continue;
      }
      if (supplied.style === "label") {
        const origin = new T.Vector3(...supplied.origin), p = this.project(origin);
        for (const { element, offset } of supplied.inputs ?? []) {
          const width = element.offsetWidth || 112, height = element.offsetHeight || 24;
          const x = Math.max(width/2+4, Math.min(this.canvas.clientWidth-width/2-4, p.x+offset[0]));
          let y = Math.max(height/2+4, Math.min(this.canvas.clientHeight-height/2-4, p.y+offset[1]));
          for (let attempt = 0; attempt < this.items.length; ++attempt) {
            if (!occupied.some(b => Math.abs(b.x-x) < (b.width+width)/2+4 && Math.abs(b.y-y) < (b.height+height)/2+4)) break;
            const next = y + height + 6;
            y = next < this.canvas.clientHeight-height/2-4 ? next : Math.max(height/2+4, p.y-(attempt+1)*(height+6));
          }
          occupied.push({x,y,width,height});
          element.style.left = x+"px"; element.style.top = y+"px";
          element.hidden = origin.clone().project(this.camera()).z > 1;
        }
        continue;
      }
      if (supplied.style === "move") { grips.push(this.updateMove(supplied, ring ? grips[0].p : undefined)); continue; }
      const previewDriven = supplied.edge || supplied.revolve?.evenSpacing || supplied.revolve?.from !== undefined ||
        supplied.id === "surface-extend-distance";
      const item = this.drag?.handle.id === supplied.id && !this.drag.reposition && !previewDriven ? this.drag.handle : supplied;
      if (item.revolve) { grips.push(this.updateMove(item)); continue; }
      const origin = new T.Vector3(...item.origin), direction = new T.Vector3(...item.direction).normalize();
      const tip = origin.clone().addScaledVector(direction, item.kind === "length" ? item.value * (item.factor ?? 1) : 0);
      const mm = this.mmPerPixel(tip);
      const dimension = item.id.startsWith("slot-") || item.id.startsWith("pin-");
      const crosshair = dimension && (item.factor === .5 || item.id === "pin-depth");
      let control = this.labels.get(item.id);
      if ((item.inputs?.length || item.edge?.dimension) && !control) {
        control = document.createElement("button");
        control.type = "button";
        control.className = "tool-move-access";
        control.dataset.handle = item.id;
        if (item.edge) {
          control.classList.add("edge-grip");
          control.classList.toggle("dimension-grip",!!item.edge.dimension);
          control.classList.toggle("move-ring-grip",item.kind==="angle");
          if(item.edge.slide)control.classList.add(item.id.startsWith("sweep-")?"sweep-position":item.id==="construction-position" || item.id==="pattern-distance"?"path-position":"fillet-position");
          control.innerHTML=item.artwork!;
          if (item.id.startsWith("sketch-") || crosshair) {
            const station = control.querySelector(".edge-station")!;
            station.innerHTML = sketchPivot;
            const svg = station.querySelector("svg")!;
            svg.setAttribute("x","-12"); svg.setAttribute("y","-12");
            svg.setAttribute("width","24"); svg.setAttribute("height","24");
          }
        }
        if (item.extrude) {
          control.classList.add("extrude-grip");
          control.classList.toggle("move-ring-grip", item.kind === "angle");
          control.innerHTML = item.artwork!;
        }
        control.onpointerdown = (event) => { const current = this.items.find((h) => h.id === item.id); if (current) this.start(event, current); };
        control.onkeydown = (event) => {
          const current = this.items.find((h) => h.id === item.id);
          if (current && ["Enter", " "].includes(event.key)) {
            event.preventDefault(); event.stopPropagation();
            const element = current.inputs?.[0]?.element;
            const field = current.edge?.dimension?.input ?? element?.querySelector("textarea") ?? element;
            if(current.edge)current.activate?.();
            field?.focus();
            if (field instanceof HTMLTextAreaElement) field.select();
            return;
          }
          if (!current || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
          event.preventDefault();
          const factor = current.unit === "scalar" ? current.factor ?? 1 : 1;
          const step = current.edge?.slide ? .01 : current.kind === "angle" ? 5 : lengthStep(this.mmPerPixel(new T.Vector3(...current.origin)) / factor, this.canvas.clientHeight, current.unit, current.value);
          const increment = Math.min(current.maxStep ?? Infinity,step);
          current.change(current.value + (["ArrowUp", "ArrowRight"].includes(event.key) ? increment : -increment));
        };
        this.labels.set(item.id, control);
        this.host.append(control);
      }
      if (control) {
        control.dataset.tooltip = item.label;
        control.setAttribute("aria-label", "Drag " + item.label);
      }
      if (item.edge?.dimension && control) {
        const {axis,position:p}=item.edge.dimension;
        control.querySelector(".edge-axis")!.setAttribute("transform","rotate("+T.MathUtils.radToDeg(Math.atan2(axis.x,-axis.y))+")");
        control.style.left=p.x+"px";control.style.top=p.y+"px";
        control.hidden=origin.clone().project(this.camera()).z>1;
        for(const input of item.inputs??[])input.element.hidden=control.hidden;
        grips.push({item,label:control,p,tip:undefined,mirror:undefined});
        continue;
      }
      if (item.edge && control) {
        const edge=item.edge, input=item.inputs![0], center=this.project(origin);
        const p=center.clone(), axis=this.project(origin.clone().addScaledVector(direction,mm*100)).sub(center);
        if(axis.length()<10)axis.set(0,edge.opposite?1:-1);
        axis.normalize();
        const gap=input.element.offsetWidth/2+18;
        if(edge.slide){
          control.querySelector(".edge-axis")!.setAttribute("transform","rotate("+T.MathUtils.radToDeg(axis.angle())+")");
          input.offset=!control.classList.contains("fillet-position") && Math.abs(axis.y)>Math.abs(axis.x)
            ? [gap+20,0] : [0,-49];
        }else if(item.kind==="angle"){
          // A face-relative protractor stays circular when the bevel is viewed edge-on.
          const other=this.project(origin.clone().addScaledVector(new T.Vector3(...item.tangent),mm*100)).sub(center);
          const hand=axis.cross(other)<0?-1:1;
          const a=axis.clone().multiplyScalar(78), b=new T.Vector2(-a.y,a.x).multiplyScalar(hand);
          edge.arc={center,a,b,extent:item.id === "pin-taper" ? 90 : 180};
          const angle=T.MathUtils.degToRad(item.value);
          p.addScaledVector(a,Math.cos(angle)).addScaledVector(b,Math.sin(angle));
          control.querySelector(".chamfer-arc")!.setAttribute("transform",
            "translate("+(center.x-p.x)+" "+(center.y-p.y)+") rotate("+T.MathUtils.radToDeg(axis.angle())+") scale(1 "+hand+")");
          control.querySelector(".chamfer-sweep")!.setAttribute("stroke-dasharray",item.value+" 360");
          control.querySelector(".chamfer-ray")!.setAttribute("transform","rotate("+item.value+")");
          input.offset=[p.x<center.x?-gap:gap,0];
        }else{
          if(item.dragSign === -1 || edge.signed && item.value<0)axis.negate();
          const end=this.project(tip);
          const extent=end.clone().sub(center).dot(axis);
          const reach=item.dragSign === -1 ? 40 : Math.max(dimension ? 46 : 40,(dimension ? 34 : 27)+extent);
          p.addScaledVector(axis,reach);
          // Closed seams, adjacent stations and foreshortened faces may project to one point.
          const across=new T.Vector2(-axis.y,axis.x);
          if (edge.extension) {
            const offset=across.clone().multiplyScalar(edge.extension);
            p.add(offset);
            const marks=control.querySelector(".edge-extensions")!;
            marks.removeAttribute("display");
            for (const [i,point] of [center,end].entries()) {
              const mark=marks.children[i];
              mark.setAttribute("transform","translate("+(point.x-p.x)+" "+(point.y-p.y)+")");
              for (const line of mark.querySelectorAll("line")) {
                line.setAttribute("x2",String(offset.x));
                line.setAttribute("y2",String(offset.y));
              }
            }
            center.add(offset);
          }
          for(let lane=1;lane<=grips.length && grips.some(g=>g.p.distanceTo(p)<30);lane++){
            p.copy(center).addScaledVector(axis,reach).addScaledVector(across,(lane%2?1:-1)*Math.ceil(lane/2)*34);
          }
          const shaft=control.querySelector(".edge-axis")!;
          shaft.setAttribute("transform","rotate("+T.MathUtils.radToDeg(Math.atan2(axis.x,-axis.y))+")");
          const grid = item.id.startsWith("sketch-pattern-") || item.id.startsWith("solid-pattern-");
          if (item.id.startsWith("sketch-offset") || grid || dimension) {
            for (const tick of shaft.querySelectorAll<SVGPathElement>(".edge-tick path")) {
              tick.setAttribute("transform","translate(0 "+(reach-extent-27)+")");
              if (dimension) tick.style.display = extent < (crosshair ? 13 : 7) ? "none" : "";
            }
          }
          for(const line of shaft.querySelectorAll("line")){
            line.setAttribute("y2",String(grid || crosshair ? reach-11 : reach));
            line.setAttribute("x2",String(center.clone().sub(p).dot(across)));
          }
          const station=control.querySelector<SVGGElement>(".edge-station")!;
          station.style.display=edge.hideStation?"none":"";
          station.setAttribute("transform","translate("+(center.x-p.x)+" "+(center.y-p.y)+")");
          for(const [selector,points] of [[".edge-track",edge.guide],[".edge-section",edge.section]] as const){
            const line=points?.map(point=>this.project(new T.Vector3(...point)).sub(p).toArray()).join(" ")??"";
            for(const path of control.querySelectorAll(selector))path.setAttribute("points",line);
          }
          // Keep the label on the free side of the extension lines.
          const toward=edge.toward ? this.project(new T.Vector3(...edge.toward)).x-center.x
            : edge.extension && Math.abs(axis.y)>Math.abs(axis.x) ? across.x*edge.extension : axis.x;
          if (!edge.opposite) input.offset=edge.label ? this.project(new T.Vector3(...edge.label)).sub(p).toArray() : [toward<0?-gap:gap,5];
          if (grid) {
            const below = item.id.startsWith("solid-pattern-") && axis.y > 0;
            input.offset = Math.abs(axis.x) >= Math.abs(axis.y) ? [0,below ? 46 : -46] : [gap+12,0];
          }
        }
        control.style.left=p.x+"px";control.style.top=p.y+"px";
        control.hidden=input.element.hidden=origin.clone().project(this.camera()).z>1;
        grips.push({item,label:control,p,tip:undefined,mirror:undefined});
        continue;
      }
      if (item.extrude && control) {
        const {side,sign,radius} = item.extrude;
        const svg = control.querySelector("svg")!;
        const center = this.project(origin);
        const axis = this.project(tip.clone().addScaledVector(direction,mm*100)).sub(this.project(tip));
        if (axis.length() < 10) axis.set(0,-sign);
        axis.normalize();
        const across = new T.Vector2(-axis.y,axis.x).multiplyScalar(sign);
        const p = center.clone();
        const input = item.inputs![0];
        const gap = input.element.offsetWidth/2 + 18;
        if (item.kind === "length") {
          if (item.value < 0) axis.negate();
          // Leave a clear gap at the crosshair, including at zero and in a normal view.
          const reach = Math.max(70,this.project(tip).sub(center).dot(axis)+60);
          // Place the offset opposite the taper on the corresponding side.
          const lane = side === 0 ? (item.value < 0 ? 52 : -52) : 0;
          p.addScaledVector(axis,reach).addScaledVector(across,lane);
          svg.style.transform = "rotate("+Math.atan2(axis.x,-axis.y)+"rad)";
          const guide = svg.querySelector("line")!;
          guide.setAttribute("x2", String(-lane * sign * (item.value < 0 ? -1 : 1)));
          guide.setAttribute("y2", String(reach));
          input.offset = [lane > 0 ? gap : -gap,0];
        } else {
          // Keep the side view readable even when the profile normal points at the camera.
          const hand = side === 1 ? 1 : -1;
          const rim = Math.max(118,Math.min(radius/mm, this.canvas.clientWidth*.32));
          const foot = center.clone().addScaledVector(across,hand*rim);
          const a = axis.clone().multiplyScalar(96), b = across.clone().multiplyScalar(hand*96);
          const extent = Math.min(85,Math.max(45,Math.abs(item.value)+7));
          item.extrude.arc = {center:foot,a,b,extent};
          const angle = T.MathUtils.degToRad(item.value);
          p.copy(foot).addScaledVector(a,Math.cos(angle)).addScaledVector(b,Math.sin(angle));
          svg.style.transform = "translate(-50%,-50%) translate("+(foot.x-p.x)+"px,"+(foot.y-p.y)+"px) rotate("+Math.atan2(axis.x,-axis.y)+"rad) scaleX("+hand*sign+")";
          svg.querySelector(".taper-extension")!.setAttribute("x2", String(Math.min(0,radius/mm-rim)));
          const track = svg.querySelector(".taper-track")!;
          track.setAttribute("transform","rotate("+(-90-extent)+")");
          track.setAttribute("stroke-dasharray",2*extent+" 360");
          for (const tick of svg.querySelectorAll<SVGElement>("[data-angle]"))
            tick.style.display = Number(tick.dataset.angle) <= extent ? "" : "none";
          for (const part of svg.querySelectorAll(".taper-sweep, .taper-sector")) {
            part.setAttribute("transform","rotate("+(-90+Math.min(0,item.value))+")");
            part.setAttribute("stroke-dasharray",Math.abs(item.value)+" 360");
          }
          svg.querySelector(".taper-ray")!.setAttribute("transform","rotate("+item.value+")");
          input.offset = [hand*gap,axis.y*22];
        }
        control.style.left = p.x+"px"; control.style.top = p.y+"px";
        control.hidden = input.element.hidden = tip.clone().project(this.camera()).z > 1;
        grips.push({item,label:control,p,tip:undefined,mirror:undefined});
        continue;
      }
      let group = this.group.children.find((node) => node.userData.handle.id === item.id);
      if (!group) {
        group = new T.Group();
        // Geometry stays in pixel-sized units; the group supplies its world scale.
        const material = new T.MeshBasicMaterial({ color: this.color, depthTest: false, depthWrite: false, side: T.DoubleSide, transparent: true });
        if (item.kind === "length") {
          const paths = new SVGLoader().parse(lengthArrow).paths;
          for (const path of paths) {
            const style = path.userData!.style as StrokeStyle & { fill?: string; fillOpacity?: number; stroke?: string };
            if (style.fill && style.fill !== "none") {
              const paint = material.clone(); paint.opacity = style.fillOpacity ?? 1;
              paint.userData.role = paint.opacity === 0 ? "pick" : "fill";
              group.add(new T.Mesh(new T.ShapeGeometry(SVGLoader.createShapes(path)).scale(1, -1, 1), paint));
            }
            if (style.stroke && style.stroke !== "none") {
              const parts = path.subPaths.map(p => SVGLoader.pointsToStroke(p.getPoints(), style as StrokeStyle));
              const outline = mergeGeometries(parts)!.scale(1, -1, 1);
              parts.forEach(p => p.dispose());
              const ink = material.clone(); ink.userData.role = "ink";
              group.add(new T.Mesh(outline, ink));
            }
          }
          const connector = new T.BufferGeometry();
          connector.setAttribute("position", new T.Float32BufferAttribute(new Float32Array(6), 3));
          connector.setAttribute("lineDistance", new T.Float32BufferAttribute([0, 0], 1));
          const line = new T.Line(connector, new T.LineDashedMaterial({ color: this.edgeColor, dashSize: 2, gapSize: 4, depthTest: false, depthWrite: false }));
          line.raycast = () => {};
          group.add(line);
          group.userData.connector = line;
        } else {
          const arcs: T.Mesh<T.RingGeometry>[] = [];
          for (const [inner, outer, opacity] of [[27.6, 28.4, 1], [24, 32, 0]]) {
            const geometry = new T.RingGeometry(inner, outer, 64, 1, -Math.PI / 4, Math.PI / 2);
            geometry.boundingSphere = new T.Sphere(new T.Vector3(), outer);
            (geometry.attributes.position as T.BufferAttribute).setUsage(T.DynamicDrawUsage);
            const ink = material.clone(); ink.opacity = opacity; ink.userData.role = opacity ? "ink" : "pick";
            const arc = new T.Mesh(geometry, ink); arcs.push(arc); group.add(arc);
          }
          group.userData.arcs = arcs;
          const zero = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3(36, 0, 0)]),
            new T.LineDashedMaterial({ color: this.edgeColor, dashSize: 2, gapSize: 2.5, depthTest: false, depthWrite: false }));
          zero.computeLineDistances(); zero.raycast = () => {}; group.add(zero);
          const ray = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3(28, 0, 0)]),
            new T.LineBasicMaterial({ color: this.edgeColor, depthTest: false, depthWrite: false }));
          (ray.geometry.attributes.position as T.BufferAttribute).setUsage(T.DynamicDrawUsage);
          ray.geometry.boundingSphere = new T.Sphere(new T.Vector3(), 28);
          ray.raycast = () => {}; group.add(ray); group.userData.angleRay = ray;
          for (const [index, geometry] of [new T.CircleGeometry(3.5, 24), new T.RingGeometry(2.9, 3.8, 24),
            new T.CircleGeometry(1, 16), new T.CircleGeometry(9, 24)].entries()) {
            const paint = material.clone(); paint.opacity = index === 3 ? 0 : 1;
            paint.userData.role = index === 0 ? "fill" : index === 3 ? "pick" : "ink";
            const knob = new T.Mesh(geometry, paint); knob.userData.grip = true; group.add(knob);
          }
        }
        material.dispose();
        group.children.forEach((node, index) => { node.renderOrder = 10 + index; });
        this.group.add(group);
      }
      group.userData.handle = item;
      group.scale.setScalar(mm * (item.kind === "angle" ? 1.5 : 1));
      for (const child of group.children) if (child instanceof T.Mesh || child instanceof T.Line) {
        child.material.color.set(child.material.userData.role === "fill" ? this.color : this.edgeColor);
      }
      if (item.kind === "length") {
        group.position.copy(tip);
        const axis = this.project(tip.clone().addScaledVector(direction, mm * 100 * (item.value < 0 ? -1 : 1))).sub(this.project(tip));
        const rotation = axis.length() < 10 ? (item.value < 0 ? Math.PI : 0) : Math.atan2(-axis.x, -axis.y);
        group.quaternion.copy(this.camera().quaternion).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), rotation));
        group.updateMatrix();
        const start = origin.clone().applyMatrix4(group.matrix.clone().invert());
        const line = group.userData.connector as T.Line<T.BufferGeometry, T.LineDashedMaterial>;
        line.geometry.attributes.position.setXYZ(0, start.x, start.y, start.z);
        line.geometry.attributes.position.needsUpdate = true;
        line.geometry.attributes.lineDistance.setX(1, start.length());
        line.geometry.attributes.lineDistance.needsUpdate = true;
        line.geometry.computeBoundingSphere();
      } else {
        const tangent = new T.Vector3(...item.tangent).normalize();
        const normal = new T.Vector3().crossVectors(direction, tangent).normalize();
        group.position.copy(origin);
        group.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(direction, tangent, normal));
        const angle = T.MathUtils.degToRad(item.value);
        // Open at rest, extending the track when an exact angle exceeds 45°.
        const limit = Math.min(Math.PI * 2, Math.max(Math.PI / 4, Math.abs(angle)));
        const start = item.min !== undefined && item.min >= 0 ? 0 : -limit;
        for (const arc of group.userData.arcs as T.Mesh<T.RingGeometry>[]) {
          const points = arc.geometry.attributes.position;
          for (let i = 0; i < points.count; i++) {
            const theta = start + (limit - start) * (i % 65) / 64;
            const radius = i < 65 ? arc.geometry.parameters.innerRadius : arc.geometry.parameters.outerRadius;
            points.setXYZ(i, Math.cos(theta) * radius, Math.sin(theta) * radius, 0);
          }
          points.needsUpdate = true;
        }
        const ray = group.userData.angleRay as T.Line;
        ray.visible = angle !== 0;
        ray.geometry.attributes.position.setXYZ(1, Math.cos(angle) * 28, Math.sin(angle) * 28, 0);
        ray.geometry.attributes.position.needsUpdate = true;
        for (const knob of group.children) if (knob.userData.grip) knob.position.set(Math.cos(angle) * 28, Math.sin(angle) * 28, 0);
      }
      if (!item.inputs?.length || !control) continue;
      group.updateMatrix();
      const angle = T.MathUtils.degToRad(item.value);
      const anchor = (item.kind === "length" ? new T.Vector3(0, 34, 0) : new T.Vector3(Math.cos(angle) * 28, Math.sin(angle) * 28, 0)).applyMatrix4(group.matrix);
      const p = this.project(anchor), hidden = anchor.clone().project(this.camera()).z > 1;
      control.style.left = p.x + "px"; control.style.top = p.y + "px"; control.hidden = hidden;
      const inputAnchor = item.kind === "angle" ? this.project(origin) : p;
      if (item.kind === "angle") inputAnchor.y = this.project(origin.clone().addScaledVector(direction, mm * 42)).y + 16;
      for (const { element, offset } of item.inputs) {
        element.hidden = hidden;
        const x = Math.max(element.offsetWidth / 2 + 4, Math.min(this.canvas.clientWidth - element.offsetWidth / 2 - 4, inputAnchor.x + offset[0]));
        const y = Math.max(element.offsetHeight / 2 + 4, Math.min(this.canvas.clientHeight - element.offsetHeight / 2 - 4, inputAnchor.y + offset[1]));
        element.style.left = x + "px"; element.style.top = y + "px";
      }
    }
    if (grips.some(g => g.tip || g.item.inputs?.length)) this.layoutMove(grips);
  }
}
