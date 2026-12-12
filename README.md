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
