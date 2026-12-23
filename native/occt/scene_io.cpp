#include "bridge_internal.hxx"
#include <BRepCheck_Analyzer.hxx>
#include <TopExp_Explorer.hxx>
#include <BRepBndLib.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Tool.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <BinTools.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <STEPControl_Reader.hxx>
#include <TopExp.hxx>
#include <memory>
#include <Bnd_Box.hxx>
#include <STEPControl_Writer.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <DESTEP_Parameters.hxx>
#include <TDataStd_Name.hxx>
#include <TDocStd_Document.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <TopoDS_Compound.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <algorithm>
#include <sstream>
#include <stdexcept>

extern "C" int pamat_read_solid(const unsigned char* data, size_t length, int step, double scale,
                               void (*sink)(void*, PamatShape*), void* context,
                               char* error, size_t error_size) {
    return checked([&] {
        std::string bytes(reinterpret_cast<const char*>(data), length);
        const auto start = bytes.find_first_not_of(" \t\r\n");
        const bool binary = start != std::string::npos && bytes.compare(start, 21, "Open CASCADE Topology") == 0;
        std::istringstream input(std::move(bytes), std::ios::in | std::ios::binary);
        TopoDS_Shape source;
        if (step & 1) {
            STEPControl_Reader reader;
            if (reader.ReadStream("import.step", input) != IFSelect_RetDone)
                throw std::invalid_argument("Could not read the STEP file");
            reader.SetSystemLengthUnit(1.0); // Kernel coordinates are millimeters.
            if (!reader.TransferRoots())
                throw std::invalid_argument("STEP file did not transfer any shapes");
            source = reader.OneShape();
        } else if (binary) {
            BinTools::Read(source, input);
        } else {
            BRep_Builder builder;
            BRepTools::Read(source, input, builder);
        }
        if (source.IsNull()) throw std::invalid_argument("Import did not contain readable geometry");
        if(step>=2) {
            TopTools_IndexedMapOfShape sheets;
            for(TopExp_Explorer it(source,TopAbs_SHELL,TopAbs_SOLID);it.More();it.Next()) sheets.Add(it.Current());
            for(TopExp_Explorer it(source,TopAbs_FACE,TopAbs_SHELL);it.More();it.Next()) sheets.Add(it.Current());
            if(sheets.IsEmpty()) throw std::invalid_argument("No open surfaces in file");
            for(const auto& sheet:sheets){
                auto out=std::make_unique<PamatShape>();
                out->value=classify_surface(sheet);
                out->index_faces();
                sink(context,out.release());
            }
            return;
        }
        TopTools_IndexedMapOfShape solids;
        TopExp::MapShapes(source, TopAbs_SOLID, solids);
        if (solids.IsEmpty()) throw std::invalid_argument("Import did not contain any solids");

        const auto repaired_solid = [](const TopoDS_Shape& shape) {
            ShapeFix_Shape repair(shape);
            repair.Perform();
            return single_solid(repair.Shape(), "Import Solid");
        };
        std::vector<std::unique_ptr<PamatShape>> bodies;
        for (const auto& imported : solids) {
            auto solid = imported;
            if (!step && scale != 1.) {
                gp_Trsf transform;
                transform.SetScale(gp_Pnt(0., 0., 0.), scale);
                solid = BRepBuilderAPI_Transform(solid, transform, true).Shape();
            }
            try {
                validated_volume(solid);
            } catch (const std::runtime_error&) {
                solid = repaired_solid(solid);
            }
            ShapeUpgrade_UnifySameDomain unify(solid, true, true, false);
            unify.SetSafeInputMode(true);
            unify.AllowInternalEdges(false);
            unify.Build();
            auto result = std::make_unique<PamatShape>();
            result->value = single_solid(unify.Shape(), "Import Solid");
            try {
                validated_volume(result->value);
            } catch (const std::runtime_error&) {
                // Face unification can leave a closed shell marked open.
                result->value = repaired_solid(result->value);
                validated_volume(result->value);
            }
            result->index_faces();
            bodies.push_back(std::move(result));
        }
        for (auto& body : bodies) sink(context, body.release());
    }, error, error_size);
}

extern "C" int pamat_write_step(const PamatShape* const* shapes, size_t count, PamatBytes sink,
                                void* context, char* error, size_t error_size) {
    return checked([&] {
        STEPControl_Writer writer;
        for (size_t i = 0; i < count; ++i) {
            if (writer.Transfer(shapes[i]->value, STEPControl_AsIs) != IFSelect_RetDone)
                throw std::runtime_error("Could not transfer body to STEP");
        }
        std::ostringstream output;
        if (writer.WriteStream(output) != IFSelect_RetDone || !output.good())
            throw std::runtime_error("Could not write STEP file");
        const auto bytes = output.str();
        sink(context, reinterpret_cast<const unsigned char*>(bytes.data()), bytes.size());
    }, error, error_size);
}

