# PamatCAD

PamatCAD is a free and open source suite of CAD/CAM components. The goal of the project is to create a CAD/CAM core app, that can be embedded, interacted with via API, scripted, or used as a part of a desktop application, while sharing the protocol and data structures.

PamatCAD is not an attempt to recreate, clone, or imitate existing CAD solutions. Any similar workflows and interfaces is a result of a similar requirements being implemented.

The name comes from a Latvian word "Pamats", meaning "base", or "foundation".

# Target uses

- standalone desktop application, working on up-to-date Linux, Windows, and MacOS machines
- cli tool that can execute CAD workflows from a save file (e.g. generate and export multiple configurations of the same model)
- API server that allows to execute commands (externally scripted CAD)
- web-based CAD application for online and offline editing
- embedded engine for custom applications and configurators, both web and desktop

# Components and status

| Component | Status | Notes |
| --------- | ------ | ----- |
| Basic CAD | Usable | Basic solid operations |
| Sketching | Usable | Basic 2D sketching works |
| Parts | Initial implementaion | Basic part handling |
| Joints and simulation | Not started | |
| Meshes | Initial implementation | Import and remeshing, no complex operations |
| 3D reconstruction | Not started | | 
| CAM | Technical demo | Not usable, but gets some of the basic operations right | 
| MCP | Usable | Basic connection works, not tested |
| Scripting and API | Done | The editor and the core always work through API, so this component is as done as the PamatCAD itself |
| Plugins and extensions | Not started | | 
| Cloud storage + model repository | Planning | Store your files in the cloud - purchase space in PamatCAD cloud or host it yourself | 
| Export designs as configurable web pages | Planning | | 
| Sheel metal | Not started | | 
| Simulation | Not started | | 
| Rendering | Not started | | 
| Surface modeling | Not started | | 
| Form modeling | Not started | |



Interested in full feature list? Look at [features](https://pamatcad.com/en/features) page.

# License

Copyright 2026 PamatCAD contributors. See [NOTICE](NOTICE).

The [Apache License 2.0](LICENSE) permits commercial use, modification, redistribution and integration into proprietary applications. The following terms apply to each component.

| Component | License |
| --- | --- |
| PamatCAD CAD and CAM engines, sketching and parametric modeling | Apache 2.0 |
| Desktop and web editors | Apache 2.0 |
| CLI, API server and MCP | Apache 2.0 |
| SDK and scripting interfaces | Apache 2.0 |
| Documentation, tutorials and examples | Apache 2.0 |
| Original illustrations and tool icons | Apache 2.0 |
| PamatCAD name and trademarks | Reserved by Andrejs Cirkovs |
| PamatCAD logo, wordmark and application icons | © Andrejs Cirkovs. All rights reserved. See [Branding](#branding). |
| Open CASCADE, including PamatCAD modifications | LGPL 2.1 with the Open CASCADE exception |
| PlaneGCS | LGPL 2.1 |
| Eigen | MPL 2.0 and applicable third-party licenses |
| Boost and Clipper2 | Boost Software License 1.0 |
| QuickJS-NG and meshoptimizer | MIT |
| Roboto font | SIL Open Font License 1.1 |
| Threadlib dimension data | BSD-3-Clause |
| Other third-party dependencies | Their respective licenses |

See [Third-party notices](THIRD_PARTY_NOTICES.md) for attribution, source links and redistribution requirements.

## Branding

Andrejs Cirkovs reserves the PamatCAD name, [logo](doc/media/logo.svg), [wordmark](doc/media/logo-letters.svg) and [application icons](apps/editor/src-tauri/icons). These assets are excluded from the Apache 2.0 grant.

You may redistribute unmodified official releases with their original branding. You may use the PamatCAD name for factual references, attribution and compatibility descriptions.

Modified distributions and derivative products must use distinct branding unless Andrejs Cirkovs authorizes use of the PamatCAD branding.
