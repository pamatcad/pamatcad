import { Vector3 } from "three";
import { GeometrySelector } from "../geometry-selector";
import type { WorldPoint } from "../measure-overlay";
import type { BodyProxy, FitDiagnostics, GuideSpan, LoftContinuity, MeshBoundaryEdge, MeshFitMethod, MeshFitCurvedSurface, MeshFitOffsetMode, MeshGuideNode } from "@pamatcad/sdk";
import { editorTheme } from "../theme";
import type { Hit, Point, Viewport } from "../viewport";
import { boundarySegments, MeshSurfaceBoundary, type BoundaryPoint, type BoundarySpan, type CurveEndpoint } from "./mesh-surface-boundary";

import { nearestSpan, onBoundary, suggestGuides } from "./mesh-guide-suggestions";

type Mode = "boundary" | "edges" | "line" | "select" | "fit";

export class MeshFitCurvedSurfaceTool extends MeshSurfaceBoundary {
  private mode: Mode = "boundary";
  private active = -1;
  private nextId = 0;
  // Only the ordered IDs are repeated. Handles, sharpness and positions
  // belong to the shared points, including during an uncommitted drag.
  private lines: number[][] = [];
  private draft: BoundaryPoint[] = [];
  private spans: WorldPoint[][][] = [];
  private adjusted?: {points: BoundaryPoint[]; spans: GuideSpan[]};
  // The shared handle list stores each loop in order, then the guide nodes.
  // Segment indices on a guide anchor always refer to its own loop.
  private sizes = [0];
  private rimIndex = 0;
  private rimSpans: BoundarySpan[][] = [];
  private boundaryRows: HTMLElement;
  private addBoundary: HTMLButtonElement;
  private boundaryPick: GeometrySelector;
  private pickEdges: HTMLButtonElement;
  private chains: HTMLElement;
  private chainRow: HTMLTemplateElement;
  private continueFrom?: BoundaryPoint;
  private rows: HTMLElement;
  private count: HTMLElement;
  private row: HTMLTemplateElement;
  private add: HTMLButtonElement;
  private finish: HTMLButtonElement;
  private hint: HTMLElement;
  private preview: HTMLInputElement;
  private method: HTMLSelectElement;
  private preferredMethod: MeshFitMethod = "curveNetwork";
  private continuity: HTMLSelectElement;
  private smoothing: HTMLInputElement;
  private preserve: HTMLInputElement;
  private offsetMode: HTMLSelectElement;
  private straighten: HTMLButtonElement;
  private amount: HTMLInputElement;
  private original: HTMLInputElement;
  private suggestions: HTMLDetailsElement;
  private find: HTMLButtonElement;
  private choices: HTMLElement;
  private accept: HTMLButtonElement;
  private comparison: HTMLOutputElement;
  private diagnostics?: FitDiagnostics;
  private proposal: ReturnType<typeof suggestGuides> = [];
  private straightening = false;
  private origins: NonNullable<MeshFitCurvedSurface["slideOrigins"]> = [];
  private originalLine: WorldPoint[] = [];
  private selectedProposals() { return this.proposal.filter(p=>p.selected); }
  get reviewing() { return this.straightening || this.proposal.length>0; }

  constructor(panel: HTMLElement, viewport: Viewport, changed: (dragging?: boolean) => void,
    private bodies: Map<string, BodyProxy>) {
    super(viewport, false, changed);
    this.hint = panel.querySelector("#selection-hint")!;
    this.straighten = panel.querySelector("#straighten-line")!;
    this.amount = panel.querySelector("#straighten-amount")!;
    this.original = panel.querySelector("#straighten-original")!;
    this.suggestions = panel.querySelector("#guide-suggestions")!;
    this.find = panel.querySelector("#find-guides")!;
    this.choices = panel.querySelector("#suggested-lines")!;
    this.accept = panel.querySelector("#keep-guides")!;
    this.comparison = panel.querySelector("#guide-comparison")!;
    this.straighten.onclick = () => {
      this.removePending();
      if (this.active<0 || this.lines[this.active]?.length<4) return;
      this.originalLine=this.polyline(this.spans[this.active]);
      this.straightening=true;
      this.amount.value="100";
      this.preview.checked=true;
      this.resume();
    };
    this.amount.oninput=()=>{
      this.amount.nextElementSibling!.textContent=this.amount.value+"%";
      changed(true);
    };
    this.amount.onchange=()=>changed();
    this.original.onchange=()=>this.draw();
    this.find.onclick=()=>{
      if (!this.diagnostics) return;
      this.proposal=suggestGuides(this.rimSpans,this.points.flatMap(p=>p.anchor?[p.anchor]:[]),this.diagnostics);
      this.choices.replaceChildren();
      if (!this.proposal.length) {
        this.choices.textContent="No clear path across the boundary near the marker.";
        return;
      }
      for (const [i,entry] of this.proposal.entries()) {
        const label=document.createElement("label"), box=document.createElement("input");
        box.type="checkbox";
        box.checked=true;
        box.onchange=()=>{entry.selected=box.checked;this.resume();};
        const length=new Vector3(...this.location(entry.ends[0])).distanceTo(new Vector3(...this.location(entry.ends[1])));
        label.append(box,entry.label+" "+(i+1)+", "+length.toFixed(2)+" mm");
        this.choices.append(label);
      }
      this.resume();
    };
    this.accept.onclick=()=>this.acceptReview();
    panel.querySelector<HTMLButtonElement>("#discard-guides")!.onclick=()=>{this.endReview();this.resume();};
    this.chains = panel.querySelector("#rim-chains")!;
    this.chainRow = panel.querySelector("#rim-chain")!;
    this.pickEdges = panel.querySelector("#pick-surface-edges")!;
    this.pickEdges.onclick = () => this.activate(this.pickingEdges ? "boundary" : "edges");
    this.rows = panel.querySelector("#guide-lines")!;
    this.count = panel.querySelector("#guide-count")!;
    this.row = panel.querySelector("#guide-row")!;
    this.add = panel.querySelector("#pick-line")!;
    this.finish = panel.querySelector("#finish-line")!;
    this.preview = panel.querySelector("#guide-preview")!;
    this.method = panel.querySelector("#guide-method")!;
    this.continuity = panel.querySelector("#guide-continuity")!;
    this.method.onchange = () => {
      this.preferredMethod = this.method.value as MeshFitMethod;
      this.resume();
    };
    this.continuity.onchange = () => changed();
    this.smoothing = panel.querySelector("#guide-smoothing")!;
    this.preserve = panel.querySelector("#guide-preserve")!;
    this.offsetMode = panel.querySelector("#guide-offset-mode")!;
    this.preview.onchange = this.preserve.onchange = this.offsetMode.onchange = this.smoothing.oninput = () => changed();
    this.boundaryPick = new GeometrySelector(panel, "boundary", () => this.selectBoundary(0), () => this.removeBoundary(0));
    this.boundaryRows = panel.querySelector("#boundary-rows")!;
    this.addBoundary = panel.querySelector("#add-boundary")!;
    this.addBoundary.onclick = () => {
      this.removePending();
      if (this.sizes.some(n=>n<3)) return;
      this.draft = [];
      this.saveLines("Add boundary",this.points,this.lines,"boundary",-1,[...this.sizes,0],this.sizes.length);
      this.boundaryRows.scrollTop=this.boundaryRows.scrollHeight;
    };
    this.add.onclick = () => this.activate(this.mode === "line" ? "select" : "line");
    this.finish.onclick = () => this.finishLine();
  }

