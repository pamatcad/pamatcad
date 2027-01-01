#include "bridge_internal.hxx"
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Check.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepOffset_Analyse.hxx>
#include <BRepOffset_MakeOffset.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepTools_History.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <algorithm>
#include <cmath>
#include <memory>

// OCCT can wrap an inward cylindrical offset through its axis and return a
// valid cylinder on the other side. Reject that collapsed offset before build.
void check_offset_radius(const TopoDS_Face& face, double distance, const char* operation) {
    BRepAdaptor_Surface s(face);
    const auto kind = s.GetType();
    if (kind != GeomAbs_Cylinder && kind != GeomAbs_Sphere) return;
    gp_Pnt p;
    gp_Vec du, dv;
    s.D1((s.FirstUParameter()+s.LastUParameter())/2, (s.FirstVParameter()+s.LastVParameter())/2, p, du, dv);
    gp_Vec normal = du.Crossed(dv);
    if (face.Orientation() == TopAbs_REVERSED) normal.Reverse();
    const gp_Pnt center = kind == GeomAbs_Cylinder ? s.Cylinder().Location() : s.Sphere().Location();
    const double radius = kind == GeomAbs_Cylinder ? s.Cylinder().Radius() : s.Sphere().Radius();
    if (radius + (normal.Dot(gp_Vec(center,p)) > 0 ? distance : -distance) <= Precision::Confusion())
        throw std::invalid_argument(std::string(operation) + " would collapse the selected radius");
}

