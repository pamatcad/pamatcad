#include "bridge_internal.hxx"
#include <BRepAlgoAPI_Section.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <gp_Pln.hxx>

// Keep machining tolerance independent of display mesh quality and camera scale.
extern "C" int pamat_cam_curves(const PamatShape* shape, int mode, size_t index,
        const double* origin, const double* normal,
        void (*sink)(void*, const double*, size_t), void* context,
        char* error, size_t error_size) {
    return checked([&] {
        TopTools_IndexedMapOfShape edges;
        if (mode == 0) {
            TopExp::MapShapes(shape->value, TopAbs_EDGE, edges);
            if (index >= size_t(edges.Extent())) throw std::runtime_error("Missing contour edge");
        } else if (mode == 1) {
            const auto& faces = shape->named_faces.at(index);
            if (faces.Extent() != 1) throw std::runtime_error("Ambiguous machining face");
            TopExp::MapShapes(faces.FindKey(1), TopAbs_EDGE, edges);
        } else {
            const gp_Pln plane(gp_Pnt(origin[0],origin[1],origin[2]),gp_Dir(normal[0],normal[1],normal[2]));
            BRepAlgoAPI_Section section(shape->value,plane,false);
            section.SetNonDestructive(true);
            section.Build();
            if (!section.IsDone()) throw std::runtime_error("Stock section failed");
            TopExp::MapShapes(section.Shape(),TopAbs_EDGE,edges);
        }
        for (int i=1; i<=edges.Extent(); ++i) {
            if (mode == 0 && size_t(i-1) != index) continue;
            const auto& edge = TopoDS::Edge(edges.FindKey(i));
            if (BRep_Tool::Degenerated(edge)) continue;
            BRepAdaptor_Curve curve(edge);
            GCPnts_QuasiUniformDeflection samples(curve,0.005);
            if (!samples.IsDone() || samples.NbPoints()<2) throw std::runtime_error("Cannot sample machining curve");
            std::vector<double> points;
            for (int j=1; j<=samples.NbPoints(); ++j) {
                const auto p=samples.Value(j);
                points.insert(points.end(),{p.X(),p.Y(),p.Z()});
            }
            sink(context,points.data(),points.size()/3);
        }
    },error,error_size);
}