  loadNetwork(input: MeshFitCurvedSurface) {
    this.preview.checked = true;
    this.preferredMethod = input.method ?? "pointFitting";
    this.continuity.value = input.continuity ?? "g1";
    this.preserve.checked = input.preservePoints ?? true;
    this.smoothing.value = String(input.smoothing ?? 0);
    this.offsetMode.value = input.offsetMode ?? "normal";
    const loops = [input.boundary,...(input.additionalBoundaries ?? [])].map(rim =>
      rim.map((p):BoundaryPoint => ({...p, sharp:!!p.sharp})));
    this.sizes = loops.map(rim=>rim.length);
    this.points = loops.flat();
    for (const rim of loops) for (const [i,p] of rim.entries()) if (p.edgeToNext) {
      const next=rim[(i+1)%rim.length];
      const samples=this.edgeSamples(p.edgeToNext);
      if (samples) {
        p.edgeSamples=samples;
        p.position=samples[0];
        next.position=samples.at(-1)!;
      }
      p.sharp=next.sharp=true;
    }
    const spans = loops.map(rim=>boundarySegments(rim));
    for (const node of input.nodes) {
      this.points.push({nodeId:this.nextId++, interior:true, ...(node.type === "boundary"
        ? {anchor:{boundaryIndex:node.boundaryIndex,segment:node.segment,parameter:node.parameter},
            position:onBoundary(spans[node.boundaryIndex ?? 0],node),sharp:false}
        : {position:node.position, sharp:!!node.sharp})});
    }
    this.lines = input.lines;
    this.origins = input.slideOrigins ?? [];
    if (input.straighten) {
      this.straightening=true;
      this.amount.value=String(input.straighten[1]);
      this.mode="fit";
      this.active=input.straighten[0];
      this.resume();
      return;
    }
    this.activate("select");
  }

  private location(a:CurveEndpoint) { return onBoundary(this.rimSpans[a.boundaryIndex??0],a); }

  private endReview() {
    this.straightening=false;
    this.originalLine=[];
    this.proposal=[];
    this.choices.replaceChildren();
    this.adjusted=undefined;
  }

  previewStarted() {
    if (!this.reviewing) {
      this.diagnostics=undefined;
      this.suggestions.hidden=true;
      this.choices.replaceChildren();
    } else {
      this.accept.disabled=true;
      this.comparison.textContent="Checking surface…";
    }
  }

  previewFinished(valid:boolean, diagnostics?:FitDiagnostics) {
    const issues=(d?:FitDiagnostics)=>(d?.intersections.length??0)+(d?.collapsePoints.length??0);
    if (!this.reviewing) {
      this.diagnostics=diagnostics;
      this.suggestions.hidden=this.method.value!=="curveNetwork" || !issues(diagnostics);
      return;
    }
    const before=issues(this.diagnostics), after=issues(diagnostics);
    const improved=after>0 && after<before;
    if (this.straightening) {
      const result=this.adjusted?.spans.filter(s=>s.line===this.active);
      this.accept.disabled=!valid || !this.amount.valueAsNumber || result?.length!==this.lines[this.active].length-1;
      this.comparison.textContent=valid?"Endpoints fixed. Crossing guides preserved.":"Cannot validate this adjustment.";
    } else {
      this.accept.disabled=!this.selectedProposals().length || !(valid || improved);
      this.comparison.textContent=valid || after ? "Issue markers: "+before+" → "+after : "This combination cannot be fitted.";
    }
  }

  private acceptReview() {
    if (this.accept.disabled) return;
    const points=this.points.slice(), lines=this.lines.slice();
    let origins=this.origins.slice();
    const straighten=this.straightening;
    if (straighten) {
      const line=lines[this.active];
      const spans=this.adjusted!.spans.filter(s=>s.line===this.active);
      origins=origins.filter(([i])=>i!==this.active);
      for (const span of spans) {
        if (!span.segment) continue;
        const id=line[span.segment], at=points.findIndex(p=>p.nodeId===id);
        const point=points[at], position=span.positions[0];
        if (new Vector3(...position).distanceTo(new Vector3(...point.position))<1e-10) continue;
        for (const [i,other] of lines.entries()) {
          const j=other.indexOf(id);
          if (i!==this.active && j>0 && !origins.some(([l,k])=>l===i && k===j))
            origins.push([i,j,point.position]);
        }
        points[at]={...point,position};
      }
    } else {
      for (const {ends} of this.selectedProposals()) lines.push(ends.map(anchor=>{
        const nodeId=this.nextId++;
        points.push({nodeId,anchor,position:this.location(anchor),sharp:false,interior:true});
        return nodeId;
      }));
    }
    this.saveLines(straighten?"Straighten guide":"Accept guides",points,lines,this.mode,this.active,this.sizes,this.rimIndex,origins);
  }

