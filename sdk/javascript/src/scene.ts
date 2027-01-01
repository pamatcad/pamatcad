import type {PartAction, MeasurePick, RemoveTarget} from "./generated/protocol.js";
import type { IntersectSketch, Feature, FeaturePreview, SketchProxy, SketchRef, BodyProxy as WireBodyProxy, BodyRef, ProxyQuery, AngleUnit, CaptureScene, EncodedFile, EvaluatedFormula, ExportScene, Formula, FormulaDimension, FormulaUnit, LengthUnit, SketchSupport, SceneData, TimelineAction, FeatureMetadata, ParameterDraft, ParameterChanges, ConstructionDefinition, PlaneRef, PlaneDisplay } from "./generated/protocol.js";
import { Sketch } from "./sketch.js";
import { Body } from "./solid.js";
import type { Parameters, Transport } from "./transport.js";

export type BodyProxy = Omit<WireBodyProxy, "positions" | "normals" | "triangles" | "edgePoints"> & {
  positions: Float32Array;
  normals: Float32Array;
  triangles: Uint32Array;
  edgePoints: Float32Array;
};

export type ExportOptions = Omit<ExportScene, "sceneId">;
export type CaptureOptions = Omit<CaptureScene, "sceneId">;
export type SceneFile = { mediaType: string; bytes: Uint8Array };

function decode({ mediaType, base64 }: EncodedFile): SceneFile {
  return { mediaType, bytes: Uint8Array.from(atob(base64), char => char.charCodeAt(0)) };
}

export class Scene {
  readonly id;
  readonly name;
  readonly construction;
  readonly units;
  readonly materials;
  readonly sketches;
  readonly bodies;
  readonly cam;
  readonly assembly;
  readonly parts;
  readonly timeline;
  readonly history;
  readonly features;
  readonly cache;
  readonly log;
  readonly parameters;

