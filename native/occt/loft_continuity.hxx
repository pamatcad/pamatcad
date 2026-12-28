// Implementation shared only by the Loft builder. Each panel interpolates two
// profile spans. Longitudinal Bezier derivatives prescribe its end conditions.
using Surface = Handle(Geom_Surface);
using RingSet = std::vector<std::vector<Span>>;
using Poles = std::array<gp_XYZ,6>;

std::vector<Surface> supportSurfaces(const Section& section,std::vector<Span>& ring,
    const PamatShape* const* shapes,const size_t* slots,size_t count,const PamatShape* const* edges) {
    std::vector<TopoDS_Face> faces;
    std::vector<int> senses(count,0);
    for(size_t k=0;k<count;++k){
        if(edges && !shapes[k]) {
            faces.emplace_back(); // Sketch segment of a mixed path.
            continue;
        }
        const auto& names=shapes[k]->named_faces.at(slots[k]);
        require(names.Extent()==1,"Loft support face is missing or ambiguous");
        const auto face=TopoDS::Face(names.FindKey(1));
        if(edges) {
            // Path sections already identify the exact topological edge. A
            // coincident edge on a different face is not an adjoining wall.
            TopTools_IndexedMapOfShape boundary;
            // Use the trim orientation relative to the underlying surface normal.
            // Neither reversing a section nor flipping a face changes its outside.
            TopExp::MapShapes(face.Oriented(TopAbs_FORWARD),TopAbs_EDGE,boundary);
            const auto edge=TopoDS::Edge(edges[k]->value);
            const int index=boundary.FindIndex(edge);
            require(index && !BRep_Tool::IsClosed(edge,face),
                "Pick an adjoining face of the selected Loft edge");
            const auto orientation=boundary.FindKey(index).Orientation();
            if(orientation==TopAbs_FORWARD)senses[k]=1;
            if(orientation==TopAbs_REVERSED)senses[k]=-1;
            faces.push_back(face);
            continue;
        }
        BRepAdaptor_Surface surface(face);
        require(surface.GetType()!=GeomAbs_Plane || (!surface.Plane().Axis().Direction().IsParallel(section.plane.Axis().Direction(),knotTol) || surface.Plane().Distance(section.plane.Location())>tol),
            "Select the adjacent wall as Loft support, not the profile cap");
        faces.push_back(face);
    }
    std::vector<bool> used(count,false);
    std::vector<Surface> result;
    for(Span& edge:ring){
        if(edges) {
            const auto& face=faces.at(edge.source);
            edge.wallSense=senses[edge.source];
            result.push_back(face.IsNull()?Surface{}:BRep_Tool::Surface(face));
            used[edge.source]=true;
            continue;
        }
        Surface match;
        for(size_t k=0;k<count;++k){
            const auto surface=BRep_Tool::Surface(faces[k]);
            bool onBoundary=true;
            for(double u:{0.125,0.5,0.875}){
                GeomAPI_ProjectPointOnSurf projection(edge.point(u),surface);
                if(!projection.NbPoints() || projection.LowerDistance()>tol){onBoundary=false;break;}
                double a,b;projection.LowerDistanceParameters(a,b);
                if(BRepClass_FaceClassifier(faces[k],gp_Pnt2d(a,b),tol).State()!=TopAbs_ON){onBoundary=false;break;}
            }
            if(onBoundary){
                require(match.IsNull(),"Loft profile has ambiguous adjacent support faces");
                match=surface;used[k]=true;
            }
        }
        require(!match.IsNull(),"Select adjacent support faces along the entire Loft profile boundary");
        result.push_back(match);
    }
    require(std::all_of(used.begin(),used.end(),[](bool v){return v;}),"A selected Loft support face does not share the profile boundary");
    return result;
}