  get drawingLine() { return this.mode === "line" && this.preview.checked; }
  get pickingEdges() { return this.mode === "edges"; }
  get previewEnabled() { return this.preview.checked && this.lines.length > 0 && this.mode !== "line" &&
    !this.pickingEdges && this.sizes.every(n=>n>=3); }

  private get rimStart() { return this.sizes.slice(0,this.rimIndex).reduce((a,b)=>a+b,0); }

  private selectBoundary(index:number) {
    this.removePending();
    this.rimIndex=index;
    this.continueFrom=undefined;
    this.activate("boundary");
  }

  private removeBoundary(index:number) {
    this.draft=[];
    if (this.sizes.length===1) { this.clear(false); return; }
    this.clearPending();
    const start=this.sizes.slice(0,index).reduce((a,b)=>a+b,0);
    const sizes=this.sizes.toSpliced(index,1);
    const points=this.points.toSpliced(start,this.sizes[index]).map(p=>{
      const k=p.anchor?.boundaryIndex ?? 0;
      return k>index ? {...p,anchor:{...p.anchor!,boundaryIndex:k-1 || undefined}} : p;
    });
    const selected=this.rimIndex>index ? this.rimIndex-1 : Math.min(this.rimIndex,sizes.length-1);
    this.saveLines("Remove boundary",points,this.linesWithoutBoundary(index),"boundary",-1,sizes,selected);
  }

  private linesWithoutBoundary(index:number) {
    const removed=new Set(this.points.filter(p=>p.anchor && (p.anchor.boundaryIndex ?? 0)===index).map(p=>p.nodeId!));
    let lines=this.lines.filter(line=>!line.some(id=>removed.has(id)));
    // A dependent guide can lose its only attachment when a line disappears.
    const anchors=new Set(this.points.filter(p=>p.anchor).map(p=>p.nodeId!));
    while (lines.length) {
      const uses=new Map<number,number>();
      for (const line of lines) for (const id of line) uses.set(id,(uses.get(id) ?? 0)+1);
      const kept=lines.filter(line=>[line[0],line.at(-1)!].every(id=>anchors.has(id) || uses.get(id)!>1));
      if (kept.length===lines.length) break;
      lines=kept;
    }
    return lines;
  }

  inputs() {
    if (!this.smoothing.value || !this.smoothing.validity.valid) throw Error("Smoothing must be between 0 and 100 percent");
    const ids = new Map<number,number>();
    const nodes: MeshGuideNode[] = [];
    for (const p of this.moving ?? this.points) {
      if (!p.interior) continue;
      ids.set(p.nodeId!,nodes.length);
      nodes.push(p.anchor ? {type:"boundary", ...p.anchor} : {type:"point", position:p.position, sharp:p.sharp});
    }
    const method = this.method.value as MeshFitMethod;
    const all=this.boundary;
    let start=0;
    const [boundary,...extra]=this.sizes.map(n=>{
      const loop=all.slice(start,start+n);
      start+=n;
      return loop;
    });
    const lines=this.lines.map(line=>line.map(id=>ids.get(id)!));
    for (const {ends} of this.selectedProposals()) lines.push(ends.map(a=>nodes.push({type:"boundary",...a})-1));
    const straighten: MeshFitCurvedSurface["straighten"]=this.straightening?[this.active,this.amount.valueAsNumber]:undefined;
    const origins=this.moving?this.retainedOrigins(this.moving,this.lines):this.origins;
    return {boundary, additionalBoundaries:extra.length ? extra : undefined,
      straighten,slideOrigins:method==="curveNetwork" && origins.length?origins:undefined,
      nodes, lines, method,
      continuity:method === "curveNetwork" ? this.continuity.value as "g0" | "g1" : undefined,
      smoothing:this.smoothing.valueAsNumber, preservePoints:method === "curveNetwork" || this.preserve.checked,
      offsetMode:this.offsetMode.value as MeshFitOffsetMode};
  }

  private activate(mode: Mode, index = -1) {
    // A delayed click can remove a two-point guide as another row is
    // selected. Follow the intended line across the resulting index shift.
    if (this.reviewing) this.endReview();
    const target = this.lines[index];
    const count = this.lines.length;
    this.removePending();
    if (target && this.lines.length !== count) {
      index = this.lines.indexOf(target);
      if (index < 0) mode = "select";
    }
    this.draft = [];
    this.mode = mode;
    this.active = index;
    this.resume();
  }

  handleKey(key: string) {
    if (this.reviewing && key==="Escape") {this.endReview();this.resume();return true;}
    if (this.pickingEdges && (key === "Enter" || key === "Escape")) {
      this.activate("boundary");
      return true;
    }
    if (this.mode !== "line") return false;
    if (key === "Escape") this.activate("select");
    else if (key === "Enter") this.finishLine();
    else return false;
    return true;
  }

  override get undoLabel() { return this.draft.length ? "Pick guide point" : super.undoLabel; }

  override undo() {
    if (this.reviewing) {this.endReview();this.resume();return;}
    if (this.draft.length) {
      this.draft.pop();
      this.resume();
    } else super.undo();
  }

  private finishLine() {
    if (this.draft.length < 2) {
      this.hint.textContent = "Pick at least two different locations.";
      return;
    }
    const ids = this.draft.map(p=>p.nodeId!);
    const added = this.draft.filter(p=>p.anchor);
    this.draft = [];
    this.saveLines("Add line", [...this.points,...added], [...this.lines,ids], "select");
  }

