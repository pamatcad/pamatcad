#include "bridge_internal.hxx"
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <IntCurvesFace_ShapeIntersector.hxx>
#include <gp_Lin.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepPrimAPI_MakeCone.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepTools_History.hxx>
#include <BRep_Builder.hxx>
#include <GCE2d_MakeSegment.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomAPI_PointsToBSplineSurface.hxx>
#include <Geom_BSplineSurface.hxx>
#include <GProp_GProps.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Wire.hxx>
#include <TopoDS_Compound.hxx>
#include "../mesh/cut_with_pins.hxx"
#include <algorithm>
#include <array>
#include <cmath>

namespace {
using namespace pins;

TopoDS_Face triangle(gp_Pnt a, gp_Pnt b, gp_Pnt c) {
    return BRepBuilderAPI_MakeFace(BRepBuilderAPI_MakePolygon(a,b,c,true).Wire(), true).Face();
}

// Fit a thin-plate height field, including the origin. Sample it on a uniform
// grid so the spline keeps linear XY coordinates and can be trimmed in UV.
TopoDS_Face smooth_face(const PinCut& cut, const Point* samples, int n) {
    HeightFit fitHeight(samples,n);
    const auto& uv=fitHeight.uv;
    const auto reach=fitHeight.reach;
    constexpr int steps=24;
    NCollection_Array2<gp_Pnt> grid(1,steps+1,1,steps+1);
    occ::handle<Geom_BSplineSurface> surface;
    auto param = [](gp_Pnt2d p, double scale) { return gp_Pnt2d((1+p.X()*scale)/2,(1+p.Y()*scale)/2); };
    // Compensate for interpolation error between grid nodes at the picks.
    for (int pass=0; pass<6; ++pass) {
        fitHeight.w=fitHeight.rhs;
        fitHeight.solve->Solve(fitHeight.w);
        for (int i=0; i<=steps; ++i) for (int j=0; j<=steps; ++j) {
            double x=2.*i/steps-1, y=2.*j/steps-1;
            const double z=fitHeight.height(x*reach,y*reach);
            grid(i+1,j+1)=cut.at(x*reach,y*reach,z);
        }
        GeomAPI_PointsToBSplineSurface fit;
        fit.Interpolate(grid, Approx_IsoParametric);
        surface=fit.Surface();
        double miss=0;
        for (int i=0; i<=n; ++i) {
            const auto p=param(uv[i],1);
            const auto q=surface->Value(p.X(),p.Y());
            const double error=(i<n?samples[i][2]:0)-gp_Vec(point(cut.origin),q).Dot(cut.axis());
            fitHeight.rhs(i)+=error;
            miss=std::max(miss,std::abs(error));
        }
        if (miss<tol) break;
        if (pass==5) throw std::invalid_argument("Could not fit a smooth surface through the picks");
    }
    BRepBuilderAPI_MakeWire loop;
    for (int i=0; i<n; ++i) {
        auto segment=GCE2d_MakeSegment(param(uv[i],1.015),param(uv[(i+1)%n],1.015)).Value();
        loop.Add(BRepBuilderAPI_MakeEdge(segment,surface).Edge());
    }
    auto face=BRepBuilderAPI_MakeFace(surface,loop.Wire(),true).Face();
    BRepLib::BuildCurves3d(face);
    return face;
}

TopoDS_Shape sheet(const PinCut& cut, const Point* samples, size_t count) {
    bool planar=true;
    std::vector<gp_Pnt> rim;
    for (size_t i=0; i<count; ++i) {
        const auto& p=samples[i];
        planar &= std::abs(p[2])<tol;
        rim.push_back(cut.at(p[0]*1.015,p[1]*1.015,p[2]*1.015));
    }
    if (planar) {
        BRepBuilderAPI_MakePolygon loop;
        for (const auto& p:rim) loop.Add(p);
        loop.Close();
        return BRepBuilderAPI_MakeFace(loop.Wire(),true).Face();
    }
    if (cut.smooth) return smooth_face(cut,samples,count);
    BRepBuilderAPI_Sewing sew(tol);
    for (size_t i=0; i<count; ++i) sew.Add(triangle(point(cut.origin),rim[i],rim[(i+1)%count]));
    sew.Perform();
    return sew.SewedShape();
}

double distance_to_segment(gp_XYZ p,gp_XYZ a,gp_XYZ b) {
    auto e=b-a;
    if (e.SquareModulus()==0) return (p-a).Modulus();
    return (p-a-e*std::clamp(e.Dot(p-a)/e.SquareModulus(),0.,1.)).Modulus();
}

// Discard redundant tessellation edges within a surface span, retaining
// the picks and the bends where the path crosses a sharp edge.
std::vector<Point> controls(const PinCut& cut,const Point* path,size_t n,const Point* samples,size_t count) {
    std::vector<size_t> anchors;
    for (size_t j=0;j<count;++j) {
        size_t closest=0;
        for (size_t i=1;i<n;++i)
            if (point(path[i]).SquareDistance(point(samples[j]))<point(path[closest]).SquareDistance(point(samples[j]))) closest=i;
        anchors.push_back(closest);
    }
    std::sort(anchors.begin(),anchors.end());
    anchors.push_back(anchors.front()+n);
    std::vector<Point> result;
    for (size_t j=1;j<anchors.size();++j) {
        std::vector<std::pair<size_t,size_t>> pending={{anchors[j-1],anchors[j]}};
        while (!pending.empty()) {
            auto [a,b]=pending.back();
            pending.pop_back();
            size_t bend=0;
            double error=cut.limit*0.02;
            for (size_t k=a+1;k<b;++k) {
                double d=distance_to_segment(point(path[k%n]).XYZ(),point(path[a%n]).XYZ(),point(path[b%n]).XYZ());
                if (d>error) { bend=k;error=d; }
            }
            if (!bend) result.push_back(path[a%n]);
            else {
                pending.emplace_back(bend,b);
                pending.emplace_back(a,bend);
            }
        }
    }
    return result;
}

// Trim the guide surface to the exact BRep. Only a single closed wire
// separating the chosen neighbourhood is permitted. A second contact with
// a neighbouring fold is a failure even if it is close to the first wire.
TopoDS_Shape bounded_sheet(const PinCut& cut,const TopoDS_Shape& solid,const Point* path,size_t n,
    const Point* samples,size_t count,std::vector<Point>& seam) {
    auto rim=controls(cut,path,n,samples,count);
    auto tool=sheet(cut,rim.data(),rim.size());
    BRepAlgoAPI_Common trim;
    NCollection_List<TopoDS_Shape> objects,tools;
    objects.Append(tool);
    tools.Append(solid);
    trim.SetArguments(objects);
    trim.SetTools(tools);
    trim.SetNonDestructive(true);
    trim.Build();
    if (!trim.IsDone() || trim.HasErrors()) throw std::invalid_argument("Could not trim the cut to the solid");
    TopTools_IndexedDataMapOfShapeListOfShape owners;
    TopExp::MapShapesAndAncestors(trim.Shape(),TopAbs_EDGE,TopAbs_FACE,owners);
    TopTools_IndexedMapOfShape contacts;
    for (const auto& edge:trim.SectionEdges()) contacts.Add(edge);
    NCollection_List<TopoDS_Shape> edges;
    for (int i=1;i<=owners.Extent();++i) if (owners.FindFromIndex(i).Extent()==1) {
        const auto& edge=owners.FindKey(i);
        if (!contacts.Contains(edge)) throw std::invalid_argument("The cut ends inside the solid. Adjust the boundary picks");
        edges.Append(edge);
    }
    BRepBuilderAPI_MakeWire wire;
    wire.Add(edges);
    if (!wire.IsDone() || !wire.Wire().Closed()) throw std::invalid_argument("The cut must follow one closed wire on the solid");
    std::vector<gp_XYZ> guide;
    for (size_t i=0;i<n;++i) guide.push_back(cut.at(path[i][0],path[i][1],path[i][2]).XYZ());
    auto distance=[&](gp_XYZ p){
        double best=1e100;
        for (size_t i=0;i<n;++i)
            best=std::min(best,distance_to_segment(p,guide[i],guide[(i+1)%n]));
        return best;
    };
    int visited=0;
    for (BRepTools_WireExplorer it(wire.Wire());it.More();it.Next()) {
        auto edge=it.Current();
        ++visited;
        BRepAdaptor_Curve curve(edge);
        // Distance to the guide is 1-Lipschitz. Bound the unsampled portion
        // by half its arc length, subdividing where the margin is narrow.
        std::vector<std::pair<double,double>> todo={{curve.FirstParameter(),curve.LastParameter()}};
        if (edge.Orientation()==TopAbs_REVERSED) std::swap(todo.front().first,todo.front().second);
        while (!todo.empty()) {
            auto [a,b]=todo.back();
            todo.pop_back();
            auto p=curve.Value(a),q=curve.Value(b);
            double length=GCPnts_AbscissaPoint::Length(curve,std::min(a,b),std::max(a,b),tol*0.01);
            double margin=cut.limit-std::max(distance(p.XYZ()),distance(q.XYZ()));
            if (margin<0 || (length>2*margin && length<tol))
                throw std::invalid_argument("Solid seam exceeds 5% of the pick span from the surface path");
            if (length>2*margin || length>cut.limit*0.4) {
                double mid=(a+b)*0.5;
                todo.emplace_back(mid,b);
                todo.emplace_back(a,mid);
            } else seam.push_back({p.X(),p.Y(),p.Z()});
        }
    }
    if (visited!=edges.Extent() || seam.empty())
        throw std::invalid_argument("The cut touches another surface. Move the picks away from the fold");
    for (auto p:guide) {
        double best=1e100;
        for (size_t i=0;i<seam.size();++i)
            best=std::min(best,distance_to_segment(p,point(seam[i]).XYZ(),point(seam[(i+1)%seam.size()]).XYZ()));
        if (best>cut.limit) throw std::invalid_argument("The solid seam misses the selected path by more than 5% of the pick span");
    }
    return trim.Shape();
}

struct Piece {
    TopoDS_Shape shape;
    double size;
    gp_Pnt centre;
};

bool contains(const TopoDS_Shape& solid, gp_Pnt p) {
    return BRepClass3d_SolidClassifier(solid,p,tol).State()==TopAbs_IN;
}

TopoDS_Shape peg(const PinCut& cut, gp_Vec direction, double overlap, double clearance) {
    if (cut.sides) {
        BRepOffsetAPI_ThruSections loft(true,true,tol);
        loft.CheckCompatibility(false);
        for (double z:{-overlap,cut.depth+clearance}) {
            BRepBuilderAPI_MakePolygon loop;
            for (unsigned i=0;i<cut.sides;++i) {
                auto p=cut.corner(i,clearance-z*cut.slope);
                loop.Add(cut.at(p.X(),p.Y(),0).Translated(direction*z));
            }
            loop.Close();
            loft.AddWire(loop.Wire());
        }
        loft.Build();
        if (!loft.IsDone()) throw std::invalid_argument("Could not build the pin profile");
        return loft.Shape();
    }
    const gp_Ax2 axis(point(cut.origin).Translated(direction*(-overlap)),gp_Dir(direction));
    const double length=cut.depth+clearance+overlap;
    const double start=cut.radius+clearance+overlap*cut.slope;
    if (cut.slope==0) return BRepPrimAPI_MakeCylinder(axis,start,length).Shape();
    const double tip=start-length*cut.slope;
    if (tip<=tol) throw std::invalid_argument("Reduce the taper or pin depth to leave a positive tip radius");
    return BRepPrimAPI_MakeCone(axis,start,tip,length).Shape();
}

// Test the entire socket envelope against all outside and cavity walls.
// Since the centre is inside, a disjoint envelope cannot break through.
void fit_depth(PinCut& cut, const TopoDS_Shape& walls, gp_Vec direction, double overlap) {
    BRepExtrema_DistShapeShape distance;
    distance.LoadS1(walls);
    const auto fits=[&]() {
        if (cut.inradius()-cut.depth*cut.slope<=tol ||
            cut.inradius()+cut.offset-(cut.depth+cut.offset)*cut.slope<=tol) return false;
        distance.LoadS2(peg(cut,direction,overlap,cut.offset));
        return distance.Perform() && distance.Value()>10*tol;
    };
    limit_depth(cut,fits);
}

std::unique_ptr<PamatShape> finish_piece(const PamatShape& target, BRepAlgoAPI_Splitter& splitter,
    const TopoDS_Shape& piece, BRepAlgoAPI_BooleanOperation* joint, gp_Vec shift) {
    auto result=std::make_unique<PamatShape>();
    auto shape=joint ? single_solid(joint->Shape(),"Cut with Pins") : piece;
    occ::handle<BRepTools_History> repair;
    try {
        validated_volume(shape);
    } catch (const std::runtime_error&) {
        ShapeFix_Shape fix(shape);
        fix.SetMaxTolerance(tol);
        fix.Perform();
        shape=single_solid(fix.Shape(),"Cut with Pins");
        repair=fix.Context()->History();
    }
    ShapeUpgrade_UnifySameDomain simplify(shape,true,true,false);
    simplify.SetSafeInputMode(true);
    simplify.AllowInternalEdges(false);
    simplify.Build();
    shape=single_solid(simplify.Shape(),"Cut with Pins");
    validated_volume(shape);
    if (repair.IsNull()) repair=simplify.History();
    else repair->Merge(simplify.History());
    gp_Trsf move;
    move.SetTranslation(shift);
    const TopLoc_Location location(move);
    result->value=shape.Moved(location);
    TopTools_IndexedMapOfShape faces, before;
    TopExp::MapShapes(shape,TopAbs_FACE,faces);
    TopExp::MapShapes(piece,TopAbs_FACE,before);
    for (const auto& source:target.named_faces) {
        auto& slot=result->named_faces.emplace_back();
        const auto keep=[&](const TopoDS_Shape& face) {
            const int index=faces.FindIndex(face);
            if (index) slot.Add(faces.FindKey(index).Moved(location));
        };
        const auto follow=[&](const TopoDS_Shape& face) {
            keep(face);
            if (!repair.IsNull()) for (const auto& f:repair->Modified(face)) keep(f);
        };
        const auto split=[&](const TopoDS_Shape& face) {
            if (!before.Contains(face)) return;
            follow(face);
            if (joint) for (const auto& f:joint->Modified(face)) follow(f);
        };
        for (const auto& face:source) {
            split(face);
            for (const auto& f:splitter.Modified(face)) split(f);
        }
    }
    result->historical_slots=target.historical_slots;
    result->generated_parts=target.generated_parts;
    result->index_faces();
    return result;
}
}

