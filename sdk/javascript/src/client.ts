import type { MaterialChange, MaterialEdits, SolidMaterial } from "./generated/protocol.js";
import type { Loft, LoftFeature, LoftPreview } from "./generated/protocol.js";
import type { SweepParameters, SweepFeature as WireSweepFeature, SweepPreview, ConstructionPath } from "./generated/protocol.js";
import type { RevolveAxis, RevolveParameters, RevolveProfiles, RevolveFeature as WireRevolveFeature, RevolvePreview } from "./generated/protocol.js";
import { Sketch } from "./sketch.js";
import type { ExtrudeFeature as WireExtrudeFeature, ExtrudeFaceSelector, ExtrudeParameters, ExtrudePreview, LineRef, ProfileRef, Profiles, SceneUnits } from "./generated/protocol.js";
import { Body } from "./solid.js";
import { Scene } from "./scene.js";
import type { Transport } from "./transport.js";
import type { FilletEdge, FilletParameters, FilletFeature, FilletPreview } from "./generated/protocol.js";
import type { Shell, ShellFeature, ShellPreview } from "./generated/protocol.js";
import type { OffsetFace, OffsetFaceFeature, OffsetFacePreview } from "./generated/protocol.js";
import type { Feature, FeaturePreview, SplitBody, SolidBoolean } from "./generated/protocol.js";
import type { SolidAlign, SolidMove, SolidMirror, SolidPatternSources } from "./generated/protocol.js";
import type { ImportSolid } from "./generated/protocol.js";
import type { ChamferEdge, ChamferEdgeScope, ChamferParameters, ChamferFeature, ChamferPreview } from "./generated/protocol.js";
import { WebSocketTransport } from "./transports/websocket.js";

type SweepOptions = SweepParameters & { targets?: Body[] };
export type SweepFeature = WireSweepFeature & { readonly faces: ReturnType<typeof extrudeFaces> };

type RevolveOptions = RevolveParameters & { targets?: Body[] };
export type RevolveFeature = WireRevolveFeature & { readonly faces: ReturnType<typeof extrudeFaces> };

type ExtrudeOptions = ExtrudeParameters & { targets?: Body[] };
export type ExtrudeFeature = WireExtrudeFeature & { readonly faces: ReturnType<typeof extrudeFaces> };
type FeatureFor<P extends Profiles, O extends ExtrudeOptions> = Omit<ExtrudeFeature, "faces"> & {
  operation: { inputs: { profile: P } };
  faces: Omit<ExtrudeFeature["faces"], "startCap"> & (
    O extends { type: "twoSides" | "symmetric" } ? { startCap: (args: { profile: ProfileRef }) => null } :
    O extends { type: "oneSide" } ? { startCap: ExtrudeFeature["faces"]["endCap1"] } :
    "type" extends keyof O ? Pick<ExtrudeFeature["faces"], "startCap"> :
    { startCap: ExtrudeFeature["faces"]["endCap1"] }
  );
};

function extrudeFaces(transport: Transport, feature: string, twoSided: boolean, command: "extrude" | "revolve" | "sweep" = "extrude") {
  function select(profile: ProfileRef, selector: ExtrudeFaceSelector) {
    const query = { feature, profile, selector };
    return {
      all: () => transport.request(`solid.${command}.faces.all`, query),
      only: () => transport.request(`solid.${command}.faces.only`, query),
    };
  }
  return {
    endCap1: ({ profile }: { profile: ProfileRef }) => select(profile, { role: "endCap1" }),
    endCap2: ({ profile }: { profile: ProfileRef }) => select(profile, { role: "endCap2" }),
    startCap: ({ profile }: { profile: ProfileRef }) => twoSided ? null : select(profile, { role: "startCap" }),
    sideFaces1: ({ profile, edge }: { profile: ProfileRef; edge?: LineRef }) =>
      select(profile, edge ? { role: "sideFaces1", edge } : { role: "sideFaces1" }),
    sideFaces2: ({ profile, edge }: { profile: ProfileRef; edge?: LineRef }) =>
      select(profile, edge ? { role: "sideFaces2", edge } : { role: "sideFaces2" }),
  };
}

export class Core {
  readonly performance;
  readonly materials;
  readonly scene;
  readonly body;
  readonly support;
  readonly mesh;
  readonly sheetMetal;
  readonly surface;
  readonly solid;

