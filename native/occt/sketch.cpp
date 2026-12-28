#include "bridge_internal.hxx"
#include <BOPAlgo_Builder.hxx>
#include <BOPAlgo_BuilderFace.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp.hxx>
#include <BRepBndLib.hxx>
#include <Bnd_Box.hxx>
#include <BRepLib.hxx>
#include <BRep_Tool.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <Geom_BSplineCurve.hxx>
#include <GeomAPI_Interpolate.hxx>
#include <GeomAPI_ProjectPointOnCurve.hxx>
#include <Geom2dAPI_InterCurveCurve.hxx>
#include <Geom2dAdaptor_Curve.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GProp_GProps.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Wire.hxx>
#include <TColgp_HArray1OfPnt.hxx>
#include <gp_Circ.hxx>
#include <gp_Elips.hxx>
#include <gp_Pln.hxx>
#include <map>
#include <memory>
#include <cmath>
#include <chrono>
#include <cstdlib>
#include <limits>
#ifndef __EMSCRIPTEN__
#include <OSD_Parallel.hxx>
#endif

struct PamatSketchCurve { int32_t kind; size_t start, count; };
struct PamatRegionGroup {
    const PamatSketchCurve* curves;
    size_t count;
    const double* data;
    void* context;
};
using RegionSink = void (*)(void*, PamatShape*, const size_t*, const size_t*, const size_t*, const size_t*, const int32_t*, size_t);
namespace {
struct BuiltRegion {
    std::unique_ptr<PamatShape> shape;
    std::vector<size_t> sources, fragments, segments, totals;
    std::vector<int32_t> orientations;

