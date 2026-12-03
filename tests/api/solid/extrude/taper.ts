import assert from "node:assert/strict";
import { test } from "node:test";
import { Core, CoreError, WebSocketTransport, type Body, type FaceRef, type ExtrudeParameters, type Method, type Parameters } from "@pamatcad/sdk";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCore } from "../../../support/core.js";
import { circle, rectangle, near, volume } from "../../../support/extrude.js";

async function disk(body: Body, face: FaceRef, radius: number, z: number) {
  const p = await body.faces.properties(face);
  assert.equal(p.surface, "plane");
  near(p.areaMm2, Math.PI * radius ** 2);
  near(p.centroid[2], z);
}

const frustumVolume = Math.PI * 4 / 3 * (100 + 140 + 196);

test("one-sided taper expands a circular cap", async t => {
  const { core, scene } = await startCore(t, "one-sided-taper");
  const { profile } = await circle(scene, 10);
  const f = await core.solid.extrude(profile, { length1: 4, taperAngle1: 45 });
  const body = await scene.bodies.get(f.newSolids[0]!.id);
  await disk(body, await f.faces.startCap({ profile })!.only(), 10, 0);
  await disk(body, await f.faces.endCap1({ profile }).only(), 14, 4);
  near(await volume(body), frustumVolume);
});

test("an inward taper reaches full containment before its profile closes", async t => {
  const { core, scene } = await startCore(t, "inward-taper-to-object");
  const target = await circle(scene, 2);
  const cylinder = await core.solid.extrude(target.profile, {
    start: { type: "offset", offset: 1 }, length1: 15,
  });
  const { profile } = await circle(scene, 5);
  const feature = await core.solid.extrude(profile, {
    taperAngle1: -45,
    extent1: { type: "toObject", body: cylinder.newSolids[0]!, extent: "intersect" },
  });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  await disk(body, await feature.faces.endCap1({ profile }).only(), 2, 3);
  near(await volume(body), 39 * Math.PI);
});

test("two independent tapers retain their source-edge side selectors", async t => {
  const { core, scene } = await startCore(t, "independent-tapers");
  const { profile, edge } = await circle(scene, 10);
  const f = await core.solid.extrude(profile, { type: "twoSides", length1: 4, length2: 4, taperAngle1: 45, taperAngle2: 0 });
  const body = await scene.bodies.get(f.newSolids[0]!.id);
  await disk(body, await f.faces.endCap1({ profile }).only(), 14, 4);
  await disk(body, await f.faces.endCap2({ profile }).only(), 10, -4);
  assert.equal((await body.faces.properties(await f.faces.sideFaces1({ profile, edge }).only())).surface, "cone");
  assert.equal((await body.faces.properties(await f.faces.sideFaces2({ profile, edge }).only())).surface, "cylinder");
  near(await volume(body), frustumVolume + 400 * Math.PI);
});

test("symmetric taper expands both ends from the original circle", async t => {
  const { core, scene } = await startCore(t, "symmetric-taper");
  const { profile } = await circle(scene, 10);
  const f = await core.solid.extrude(profile, { type: "symmetric", symmetricLength: "total", length1: 8, taperAngle1: 45 });
  const body = await scene.bodies.get(f.newSolids[0]!.id);
  await disk(body, await f.faces.endCap1({ profile }).only(), 14, 4);
  await disk(body, await f.faces.endCap2({ profile }).only(), 14, -4);
  near(await volume(body), 2 * frustumVolume);
});

