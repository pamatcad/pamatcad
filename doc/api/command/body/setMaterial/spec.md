# Name

Solid properties

# Short Description

Inspect size, weight and center of mass. Choose a material to change the solid’s appearance, density and estimated cost.

# Description

Right-click a solid in the viewport or Navigator and choose **Properties**. Click its material to browse the library. Copy a preset into your own collection to change its price, density or finish. **Save library** saves your collections locally. **Apply** also assigns the selected material to the body.

Set the currency for new documents in **Settings → General → Units → Default units**. Presets use illustrative EUR prices. Copies made in another currency start with an empty price. Enter a price from your supplier. Changing the default leaves existing prices and documents alone.

Nominal densities are starting values. Check the supplier's data for your grade. Reference tables include [metals](https://amesweb.info/Materials/Density-of-Metals.aspx) and [polymers](https://amesweb.info/Materials/Density-of-Plastics.aspx). Some indicative prices use [Berghöfer metal prices](https://berghoefer-metalle.de/en/services/metal-prices/).

# Scope

Solid bodies, including bodies in Parts. Meshes have no solid material.

# Intent

Assign a portable physical and visual material to a body and inspect its properties.

# Inputs

Use a body reference. For a placed Part, pass its rigid scene matrix to the physical query. Instances share the definition's material.

# Parameters

`await core.materials.collections()` returns the app-wide library with read-only `system`, editable `user` and a `revision`. Each collection contains named sections of materials. Pass a batch to `core.materials.edit(changes, {revision, preview: true})` to preview it. Omit preview to commit. A supplied revision must match. Only personal collections accept edits. Collection names are unique within My collections, section names within their collection. Copying a snapshot into a section creates a new identifier and clears the price if changing currency. Updates and deletion use the personal material ID. Library changes leave document snapshots and undo histories intact.

The native and web hosts store core's serialized library separately from documents. Old collections with an items list open in a General section. Headless hosts use memory unless given a file via `PAMATCAD_MATERIALS_FILE`.

Core groups built-in materials into Common materials, Plastics and Glass, each with named sections. `scene.materials.list()` returns the flat presets with their original identifiers and category names.

`body.setMaterial(material)` assigns a snapshot with a name, collection, identifier, density in kg/m³, optional nonnegative price per kilogram and currency, and appearance. Appearance uses sRGB #RRGGBB, unit-range metalness, roughness, anisotropy, clearcoat and transmission, and refractive index 1–2.333. New documents use **Settings → Modeling → Solid → Default material**, initially satin stainless steel 304. A deleted library choice falls back to satin. Pass a validated material snapshot as the optional third argument to `core.scene.create(name, units, defaultMaterial)`. Material appearance takes precedence over the theme’s fallback surface. Polished, matte and original 304 finishes are also available.

# Preview, results and effects

`body.physicalProperties(placement?)` measures axis-aligned dimensions and center of mass in mm, area in mm² and volume in mm³. Homogeneous mass in kilograms equals volume × density / 10⁹. Estimated cost uses solid mass and the material's own currency. No exchange rate, stock waste or fabrication cost is assumed.

# Topology and references

Material changes support undo/redo without creating geometry or timeline entries. Copies and split pieces inherit their source unless explicitly assigned. Boolean results follow the main body. Save assigned definitions and the document default with the model, independent of user libraries.

# Errors

Reject missing solids, mesh bodies, invalid colors, densities, costs and shader parameters. Failures leave the document unchanged.

# Test cases

- Measure a known block, a placed occurrence and a hollow or cut body. Verify dimensions, center, volume, area, mass and price.
- Check that new documents snapshot the chosen default, invalid defaults are rejected, and changing or resetting the preference leaves existing documents intact.
- Check assignments, rejected inputs, undo/redo, copies, splits, Boolean results and cached and rebuilt archives.
- Open Properties from viewport and navigator, manage collections and copies, preview, apply and cancel. Check library persistence, read-only presets, default currency and selection shading.
- Collapse a group, search for a material inside it, clear the search and reopen the dialog. Check that the original collapsed state is restored.
- Check the Steel, Stainless steel, polymer and Standard glass sections. The flat preset list must contain every preset exactly once.
- Check that the 304 finishes share physical properties and differ in roughness. Open documents with a saved default and legacy documents without one. Render stainless steel, copper, gold and white plastic from different angles, including a direct reflection. Verify that illuminated faces retain color and contrast against white.
- Preview and commit collection and section creation, rename, copy, update and deletion from the SDK and dialog. Check shared access across scenes, Cancel, stale edits, invalid batches, system protection and document independence.
- Migrate an old library, reopen the saved data, verify that scripts see UI edits and that failures leave the original intact.

# History

Core manages material collections, sections and the migration of older personal libraries. The editor uses the same SDK as scripts.
