#include "bridge_internal.hxx"
#include <BRepAdaptor_Surface.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepFill.hxx>
#include <BRepAlgoAPI_Check.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepTools_History.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <BRepLib.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Tool.hxx>
#include <GeomAPI_IntCS.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <GeomFill_Profiler.hxx>
#include <Geom_BezierCurve.hxx>
#include <GeomConvert_ApproxCurve.hxx>
#include <AdvApprox_ApproxAFunction.hxx>
#include <AdvApprox_EvaluatorFunction.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <array>
#include <functional>
#include <GeomAPI_ProjectPointOnCurve.hxx>
#include <GeomConvert.hxx>
#include <GeomConvert_CompCurveToBSplineCurve.hxx>
#include <GeomFill_BSplineCurves.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_Circle.hxx>
#include <Geom_Line.hxx>
#include <Geom_Plane.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Wire.hxx>
#include <TopoDS_Solid.hxx>
#include <TopExp_Explorer.hxx>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <memory>
#include <numeric>

namespace {
constexpr double tol = 1e-6, knotTol = 1e-9, turn = 6.2831853071795864769;
void require(bool ok, const char* message) {
    if (!ok) throw std::invalid_argument(message);
}
double wrap(double x) {
    double y = x - std::floor(x);
    return y > 1-knotTol || y < knotTol ? 0 : y;
}
struct Span {
    Handle(Geom_Curve) curve;
    double a, b;
    gp_Pnt point(double t) const { return curve->Value(a+(b-a)*t); }
    Span part(double u, double v) const { return {curve,a+(b-a)*u,a+(b-a)*v}; }
    Handle(Geom_TrimmedCurve) trim() const {
        auto trimmed = new Geom_TrimmedCurve(curve,std::min(a,b),std::max(a,b),true,false);
        if (a>b) trimmed->Reverse();
        return trimmed;
    }
    TopoDS_Edge edge() const { return BRepBuilderAPI_MakeEdge(trim()).Edge(); }
};
Span span(const TopoDS_Edge& e) {
    double a,b;
    auto c = BRep_Tool::Curve(e,a,b);
    require(!c.IsNull(), "Loft boundary has no 3D curve");
    if (e.Orientation()==TopAbs_REVERSED) std::swap(a,b);
    return {c,a,b};
}

struct Section {
    gp_Pln plane;
    std::vector<Span> edges;
    gp_Pnt center;
    bool circle() const {return edges.size()==1 && !Handle(Geom_Circle)::DownCast(edges[0].curve).IsNull();}
    Span interval(double low,double high) const {
        // The global cut list includes every original corner on every section.
        const auto n=edges.size();
        double width=high-low;
        if(width<=0) width+=1;
        double start=wrap(low)*n;
        if(std::abs(start-std::round(start))<knotTol*n)start=std::round(start);
        size_t i=static_cast<size_t>(start);
        double u=start-i, v=u+width*n;
        require(v<=1+knotTol*n, "Loft interval crosses a profile corner");
        return edges[i%n].part(u,std::min(1.,v));
    }
    double locate(const gp_Pnt& p) const {
        double best=tol, location=-1;
        for(size_t i=0;i<edges.size();++i) {
            const auto& e=edges[i];
            auto consider=[&](double u) {
                double d=e.point(u).Distance(p);
                if(d<=best){best=d;location=wrap((i+u)/edges.size());}
            };
            consider(0);consider(1);
            GeomAPI_ProjectPointOnCurve projection(p,e.curve,std::min(e.a,e.b),std::max(e.a,e.b));
            if(projection.NbPoints())consider((projection.LowerDistanceParameter()-e.a)/(e.b-e.a));
        }

        return location;
    }
};
Section section(const PamatShape* shape,size_t slot) {
    TopoDS_Shape selected=shape->value;
    if(slot!=std::numeric_limits<size_t>::max()) {
        const auto& names=shape->named_faces.at(slot);
        require(names.Extent()==1,"Loft face reference is missing or ambiguous");
        selected=names.FindKey(1);
    }
    require(selected.ShapeType()==TopAbs_FACE,"Select closed planar Loft profiles");
    auto face=TopoDS::Face(selected);
    BRepAdaptor_Surface surface(face);
    require(surface.GetType()==GeomAbs_Plane,"Loft profiles must be planar");
    TopExp_Explorer wires(face,TopAbs_WIRE);
    require(wires.More(),"Loft profile is empty");
    wires.Next();
    require(!wires.More(),"Select a Loft profile with a single boundary");
    Section s{surface.Plane(),{}};
    for(BRepTools_WireExplorer it(BRepTools::OuterWire(face));it.More();it.Next())s.edges.push_back(span(it.Current()));
    require(!s.edges.empty(),"Loft profile has no edges");
    return s;
}
void align(std::vector<Section>& sections) {
    auto normal=sections.front().plane.Axis().Direction();
    int major=1;
    for(int i=2;i<=3;++i)if(std::abs(normal.Coord(i))>std::abs(normal.Coord(major)))major=i;
    if(normal.Coord(major)<0)normal.Reverse();
    gp_Vec x=std::abs(normal.X())<0.9?gp_Vec(1,0,0):gp_Vec(0,1,0);
    x-=gp_Vec(normal)*x.Dot(normal);x.Normalize();
    const gp_Dir firstNormal=normal;
    const bool parallel=std::all_of(sections.begin(),sections.end(),[&](const Section& s){
        return firstNormal.IsParallel(s.plane.Axis().Direction(),1e-8);
    });
    std::vector<gp_Ax2> frames;
    double previous=0,direction=0, circleAngle=0;
    size_t divisions=4;
    bool haveCorner=false;
    for(auto& s:sections){
        if(s.circle())s.center=Handle(Geom_Circle)::DownCast(s.edges[0].curve)->Location();
        else{
            gp_XYZ sum(0,0,0);
            for(const auto& e:s.edges)sum+=e.point(0).XYZ();
            s.center=gp_Pnt(sum/static_cast<double>(s.edges.size()));
        }
    }
    for(size_t i=0;i<sections.size();++i) {
        auto& s=sections[i];
        auto next=s.plane.Axis().Direction();
        double cosine=next.Dot(normal);
        if(cosine < -1e-10)next.Reverse();
        if(i && std::abs(cosine)<=1e-10){
            // At a right angle either winding is equally close. Orient both
            // profile normals consistently with travel through the bend.
            gp_Vec travel(sections[i-1].center,s.center);
            if(travel.Dot(normal)*travel.Dot(next)<0)next.Reverse();
        }
        if(parallel){
            double z=gp_Vec(sections.front().plane.Location(),s.plane.Location()).Dot(firstNormal);
            if(i==1)direction=z>0?1:-1;
            if(i)require((z-previous)*direction>tol,"Order Loft profiles on distinct, successive parallel planes");
            previous=z;
        }else if(i && normal.IsParallel(next,1e-8)){
            require(s.plane.Distance(sections[i-1].plane.Location())>tol,"Consecutive Loft profiles must occupy distinct planes");
        }
        // Parallel transport preserves winding and avoids an arbitrary seam jump on a tilted plane.
        gp_Vec axis=gp_Vec(normal).Crossed(next);
        if(axis.Magnitude()>1e-10)x.Rotate(gp_Ax1(gp::Origin(),axis),normal.Angle(next));
        normal=next;
        gp_Vec y=gp_Vec(normal).Crossed(x);
        frames.emplace_back(s.plane.Location(),normal,x);
        if(s.circle())continue;
        double area=0;
        for(auto& e:s.edges)for(int j=0;j<8;++j)
            area+=gp_Vec(s.center,e.point(j/8.)).Crossed(gp_Vec(s.center,e.point((j+1)/8.))).Dot(normal);
        if(area<0){std::reverse(s.edges.begin(),s.edges.end());for(auto& e:s.edges)std::swap(e.a,e.b);}
        auto angle=[&](const Span& e){gp_Vec v(s.center,e.point(0));return wrap(std::atan2(v.Dot(y),v.Dot(x))/turn)*turn;};
        auto first=std::min_element(s.edges.begin(),s.edges.end(),[&](const Span& a,const Span& b){return angle(a)<angle(b);});
        double startAngle=angle(*first);
        std::rotate(s.edges.begin(),first,s.edges.end());
        if(!haveCorner){circleAngle=startAngle;divisions=std::max<size_t>(3,s.edges.size());haveCorner=true;}
    }
    for(size_t i=0;i<sections.size();++i){
        auto& s=sections[i];
        if(!s.circle())continue;
        auto original=Handle(Geom_Circle)::DownCast(s.edges[0].curve);
        Handle(Geom_Circle) c=new Geom_Circle(gp_Ax2(original->Location(),frames[i].Direction(),frames[i].XDirection()),original->Radius());
        s.edges.clear();
        for(size_t i=0;i<divisions;++i)s.edges.push_back({c,circleAngle+turn*i/divisions,circleAngle+turn*(i+1)/divisions});
    }
}
struct Rail {
    Handle(Geom_BSplineCurve) curve;
    std::vector<double> parameters, boundary;
};
Rail rail(const PamatShape* const* curves,size_t count,const std::vector<Section>& sections) {
    std::vector<TopoDS_Edge> edges;
    for(size_t i=0;i<count;++i)edges.push_back(TopoDS::Edge(curves[i]->value));
    bool closed;double length;
    auto order=order_path(edges,false,&closed,&length);
    require(!closed,"Loft rails must be open paths");
    GeomConvert_CompCurveToBSplineCurve join;
    for(auto [i,backwards]:order) {
        auto e=edges[i];if(backwards)e.Reverse();
        require(join.Add(span(e).trim(),tol,true),"Loft rail curves must form a connected path");
    }
    Rail r{join.BSplineCurve(),{},{}};
    for(const auto& s:sections) {
        GeomAPI_IntCS intersection(r.curve,new Geom_Plane(s.plane));
        require(intersection.IsDone() && intersection.NbSegments()==0,"Loft rail must cross each profile plane once");
        std::vector<double> hits;
        for(int j=1;j<=intersection.NbPoints();++j){double u,v,w;intersection.Parameters(j,u,v,w);hits.push_back(w);}
        for(double p:{r.curve->FirstParameter(),r.curve->LastParameter()})
            if(s.plane.Distance(r.curve->Value(p))<=tol)hits.push_back(p);
        hits.erase(std::remove_if(hits.begin(),hits.end(),[&](double p){
            return s.locate(r.curve->Value(p))<0;
        }),hits.end());
        std::sort(hits.begin(),hits.end());
        require(!hits.empty() && std::abs(hits.back()-hits.front())<Precision::PConfusion()*10,
            "Loft rail must cross each profile boundary exactly once");
        r.parameters.push_back(hits.front());
        r.boundary.push_back(s.locate(r.curve->Value(hits.front())));
    }
    double sign=r.parameters.back()>r.parameters.front()?1:-1;
    for(size_t i=1;i<sections.size();++i)require((r.parameters[i]-r.parameters[i-1])*sign>0,"Loft rail intersections are out of section order");
    return r;
}

// An increasing cyclic map pairs the rail intersections. Between rails, distribute
// the unmatched section vertices proportionally in the two boundary intervals.
struct Pairing {
    std::vector<double> source, target;
    double convert(double p,bool inverse=false) const {
        const auto& a=inverse?target:source;
        const auto& b=inverse?source:target;
        p=wrap(p-a.front())+a.front();
        auto i=std::upper_bound(a.begin(),a.end()-1,p)-a.begin()-1;
        return wrap(b[i]+(p-a[i])/(a[i+1]-a[i])*(b[i+1]-b[i]));
    }
};
// Keep the target loop unwrapped for interpolation across the seam.
Pairing pairing(std::vector<std::pair<double,double>> pins) {
    std::sort(pins.begin(),pins.end());
    Pairing p;
    for(auto [a,b]:pins){
        require(std::isfinite(a) && std::isfinite(b) && a>=0 && a<1 && b>=0 && b<1,
                "Loft connection parameters must be in [0,1)");
        if(!p.source.empty()){
            if(b < p.target.back()-knotTol)b+=1;
            require(a>p.source.back()+knotTol && b>p.target.back()+knotTol && b<p.target.front()+1-knotTol,
                    "Loft connections must stay in order around the profile");
        }
        p.source.push_back(a);p.target.push_back(b);
    }
    p.source.push_back(p.source.front()+1);p.target.push_back(p.target.front()+1);
    return p;
}
bool coincident(double a,double b){
    return std::abs(std::remainder(a-b,1.))<knotTol;
}
Handle(Geom_BSplineCurve) spline(const Span& e) {return GeomConvert::CurveToBSplineCurve(e.trim());}
#include "loft_continuity.hxx"
}