for (const fit of [false, true]) test(`${fit ? "fit" : "control"} spline taper retains caps, source faces and replay`, async t => {
  const {core, scene} = await startCore(t, "spline-taper");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const spline = await sketch.primitives.add("spline", {points: [[0,0],[5,8],[15,8],[20,0]], fit});
  const line = await sketch.primitives.add("line", {from: [20,0], to: [0,0]});
  await sketch.complete();
  const profile = await sketch.regions.only();
  const straight = await core.solid.extrude(profile, {length1: 15}, {preview: true});
  const straightVolume = straight.newSolidProperties[0]!.volume.value;
  const cases: [ExtrudeParameters, number, number][] = [
    [{length1: 15, taperAngle1: 5}, 15, 0],
    [{length1: 15, taperAngle1: -5}, 15, 0],
    [{length1: -15, taperAngle1: 5, start: {type: "offset", offset: 2}}, -13, 2],
    [{type: "twoSides", length1: 15, length2: 15, taperAngle1: 5, taperAngle2: -5}, 15, -15],
    [{type: "symmetric", length1: 30, taperAngle1: 5}, 15, -15],
  ];
  const values: number[] = [];
  const savedFaces: FaceRef[][] = [];
  const bodyIds: string[] = [];
  for (const [parameters, z1, z2] of cases) {
    const options = {...parameters, mode: "newBody" as const};
    const before = await scene.timeline.list(), revisions = await scene.bodies.revisions();
    const preview = await core.solid.extrude(profile, options, {preview: true});
    assert.deepEqual(await scene.timeline.list(), before);
    assert.deepEqual(await scene.bodies.revisions(), revisions);
    const feature = await core.solid.extrude(profile, options);
    const body = await scene.bodies.get(feature.newSolids[0]!.id);
    bodyIds.push(body.id);
    const actual = await volume(body); values.push(actual);
    near(actual, preview.newSolidProperties[0]!.volume.value);
    const cap1 = await feature.faces.endCap1({profile}).only();
    const cap2 = await (feature.faces.startCap({profile}) ?? feature.faces.endCap2({profile})).only();
    for (const [cap, z] of [[cap1, z1], [cap2, z2]] as const) {
      const p = await body.faces.properties(cap); assert.equal(p.surface, "plane"); near(p.centroid[2], z);
    }
    const selected = [cap1, cap2];
    for (const side of parameters.type ? [1,2] : [1]) for (const edge of [spline.curves[0]!, line.curves[0]!]) {
      const faces = await (side === 1 ? feature.faces.sideFaces1({profile, edge}) : feature.faces.sideFaces2({profile, edge})).all();
      assert.ok(faces.length); selected.push(...faces);
    }
    assert.deepEqual(new Set((await body.faces.all()).map(f => JSON.stringify(f))), new Set(selected.map(f => JSON.stringify(f))));
    savedFaces.push(selected);
    const proxy = await scene.getProxyFor(feature.newSolids[0]!);
    const caps = new Set([cap1,cap2].map(f=>JSON.stringify(f)));
    for (const range of proxy.faces) if (!caps.has(JSON.stringify(range.face))) {
      for (let triangle=range.firstTriangle; triangle<range.firstTriangle+range.triangleCount; triangle++) {
        for (let corner=0; corner<3; corner++) {
          const vertex = proxy.triangles[triangle*3+corner]!;
          const x = proxy.positions[vertex*3]!;
          // Sharp corner joins extend the spline surface beyond its original
          // domain; measure their slightly larger angular approximation too.
          near(Math.asin(Math.min(1,Math.abs(proxy.normals[vertex*3+2]!)))*180/Math.PI,5,x<0 || x>20 ? 0.002 : 0.001);
        }
      }
    }
    await scene.cache.configure(0);
    const status = await scene.timeline.status();
    await scene.timeline.replay({branch: status.branch, after: null});
    near(await volume(body), actual);
    near((await body.faces.properties(cap1)).centroid[2], z1);
    for (const face of selected) assert.ok((await body.faces.properties(face)).areaMm2 > 0);
  }
  assert.ok(values[0]! > straightVolume && values[1]! < straightVolume);
  near(values[2]!, values[0]!);
  // The existing non-adaptive volume query integrates trimmed spline faces
  // differently after fusion. Replay is exact; cross-topology mass comparisons
  // use the same 0.2% allowance as the rational-spline projection tests.
  near(values[3]! / (values[0]! + values[1]!), 1, 0.002);
  near(values[4]! / (2 * values[0]!), 1, 0.002);
  const saved = await scene.save(), opened = await core.scene.open(saved.file.base64);
  assert.equal((await opened.scene.bodies.all()).length,bodyIds.length);
  for (let i=0; i<bodyIds.length; i++) {
    const body = await opened.scene.bodies.get(bodyIds[i]!); near(await volume(body), values[i]!);
    for (const face of savedFaces[i]!) assert.ok((await body.faces.properties({...face,sceneId:opened.scene.id})).areaMm2 > 0);
  }
  await opened.scene.close();
});

