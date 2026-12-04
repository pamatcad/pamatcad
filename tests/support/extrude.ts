import assert from "node:assert/strict";
import type { Body, Core, ExtrudeParameters, Scene } from "@pamatcad/sdk";

export function near(actual: number, expected: number, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `Expected ${expected}, got ${actual}`);
}

export async function rectangle(scene: Scene, from: [number, number] = [0, 0], to: [number, number] = [10, 10]) {
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const { lines } = await sketch.primitives.add("rectangle", { from, to });
  await sketch.complete();
  return { profile: await sketch.regions.only(), lines };
}

export async function circle(scene: Scene, radius: number, center: [number, number] = [0, 0]) {
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const { id } = await sketch.primitives.add("circle", { center, diameter: 2 * radius });
  await sketch.complete();
  return { profile: await sketch.regions.only(), edge: { id, sketchId: sketch.id, sceneId: scene.id } };
}

export async function block(core: Core, scene: Scene, startZ: number, length: number) {
  const { profile } = await rectangle(scene);
  const feature = await core.solid.extrude(profile, { start: { type: "offset", offset: startZ }, length1: length });
  const ref = feature.newSolids[0]!;
  return { feature, profile, ref, body: await scene.bodies.get(ref.id) };
}

export async function checkSquare(core: Core, scene: Scene, options: ExtrudeParameters,
                                  z1: number, zOther: number, volume: number) {
  const { profile } = await rectangle(scene);
  const feature = await core.solid.extrude(profile, options);
  assert.equal(feature.newSolids.length, 1);
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  const face1 = await feature.faces.endCap1({ profile }).only();
  near((await body.faces.properties(face1)).centroid[2], z1);
  const start = feature.faces.startCap({ profile });
  if (options.type === "symmetric" || options.type === "twoSides") assert.equal(start, null);
  const other = await (start ?? feature.faces.endCap2({ profile })).only();
  near((await body.faces.properties(other)).centroid[2], zOther);
  near((await body.properties()).volume.value, volume);
  return { feature, profile, body };
}

export async function volume(body: Body) { return (await body.properties()).volume.value; }

// Regression profiles reconstructed from their original modeling timelines.
export async function overlappingCircleRegions(scene: Scene) {
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const rectangles = [];
  for (const [from, to] of [
    [[-23.733154296875, -6.283935546875023], [-14.183349609375, 7.349609374999973]],
    [[4.783691406249997, -9.914306640625028], [14.4287109375, 4.962646484374973]],
    [[-15.989501953124996, -13.476318359375025], [9.642089843750004, -1.7834472656250266]],
  ] as [number, number][][]) rectangles.push(await sketch.primitives.add("rectangle", { from: from!, to: to! }));
  const a = await sketch.primitives.add("circle", { center: [-14.56201171875, 3.164306640624974], diameter: 2 * 13.932880074265617 });
  const b = await sketch.primitives.add("circle", { center: [-3.461669921875002, 0.907470703124974], diameter: 2 * 13.064650093974198 });
  await sketch.complete();
  const regions = await sketch.regions.all();
  const [left, right, bottom] = rectangles;
  const ids = [
    `region/${a.id}:1/${a.id}:1/${b.id}:1/${left!.curves[2]!.id}:-1/${bottom!.curves[2]!.id}:-1/${left!.curves[1]!.id}:-1`,
    `region/${a.id}:-1/${a.id}:-1/${b.id}:1/${right!.curves[2]!.id}:-1/${right!.curves[3]!.id}:-1/${bottom!.curves[2]!.id}:-1`,
    `region/${a.id}:-1/${b.id}:1/${right!.curves[3]!.id}:-1/${bottom!.curves[2]!.id}:1`,
  ];
  const profiles = ids.map(id => { const region = regions.find(r => r.id === id); assert.ok(region); return region; });
  return { sketch, profiles };
}

export async function crossingFitSpline(scene: Scene) {
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  // Fit point, incoming handle, outgoing handle; retain the edited cubic exactly.
  const nodes: [number, number][][] = [
    [[-14.881103515625002, 7.019531249999974], [-16.593716657372585, 7.007136399590927], [-7.48640646559986, 7.073049561591207]],
    [[6.770507812500002, 2.1855468749999742], [4.3938443578214095, 9.188109227062348], [9.091858407515144, -4.6540425715373495]],
    [[-7.7958984374999964, -13.856201171875025], [-7.645213939660687, -6.634986138082388], [-7.894845753114334, -18.59802832273195]],
    [[6.429199218749993, -14.170898437500028], [1.7800755432475537, -15.109175768438964], [8.047618533522359, -13.844272118005414]],
    [[9.580322265625004, -10.34936523437503], [9.806669293923042, -11.984826286737787], [9.357151677856614, -8.736855421135882]],
    [[5.523925781250002, -7.629882812500028], [7.071818088686477, -8.133889175174579], [-0.6385715154449976, -5.623323420365793]],
    [[-13.332031249999996, -2.888916015625027], [-7.415196682139328, -5.533480672143059], [-15.042174878504744, -2.1245570757825742]],
    [[-16.066894531249996, 2.0202636718749742], [-15.777557535979636, 0.16955572025203436], [-16.33143559117511, 3.7123675201115094]],
  ];
  const spline = await sketch.primitives.add("spline", { points: nodes.map(n => n[0]!), fit: true, closed: true });
  const fit = (await sketch.state()).splines.find(s => s.curve.id === spline.id)!;
  await sketch.drag(spline.curves[0]!, { points: fit.fitPoints.flatMap((p, i) => [
    { point: p.point, position: nodes[i]![0]! },
    { point: p.incoming!, position: nodes[i]![1]! },
    { point: p.outgoing!, position: nodes[i]![2]! },
  ]) });
  await sketch.complete();
  return { sketch, edge: spline.curves[0]!, profiles: await sketch.regions.all() };
}