extern "C" int pamat_offset_face(const PamatShape* body, const size_t* slots, size_t count,
    double distance, PamatShape** output, char* error, size_t size) {
    *output = nullptr;
    return checked([&]{
        BRepBuilderAPI_Copy copy(body->value,true,false);
        TopTools_IndexedMapOfShape copiedFaces;
        TopExp::MapShapes(copy.Shape(),TopAbs_FACE,copiedFaces);
        // MakeOffset propagates the first offset in hash order across each
        // tangent group. Match its angular tolerance and give the group one value.
        const double tol = std::max(Precision::Confusion(),BRep_Tool::MaxTolerance(copy.Shape(),TopAbs_VERTEX));
        const double angle = 4*std::asin(std::min(1.,tol/(std::abs(distance)*0.5+Precision::Confusion())));
        const BRepOffset_Analyse analysis(copy.Shape(),angle);
        NCollection_Map<TopoDS_Shape,TopTools_ShapeMapHasher> moving;
        TopoDS_Compound connected;
        BRep_Builder().MakeCompound(connected);
        for (size_t i=0; i<count; ++i) {
            const auto& group = body->named_faces.at(slots[i]);
            if (group.Extent()!=1) throw std::invalid_argument("Offset Face selection is missing or ambiguous");
            const auto face = TopoDS::Face(copy.ModifiedShape(group.FindKey(1)));
            if (moving.Add(face)) analysis.AddFaces(face,connected,moving,ChFiDS_Tangential);
        }
        const char* failed = "Offset Face could not extend and trim the neighboring faces at this distance";
        BRepOffset_MakeOffset offset;
        auto build = [&](const TopoDS_Shape& input, const TopTools_IndexedMapOfShape& faces) {
            offset.Initialize(input,distance,Precision::Confusion(),BRepOffset_Skin,false,false,GeomAbs_Intersection);
            for (const auto& shape : faces) {
                const auto face = TopoDS::Face(shape);
                const bool move = moving.Contains(face);
                if (move) check_offset_radius(face,distance,"Offset Face");
                offset.SetOffsetOnFace(face,move ? distance : 0.);
            }
            offset.MakeOffsetShape();
        };
        build(copy.Shape(),copiedFaces);
        // OCCT can leave an interrupted cylindrical wall untrimmed and discard
        // the entire open shell. Keep a stationary blind bore out of the offset
        // by temporarily filling its exact volume, then cutting it back out.
        TopoDS_Shape plug, wall, floor, plugWall, plugFloor;
        Handle(BRepTools_History) fillHistory, finishHistory;
        double plugVolume = 0;
        if (offset.IsDone() && offset.Shape().IsNull() && offset.Error()==BRepOffset_NoError) {
            for (const auto& shape : copiedFaces) {
                const auto face = TopoDS::Face(shape);
                BRepAdaptor_Surface s(face);
                if (moving.Contains(face) || s.GetType()!=GeomAbs_Cylinder ||
                    s.LastUParameter()-s.FirstUParameter()<s.UPeriod()-Precision::Angular()) continue;
                const auto cylinder = s.Cylinder();
                if (cylinder.Direct() != (face.Orientation()==TopAbs_REVERSED)) continue;
                // Put the tool seam inside a surviving arc of the interrupted
                // end, away from the edges where the ribs meet the bore.
                for (TopExp_Explorer it(face,TopAbs_EDGE);it.More();it.Next()) {
                    BRepAdaptor_Curve edge(TopoDS::Edge(it.Current()));
                    if (edge.GetType()!=GeomAbs_Circle || edge.IsClosed()) continue;
                    const auto center = edge.Circle().Location();
                    auto direction = cylinder.Axis().Direction();
                    const double v = gp_Vec(cylinder.Location(),center).Dot(direction);
                    if (std::abs(v-s.LastVParameter())<=tol) direction.Reverse();
                    else if (std::abs(v-s.FirstVParameter())>tol) continue;
                    const auto mid = edge.Value((edge.FirstParameter()+edge.LastParameter())/2);
                    BRepPrimAPI_MakeCylinder tool(gp_Ax2(center,direction,gp_Dir(gp_Vec(center,mid))),
                        cylinder.Radius(),s.LastVParameter()-s.FirstVParameter());
                    plug = tool.Shape();
                    plugWall = tool.Cylinder().LateralFace();
                    plugFloor = tool.Cylinder().BottomFace();
                    wall = face;
                    break;
                }
                if (!plug.IsNull()) break;
            }
            if (plug.IsNull()) throw std::invalid_argument(failed);
            BRepAlgoAPI_Fuse fill;
            fill.SetArguments({copy.Shape()});
            fill.SetTools({plug});
            fill.SetNonDestructive(true);
            fill.SetRunParallel(pamat::parallel_enabled());
            fill.Build();
            if (!fill.IsDone() || !fill.IsDeleted(wall)) throw std::invalid_argument(failed);
            const auto filled = single_solid(fill.Shape(),"Offset Face");
            // Only fill empty space. A counterbore with material inside the
            // proposed cylinder must never lose that material on restoration.
            plugVolume = positive_volume(plug);
            if (std::abs(validated_volume(filled)-positive_volume(copy.Shape())-plugVolume)
                > Precision::Confusion()*plugVolume) throw std::invalid_argument(failed);
            const auto base = BRepAdaptor_Surface(TopoDS::Face(plugFloor)).Plane().Position();
            TopTools_IndexedMapOfShape faces;
            TopExp::MapShapes(filled,TopAbs_FACE,faces);
            for (const auto& f : copiedFaces) {
                if (f.IsSame(wall) || faces.Contains(f)) continue;
                if (!fill.IsDeleted(f)) {
                    if (fill.Modified(f).Extent()!=1) throw std::invalid_argument(failed);
                    if (moving.Contains(f)) moving.Add(fill.Modified(f).First());
                    continue;
                }
                BRepAdaptor_Surface end(TopoDS::Face(f));
                if (moving.Contains(f) || !floor.IsNull() || end.GetType()!=GeomAbs_Plane ||
                    !end.Plane().Position().IsCoplanar(base,tol,Precision::Angular()))
                    throw std::invalid_argument(failed);
                floor = f;
            }
            if (floor.IsNull()) throw std::invalid_argument(failed);
            fillHistory = fill.History();
            build(filled,faces);
        }
        if (!offset.IsDone() || offset.Shape().IsNull()) throw std::invalid_argument(failed);
        auto solid = single_solid(offset.Shape(),"Offset Face");
        ShapeFix_Shape repair(solid);
        const bool needsRepair = !BRepCheck_Analyzer(solid,true).IsValid();
        if (needsRepair) {
            repair.Perform();
            solid = single_solid(repair.Shape(),"Offset Face");
        }
        if (!plug.IsNull()) {
            BRepAlgoAPI_Cut restore;
            restore.SetArguments({solid});
            restore.SetTools({plug});
            restore.SetNonDestructive(true);
            restore.SetRunParallel(pamat::parallel_enabled());
            restore.Build();
            if (!restore.IsDone()) throw std::invalid_argument(failed);
            const double filledVolume = validated_volume(solid);
            solid = single_solid(restore.Shape(),"Offset Face");
            if (std::abs(filledVolume-positive_volume(solid)-plugVolume)>Precision::Confusion()*plugVolume)
                throw std::invalid_argument(failed);
            finishHistory = restore.History();
        }
        ShapeUpgrade_UnifySameDomain unify(solid,true,true,false);
        unify.SetSafeInputMode(true);
        unify.Build();
        if (finishHistory.IsNull()) finishHistory = unify.History();
        else finishHistory->Merge(unify.History());
        auto result = std::make_unique<PamatShape>();
        result->value = single_solid(unify.Shape(),"Offset Face");
        double volume = validated_volume(result->value);
        if ((volume - positive_volume(body->value))*distance <= 0 ||
            !BRepAlgoAPI_Check(result->value,false,true).IsValid())
            throw std::invalid_argument("Offset Face would collapse or intersect the body");
        TopTools_IndexedMapOfShape finalFaces, accounted;
        TopExp::MapShapes(result->value,TopAbs_FACE,finalFaces);
        result->historical_slots = body->historical_slots;
        for (const auto& sources : body->named_faces) {
            auto& descendants = result->named_faces.emplace_back();
            auto add = [&](const TopoDS_Shape& f) {
                if (finalFaces.Contains(f)) { descendants.Add(f); accounted.Add(f); }
            };
            auto finish = [&](const TopoDS_Shape& f) {
                add(f);
                for (const auto& child : finishHistory->Modified(f)) add(child);
            };
            auto follow = [&](const TopoDS_Shape& f) {
                TopTools_IndexedMapOfShape repaired;
                TopExp::MapShapes(needsRepair ? repair.Context()->Apply(f) : f,TopAbs_FACE,repaired);
                for (const auto& part : repaired) finish(part);
            };
            for (const auto& source : sources) {
                auto f = copy.ModifiedShape(source);
                if (!plug.IsNull()) {
                    if (f.IsSame(wall)) { finish(plugWall); continue; }
                    if (f.IsSame(floor)) { finish(plugFloor); continue; }
                    if (!fillHistory->Modified(f).IsEmpty()) f = fillHistory->Modified(f).First();
                }
                follow(f);
                for (const auto& child : offset.Generated(f)) follow(child);
                for (const auto& child : offset.Modified(f)) follow(child);
            }
        }
        if (accounted.Extent()!=finalFaces.Extent())
            throw std::invalid_argument("Offset Face could not preserve the resulting face references");
        result->index_faces();
        *output = result.release();
    },error,size);
}