extern "C" int pamat_cut_with_pins(PinCut* cut, const PamatShape* source,
    const Point* samples, size_t count,
    const Point* outline, size_t outline_count, void (*boundary)(void*,const Point*,size_t), void* seamContext, void (*sink)(void*,PamatShape*), void* context, char* error, size_t error_size) {
    return checked([&] {
        const auto& target=source->value;
        TopoDS_Compound walls;
        BRep_Builder builder;
        builder.MakeCompound(walls);
        for (TopExp_Explorer it(target,TopAbs_SHELL); it.More(); it.Next()) builder.Add(walls,it.Current());
        // Solid picks are made on the display tessellation, using the same
        // relative deflection as mesh_for_display.
        Bnd_Box bounds;
        BRepBndLib::AddOptimal(target,bounds,false,false);
        const double pickTolerance=std::max(10*tol,std::sqrt(bounds.SquareExtent())*0.0005);
        BRepExtrema_DistShapeShape distance;
        distance.LoadS1(walls);
        for (size_t i=0;i<count;++i) {
            const auto& p=samples[i];
            distance.LoadS2(BRepBuilderAPI_MakeVertex(cut->at(p[0],p[1],p[2])).Vertex());
            if (!distance.Perform() || distance.Value()>pickTolerance)
                throw std::invalid_argument("Pick points on the selected body surface");
        }
        std::vector<Point> seam;
        auto surface=bounded_sheet(*cut,target,outline,outline_count,samples,count,seam);
        boundary(seamContext,seam.data(),seam.size());
        std::vector<gp_XYZ> projected;
        projected.reserve(seam.size());
        for (auto p:seam) {
            gp_Vec d(point(cut->origin),point(p));
            projected.emplace_back(d.Dot(gp_Vec(point(cut->u).XYZ())),d.Dot(gp_Vec(point(cut->v).XYZ())),0.);
        }
        // Keep the trimmed sheet fixed. On a sloped or curved cut the
        // projected centre needs lifting back onto the actual CAD face.
        auto local=cut->pinCentre(projected);
        auto centre=cut->at(local.X(),local.Y(),0.);
        double lift=0.;
        if (local.SquareModulus()>0) {
            IntCurvesFace_ShapeIntersector hits;
            hits.Load(surface,tol);
            double span=std::sqrt(bounds.SquareExtent());
            hits.Perform(gp_Lin(centre,gp_Dir(cut->axis())),-span,span);
            if (!hits.IsDone() || !hits.NbPnt())
                throw std::invalid_argument("The pin centre must lie on the cut surface");
            lift=hits.WParameter(1);
            centre=hits.Pnt(1);
            cut->origin={centre.X(),centre.Y(),centre.Z()};
        }
        if (!contains(target,centre)) throw std::invalid_argument("The centroid must lie inside material");
        BRepAlgoAPI_Splitter splitter;
        NCollection_List<TopoDS_Shape> objects, tools;
        objects.Append(target);
        tools.Append(surface);
        splitter.SetArguments(objects);
        splitter.SetTools(tools);
        splitter.SetNonDestructive(true);
        splitter.SetToFillHistory(true);
        splitter.Build();
        TopTools_IndexedMapOfShape solids;
        if (splitter.IsDone() && !splitter.HasErrors()) TopExp::MapShapes(splitter.Shape(),TopAbs_SOLID,solids);
        if (solids.Extent()<2) throw std::invalid_argument("The local cut does not separate the body. Add points around the outline");
        std::vector<Piece> pieces;
        for (const auto& solid:solids) {
            Bnd_Box box;
            BRepBndLib::AddOptimal(solid,box,false,false);
            GProp_GProps props;
            BRepGProp::VolumeProperties(solid,props);
            pieces.push_back({solid,box.SquareExtent(),props.CentreOfMass()});
        }
        // Avoid reordering equal halves on numerical noise in their bounds.
        const double quantum=std::max(1e-12,bounds.SquareExtent()*1e-12);
        for (auto& piece:pieces) piece.size=std::round(piece.size/quantum);
        std::sort(pieces.begin(),pieces.end(),[](const Piece& a,const Piece& b) {
            if (a.size!=b.size) return a.size>b.size;
            for (int i=1;i<=3;++i)
                if (a.centre.Coord(i)!=b.centre.Coord(i)) return a.centre.Coord(i)<b.centre.Coord(i);
            return false;
        });
        const auto side=[&](double sign) {
            auto probe=centre.Translated(cut->axis()*(sign*std::max(20*tol,cut->radius*1e-5)));
            for (size_t i=0;i<pieces.size();++i) if (contains(pieces[i].shape,probe)) return i;
            throw std::invalid_argument("The cut must separate the material at its centre");
        };
        const size_t above=side(1), below=side(-1);
        if (above==below) throw std::invalid_argument("Cut does not separate the centre");
        size_t pin=std::max(above,below), socket=std::min(above,below);
        if (cut->reverse) std::swap(pin,socket);
        gp_Vec direction=cut->axis()*(socket==above ? 1. : -1.);
        // Extend the tools behind the joint to meet all sloping triangles.
        double overlap=20*tol;
        for (size_t i=0;i<count;++i)
            overlap=std::max(overlap,(lift-samples[i][2])*(socket==above ? 1. : -1.)+20*tol);
        fit_depth(*cut,walls,direction,overlap);
        gp_Vec pinShift;
        std::vector<std::unique_ptr<PamatShape>> results;
        for (size_t i=0;i<pieces.size();++i) {
            const auto& piece=pieces[i];
            std::unique_ptr<BRepAlgoAPI_BooleanOperation> joint;
            if (i==pin || i==socket) {
                if (i==pin) joint=std::make_unique<BRepAlgoAPI_Fuse>();
                else joint=std::make_unique<BRepAlgoAPI_Cut>();
                NCollection_List<TopoDS_Shape> parts, connectors;
                parts.Append(piece.shape);
                connectors.Append(peg(*cut,direction,overlap,i==pin ? 0. : cut->offset));
                joint->SetArguments(parts);
                joint->SetTools(connectors);
                joint->SetNonDestructive(true);
                joint->SetToFillHistory(true);
                joint->Build();
                if (!joint->IsDone() || joint->HasErrors()) throw std::invalid_argument("Could not form the pin and socket");
            }
            const bool positive=i==above || (i!=below && gp_Vec(centre,piece.centre).Dot(cut->axis())>0);
            auto shift=cut->axis()*(i==0 ? 0. : (positive ? 2. : -2.)*cut->depth);
            if (i==pin) pinShift=shift;
            results.push_back(finish_piece(*source,splitter,piece.shape,joint.get(),shift));
        }
        // Return the displayed base and tip direction once the fitting frame is no longer needed.
        const auto base=centre.Translated(pinShift);
        cut->origin={base.X(),base.Y(),base.Z()};
        cut->normal={direction.X(),direction.Y(),direction.Z()};
        for (auto& result:results) sink(context,result.release());
    },error,error_size);
}
