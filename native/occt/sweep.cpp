#include "sweep.hxx"
#include <BRepBuilderAPI_FindPlane.hxx>
#include <Geom_Plane.hxx>
#include "sweep_validation.hxx"
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <Geom_BSplineSurface.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <BRepTools_History.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp.hxx>
#include <GProp_GProps.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRepLib.hxx>
#include <BRepLib_CheckCurveOnSurface.hxx>
#include <BRepFill_Edge3DLaw.hxx>
#include <BRepFill_SectionPlacement.hxx>
#include <GeomFill_CurveAndTrihedron.hxx>
#include <GeomFill_CorrectedFrenet.hxx>
#include <GeomFill_Frenet.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <BOPAlgo_ArgumentAnalyzer.hxx>
#include <BOPAlgo_MakerVolume.hxx>
#include <ShapeFix_Edge.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <Standard_NoSuchObject.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <Law_Linear.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopTools_ListOfShape.hxx>
#include <gp_Trsf.hxx>
#include <gp_Pln.hxx>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <limits>
#include <memory>
#include <algorithm>
#include <array>

namespace {
constexpr double tolerance=1e-7;
class SweepPhase {
    using Clock = std::chrono::steady_clock;
    const char* label;
    const bool enabled = std::getenv("PAMATCAD_SWEEP_PROFILE") != nullptr;
    const Clock::time_point started = enabled ? Clock::now() : Clock::time_point{};
public:
    explicit SweepPhase(const char* label) : label(label) {}
    ~SweepPhase() {
        if (enabled) {
            const double ms = std::chrono::duration<double, std::milli>(Clock::now() - started).count();
            std::fprintf(stderr, "PAMATCAD_SWEEP_PROFILE %s %.3f\n", label, ms);
        }
    }
};

TopoDS_Face face(const PamatShape* shape,size_t slot) {
    if(slot==std::numeric_limits<size_t>::max()) {
        if(shape->value.ShapeType()!=TopAbs_FACE)throw std::invalid_argument("Sweep needs a closed planar profile");
        return TopoDS::Face(shape->value);
    }
    const auto& faces=shape->named_faces.at(slot);
    if(faces.Extent()!=1)throw std::invalid_argument("Sweep face reference is missing or ambiguous");
    return TopoDS::Face(faces.FindKey(1));
}
std::vector<TopoDS_Wire> boundaries(const TopoDS_Face& f) {
    auto outer=BRepTools::OuterWire(f);
    if(outer.IsNull())throw std::invalid_argument("Sweep profile has no outer boundary");
    std::vector<TopoDS_Wire> result{outer};
    for(TopExp_Explorer it(f,TopAbs_WIRE);it.More();it.Next())if(!it.Current().IsSame(outer))result.push_back(TopoDS::Wire(it.Current()));
    return result;
}
TopoDS_Wire path(const PamatShape* const* curves,size_t count,bool reverse,const double* percentages,size_t stations,
    std::vector<TopoDS_Vertex>& locations,double& length,bool& closed,
    const char* const* keys=nullptr,std::vector<std::pair<TopoDS_Edge,std::string>>* parts=nullptr,
    GeomAbs_Shape continuity=GeomAbs_C1) {
    std::vector<TopoDS_Edge> input;
    for(size_t i=0;i<count;++i){
        if(curves[i]->value.ShapeType()!=TopAbs_EDGE)throw std::invalid_argument("Select path edges");
        for(const auto& e:input)if(e.IsSame(curves[i]->value))throw std::invalid_argument("Path contains a duplicate edge");
        input.push_back(TopoDS::Edge(curves[i]->value));
    }
    auto ordered=order_path(input,reverse,&closed,&length);
    BRepBuilderAPI_MakeWire maker;
    double traveled=0.;
    for(const auto& [index,backwards]:ordered) {
        auto original=input[index];if(backwards)original.Reverse();
        BRepAdaptor_Curve adaptor(original);
        double edgeLength=GCPnts_AbscissaPoint::Length(adaptor,tolerance);
        const bool reversed=original.Orientation()==TopAbs_REVERSED;
        const double a=reversed?adaptor.LastParameter():adaptor.FirstParameter();
        const double b=reversed?adaptor.FirstParameter():adaptor.LastParameter();
        std::vector<double> cuts{a};
        // Fit splines contain exact polynomial spans with only geometric tangent
        // continuity. Keep these boundaries: approximating one sweep surface over
        // the entire C0-parametric edge can distort it and make validation explode.
        const int intervals=adaptor.NbIntervals(continuity);
        if(intervals>1){
            NCollection_Array1<double> knots(1,intervals+1);adaptor.Intervals(knots,continuity);
            for(int i=2;i<=intervals;++i)cuts.push_back(knots(i));
        }
        for(size_t i=0;i<stations;++i){double distance=length*percentages[i]/100.-traveled;
            if(distance>tolerance && distance<edgeLength-tolerance){GCPnts_AbscissaPoint p(tolerance,adaptor,reversed?-distance:distance,a);
                if(!p.IsDone())throw std::invalid_argument("Could not locate Sweep section");cuts.push_back(p.Parameter());}}
        cuts.push_back(b);
        std::sort(cuts.begin(),cuts.end());
        cuts.erase(std::unique(cuts.begin(),cuts.end(),[](double x,double y){return std::abs(x-y)<=Precision::PConfusion();}),cuts.end());
        if(reversed)std::reverse(cuts.begin(),cuts.end());
        for(size_t i=1;i<cuts.size();++i){
            TopoDS_Edge edge;
            if(cuts.size()==2)edge=TopoDS::Edge(BRepBuilderAPI_Copy(original,false,false).Shape());
            else {double f,l;auto curve=BRep_Tool::Curve(original,f,l);
                edge=BRepBuilderAPI_MakeEdge(curve,std::min(cuts[i-1],cuts[i]),std::max(cuts[i-1],cuts[i])).Edge();
                if(reversed)edge.Reverse();}
            maker.Add(edge);if(!maker.IsDone())throw std::invalid_argument("Sweep path must be connected");
            if(parts)parts->emplace_back(maker.Edge(),std::string(keys[index])+"/"+std::to_string(cuts.size()-1)+"/"+std::to_string(reversed?cuts.size()-1-i:i-1));
        }
        traveled+=edgeLength;
    }
    auto wire=maker.Wire();wire.Closed(closed);
    TopTools_IndexedMapOfShape vertices;TopExp::MapShapes(wire,TopAbs_VERTEX,vertices);
    for(size_t i=0;i<stations;++i){double distance=length*percentages[i]/100.,pose[6],unused;bool loop;
        sample_path(input,reverse,false,false,&distance,1,pose,&unused,&loop);gp_Pnt point(pose[0],pose[1],pose[2]);
        TopoDS_Vertex v;for(const auto& vertex:vertices)if(BRep_Tool::Pnt(TopoDS::Vertex(vertex)).Distance(point)<=tolerance*2){v=TopoDS::Vertex(vertex);break;}
        if(v.IsNull())throw std::invalid_argument("Could not locate section vertex on Sweep path");locations.push_back(v);
    }
    return wire;
}
bool validate(const TopoDS_Shape& shape,bool allow_intersection=false,
              const std::vector<TopTools_IndexedMapOfShape>* coil_faces=nullptr,bool check_rectangle=false,
              TopTools_IndexedMapOfShape* faulty=nullptr) {
    {
        const SweepPhase phase("brep-validation");
        if(!BRepCheck_Analyzer(shape,true).IsValid())throw std::invalid_argument("Sweep would produce invalid geometry");
    }
    if(coil_faces) {
        const SweepPhase phase("coil-fit");
        bool certified=false;
        try {
            certified=pamat::separated_coil(shape,*coil_faces,check_rectangle);
        } catch(const Standard_Failure&) {
            // A failed spline conversion must use the ordinary checker.
        }
        if(std::getenv("PAMATCAD_SWEEP_PROFILE"))
            std::fprintf(stderr,"PAMATCAD_COIL_CHECK %s\n",certified?"certified":"fallback");
#ifdef PAMATCAD_SWEEP_BENCHMARK
        if(std::getenv("PAMATCAD_COIL_FULL_VALIDATION"))certified=false;
#endif
        if(certified)return true;
    }
    const SweepPhase phase("self-intersection");
    pamat::SweepValidationBudget budget;
    BOPAlgo_ArgumentAnalyzer check;check.SetShape1(shape);
    check.SetRunParallel(shape.ShapeType()==TopAbs_SOLID && pamat::parallel_enabled());
    check.SelfInterMode()=true;check.StopOnFirstFaulty()=true;
    try { check.Perform(); }
    catch(...) { budget.Verify(); throw; }
    budget.Verify();
    for(const auto& fault:check.GetCheckResult())if(fault.GetCheckStatus()!=BOPAlgo_SelfIntersect)
        throw std::runtime_error("Sweep validation could not finish; change the profile or path");
    if(faulty && check.HasFaulty()) {
        for(const auto& issue:check.GetCheckResult()) {
            for(const auto& item:issue.GetFaultyShapes1()) TopExp::MapShapes(item,TopAbs_FACE,*faulty);
            for(const auto& item:issue.GetFaultyShapes2()) TopExp::MapShapes(item,TopAbs_FACE,*faulty);
        }
    }
    if(check.HasFaulty()&&!allow_intersection)throw std::invalid_argument("Sweep would intersect itself; change the profile, path or corner mode");
    return !check.HasFaulty();
}
TopoDS_Solid solid(const TopoDS_Shape& shape) {
    TopTools_IndexedMapOfShape solids;TopExp::MapShapes(shape,TopAbs_SOLID,solids);
    if(solids.Extent()!=1)throw std::invalid_argument("Each Sweep profile must produce one connected solid");
    return TopoDS::Solid(solids.FindKey(1));
}
void add_faces(TopTools_IndexedMapOfShape& output,const TopoDS_Shape& shape){
    TopExp::MapShapes(shape,TopAbs_FACE,output);
}

// The retry can produce a strip of periodic spline faces along a single
// smooth spine. Concatenate their control nets in the path direction.
void join_wall(const PamatShape& result,PamatShape& candidate) {
    const auto& names=result.named_faces;
    if(names[0].Extent()!=1 || names[1].Extent()!=1 || names[2].Extent()<2)return;
    std::vector<Handle(Geom_BSplineSurface)> patches;
    int degree=0;
    for(const auto& f:names[2]){
        const auto& face=TopoDS::Face(f);
        auto s=Handle(Geom_BSplineSurface)::DownCast(BRep_Tool::Surface(face));
        if(s.IsNull() || !s->IsUPeriodic() || s->IsVPeriodic())return;
        // Never replace a trimmed patch by its untrimmed underlying surface.
        double u0,u1,v0,v1;
        BRepTools::UVBounds(face,u0,u1,v0,v1);
        if(std::abs(u0-s->UKnot(1))>Precision::PConfusion() ||
           std::abs(u1-s->UKnot(s->NbUKnots()))>Precision::PConfusion() ||
           std::abs(v0-s->VKnot(1))>Precision::PConfusion() ||
           std::abs(v1-s->VKnot(s->NbVKnots()))>Precision::PConfusion())return;
        if(s->VMultiplicity(1)!=s->VDegree()+1 || s->VMultiplicity(s->NbVKnots())!=s->VDegree()+1)return;
        degree=std::max(degree,s->VDegree());
        patches.push_back(Handle(Geom_BSplineSurface)::DownCast(s->Copy()));
    }
    std::sort(patches.begin(),patches.end(),[](const auto& a,const auto& b){return a->VKnot(1)<b->VKnot(1);});
    const auto& first=patches.front();
    int columns=1,nknots=1;
    for(const auto& s:patches){
        if(s->UDegree()!=first->UDegree() || s->NbUPoles()!=first->NbUPoles() || s->NbUKnots()!=first->NbUKnots())return;
        for(int i=1;i<=s->NbUKnots();++i)
            if(s->UKnot(i)!=first->UKnot(i) || s->UMultiplicity(i)!=first->UMultiplicity(i))return;
        s->IncreaseDegree(s->UDegree(),degree);
        columns+=s->NbVPoles()-1;
        nknots+=s->NbVKnots()-1;
    }
    NCollection_Array2<gp_Pnt> poles(1,first->NbUPoles(),1,columns);
    NCollection_Array2<double> weights(1,first->NbUPoles(),1,columns);
    NCollection_Array1<double> knots(1,nknots);
    NCollection_Array1<int> mult(1,nknots);
    // Share exactly one control column at a joint. Full internal multiplicity
    // retains the one-sided derivatives without smoothing or refitting.
    int col=0,k=0;
    for(size_t index=0;index<patches.size();++index){
        const auto& s=patches[index];
        if(k){
            if(knots(k)!=s->VKnot(1))return;
            // A shared position alone can also describe a crease. Compare
            // one-sided normals around the complete profile before joining.
            const auto& previous=patches[index-1];
            for(int j=1;j<s->NbUKnots();++j){
                const int samples=2*s->UDegree()+1;
                for(int i=0;i<samples;++i){
                    const double u=s->UKnot(j)+(s->UKnot(j+1)-s->UKnot(j))*i/samples;
                    gp_Pnt p;
                    gp_Vec pu,pv,qu,qv;
                    previous->D1(u,knots(k),p,pu,pv);
                    s->D1(u,knots(k),p,qu,qv);
                    if(pu.Crossed(pv).Angle(qu.Crossed(qv))>1e-6)return;
                }
            }
            mult(k)=degree;
            for(int u=1;u<=s->NbUPoles();++u){
                if(poles(u,col).Distance(s->Pole(u,1))>tolerance ||
                    std::abs(weights(u,col)-s->Weight(u,1))>1e-12)return;
            }
        }
        for(int i=k?2:1;i<=s->NbVKnots();++i){
            knots(++k)=s->VKnot(i);
            mult(k)=s->VMultiplicity(i);
        }
        for(int v=col?2:1;v<=s->NbVPoles();++v){
            ++col;
            for(int u=1;u<=s->NbUPoles();++u){
                poles(u,col)=s->Pole(u,v);
                weights(u,col)=s->Weight(u,v);
            }
        }
    }
    const Handle(Geom_BSplineSurface) wall=new Geom_BSplineSurface(poles,weights,first->UKnots(),knots,
        first->UMultiplicities(),mult,first->UDegree(),degree,true,false);
    // OCCT integrates by surface knots in U, and by trimming curve knots in V.
    wall->ExchangeUV();
    const auto side=BRepBuilderAPI_MakeFace(wall,tolerance).Face();
    BRepBuilderAPI_Sewing sewing(tolerance*10);
    sewing.SetMaxTolerance(tolerance*10);
    sewing.Add(side);
    const auto end=BRepBuilderAPI_Copy(names[0](1)).Shape();
    const auto start=BRepBuilderAPI_Copy(names[1](1)).Shape();
    sewing.Add(end);
    sewing.Add(start);
    sewing.Perform();
    if(sewing.NbFreeEdges() || sewing.NbMultipleEdges() || sewing.SewedShape().ShapeType()!=TopAbs_SHELL)
        return;
    auto joined=BRepBuilderAPI_MakeSolid(TopoDS::Shell(sewing.SewedShape())).Solid();
    if(!BRepLib::OrientClosedSolid(joined))return;
    // Retain every generated span as an alias of the joined side.
    for(size_t i=0;i<names.size();++i){
        const auto& original=i==0 ? end : i==1 ? start : side;
        candidate.named_faces.emplace_back().Add(sewing.IsModified(original)?sewing.Modified(original):original);
    }
    candidate.value=joined;
}

// Cleanup is optional. Only publish a replacement after confirming the
// already validated solid's volume, face ancestry and closed topology.
void simplify_sweep(PamatShape& result,bool joinWall) {
    PamatShape candidate;
    if(joinWall)join_wall(result,candidate);
    if(candidate.value.IsNull()){
        ShapeUpgrade_UnifySameDomain unify(result.value,true,true,false);
        unify.SetSafeInputMode(true);
        unify.AllowInternalEdges(false);
        unify.Build();
        if(unify.Shape().IsSame(result.value))return;
        candidate.value=single_solid(unify.Shape(),"Sweep");
        TopTools_IndexedMapOfShape remaining;
        add_faces(remaining,candidate.value);
        for(const auto& group:result.named_faces){
            auto& mapped=candidate.named_faces.emplace_back();
            for(const auto& original:group){
                if(remaining.Contains(original))mapped.Add(original);
                else {
                    bool found=false;
                    for(const auto& f:unify.History()->Modified(original))
                        if(remaining.Contains(f)){mapped.Add(f);found=true;}
                    if(!found)return;
                }
            }
        }
    }
    TopTools_IndexedMapOfShape faces,named;
    add_faces(faces,candidate.value);
    for(const auto& group:candidate.named_faces)for(const auto& f:group){
        if(!faces.Contains(f))return;
        named.Add(f);
    }
    if(named.Extent()!=faces.Extent())return;
    validate(candidate.value);
    double before,after;
    char error[512];
    if(pamat_volume(&result,&before,error,sizeof(error)) || pamat_volume(&candidate,&after,error,sizeof(error))
       || std::abs(before-after)>1e-8*before)return;
    result.value=candidate.value;
    result.named_faces=std::move(candidate.named_faces);
    result.verified_volume=after;
}

void sweep_references(const SweepOptions& o, const TopoDS_Wire& spine, bool closed,
    const PamatShape* const* guides, size_t guide_count, const PamatShape* const* supports,
    const size_t* support_slots, size_t support_count, TopoDS_Wire& guide, TopoDS_Compound& support) {
    if(closed && std::abs(o.end_scale-1.)>1e-10)throw std::invalid_argument("A closed Sweep path requires matching start and end size (100%)");
    if(o.orientation==5){std::vector<TopoDS_Vertex> unused;double size;bool loop;guide=path(guides,guide_count,o.guide_reverse,nullptr,0,unused,size,loop);}
    BRep_Builder builder;builder.MakeCompound(support);
    if(o.orientation==4){
        for(size_t i=0;i<support_count;++i)builder.Add(support,face(supports[i],support_slots[i]));
        for(BRepTools_WireExplorer it(spine);it.More();it.Next()){
            auto edge=it.Current();bool found=false;
            for(TopExp_Explorer fs(support,TopAbs_FACE);fs.More()&&!found;fs.Next()){
                auto f=TopoDS::Face(fs.Current());double a,b;
                if(BRep_Tool::CurveOnSurface(edge,f,a,b).IsNull())ShapeFix_Edge().FixAddPCurve(edge,f,false,tolerance);
                if(BRep_Tool::CurveOnSurface(edge,f,a,b).IsNull())continue;
                BRepLib_CheckCurveOnSurface check(edge,f);check.Perform();
                if(check.IsDone() && check.MaxDistance()<=tolerance*10)found=true;
                else builder.UpdateEdge(edge,occ::handle<Geom2d_Curve>(),f,tolerance);
            }
            if(!found)throw std::invalid_argument("Every Sweep path edge must lie on a selected support face");
        }
    }
}

gp_Trsf section_placement(const SweepOptions& o, const TopoDS_Wire& spine,
    const std::vector<TopoDS_Vertex>& stations, size_t profile_count, size_t i,
    const gp_Pnt& origin, const gp_Dir& normal, const TopoDS_Wire& outer,
    bool align_line = false, double percentage = 0.) {
    gp_Pnt point;gp_Trsf move;
    if(profile_count>1){
        point=BRep_Tool::Pnt(stations[i]);
        // Explicit sections retain their in-plane offset at the requested station.
        move.SetTranslation(gp_Vec(normal)*gp_Vec(origin,point).Dot(gp_Vec(normal)));
    }else point=origin;
    gp_Dir tangent;
    if(align_line || (profile_count==1 && std::abs(o.rotation)>1e-12)){
        // Use the same automatic attachment as OCCT, including profiles at the
        // far end or inside a closed path. Rotation must use that attachment.
        occ::handle<BRepFill_LocationLaw> location=new BRepFill_Edge3DLaw(spine,
            new GeomFill_CurveAndTrihedron(new GeomFill_CorrectedFrenet()));
        double fraction=percentage/100.;
        double start,end;location->CurvilinearBounds(location->NbLaw(),start,end);
        double distance=fraction*end;
        if(profile_count==1) {
            BRepFill_SectionPlacement placement(location,outer);
            distance=std::clamp(placement.AbscissaOnPath(),0.,end);
        }
        int index;double parameter;location->Parameter(distance,index,parameter);
        gp_Mat matrix;gp_Vec position;location->Law(index)->D0(parameter,matrix,position);
        if(profile_count==1) {
            point=gp_Pnt(position.XYZ());
            point.Translate(gp_Vec(normal)*gp_Vec(point,origin).Dot(gp_Vec(normal)));
        }
        if(align_line) tangent=gp_Dir(matrix.Column(3));
    }
    gp_Trsf rotate;rotate.SetRotation(gp_Ax1(point,normal),o.rotation);rotate.Multiply(move);
    if(align_line && !normal.IsParallel(tangent, Precision::Angular())) {
        gp_Trsf correction;
        correction.SetRotation(gp_Ax1(point,normal.Crossed(tangent)),normal.Angle(tangent));
        rotate.PreMultiply(correction);
    }
    return rotate;
}

double build_pipe(BRepOffsetAPI_MakePipeShell& sweep, const SweepOptions& o, int segments,
    const TopoDS_Wire& guide, const TopoDS_Compound& support, double length,
    const std::vector<std::vector<TopoDS_Wire>>& loops, size_t boundary,
    const std::vector<TopoDS_Vertex>& stations, const std::vector<bool>& aligned = {}) {
    const auto correct = [&](size_t i) { return o.correction && (aligned.empty() || !aligned[i]); };
    const auto profile_count = loops.size();
    sweep.SetMaxSegments(segments);
    sweep.SetTolerance(tolerance,tolerance,1e-6);
    switch(o.orientation){
        case 0:sweep.SetMode(false);break;case 1:sweep.SetMode(true);break;
        case 2:sweep.SetMode(gp_Ax2(gp_Pnt(o.frame[0],o.frame[1],o.frame[2]),gp_Dir(o.frame[9],o.frame[10],o.frame[11]),gp_Dir(o.frame[3],o.frame[4],o.frame[5])));break;
        case 3:sweep.SetMode(gp_Dir(o.frame[9],o.frame[10],o.frame[11]));break;
        case 4:if(!sweep.SetMode(support))throw std::invalid_argument("Could not orient Sweep on the support faces");break;
        case 5:sweep.SetMode(guide,o.correspondence!=0,static_cast<BRepFill_TypeOfContact>(o.contact));break;
        case 6:sweep.SetDiscreteMode();break;
        default:throw std::invalid_argument("Unknown Sweep orientation");
    }
    sweep.SetTransitionMode(o.transition==1?BRepBuilderAPI_RightCorner:o.transition==2?BRepBuilderAPI_RoundCorner:BRepBuilderAPI_Transformed);
    if(std::abs(o.end_scale-1.)>1e-12){
        occ::handle<Law_Linear> law=new Law_Linear();law->Set(0.,1.,length,o.end_scale);
        sweep.SetLaw(loops[0][boundary],law,false,correct(0));
    }else if(profile_count==1)sweep.Add(loops[0][boundary],false,correct(0));
    else for(size_t i=0;i<loops.size();++i)sweep.Add(loops[i][boundary],stations[i],false,correct(i));
    try {
        const SweepPhase phase("build");
        sweep.Build();
    }
    catch(const Standard_NoSuchObject&){
        throw std::invalid_argument("Sweep could not build consistent topology; check the profile placement and tight bends");
    }
    if(!sweep.IsDone())throw std::invalid_argument("Sweep failed: incompatible path, section or guide contact");
    const double deviation=sweep.ErrorOnSurface();
    if(!std::isfinite(deviation))throw std::invalid_argument("Sweep approximation exceeds tolerance; change the profile or guide contact");
    return deviation;
}
}