  private extend(client: Point) {
    let point: BoundaryPoint | undefined;
    let limit = 9;
    for (const p of this.points) {
      if (!p.interior || p.anchor) continue;
      const [x,y,w] = this.viewport.projectToClient(p.position);
      const distance = Math.hypot(client[0]-x,client[1]-y);
      if (w>0 && distance<limit) { point = p; limit = distance; }
    }
    point ??= this.endpointAt(client,9);
    if (!point || this.draft.some(p => p === point || new Vector3(...p.position).distanceToSquared(new Vector3(...point.position)) < 1e-14)) {
      this.hint.textContent = "Pick another position on the boundary or an existing guide point.";
      return;
    }
    if (point.anchor) point.nodeId = this.nextId++;
    this.draft.push(point);
    if (point.anchor && this.draft.length > 1) this.finishLine();
    else this.resume();
  }

  // Proxy points are only for display and pointer hits. Anchors store a
  // length fraction that the kernel evaluates on the actual oriented edge.
  private edgeSamples(link: MeshBoundaryEdge): BoundarySpan | undefined {
    if (link.curve.type!=="edge") return;
    const ref=link.curve.edge;
    const body=this.bodies.get(ref.bodyId);
    const e=body?.edges.find(p=>p.edge.edgeId===ref.edgeId);
    if (!body || body.kind!=="surface" || !e || e.closed ||
        body.faces.filter(f=>f.edgeIds.includes(ref.edgeId)).length!==1) return;
    const samples:BoundarySpan=[];
    const lengths=[0];
    for (let i=0; i<e.pointCount; ++i) {
      const index=e.firstPoint+(link.reversed ? e.pointCount-1-i : i);
      const p=new Vector3().fromArray(body.edgePoints,3*index);
      if (samples.length) {
        const distance=p.distanceTo(new Vector3(...samples.at(-1)!));
        if (!distance) continue;
        lengths.push(lengths.at(-1)!+distance);
      }
      samples.push(p.toArray());
    }
    if (samples.length<2) return;
    samples.fractions=lengths.map(length=>length/lengths.at(-1)!);
    return samples;
  }

  private reverseChain(points:BoundaryPoint[]) {
    return points.slice().reverse().map(({position},i):BoundaryPoint=>{
      const previous=points[points.length-2-i]?.edgeToNext;
      if (!previous) return {position,sharp:true};
      const edgeToNext={...previous,reversed:!previous.reversed};
      return {position,sharp:true,edgeToNext,edgeSamples:this.edgeSamples(edgeToNext)};
    });
  }

  private startingChain(rim:BoundaryPoint[]) {
    return rim.length>=2 && !rim.at(-1)!.edgeToNext && rim.slice(0,-1).every(p=>p.edgeToNext) &&
      !this.points.some(p=>p.anchor && (p.anchor.boundaryIndex ?? 0)===this.rimIndex);
  }

  private pickEdge(hit:Hit) {
    if (hit.item?.kind!=="edge") { this.hint.textContent="Pick a free edge of a surface."; return; }
    const edge=hit.item.ref;
    const offset=this.rimStart, size=this.sizes[this.rimIndex];
    const rim=this.points.slice(offset,offset+size);
    if (rim.at(-1)?.edgeToNext) return;
    if (this.points.some(p=>{
      const c=p.edgeToNext?.curve;
      return c?.type==="edge" && c.edge.bodyId===edge.bodyId && c.edge.edgeId===edge.edgeId;
    })) { this.hint.textContent="This edge is already in the boundary."; return; }
    const link:MeshBoundaryEdge={curve:{type:"edge",edge},continuity:"g1"};
    const samples=this.edgeSamples(link);
    if (!samples) { this.hint.textContent="Pick an open edge belonging to one surface face."; return; }
    // Only extend the chain at the open end of the current pick order.
    // A mesh pick separates it from any earlier linked chains.
    let start=rim.length;
    if (rim.at(-2)?.edgeToNext) {
      --start;
      while (start && rim[start-1].edgeToNext) --start;
    }
    let chain=rim.splice(start);
    let pair:BoundaryPoint[]=[{position:samples[0],sharp:true,edgeToNext:link,edgeSamples:samples},
      {position:samples.at(-1)!,sharp:true}];
    const distance=(a:BoundaryPoint,b:BoundaryPoint)=>new Vector3(...a.position).distanceTo(new Vector3(...b.position));
    if (chain.length) {
      link.continuity=chain[0].edgeToNext!.continuity;
      const touches=(a:BoundaryPoint,b:BoundaryPoint)=>distance(a,b)<=1e-6;
      const head=chain[0],tail=chain.at(-1)!;
      const atHead=pair.some(p=>touches(head,p)), atTail=pair.some(p=>touches(tail,p));
      if (atHead && atTail && start===0 && size>=3) {
        if (touches(tail,pair[1])) pair=this.reverseChain(pair);
        this.continueFrom=undefined;
        this.commit("Close edge chain",this.points.with(offset+size-1,pair[0]));
        return;
      }
      if (atHead===atTail || chain.slice(1,-1).some(q=>pair.some(p=>touches(q,p)))) {
        this.hint.textContent="Extend either open end of the chain. Use a mesh point between separate chains.";
        return;
      }
      if (atHead) {
        if (touches(head,pair[0])) pair=this.reverseChain(pair);
        chain=[pair[0],...chain];
      } else {
        if (touches(tail,pair[1])) pair=this.reverseChain(pair);
        chain=[...chain.slice(0,-1),...pair];
      }
    } else chain=pair;
    const previous=rim.at(-1);
    if (previous && distance(previous,chain[0])>distance(previous,chain.at(-1)!)) chain=this.reverseChain(chain);
    this.continueFrom=undefined;
    this.commit("Add surface edge",this.points.toSpliced(offset,size,...rim,...chain));
  }

