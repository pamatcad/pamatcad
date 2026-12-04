import type { Core } from "@pamatcad/sdk";

// Shared by API, browser and performance tests; all geometry uses public commands.
export async function holePlate(core: Core) {
  const scene = await core.scene.create("Fillet hole contact");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle", { from: [-20, -10], to: [20, 10] });
  for (const center of [[-16, 6], [16, 6], [16, -6], [-16, -6]] as [number, number][]) {
    await sketch.primitives.add("circle", { center, diameter: 6 });
  }
  await sketch.complete();
  const profile = (await sketch.getProxy()).regions.find(r => r.holes.length === 4)!.region;
  const feature = await core.solid.extrude(profile, { length1: 5 });
  const ref = feature.newSolids[0]!;
  return { scene, sketch, profile, feature, ref, body: await scene.bodies.get(ref.id) };
}

export async function slotPlate(core: Core) {
  const scene = await core.scene.create("Fillet slot contact");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle", {
    from: [-13.949952036009499, -8.591573099947185], to: [18.7622628787908, 7.054273482519081],
  });
  const rim = await sketch.primitives.add("slot", {
    from: [-7.9499520360095, -3.15486200466941], to: [-7.9499520360095, 1.0542734825190818], radius: 3,
  });
  await sketch.complete();
  const profile = (await sketch.getProxy()).regions.find(r => r.holes.length === 1)!.region;
  const feature = await core.solid.extrude(profile, { length1: 5 });
  const ref = feature.newSolids[0]!;
  return { scene, sketch, rim, profile, feature, ref, body: await scene.bodies.get(ref.id) };
}