struct WallFrame {
    gp_XYZ normal,du,dv,duu,dvv,duv;
    WallFrame(const Surface& surface,const gp_Pnt& p) {
        GeomAPI_ProjectPointOnSurf projection(p,surface);
        require(projection.NbPoints() && projection.LowerDistance()<tol,"Loft profile leaves its support face");
        double u,v;projection.LowerDistanceParameters(u,v);
        gp_Pnt q;gp_Vec a,b,aa,bb,ab;
        surface->D2(u,v,q,a,b,aa,bb,ab);
        *this=WallFrame(a,b,aa,bb,ab);
    }
    WallFrame(const gp_Vec& a,const gp_Vec& b,const gp_Vec& aa,const gp_Vec& bb,const gp_Vec& ab) {
        du=a.XYZ();dv=b.XYZ();duu=aa.XYZ();dvv=bb.XYZ();duv=ab.XYZ();
        normal=du.Crossed(dv);
        require(normal.Modulus()>1e-12,"Loft support is singular at the profile");
        normal.Normalize();
    }
    // Normal component of acceleration from the second fundamental form.
    double curvature(const gp_XYZ& velocity) const {
        double det=du.Crossed(dv).Dot(normal);
        double a=velocity.Crossed(dv).Dot(normal)/det;
        double b=du.Crossed(velocity).Dot(normal)/det;
        return normal.Dot(duu*a*a+duv*(2*a*b)+dvv*b*b);
    }
    bool matches(const gp_Vec& d,const gp_Vec& second) const {
        return std::abs(normal.Dot(second.XYZ())-curvature(d.XYZ())) <= 1e-5*d.SquareMagnitude();
    }
};

// Meet one or both wall constraints. At a sharp profile corner the two
// neighboring panels share the intersection tangent and the same acceleration.
gp_XYZ constrain(gp_XYZ value,const std::vector<WallFrame>& frames,const gp_XYZ* velocity=nullptr) {
    if(frames.empty())return value;
    auto target=[&](const WallFrame& f){return velocity?f.curvature(*velocity):0.;};
    const auto& a=frames.front();
    value+=a.normal*(target(a)-a.normal.Dot(value));
    if(frames.size()>1){
        const auto& b=frames.back();
        gp_XYZ independent=b.normal-a.normal*b.normal.Dot(a.normal);
        double residual=target(b)-b.normal.Dot(value);
        if(independent.SquareModulus()>1e-12)value+=independent*(residual/independent.SquareModulus());
        else require(std::abs(residual)<1e-6*(1+value.Modulus()),"Incompatible Loft curvature at the support corner");
    }
    return value;
}

struct EndJet {gp_XYZ p,d,a;};
Poles bezier(const EndJet& a,const EndJet& b) {
    return {a.p,a.p+a.d/5,a.p+a.d*0.4+a.a/20,b.p-b.d*0.4+b.a/20,b.p-b.d/5,b.p};
}

// Approximate the six transverse Bezier control curves together, so all rows
// have one U knot vector. V remains polynomial of degree five before guiding.
class TransverseRows final : public AdvApprox_EvaluatorFunction {
public:
    std::function<Poles(double)> rows;
    explicit TransverseRows(std::function<Poles(double)> f): rows(std::move(f)) {}
    void Evaluate(int*,double range[2],double* u,int* order,double* out,int* error) override {
        *error=0;
        Poles values;
        if(*order==0)values=rows(*u);
        else if(*order==1 || *order==2){
            // A centered stencil in the interior, and one-sided
            // derivatives at a knot. The fit needs accurate boundary curvature.
            const double h=std::min(0.0002,(range[1]-range[0])/8);
            int sign=(*u+2*h>range[1])?-1:1;
            bool centered=(*u-2*h>=range[0] && *u+2*h<=range[1]);
            const std::array<double,5> weights=(*order==1)?
                (centered?std::array<double,5>{1,-8,0,8,-1}:std::array<double,5>{-25,48,-36,16,-3}):
                (centered?std::array<double,5>{-1,16,-30,16,-1}:std::array<double,5>{35,-104,114,-56,11});
            const double scale=(*order==1?(centered?1:sign)/h:1/(h*h))/12;
            const auto base=rows(*u);
            for(int j=0;j<5;++j){
                auto sample=rows(std::clamp(*u+(centered?j-2:sign*j)*h,range[0],range[1]));
                for(size_t i=0;i<6;++i)values[i]+=(sample[i]-base[i])*(weights[j]*scale);
            }
        }else{*error=1;return;}
        for(size_t i=0;i<6;++i)for(int k=1;k<=3;++k)*out++=values[i].Coord(k);
    }
};