    void publish(RegionSink sink, void* context) {
        sink(context, shape.release(), sources.data(), fragments.data(), segments.data(),
             totals.data(), orientations.data(), sources.size());
    }
};

struct SketchTiming {
    using Clock = std::chrono::steady_clock;
    const char* operation;
    size_t curves;
#ifndef __EMSCRIPTEN__
    bool enabled = std::getenv("PAMATCAD_GEOMETRY_PROFILE") != nullptr;
#else
    bool enabled = false;
#endif
    Clock::time_point started;
    SketchTiming(const char* name, size_t count): operation(name), curves(count) {
        if(enabled) started = Clock::now();
    }
    void mark(const char* stage) {
        if(!enabled) return;
        const auto now = Clock::now();
        const double ms = std::chrono::duration<double, std::milli>(now-started).count();
        std::fprintf(stderr,"{\"event\":\"sketch.geometry\",\"operation\":\"%s\",\"stage\":\"%s\",\"curves\":%zu,\"ms\":%.6f}\n",operation,stage,curves,ms);
        started=now;
    }
};
std::vector<double> sample_wire(const TopoDS_Wire& wire,const TopoDS_Face& face) {
    std::vector<double> points;
    for (BRepTools_WireExplorer it(wire,face);it.More();it.Next()) {
        BRepAdaptor_Curve curve(it.Current());
        GCPnts_QuasiUniformDeflection sample(curve,0.02);
        const bool reversed=it.Current().Orientation()==TopAbs_REVERSED;
        const int count=sample.IsDone()?sample.NbPoints():2;
        for(int i=0;i<count-1;++i){
            const int index=reversed?count-i:i+1;
            const auto p=sample.IsDone()?sample.Value(index):curve.Value(reversed?curve.LastParameter():curve.FirstParameter());
            points.insert(points.end(),{p.X(),p.Y(),p.Z()});
        }
    }
    return points;
}
}
static std::vector<TopoDS_Edge> make_sketch_edges(const double* frame,const PamatSketchCurve* curves,size_t count,const double* data){
        const gp_Pnt origin(frame[0],frame[1],frame[2]);
        const gp_Vec u(frame[3],frame[4],frame[5]),v(frame[6],frame[7],frame[8]);
        const gp_Dir normal(frame[9],frame[10],frame[11]);
        const auto point=[&](double x,double y){return origin.Translated(u*x+v*y);};
        const auto axes=[&](double x,double y,double angle=0.){return gp_Ax2(point(x,y),normal,gp_Dir(u*std::cos(angle)+v*std::sin(angle)));};
        auto plane=BRepBuilderAPI_MakeFace(gp_Pln(gp_Ax3(origin,normal,gp_Dir(u)))).Face();
        std::vector<TopoDS_Edge> original;
        for(size_t i=0;i<count;++i){
            const auto& descriptor=curves[i];const double* p=data+descriptor.start;TopoDS_Edge edge;
            switch(descriptor.kind){
            case 0:edge=BRepBuilderAPI_MakeEdge(point(p[0],p[1]),point(p[2],p[3])).Edge();break;
            case 1:edge=BRepBuilderAPI_MakeEdge(gp_Circ(axes(p[0],p[1]),p[2])).Edge();break;
            case 2:{auto circle=gp_Circ(axes(p[0],p[1]),p[2]);edge=BRepBuilderAPI_MakeEdge(circle,std::min(p[3],p[4]),std::max(p[3],p[4])).Edge();if(p[4]<p[3])edge.Reverse();break;}
            case 3:{double major=p[2],minor=p[3],angle=p[4];if(minor>major){std::swap(major,minor);angle+=std::acos(-1.)/2.;}edge=BRepBuilderAPI_MakeEdge(gp_Elips(axes(p[0],p[1],angle),major,minor)).Edge();break;}
            case 4:{
                const int degree=static_cast<int>(p[0]),n=static_cast<int>(p[1]);const bool closed=p[2]!=0.,fit=p[3]!=0.;
                TColgp_Array1OfPnt poles(1,n);for(int j=0;j<n;++j)poles(j+1)=point(p[4+2*j],p[5+2*j]);
                Handle(Geom_BSplineCurve) spline;
                if(fit){const int fit_count=closed&&poles(1).Distance(poles(n))<1e-7?n-1:n;Handle(TColgp_HArray1OfPnt) positions=new TColgp_HArray1OfPnt(1,fit_count);for(int k=1;k<=fit_count;++k)positions->SetValue(k,poles(k));GeomAPI_Interpolate interpolation(positions,closed,1e-7);interpolation.Perform();if(!interpolation.IsDone())throw std::runtime_error("Could not interpolate sketch spline");spline=interpolation.Curve();}
                else{
                    std::map<double,int> distinct;const double* knots=p+4+2*n;for(int j=0;j<n+degree+1;++j)distinct[knots[j]]++;
                    NCollection_Array1<double> knot_values(1,distinct.size());NCollection_Array1<int> multiplicities(1,distinct.size());int j=1;
                    for(const auto& [value,multiplicity]:distinct){knot_values(j)=value;multiplicities(j++)=multiplicity;}
                    NCollection_Array1<double> weights(1,n);const double* weight_values=knots+n+degree+1;for(int i=0;i<n;++i)weights(i+1)=weight_values[i];
                    spline=new Geom_BSplineCurve(poles,weights,knot_values,multiplicities,degree,false);
                    if(closed&&!spline->IsClosed())throw std::runtime_error("Closed control spline endpoints must coincide");
                }
                edge=BRepBuilderAPI_MakeEdge(spline).Edge();break;
            }
            default:throw std::runtime_error("Unsupported sketch curve");
            }
            BRepLib::BuildPCurveForEdgeOnPlane(edge,plane);
            original.push_back(edge);
        }
        return original;
}
// Merge aggregate bounds to a fixed point: a closed boundary's box must
// retain enclosed contours even when their individual edge boxes do not touch.
static std::vector<std::vector<size_t>> sketch_groups(const std::vector<TopoDS_Edge>& edges) {
    struct Group { Bnd_Box bounds; std::vector<size_t> sources; };
    std::vector<Group> groups;
    for(size_t i=0;i<edges.size();++i){
        Group next;BRepAdaptor_Curve curve(edges[i]);
        if(curve.GetType()==GeomAbs_BSplineCurve){
            // Positive-weight B-splines stay inside their control hull. This is
            // conservative for grouping and avoids numerical extrema searches.
            const auto spline=curve.BSpline();for(int j=1;j<=spline->NbPoles();++j)next.bounds.Add(spline->Pole(j));
            next.bounds.Enlarge(BRep_Tool::Tolerance(edges[i]));
        }else BRepBndLib::AddOptimal(edges[i],next.bounds,false,true);
        next.bounds.Enlarge(1e-7);next.sources.push_back(i);
        if(next.bounds.IsVoid()||next.bounds.IsWhole()){
            std::vector<size_t> all;for(size_t j=0;j<edges.size();++j)all.push_back(j);return {all};
        }
        for(size_t j=0;j<groups.size();){
            if(next.bounds.IsOut(groups[j].bounds)){++j;continue;}
            next.bounds.Add(groups[j].bounds);next.sources.insert(next.sources.end(),groups[j].sources.begin(),groups[j].sources.end());
            groups.erase(groups.begin()+j);j=0;
        }
        groups.push_back(std::move(next));
    }
    std::vector<std::vector<size_t>> result;
    for(auto& group:groups){std::sort(group.sources.begin(),group.sources.end());result.push_back(std::move(group.sources));}
    std::sort(result.begin(),result.end(),[](const auto& a,const auto& b){return a.front()<b.front();});
    return result;
}
template<class Emit>
static void build_sketch_regions(const double* frame,const std::vector<TopoDS_Edge>& original,Emit emit) {
    const size_t count=original.size();if(!count)return;
    SketchTiming timing("regions",count);
    auto plane=BRepBuilderAPI_MakeFace(gp_Pln(gp_Ax3(gp_Pnt(frame[0],frame[1],frame[2]),gp_Dir(frame[9],frame[10],frame[11]),gp_Dir(frame[3],frame[4],frame[5])))).Face();
    // Boolean intersection compares separate edges, not two parameters of one
    // edge. Cut self-crossing splines first without changing sketch entities.
    std::vector<TopoDS_Edge> pieces;
    std::vector<size_t> piece_sources,piece_fragments;
    NCollection_List<TopoDS_Shape> arguments;
    for(size_t source=0;source<count;++source){
        const auto& edge=original[source];
        double first,last;auto curve=BRep_Tool::Curve(edge,first,last);
        std::vector<double> cuts{first,last};
        if(BRepAdaptor_Curve(edge).GetType()==GeomAbs_BSplineCurve){
            double from,to;auto curve2d=BRep_Tool::CurveOnSurface(edge,plane,from,to);
            if(curve2d.IsNull())throw std::runtime_error("Could not intersect sketch spline");
            Handle(Geom2d_Curve) trimmed=new Geom2d_TrimmedCurve(curve2d,first,last);
            Geom2dAdaptor_Curve adaptor(trimmed);
            NCollection_Array1<double> intervals(1,adaptor.NbIntervals(GeomAbs_C1)+1);
            adaptor.Intervals(intervals,GeomAbs_C1);
            std::vector<Handle(Geom2d_Curve)> spans;
            const auto collect=[&](const Geom2dAPI_InterCurveCurve& crossing){
                if(!crossing.Intersector().IsDone())throw std::runtime_error("Could not intersect sketch spline");
                for(int i=1;i<=crossing.NbPoints();++i){
                    const auto& point=crossing.Intersector().Point(i);
                    const double a=point.ParamOnFirst(),b=point.ParamOnSecond();
                    if(std::abs(a-b)<=Precision::PConfusion())continue;
                    for(double at:{a,b})if(at>first+Precision::PConfusion()&&at<last-Precision::PConfusion())cuts.push_back(at);
                }
            };
            // Intersect continuous spans separately: the self-intersector can
            // miss crossings across sharp knots in a piecewise spline.
            for(int i=1;i<intervals.Upper();++i){
                Handle(Geom2d_Curve) span=new Geom2d_TrimmedCurve(curve2d,intervals(i),intervals(i+1));
                collect(Geom2dAPI_InterCurveCurve(span,1e-7));
                for(const auto& previous:spans)collect(Geom2dAPI_InterCurveCurve(span,previous,1e-7));
                spans.push_back(span);
            }
            // Keep corners explicit in the resulting faces too, so integration
            // of low-degree spline boundaries does not straddle a sharp knot.
            if(cuts.size()>2)for(int i=2;i<intervals.Upper();++i)cuts.push_back(intervals(i));
        }
        std::sort(cuts.begin(),cuts.end());
        cuts.erase(std::unique(cuts.begin(),cuts.end(),[](double a,double b){return std::abs(a-b)<=Precision::PConfusion();}),cuts.end());
        for(size_t i=1;i<cuts.size();++i){
            auto piece=edge;
            if(cuts.size()>2){
                piece=BRepBuilderAPI_MakeEdge(curve,cuts[i-1],cuts[i]).Edge();
                piece.Orientation(edge.Orientation());
            }
            pieces.push_back(piece);arguments.Append(piece);piece_sources.push_back(source);
            // Parameter order is invariant under affine edits; retain legacy
            // signatures for curves that did not need self-intersection cuts.
            piece_fragments.push_back(cuts.size()>2?i:0);
        }
    }
    BOPAlgo_Builder split;
    split.SetArguments(arguments);split.SetFuzzyValue(1e-7);split.SetNonDestructive(true);
    TopTools_IndexedMapOfShape edges;
    if(pieces.size()>1){split.Perform();if(split.HasErrors())throw std::runtime_error("Could not intersect sketch curves");TopExp::MapShapes(split.Shape(),TopAbs_EDGE,edges);}
    else edges.Add(pieces[0]);
    timing.mark("intersect");
    std::vector<size_t> sources(edges.Extent(),static_cast<size_t>(-1));
    std::vector<size_t> fragments(edges.Extent(),0),segments(edges.Extent(),0);
    for(size_t i=0;i<pieces.size();++i){
        std::vector<int> descendants;
        const auto collect=[&](const TopoDS_Shape& e){int index=edges.FindIndex(e);if(index&&sources[index-1]==static_cast<size_t>(-1))descendants.push_back(index);};
        collect(pieces[i]);if(pieces.size()>1)for(const auto& e:split.Modified(pieces[i]))collect(e);
        std::sort(descendants.begin(),descendants.end());
        descendants.erase(std::unique(descendants.begin(),descendants.end()),descendants.end());
        // Boolean splits retain the source curve's parameterization. Its ordered
        // intervals distinguish regions bounded by different arcs of the same curves.
        const auto range=[&](int index){double first,last;BRep_Tool::Curve(TopoDS::Edge(edges(index)),first,last);return std::make_pair(first,last);};
        std::sort(descendants.begin(),descendants.end(),[&](int a,int b){return range(a)<range(b);});
        for(size_t j=0;j<descendants.size();++j){const auto index=descendants[j]-1;sources[index]=piece_sources[i];fragments[index]=piece_fragments[i];segments[index]=j+1;}
    }
    std::vector<size_t> source_counts(original.size(),0);
    for(auto source:sources) if(source<original.size()) ++source_counts[source];
    NCollection_List<TopoDS_Shape> oriented;
    for(const auto& item:edges){auto edge=TopoDS::Edge(item);BRepLib::BuildPCurveForEdgeOnPlane(edge,plane);oriented.Append(edge.Oriented(TopAbs_FORWARD));oriented.Append(edge.Oriented(TopAbs_REVERSED));}
    BOPAlgo_BuilderFace builder;builder.SetFace(plane);builder.SetShapes(oriented);builder.SetAvoidInternalShapes(true);builder.Perform();
    if(builder.HasErrors())throw std::runtime_error("Could not build sketch regions");
    timing.mark("faces");
    for(const auto& item:builder.Areas()){
        auto face=TopoDS::Face(item);auto outer=BRepTools::OuterWire(face);if(outer.IsNull())continue;
        GProp_GProps properties;BRepGProp::SurfaceProperties(face,properties);
        if(!std::isfinite(properties.Mass())||properties.Mass()<1e-12||properties.Mass()>1e90)continue;
        TopTools_IndexedMapOfShape boundary;TopExp::MapShapes(face,TopAbs_EDGE,boundary);
        std::vector<size_t> source,fragment,segment,total;std::vector<int32_t> orientation;
        for(const auto& edge:boundary){const auto index=edges.FindIndex(edge);if(!index||sources[index-1]==static_cast<size_t>(-1))throw std::runtime_error("Lost sketch boundary source");source.push_back(sources[index-1]);fragment.push_back(fragments[index-1]);segment.push_back(segments[index-1]);total.push_back(source_counts[sources[index-1]]);orientation.push_back(edge.Orientation()==TopAbs_REVERSED?-1:1);}
        auto shape=std::make_unique<PamatShape>();shape->value=face;shape->named_faces.resize(1);shape->named_faces[0].Add(face);shape->index_faces();
        emit(BuiltRegion{std::move(shape), std::move(source), std::move(fragment),
                         std::move(segment), std::move(total), std::move(orientation)});
    }
    timing.mark("profiles");
}
extern "C" int pamat_sketch_regions(const double* frame, const PamatRegionGroup* groups, size_t count,
                                    RegionSink sink, char* error, size_t error_size) {
    return checked([&] {
        const auto build = [&](const PamatRegionGroup& group, auto emit) {
            SketchTiming timing("region_input", group.count);
            auto edges = make_sketch_edges(frame, group.curves, group.count, group.data);
            timing.mark("edges");
            build_sketch_regions(frame, edges, emit);
        };
#ifndef __EMSCRIPTEN__
        size_t curves = 0;
        for (size_t i = 0; i < count; ++i) curves += groups[i].count;
        if (count > 1 && curves >= 16 && pamat::parallel_enabled()) {
            struct Result {
                std::vector<BuiltRegion> regions;
                std::exception_ptr failure;
            };
            std::vector<Result> results(count);
            OSD_Parallel::For(0, static_cast<int>(count), [&](int i) {
                try {
                    build(groups[i], [&](BuiltRegion region) {
                        results[i].regions.push_back(std::move(region));
                    });
                } catch (...) {
                    results[i].failure = std::current_exception();
                }
            });
            // All workers have joined. Rust owns the cache and must only be called
            // on the engine thread. Preserve serial error and profile ordering.
            for (const auto& result : results)
                if (result.failure) std::rethrow_exception(result.failure);
            for (size_t i = 0; i < count; ++i)
                for (auto& region : results[i].regions) region.publish(sink, groups[i].context);
            return;
        }
#endif
        for (size_t i = 0; i < count; ++i)
            build(groups[i], [&](BuiltRegion region) { region.publish(sink, groups[i].context); });
    }, error, error_size);
}
extern "C" int pamat_sketch_groups(const double* frame,const PamatSketchCurve* curves,size_t count,
    const double* data,void(*sink)(void*,const size_t*,size_t),void* context,char* error,size_t error_size) {
    return checked([&]{
        SketchTiming timing("group_input",count);
        auto edges=make_sketch_edges(frame,curves,count,data);timing.mark("edges");
        const auto groups=sketch_groups(edges);timing.mark("bounds");
        for(const auto& group:groups)sink(context,group.data(),group.size());
    },error,error_size);
}