for (const plane of ["xy", "xz", "yz"] as const) test(`general taper accuracy on ${plane}: ellipse sections and volume`, async t => {
  const {core, scene} = await startCore(t, "taper-accuracy");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes[plane]);
  const ellipse = await sketch.primitives.add("ellipse", {center: [0,0], major: 10, minor: 8});
  await sketch.complete(); const profile = await sketch.regions.only();
  // Independent Simpson integration of the ellipse perimeter; parallel-curve
  // area and its height integral provide analytic checks of the swept solid.
  const steps = 4096, step = 2 * Math.PI / steps;
  let perimeter = 0;
  for (let i=0; i<=steps; i++) perimeter += (i===0 || i===steps ? 1 : i%2 ? 4 : 2) * Math.hypot(10*Math.sin(i*step), 8*Math.cos(i*step));
  perimeter *= step / 3;
  for (const angle of [5,-5]) for (const height of [3.75,7.5,15]) {
    const slope = Math.tan(angle * Math.PI / 180), d = height * slope;
    const expectedArea = 80*Math.PI + perimeter*d + Math.PI*d*d;
    const expectedVolume = 80*Math.PI*height + perimeter*slope*height*height/2 + Math.PI*slope*slope*height**3/3;
    const feature = await core.solid.extrude(profile, {length1: height, taperAngle1: angle, mode: "newBody"});
    const body = await scene.bodies.get(feature.newSolids[0]!.id);
    const cap = await body.faces.properties(await feature.faces.endCap1({profile}).only());
    near(cap.areaMm2 / expectedArea, 1, 1e-4);
    near((await volume(body)) / expectedVolume, 1, 1e-4);
    assert.ok((await feature.faces.sideFaces1({profile, edge: ellipse.curves[0]!}).all()).length);
  }
});

test("closed spline tapers shrink and expand holes and reject singular results atomically", async t => {
  const {core, scene} = await startCore(t, "spline-taper-holes");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const spline = await sketch.primitives.add("spline", {points: [[10,0],[0,8],[-10,0],[0,-8]], fit: true, closed: true});
  const hole = await sketch.primitives.add("circle", {center: [0,0], diameter: 4});
  await sketch.complete();
  const profile = (await sketch.getProxy()).regions.find(r => r.holes.length === 1)!.region;
  const before = await scene.timeline.list();
  for (const angle of [90, -90, Math.atan(2/15)*180/Math.PI]) for (const preview of [true,false]) {
    await assert.rejects(core.solid.extrude(profile, {length1: 15, taperAngle1: angle}, {preview}),
      e => e instanceof CoreError && e.details?.code === "INVALID_PARAMETER");
    assert.deepEqual(await scene.timeline.list(), before); assert.deepEqual(await scene.bodies.all(), []);
  }
  for (const angle of [5,-5]) {
    const f = await core.solid.extrude(profile, {length1: 15, taperAngle1: angle, mode: "newBody"});
    const body = await scene.bodies.get(f.newSolids[0]!.id), cap = await f.faces.endCap1({profile}).only();
    const proxy = await scene.getProxyFor(f.newSolids[0]!);
    const radii: number[] = [];
    for (const edge of proxy.edges) for (let i=edge.firstPoint; i<edge.firstPoint+edge.pointCount; i++) {
      const [x,y,z] = Array.from(proxy.edgePoints.subarray(3*i, 3*i+3)) as [number,number,number];
      if (Math.abs(z-15)<1e-5 && Math.hypot(x,y)<5) radii.push(Math.hypot(x,y));
    }
    assert.ok(radii.length);
    for (const r of radii) near(r, 2-15*Math.tan(angle*Math.PI/180), 1e-5);
    assert.ok((await body.faces.properties(cap)).areaMm2 > 0);
    for (const edge of [spline.curves[0]!,hole.curves[0]!]) assert.ok((await f.faces.sideFaces1({profile,edge}).all()).length);
  }
  const crossing = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await crossing.primitives.add("spline", {points: [[10,0],[0,8],[-10,0],[0,-8]], fit:true, closed:true});
  await crossing.primitives.add("circle", {center:[6,0],diameter:3});await crossing.complete();
  const crossingProfile = (await crossing.getProxy()).regions.find(r=>r.holes.length===1)!.region;
  const timeline = await scene.timeline.list(), revisions = await scene.bodies.revisions();
  const options = {length1:15,taperAngle1:-5,mode:"newBody" as const};
  const preview = await core.solid.extrude(crossingProfile,options,{preview:true});
  assert.deepEqual(await scene.timeline.list(),timeline);assert.deepEqual(await scene.bodies.revisions(),revisions);
  const trimmed = await core.solid.extrude(crossingProfile,options);
  const body = await scene.bodies.get(trimmed.newSolids[0]!.id);
  near(await volume(body),preview.newSolidProperties[0]!.volume.value);
  assert.ok((await body.faces.all()).length > 3);
});