export async function complexShapes(core: Core, scene: Scene) {
  const baseSketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const a = await baseSketch.primitives.add("circle", { center: [-23.964304212707184, 7.004704765193344], diameter: 2 * 20.33788241205294 });
  const b = await baseSketch.primitives.add("circle", { center: [-0.6988087016574562, 7.166350138121521], diameter: 2 * 18.396174119203536 });
  const rectangle = await baseSketch.primitives.add("rectangle", {
    from: [-26.74141056629835, -0.99533839779008], to: [4.05559392265193, 18.16967368784528],
  });
  await baseSketch.complete();
  const id = `region/${a.id}:1/${a.id}:1/${b.id}:1/${rectangle.curves[2]!.id}:1/${rectangle.curves[0]!.id}:1`;
  const baseProfile = (await baseSketch.regions.all()).find(r => r.id === id); assert.ok(baseProfile);
  const base = await core.solid.extrude(baseProfile, { type: "twoSides", length1: 15, length2: 15, taperAngle1: -15, taperAngle2: 50 });
  const sketch = await scene.sketches.create(await base.faces.endCap1({ profile: baseProfile }).only());
  // Fit point, incoming handle, outgoing handle; retain the edited cubic exactly.
  const nodes: [number, number][][] = [
    [[20.76531272768507, 24.782129606563327], [19.085100993888044, 23.990687949760748], [23.90741086770993, 26.26217364372631]],
    [[31.14841590195177, 25.654464481446507], [27.718797508867745, 26.203125352394263], [33.5715655894829, 25.26681569210056]],
    [[37.59013776110502, 22.09054060208552], [38.04058541310612, 24.50280570046718], [36.799680158687856, 17.85743320860595]],
    [[28.727699222863745, 12.690892949675868], [32.7605463178129, 14.200914715979462], [24.9014961053247, 11.25824503276905]],
    [[16.56641372275921, 14.218612864874231], [20.035179475110983, 16.377310274377095], [13.674776428479955, 12.419076550797564]],
    [[14.966629170294354, 4.127043905003795], [12.218457129633808, 6.138870841467008], [19.48212859276866, 0.8214272131410909]],
    [[31.724933000083688, 3.121666622859401], [26.157068469353575, 3.6835574621908735], [35.330561906649315, 2.7577982418227824]],
    [[42.45198103403136, 1.3533112930124442], [41.285702261983765, 4.78445597612492], [43.566073671888205, -1.9243039071390613]],
    [[34.65967716177185, -5.512231265029747], [37.859190961810896, -4.190461523603226], [29.25526647394396, -7.744878774575053]],
    [[17.461678254954457, -8.970577931052759], [22.592982783226784, -6.166637200095858], [15.389386262610303, -10.102957405269226]],
    [[15.75001713274722, -15.84519156231731], [13.577704582444971, -14.919051422295404], [24.454315643332997, -19.55616779373703]],
    [[43.80105120160055, -20.200062631816454], [48.78396175105277, -12.156011438064288], [38.15965518511826, -29.307125243205647]],
    [[11.733295515036993, -22.32949707076439], [20.76687199188501, -28.08783315504111], [5.642622118893957, -18.44707636126573]],
    [[30.69788593190811, -11.847619988076502], [23.857218457515614, -14.16597317273522], [35.02306602112795, -10.381784224007909]],
    [[44.385883450186306, -11.263291688003104], [48.184150125653886, -13.798844399630044], [35.822070184691704, -5.5464735173783355]],
    [[15.100931448836452, -1.4357917486056806], [23.395922508886414, -7.536122145882368], [12.552353688059949, 0.438491933117132]],
    [[19.848126435202467, 6.782348616592179], [16.84972392048934, 5.773502601553712], [25.80609962022793, 8.786975238910113]],
    [[38.70461989617385, 6.505932857566516], [34.05042883637845, 2.280476912072725], [41.95004480110165, 9.452395472443271]],
    [[32.012183652124946, 17.82587631629758], [35.68315763411031, 15.430385807450076], [28.202787026276635, 20.31169438704296]],
    [[18.494520731022092, 19.69401345159045], [22.36307126845284, 17.301293059816043], [16.91495673498327, 20.670982718727085]],
  ];
  const spline = await sketch.primitives.add("spline", { points: nodes.map(n => n[0]!), fit: true, closed: true });
  const fit = (await sketch.state()).splines.find(s => s.curve.id === spline.id)!;
  await sketch.drag(spline.curves[0]!, { points: fit.fitPoints.flatMap((p, i) => [
    { point: p.point, position: nodes[i]![0]! },
    { point: p.incoming!, position: nodes[i]![1]! },
    { point: p.outgoing!, position: nodes[i]![2]! },
  ]) });
  await sketch.complete();
  const profile = (await sketch.regions.all()).find(r => r.id === `region/${spline.id}@15:-1/${spline.id}@16:-1/${spline.id}@17:-1`); assert.ok(profile);
  return { sketch, edge: spline.curves[0]!, profile };
}
