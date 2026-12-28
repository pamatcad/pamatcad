#include "bridge_internal.hxx"
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRep_Tool.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <gp_Circ.hxx>
#include <gp_Cylinder.hxx>
#include <memory>
#include <cmath>

TopoDS_Shape construction_subshape(const PamatShape* body,bool vertex,size_t id,const size_t* slots,size_t count) {
    const auto kind=vertex?TopAbs_VERTEX:TopAbs_EDGE;
    TopTools_IndexedMapOfShape shapes;TopExp::MapShapes(body->value,kind,shapes);TopoDS_Shape selected;
    if(count) {
        for(const auto& candidate:shapes) {
            bool match=true;
            for(size_t i=0;i<count&&match;++i) {
                bool contains=false;
                for(const auto& face:body->named_faces.at(slots[i])) {
                    TopTools_IndexedMapOfShape boundary;TopExp::MapShapes(face,kind,boundary);
                    if(boundary.Contains(candidate))contains=true;
                }
                match=contains;
            }
            if(match) {
                if(!selected.IsNull())throw std::invalid_argument("Construction reference is ambiguous after recomputation; select it again");
                selected=candidate;
            }
        }
    } else if(id<static_cast<size_t>(shapes.Extent()))selected=shapes.FindKey(id+1);
    if(selected.IsNull())throw std::invalid_argument("Construction reference is no longer available");
    return selected;
}
extern "C" int pamat_construction_subshape(const PamatShape* body,bool vertex,size_t id,const size_t* slots,size_t count,
    PamatShape** output,double* position,void(*sink)(void*,size_t),void* context,char* error,size_t error_size) {
    return checked([&] {
        const auto selected=construction_subshape(body,vertex,id,slots,count);
        for(int i=1;i<=body->faces.Extent();++i) {
            TopTools_IndexedMapOfShape boundary;TopExp::MapShapes(body->faces.FindKey(i),vertex?TopAbs_VERTEX:TopAbs_EDGE,boundary);
            if(boundary.Contains(selected))sink(context,body->selectable_slots[i]);
        }
        if(vertex) { const auto p=BRep_Tool::Pnt(TopoDS::Vertex(selected));for(int i=1;i<=3;++i)position[i-1]=p.Coord(i); }
        else { auto result=std::make_unique<PamatShape>();result->value=selected;*output=result.release(); }
    },error,error_size);
}
extern "C" int pamat_construction_path(const PamatShape* const* curves,size_t count,bool reverse,double percentage,
    bool tangent,bool line,bool natural,double* pose,double* start,double* length,char* error,size_t error_size) {
    return checked([&] {
        std::vector<TopoDS_Edge> edges;
        for(size_t i=0;i<count;++i)edges.push_back(TopoDS::Edge(curves[i]->value));
        // Display edge samples use increasing curve parameters, regardless of face winding.
        if(natural && edges.size()==1)edges.front().Orientation(TopAbs_FORWARD);
        if(line && (edges.size()!=1 || BRepAdaptor_Curve(edges[0]).GetType()!=GeomAbs_Line))
            throw std::invalid_argument("Select a finite straight line");
        bool closed=false;
        sample_path(edges,reverse,tangent,true,nullptr,0,nullptr,length,&closed);
        double distance=*length*percentage/100.,zero=0.;double first[6];
        sample_path(edges,reverse,tangent,true,&distance,1,pose,length,&closed);
        sample_path(edges,reverse,false,false,&zero,1,first,length,&closed);
        std::copy(first,first+3,start);
    },error,error_size);
}
extern "C" int pamat_construction_circle(const PamatShape* shape,size_t slot,bool face_input,bool allow_planar,double* frame,double* radius,char* error,size_t error_size) {
    return checked([&] {
        gp_Ax2 axes;
        if(face_input) {
            const auto& faces=shape->named_faces.at(slot);
            if(faces.Extent()!=1)throw std::invalid_argument("Select one face");
            const auto face=TopoDS::Face(faces.FindKey(1));
            BRepAdaptor_Surface surface(face);
            if(surface.GetType()==GeomAbs_Cylinder) {
                auto c=surface.Cylinder();axes=c.Position().Ax2();*radius=c.Radius();
            } else if(allow_planar && surface.GetType()==GeomAbs_Plane) {
                TopTools_IndexedMapOfShape edges;TopExp::MapShapes(face,TopAbs_EDGE,edges);
                if(edges.IsEmpty())throw std::invalid_argument("Select a circular planar face or a cylindrical face");
                for(int i=1;i<=edges.Extent();++i) {
                    BRepAdaptor_Curve curve(TopoDS::Edge(edges.FindKey(i)));
                    if(curve.GetType()!=GeomAbs_Circle)throw std::invalid_argument("Select a circular planar face or a cylindrical face");
                    const auto circle=curve.Circle();
                    if(i==1) {axes=circle.Position();*radius=circle.Radius();}
                    else if(axes.Location().Distance(circle.Location())>Precision::Confusion() ||
                        !axes.Direction().IsParallel(circle.Axis().Direction(),Precision::Angular()))
                        throw std::invalid_argument("The face has no unique circular axis; select a circular edge");
                }
            } else throw std::invalid_argument(allow_planar?"Select a circular planar face or a cylindrical face":"Select a cylindrical face");
        } else {
            BRepAdaptor_Curve curve(TopoDS::Edge(shape->value));
            if(curve.GetType()!=GeomAbs_Circle)throw std::invalid_argument("Select a circular curve");
            auto c=curve.Circle();axes=c.Position();*radius=c.Radius();
        }
        for(int i=1;i<=3;++i){frame[i-1]=axes.Location().Coord(i);frame[i+2]=axes.XDirection().Coord(i);frame[i+5]=axes.YDirection().Coord(i);frame[i+8]=axes.Direction().Coord(i);}
    },error,error_size);
}

extern "C" int pamat_pattern_path(const PamatShape* const* curves, size_t count, bool reverse,
    bool tangent, const double* distances, size_t samples, double* poses, double* length,
    bool* closed, char* error, size_t error_size) {
    return checked([&] {
        std::vector<TopoDS_Edge> edges;
        for (size_t i = 0; i < count; ++i) edges.push_back(TopoDS::Edge(curves[i]->value));
        sample_path(edges, reverse, tangent, false, distances, samples, poses, length, closed);
    }, error, error_size);
}