for (const plane of ["xy", "xz", "yz"] as const) test(`self-crossing fit spline regions taper on ${plane} and retain source faces`, async t => {
  const {core, scene} = await startCore(t, "crossing-spline-taper");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes[plane]);
  const spline = await sketch.primitives.add("spline", {
    points: [[-10,-10],[10,10],[-10,10],[10,-10]], fit: true, closed: true,
  });
  await sketch.complete();
  const profiles = await sketch.regions.all(); assert.equal(profiles.length, 2);
  const saved: {bodyId: string; volume: number; faces: FaceRef[]}[] = [];
  for (const profile of profiles) for (const angle of [5,-5]) {
    const parameters = {length1: 15, taperAngle1: angle, mode: "newBody" as const};
    const before = await scene.timeline.list(), revisions = await scene.bodies.revisions();
    const preview = await core.solid.extrude(profile, parameters, {preview: true});
    assert.deepEqual(await scene.timeline.list(), before);
    assert.deepEqual(await scene.bodies.revisions(), revisions);
    const feature = await core.solid.extrude(profile, parameters);
    assert.equal(feature.newSolids.length, 1);
    const body = await scene.bodies.get(feature.newSolids[0]!.id), mass = await volume(body);
    assert.ok(mass > 0); near(mass, preview.newSolidProperties[0]!.volume.value);
    const start = await feature.faces.startCap({profile})!.only(), end = await feature.faces.endCap1({profile}).only();
    const a = await body.faces.properties(start), b = await body.faces.properties(end);
    assert.equal(a.surface, "plane"); assert.equal(b.surface, "plane");
    assert.ok(angle > 0 ? b.areaMm2 > a.areaMm2 : b.areaMm2 < a.areaMm2);
    const sides = await feature.faces.sideFaces1({profile, edge: spline.curves[0]!}).all();
    const faces = [start, end, ...sides]; assert.ok(sides.length);
    assert.deepEqual(new Set((await body.faces.all()).map(f => JSON.stringify(f))), new Set(faces.map(f => JSON.stringify(f))));
    saved.push({bodyId: body.id, volume: mass, faces});
  }
  await scene.cache.configure(0);
  const status = await scene.timeline.status();
  await scene.timeline.replay({branch: status.branch, after: null});
  for (const savedBody of saved) {
    const body = await scene.bodies.get(savedBody.bodyId); near(await volume(body), savedBody.volume);
    for (const face of savedBody.faces) assert.ok((await body.faces.properties(face)).areaMm2 > 0);
  }
  const opened = await core.scene.open((await scene.save()).file.base64);
  for (const savedBody of saved) {
    const body = await opened.scene.bodies.get(savedBody.bodyId); near(await volume(body), savedBody.volume);
    for (const face of savedBody.faces)
      assert.ok((await body.faces.properties({...face, sceneId: opened.scene.id})).areaMm2 > 0);
  }
  await opened.scene.close();
});

test("spline taper supports face inputs, joins, body limits and through-all cuts", async t => {
  const {core, scene} = await startCore(t, "spline-taper-extents");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("spline", {points: [[0,0],[5,8],[15,8],[20,0]]});
  await sketch.primitives.add("line", {from: [20,0],to: [0,0]});await sketch.complete();
  const profile = await sketch.regions.only();
  const target = await rectangle(scene, [-20,-20], [40,30]);
  const box = await core.solid.extrude(target.profile, {start: {type:"offset",offset:5},length1:5});
  for (const extent of ["closest","touch","intersect","farthest"] as const) {
    const f = await core.solid.extrude(profile, {taperAngle1:5,extent1:{type:"toObject",body:box.newSolids[0]!,extent},mode:"newBody"});
    const body = await scene.bodies.get(f.newSolids[0]!.id);
    near((await body.faces.properties(await f.faces.endCap1({profile}).only())).centroid[2],extent==="farthest"?10:5,1e-5);
  }
  const base = await core.solid.extrude(profile, {length1:2,mode:"newBody"});
  const body = await scene.bodies.get(base.newSolids[0]!.id), oldVolume = await volume(body);
  const cap = await base.faces.endCap1({profile}).only();
  const joined = await core.solid.extrude(cap,{length1:2,taperAngle1:5,mode:"join",targets:[body]});
  assert.equal(joined.affectedSolids[0]!.id,body.id);assert.ok(await volume(body)>oldVolume);
  const boxBody = await scene.bodies.get(box.newSolids[0]!.id), original = await volume(boxBody);
  const cut = await core.solid.extrude(profile,{taperAngle1:5,extent1:{type:"throughAll"},mode:"cut",targets:[boxBody]});
  assert.equal(cut.affectedSolids[0]!.id,boxBody.id);assert.ok(await volume(boxBody)<original);
});