  constructor(private readonly transport: Transport, data: SceneData) {
    this.id = data.id;
    this.name = data.name;
    this.cam = {
      state: () => transport.request("cam.state", {sceneId:this.id}),
      setup: (input: Omit<Parameters<"cam.setup">, "sceneId">) => transport.request("cam.setup", {...input, sceneId:this.id}),
      contour: (input: Omit<Parameters<"cam.contour">, "sceneId">) => transport.request("cam.contour", {...input, sceneId:this.id}),
      pocket: (input: Omit<Parameters<"cam.pocket">, "sceneId">) => transport.request("cam.pocket", {...input, sceneId:this.id}),
      edit: (input: Omit<Parameters<"cam.edit">, "sceneId">) => transport.request("cam.edit", {...input, sceneId:this.id}),
      generate: (input: Omit<Parameters<"cam.generate">, "sceneId">) => transport.request("cam.generate", {...input, sceneId:this.id}),
      generateGcode: (input: Omit<Parameters<"cam.generateGcode">, "sceneId">) => transport.request("cam.generateGcode", {...input, sceneId:this.id}),
    };
    this.assembly = {
      connector: (input: Omit<Parameters<"assembly.connector">,"sceneId">) => transport.request("assembly.connector",{...input,sceneId:this.id}),
      joint: (input: Omit<Parameters<"assembly.joint">,"sceneId">) => transport.request("assembly.joint",{...input,sceneId:this.id}),
      constraint: (input: Omit<Parameters<"assembly.constraint">,"sceneId">) => transport.request("assembly.constraint",{...input,sceneId:this.id}),
      rigidGroup: (input: Omit<Parameters<"assembly.rigidGroup">,"sceneId">) => transport.request("assembly.rigidGroup",{...input,sceneId:this.id}),
      motionLink: (input: Omit<Parameters<"assembly.motionLink">,"sceneId">) => transport.request("assembly.motionLink",{...input,sceneId:this.id}),
      guidedChain: (input: Omit<Parameters<"assembly.guidedChain">,"sceneId">) => transport.request("assembly.guidedChain",{...input,sceneId:this.id}),
      flexibility: (input: Omit<Parameters<"assembly.flexibility">,"sceneId">) => transport.request("assembly.flexibility",{...input,sceneId:this.id}),
      position: (input: Omit<Parameters<"assembly.position">,"sceneId">) => transport.request("assembly.position",{...input,sceneId:this.id}),
      move: (input: Omit<Parameters<"assembly.move">,"sceneId">) => transport.request("assembly.move",{...input,sceneId:this.id}),
      drive: (input: Omit<Parameters<"assembly.drive">,"sceneId">) => transport.request("assembly.drive",{...input,sceneId:this.id}),
      inspect: () => transport.request("assembly.inspect", {sceneId:this.id}),
      interference: (input: Omit<Parameters<"assembly.interference">,"sceneId"> = {}) => transport.request("assembly.interference",{...input,sceneId:this.id}),
    };
    this.parts = {
      list: () => transport.request("scene.parts.list", {sceneId:this.id}),
      activate: (part:string|null) => transport.request("scene.parts.activate",{sceneId:this.id,part}),
      apply: (action:PartAction, editFeature?:string) => transport.request("scene.parts.apply",{sceneId:this.id,action,editFeature}),
    };
    const sceneId = this.id;
    function helix(definition: import("./generated/protocol.js").HelixDefinition, options: {preview:true;editFeature?:string}):Promise<FeaturePreview>;
    function helix(definition: import("./generated/protocol.js").HelixDefinition, options?: {preview?:false;editFeature?:string}):Promise<Feature & {reference:import("./generated/protocol.js").HelixRef}>;
    async function helix(definition: import("./generated/protocol.js").HelixDefinition, options: {preview?:boolean;editFeature?:string}={}) {
      const result=await transport.request("scene.construction.helix",{sceneId,definition,...options});
      return "id" in result ? {...result,reference:{sceneId,id:result.id}} : result;
    }
    this.construction = {
      helix,
      ...data.construction,
      list: async () => { const objects = await transport.request("scene.construction.list", {sceneId:this.id}); Object.assign(this.construction,objects); return objects; },
      create: (definition: ConstructionDefinition, options: {preview?: boolean; editFeature?: string} = {}) => transport.request("scene.construction.create", {sceneId:this.id,definition,...options}),
      resizePlane: (plane: PlaneRef, display: PlaneDisplay) => transport.request("scene.construction.resizePlane", {plane,display}),
    };
    this.materials = { list: () => transport.request("scene.materials.list", { sceneId: this.id }) };
    this.units = Object.freeze({ ...data.units, weight: data.units.weight ?? "g" });
    this.history = {
      status: () => transport.request("scene.history.status", { sceneId: this.id }),
      undo: () => transport.request("scene.history.undo", { sceneId: this.id }),
      redo: () => transport.request("scene.history.redo", { sceneId: this.id }),
    };
    this.timeline = {
      list: () => transport.request("scene.timeline.list", { sceneId: this.id }),
      status: () => transport.request("scene.timeline.status", { sceneId: this.id }),
      seek: (after: number) => transport.request("scene.timeline.seek", { sceneId: this.id, after }),
      branches: {
        create: (options: {after: string | null; name: string}) => transport.request("scene.timeline.branches.create", {sceneId:this.id, ...options}),
        activate: (branch: string) => transport.request("scene.timeline.branches.activate", {sceneId:this.id, branch}),
      },
      recompute: (options: {scope: "active" | "selected" | "all"; branches?: string[]; throughHead?: boolean}) => transport.request("scene.timeline.recompute", {sceneId:this.id, branches:[], ...options}),
      replay: (options: {branch: string; after: string | null}) => transport.request("scene.timeline.replay", {sceneId:this.id, ...options}),
      inspectChange: (id: string, action: TimelineAction) => transport.request("scene.timeline.mutate", {sceneId:this.id, id, action, apply:false, expectedRevision:null}),
      applyChange: (id: string, action: TimelineAction, expectedRevision: string) => transport.request("scene.timeline.mutate", {sceneId:this.id, id, action, apply:true, expectedRevision}),
    };
    this.features = {
      get: (id: string) => transport.request("scene.features.get", { sceneId: this.id, id }),
      faces: (id: string) => transport.request("scene.features.faces", { sceneId: this.id, id }),
      metadata: (id: string, metadata: FeatureMetadata) => transport.request("scene.features.metadata", {sceneId:this.id,id,metadata}),
      related: (id: string) => transport.request("scene.features.related", {sceneId:this.id,id}),
    };
    this.parameters = {
      list: () => transport.request("scene.parameters.list", {sceneId:this.id}),
      preview: (changes: Omit<ParameterChanges,"sceneId"|"preview"|"replaceUsed">) => transport.request("scene.parameters.change",{...changes,sceneId:this.id,preview:true,replaceUsed:false}),
      apply: (changes: Omit<ParameterChanges,"sceneId"|"preview">) => transport.request("scene.parameters.change",{...changes,sceneId:this.id,preview:false}),
      add: async (parameter: Omit<ParameterDraft,"id">) => {
        const before = await this.parameters.list();
        const after = await this.parameters.apply({expectedRevision:before.revision,parameters:[{...parameter,id:null}],remove:[],replaceUsed:false});
        return after.parameters.find(p => !before.parameters.some(old => old.id === p.id))!;
      },
      update: async (id: string, changes: Partial<Omit<ParameterDraft,"id">>) => {
        const before = await this.parameters.list(), parameter = before.parameters.find(p => p.id === id);
        if (!parameter) throw new Error("Parameter does not exist");
        const after = await this.parameters.apply({expectedRevision:before.revision,parameters:[{id,name:parameter.name,unit:parameter.unit,formula:parameter.formula,...changes}],remove:[],replaceUsed:false});
        return after.parameters.find(p => p.id === id)!;
      },
      remove: async (id: string, options: {replaceUsed?: boolean; expectedRevision?: string} = {}) => {
        const expectedRevision = options.expectedRevision ?? (await this.parameters.list()).revision;
        return this.parameters.apply({expectedRevision,parameters:[],remove:[id],replaceUsed:options.replaceUsed ?? false});
      },
    };
    this.log = {read: (after = 0) => transport.request("scene.log.read", {sceneId:this.id,after})};
    this.cache = {
      breakdown: () => transport.request("scene.cache.breakdown", { sceneId: this.id }),
      configure: (budgetBytes: number) => transport.request("scene.cache.configure", { sceneId: this.id, budgetBytes }),
    };
    function intersect(inputs: IntersectSketch, options?: {preview?: false; editFeature?: string}): Promise<Feature>;
    function intersect(inputs: IntersectSketch, options: {preview: true; editFeature?: string}): Promise<FeaturePreview & {sketch: SketchProxy}>;
    function intersect(inputs: IntersectSketch, options: {preview?: boolean; editFeature?: string} = {}) {
      if (inputs.first.sketch.sceneId !== data.id || inputs.second.sketch.sceneId !== data.id)
        throw new Error("Select sketches in this scene");
      return transport.request("sketch.intersect", { ...inputs, ...options });
    }
    this.sketches = {
      intersect,
      findByName: async (name: string) => new Sketch(transport, await transport.request("sketch.find", { sceneId: this.id, name })),
      get: async (id: string) => new Sketch(transport, await transport.request("sketch.find", { sceneId: this.id, id })),
      getProxy: (id: string) => transport.request("sketch.getProxy", { sketch: { sceneId: this.id, id } }),
      create: async <P extends SketchSupport>(plane: P, options: { name?: string } = {}): Promise<Sketch<P>> => {
        if (plane.sceneId !== this.id) throw new Error("Sketch support belongs to another scene");
        const data = await transport.request("sketch.create", { plane, ...options });
        return new Sketch(transport, { ...data, plane: { ...plane } });
      },
    };
    this.bodies = {
      revisions: () => transport.request("scene.bodies.revisions", { sceneId: this.id }),
      all: () => transport.request("scene.bodies.all", { sceneId: this.id }),
      get: async (id: string): Promise<Body> => new Body(transport,
        await transport.request("body.get", { body: { sceneId: this.id, id } })),
    };
  }