extern "C" int pamat_write_step_assembly(const PamatShape* const* shapes, const char* const* names,
                                         const int* parents, size_t count, int ap242, PamatBytes sink,
                                         void* context, char* error, size_t error_size) {
    return checked([&] {
        occ::handle<TDocStd_Document> document = new TDocStd_Document("BinXCAF");
        const auto tool = XCAFDoc_DocumentTool::ShapeTool(document->Main());
        std::vector<TDF_Label> labels;
        labels.reserve(count);
        for (size_t i = 0; i < count; ++i) {
            const auto label = tool->NewShape();
            if (shapes[i]) tool->SetShape(label, shapes[i]->value);
            TDataStd_Name::Set(label, TCollection_ExtendedString(names[i], true));
            if (parents[i] >= 0) {
                const auto component = tool->AddComponent(labels.at(parents[i]), label, TopLoc_Location());
                TDataStd_Name::Set(component, TCollection_ExtendedString(names[i], true));
            }
            labels.push_back(label);
        }
        tool->UpdateAssemblies();
        DESTEP_Parameters settings;
        settings.WriteSchema = ap242 ? DESTEP_Parameters::WriteMode_StepSchema_AP242DIS
                                     : DESTEP_Parameters::WriteMode_StepSchema_AP214IS;
        STEPCAFControl_Writer writer;
        if (!writer.Transfer(document, settings))
            throw std::runtime_error("Could not transfer assembly to STEP");
        std::ostringstream stream;
        if (writer.WriteStream(stream) != IFSelect_RetDone || !stream.good())
            throw std::runtime_error("Could not write STEP file");
        const auto bytes = stream.str();
        sink(context, reinterpret_cast<const unsigned char*>(bytes.data()), bytes.size());
    }, error, error_size);
}

extern "C" int pamat_write_brep(const PamatShape* const* shapes, size_t count, int binary, PamatBytes sink,
                                void* context, char* error, size_t error_size) {
    return checked([&] {
        TopoDS_Shape shape;
        if (count == 1) {
            shape = shapes[0]->value;
        } else {
            BRep_Builder builder;
            TopoDS_Compound compound;
            builder.MakeCompound(compound);
            for (size_t i = 0; i < count; ++i) builder.Add(compound, shapes[i]->value);
            shape = compound;
        }
        std::ostringstream stream(std::ios::out | std::ios::binary);
        if (binary) {
            BinTools::Write(shape, stream, false, false, BinTools_FormatVersion_CURRENT);
        } else {
            BRepTools::Write(shape, stream, false, false, TopTools_FormatVersion_CURRENT);
        }
        if (!stream.good()) throw std::runtime_error("Could not write BREP file");
        const auto bytes = stream.str();
        sink(context, reinterpret_cast<const unsigned char*>(bytes.data()), bytes.size());
    }, error, error_size);
}

static bool parallel_mesh(size_t faces) {
    return faces >= 16 && pamat::parallel_enabled();
}

double mesh_for_display(const TopoDS_Shape& copy, size_t unseeded_faces, int coil_level) {
    Bnd_Box bounds;
    BRepBndLib::Add(copy, bounds, false);
    const double deflection = std::max(1e-7, bounds.CornerMin().Distance(bounds.CornerMax()) * 0.0005);
    const auto quality = coil_level < 0 ? CoilMeshQuality{1., 0.12} : coil_mesh_levels[coil_level];
    BRepMesh_IncrementalMesh mesher(copy, deflection * quality.scale, false, quality.angle, parallel_mesh(unseeded_faces));
    if (!mesher.IsDone()) throw std::runtime_error("Could not tessellate body");
    return deflection; // Keep displayed edge curves at normal precision.
}