extern "C" int pamat_sketch_profile_proxy(const PamatShape* shape,void(*sink)(void*,const double*,size_t),void* context,char* error,size_t error_size){
    return checked([&]{
        SketchTiming timing("boundary",0);
        const auto face=TopoDS::Face(shape->value);const auto outer=BRepTools::OuterWire(face);
        auto points=sample_wire(outer,face);sink(context,points.data(),points.size()/3);
        for(TopExp_Explorer it(face,TopAbs_WIRE);it.More();it.Next())if(!it.Current().IsSame(outer)){
            points=sample_wire(TopoDS::Wire(it.Current()),face);sink(context,points.data(),points.size()/3);
        }
        timing.mark("sample");
    },error,error_size);
}

#include <GeomProjLib.hxx>
#include <Geom_Plane.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <GeomConvert.hxx>
#include <Geom_Line.hxx>
#include <Geom_Circle.hxx>
#include <Geom_Ellipse.hxx>
#include <GeomAdaptor_Curve.hxx>
#include <gp_Trsf.hxx>

using CurveSink=void(*)(void*,size_t,int,const double*,size_t);
static void emit_sketch_edge(const TopoDS_Edge& edge,const gp_Trsf& local,size_t source,CurveSink sink,void* context);

extern "C" int pamat_sketch_project(const PamatShape* body,int kind,size_t index,const double* frame,
    void(*sink)(void*,int,const double*,size_t),void* context,char* error,size_t error_size){
    return checked([&]{
        const gp_Ax3 axes(gp_Pnt(frame[0],frame[1],frame[2]),gp_Dir(frame[9],frame[10],frame[11]),gp_Dir(frame[3],frame[4],frame[5]));
        Handle(Geom_Plane) plane=new Geom_Plane(axes);gp_Trsf local;local.SetTransformation(axes);
        if(kind==2){TopTools_IndexedMapOfShape vertices;TopExp::MapShapes(body->value,TopAbs_VERTEX,vertices);if(index>=static_cast<size_t>(vertices.Extent()))throw std::invalid_argument("Vertex does not exist");
            const auto p=BRep_Tool::Pnt(TopoDS::Vertex(vertices(index+1))).Transformed(local);const double data[]={p.X(),p.Y()};sink(context,0,data,2);return;}
        TopTools_IndexedMapOfShape edges;
        if(kind==0){const auto& faces=body->named_faces.at(index);if(faces.Extent()!=1)throw std::invalid_argument("Projection face is ambiguous");TopExp::MapShapes(faces(1),TopAbs_EDGE,edges);}
        else{TopTools_IndexedMapOfShape all;TopExp::MapShapes(body->value,TopAbs_EDGE,all);if(index>=static_cast<size_t>(all.Extent()))throw std::invalid_argument("Edge does not exist");edges.Add(all(index+1));}
        for(const auto& shape:edges){
            double first,last;Handle(Geom_Curve) source=BRep_Tool::Curve(TopoDS::Edge(shape),first,last);
            if(source.IsNull())continue;
            // Project finite line endpoints directly: preserving a foreshortened
            // line's parameterization otherwise converts its infinite carrier to a spline.
            if(GeomAdaptor_Curve(source,first,last).GetType()==GeomAbs_Line){
                const auto a=source->Value(first).Transformed(local),b=source->Value(last).Transformed(local);
                const double data[]={a.X(),a.Y(),b.X(),b.Y()};
                if(std::hypot(a.X()-b.X(),a.Y()-b.Y())<1e-7)sink(context,0,data,2);else sink(context,1,data,4);
                continue;
            }
            Handle(Geom_Curve) projected=GeomProjLib::ProjectOnPlane(new Geom_TrimmedCurve(source,first,last),plane,axes.Direction(),true);
            if(projected.IsNull()){
                const auto a=source->Value(first).Transformed(local),b=source->Value(last).Transformed(local);
                if(std::hypot(a.X()-b.X(),a.Y()-b.Y())>1e-7)throw std::runtime_error("Could not project edge");
                const double data[]={a.X(),a.Y()};sink(context,0,data,2);continue;
            }
            projected=Handle(Geom_Curve)::DownCast(projected->Transformed(local));
            GeomAdaptor_Curve curve(projected,first,last);
            if(curve.GetType()==GeomAbs_Line){const auto a=curve.Value(first),b=curve.Value(last);const double data[]={a.X(),a.Y(),b.X(),b.Y()};if(std::hypot(a.X()-b.X(),a.Y()-b.Y())<1e-7)sink(context,0,data,2);else sink(context,1,data,4);continue;}
            auto edge=BRepBuilderAPI_MakeEdge(projected,first,last).Edge();
            // Keep the historical control-point order of cached spline projections.
            if(curve.GetType()==GeomAbs_Circle&&shape.Orientation()==TopAbs_REVERSED)edge.Reverse();
            auto destination=std::make_pair(sink,context);
            emit_sketch_edge(edge,gp_Trsf(),0,[](void* value,size_t,int kind,const double* data,size_t count){
                const auto& output=*static_cast<decltype(destination)*>(value);
                output.first(output.second,kind,data,count);
            },&destination);
        }
    },error,error_size);
}