  private showChains(rim:BoundaryPoint[]) {
    const groups:{first:number;last:number}[]=[];
    for (let i=0; i<rim.length; ++i) {
      if (!rim[i].edgeToNext) continue;
      const first=i;
      while (i<rim.length && rim[i].edgeToNext) ++i;
      groups.push({first,last:i});
    }
    const linked=this.points.some(p=>p.edgeToNext);
    this.method.disabled=this.reviewing || linked || this.pickingEdges || this.sizes.length>1;
    if (linked) this.method.title="Linked edges require Curve network and zero offset.";
    else if (this.sizes.length>1) this.method.title="Multiple boundaries require Curve network.";
    this.offsetMode.disabled=linked;
    this.pickEdges.hidden=this.preferredMethod!=="curveNetwork";
    this.pickEdges.disabled=!this.pickingEdges && !!rim.at(-1)?.edgeToNext;
    this.pickEdges.textContent=this.pickingEdges ? "Finish chain" : "Use surface edges";
    this.pickEdges.setAttribute("aria-pressed",String(this.pickingEdges));
    while (this.chains.children.length>groups.length) this.chains.lastElementChild!.remove();
    groups.forEach(({first,last},i)=>{
      if (!this.chains.children[i]) this.chains.append(this.chainRow.content.cloneNode(true));
      const row=this.chains.children[i];
      const label=this.sizes.length>1 ? "Boundary "+(this.rimIndex+1)+", chain "+(i+1) : "Chain "+(i+1);
      const count=last-first;
      const title=label+", "+count+(count===1 ? " edge" : " edges");
      const name=row.querySelector("span")!;
      name.textContent=this.sizes.length>1 ? label : title;
      name.title=title;
      const select=row.querySelector("select")!;
      select.setAttribute("aria-label",label+" continuity");
      select.title="Match the source edge position, tangent plane or curvature.";
      select.value=rim[first].edgeToNext!.continuity ?? "g1";
      select.onchange=()=>{
        this.clearPending();
        this.continueFrom=undefined;
        const offset=this.rimStart;
        this.commit("Change edge continuity",this.points.map((p,j)=>j>=offset+first && j<offset+last ?
          {...p,edgeToNext:{...p.edgeToNext!,continuity:select.value as LoftContinuity}} : p));
      };
      const remove=row.querySelector("button")!;
      remove.setAttribute("aria-label","Remove "+label.toLowerCase());
      remove.onclick=()=>{
        this.clearPending();
        this.draft=[];
        this.mode="boundary";
        this.active=-1;
        this.continueFrom=undefined;
        this.commit("Remove edge chain",this.points.toSpliced(this.rimStart+first,Math.min(last+1,rim.length)-first));
      };
    });
  }

  override pick(hit: Hit) {
    this.removePending();
    if (this.pickingEdges) { this.pickEdge(hit); return; }
    if (this.mode === "line") { this.extend(hit.client); return; }
    const target = this.nearestOnScreen(hit.client, this.spans.flat(), 7);
    if (target) {
      let index = 0, span = target.segment;
      while (span >= this.spans[index].length) span -= this.spans[index++].length;
      if (index !== this.active) { this.activate("fit",index); return; }
    }
    if (this.mode === "fit") {
      if (!hit.world || !hit.meshKey) return;
      const at = nearestSpan(this.spans[this.active], hit.world).segment;
      const point = {position:hit.world, meshKey:hit.meshKey, interior:true, sharp:false, nodeId:this.nextId++};
      const line = this.lines[this.active].slice();
      line.splice(at+1, 0, point.nodeId);
      this.saveLines("Add fit point", [...this.points,point], this.lines.with(this.active,line), "fit",this.active);
    } else if (this.mode === "boundary") {
      const start=this.rimStart, end=start+this.sizes[this.rimIndex];
      const rim=this.points.slice(start,end);
      if (rim.at(-1)?.edgeToNext) return;
      if (hit.meshKey && hit.world && this.startingChain(rim)) {
        const target=new Vector3(...hit.world);
        const first=rim[0],last=rim.at(-1)!;
        const reverse=this.continueFrom && rim.includes(this.continueFrom) ? this.continueFrom===first
          : target.distanceToSquared(new Vector3(...first.position)) < target.distanceToSquared(new Vector3(...last.position));
        const chain=reverse ? this.reverseChain(rim) : rim;
        this.commit("Add point",this.points.toSpliced(start,rim.length,...chain,{position:hit.world,meshKey:hit.meshKey,sharp:false}));
      } else super.pick(hit,false,start,end);
    }
  }

  private endpointAt(client: Point, limit: number, moving?: BoundaryPoint): BoundaryPoint | undefined {
    let index=moving?.anchor?.boundaryIndex ?? 0;
    let anchor = this.nearestOnScreen(client, moving ? this.rimSpans[index] : this.rimSpans.flat(), limit);
    if (!anchor) return;
    while (anchor.segment>=this.rimSpans[index].length) anchor.segment-=this.rimSpans[index++].length;
    const segments=this.rimSpans[index];
    // A click on a marker should attach to the vertex itself, even if the
    // pointer is a few pixels away from the center of the button.
    let snap = 7;
    for (const [segment, span] of segments.entries()) {
      const [x,y,w] = this.viewport.projectToClient(span[0]);
      const distance = Math.hypot(x-client[0], y-client[1]);
      if (w > 0 && distance < snap) {
        anchor = {segment, parameter: 0};
        snap = distance;
      }
    }
    if (index) anchor.boundaryIndex=index;
    const position = onBoundary(segments, anchor);
    if (moving) {
      const line = this.lines.find(ids=>ids.includes(moving.nodeId!))!;
      if (this.points.some(p=>p!==moving && line.includes(p.nodeId!) &&
        new Vector3(...p.position).distanceToSquared(new Vector3(...position)) < 1e-14)) return;
    }
    return {anchor,position,interior:true,sharp:false,nodeId:moving?.nodeId};
  }

  protected override dragPoint(point: BoundaryPoint, client: Point, key?: string) {
    return point.anchor ? this.endpointAt(client, Infinity, point) : super.dragPoint(point, client, key);
  }