// One record per face, before its triangles. The type codes are private to
// this bridge. Surface locations are in the same frame as the emitted nodes.
static void mesh_surface(const TopoDS_Face& face, PamatMeshSurface sink, void* context) {
    BRepAdaptor_Surface s(face);
    double data[9]{};
    auto frame = [&](int type, const gp_Ax1& axis, double radius = 0., double angleOrMinorRadius = 0.) {
        data[0] = type;
        axis.Location().Coord(data[1], data[2], data[3]);
        axis.Direction().Coord(data[4], data[5], data[6]);
        data[7] = radius;
        data[8] = angleOrMinorRadius;
    };
    switch (s.GetType()) {
    case GeomAbs_Plane: frame(1, s.Plane().Axis()); break;
    case GeomAbs_Cylinder: frame(2, s.Cylinder().Axis(), s.Cylinder().Radius()); break;
    case GeomAbs_Cone: frame(3, s.Cone().Axis(), s.Cone().RefRadius(), s.Cone().SemiAngle()); break;
    case GeomAbs_Sphere: frame(4, s.Sphere().Position().Axis(), s.Sphere().Radius()); break;
    case GeomAbs_Torus: frame(5, s.Torus().Axis(), s.Torus().MajorRadius(), s.Torus().MinorRadius()); break;
    case GeomAbs_BezierSurface: data[0] = 6; break;
    case GeomAbs_BSplineSurface: data[0] = 7; break;
    case GeomAbs_SurfaceOfRevolution: data[0] = 8; break;
    case GeomAbs_SurfaceOfExtrusion: data[0] = 9; break;
    case GeomAbs_OffsetSurface: data[0] = 10; break;
    default: break;
    }
    sink(context, data);
}

static int mesh_triangles(const PamatShape* shape, double linear, double angular,
                          PamatTriangle sink, PamatMeshSurface surface, void* context, char* error, size_t error_size) {
    return checked([&] {
        // Tessellation attaches data to faces. Mesh a topology copy to keep the scene read-only.
        const TopoDS_Shape copy = BRepBuilderAPI_Copy(shape->value, false, false).Shape();
        if (linear > 0) {
            BRepMesh_IncrementalMesh mesher(copy, linear, false, angular, parallel_mesh(shape->faces.Extent()));
            if (!mesher.IsDone()) throw std::runtime_error("Could not tessellate body for export");
        } else {
            mesh_for_display(copy, shape->faces.Extent());
        }
        for (TopExp_Explorer faces(copy, TopAbs_FACE); faces.More(); faces.Next()) {
            const auto& face = TopoDS::Face(faces.Current());
            TopLoc_Location location;
            const auto mesh = BRep_Tool::Triangulation(face, location);
            if (mesh.IsNull()) throw std::runtime_error("Face has no triangulation");
            if (surface) mesh_surface(face, surface, context);
            for (int i = 1; i <= mesh->NbTriangles(); ++i) {
                int nodes[3];
                mesh->Triangle(i).Get(nodes[0], nodes[1], nodes[2]);
                if (face.Orientation() == TopAbs_REVERSED) std::swap(nodes[1], nodes[2]);
                double xyz[9];
                for (int j = 0; j < 3; ++j) {
                    const gp_Pnt p = mesh->Node(nodes[j]).Transformed(location.Transformation());
                    xyz[j * 3] = p.X();
                    xyz[j * 3 + 1] = p.Y();
                    xyz[j * 3 + 2] = p.Z();
                }
                sink(context, xyz);
            }
        }
    }, error, error_size);
}

extern "C" int pamat_mesh(const PamatShape* shape, PamatTriangle sink, void* context,
                          char* error, size_t error_size) {
    return mesh_triangles(shape, 0, 0, sink, nullptr, context, error, error_size);
}

extern "C" int pamat_mesh_for_export(const PamatShape* shape, double linear, double angular,
                                    PamatTriangle sink, PamatMeshSurface surface, void* context, char* error, size_t error_size) {
    return mesh_triangles(shape, linear, angular, sink, surface, context, error, error_size);
}

static unsigned int cached_hex_digit(char ch) {
    if (ch >= '0' && ch <= '9') return ch - '0';
    if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
    throw std::runtime_error("Invalid cached face part label");
}