extern "C" int pamat_sketch_curve_proxy(const double* frame,const PamatSketchCurve* curve,const double* data,
    void(*sink)(void*,const double*,size_t),void* context,char* error,size_t error_size){
    return checked([&]{auto edges=make_sketch_edges(frame,curve,1,data);BRepAdaptor_Curve adaptor(edges[0]);
        GCPnts_QuasiUniformDeflection sampling(adaptor,0.01);if(!sampling.IsDone())throw std::runtime_error("Could not sample sketch curve");
        std::vector<double> points;for(int i=1;i<=sampling.NbPoints();++i){auto p=sampling.Value(i);points.insert(points.end(),{p.X(),p.Y(),p.Z()});}sink(context,points.data(),points.size()/3);
    },error,error_size);
}

// The curve encoding already supplies exact conics and rational/fit splines.
// Work in sketch coordinates so the returned poses are independent of support plane.
std::vector<gp_Pnt> index_path(const std::vector<TopoDS_Edge>& edges, std::vector<std::pair<size_t,size_t>>& ends,
                       std::vector<std::vector<size_t>>& incident, std::vector<double>& lengths) {
    constexpr double tolerance=1e-7;
    std::vector<gp_Pnt> vertices;
    const auto vertex=[&](const gp_Pnt& p) {
        for(size_t i=0;i<vertices.size();++i)if(vertices[i].Distance(p)<=tolerance)return i;
        vertices.push_back(p);return vertices.size()-1;
    };
    for(const auto& edge:edges) {
        BRepAdaptor_Curve c(edge);
        auto a=c.Value(c.FirstParameter()),b=c.Value(c.LastParameter());
        if(edge.Orientation()==TopAbs_REVERSED)std::swap(a,b);
        ends.emplace_back(vertex(a),vertex(b));
        const double size=GCPnts_AbscissaPoint::Length(c,tolerance);
        if(!std::isfinite(size)||size<=tolerance)throw std::invalid_argument("Path curves must have positive length");
        lengths.push_back(size);
    }
    incident.resize(vertices.size());
    for(size_t i=0;i<ends.size();++i){incident[ends[i].first].push_back(i);incident[ends[i].second].push_back(i);}
    return vertices;
}

// Partition by the same endpoint tolerance as order_path. Output and orientation
// follow the first selected edge of each chain, even for interleaved selections.
std::vector<std::vector<TopoDS_Edge>> connected_paths(const std::vector<TopoDS_Edge>& edges) {
    std::vector<std::pair<size_t,size_t>> ends;
    std::vector<std::vector<size_t>> incident;
    std::vector<double> lengths;
    index_path(edges, ends, incident, lengths);
    std::vector<std::vector<TopoDS_Edge>> groups;
    std::vector<bool> seen(edges.size());
    for (size_t i = 0; i < edges.size(); ++i) {
        if (seen[i]) continue;
        seen[i] = true;
        std::vector<size_t> pending{i};
        for (size_t k = 0; k < pending.size(); ++k) {
            const auto [a,b] = ends[pending[k]];
            for (size_t vertex : {a,b}) {
                if (incident[vertex].size() > 2) throw std::invalid_argument("Path branches are not supported");
                for (auto next : incident[vertex]) {
                    if (seen[next]) continue;
                    seen[next] = true;
                    pending.push_back(next);
                }
            }
        }
        std::sort(pending.begin(), pending.end());
        auto& group = groups.emplace_back();
        for (auto id : pending) group.push_back(edges[id]);
    }
    return groups;
}

