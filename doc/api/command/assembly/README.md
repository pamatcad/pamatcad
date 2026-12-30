# Assembly operations

The root is fixed. An occurrence path lists instance IDs from root to leaf, including linked parents. Ground fixes local placement to the parent. Select a whole Part with its frame datum, or pick a member using the same stable geometry and occurrence path as Align. A root datum is a valid fixed endpoint. Movable geometry must belong to a Part.

Removing geometry that would break an enabled assembly reference requires editing or suppressing the affected relationship first. An assembly feature affects placement only. Surviving bodies retain their identities. Evaluate named references at the feature input. Reject stale, ambiguous, removed and incompatible references. Intersecting mechanisms solve together. A legal closed linkage is distinct from a cyclic formula dependency. Numeric inputs use mm and degrees. Expressions use scene units. Positive rotation follows the right-hand rule around connector Z.

Preview and Apply share evaluation. Return evaluated occurrence placements and diagnostics. Cancel and failed edits leave the committed state unchanged. Apply adds one editable operation. Timeline edits rebuild later placements. Existing Part Ground and one-time Move and Align must not silently violate persistent relationships.

## Commands

| Purpose | Operations |
|---|---|
| Assemble | [Joint](joint/spec.md), [Constrain](constraint/spec.md), [Joint origin](connector/spec.md), [Rigid group](rigidGroup/spec.md) |
| Configure | [Flexibility](flexibility/spec.md), [Position](position/spec.md) |
| Couple | [Motion Link](motionLink/spec.md), [Guided Chain](guidedChain/spec.md) |
| Move | [Move](move/spec.md), [Drive](drive/spec.md) |
| Query | [Inspect Assembly](inspect/spec.md), [Interference](interference/spec.md) |

## Try a hinge in the editor

1. Put the lid in a Part. Ground the base or use the assembly origin as the fixed pivot.
2. Choose **Joint**, then **Revolute**. Pick the lid as A and the fixed pivot as B. Use **As built** if the lid is already in place. Check the Z axis in the preview.
3. Enter 0° and 110° for the limits and apply. Open **Inspect Assembly** to check the available motion. A lid on a fixed base has one degree of freedom.
4. In the Parts tree, open **Relationships** and choose **Drive** on the joint. Request 120° with Stop at boundary. Check the achieved angle and any contact pair before applying.
5. To move with the handles, use **Assembly Move**. Choose **Capture** to record the pose or **Revert** to discard it. Use **Position** to name a pose for later recall.

To repair a pick, edit the relationship in the timeline and replace the affected reference. If a redundant relationship prevents motion after a design change, inspect its references and suppress it to check the mechanism.

## SDK

Use `scene.assembly` in the JavaScript SDK. Direct API requests include `sceneId`. Preview uses `preview: true`, editing uses `editFeature`. A new joint preview uses `$new` for its coordinate key. Committed operations use the feature ID. The placement map uses `|parent|child` keys and local 3×4 transforms. Joint coordinates are in mm and degrees.

This example hinges an existing movable Part around the assembly Z axis.

```js
const geometry = { type: "datum", datum: "frame" };
const hinge = await scene.assembly.joint({
  type: "revolute", placement: "asBuilt",
  a: { path: [lid.id], geometry }, b: { geometry },
  coordinates: { rz: { min: 0, max: 110, home: 0 } }
});
const move = await scene.assembly.drive({
  joint: hinge.id, axis: "rz", angle: 90, reach: "stopAtBoundary",
  collision: { mode: "stop", clearance: 0 }
});
const achieved = move.operation.result.coordinates[hinge.id].rz;
```

## Current boundaries

Relationships use explicit occurrence paths. Creating a linked parent reuses geometry. Define its independent internal relationships on the new paths. Interference uses closed solids. Complex coupled paths use adaptive numerical checks, which cannot certify arbitrary continuous trajectories. Unsupported persistent tangency can produce an unresolved check. Motion is kinematic. No contact forces or rolling law are imposed.

## Shared checks

Use public commands to create each mechanism. Compare preview, cancel, Apply, timeline edit, undo and redo, branch replay, cached and cache-free reopen, CLI and native and WASM results. Verify world vertices, bounds, volumes, unchanged identities and independent linked copies. Test formula edits, invalid units, duplicate or missing picks, suppressed and conflicting features and atomic failure.

In both editors verify preselection, viewport and Navigator picks, selection clearing, keyboard interaction, standard formula fields, unit conversion, tool-window layout, preview replacement, cancel, timeline labels, edit restoration and undo. Show the cause of blocked motion and preserve valid picks after errors.