  constructor(private readonly transport: Transport) {
    this.performance = (settings?: import("./generated/protocol.js").ThreadSettings,
      cache?: Omit<import("./generated/protocol.js").PerformanceRequest, "settings">) =>
      transport.request("core.performance", { ...(settings ? {settings} : {}), ...cache });
    this.materials = {
      collections: () => transport.request("materials.collections", {}),
      edit: (changes: MaterialChange[], options: Partial<Pick<MaterialEdits,"preview"|"revision">> = {}) =>
        transport.request("materials.edit", { changes, revision: options.revision, preview: options.preview ?? false }),
    };
    this.scene = {
      open: async (base64: string) => {
        const opened = await transport.request("scene.open", { base64 });
        return { ...opened, scene: new Scene(transport, opened.scene) };
      },
      create: async (name: string | null = null, units?: SceneUnits, defaultMaterial?: SolidMaterial): Promise<Scene> =>
        new Scene(transport, await transport.request("scene.create", { name, units, defaultMaterial })),
    };
    function extrude<P extends Profiles, O extends ExtrudeOptions>(
      profile: P, options: O & Record<Exclude<keyof O, keyof ExtrudeOptions>, never>, execution?: { preview?: false; editFeature?: string },
    ): Promise<FeatureFor<P, O>>;
    function extrude(profile: Profiles, options: ExtrudeOptions, execution: { preview: true; editFeature?: string }): Promise<ExtrudePreview>;
    function extrude(profile: Profiles, options: ExtrudeOptions, execution: { preview: boolean; editFeature?: string }): Promise<ExtrudeFeature | ExtrudePreview>;
    function extrude(profile: Profiles, options: ExtrudeOptions, execution?: { preview?: boolean; editFeature?: string }) {
      const { targets, ...parameters } = options;
      return transport.request("solid.extrude", {
        profile, parameters, ...execution,
        targets: targets?.map(({ sceneId, id }) => ({ sceneId, id })),
      }).then(result => {
        if (!("id" in result)) return result;
        if (result.operation.type !== "extrude") throw new Error("Expected an extrusion result");
        // Keep SDK query methods out of the serialized feature.
        return Object.defineProperty({ ...result }, "faces", { value: extrudeFaces(transport, result.id, (result.operation.parameters.type ?? "oneSide") !== "oneSide") }) as ExtrudeFeature;
      });
    }
    function revolve(profile: RevolveProfiles | Sketch, axis: RevolveAxis, options?: RevolveOptions, execution?: {preview?:false;editFeature?:string}): Promise<RevolveFeature>;
    function revolve(profile: RevolveProfiles | Sketch, axis: RevolveAxis, options: RevolveOptions, execution: {preview:true;editFeature?:string}): Promise<RevolvePreview>;
    function revolve(profile: RevolveProfiles | Sketch, axis: RevolveAxis, options: RevolveOptions = {}, execution?: {preview?:boolean;editFeature?:string}) {
      const {targets,...parameters}=options;
      const input=profile instanceof Sketch ? {sceneId:profile.sceneId,id:profile.id} : profile;
      return transport.request("solid.revolve",{profile:input,axis,parameters,...execution,targets:targets?.map(({sceneId,id})=>({sceneId,id}))}).then(result=>{
        if (!("id" in result)) return result;
        if (result.operation.type !== "revolve") throw new Error("Expected a Revolve result");
        const extent=result.operation.parameters.extent;
        const two=extent?.type==="partial" && (extent.sides ?? "oneSide")!=="oneSide";
        return Object.defineProperty({...result},"faces",{value:extrudeFaces(transport,result.id,two,"revolve")}) as RevolveFeature;
      });
    }
    function loft(command: Loft, execution?: {preview?: false; editFeature?: string}): Promise<LoftFeature>;
    function loft(command: Loft, execution: {preview: true; editFeature?: string}): Promise<LoftPreview>;
    function loft(command: Loft, execution?: {preview?: boolean; editFeature?: string}) {
      return transport.request("solid.loft", {...command, ...execution});
    }
    function sweep(profile: Profiles, path: ConstructionPath, options?: SweepOptions, execution?: {preview?:false;editFeature?:string}): Promise<SweepFeature>;
    function sweep(profile: Profiles, path: ConstructionPath, options: SweepOptions, execution: {preview:true;draft?:boolean;editFeature?:string}): Promise<SweepPreview>;
    function sweep(profile: Profiles, path: ConstructionPath, options: SweepOptions = {}, execution?: {preview?:boolean;draft?:boolean;editFeature?:string}) {
      const {targets,...parameters}=options;
      return transport.request("solid.sweep",{profile,path,parameters,...execution,targets:targets?.map(({sceneId,id})=>({sceneId,id}))}).then(result=>{
        if (!("id" in result)) return result;
        if (result.operation.type !== "sweep") throw new Error("Expected a Sweep result");
        return Object.defineProperty({...result},"faces",{value:extrudeFaces(transport,result.id,false,"sweep")}) as SweepFeature;
      });
    }
    function fillet(edges: FilletEdge[], parameters: FilletParameters, execution?: {preview?:false;editFeature?:string}): Promise<FilletFeature>;
    function fillet(edges: FilletEdge[], parameters: FilletParameters, execution: {preview:true;editFeature?:string}): Promise<FilletPreview>;
    function fillet(edges: FilletEdge[], parameters: FilletParameters, execution?: {preview?:boolean;editFeature?:string}) {
      return transport.request("solid.fillet", {edges, parameters, ...execution});
    }
    function pattern(command: import("./generated/protocol.js").SolidPattern, execution?: { preview?: false; editFeature?: string }): Promise<import("./generated/protocol.js").Feature>;
    function pattern(command: import("./generated/protocol.js").SolidPattern, execution: { preview: true; editFeature?: string }): Promise<import("./generated/protocol.js").FeaturePreview>;
    function pattern(command: import("./generated/protocol.js").SolidPattern, execution?: { preview?: boolean; editFeature?: string }) {
      return transport.request("solid.pattern", { ...command, ...execution });
    }
    type Execution = {preview?:boolean;editFeature?:string};
    function fitCurvedSurface(command: import("./generated/protocol.js").MeshFitCurvedSurface, execution?: Execution): Promise<Feature | FeaturePreview>;
    function fitCurvedSurface(command: import("./generated/protocol.js").LegacyCurvedSurface, execution: Execution & {editFeature:string}): Promise<Feature | FeaturePreview>;
    function fitCurvedSurface(command: import("./generated/protocol.js").CurvedSurfaceInputs, execution?: Execution) {
      return transport.request("mesh.fitCurvedSurface", {...command, ...execution});
    }
    function align(command:SolidAlign, execution?:Execution & {preview?:false}):Promise<Feature>;
    function align(command:SolidAlign, execution:Execution & {preview:true}):Promise<FeaturePreview>;
    function align(command:SolidAlign, execution?:Execution) {
      return transport.request("solid.align", { ...command, ...execution });
    }
    type MoveOptions = Omit<SolidMove, "sceneId" | "bodies">;
    function move(sceneId:string,bodies:SolidMove["bodies"],options:MoveOptions,execution?:Execution & {preview?:false}):Promise<Feature>;
    function move(sceneId:string,bodies:SolidMove["bodies"],options:MoveOptions,execution:Execution & {preview:true}):Promise<FeaturePreview>;
    function move(sceneId:string,bodies:SolidMove["bodies"],{pivot,translation,rotation,copy}:MoveOptions,execution?:Execution) {
      return transport.request("solid.move", { sceneId, bodies, pivot, translation, rotation, copy, ...execution });
    }
    type MirrorPlane = SolidMirror["plane"];
    function mirror(sceneId:string,source:SolidPatternSources,plane:MirrorPlane,execution?:Execution & {preview?:false}):Promise<Feature>;
    function mirror(sceneId:string,source:SolidPatternSources,plane:MirrorPlane,execution:Execution & {preview:true}):Promise<FeaturePreview>;
    function mirror(sceneId:string,source:SolidPatternSources,plane:MirrorPlane,execution?:Execution) {
      return transport.request("solid.mirror", { sceneId, source, plane, ...execution });
    }
    function chamfer(edges: ChamferEdge[], parameters: ChamferParameters, execution?: {preview?: false; editFeature?: string; edgeScope?: ChamferEdgeScope}): Promise<ChamferFeature>;
    function chamfer(edges: ChamferEdge[], parameters: ChamferParameters, execution: {preview: true; editFeature?: string; edgeScope?: ChamferEdgeScope}): Promise<ChamferPreview>;
    function chamfer(edges: ChamferEdge[], parameters: ChamferParameters, execution?: {preview?: boolean; editFeature?: string; edgeScope?: ChamferEdgeScope}) {
      return transport.request("solid.chamfer", {edges, parameters, ...execution});
    }
    function offsetFace(command: OffsetFace, execution?: {preview?: false; editFeature?: string}): Promise<OffsetFaceFeature>;
    function offsetFace(command: OffsetFace, execution: {preview: true; editFeature?: string}): Promise<OffsetFacePreview>;
    function offsetFace(command: OffsetFace, execution?: {preview?: boolean; editFeature?: string}) {
      return transport.request("solid.offsetFace", {...command, ...execution});
    }
    function shell(command: Shell, execution?: {preview?: false; editFeature?: string}): Promise<ShellFeature>;
    function shell(command: Shell, execution: {preview: true; editFeature?: string}): Promise<ShellPreview>;
    function shell(command: Shell, execution?: {preview?: boolean; editFeature?: string}) {
      return transport.request("solid.shell", {...command, ...execution});
    }
    const importSolid = (source: ImportSolid) => transport.request("solid.import", source);
    function boolean(command: SolidBoolean, execution?: {preview?: false; editFeature?: string}): Promise<Feature>;
    function boolean(command: SolidBoolean, execution: {preview: true; editFeature?: string}): Promise<FeaturePreview>;
    function boolean(command: SolidBoolean, execution?: {preview?: boolean; editFeature?: string}) {
      return transport.request("solid.boolean", {...command, ...execution});
    }
    function splitBody(command: SplitBody, execution?: {preview?: false; editFeature?: string}): Promise<Feature>;
    function splitBody(command: SplitBody, execution: {preview: true; editFeature?: string}): Promise<FeaturePreview>;
    function splitBody(command: SplitBody, execution?: {preview?: boolean; editFeature?: string}) {
      return transport.request("solid.splitBody", {...command, ...execution});
    }
    this.body = {
      cutWithPins: (command: import("./generated/protocol.js").CutWithPins, execution?: Execution) =>
        transport.request("body.cutWithPins", {...command, ...execution}),
    };
    this.support = {
      membraneSlot: (command: import("./generated/protocol.js").MembraneSlot, execution?: Execution) =>
        transport.request("support.membraneSlot", {...command, ...execution}),
      branchedSlot: (command: import("./generated/protocol.js").BranchedSlot, execution?: Execution) =>
        transport.request("support.branchedSlot", {...command, ...execution}),
      membraneBottom: (command: import("./generated/protocol.js").MembraneBottom, execution?: Execution) =>
        transport.request("support.membraneBottom", {...command, ...execution}),
      branchedBottom: (command: import("./generated/protocol.js").BranchedBottom, execution?: Execution) =>
        transport.request("support.branchedBottom", {...command, ...execution}),
      membraneSide: (command: import("./generated/protocol.js").MembraneSide, execution?: Execution) =>
        transport.request("support.membraneSide", {...command, ...execution}),
      branchedSide: (command: import("./generated/protocol.js").BranchedSide, execution?: Execution) =>
        transport.request("support.branchedSide", {...command, ...execution}),
    };
    this.mesh = {
      import:(source:import("./generated/protocol.js").MeshImport, execution?:Execution)=>transport.request("mesh.import",{...source,...execution}),
      move:(command:import("./generated/protocol.js").MeshMove,execution?:Execution)=>transport.request("mesh.move",{...command,...execution}),
      pointsToPlane:(command:import("./generated/protocol.js").MeshPointsToPlane,execution?:Execution)=>transport.request("mesh.pointsToPlane",{...command,...execution}),
      pointsToPerpendicularPlane:(command:import("./generated/protocol.js").MeshPointsToPerpendicularPlane,execution?:Execution)=>transport.request("mesh.pointsToPerpendicularPlane",{...command,...execution}),
      pointsToParallelPlane:(command:import("./generated/protocol.js").MeshPointsToParallelPlane,execution?:Execution)=>transport.request("mesh.pointsToParallelPlane",{...command,...execution}),
      crossSections:(command:import("./generated/protocol.js").MeshCrossSections,execution?:Execution)=>transport.request("mesh.crossSections",{...command,...execution}),
      parallelPlanes:(command:import("./generated/protocol.js").MeshParallelPlanes,execution?:Execution)=>transport.request("mesh.parallelPlanes",{...command,...execution}),
      regions:(command:import("./generated/protocol.js").MeshRegions,execution?:Execution)=>transport.request("mesh.regions",{...command,...execution}),
      generateRegions: (input: import("./generated/protocol.js").MeshGenerateRegions, execution?: Execution) =>
        transport.request("mesh.generateRegions", {...input, ...execution}),
      regenerateRegions: (input: import("./generated/protocol.js").MeshRegenerateRegions, execution?: Execution) =>
        transport.request("mesh.regenerateRegions", {...input, ...execution}),
      combineRegions: (input: import("./generated/protocol.js").MeshCombineRegions, execution?: Execution) =>
        transport.request("mesh.combineRegions", {...input, ...execution}),
      splitRegion: (input: import("./generated/protocol.js").MeshSplitRegion, execution?: Execution) =>
        transport.request("mesh.splitRegion", {...input, ...execution}),
      createRegion: (input: import("./generated/protocol.js").MeshCreateRegion, execution?: Execution) =>
        transport.request("mesh.createRegion", {...input, ...execution}),
      reassignTriangles: (input: import("./generated/protocol.js").MeshReassignTriangles, execution?: Execution) =>
        transport.request("mesh.reassignTriangles", {...input, ...execution}),
      assignSurface: (input: import("./generated/protocol.js").MeshAssignSurface, execution?: Execution) =>
        transport.request("mesh.assignSurface", {...input, ...execution}),
      refitRegions: (input: import("./generated/protocol.js").MeshRefitRegions, execution?: Execution) =>
        transport.request("mesh.refitRegions", {...input, ...execution}),
      removeRegions: (input: import("./generated/protocol.js").MeshRemoveRegions, execution?: Execution) =>
        transport.request("mesh.removeRegions", {...input, ...execution}),
      simplify:(command:import("./generated/protocol.js").MeshSimplify,execution?:Execution)=>transport.request("mesh.simplify",{...command,...execution}),
      orient:(command:import("./generated/protocol.js").MeshOrient,execution?:Execution)=>transport.request("mesh.orient",{...command,...execution}),
      calibrate:(command:import("./generated/protocol.js").MeshCalibrate,execution?:Execution)=>transport.request("mesh.calibrate",{...command,...execution}),
      fitFlatSurface: (command: import("./generated/protocol.js").MeshFitFlatSurface, execution?: Execution) => transport.request("mesh.fitFlatSurface", {...command, ...execution}),
      fitCurvedSurface,
      scale:(command:import("./generated/protocol.js").MeshScale,execution?:Execution)=>transport.request("mesh.scale",{...command,...execution}),
      tessellate:(command:import("./generated/protocol.js").MeshTessellate,execution?:Execution)=>transport.request("mesh.tessellate",{...command,...execution}),
    };
    function coil(input: import("./generated/protocol.js").Coil, execution?: {preview?:false; editFeature?:string}): Promise<Feature>;
    function coil(input: import("./generated/protocol.js").Coil, execution: {preview:true; editFeature?:string}): Promise<FeaturePreview>;
    function coil(input: import("./generated/protocol.js").Coil, execution?: {preview?:boolean; editFeature?:string}) {
      return transport.request("solid.coil",{...input,...execution});
    }
    function thread(input: import("./generated/protocol.js").Thread, execution?: {preview?:false; editFeature?:string}): Promise<Feature>;
    function thread(input: import("./generated/protocol.js").Thread, execution: {preview:true; editFeature?:string}): Promise<FeaturePreview>;
    function thread(input: import("./generated/protocol.js").Thread, execution?: {preview?:boolean; editFeature?:string}) {
      return transport.request("solid.thread",{...input,...execution});
    }
    const threadCatalog=()=>transport.request("solid.thread.catalog",{});
    this.sheetMetal = {
      rules: {list: (scene: import("./generated/protocol.js").SceneQuery) => transport.request("sheetMetal.rules.list", scene)},
      info: (body: import("./generated/protocol.js").BodyRef) => transport.request("sheetMetal.info", body),
      flatPattern: (body: import("./generated/protocol.js").BodyRef) => transport.request("sheetMetal.flatPattern", body),
      exportDxf: (options: import("./generated/protocol.js").SheetExport) => transport.request("sheetMetal.exportDxf", options),
      baseFlange: (command: import("./generated/protocol.js").BaseFlange, execution?: Execution) => transport.request("sheetMetal.baseFlange", {...command,...execution}),
      edgeFlange: (command: import("./generated/protocol.js").EdgeFlange, execution?: Execution) => transport.request("sheetMetal.edgeFlange", {...command,...execution}),
      bend: (command: import("./generated/protocol.js").Bend, execution?: Execution) => transport.request("sheetMetal.bend", {...command,...execution}),
      cutout: (command: import("./generated/protocol.js").Cutout, execution?: Execution) => transport.request("sheetMetal.cutout", {...command,...execution}),
      sheetHole: (command: import("./generated/protocol.js").SheetHole, execution?: Execution) => transport.request("sheetMetal.sheetHole", {...command,...execution}),
      sheetSlot: (command: import("./generated/protocol.js").SheetSlot, execution?: Execution) => transport.request("sheetMetal.sheetSlot", {...command,...execution}),
      punch: (command: import("./generated/protocol.js").Punch, execution?: Execution) => transport.request("sheetMetal.punch", {...command,...execution}),
      sheetRectangularPattern: (command: import("./generated/protocol.js").SheetRectangularPattern, execution?: Execution) => transport.request("sheetMetal.sheetRectangularPattern", {...command,...execution}),
      sheetCircularPattern: (command: import("./generated/protocol.js").SheetCircularPattern, execution?: Execution) => transport.request("sheetMetal.sheetCircularPattern", {...command,...execution}),
      sheetMirror: (command: import("./generated/protocol.js").SheetMirror, execution?: Execution) => transport.request("sheetMetal.sheetMirror", {...command,...execution}),
      unfold: (command: import("./generated/protocol.js").Unfold, execution?: Execution) => transport.request("sheetMetal.unfold", {...command,...execution}),
      refold: (command: import("./generated/protocol.js").Refold, execution?: Execution) => transport.request("sheetMetal.refold", {...command,...execution}),
      convertToSolid: (command: import("./generated/protocol.js").ConvertToSolid, execution?: Execution) => transport.request("sheetMetal.convertToSolid", {...command,...execution}),
    };
    this.surface = {
      patch: (command: import("./generated/protocol.js").SurfacePatch, execution?: Execution) => transport.request("surface.patch", {...command,...execution}),
      extrude: (command: import("./generated/protocol.js").SurfaceExtrude, execution?: Execution) => transport.request("surface.extrude", {...command,...execution}),
      sweep: (command: import("./generated/protocol.js").SurfaceSweep, execution?: Execution) => transport.request("surface.sweep", {...command,...execution}),
      revolve: (command: import("./generated/protocol.js").SurfaceRevolve, execution?: Execution) => transport.request("surface.revolve", {...command,...execution}),
      loft: (command: import("./generated/protocol.js").SurfaceLoft, execution?: Execution) => transport.request("surface.loft", {...command,...execution}),
      trim: (command: import("./generated/protocol.js").SurfaceTrim, execution?: Execution) => transport.request("surface.trim", {...command,...execution}),
      stitch: (command: import("./generated/protocol.js").SurfaceStitch, execution?: Execution) => transport.request("surface.stitch", {...command,...execution}),
      unstitch: (command: import("./generated/protocol.js").SurfaceUnstitch, execution?: Execution) => transport.request("surface.unstitch", {...command,...execution}),
      moveFaces: (command: import("./generated/protocol.js").SurfaceMoveFaces, execution?: Execution) => transport.request("surface.moveFaces", {...command,...execution}),
      deleteFaces: (command: import("./generated/protocol.js").SurfaceDeleteFaces, execution?: Execution) => transport.request("surface.deleteFaces", {...command,...execution}),
      reverseNormals: (command: import("./generated/protocol.js").SurfaceReverseNormals, execution?: Execution) => transport.request("surface.reverseNormals", {...command,...execution}),
      extend: (command: import("./generated/protocol.js").SurfaceExtend, execution?: Execution) => transport.request("surface.extend", {...command,...execution}),
      cutByPlane: (command: import("./generated/protocol.js").SurfaceCutByPlane, execution?: Execution) => transport.request("surface.cutByPlane", {...command,...execution}),
      editControlPoints: (command: import("./generated/protocol.js").SurfaceEditControlPoints, execution?: Execution) => transport.request("surface.editControlPoints", {...command,...execution}),
      import: (command: import("./generated/protocol.js").SurfaceImport, execution?: Execution) => transport.request("surface.import", {...command,...execution}),
      controlNet: (face: import("./generated/protocol.js").FaceRef) => transport.request("surface.controlNet", {face}),
      properties: (body: import("./generated/protocol.js").BodyRef) => transport.request("surface.properties", {body}),
    };
    this.solid = { coil, thread, threadCatalog, import: importSolid, shell, offsetFace, splitBody, boolean, extrude, revolve, fillet, chamfer, sweep, loft, pattern, move, align, mirror };
  }

  static async connect(url: string): Promise<Core> {
    return new Core(await WebSocketTransport.connect(url));
  }

  close(): void { this.transport.close(); }
}