std::vector<std::pair<size_t,bool>> order_path(const std::vector<TopoDS_Edge>& edges,bool reverse,bool* closed,double* length) {
        const size_t count=edges.size();
        if(edges.empty())throw std::invalid_argument("Select a connected path");
        std::vector<std::pair<size_t,size_t>> ends;
        std::vector<std::vector<size_t>> incident;
        std::vector<double> lengths;
        index_path(edges, ends, incident, lengths);
        std::vector<size_t> terminals;
        for(size_t i=0;i<incident.size();++i) {
            if(incident[i].size()>2)throw std::invalid_argument("Path branches are not supported");
            if(incident[i].size()==1)terminals.push_back(i);
        }
        if(!terminals.empty()&&terminals.size()!=2)throw std::invalid_argument("Path must be connected");
        *closed=terminals.empty();
        size_t cursor=*closed?ends[0].first:terminals[0];
        std::vector<bool> used(count,false);
        std::vector<std::pair<size_t,bool>> ordered;
        for(size_t n=0;n<count;++n) {
            size_t edge=count;
            for(auto candidate:incident[cursor])if(!used[candidate]){edge=candidate;break;}
            if(edge==count)throw std::invalid_argument("Path must be connected");
            const bool backwards=ends[edge].first!=cursor;
            ordered.emplace_back(edge,backwards);used[edge]=true;
            cursor=backwards?ends[edge].first:ends[edge].second;
        }
        bool firstBackwards=false;
        for(const auto& segment:ordered)if(segment.first==0)firstBackwards=segment.second;
        if((!*closed&&firstBackwards)!=reverse) {
            std::reverse(ordered.begin(),ordered.end());
            for(auto& segment:ordered)segment.second=!segment.second;
        }
        *length=0;for(double size:lengths)*length+=size;
        return ordered;
}
void sample_path(const std::vector<TopoDS_Edge>& edges,bool reverse,bool tangent,bool strict,
    const double* distances,size_t samples,double* poses,double* length,bool* closed) {
        const auto ordered=order_path(edges,reverse,closed,length);
        std::vector<double> lengths;
        for(const auto& edge:edges){BRepAdaptor_Curve curve(edge);lengths.push_back(GCPnts_AbscissaPoint::Length(curve,1e-7));}
        constexpr double tolerance=1e-7;
        for(size_t i=0;i<samples;++i) {
            if(!std::isfinite(distances[i])||distances[i]<0||distances[i]>*length+tolerance)
                throw std::invalid_argument("Pattern distance exceeds the path length");
            double remaining=std::min(distances[i],*length);
            if(*closed&&std::abs(remaining-*length)<=tolerance)remaining=0;
            size_t segment=0;
            while(segment+1<ordered.size()&&remaining>=lengths[ordered[segment].first]-tolerance) {
                remaining=std::max(0.,remaining-lengths[ordered[segment].first]);++segment;
            }
            const auto [index,backwards]=ordered[segment];
            BRepAdaptor_Curve c(edges[index]);
            const bool decreasing=backwards!=(edges[index].Orientation()==TopAbs_REVERSED);
            const double start=decreasing?c.LastParameter():c.FirstParameter();
            const double end=decreasing?c.FirstParameter():c.LastParameter();
            double parameter=start;
            if(remaining>=lengths[index]-tolerance)parameter=end;
            else if(remaining>tolerance) {
                GCPnts_AbscissaPoint point(tolerance,c,decreasing?-remaining:remaining,start);
                if(!point.IsDone())throw std::runtime_error("Could not evaluate path distance");
                parameter=point.Parameter();
            }
            gp_Pnt p=c.Value(parameter);
            poses[6*i]=p.X();poses[6*i+1]=p.Y();poses[6*i+2]=p.Z();
            gp_Vec direction;
            if(tangent) {
                c.D1(parameter,p,direction);
                if(direction.Magnitude()<=1e-12)throw std::invalid_argument("Path tangent is undefined at this position");
                if(decreasing)direction.Reverse(); direction.Normalize();
                // A plane cannot use either arbitrary side of a sharp join.
                if(strict && remaining<=tolerance && (segment>0 || *closed)) {
                    const auto [prior,back]=ordered[segment>0?segment-1:ordered.size()-1];
                    BRepAdaptor_Curve pc(edges[prior]);
                    const bool dec=back!=(edges[prior].Orientation()==TopAbs_REVERSED);
                    gp_Pnt ignored;gp_Vec previous;pc.D1(dec?pc.FirstParameter():pc.LastParameter(),ignored,previous);
                    if(dec)previous.Reverse();
                    if(previous.Magnitude()<=1e-12 || previous.Angle(direction)>1e-7)
                        throw std::invalid_argument("Path tangent is undefined at this corner; choose another percentage");
                }
            }
            poses[6*i+3]=direction.X();poses[6*i+4]=direction.Y();poses[6*i+5]=direction.Z();
        }

}
extern "C" int pamat_sketch_path(const PamatSketchCurve* curves,size_t count,const double* data,
    bool reverse,bool tangent,const double* distances,size_t samples,double* poses,double* length,
    bool* closed,char* error,size_t error_size) {
    return checked([&] {
        const double frame[]={0,0,0,1,0,0,0,1,0,0,0,1};
        std::vector<double> world(samples*6);
        sample_path(make_sketch_edges(frame,curves,count,data),reverse,tangent,false,distances,samples,world.data(),length,closed);
        for(size_t i=0;i<samples;++i){poses[3*i]=world[6*i];poses[3*i+1]=world[6*i+1];poses[3*i+2]=std::atan2(world[6*i+4],world[6*i+3]);}
    },error,error_size);
}
extern "C" int pamat_construction_sketch_curve(const double* frame,const PamatSketchCurve* curves,size_t count,
    const double* data,PamatShape** output,char* error,size_t error_size) {
    return checked([&] {
        const auto edges=make_sketch_edges(frame,curves,count,data);
        if(edges.size()!=1)throw std::invalid_argument("Select one sketch curve");
        auto result=std::make_unique<PamatShape>();result->value=edges.front();*output=result.release();
    },error,error_size);
}