  protected override toggle(point: BoundaryPoint) {
    if (point.anchor) this.activate("fit",this.lines.findIndex(line=>line.includes(point.nodeId!)));
    else super.toggle(point);
  }

  // Retain original crossings when adding or removing unrelated guides.
  // An intentional edit of a protected spline returns it to interpolation.
  private retainedOrigins(points:BoundaryPoint[],lines:number[][]) {
    if (!this.origins.length) return [];
    const rim=this.points.filter(p=>!p.interior);
    if (rim.some((p,i)=>points[i]!==p)) return [];
    const old=new Map(this.points.map(p=>[p.nodeId,p]));
    const edited=new Set(points.filter(p=>p.interior && old.get(p.nodeId)!==p).map(p=>p.nodeId));
    const kept:typeof this.origins=[];
    for (const [i,j,p] of this.origins) {
      const line=this.lines[i], index=lines.indexOf(line);
      if (index>=0 && !line.some(id=>edited.has(id))) kept.push([index,j,p]);
    }
    return kept;
  }

  // Keep the ordered curves and point handles in one undo step. Compact
  // unused nodes only after considering all the surviving guide references.
  private saveLines(label: string, points: BoundaryPoint[], lines: number[][], mode: Mode, active = -1,
    sizes=this.sizes, rimIndex=this.rimIndex, origins=this.retainedOrigins(points,lines)) {
    if (this.reviewing) this.endReview();
    const previousOrigins=this.origins;
    this.origins=origins;
    const previous = this.lines, selected = this.active, previousMode = this.mode;
    const oldSizes=this.sizes, oldIndex=this.rimIndex;
    const nodes = new Map(points.filter(p=>p.interior).map(p=>[p.nodeId!,p]));
    const ordered = points.filter(p=>!p.interior);
    for (const id of new Set(lines.flat())) ordered.push(nodes.get(id)!);
    this.lines = lines;
    this.sizes=sizes;
    this.rimIndex=rimIndex;
    this.mode = mode;
    this.active = active;
    super.commit(label,ordered,()=>{
      this.origins=previousOrigins;
      this.lines = previous;
      this.sizes=oldSizes;
      this.rimIndex=oldIndex;
      this.continueFrom=undefined;
      this.active = selected;
      this.mode = previousMode === "line" ? "select" : previousMode;
      this.draft = [];
    });
  }

  private removeLine(index: number) {
    this.clearPending();
    this.draft = [];
    this.saveLines("Remove line", this.points, this.lines.filter((_,i)=>i!==index), "select");
  }

  protected override commit(label: string, points: BoundaryPoint[]) {
    const start=this.rimStart;
    const old=this.points.slice(start,start+this.sizes[this.rimIndex]);
    const size=old.length+points.filter(p=>!p.interior).length-this.sizes.reduce((a,b)=>a+b,0);
    const sizes=this.sizes.with(this.rimIndex,size);
    const boundary=points.slice(start,start+size);
    if (size===old.length && old.every((p,i)=>p===boundary[i])) {
      const ids = new Set(points.map(p=>p.nodeId));
      const removed = this.points.find(p=>p.interior && !ids.has(p.nodeId));
      if (removed) {
        if (this.active < 0) return;
        const line = this.lines[this.active].filter(id=>id!==removed.nodeId);
        if (removed.anchor || line.length < 2) this.removeLine(this.active);
        else this.saveLines(label,this.points,this.lines.with(this.active,line),"fit",this.active);
        return;
      }
      this.saveLines(label,points,this.lines,this.mode,this.active);
      return;
    }
    if (boundary.length < 3) {
      this.saveLines(label,points,this.linesWithoutBoundary(this.rimIndex),
        this.pickingEdges && boundary.length ? "edges" : "boundary",-1,sizes);
      return;
    }
    if (this.lines.length) {
      const segments = boundarySegments(boundary);
      points = points.map(p => {
        if (!p.anchor || (p.anchor.boundaryIndex ?? 0)!==this.rimIndex) return p;
        let anchor = p.anchor;
        if (old.length !== boundary.length) {
          const index = boundary.indexOf(old[anchor.segment]);
          anchor = index >= 0 && boundary[(index+1)%boundary.length] === old[(anchor.segment+1)%old.length]
            ? {...anchor, segment: index} : {...anchor,...nearestSpan(segments, p.position)};
        }
        return {...p, anchor, position: onBoundary(segments, anchor)};
      });
    }
    this.saveLines(label,points,this.lines,this.mode,this.active,sizes);
  }

  // Draft samples use the same span indices as the editable network.
  // Keep them when selecting lines, but never reuse them after an edit.
  showAdjustedSpans(spans?: GuideSpan[]) {
    if (!spans?.length && !this.adjusted) return;
    this.adjusted = spans?.length ? {points:this.moving ?? this.points,spans} : undefined;
    this.draw();
  }