extern "C" int pamat_loft(const PamatShape* const* profiles,const size_t* slots,const int64_t* offsets,
    const double (*pins)[2],const size_t* pinCounts,size_t count,
    const PamatShape* const* curves,const size_t* lengths,size_t railCount,
    const int* joints,const int* modes,const PamatShape* const* supports,const size_t* supportSlots,const size_t* supportCounts,
    void (*connection)(void*,size_t,double,double,double,double,double,bool,bool,const double (*)[3],size_t),void* context,PamatShape** output,char* error,size_t size) {
    *output=nullptr;
    return checked([&]{
        std::vector<Section> sections;
        for(size_t i=0;i<count;++i)sections.push_back(section(profiles[i],slots[i]));
        align(sections);
        std::vector<Rail> rails;
        for(size_t i=0;i<railCount;++i){rails.push_back(rail(curves,lengths[i],sections));curves+=lengths[i];}
        std::vector<Pairing> pairs;
        std::vector<double> cuts{0}, handles;
        std::vector<double> railSources;
        for(size_t s=0;s<count;++s){
            const double shift=offsets[s]==INT64_MIN?0.:wrap(static_cast<double>(offsets[s])/sections[s].edges.size());
            std::vector<std::pair<double,double>> manual;
            for(size_t i=0;i<pinCounts[s];++i)manual.emplace_back(pins[i][0],pins[i][1]);
            pins+=pinCounts[s];
            require(manual.empty() || offsets[s]==INT64_MIN,"Use one Loft connection definition per section");
            const auto base=manual.empty()?pairing({{0,shift}}):pairing(manual);
            if(s==0)for(const auto& r:rails)railSources.push_back(base.convert(r.boundary[0],true));
            std::vector<std::pair<double,double>> guided;
            for(size_t i=0;i<rails.size();++i){
                double a=railSources[i], b=rails[i].boundary[s];
                if(!manual.empty() || offsets[s]!=INT64_MIN)
                    require(coincident(base.convert(a),b),"Loft rail conflicts with a manual connection. Use rail intersections.");
                guided.emplace_back(a,b);handles.push_back(a);
            }
            auto p=manual.empty() && !guided.empty()?pairing(guided):base;
            for(auto [a,b]:manual)handles.push_back(a);
            for(size_t j=0;j<sections[s].edges.size();++j){
                double source=p.convert(double(j)/sections[s].edges.size(),true);
                cuts.push_back(source);
                if(manual.empty())handles.push_back(source);
            }
            pairs.push_back(p);
        }
        std::sort(handles.begin(),handles.end());
        cuts.insert(cuts.end(),handles.begin(),handles.end());
        std::sort(cuts.begin(),cuts.end());
        cuts.erase(std::unique(cuts.begin(),cuts.end(),[](double a,double b){return b-a<knotTol;}),cuts.end());
        std::vector<std::vector<Span>> rings(count);
        for(size_t s=0;s<count;++s)for(size_t i=0;i<cuts.size();++i){
            auto e=sections[s].interval(pairs[s].convert(cuts[i]),pairs[s].convert(cuts[(i+1)%cuts.size()]));
            double parameter=pairs[s].convert(cuts[i]);
            auto it=std::lower_bound(handles.begin(),handles.end(),cuts[i]-knotTol);
            bool editable=it!=handles.end() && coincident(*it,cuts[i]);
            bool guided=std::any_of(railSources.begin(),railSources.end(),[&](double v){return coincident(v,cuts[i]);});
            // Only pointer projection uses these samples. Modeling trims the original OCCT curve.
            double samples[31][3];
            size_t n=e.curve->IsKind(STANDARD_TYPE(Geom_Line))?0:31;
            for(size_t k=0;k<n;++k)e.point(double(k+1)/(n+1)).Coord(samples[k][0],samples[k][1],samples[k][2]);
            auto xyz=e.point(0);
            connection(context,s,xyz.X(),xyz.Y(),xyz.Z(),cuts[i],parameter,editable,guided,samples,n);
            rings[s].push_back(e);
        }
        BRepBuilderAPI_Sewing sewing(tol);
        std::vector<TopoDS_Face> faces;
        auto add=[&](const TopoDS_Face& f){faces.push_back(f);sewing.Add(f);};
        for(size_t s:{count-1,size_t(0)}) {
            BRepBuilderAPI_MakeWire wire;for(const auto& e:rings[s])wire.Add(e.edge());
            add(BRepBuilderAPI_MakeFace(sections[s].plane,wire.Wire(),true).Face());
        }
        std::array<std::vector<Handle(Geom_Surface)>,2> walls;
        for(size_t end=0;end<2;++end){
            if(supportCounts[end])
                walls[end]=supportSurfaces(sections[end?count-1:0],rings[end?count-1:0],
                    supports,supportSlots,supportCounts[end]);
            supports+=supportCounts[end];supportSlots+=supportCounts[end];
        }
        for(size_t s=1;s<count;++s) {
            std::vector<Span> uprights;
            std::vector<bool> guided;
            for(size_t i=0;i<cuts.size();++i){
                auto hit=std::find_if(railSources.begin(),railSources.end(),[&](double v){return coincident(v,cuts[i]);});
                guided.push_back(hit!=railSources.end());
                if(hit!=railSources.end()){
                    const auto& r=rails[hit-railSources.begin()];
                    const Handle(Geom_Curve) curve(r.curve.get());
                    uprights.push_back({curve,r.parameters[s-1],r.parameters[s]});
                }
                else uprights.push_back(span(BRepBuilderAPI_MakeEdge(rings[s-1][i].point(0),rings[s][i].point(0)).Edge()));
            }
            for(size_t i=0;i<cuts.size();++i){
                size_t j=(i+1)%cuts.size();
                const auto& a=rings[s-1][i];const auto& b=rings[s][i];
                if((s==1 ? modes[0] : joints[s-1]) || (s+1==count ? modes[1] : joints[s])){
                    add(continuousPanel(rings,sections,s,i,joints,modes,walls,uprights,guided));
                }
                else if(!guided[i] && !guided[j])add(BRepFill::Face(a.edge(),b.edge()));
                else if(a.curve->IsKind(STANDARD_TYPE(Geom_Line)) && b.curve->IsKind(STANDARD_TYPE(Geom_Line)))
                    add(BRepFill::Face(uprights[i].edge(),uprights[j].edge()));
                else {
                    GeomFill_BSplineCurves fill(spline(a),spline(uprights[j]),spline(b),spline(uprights[i]),GeomFill_StretchStyle);
                    add(BRepBuilderAPI_MakeFace(fill.Surface(),tol).Face());
                }
            }
        }
        for(size_t station=1;station+1<count;++station){
            if(!joints[station])continue;
            for(size_t i=0;i<cuts.size();++i){
                auto before=BRep_Tool::Surface(faces[2+(station-1)*cuts.size()+i]);
                auto after=BRep_Tool::Surface(faces[2+station*cuts.size()+i]);
                double a,b,c,d,e,f,g,h;before->Bounds(a,b,c,d);after->Bounds(e,f,g,h);
                for(int k=0;k<=8;++k){
                    gp_Pnt p,q;gp_Vec pu,pv,puu,pvv,puv,qu,qv,quu,qvv,quv;
                    before->D2(a+(b-a)*k/8.,d,p,pu,pv,puu,pvv,puv);
                    after->D2(e+(f-e)*k/8.,g,q,qu,qv,quu,qvv,quv);
                    const auto n1=pu.Crossed(pv),n2=qu.Crossed(qv);
                    require(p.Distance(q)<=tol && n1.Magnitude()>1e-12 && n2.Magnitude()>1e-12 &&
                        n1.Normalized().Dot(n2.Normalized())>1.-5e-9,
                        "Loft cannot match the profile tangents. Check the rails and connections.");
                    if(joints[station]==2){
                        WallFrame incoming(pu,pv,puu,pvv,puv);
                        require(incoming.matches(qu,quu) && incoming.matches(qv,qvv) &&
                            incoming.matches(qu+qv,quu+2*quv+qvv),
                            "Loft cannot match the profile curvature. Check the rails and connections.");
                    }
                }
            }
        }
        sewing.Perform();
        require(sewing.NbFreeEdges()==0 && sewing.NbMultipleEdges()==0 && sewing.SewedShape().ShapeType()==TopAbs_SHELL,
            "Loft panels could not form a closed shell. Check connections and guide rails.");
        auto solid=BRepBuilderAPI_MakeSolid(TopoDS::Shell(sewing.SewedShape())).Solid();
        require(BRepLib::OrientClosedSolid(solid),"Loft shell could not be oriented");
        auto result=std::make_unique<PamatShape>();
        result->value=solid;
        for(const auto& f:faces)
            result->named_faces.emplace_back().Add(sewing.IsModified(f)?sewing.Modified(f):f);
        if(!BRepCheck_Analyzer(result->value,true).IsValid()){
            ShapeFix_Shape fix(result->value);
            fix.SetPrecision(Precision::Confusion());
            fix.SetMaxTolerance(tol);
            fix.Perform();
            result->value=single_solid(fix.Shape(),"Loft");
            for(auto& slot:result->named_faces){
                auto replacement=fix.Context()->Apply(slot.FindKey(1));
                slot.Clear();TopExp::MapShapes(replacement,TopAbs_FACE,slot);
            }
        }
        ShapeUpgrade_UnifySameDomain unify(result->value,true,true,true);
        unify.SetSafeInputMode(true);
        unify.Build();
        result->value=single_solid(unify.Shape(),"Loft");
        TopTools_IndexedMapOfShape finalFaces,named;
        TopExp::MapShapes(result->value,TopAbs_FACE,finalFaces);
        for(auto& slot:result->named_faces){
            TopTools_IndexedMapOfShape mapped;
            for(const auto& original:slot){
                if(finalFaces.Contains(original))mapped.Add(original);
                for(const auto& f:unify.History()->Modified(original))if(finalFaces.Contains(f))mapped.Add(f);
            }
            require(mapped.Extent()==1,"Loft cleanup could not preserve panel ancestry");
            named.Add(mapped.FindKey(1));slot=std::move(mapped);
        }
        require(named.Extent()==finalFaces.Extent(),"Loft cleanup produced an unnamed face");
        validated_volume(result->value);
        require(BRepAlgoAPI_Check(result->value,false,true).IsValid(),"Loft panels intersect. Change the connection points or guide rails.");
        result->index_faces();*output=result.release();
    },error,size);
}