#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRep_Builder.hxx>
#include <TopoDS_Compound.hxx>
#include <BRepOffsetAPI_MakeOffset.hxx>
#include <ChFi2d_FilletAPI.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
static void emit_sketch_edge(const TopoDS_Edge& edge,const gp_Trsf& local,size_t source,CurveSink sink,void* context){
    double first,last;auto geometry=BRep_Tool::Curve(edge,first,last);if(geometry.IsNull())return;
    geometry=Handle(Geom_Curve)::DownCast(geometry->Transformed(local));GeomAdaptor_Curve curve(geometry,first,last);
    auto a=curve.Value(first),b=curve.Value(last);if(edge.Orientation()==TopAbs_REVERSED)std::swap(a,b);
    if(curve.GetType()==GeomAbs_Line){const double data[]={a.X(),a.Y(),b.X(),b.Y()};sink(context,source,1,data,4);return;}
    if(curve.GetType()==GeomAbs_Circle){auto circle=curve.Circle();auto center=circle.Location();double start=std::atan2(a.Y()-center.Y(),a.X()-center.X());double sweep=(last-first)*(circle.Axis().Direction().Z()<0.?-1.:1.)*(edge.Orientation()==TopAbs_REVERSED?-1.:1.);
        const double data[]={center.X(),center.Y(),circle.Radius(),start,start+sweep};sink(context,source,std::abs(last-first-2.*std::acos(-1.))<1e-7?2:3,data,5);return;}
    auto spline=GeomConvert::CurveToBSplineCurve(new Geom_TrimmedCurve(geometry,first,last));if(spline->IsPeriodic())spline->SetNotPeriodic();if(edge.Orientation()==TopAbs_REVERSED)spline->Reverse();
    int n=spline->NbPoles();std::vector<double> data{static_cast<double>(spline->Degree()),static_cast<double>(n),spline->IsClosed()?1.:0.,0.};
    for(int i=1;i<=n;++i){auto p=spline->Pole(i);data.insert(data.end(),{p.X(),p.Y()});}
    for(int i=1;i<=spline->NbKnots();++i)for(int j=0;j<spline->Multiplicity(i);++j)data.push_back(spline->Knot(i));
    for(int i=1;i<=n;++i)data.push_back(spline->Weight(i));sink(context,source,4,data.data(),data.size());
}
extern "C" int pamat_sketch_modify(const double* frame,const PamatSketchCurve* curves,size_t count,const double* data,int operation,double value,const double* position,CurveSink sink,void* context,char* error,size_t error_size){
    return checked([&]{
        SketchTiming timing(operation==3?"normalize":"modify",count);
        auto edges=make_sketch_edges(frame,curves,count,data);timing.mark("edges");if(edges.empty())throw std::invalid_argument("Select sketch curves");
        gp_Ax3 axes(gp_Pnt(frame[0],frame[1],frame[2]),gp_Dir(frame[9],frame[10],frame[11]),gp_Dir(frame[3],frame[4],frame[5]));gp_Trsf local;local.SetTransformation(axes);
        const auto emit=[&](const TopoDS_Shape& shape,size_t source){TopTools_IndexedMapOfShape result;TopExp::MapShapes(shape,TopAbs_EDGE,result);for(const auto& e:result)emit_sketch_edge(TopoDS::Edge(e),local,source,sink,context);};
        if(operation==0){
            BOPAlgo_Builder split;NCollection_List<TopoDS_Shape> arguments;for(const auto&e:edges)arguments.Append(e);split.SetArguments(arguments);split.SetNonDestructive(true);split.SetFuzzyValue(1e-7);split.Perform();if(split.HasErrors())throw std::runtime_error("Could not split sketch curves");
            if(!position){
                for(size_t i=0;i<count;++i){const auto& parts=split.Modified(edges[i]);if(parts.Size()>1)for(const auto& e:parts)emit(e,i);}
            }else{
                const gp_Pnt origin(frame[0],frame[1],frame[2]);
                const auto pick=origin.Translated(gp_Vec(frame[3],frame[4],frame[5])*position[0]+gp_Vec(frame[6],frame[7],frame[8])*position[1]);
                double nearest=value;gp_Pnt crossing;bool found=false;
                for(size_t i=0;i<count;++i)for(const auto& part:split.Modified(edges[i])){
                    TopTools_IndexedMapOfShape vertices;TopExp::MapShapes(part,TopAbs_VERTEX,vertices);
                    for(const auto& vertex:vertices){
                        const auto point=BRep_Tool::Pnt(TopoDS::Vertex(vertex));
                        const double distance=point.Distance(pick);if(distance>nearest)continue;
                        size_t incident=0;for(const auto& edge:edges){BRepExtrema_DistShapeShape measure(vertex,edge);if(measure.IsDone()&&measure.Value()<1e-7)++incident;}
                        if(incident>=2){nearest=distance;crossing=point;found=true;}
                    }
                }
                if(!found)throw std::invalid_argument("No splittable intersection near this position");
                bool changed=false;
                for(size_t i=0;i<count;++i){
                    double first,last;auto curve=BRep_Tool::Curve(edges[i],first,last);
                    GeomAPI_ProjectPointOnCurve projection(crossing,curve,first,last);
                    if(!projection.NbPoints()||projection.LowerDistance()>1e-7)continue;
                    const double at=projection.LowerDistanceParameter();
                    if(crossing.Distance(curve->Value(first))<1e-7||crossing.Distance(curve->Value(last))<1e-7)continue;
                    for(const auto& interval:{std::pair<double,double>{first,at},{at,last}}){
                        auto part=BRepBuilderAPI_MakeEdge(curve,interval.first,interval.second).Edge();
                        if(edges[i].Orientation()==TopAbs_REVERSED)part.Reverse();emit(part,i);
                    }
                    changed=true;
                }
                if(!changed)throw std::invalid_argument("This intersection is already split");
            }
        }else if(operation==4){
            if(!position||!std::isfinite(position[0])||!std::isfinite(position[1]))throw std::invalid_argument("Remove requires a finite sketch position");
            std::vector<TopoDS_Edge> parts;
            if(edges.size()>1){
                BOPAlgo_Builder split;NCollection_List<TopoDS_Shape> arguments;
                for(const auto& edge:edges)arguments.Append(edge);
                split.SetArguments(arguments);split.SetNonDestructive(true);split.SetFuzzyValue(1e-7);split.Perform();
                if(split.HasErrors())throw std::runtime_error("Could not intersect sketch curves for removal");
                for(const auto& shape:split.Modified(edges[0])){
                    TopTools_IndexedMapOfShape result;TopExp::MapShapes(shape,TopAbs_EDGE,result);
                    for(const auto& edge:result)parts.push_back(TopoDS::Edge(edge));
                }
            }
            if(parts.empty())parts.push_back(edges[0]);
            BRepAdaptor_Curve original(edges[0]);
            const auto seam=original.Value(original.FirstParameter());
            const bool closed=seam.Distance(original.Value(original.LastParameter()))<1e-7;
            bool seamBoundary=false;
            const auto seamVertex=BRepBuilderAPI_MakeVertex(seam).Vertex();
            if(closed)for(size_t i=1;i<edges.size();++i){
                BRepExtrema_DistShapeShape distance(seamVertex,edges[i]);
                if(!distance.IsDone())throw std::runtime_error("Could not classify a closed-curve seam");
                if(distance.Value()<1e-7){seamBoundary=true;break;}
            }
            std::vector<std::vector<TopoDS_Edge>> chunks;
            std::vector<TopoDS_Edge> acrossSeam;
            for(const auto& edge:parts){
                BRepAdaptor_Curve curve(edge);
                if(closed&&!seamBoundary&&(curve.Value(curve.FirstParameter()).Distance(seam)<1e-7||curve.Value(curve.LastParameter()).Distance(seam)<1e-7))acrossSeam.push_back(edge);
                else chunks.push_back({edge});
            }
            if(!acrossSeam.empty())chunks.push_back(acrossSeam);
            const gp_Pnt origin(frame[0],frame[1],frame[2]);
            const gp_Vec u(frame[3],frame[4],frame[5]),v(frame[6],frame[7],frame[8]);
            const auto pick=BRepBuilderAPI_MakeVertex(origin.Translated(u*position[0]+v*position[1])).Vertex();
            double nearest=std::numeric_limits<double>::infinity();size_t chosen=0;bool ambiguous=false;
            for(size_t i=0;i<chunks.size();++i){
                double distance=std::numeric_limits<double>::infinity();
                for(const auto& edge:chunks[i]){
                    BRepExtrema_DistShapeShape measure(pick,edge);
                    if(!measure.IsDone())throw std::runtime_error("Could not locate the removal interval");
                    distance=std::min(distance,measure.Value());
                }
                if(distance<nearest-1e-7){nearest=distance;chosen=i;ambiguous=false;}
                else if(std::abs(distance-nearest)<=1e-7)ambiguous=true;
            }
            if(ambiguous)throw std::invalid_argument("Click away from an intersection to choose one removal interval");
            // A marker removes the target even when every interval is discarded.
            sink(context,0,0,data,0);
            double first,last;auto geometry=BRep_Tool::Curve(edges[0],first,last);
            for(size_t i=0;i<chunks.size();++i)if(i!=chosen){
                const auto& chunk=chunks[i];
                if(chunk.size()==2&&geometry->IsPeriodic()){
                    BRepAdaptor_Curve a(chunk[0]),b(chunk[1]);
                    auto joined=BRepBuilderAPI_MakeEdge(geometry,std::max(a.FirstParameter(),b.FirstParameter()),std::min(a.LastParameter(),b.LastParameter())+geometry->Period()).Edge();
                    if(edges[0].Orientation()==TopAbs_REVERSED)joined.Reverse();
                    emit(joined,0);
                }else for(const auto& edge:chunk)emit(edge,0);
            }
        }else if(operation==1){
            BRepBuilderAPI_MakeWire wire;NCollection_List<TopoDS_Shape> list;for(const auto&e:edges)list.Append(e);wire.Add(list);if(!wire.IsDone())throw std::invalid_argument("Offset requires connected curves");
            BRepOffsetAPI_MakeOffset offset;
            if(wire.Wire().Closed())offset.Init(BRepBuilderAPI_MakeFace(gp_Pln(axes),wire.Wire(),true).Face(),GeomAbs_Arc,false);
            else{offset.Init(BRepBuilderAPI_MakeFace(gp_Pln(axes)).Face(),GeomAbs_Arc,true);offset.AddWire(wire.Wire());}
            offset.Perform(value);if(!offset.IsDone())throw std::runtime_error("Could not offset sketch curves");emit(offset.Shape(),count);
        }else if(operation==2){
            std::vector<TopoDS_Edge> fillets;bool changed=false;
            for(size_t i=0;i<count;++i)for(size_t j=i+1;j<count;++j){
                BRepAdaptor_Curve a(edges[i]),b(edges[j]);gp_Pnt corner;bool found=false;
                for(auto x:{a.FirstParameter(),a.LastParameter()})for(auto y:{b.FirstParameter(),b.LastParameter()})if(a.Value(x).Distance(b.Value(y))<1e-7){corner=a.Value(x);found=true;}
                if(!found)continue;
                ChFi2d_FilletAPI fillet(edges[i],edges[j],gp_Pln(axes));if(!fillet.Perform(value))throw std::runtime_error("Could not round a selected corner at this radius");
                auto arc=fillet.Result(corner,edges[i],edges[j]);if(arc.IsNull())throw std::runtime_error("No rounding solution at selected corner");fillets.push_back(arc);changed=true;
            }
            if(!changed)throw std::invalid_argument("Rounding requires curves sharing a corner");
            for(size_t i=0;i<count;++i)emit(edges[i],i);for(const auto& e:fillets)emit(e,count);
        }else if(operation==3){
            const auto groups=sketch_groups(edges);timing.mark("groups");
            for(const auto& group:groups){
                std::vector<TopoDS_Edge> selected;for(size_t i:group)selected.push_back(edges[i]);
                SketchTiming timing("normalize",selected.size());
                std::vector<std::unique_ptr<PamatShape>> cells;
                build_sketch_regions(frame,selected,[&](BuiltRegion region){cells.push_back(std::move(region.shape));});
                timing.mark("regions");
                std::vector<std::pair<gp_Pnt,gp_Pnt>> segments;
                for(const auto& e:selected){BRepAdaptor_Curve c(e);GCPnts_QuasiUniformDeflection sample(c,0.0001);if(!sample.IsDone())throw std::runtime_error("Could not classify text contours");for(int i=1;i<sample.NbPoints();++i)segments.emplace_back(sample.Value(i).Transformed(local),sample.Value(i+1).Transformed(local));}
                timing.mark("sample");
                NCollection_List<TopoDS_Shape> filled;
                for(const auto& cell:cells){auto face=TopoDS::Face(cell->value);double u0,u1,v0,v1;BRepTools::UVBounds(face,u0,u1,v0,v1);gp_Pnt2d inside;bool found=false;
                    for(int grid:{3,7,17,37}){for(int i=0;i<grid&&!found;++i)for(int j=0;j<grid&&!found;++j){gp_Pnt2d p(u0+(u1-u0)*(i+0.5)/grid,v0+(v1-v0)*(j+0.5)/grid);BRepClass_FaceClassifier test(face,p,1e-8);if(test.State()==TopAbs_IN){inside=p;found=true;}}if(found)break;}
                    if(!found)continue;int winding=0;for(const auto&[a,b]:segments){double cross=(b.X()-a.X())*(inside.Y()-a.Y())-(inside.X()-a.X())*(b.Y()-a.Y());if(a.Y()<=inside.Y()&&b.Y()>inside.Y()&&cross>0.)++winding;if(a.Y()>inside.Y()&&b.Y()<=inside.Y()&&cross<0.)--winding;}
                    if(winding)filled.Append(face);
                }
                timing.mark("classify");
                if(filled.IsEmpty())continue;
                // These are already disjoint cells sharing split edges. Unify
                // their common boundaries directly; another Boolean would
                // repeat intersection and classification of the same geometry.
                TopoDS_Compound result;BRep_Builder combine;combine.MakeCompound(result);
                for(const auto& face:filled)combine.Add(result,face);
                timing.mark("collect");
                ShapeUpgrade_UnifySameDomain unified(result,true,true,false);unified.Build();emit(unified.Shape(),count);timing.mark("emit");
            }
        }else throw std::invalid_argument("Unknown sketch edit");
    },error,error_size);
}