  protected override draw() {
    const points = this.moving ?? this.points;
    if (this.adjusted?.points !== points) this.adjusted = undefined;
    const adjusted = this.adjusted?.spans ?? [];
    const start=this.rimStart;
    const boundary=points.slice(start,start+this.sizes[this.rimIndex]);
    let total=0;
    const linked=new Set<number>();
    this.rimSpans=this.sizes.map(size=>{
      const first=total;
      total+=size;
      for (let i=0; i<size; ++i) if (points[first+i].edgeToNext) {
        linked.add(first+i);
        linked.add(first+(i+1)%size);
      }
      const spans=boundarySegments(points.slice(first,total));
      for (const span of adjusted) if (span.line===undefined && span.segment>=first && span.segment<total)
        spans[span.segment-first]=span.positions;
      return spans;
    });
    this.segments=this.rimSpans[this.rimIndex];
    const nodes = new Map<number,BoundaryPoint>();
    for (let i=total; i<points.length; ++i) {
      const p = points[i];
      const position = p.anchor ? onBoundary(this.rimSpans[p.anchor.boundaryIndex ?? 0],p.anchor) : p.position;
      const moved=this.straightening && p.interior && !p.anchor
        ? adjusted.find(s=>s.line===this.active && this.lines[this.active][s.segment]===p.nodeId)?.positions[0] : undefined;
      this.pins[i].origin = moved ?? position;
      nodes.set(p.nodeId!,{...p,position});
    }
    const colors = editorTheme.definition.colors;
    const draft:{points:WorldPoint[];color:string;width:number;dashed?:boolean}[]=this.rimSpans.filter(spans=>spans.length).map(spans=>{
      const open=this.pickingEdges && spans===this.segments && boundary.length>2 && !boundary.at(-1)?.edgeToNext;
      return {points:this.polyline(open ? spans.slice(0,-1) : spans),color:colors.measureSelection,width:2};
    });
    for (const p of points) if (p.edgeSamples) draft.push({points:p.edgeSamples,color:colors.highlight,width:3});
    this.spans = this.lines.map((line,i)=>{
      const spans = boundarySegments(line.map(id=>nodes.get(id)!),false);
      for (const span of adjusted) if (span.line === i) spans[span.segment] = span.positions;
      const selected = this.active === i;
      draft.push({points:this.polyline(spans),color:selected ? colors.success : colors.highlight,width:selected ? 4 : 3});
      return spans;
    });
    if (this.straightening && this.original.checked) {
      if (this.originalLine.length) draft.push({points:this.originalLine,color:colors.measureSelection,width:2,dashed:true});
      const line=this.lines[this.active].map(id=>new Vector3(...nodes.get(id)!.position));
      const a=line[0], axis=line.at(-1)!.clone().sub(a);
      const mean=line.slice(1,-1).reduce((sum,p)=>sum.add(p),new Vector3()).divideScalar(line.length-2);
      const side=mean.sub(a).projectOnPlane(axis.clone().normalize()).normalize();
      const width=Math.max(axis.length()*.065,...line.map(p=>Math.abs(p.clone().sub(a).dot(side))*1.15));
      const corners=[[-.05,-1],[1.05,-1],[1.05,1],[-.05,1],[-.05,-1]];
      draft.push({points:corners.map(([u,v])=>a.clone().addScaledVector(axis,u).addScaledVector(side,v*width).toArray()),
        color:colors.highlight,width:1});
    }
    this.selectedProposals().forEach(({ends},i)=>{
      const span=adjusted.find(p=>p.line===this.lines.length+i);
      draft.push({points:span?.positions??ends.map(a=>this.location(a)),color:colors.success,width:4,dashed:true});
    });
    if (this.draft.length > 1)
      draft.push({points:this.polyline(boundarySegments(this.draft,false)),color:colors.success,width:3});
    this.viewport.setDraftLines(draft,colors.measureSelection);
    if (this.moving) return;

    const first = this.draft[0];
    if (first?.anchor) {
      const marker = document.createElement("button");
      marker.className = "boundary-point guide-endpoint";
      marker.style.pointerEvents = "none";
      marker.tabIndex = -1;
      marker.setAttribute("aria-label","First endpoint");
      this.viewport.setHandles([...this.pins,{...this.pins[0],id:"guide-start",origin:first.position,
        inputs:[{element:marker,offset:[0,0]}]}]);
    }
    const uses = new Map<number,number>();
    for (const line of this.lines) for (const id of line) uses.set(id,(uses.get(id) ?? 0)+1);
    const starting=this.startingChain(boundary);
    for (const [i,p] of points.entries()) {
      const pin = this.pins[i];
      const button = pin.inputs![0].element;
      const local=i-start;
      const onActive=local>=0 && local<boundary.length;
      button.classList.toggle("inactive-loop",!p.interior && !onActive && (this.mode==="boundary" || this.pickingEdges));
      if (linked.has(i)) {
        const choose=starting && this.mode==="boundary" && (local===0 || local===boundary.length-1);
        button.classList.add("linked-edge");
        button.style.pointerEvents=choose ? "" : "none";
        button.tabIndex=choose ? 0 : -1;
        pin.label=choose ? (local===0 ? "Continue from first end" : "Continue from last end") : "Linked vertex "+(i+1);
        button.setAttribute("aria-label",pin.label);
        button.setAttribute("aria-pressed",String(this.continueFrom===p));
        button.onpointerdown=button.onkeydown=null;
        button.onclick=choose ? ()=>{this.continueFrom=this.continueFrom===p ? undefined : p;this.draw();} : null;
        continue;
      }
      const id = p.nodeId!;
      const enabled = p.interior ? this.lines[this.active]?.includes(id) || this.mode === "select" && p.anchor
        : this.mode === "boundary" && onActive;
      button.style.pointerEvents = enabled ? "" : "none";
      button.tabIndex = enabled ? 0 : -1;
      if (!p.interior) continue;
      const shared = uses.get(id)! > 1;
      button.classList.toggle("guide-endpoint", !!p.anchor);
      button.classList.toggle("guide-junction",shared || this.draft.includes(p));
      pin.label = (p.anchor ? "Line endpoint" : shared ? "Shared fit point" : p.sharp ? "Sharp fit point" : "Smooth fit point") + " " + (i-total+1);
      button.setAttribute("aria-label",pin.label);
    }
    this.updatePanel(boundary.length,nodes);
    this.showChains(boundary);
    if (boundary.at(-1)?.edgeToNext && (this.pickingEdges || this.mode==="boundary"))
      this.hint.textContent=this.pickingEdges ? "Boundary closed. Press Enter to finish the chain." :
        "This boundary follows surface edges. Add another boundary or connect guides.";
    else if (this.pickingEdges) this.hint.textContent="Pick connected free edges. Press Enter to return to mesh points. Linked edges require zero offset.";
    else if (starting) this.hint.textContent="Pick a mesh point to continue from the nearer end, or choose an end first.";
  }