test("spline taper public commands replay through a fresh CLI with identical geometry and references", {
  skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" ? "Requires native CLI command replay" : false,
}, async t => {
  const commands: {method:Method;params:Parameters<Method>}[] = [], responses: unknown[] = [];
  const {url} = await startCore(t,"spline-taper-command-replay"), transport = await WebSocketTransport.connect(url);
  t.after(()=>transport.close());
  const core = new Core({async request(method,params) {
    commands.push(JSON.parse(JSON.stringify({method,params})));
    const result = await transport.request(method,params);responses.push(result);return result;
  },close(){transport.close();}});
  const scene = await core.scene.create("taper replay"), sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const spline = await sketch.primitives.add("spline",{points:[[10,0],[0,8],[-10,0],[0,-8]],fit:true,closed:true});
  await sketch.complete();const profile = await sketch.regions.only();
  const options = {type:"twoSides" as const,length1:15,length2:8,taperAngle1:-20,taperAngle2:25};
  await core.solid.extrude(profile,options,{preview:true});
  const feature = await core.solid.extrude(profile,options), body = await scene.bodies.get(feature.newSolids[0]!.id);
  await body.properties();await body.faces.properties(await feature.faces.endCap1({profile}).only());
  await feature.faces.sideFaces1({profile,edge:spline.curves[0]!}).all();
  await feature.faces.sideFaces2({profile,edge:spline.curves[0]!}).all();
  const mixed=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await mixed.primitives.add("rectangle",{from:[0,0],to:[20,15]});
  const arc=await mixed.primitives.add("circle",{center:[17,3.5],diameter:21});await mixed.complete();
  const region=(await mixed.getProxy()).regions!.find(r=>r.boundary.some(p=>Math.hypot(...p)<1e-8))!.region;
  const trimmed=await core.solid.extrude(region,{length1:15,taperAngle1:30,mode:"newBody"});
  const trimmedBody=await scene.bodies.get(trimmed.newSolids[0]!.id);await trimmedBody.properties();
  for(const face of await trimmed.faces.sideFaces1({profile:region,edge:arc.curves[0]!}).all())await trimmedBody.faces.properties(face);
  const circleRegions=(await mixed.getProxy()).regions!.filter(r=>!r.boundary.some(p=>Math.hypot(...p)<1e-8)).map(r=>r.region);
  const united=await core.solid.extrude(circleRegions,{length1:15,taperAngle1:30,mode:"newBody"});
  assert.equal(united.newSolids.length,1);
  const unitedBody=await scene.bodies.get(united.newSolids[0]!.id);await unitedBody.properties();
  for(const profile of circleRegions){
    await unitedBody.faces.properties(await united.faces.endCap1({profile}).only());
    await united.faces.sideFaces1({profile,edge:arc.curves[0]!}).all();
  }
  const directory = await mkdtemp(join(tmpdir(),"pamatcad-spline-taper-replay-"));t.after(()=>rm(directory,{recursive:true,force:true}));
  const file = join(directory,"commands.jsonl");await writeFile(file,commands.map(c=>JSON.stringify(c)).join("\n"));
  const fresh = await startCore(t,"spline-taper-command-replay"), replay = await WebSocketTransport.connect(fresh.url);t.after(()=>replay.close());
  const actual: unknown[] = [];
  for (const line of (await readFile(file,"utf8")).split("\n")) {
    const command = JSON.parse(line) as typeof commands[number];actual.push(await replay.request(command.method,command.params));
  }
  // OCCT summation order can differ in the last floating-point bits across
  // processes. All IDs, ancestry and response structure must remain identical.
  const rounded = (value:unknown) => JSON.parse(JSON.stringify(value,(_,v:unknown)=>typeof v==="number"?Number(v.toFixed(8)):v));
  assert.deepEqual(rounded(actual),rounded(responses));
});