extern "C" int pamat_revolve_validate_curves(const double* frame,const PamatSketchCurve* curves,size_t count,
    const double* data,const uint8_t* selected,const PamatShape* const* profiles,size_t profile_count,
    char* error,size_t error_size) {
    return checked([&]{
        const auto edges=make_sketch_edges(frame,curves,count,data);
        const auto plane=BRepBuilderAPI_MakeFace(gp_Pln(gp_Ax3(gp_Pnt(frame[0],frame[1],frame[2]),gp_Dir(frame[9],frame[10],frame[11]),gp_Dir(frame[3],frame[4],frame[5])))).Face();
        const auto trimmed_curve=[](const TopoDS_Edge& edge,const TopoDS_Face& face)->Handle(Geom2d_Curve) {
            double first,last;auto curve=BRep_Tool::CurveOnSurface(edge,face,first,last);
            if(curve.IsNull())throw std::invalid_argument("Could not validate revolve contour");
            return new Geom2d_TrimmedCurve(curve,first,last);
        };
        const auto validate=[](const std::vector<Handle(Geom2d_Curve)>& contour) {
            for(size_t index=0;index<contour.size();++index){
                const auto& trimmed=contour[index];
                const double first=trimmed->FirstParameter(),last=trimmed->LastParameter();
                Geom2dAPI_InterCurveCurve self(trimmed,1e-7);
                if(self.NbSegments())throw std::invalid_argument("Self-crossing profiles are not supported by Revolve");
                for(int i=1;i<=self.NbPoints();++i){
                    const auto& point=self.Intersector().Point(i);
                    const auto at=[&](double value,double end){return std::abs(value-end)<=Precision::PConfusion();};
                    // A closed spline's start/end seam is one vertex, not a crossing.
                    const bool seam=trimmed->Value(first).Distance(trimmed->Value(last))<=1e-7&&
                        ((at(point.ParamOnFirst(),first)&&at(point.ParamOnSecond(),last))||
                         (at(point.ParamOnFirst(),last)&&at(point.ParamOnSecond(),first)));
                    if(!seam)throw std::invalid_argument("Self-crossing profiles are not supported by Revolve");
                }
                for(size_t prior=0;prior<index;++prior){
                    const auto& previous=contour[prior];
                    Geom2dAPI_InterCurveCurve crossing(trimmed,previous,1e-7);
                    if(crossing.NbSegments())throw std::invalid_argument("Overlapping profile curves are not supported by Revolve");
                    for(int i=1;i<=crossing.NbPoints();++i){auto p=crossing.Point(i);
                        auto endpoint=[&](const Handle(Geom2d_Curve)& c){return p.Distance(c->Value(c->FirstParameter()))<=1e-7||p.Distance(c->Value(c->LastParameter()))<=1e-7;};
                        if(!endpoint(trimmed)||!endpoint(previous))throw std::invalid_argument("Self-crossing profiles are not supported by Revolve");
                    }
                }
            }
        };

        // Region boundaries already contain the intersection vertices. Source
        // extensions outside those trimmed edges do not belong to the profile.
        for(size_t i=0;i<profile_count;++i){
            if(!profiles[i]||profiles[i]->value.ShapeType()!=TopAbs_FACE||!BRepCheck_Analyzer(profiles[i]->value).IsValid())
                throw std::invalid_argument("Revolve needs a valid closed planar profile");
            const auto face=TopoDS::Face(profiles[i]->value);
            TopTools_IndexedMapOfShape boundary;TopExp::MapShapes(face,TopAbs_EDGE,boundary);
            std::vector<Handle(Geom2d_Curve)> contour;
            for(const auto& edge:boundary)contour.push_back(trimmed_curve(TopoDS::Edge(edge),face));
            validate(contour);
        }

        // Keep the source-contour guard: splitting a bow-tie into faces must not
        // silently repair it. Match only original endpoints, not intersections.
        std::vector<Handle(Geom2d_Curve)> curves2d;
        std::vector<gp_Pnt2d> vertices;
        std::vector<std::pair<size_t,size_t>> ends;
        const auto vertex=[&](const gp_Pnt2d& p){
            for(size_t i=0;i<vertices.size();++i)if(vertices[i].Distance(p)<=1e-7)return i;
            vertices.push_back(p);return vertices.size()-1;
        };
        for(size_t i=0;i<edges.size();++i){
            auto curve=trimmed_curve(edges[i],plane);
            if(selected[i])validate({curve});
            ends.emplace_back(vertex(curve->Value(curve->FirstParameter())),vertex(curve->Value(curve->LastParameter())));
            curves2d.push_back(curve);
        }
        std::vector<std::vector<size_t>> incident(vertices.size());
        for(size_t i=0;i<ends.size();++i){incident[ends[i].first].push_back(i);incident[ends[i].second].push_back(i);}
        std::vector<bool> visited(edges.size(),false);
        const auto walk=[&](size_t start,size_t edge){
            std::vector<Handle(Geom2d_Curve)> contour;
            bool relevant=false;size_t cursor=start;
            while(!visited[edge]){
                visited[edge]=true;relevant=relevant||selected[edge];contour.push_back(curves2d[edge]);
                cursor=ends[edge].first==cursor?ends[edge].second:ends[edge].first;
                if(cursor==start){if(relevant)validate(contour);return;}
                if(incident[cursor].size()!=2)return;
                edge=incident[cursor][0]==edge?incident[cursor][1]:incident[cursor][0];
            }
        };
        // Start at junctions so an attached open divider does not break an
        // otherwise closed contour. Remaining edges form standalone cycles.
        for(size_t v=0;v<incident.size();++v)if(incident[v].size()!=2)
            for(auto edge:incident[v])if(!visited[edge])walk(v,edge);
        for(size_t edge=0;edge<edges.size();++edge)if(!visited[edge])walk(ends[edge].first,edge);
    },error,error_size);
}
