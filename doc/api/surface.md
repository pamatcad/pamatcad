# Surface lifecycle

Each connected open sheet is a surface body. Preserve analytic supports, rational splines, trimming loops and deliberate creases. Every valid closed result becomes an oriented, validated positive-volume solid. Never silently fill a gap. On conversion remove the consumed bodies and publish the new kind atomically. Keep surface effects separate from solid effects. Picking must distinguish free edges from periodic seams and shared edges.

Surface numbers follow creation order within the document. Deleting or stitching a sheet leaves its number reserved. New pieces get new numbers. Explicit names take precedence.

## Acceptance

- Create five surfaces across the numeric ID boundary. Remove the second, edit the third and create another. Verify numbers 1, 3, 4, 5 and 6 after undo, redo, reload and replay, including older files without saved numbers.

- A. Extrude a 40 × 20 mm rectangle to 60 mm. Patch the bottom and add a uniform bicubic lid. Stitch to 48000 mm³. Lift four inner poles 8 mm for 49600 mm³. Detach and restitch. Cut a radius 2 mm blind hole 10 mm deep from the bottom. Change height to 75 mm. Check 61600 − 40π mm³ and the original face selection.
- B. Revolve a 10 mm radius inlet 20 mm long. Loft to radius 15 over 30 mm. Sweep a quarter bend of radius 40, patch ends and stitch. Check volume 6750π + 4500π² mm³, section edits and smooth joins.
- C. Trim a hole of radius 10 at (25,30) in a 100 × 60 mm sheet. Extend to 120 mm, split at X = 60 then 70 and rejoin. Check areas 3600 − 100π and 3600, then 4200 − 100π and 3000 mm². Repeat on curved geometry.
- D. Import STEP and text and binary BREP solids with rounds and holes. Unstitch, reverse, restore, replace and restitch faces. Check unchanged reassembly and modified volume validity.
- E. Shape an 8 × 6 saddle. Check point, row and column drags, formulas, weights and refinement. Compare a rational quarter cylinder with an analytic one. Sample positions, normals and curvature for G0, G1 and G2 constraints along seams.
- F. Compare partial and full revolutions, periodic seams, closed sweeps, five and six box walls, removal and repair. Exercise failed and blocked operations and independent branches.
- Diagnostics. Check crease preservation, gap tolerance, conflicting seams, bad weights, self-intersections and non-manifold closure. Ensure failed requests are atomic.
- For each workflow exercise preview, cancel, edit, undo, redo, timeline seek, branches, save/open, cache-free rebuild, CLI, native and WASM replay. Compare geometry, references, topology and repeatability. In browser and desktop check ribbon overflow, help artwork, both themes, Navigator selection, Parts, handles and timeline editing. Confirm Create Sketch returns to Surface and open sheets never enter automatic solid targets.