std::vector<TopoDS_Shape> sweep_sheets(
    SweepOptions o, const PamatShape* const* edges, size_t spine_count, size_t guide_count,
    const PamatShape* const* supports, const size_t* slots, size_t support_count,
    const std::vector<TopoDS_Shape>& profiles, const double* percentages, const double* frames) {
    std::vector<TopoDS_Vertex> stations;
    double length;
    bool closed;
    // Keep smooth fit splines intact for sheet validation and draft face identity.
    // The station cuts are still located at exact arc lengths.
    auto spine = path(edges, spine_count, o.reverse, percentages, profiles.size(), stations, length, closed,
                      nullptr, nullptr, GeomAbs_C0);
    std::vector<bool> aligned;
    TopoDS_Wire guide;
    TopoDS_Compound support;
    sweep_references(o, spine, closed, edges + spine_count, guide_count, supports, slots, support_count, guide, support);
    std::vector<std::vector<TopoDS_Wire>> loops;
    for (size_t i = 0; i < profiles.size(); ++i) {
        const auto& profile = profiles[i];
        const auto* f = frames + 9 * i;
        gp_Ax2 plane;
        if (gp_Vec(f[6], f[7], f[8]).SquareMagnitude() > 0.) {
            plane = gp_Ax2(gp_Pnt(f[0], f[1], f[2]), gp_Dir(f[6], f[7], f[8]), gp_Dir(f[3], f[4], f[5]));
        } else {
            BRepBuilderAPI_FindPlane found(profile, tolerance);
            if (found.Found()) plane = found.Plane()->Pln().Position().Ax2();
            else {
                // A line has no unique plane. Rotate it around the directed path tangent.
                BRepTools_WireExplorer it(spine);
                BRepAdaptor_Curve c(it.Current());
                gp_Pnt origin;
                gp_Vec tangent;
                const bool reverse = it.Current().Orientation() == TopAbs_REVERSED;
                c.D1(reverse ? c.LastParameter() : c.FirstParameter(), origin, tangent);
                if (reverse) tangent.Reverse();
                BRepTools_WireExplorer start(TopoDS::Wire(profile));
                plane = gp_Ax2(BRep_Tool::Pnt(start.CurrentVertex()), gp_Dir(tangent));
            }
        }
        if (!i && o.orientation == 2 && !o.frame[9] && !o.frame[10] && !o.frame[11]) {
            plane.Location().Coord(o.frame[0], o.frame[1], o.frame[2]);
            plane.XDirection().Coord(o.frame[3], o.frame[4], o.frame[5]);
            plane.Direction().Coord(o.frame[9], o.frame[10], o.frame[11]);
        }
        auto wires = profile.ShapeType() == TopAbs_FACE ? boundaries(TopoDS::Face(profile))
            : std::vector<TopoDS_Wire>{TopoDS::Wire(profile)};
        if (i && (wires.size() != loops.front().size() ||
                  BRep_Tool::IsClosed(wires.front()) != BRep_Tool::IsClosed(loops.front().front())))
            throw std::invalid_argument("Sweep sections must match in closure and number of holes");
        if (o.contact == 2 && wires.size() != 1)
            throw std::invalid_argument("Guide contact on border requires one boundary");
        // OCCT correction needs a unique profile plane. A collinear chain has
        // none, so align it explicitly using its sketch plane and path frame.
        const bool line = profile.ShapeType() == TopAbs_WIRE && !BRepBuilderAPI_FindPlane(profile, tolerance).Found();
        aligned.push_back(line);
        const auto transform = section_placement(o, spine, stations, profiles.size(), i,
            plane.Location(), plane.Direction(), wires.front(), line && o.correction, percentages[i]);
        for (auto& wire : wires)
            wire = TopoDS::Wire(BRepBuilderAPI_Transform(wire, transform, true).Shape());
        loops.push_back(std::move(wires));
    }
    std::vector<TopoDS_Shape> sheets;
    for (size_t boundary = 0; boundary < loops.front().size(); ++boundary) {
        BRepOffsetAPI_MakePipeShell sweep(spine);
        build_pipe(sweep, o, 100, guide, support, length, loops, boundary, stations, aligned);
        sheets.push_back(sweep.Shape());
    }
    return sheets;
}
extern "C" int pamat_sweep(const PamatShape* const* profiles,const size_t* slots,const double* percentages,size_t profile_count,
    const PamatShape* const* curves,const char* const* curve_keys,size_t curve_count,const PamatShape* const* guides,size_t guide_count,
    const PamatShape* const* supports,const size_t* support_slots,size_t support_count,const SweepOptions* options,
    bool draft,void* context,void (*fault)(void*,size_t),
    PamatShape** output,char* error,size_t error_size) {
    if(output)*output=nullptr;
    const auto build=[&](int segments){
        if(!profile_count)throw std::invalid_argument("Select a Sweep profile");
        const auto& o=*options;
        std::vector<TopoDS_Vertex> stations;double length;bool closed;
        std::vector<std::pair<TopoDS_Edge,std::string>> spine_parts;
        // On retry separate curvature breaks too. A C1 intersection spline
        // can have abrupt changes in the derivative of the moving frame.
        const auto continuity=segments==100 ? GeomAbs_C1 : GeomAbs_C2;
        auto spine=path(curves,curve_count,o.reverse,percentages,profile_count,stations,length,closed,curve_keys,&spine_parts,continuity);
        TopoDS_Wire guide;
        TopoDS_Compound support;
        sweep_references(o, spine, closed, guides, guide_count, supports, support_slots, support_count, guide, support);
        std::vector<std::vector<TopoDS_Wire>> loops;
        std::vector<TopoDS_Edge> original_edges;
        for(size_t i=0;i<profile_count;++i){
            auto f=face(profiles[i],slots[i]);BRepAdaptor_Surface surface(f);
            if(surface.GetType()!=GeomAbs_Plane)throw std::invalid_argument("Sweep sections must be planar");
            validate(f);
            auto plane=surface.Plane();auto origin=plane.Location();auto normal=plane.Axis().Direction();
            const auto rotate = section_placement(o, spine, stations, profile_count, i, origin, normal, BRepTools::OuterWire(f));
            BRepBuilderAPI_Transform transform(f,rotate,true);f=TopoDS::Face(transform.Shape());
            loops.push_back(boundaries(f));
            if(i && loops[i].size()!=loops[0].size())throw std::invalid_argument("Sweep sections must have the same number of holes");
            if(i==0){TopTools_IndexedMapOfShape edges;TopExp::MapShapes(f,TopAbs_EDGE,edges);for(const auto& e:edges)original_edges.push_back(TopoDS::Edge(e));}
        }
        if(o.contact==2 && loops[0].size()!=1)throw std::invalid_argument("Guide contact on border requires a profile without holes");
        if(!draft && profile_count==1 && o.correction && (o.orientation==0 || o.orientation==1)){
            // A circular section whose centre passes the centre of a circular
            // bend travels backwards there. OCCT can accept its folded surfaces
            // as a BRep, and winding-based cleanup can even remove swept material.
            // Check the transported centre, not the profile radius: a large
            // circle centred on the spine can still have a valid trimmed sweep.
            for(const auto& boundary:loops[0]){
                TopTools_IndexedMapOfShape edges;TopExp::MapShapes(boundary,TopAbs_EDGE,edges);
                if(edges.Extent()!=1)continue;
                BRepAdaptor_Curve section(TopoDS::Edge(edges(1)));
                if(section.GetType()!=GeomAbs_Circle)continue;
                occ::handle<GeomFill_TrihedronLaw> trihedron;
                if(o.orientation==0)trihedron=new GeomFill_CorrectedFrenet();else trihedron=new GeomFill_Frenet();
                occ::handle<BRepFill_LocationLaw> location=new BRepFill_Edge3DLaw(spine,new GeomFill_CurveAndTrihedron(trihedron));
                if(o.transition==0)location->TransformInG0Law();else location->TransformInCompatibleLaw(1e-2);
                BRepFill_SectionPlacement placement(location,boundary,false,true);
                const auto center=section.Circle().Location().Transformed(placement.Transformation());
                for(int i=1;i<=location->NbLaw();++i){
                    const auto& law=location->Law(i);const auto& curve=law->GetCurve();
                    if(curve->GetType()!=GeomAbs_Circle)continue;
                    const auto arc=curve->Circle();double start,end;location->CurvilinearBounds(i,start,end);
                    // The Frenet-frame radial offset is constant on a circle.
                    // Linear section scaling attains its extrema at the ends.
                    for(int endpoint=0;endpoint<2;++endpoint){
                        const double t=endpoint?curve->LastParameter():curve->FirstParameter();
                        const double scale=1.+(o.end_scale-1.)*(endpoint?end:start)/length;
                        gp_Mat matrix;gp_Vec position;law->D0(t,matrix,position);
                        const auto transported=gp_Pnt(matrix*(center.XYZ()*scale)+position.XYZ());
                        const gp_Vec outward(arc.Location(),curve->Value(t));
                        const double effective_radius=gp_Vec(arc.Location(),transported).Dot(outward)/arc.Radius();
                        if(effective_radius<=tolerance)
                            throw std::invalid_argument("Sweep section folds back through a bend; move the profile toward the path or increase the bend radius");
                    }
                }
            }
        }
        auto result=std::make_unique<PamatShape>();result->named_faces.resize(2+original_edges.size());
        bool trimmed=false;
        for(size_t boundary=0;boundary<loops[0].size();++boundary){
            BRepOffsetAPI_MakePipeShell sweep(spine);
            const auto deviation = build_pipe(sweep, o, segments, guide, support, length, loops, boundary, stations);
            if(deviation>tolerance*10)return false;
            if(!sweep.MakeSolid())throw std::invalid_argument("Sweep sections did not enclose a solid");
            auto swept=solid(sweep.Shape());BRepLib::OrientClosedSolid(swept);
            std::vector<TopTools_IndexedMapOfShape> names(result->named_faces.size());
            if(boundary==0 && !closed){add_faces(names[0],sweep.LastShape());add_faces(names[1],sweep.FirstShape());}
            TopTools_IndexedMapOfShape loop_edges;TopExp::MapShapes(loops[0][boundary],TopAbs_EDGE,loop_edges);
            for(size_t i=0;i<original_edges.size();++i)if(loop_edges.Contains(original_edges[i])){
                for(const auto& generated:sweep.Generated(original_edges[i]))add_faces(names[2+i],generated);
            }
            // Reuse generated-part identities to distinguish faces from the same
            // profile edge on different path edges/spans. Kernel enumeration and
            // the selected traversal direction are not persistent identities.
            for(const auto& [edge,key]:spine_parts){
                TopTools_IndexedMapOfShape on_path;
                for(const auto& generated:sweep.Generated(edge))add_faces(on_path,generated);
                for(size_t i=0;i<original_edges.size();++i){
                    if(names[2+i].Extent()<=1)continue;
                    TopTools_IndexedMapOfShape part;
                    for(const auto& f:names[2+i])if(on_path.Contains(f))part.Add(f);
                    if(part.IsEmpty())continue;
                    result->generated_parts.emplace(names.size(),std::make_pair(2+i,"sweep/"+key));
                    names.push_back(std::move(part));
                }
            }
            const bool coil=o.separated_coil && profile_count==1 && loops[0].size()==1 && !closed;
            TopTools_IndexedMapOfShape faulty;
            if(!draft && !validate(swept,true,coil?&names:nullptr,o.separated_coil==2,
                                   loops[0].size()==1 && !coil ? &faulty : nullptr)){
                // The raw tool has the same face order as the draft. Cleanup may
                // still succeed, in which case the caller discards these indices.
                if(!faulty.IsEmpty()){
                    TopTools_IndexedMapOfShape faces;
                    TopExp::MapShapes(swept,TopAbs_FACE,faces);
                    for(int i=1;i<=faces.Extent();++i)
                        if(faulty.Contains(faces(i)))fault(context,i-1);
                }
                trimmed=true;
                const SweepPhase cleanup("overlap-cleanup");
                pamat::SweepValidationBudget budget;
                BOPAlgo_MakerVolume volumes;volumes.SetIntersect(true);volumes.SetNonDestructive(true);volumes.SetAvoidInternalShapes(true);
                for(TopExp_Explorer it(swept,TopAbs_FACE);it.More();it.Next())volumes.AddArgument(it.Current());
                {
                    const SweepPhase phase("overlap-partition");
                    volumes.Perform();
                    budget.Verify();
                }
                if(volumes.HasErrors())throw std::invalid_argument("Sweep could not resolve overlapping faces");
                const auto remap=[&](auto& operation){
                    TopTools_IndexedMapOfShape remaining;add_faces(remaining,operation.Shape());
                    for(auto& group:names){
                        TopTools_IndexedMapOfShape mapped;
                        for(const auto& old:group){
                            if(remaining.Contains(old))mapped.Add(old);
                            for(const auto& f:operation.Modified(old))if(remaining.Contains(f))mapped.Add(f);
                            for(const auto& f:operation.Generated(old))if(remaining.Contains(f))mapped.Add(f);
                        }
                        group=std::move(mapped);
                    }
                };
                // Resolve the oriented cells by winding number. Across each
                // source face the interior count increases by one. This excludes
                // exterior shells and negative folds without discarding material
                // according to fragment size or kernel enumeration.
                TopTools_IndexedMapOfShape cells,split_faces;
                TopExp::MapShapes(volumes.Shape(),TopAbs_SOLID,cells);add_faces(split_faces,volumes.Shape());
                std::map<int,int> weights;
                for(TopExp_Explorer it(swept,TopAbs_FACE);it.More();it.Next()){
                    const auto& original=it.Current();const auto& images=volumes.Modified(original);
                    if(images.IsEmpty())weights[split_faces.FindIndex(original)]+=original.Orientation()==TopAbs_FORWARD?1:-1;
                    else for(const auto& f:images)weights[split_faces.FindIndex(f)]+=f.Orientation()==TopAbs_FORWARD?1:-1;
                }
                const int unknown=std::numeric_limits<int>::max();
                std::vector<int> winding(cells.Extent()+1,unknown);winding[0]=0;
                std::map<int,std::map<int,int>> neighbors;
                for(int i=1;i<=cells.Extent();++i){
                    GProp_GProps properties;BRepGProp::VolumeProperties(cells(i),properties);
                    if(properties.Mass()<=0.)winding[i]=0; // inverted exterior shell
                    for(TopExp_Explorer it(cells(i),TopAbs_FACE);it.More();it.Next())
                        neighbors[split_faces.FindIndex(it.Current())][i]+=it.Current().Orientation()==TopAbs_FORWARD?1:-1;
                }
                for(auto& [face,owners]:neighbors){
                    if(!weights.count(face))throw std::invalid_argument("Sweep overlap cleanup lost oriented face history");
                    if(owners.size()==1)owners[0]=-owners.begin()->second;
                    if(owners.size()!=2)throw std::invalid_argument("Sweep overlap cleanup could not classify material");
                }
                bool changed=true;
                while(changed){
                    changed=false;
                    for(const auto& [face,owners]:neighbors){
                        const auto a=owners.begin(),b=std::next(a);
                        auto& left=winding[a->first];auto& right=winding[b->first];
                        const int delta=weights[face]*a->second;
                        if(left==unknown&&right!=unknown){left=right+delta;changed=true;}
                        else if(right==unknown&&left!=unknown){right=left-delta;changed=true;}
                        else if(left!=unknown&&right!=unknown&&left!=right+delta)
                            throw std::invalid_argument("Sweep overlap cleanup could not classify material consistently");
                    }
                }
                BRep_Builder builder;TopoDS_Compound material;builder.MakeCompound(material);
                for(int i=1;i<=cells.Extent();++i){
                    if(winding[i]==unknown)throw std::invalid_argument("Sweep overlap cleanup could not classify an enclosed cell");
                    if(winding[i]>0)builder.Add(material,cells(i));
                }
                remap(volumes);
                const auto heal=[&](const TopoDS_Shape& input){
                    ShapeFix_Shape repair(input);repair.SetPrecision(tolerance);repair.SetMaxTolerance(tolerance*10);repair.Perform();
                    TopTools_IndexedMapOfShape remaining;add_faces(remaining,repair.Shape());
                    for(auto& group:names){
                        TopTools_IndexedMapOfShape mapped;
                        for(const auto& old:group){
                            TopTools_IndexedMapOfShape descendants;add_faces(descendants,repair.Context()->Apply(old));
                            for(const auto& f:descendants)if(remaining.Contains(f))mapped.Add(f);
                        }
                        group=std::move(mapped);
                    }
                    return repair.Shape();
                };
                auto healed=heal(material);cells.Clear();TopExp::MapShapes(healed,TopAbs_SOLID,cells);
                if(cells.IsEmpty())throw std::invalid_argument("Sweep overlap cleanup did not enclose a solid");
                TopoDS_Shape merged=cells.FindKey(1);
                if(cells.Extent()>1){
                    BRepAlgoAPI_Fuse fuse;TopTools_ListOfShape arguments,tools;arguments.Append(merged);
                    for(int i=2;i<=cells.Extent();++i)tools.Append(cells.FindKey(i));
                    // These are cells of one completed partition, healed with
                    // one shared context. Their common faces already coincide;
                    // do not recompute the face/face intersection curves.
                    fuse.SetArguments(arguments);fuse.SetTools(tools);fuse.SetNonDestructive(true);
                    fuse.SetGlue(BOPAlgo_GlueFull);fuse.Build();
                    if(!fuse.IsDone())throw std::invalid_argument("Sweep could not merge overlapping volumes");
                    fuse.SimplifyResult();remap(fuse);merged=fuse.Shape();
                }
                swept=solid(heal(merged));BRepLib::OrientClosedSolid(swept);validate(swept);
                TopTools_IndexedMapOfShape remaining;add_faces(remaining,swept);
                TopTools_IndexedMapOfShape named;for(const auto& group:names)for(const auto& f:group)named.Add(f);
                if(named.Extent()!=remaining.Extent())throw std::invalid_argument("Sweep overlap cleanup lost face references");
                // Like trimmed taper faces, split Sweep patches are identified
                // by their parameter order on the generating surface.
                const auto parts=result->generated_parts;
                for(const auto& [slot,origin]:parts){
                    if(slot>=names.size()||names[slot].Extent()<=1)continue;
                    std::vector<std::pair<std::array<double,4>,TopoDS_Shape>> ordered;
                    for(const auto& f:names[slot]){
                        std::array<double,4> bounds;
                        BRepTools::UVBounds(TopoDS::Face(f),bounds[0],bounds[2],bounds[1],bounds[3]);
                        ordered.emplace_back(bounds,f);
                    }
                    std::sort(ordered.begin(),ordered.end(),[](const auto& a,const auto& b){return a.first<b.first;});
                    for(size_t i=0;i<ordered.size();++i){
                        if(i&&std::equal(ordered[i].first.begin(),ordered[i].first.end(),ordered[i-1].first.begin(),
                            [](double a,double b){return std::abs(a-b)<=Precision::PConfusion();}))
                            throw std::invalid_argument("Sweep overlap cleanup has indistinguishable surface partitions");
                        result->generated_parts.emplace(names.size(),std::make_pair(origin.first,
                            origin.second+"/patch/"+std::to_string(i)+"/"+std::to_string(ordered.size())));
                        names.emplace_back().Add(ordered[i].second);
                    }
                }
            }
            // The final (possibly repaired) solid already passed validate().
            if(!draft){
                const SweepPhase phase("volume");
                positive_volume(swept);
            }
            if(boundary==0){result->value=swept;result->named_faces=std::move(names);}
            else {
                BRepAlgoAPI_Cut cut(result->value,swept);cut.Build();if(!cut.IsDone())throw std::invalid_argument("Could not retain Sweep profile holes");
                auto next=solid(cut.Shape());
                TopTools_IndexedMapOfShape remaining;TopExp::MapShapes(next,TopAbs_FACE,remaining);
                result->named_faces.resize(names.size());
                for(size_t i=0;i<names.size();++i){
                    if(i<result->named_faces.size())for(const auto& old:result->named_faces[i])names[i].Add(old);
                    TopTools_IndexedMapOfShape mapped;
                    for(const auto& old:names[i]){if(remaining.Contains(old))mapped.Add(old);
                        for(const auto& f:cut.Modified(old))if(remaining.Contains(f))mapped.Add(f);}
                    result->named_faces[i]=std::move(mapped);
                }
                result->value=next;
            }
        }
        if(draft){
            // Faults refer to raw face order, independent of cap and side slots.
            result->named_faces.clear();
            result->generated_parts.clear();
            result->index_faces();
            *output=result.release();
            return true;
        }
        if(loops[0].size()>1){validate(result->value);positive_volume(result->value);}
        try {
            const bool joinWall=segments>100 && !trimmed && original_edges.size()==1 && curve_count==1 && !closed &&
                profile_count==1 && o.orientation<=1 && o.correction &&
                BRepAdaptor_Curve(TopoDS::Edge(curves[0]->value)).NbIntervals(GeomAbs_C1)==1 &&
                result->named_faces[2].Extent()==static_cast<int>(spine_parts.size());
            simplify_sweep(*result,joinWall);
        } catch(const Standard_Failure&) { /* OCCT could not simplify this shape. */ }
          catch(const std::invalid_argument&) { /* Keep the original validated solid. */ }
          catch(const std::runtime_error&) { /* Candidate validation could not finish. */ }
        result->index_faces();*output=result.release();
        return true;
    };
    return checked([&]{
        // Rebuild all profile loops together so their path spans and face
        // identities agree. Only a finite surface fit error triggers a retry.
        for(int segments : {100,200,400,800})if(build(segments))return;
        throw std::invalid_argument("Sweep approximation exceeds tolerance; change the profile or guide contact");
    },error,error_size);
}
