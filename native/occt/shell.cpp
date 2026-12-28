#include "bridge_internal.hxx"
#include <BRepAdaptor_Surface.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <TopExp_Explorer.hxx>
#include <BRepAlgoAPI_Check.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepTools.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_Plane.hxx>
#include <ShapeFix_Face.hxx>
#include <ShapeUpgrade_ShapeDivideContinuity.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepOffset_MakeOffset.hxx>
#include <BRepLib.hxx>
#include <BRep_Tool.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <BRepTools_History.hxx>
#include <BRep_Builder.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <algorithm>
#include <cmath>
#include <memory>
#include <optional>

namespace {
struct Wall {
    size_t slot;
    double distances[2];
};
}

extern "C" int pamat_shell(const PamatShape* body, const size_t* openings, size_t count,
    const double* distances, const Wall* walls, size_t wallCount, int rounded, const double* radii,
    PamatShape** output, char* error, size_t size) {
    *output = nullptr;
    return checked([&]{
        BRepBuilderAPI_Copy copy(body->value,true,false);
        auto source = copy.Shape();
        // MakeOffset rejects even tangent joins with full knot multiplicity.
        // Split only the working copy and keep the original face slots.
        ShapeUpgrade_ShapeDivideContinuity split(source);
        bool divided = false;
        for (const auto& face : body->faces) {
            if (BRep_Tool::Surface(TopoDS::Face(face))->Continuity()!=GeomAbs_C0) continue;
            split.SetSurfaceCriterion(GeomAbs_C1);
            split.SetBoundaryCriterion(GeomAbs_C0);
            split.SetPCurveCriterion(GeomAbs_C0);
            split.SetMaxTolerance(10*Precision::Confusion());
            if (!split.Perform()) throw std::invalid_argument("Shell cannot split the discontinuous wall");
            source = single_solid(split.Result(),"Shell");
            divided = true;
            break;
        }
        TopTools_IndexedMapOfShape faces, removed;
        TopExp::MapShapes(source,TopAbs_FACE,faces);
        std::vector<TopTools_IndexedMapOfShape> patches(body->faces.Extent()+1);
        for (int i=1; i<=body->faces.Extent(); ++i) {
            const auto face = copy.ModifiedShape(body->faces(i));
            if (divided) TopExp::MapShapes(split.GetContext()->Apply(face),TopAbs_FACE,patches[i]);
            else patches[i].Add(face);
            if (patches[i].IsEmpty()) throw std::invalid_argument("Shell lost a source face");
            for (const auto& part : patches[i])
                if (!faces.Contains(part)) throw std::invalid_argument("Shell lost a wall patch");
        }
        auto selected = [&](size_t slot) -> const TopTools_IndexedMapOfShape& {
            const auto& group = body->named_faces.at(slot);
            if (group.Extent()!=1 || !body->faces.Contains(group(1)))
                throw std::invalid_argument("Shell face is missing or ambiguous");
            return patches.at(body->faces.FindIndex(group.FindKey(1)));
        };
        for (size_t i=0; i<count; ++i)
            for (const auto& part : selected(openings[i])) removed.Add(part);
        if (removed.Extent()>=faces.Extent()) throw std::invalid_argument("Shell must retain at least one wall");

        // A closed cavity needs two complete bounding solids. With openings,
        // build wall solids capped at the removal faces, one per active side.
        std::optional<BRepOffset_MakeOffset> offset[2];
        TopoDS_Shape sides[2] = {source,source};
        const bool both = distances[0] && distances[1];
        const bool canExtend = count && !distances[1] && !wallCount && !divided;
        bool offsetFailed = false;
        for (int side=0; side<2; ++side) {
            if (!distances[side]) continue;
            const double sign = side ? 1. : -1.;
            auto& op = offset[side].emplace();
            const bool arc = rounded && !radii[side];
            op.Initialize(source,sign*distances[side],Precision::Confusion(),BRepOffset_Skin,
                false,false,arc ? GeomAbs_Arc : GeomAbs_Intersection);
            for (const auto& face : removed) op.AddFace(TopoDS::Face(face));
            std::vector<double> thickness(faces.Extent()+1,distances[side]);
            for (size_t i=0; i<wallCount; ++i) {
                for (const auto& part : selected(walls[i].slot)) {
                    thickness.at(faces.FindIndex(part)) = walls[i].distances[side];
                    op.SetOffsetOnFace(TopoDS::Face(part),sign*walls[i].distances[side]);
                }
            }
            for (int i=1; i<=faces.Extent(); ++i)
                if (!removed.Contains(faces(i))) check_offset_radius(TopoDS::Face(faces(i)),sign*thickness[i],"Shell");
            if (count) op.MakeThickSolid();
            else op.MakeOffsetShape();
            if (!op.IsDone() || op.Shape().IsNull()) {
                if (!canExtend) throw std::invalid_argument("Shell cannot offset these walls at this thickness");
                offsetFailed = true;
                break;
            }
            sides[side] = single_solid(op.Shape(),"Shell");
            if (!wallCount) continue;
            TopoDS_Compound retained;
            BRep_Builder builder;
            builder.MakeCompound(retained);
            for (const auto& face : faces) if (!removed.Contains(face)) builder.Add(retained,face);
            const BRepOffset_Analyse analysis(retained,4*std::asin(std::min(1.,
                Precision::Confusion()/(distances[side]*0.5+Precision::Confusion()))));
            // OCCT propagates offsets across connected faces. Do not silently
            // substitute a neighboring wall's value for a requested thickness.
            for (size_t i=0; i<wallCount; ++i) {
                TopoDS_Compound group;
                builder.MakeCompound(group);
                NCollection_Map<TopoDS_Shape,TopTools_ShapeMapHasher> visited;
                for (const auto& part : selected(walls[i].slot)) {
                    const auto& face = TopoDS::Face(part);
                    if (arc) analysis.AddFaces(face,group,visited,ChFiDS_Tangential,
                        side ? ChFiDS_Convex : ChFiDS_Concave);
                    else analysis.AddFaces(face,group,visited,ChFiDS_Tangential);
                }
                TopTools_IndexedMapOfShape connected;
                TopExp::MapShapes(group,TopAbs_FACE,connected);
                for (const auto& f : connected) {
                    const int index = faces.FindIndex(f);
                    if (index && !removed.Contains(f) &&
                        std::abs(thickness[index]-walls[i].distances[side])>Precision::Confusion())
                        throw std::invalid_argument("Shell requires equal thickness on these connected walls");
                }
            }
        }
        // At a tangent opening the inward fillet ends below the opening
        // plane. MakeThickSolid may report success without any inner walls.
        std::vector<TopoDS_Shape> passages;
        if (canExtend && (offsetFailed ||
            std::all_of(faces.begin(),faces.end(),
                [&](const auto& f) { return offset[0]->Generated(f).IsEmpty(); }))) {
            // Use the solid's orientation and face order regardless of pick order.
            std::vector<TopoDS_Face> caps;
            for (const auto& part : faces) {
                if (!removed.Contains(part)) continue;
                const auto& cap = TopoDS::Face(part);
                const BRepAdaptor_Surface plane(cap);
                if (plane.GetType()!=GeomAbs_Plane) break;
                caps.push_back(cap);
            }
            TopTools_IndexedDataMapOfShapeListOfShape neighbors;
            TopExp::MapShapesAndUniqueAncestors(source,TopAbs_EDGE,TopAbs_FACE,neighbors);
            bool tangent = false;
            for (const auto& cap : caps) {
                for (TopExp_Explorer it(cap,TopAbs_EDGE); it.More(); it.Next()) {
                    const auto& edge = TopoDS::Edge(it.Current());
                    const auto& owners = neighbors.FindFromKey(edge);
                    if (owners.Extent()!=2 || BRep_Tool::Degenerated(edge)) continue;
                    const auto& wall = TopoDS::Face(owners.First().IsSame(cap) ? owners.Last() : owners.First());
                    if (BRepAdaptor_Surface(wall).GetType()!=GeomAbs_Plane &&
                        BRepLib::ContinuityOfFaces(edge,cap,wall,Precision::Angular())!=GeomAbs_C0) {
                        tangent = true;
                        break;
                    }
                }
            }
            if (caps.size()==count && tangent) {
                // Build one closed cavity with a fresh offset history, then
                // extend each matched inner cap to its own opening plane.
                auto& op = offset[0].emplace();
                op.Initialize(source,-distances[0],Precision::Confusion(),BRepOffset_Skin,
                    false,false,GeomAbs_Arc);
                op.MakeOffsetShape();
                if (!op.IsDone() || op.Shape().IsNull())
                    throw std::invalid_argument("Shell cannot offset the tangent walls");
                sides[0] = single_solid(op.Shape(),"Shell");
                TopTools_IndexedMapOfShape innerFaces;
                TopExp::MapShapes(sides[0],TopAbs_FACE,innerFaces);
                if (innerFaces.Extent()!=faces.Extent() ||
                    std::any_of(faces.begin(),faces.end(),
                        [&](const auto& f) { return op.Generated(f).Size()!=1; }))
                    throw std::invalid_argument("Shell would change the inner wall topology");
                NCollection_IndexedDataMap<TopoDS_Shape,std::vector<gp_Dir>,TopTools_ShapeMapHasher> shared;
                for (const auto& cap : caps) {
                    const auto inner = TopoDS::Face(op.Generated(cap).First());
                    const BRepAdaptor_Surface inset(inner);
                    const auto plane = BRepAdaptor_Surface(cap).Plane();
                    auto normal = plane.Axis().Direction();
                    if (cap.Orientation()==TopAbs_REVERSED) normal.Reverse();
                    const gp_Vec outward(normal);
                    if (inset.GetType()!=GeomAbs_Plane ||
                        !inset.Plane().Axis().IsParallel(plane.Axis(),Precision::Angular()) ||
                        std::abs(gp_Vec(inset.Plane().Location(),plane.Location()).Dot(outward)
                            -distances[0])>Precision::Confusion())
                        throw std::invalid_argument("Shell cannot match the inner opening plane");
                    passages.push_back(BRepPrimAPI_MakePrism(inner,outward*distances[0],true).Shape());
                    if (count==1) continue;
                    for (TopAbs_ShapeEnum kind : {TopAbs_EDGE,TopAbs_VERTEX}) {
                        TopTools_IndexedMapOfShape parts;
                        TopExp::MapShapes(inner,kind,parts);
                        for (const auto& part : parts) {
                            if (kind==TopAbs_EDGE && BRep_Tool::Degenerated(TopoDS::Edge(part))) continue;
                            const int index = shared.Add(part,std::vector<gp_Dir>{});
                            shared.ChangeFromIndex(index).push_back(normal);
                        }
                    }
                }
                // The cap prisms miss a strip along each shared edge and a
                // block at each three-way corner. Sweep those boundaries once
                // along each incident normal so the cuts meet without overlap.
                for (int id=1; id<=shared.Extent(); ++id) {
                    TopoDS_Shape prism = shared.FindKey(id);
                    const auto& dirs = shared.FindFromIndex(id);
                    const size_t required = prism.ShapeType()==TopAbs_EDGE ? 2 : 3;
                    if (dirs.size()<required) continue;
                    if (dirs.size()>required) throw std::invalid_argument("Shell has an ambiguous opening corner");
                    for (size_t i=0; i<dirs.size(); ++i) {
                        for (size_t j=0; j<i; ++j)
                            if (!dirs[i].IsNormal(dirs[j],Precision::Angular()))
                                throw std::invalid_argument("Shell needs perpendicular adjacent openings");
                        prism = BRepPrimAPI_MakePrism(prism,gp_Vec(dirs[i])*distances[0],true).Shape();
                    }
                    passages.push_back(prism);
                }
            }
        }
        if (offsetFailed && passages.empty()) throw std::invalid_argument("Shell cannot offset these walls at this thickness");
        std::unique_ptr<BRepAlgoAPI_BooleanOperation> combine;
        TopoDS_Shape raw;
        if (!count || !passages.empty()) {
            combine = std::make_unique<BRepAlgoAPI_Cut>();
        } else if (both) {
            combine = std::make_unique<BRepAlgoAPI_Fuse>();
        } else {
            raw = sides[distances[0] ? 0 : 1];
        }
        if (combine) {
            NCollection_List<TopoDS_Shape> arguments,tools;
            arguments.Append(sides[1]);
            tools.Append(sides[0]);
            for (const auto& passage : passages) tools.Append(passage);
            combine->SetArguments(arguments);
            combine->SetTools(tools);
            combine->SetNonDestructive(true);
            combine->Build();
            if (!combine->IsDone() || combine->HasErrors())
                throw std::invalid_argument("Shell could not join the wall boundaries");
            raw = single_solid(combine->Shape(),"Shell");
        }
        ShapeFix_Shape repair(raw);
        const bool needsRepair = !BRepCheck_Analyzer(raw,true).IsValid();
        if (needsRepair) {
            repair.Perform();
            raw = single_solid(repair.Shape(),"Shell");
        }
        ShapeUpgrade_UnifySameDomain unify(raw,true,true,false);
        unify.SetSafeInputMode(true);
        unify.Build();
        auto result = std::make_unique<PamatShape>();
        result->value = single_solid(unify.Shape(),"Shell");
        TopTools_IndexedMapOfShape finalFaces;
        TopExp::MapShapes(result->value,TopAbs_FACE,finalFaces);
        result->historical_slots = body->historical_slots;
        const size_t n = body->named_faces.size();
        // Add one generated slot per current input face. Old slots can include
        // deleted or split faces and must not multiply on each subsequent shell.
        result->named_faces.resize(n + body->faces.Extent());
        auto follow = [&](TopTools_IndexedMapOfShape& targets, const TopoDS_Shape& f) {
            auto add = [&](const TopoDS_Shape& dest) {
                if (finalFaces.Contains(dest)) targets.Add(dest);
            };
            auto clean = [&](const TopoDS_Shape& part) {
                TopTools_IndexedMapOfShape repaired;
                TopExp::MapShapes(needsRepair ? repair.Context()->Apply(part) : part,TopAbs_FACE,repaired);
                for (const auto& face : repaired) {
                    add(face);
                    for (const auto& child : unify.History()->Modified(face)) add(child);
                }
            };
            clean(f);
            if (combine) for (const auto& child : combine->Modified(f)) clean(child);
        };
        for (size_t slot=0; slot<n; ++slot) {
            for (const auto& f : body->named_faces[slot]) {
                const int index = body->faces.FindIndex(f);
                if (!index) continue;
                for (const auto& face : patches[index]) {
                    if (!both) follow(result->named_faces[slot],face);
                    for (int side=0; side<2; ++side) {
                        if (!distances[side]) continue;
                        for (const auto& part : offset[side]->Modified(face)) follow(result->named_faces[slot],part);
                        if (both && side) {
                            for (const auto& part : offset[side]->Generated(face)) follow(result->named_faces[slot],part);
                        } else if (body->selectable_slots[index] == slot) {
                            for (const auto& part : offset[side]->Generated(face)) follow(result->named_faces[n+index-1],part);
                        }
                    }
                }
            }
        }
        // A through opening can have two complete periodic skins. Rejoin
        // only if scaling the original sections reproduces the normal offset
        // across every knot span. Otherwise keep the kernel's trimmed patches.
        auto join = [&]() -> bool {
            if (!divided || count!=2 || body->faces.Extent()!=3 || removed.Extent()!=2 ||
                radii[0] || radii[1]) return false;
            const int a = body->faces.FindIndex(body->named_faces[openings[0]](1));
            const int b = body->faces.FindIndex(body->named_faces[openings[1]](1));
            int wall = 1;
            while (wall==a || wall==b) ++wall;
            if (patches[wall].Extent()<2 || patches[a].Extent()!=1 || patches[b].Extent()!=1)
                return false;
            auto face = TopoDS::Face(copy.ModifiedShape(body->faces(wall)));
            // ModifiedShape returns a forward face regardless of the solid's orientation.
            face.Orientation(body->faces(wall).Orientation());
            const auto base = Handle(Geom_BSplineSurface)::DownCast(BRep_Tool::Surface(face));
            if (base.IsNull() || !base->IsVPeriodic() || base->IsUPeriodic()) return false;
            TopTools_IndexedMapOfShape boundary;
            TopExp::MapShapes(face,TopAbs_EDGE,boundary);
            if (boundary.Extent()!=3) return false;
            for (const auto& edge : boundary)
                if (!BRep_Tool::IsClosed(TopoDS::Edge(edge),face) && !BRep_Tool::IsClosed(edge))
                    return false;
            double u0,u1,v0,v1;
            BRepTools::UVBounds(face,u0,u1,v0,v1);
            if (std::abs(u0-base->UKnot(1))>Precision::PConfusion() ||
                std::abs(u1-base->UKnot(base->NbUKnots()))>Precision::PConfusion() ||
                std::abs(v0-base->VKnot(1))>Precision::PConfusion() ||
                std::abs(v1-base->VKnot(base->NbVKnots()))>Precision::PConfusion()) return false;
            const auto start = Handle(Geom_BSplineCurve)::DownCast(base->VIso(v0));
            const auto opposite = Handle(Geom_BSplineCurve)::DownCast(base->VIso((v0+v1)/2));
            if (start.IsNull() || opposite.IsNull() || start->NbPoles()!=base->NbUPoles() ||
                opposite->NbPoles()!=base->NbUPoles()) return false;
            gp_Pnt p,q;
            gp_Vec pu,pv,qu,qv;
            base->D1(u0,v0,p,pu,pv);
            const double radius = gp_Vec(opposite->Pole(1),p).Dot(pu.Crossed(pv).Normalized())/2;
            if (std::abs(radius)<=Precision::Confusion()) return false;

            const double tol = Precision::Confusion();
            BRepBuilderAPI_Sewing sewing(10*tol);
            sewing.SetMaxTolerance(10*tol);
            TopoDS_Face skins[2] = {face,face};
            for (int side=0; side<2; ++side) {
                if (!distances[side]) continue;
                double distance = wallCount ? walls[0].distances[side] : distances[side];
                if (!side) distance = -distance;
                if (face.Orientation()==TopAbs_REVERSED) distance = -distance;
                const double scale = 1+distance/radius;
                auto skin = Handle(Geom_BSplineSurface)::DownCast(base->Copy());
                for (int i=1; i<=base->NbUPoles(); ++i) {
                    const auto center = (start->Pole(i).XYZ()+opposite->Pole(i).XYZ())/2;
                    for (int j=1; j<=base->NbVPoles(); ++j)
                        skin->SetPole(i,j,gp_Pnt(center+(base->Pole(i,j).XYZ()-center)*scale));
                }
                const int nu = 2*base->UDegree()+1, nv = 2*base->VDegree()+1;
                for (int i=1; i<base->NbUKnots(); ++i) for (int j=1; j<base->NbVKnots(); ++j) {
                    for (int k=0; k<=nu; ++k) for (int l=0; l<nv; ++l) {
                        const double u = base->UKnot(i)+(base->UKnot(i+1)-base->UKnot(i))*k/nu;
                        const double v = base->VKnot(j)+(base->VKnot(j+1)-base->VKnot(j))*l/nv;
                        base->D1(u,v,p,pu,pv);
                        skin->D1(u,v,q,qu,qv);
                        const auto normal = pu.Crossed(pv).Normalized();
                        const gp_Vec delta(p,q);
                        if (std::abs(delta.Dot(normal)-distance)>tol ||
                            std::abs(delta.Magnitude()-std::abs(distance))>tol) return false;
                        if (normal.Dot(qu.Crossed(qv))<=0 || scale*std::abs(radius)<=tol)
                            throw std::invalid_argument("Shell would collapse the wall");
                    }
                }
                skins[side] = BRepBuilderAPI_MakeFace(skin,tol).Face();
            }
            // Only replace complete strips. A trimmed patch, an extra face
            // from repair or a partial offset must keep its own boundaries.
            if (finalFaces.Extent()!=2*patches[wall].Extent()+2 ||
                result->named_faces[body->selectable_slots[wall]].Extent()!=patches[wall].Extent() ||
                result->named_faces[n+wall-1].Extent()!=patches[wall].Extent()) return false;
            // Use each skin's own closed edges for the planar rims. Sewing
            // approximated offset edges back onto the spline loses precision.
            for (const auto& skin : skins) sewing.Add(skin);
            TopoDS_Face rims[2];
            int end = 0;
            for (int index : {a,b}) {
                const auto plane = Handle(Geom_Plane)::DownCast(BRep_Tool::Surface(TopoDS::Face(patches[index](1))));
                if (plane.IsNull()) return false;
                TopoDS_Wire bounds[2];
                for (int side=0; side<2; ++side) {
                    TopTools_IndexedMapOfShape edges;
                    TopExp::MapShapes(skins[side],TopAbs_EDGE,edges);
                    for (const auto& part : edges) {
                        const auto& edge = TopoDS::Edge(part);
                        if (!BRep_Tool::IsClosed(edge)) continue;
                        double first,last;
                        const auto curve = BRep_Tool::Curve(edge,first,last);
                        if (curve.IsNull() || plane->Pln().Distance(curve->Value(first))>tol) continue;
                        if (!bounds[side].IsNull()) return false;
                        bounds[side] = BRepBuilderAPI_MakeWire(edge).Wire();
                    }
                    if (bounds[side].IsNull()) return false;
                }
                BRepBuilderAPI_MakeFace rim(plane->Pln(),bounds[1]);
                rim.Add(bounds[0]);
                ShapeFix_Face fix(rim.Face());
                fix.FixOrientation();
                rims[end++] = fix.Face();
                sewing.Add(fix.Face());
            }
            sewing.Perform();
            if (sewing.NbFreeEdges() || sewing.NbMultipleEdges() ||
                sewing.SewedShape().ShapeType()!=TopAbs_SHELL) return false;
            auto solid = BRepBuilderAPI_MakeSolid(TopoDS::Shell(sewing.SewedShape())).Solid();
            if (!BRepLib::OrientClosedSolid(solid) || !BRepCheck_Analyzer(solid,true).IsValid()) return false;
            TopTools_IndexedMapOfShape joined;
            TopExp::MapShapes(solid,TopAbs_FACE,joined);
            if (joined.Extent()!=4) return false;
            const int generated = distances[0] ? 0 : 1;
            TopoDS_Shape replacements[4];
            replacements[a] = rims[0];
            replacements[b] = rims[1];
            replacements[wall] = skins[1-generated];
            replacements[0] = skins[generated];
            for (auto& f : replacements) {
                if (sewing.IsModified(f)) f = sewing.Modified(f);
                if (!joined.Contains(f)) return false;
            }
            result->value = solid;
            for (auto& group : result->named_faces) group.Clear();
            for (size_t slot=0; slot<n; ++slot) for (const auto& f : body->named_faces[slot]) {
                const int index = body->faces.FindIndex(f);
                if (index) result->named_faces[slot].Add(replacements[index]);
            }
            result->named_faces[n+wall-1].Add(replacements[0]);
            return true;
        };
        TopoDS_Shape check = result->value;
        const bool joined = join();
        if (joined) {
            // Validate the final skins at their joins as well as within each
            // span, without publishing temporary patch edges.
            ShapeUpgrade_ShapeDivideContinuity spans(result->value);
            spans.SetSurfaceCriterion(GeomAbs_C1);
            spans.SetBoundaryCriterion(GeomAbs_C0);
            spans.SetPCurveCriterion(GeomAbs_C0);
            spans.SetMaxTolerance(10*Precision::Confusion());
            if (!spans.Perform()) throw std::invalid_argument("Shell could not verify the joined walls");
            check = single_solid(spans.Result(),"Shell");
        }
        const double volume = validated_volume(result->value);
        BRepAlgoAPI_Check validation;
        validation.SetData(check,false,true);
        validation.SetRunParallel(pamat::parallel_enabled());
        validation.Perform();
        if (!validation.IsValid())
            throw std::invalid_argument("Shell would collapse or intersect the body");
        if (!distances[1] && volume>=positive_volume(source))
            throw std::invalid_argument("Shell could not form an inner cavity. Check wall joins and thickness");
        if (!count) {
            TopTools_IndexedMapOfShape shells;
            TopExp::MapShapes(result->value,TopAbs_SHELL,shells);
            const double outer = positive_volume(sides[1]), inner = positive_volume(sides[0]);
            if (shells.Extent()<2 || std::abs(volume-(outer-inner))>outer*1e-6)
                throw std::invalid_argument("Shell could not form a completely enclosed cavity");
        }
        if (!passages.empty()) {
            const double outer = positive_volume(source);
            double expected = outer-validated_volume(sides[0]);
            for (const auto& passage : passages) expected -= positive_volume(passage);
            TopTools_IndexedMapOfShape shells;
            TopExp::MapShapes(result->value,TopAbs_SHELL,shells);
            if (shells.Extent()!=1 || std::abs(volume-expected)>outer*1e-6)
                throw std::invalid_argument("Shell could not open the tangent rim");
        }
        result->index_faces();
        if (radii[0] || radii[1]) {
            // Map the two skins through the same cleanup as the named faces.
            // A rim or an existing tangent seam is never a wall intersection.
            TopTools_IndexedMapOfShape skin[2];
            for (const auto& face : faces) {
                if (removed.Contains(face)) continue;
                for (int side=0; side<2; ++side) {
                    if (!radii[side]) continue;
                    if (!distances[side]) follow(skin[side],face);
                    else for (const auto& part : offset[side]->Generated(face)) follow(skin[side],part);
                }
            }
            TopTools_IndexedDataMapOfShapeListOfShape adjacency;
            TopExp::MapShapesAndUniqueAncestors(result->value,TopAbs_EDGE,TopAbs_FACE,adjacency);
            TopTools_IndexedMapOfShape edges;
            TopExp::MapShapes(result->value,TopAbs_EDGE,edges);
            std::map<size_t,double> selectedRadii;
            bool chosen[2] = {};
            for (int i=1; i<=edges.Extent(); ++i) {
                const auto& edge = TopoDS::Edge(edges(i));
                const auto& owners = adjacency.FindFromKey(edge);
                if (owners.Extent()!=2 || BRep_Tool::Degenerated(edge)) continue;
                const auto& a = TopoDS::Face(owners.First());
                const auto& b = TopoDS::Face(owners.Last());
                for (int side=0; side<2; ++side) {
                    if (!skin[side].Contains(a) || !skin[side].Contains(b)) continue;
                    if (BRep_Tool::Continuity(edge,a,b)!=GeomAbs_C0 ||
                        BRepLib::ContinuityOfFaces(edge,a,b,Precision::Angular())!=GeomAbs_C0) continue;
                    selectedRadii[i-1] = radii[side];
                    chosen[side] = true;
                }
            }
            if (radii[0] && !chosen[0])
                throw std::invalid_argument("Shell has no sharp internal wall intersections to fillet");
            if (radii[1] && !chosen[1])
                throw std::invalid_argument("Shell has no sharp external wall intersections to fillet");
            result = fillet_contours(*result,selectedRadii);
            if (!BRepAlgoAPI_Check(result->value,false,true).IsValid() ||
                (!distances[1] && positive_volume(result->value)>=positive_volume(source)))
                throw std::invalid_argument("Shell fillets would collapse or intersect the body");
            if (!count) {
                TopTools_IndexedMapOfShape shells;
                TopExp::MapShapes(result->value,TopAbs_SHELL,shells);
                if (shells.Extent()<2) throw std::invalid_argument("Shell fillets would open the cavity");
            }
        }
        *output = result.release();
    },error,size);
}