TopoDS_Face continuousPanel(const RingSet& rings,const std::vector<Section>& sections,size_t band,
    size_t panel,const int* joints,const int* modes,const std::array<std::vector<Surface>,2>& walls,
    const std::vector<Span>& seams,const std::vector<bool>& guided,const double* strengths) {
    const size_t count=rings.size(),n=seams.size(),next=(panel+1)%n;
    const std::array<size_t,2> corners{panel,next};
    std::array<int,2> mode{band==1?modes[0]:0,band+1==count?modes[1]:0};
    for(size_t end=0;end<2;++end) {
        if(!mode[end] || walls[end].empty() || walls[end][panel].IsNull())continue;
        if(mode[end]==1)mode[end]=2;
        if(mode[end]==4)mode[end]=3;
    }
    auto position=[&](size_t s,double u){return rings[s][panel].point(u).XYZ();};
    auto raw=[&](size_t s,double u){
        if(s>0 && s+1<count && joints[s])return position(s+1,u)-position(s-1,u);
        return position(band,u)-position(band-1,u);
    };
    auto frames=[&](size_t end,double u,bool corner){
        std::vector<WallFrame> result;
        if(mode[end]!=2 && mode[end]!=3)return result;
        const auto point=gp_Pnt(position(band-1+end,u));
        result.emplace_back(walls[end][panel],point);
        if(corner){
            const auto& row=walls[end];
            // Open rows have one more seam than panel and no wraparound.
            if(row.size()<n && (u==0 ? panel==0 : panel+1==row.size()))return result;
            const size_t neighbor=u==0?(panel+n-1)%n:next;
            // At a mixed joint both panels must use the sketch extension.
            // The fitted edge is still checked against its wall below.
            if(row[neighbor].IsNull())result.clear();
            else if(row[neighbor]!=row[panel])result.emplace_back(row[neighbor],point);
        }
        return result;
    };
    auto direction=[&](size_t end,double u,gp_XYZ d,const std::vector<WallFrame>& frame,bool onRail){
        if(mode[end] && frame.empty()){
            const auto normal=sections[band-1+end].plane.Axis().Direction().XYZ();
            gp_Vec travel(sections[band-1].center,sections[band].center);
            d=normal*(travel.XYZ().Dot(normal)>=0?1.:-1.);
        }else{
            d=constrain(d,frame);
            const auto& edge=rings[band-1+end][panel];
            if(!onRail && frame.size()==1 && edge.wallSense){
                // Across opposite walls the chord projects to zero or along
                // the profile. Leave the first trim and arrive at the second.
                const auto tangent=edge.curve->DN(edge.a+(edge.b-edge.a)*u,1).XYZ();
                const auto outward=tangent.Crossed(frame.front().normal)*edge.wallSense;
                if(outward.Modulus()>1e-12 && std::abs(d.Dot(outward))<=tol*outward.Modulus())
                    d=outward.Normalized()*(end?-1.:1.);
            }
        }
        require(d.Modulus()>tol,"Loft has no transverse tangent at a connection");
        return d.Normalized();
    };
    auto sharedCurvature=[&](size_t end){
        const size_t s=band-1+end;
        return mode[end]==4 || (s>0 && s+1<count && joints[s]==2);
    };
    // Estimate a single curvature vector from the neighboring chords in arc
    // length units. Each span converts it to its own parameter speed squared.
    auto curvature=[&](size_t end,double u){
        if(mode[end]==4)return gp_XYZ(0,0,0);
        const size_t s=band-1+end;
        const auto incoming=position(s,u)-position(s-1,u);
        const auto outgoing=position(s+1,u)-position(s,u);
        require(incoming.Modulus()>tol && outgoing.Modulus()>tol,"Collapsed span at a G2 Loft profile");
        return (outgoing.Normalized()-incoming.Normalized())*(2./(incoming.Modulus()+outgoing.Modulus()));
    };
    std::array<std::array<EndJet,2>,2> vertex;
    for(size_t k=0;k<2;++k){
        const size_t corner=corners[k];
        double chord=(position(band,k)-position(band-1,k)).Modulus();
        for(size_t end=0;end<2;++end){
            auto& jet=vertex[k][end];
            jet.p=position(band-1+end,k);
            const auto frame=frames(end,k,true);
            gp_XYZ d=raw(band-1+end,k),acc(0,0,0);
            double speed=chord*(strengths?strengths[band-1+end]:1.);
            if(guided[corner]){
                const Span& rail=seams[corner];
                gp_Pnt p;gp_Vec v,a;
                auto segment=spline(rail);
                segment->D2(end?segment->LastParameter():segment->FirstParameter(),p,v,a);
                const double range=segment->LastParameter()-segment->FirstParameter();
                d=v.XYZ()*range;speed=d.Modulus();acc=a.XYZ()*range*range;
            }
            jet.d=direction(end,k,d,frame,guided[corner])*speed;
            if(guided[corner])require((jet.d-d).Modulus()<tol*(1+speed),"Loft rail conflicts with the end tangent");
            jet.a=acc;
        }
        for(size_t end=0;end<2;++end){
            auto& jet=vertex[k][end];
            if(!guided[corner]){
                gp_XYZ cubic=(vertex[k][1].p-vertex[k][0].p)*6-vertex[k][end].d*4-vertex[k][1-end].d*2;
                jet.a=cubic*(end?-1.:1.);
            }
            if(sharedCurvature(end)){
                if(!guided[corner])jet.a=curvature(end,k)*jet.d.SquareModulus();
                else if(mode[end]==4){
                    require(jet.a.Crossed(jet.d.Normalized()).Modulus()<=1e-5*jet.d.SquareModulus(),
                        "Loft rail conflicts with the straight extension curvature");
                }
            }else if(mode[end]==3){
                const auto frame=frames(end,k,true);
                const auto a=frame.empty() && !guided[corner] ? gp_XYZ(0,0,0) : constrain(jet.a,frame,&jet.d);
                if(guided[corner])require((a-jet.a).Modulus()<tol*(1+jet.d.SquareModulus()),"Loft rail conflicts with the end curvature");
                jet.a=a;
            }
        }
    }

    TransverseRows transverse([&](double u){
        if(u<=0)return bezier(vertex[0][0],vertex[0][1]);
        if(u>=1)return bezier(vertex[1][0],vertex[1][1]);
        std::array<EndJet,2> jets;
        double chord=(position(band,u)-position(band-1,u)).Modulus();
        std::array<std::vector<WallFrame>,2> frame;
        for(size_t end=0;end<2;++end){
            size_t s=band-1+end;
            jets[end].p=position(s,u);frame[end]=frames(end,u,false);
            auto d=raw(s,u).Normalized();
            double speed=chord;
            for(size_t k=0;k<2;++k){
                double w=k?u:1-u;
                const auto& v=vertex[k][end].d;
                d+=(v.Normalized()-raw(s,k).Normalized())*w;
                if(guided[corners[k]])
                    speed+=w*(v.Modulus()-(position(band,k)-position(band-1,k)).Modulus());
            }
            // Fade influence at a rail so its prescribed derivatives stay exact.
            if(strengths){
                double free=guided[panel] ? (guided[next]?4*u*(1-u):u) : (guided[next]?1-u:1.);
                speed*=1.+free*(strengths[s]-1.);
            }
            jets[end].d=direction(end,u,d,frame[end],false)*speed;
        }
        for(size_t end=0;end<2;++end){
            if(sharedCurvature(end)){
                const auto tangent=jets[end].d.Normalized();
                auto kappa=curvature(end,u);
                double along=0;
                for(size_t k=0;k<2;++k){
                    if(!guided[corners[k]])continue;
                    const auto& v=vertex[k][end];
                    const auto t=v.d.Normalized();
                    const auto prescribed=v.a/v.d.SquareModulus();
                    const auto base=curvature(end,k);
                    const auto residual=prescribed-base;
                    const double w=k?u:1-u;
                    kappa+=(residual-t*residual.Dot(t))*w;
                    along+=residual.Dot(t)*w;
                }
                jets[end].a=(kappa+tangent*along)*jets[end].d.SquareModulus();
                continue;
            }
            double sign=end?-1.:1.;
            gp_XYZ a=((jets[1].p-jets[0].p)*6-jets[end].d*4-jets[1-end].d*2)*sign;
            for(size_t k=0;k<2;++k){
                const auto& v=vertex[k];
                gp_XYZ baseline=((v[1].p-v[0].p)*6-v[end].d*4-v[1-end].d*2)*sign;
                a+=(v[end].a-baseline)*(k?u:1-u);
            }
            jets[end].a=mode[end]==3?constrain(a,frame[end],&jets[end].d):a;
        }
        return bezier(jets[0],jets[1]);
    });
    Handle(NCollection_HArray1<double>) tolerances=new NCollection_HArray1<double>(1,6);
    tolerances->Init(tol*0.02);
    AdvApprox_ApproxAFunction fit(0,0,6,{},{},tolerances,0.,1.,GeomAbs_C2,12,100,transverse);
    require(fit.IsDone(),"Could not fit Loft end conditions to modeling tolerance");
    NCollection_Array2<gp_Pnt> controls(1,fit.NbPoles(),1,6);
    for(int j=1;j<=6;++j){
        NCollection_Array1<gp_Pnt> row(1,fit.NbPoles());fit.Poles(j,row);
        for(int i=1;i<=fit.NbPoles();++i)controls(i,j)=row(i);
    }
    NCollection_Array1<double> vk(1,2);vk(1)=0;vk(2)=1;
    NCollection_Array1<int> vm(1,2);vm.Init(6);
    Handle(Geom_BSplineSurface) surface=new Geom_BSplineSurface(controls,fit.Knots()->Array1(),vk,
        fit.Multiplicities()->Array1(),vm,fit.Degree(),5);

    // Add each rail's deviation from the Hermite seam. Boundary derivatives
    // are already shared with the rail. The corrections vanish at both ends.
    if(guided[panel] || guided[next]){
        GeomFill_Profiler profiler;
        for(int i=1;i<=surface->NbUPoles();++i){
            NCollection_Array1<gp_Pnt> v(1,6);
            for(int j=1;j<=6;++j)v(j)=controls(i,j);
            profiler.AddCurve(new Geom_BezierCurve(v));
        }
        for(size_t k=0;k<2;++k)if(guided[corners[k]]){
            auto curve=spline(seams[corners[k]]);
            if(curve->IsRational()){
                GeomConvert_ApproxCurve approx(curve,tol*0.02,GeomAbs_C2,100,12);
                require(approx.IsDone(),"Could not fit the Loft rail to modeling tolerance");
                curve=approx.Curve();
            }
            profiler.AddCurve(curve);
        }
        profiler.Perform(Precision::PConfusion());
        NCollection_Array1<double> knots(1,profiler.NbKnots());
        NCollection_Array1<int> mult(1,profiler.NbKnots());
        profiler.KnotsAndMults(knots,mult);
        NCollection_Array2<gp_Pnt> net(1,fit.NbPoles(),1,profiler.NbPoles());
        NCollection_Array1<gp_Pnt> row(1,profiler.NbPoles());
        for(int i=1;i<=fit.NbPoles();++i){
            profiler.Poles(i,row);
            for(int j=1;j<=row.Length();++j)net(i,j)=row(j);
        }
        int guide=fit.NbPoles();
        for(size_t k=0;k<2;++k)if(guided[corners[k]]){
            profiler.Poles(++guide,row);
            const int side=k?fit.NbPoles():1;
            for(int j=1;j<=row.Length();++j){
                const gp_XYZ diff=row(j).XYZ()-net(side,j).XYZ();
                for(int i=1;i<=fit.NbPoles();++i){
                    // Greville abscissae reproduce a linear U blending function.
                    double u=0;
                    for(int t=1;t<=fit.Degree();++t)u+=surface->UKnotSequence()(i+t);
                    u/=fit.Degree();
                    net(i,j).ChangeCoord()+=diff*(k?u:1-u);
                }
            }
        }
        surface=new Geom_BSplineSurface(net,fit.Knots()->Array1(),knots,fit.Multiplicities()->Array1(),mult,fit.Degree(),profiler.Degree());
    }
    // Check the fitted surface, including rail correction, in physical units.
    // The three tangent directions also test the mixed second fundamental form.
    double umin,umax,vmin,vmax;surface->Bounds(umin,umax,vmin,vmax);
    for(size_t end=0;end<2;++end)if(mode[end]){
        for(int sample=0;sample<=8;++sample){
            double u=umin+(umax-umin)*sample/8.;
            gp_Pnt p;gp_Vec du,dv,duu,dvv,duv;
            surface->D2(u,end?vmax:vmin,p,du,dv,duu,dvv,duv);
            if(mode[end]==1 || mode[end]==4){
                const auto normal=sections[band-1+end].plane.Axis().Direction();
                require(dv.Magnitude()>tol && dv.Normalized().Crossed(normal).Magnitude()<1e-4,
                    "Loft rail conflicts with the normal end condition");
                if(mode[end]==4)require(dvv.Crossed(normal).Magnitude()<=1e-5*dv.SquareMagnitude(),
                    "Loft cannot match the straight extension curvature");
                continue;
            }
            const WallFrame wall(walls[end][panel],p);
            const gp_Vec normal=du.Crossed(dv);
            require(normal.Magnitude()>1e-12 && normal.Normalized().XYZ().Crossed(wall.normal).Modulus()<1e-4,
                "Loft could not match the support tangent plane");
            if(mode[end]==3){
                require(wall.matches(du,duu) && wall.matches(dv,dvv) && wall.matches(du+dv,duu+2*duv+dvv),
                    "Loft could not match the support curvature");
            }
        }
    }
    return BRepBuilderAPI_MakeFace(surface,tol).Face();
}