  private updatePanel(count: number, nodes: Map<number,BoundaryPoint>) {
    const multi=this.sizes.length>1;
    const editing=this.mode==="boundary" || this.pickingEdges;
    const label=(i:number)=>(multi ? "Boundary "+(i+1)+", " : "")+this.sizes[i]+(this.sizes[i]===1 ? " point" : " points");
    this.boundaryPick.show(this.sizes[0] || multi ? [label(0)] : [],editing && this.rimIndex===0);
    const first=this.boundaryRows.previousElementSibling!;
    first.querySelector(".extrude-pick")!.setAttribute("aria-label",multi ? "Select boundary 1" : "Select boundary points");
    first.querySelector(".extrude-clear")!.setAttribute("aria-label",multi ? "Remove boundary 1" : "Clear boundary points");
    const rows=this.boundaryRows.children;
    while (rows.length>=this.sizes.length) this.boundaryRows.lastElementChild!.remove();
    for (let i=1; i<this.sizes.length; ++i) {
      if (!rows[i-1]) this.boundaryRows.append(this.row.content.cloneNode(true));
      const row=rows[i-1];
      const selected=editing && this.rimIndex===i;
      const select=row.querySelector<HTMLButtonElement>(".extrude-pick")!;
      select.querySelector(".extrude-pick-label")!.textContent=label(i);
      select.setAttribute("aria-label","Select boundary "+(i+1));
      select.setAttribute("aria-pressed",String(selected));
      select.querySelector<HTMLElement>(".extrude-pick-change")!.hidden=selected;
      select.onclick=()=>this.selectBoundary(i);
      const remove=row.querySelector<HTMLButtonElement>(".extrude-clear")!;
      remove.setAttribute("aria-label","Remove boundary "+(i+1));
      remove.onclick=()=>this.removeBoundary(i);
    }
    this.method.value = this.preferredMethod;
    this.method.title = "Connect guides at shared fit points. End on the boundary or at a point on another guide.";
    const network = this.method.value === "curveNetwork";
    this.continuity.parentElement!.hidden = !network;
    this.preserve.parentElement!.hidden = network;
    const drawing = this.mode === "line";
    this.count.textContent = this.lines.length ? "(" + this.lines.length + ")" : "";
    this.add.disabled = this.sizes.some(n=>n<3) || this.pickingEdges || this.reviewing;
    this.straighten.hidden=!network || this.active<0 || this.reviewing;
    this.straighten.disabled=(this.lines[this.active]?.length??0)<4;
    this.straighten.title=this.straighten.disabled?"Select a guide with two or more interior picks":"Move picks toward a common plane";
    this.amount.closest<HTMLElement>("#straighten-preview")!.hidden=!this.straightening;
    this.amount.nextElementSibling!.textContent=this.amount.value+"%";
    this.find.hidden=!!this.proposal.length;
    this.accept.closest<HTMLElement>("#guide-review")!.hidden=!this.reviewing;
    this.accept.textContent=this.straightening?"Keep changes":"Accept selected";
    this.continuity.disabled=this.reviewing;
    if (this.straightening) this.suggestions.hidden=true;
    this.addBoundary.hidden=!network;
    this.addBoundary.disabled=this.add.disabled || drawing;
    this.add.textContent = drawing ? "Cancel line" : "Add line";
    this.finish.hidden = !drawing;
    this.finish.disabled = this.draft.length < 2;
    this.preview.disabled = this.reviewing || !this.lines.length || drawing || this.sizes.some(n=>n<3);
    while (this.rows.children.length > this.lines.length) this.rows.lastElementChild!.remove();
    const added = this.rows.children.length < this.lines.length;
    this.lines.forEach((line,i)=>{
      if (!this.rows.children[i]) this.rows.append(this.row.content.cloneNode(true));
      const row = this.rows.children[i];
      const select = row.querySelector<HTMLButtonElement>(".extrude-pick")!;
      const remove = row.querySelector<HTMLButtonElement>(".extrude-clear")!;
      const n = line.filter(id=>!nodes.get(id)!.anchor).length;
      const label = "Line " + (i+1);
      const shape = this.adjusted?.spans.some(span=>span.line===i) ? "curved" : "straight";
      select.querySelector(".extrude-pick-label")!.textContent = label + ", " + (line.length === 2 ? shape : n + (n===1 ? " fit point" : " fit points"));
      select.setAttribute("aria-label","Select line " + (i+1));
      select.setAttribute("aria-pressed",String(this.active === i));
      select.querySelector<HTMLElement>(".extrude-pick-change")!.hidden = this.active === i;
      select.onclick = () => this.activate("fit",i);
      remove.setAttribute("aria-label","Remove line " + (i+1));
      remove.onclick = () => this.removeLine(i);
    });
    if (added) this.rows.scrollTop = this.rows.scrollHeight;
    else if (this.active >= 0) {
      const row = this.rows.children[this.active].getBoundingClientRect();
      const list = this.rows.getBoundingClientRect();
      if (row.top < list.top) this.rows.scrollTop -= list.top-row.top;
      if (row.bottom > list.bottom) this.rows.scrollTop += row.bottom-list.bottom;
    }
    this.hint.textContent = this.straightening ? "The plane uses both ends and the mean of the interior points. Shared points slide along crossing guides."
      : this.proposal.length ? "Dashed lines show selected suggestions."
      : drawing ? (this.draft.length
      ? "Pick existing guide points. Finish on the boundary or press Enter at a guide point."
      : "Start anywhere on the boundary or at an existing guide point.")
      : this.mode === "fit" ? "Drag to move, click to remove or double-click to switch between sharp and smooth."
      : multi && !this.lines.length && !this.add.disabled ? "Connect the loops with guides. Use at least two endpoints per boundary."
      : this.mode === "select" && this.lines.length ? "Select a line to add fit points. Drag ends to slide."
      : count < 3 ? "Pick three mesh points to close the boundary."
      : this.mode === "select" ? "Choose Add line or return to the boundary to edit it."
      : "Edit the boundary or choose Add line.";
  }
}