// Versioned shape codec. Document archives store this header in references.json
// and the ordinary BREP separately. Preserve slot orientation as well as identity.
extern "C" int pamat_shape_save(const PamatShape* shape, PamatBytes sink, void* context,
                                 char* error, size_t error_size) {
    return checked([&] {
        std::ostringstream output;
        const bool has_parts = !shape->generated_parts.empty();
        output << (has_parts ? "PAMAT-SHAPE-3\n" : "PAMAT-SHAPE-2\n") << shape->named_faces.size() << ' ' << shape->faces.Extent() << '\n';
        for (size_t slot = 0; slot < shape->named_faces.size(); ++slot) {
            const auto& faces = shape->named_faces[slot];
            output << shape->historical_slots.count(slot) << ' ' << faces.Extent();
            for (const auto& face : faces) {
                const int index = shape->faces.FindIndex(face);
                if (!index) throw std::runtime_error("Cached face is not part of body");
                output << ' ' << index << ' ' << static_cast<int>(face.Orientation());
            }
            if (has_parts) {
                const auto part = shape->generated_parts.find(slot);
                output << ' ' << (part != shape->generated_parts.end());
                if (part != shape->generated_parts.end()) {
                    // The archive stores one header line per slot. Encode labels
                    // so even unusual reference IDs cannot split a line.
                    constexpr char hex[] = "0123456789abcdef";
                    output << ' ' << part->second.first << ' ';
                    for (unsigned char byte : part->second.second)
                        output << hex[byte >> 4] << hex[byte & 15];
                }
            }
            output << '\n';
        }
        BRepTools::Write(shape->value, output);
        if (!output.good()) throw std::runtime_error("Could not serialize cached shape");
        const auto bytes = output.str();
        sink(context, reinterpret_cast<const unsigned char*>(bytes.data()), bytes.size());
    }, error, error_size);
}
extern "C" int pamat_shape_load(const unsigned char* data, size_t length, PamatShape** output,
                                 char* error, size_t error_size) {
    return checked([&] {
        std::istringstream input(std::string(reinterpret_cast<const char*>(data), length));
        std::string version;
        std::getline(input, version);
        const bool has_parts = version == "PAMAT-SHAPE-3";
        if (!has_parts && version != "PAMAT-SHAPE-1" && version != "PAMAT-SHAPE-2")
            throw std::runtime_error("Incompatible shape cache version");
        size_t count = 0, face_count = 0;
        input >> count >> face_count;
        if (!input || count > length || face_count > length) throw std::runtime_error("Invalid shape cache header");
        std::vector<std::vector<std::pair<int, int>>> slots(count);
        auto shape = std::make_unique<PamatShape>();
        for (size_t slot = 0; slot < count; ++slot) {
            size_t historical = 0, n = 0;
            input >> historical >> n;
            if (!input || n > face_count || historical > 1) throw std::runtime_error("Invalid cached face slots");
            if (historical) shape->historical_slots.insert(slot);
            for (size_t i = 0; i < n; ++i) {
                int index = 0;
                input >> index;
                if (!input || index < 1 || size_t(index) > face_count) throw std::runtime_error("Invalid cached face index");
                int orientation = -1;
                if (version != "PAMAT-SHAPE-1") {
                    input >> orientation;
                    if (!input || orientation < TopAbs_FORWARD || orientation > TopAbs_EXTERNAL)
                        throw std::runtime_error("Invalid cached face orientation");
                }
                slots[slot].emplace_back(index, orientation);
            }
            if (has_parts) {
                unsigned int present = 0;
                input >> present;
                if (!input || present > 1) throw std::runtime_error("Invalid cached face part");
                if (present) {
                    size_t parent = 0;
                    std::string hex;
                    input >> parent >> hex;
                    if (!input || parent >= count || parent == slot || hex.empty() || hex.size() % 2)
                        throw std::runtime_error("Invalid cached face part");
                    std::string label;
                    label.reserve(hex.size() / 2);
                    for (size_t i = 0; i < hex.size(); i += 2)
                        label.push_back(static_cast<char>(cached_hex_digit(hex[i]) * 16 + cached_hex_digit(hex[i + 1])));
                    if (label.find('\0') != std::string::npos) throw std::runtime_error("Invalid cached face part label");
                    shape->generated_parts.emplace(slot, std::make_pair(parent, std::move(label)));
                }
            }
        }
        BRep_Builder builder;
        BRepTools::Read(shape->value, input, builder);
        if (shape->value.IsNull()) throw std::runtime_error("Invalid cached BRep");
        TopExp::MapShapes(shape->value, TopAbs_FACE, shape->faces);
        if (size_t(shape->faces.Extent()) != face_count) throw std::runtime_error("Cached face count changed");
        shape->named_faces.resize(count);
        for (size_t slot = 0; slot < count; ++slot)
            for (const auto& [index, orientation] : slots[slot]) {
                auto face = shape->faces.FindKey(index);
                if (orientation >= 0) face.Orientation(static_cast<TopAbs_Orientation>(orientation));
                shape->named_faces[slot].Add(face);
            }
        shape->index_faces();
        if (shape->value.ShapeType()==TopAbs_SOLID) validated_volume(shape->value);
        else if ((shape->value.ShapeType()!=TopAbs_SHELL && shape->value.ShapeType()!=TopAbs_FACE)
              || shape->faces.IsEmpty() || !BRepCheck_Analyzer(shape->value,true).IsValid())
            throw std::runtime_error("Invalid cached sheet");
        *output = shape.release();
    }, error, error_size);
}