  dependencies(branch: string | null = null) { return this.transport.request("scene.dependencies", { sceneId: this.id, branch }); }

  remove(targets: RemoveTarget[]) {
    return this.transport.request("scene.remove", { sceneId: this.id, targets });
  }

  measure(items: MeasurePick[]) {
    return this.transport.request("scene.measure", { sceneId: this.id, items });
  }

  evaluateFormula(expression: Formula<LengthUnit>, options: { expectedDimension: "length"; unit?: LengthUnit; sketch?: SketchRef }): Promise<EvaluatedFormula<LengthUnit>>;
  evaluateFormula(expression: Formula<AngleUnit>, options: { expectedDimension: "angle"; unit?: AngleUnit; sketch?: SketchRef }): Promise<EvaluatedFormula<AngleUnit>>;
  evaluateFormula(expression: Formula<FormulaUnit>, options: { expectedDimension: FormulaDimension; unit?: FormulaUnit; sketch?: SketchRef }): Promise<EvaluatedFormula<FormulaUnit>>;
  evaluateFormula(expression: Formula<FormulaUnit>, options: { expectedDimension: FormulaDimension; unit?: FormulaUnit; sketch?: SketchRef }) {
    return this.transport.request("scene.evaluateFormula", {
      sceneId: this.id, expression, ...options,
      ...(options.sketch ? { sketch: { sceneId: options.sketch.sceneId, id: options.sketch.id } } : {}),
    });
  }

  async getProxyFor(body: BodyRef, options: Omit<ProxyQuery, "body"> = {}): Promise<BodyProxy> {
    if (body.sceneId !== this.id) throw new Error("Body belongs to another scene");
    const result = await this.transport.request("scene.getProxyFor", {
      ...options, body: { sceneId: body.sceneId, id: body.id },
    });
    return { ...result, positions: new Float32Array(result.positions), normals: new Float32Array(result.normals),
      triangles: new Uint32Array(result.triangles), edgePoints: new Float32Array(result.edgePoints) };
  }

  /** Serialize committed history and evaluated objects into a portable .pamatcad archive. */
  async save(presentation?: string) {
    return this.transport.request("scene.save", { sceneId: this.id, presentation });
  }

  async discardPreview(): Promise<void> {
    await this.transport.request("scene.discardPreview", { sceneId: this.id });
  }

  /** Release this scene and all its previews. Existing references become invalid. */
  async close(): Promise<void> {
    await this.transport.request("scene.close", { sceneId: this.id });
  }

  async export(options: ExportOptions): Promise<SceneFile> {
    return decode(await this.transport.request("scene.export", { ...options, sceneId: this.id }));
  }

  async capture(options: CaptureOptions): Promise<SceneFile> {
    return decode(await this.transport.request("scene.capture", { ...options, sceneId: this.id }));
  }

}

