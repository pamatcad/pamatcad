#include "bridge_internal.hxx"
#include <BOPAlgo_Builder.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <gp_Pln.hxx>
#include <BRepAlgoAPI_Section.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <GeomConvert_BSplineCurveToBezierCurve.hxx>
#include <Geom_BezierCurve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <TopExp.hxx>
#include <TopoDS.hxx>
#include <algorithm>
#include <cmath>

namespace {
using Edges = std::vector<TopoDS_Edge>;
constexpr double tol = 1e-7;

Edges input_edges(const PamatShape* const* input, size_t count, Bnd_Box& bounds) {
    Edges edges;
    for (size_t i = 0; i < count; ++i) {
        edges.push_back(TopoDS::Edge(input[i]->value));
        BRepBndLib::AddOptimal(edges.back(), bounds, false, false);
    }
    bool closed;
    double length;
    order_path(edges, false, &closed, &length);
    return edges;
}

std::vector<TopoDS_Shape> curtains(const Edges& edges, const gp_Vec& direction) {
    gp_Trsf shift;
    shift.SetTranslation(-direction);
    std::vector<TopoDS_Shape> faces;
    for (const auto& edge : edges) {
        auto start = BRepBuilderAPI_Transform(edge, shift, true).Shape();
        faces.push_back(BRepPrimAPI_MakePrism(start, direction * 2., false, true).Shape());
    }
    return faces;
}

// The splitter compares distinct edges. Split a spline into injective pieces
// for validation only. Ordered control points along a chord guarantee a
// monotone projection, including for positive rational weights.
void monotone_parts(const Handle(Geom_BezierCurve)& curve, Edges& pieces, int depth = 0) {
    const gp_Vec chord(curve->StartPoint(), curve->EndPoint());
    bool monotone = chord.Magnitude() > tol;
    for (int i = 2; monotone && i <= curve->NbPoles(); ++i)
        monotone = chord.Dot(gp_Vec(curve->Pole(i-1), curve->Pole(i))) >= 0.;
    if (monotone) {
        pieces.push_back(BRepBuilderAPI_MakeEdge(curve).Edge());
        return;
    }
    if (depth >= 32 || (chord.Magnitude() <= tol && depth > 16))
        throw std::invalid_argument("Cannot validate a degenerate sketch intersection");
    for (double t : {0., .5}) {
        auto half = Handle(Geom_BezierCurve)::DownCast(curve->Copy());
        half->Segment(t, t + .5);
        monotone_parts(half, pieces, depth + 1);
    }
}

void validate(const Edges& edges) {
    Edges pieces;
    for (const auto& edge : edges) {
        double a, b;
        auto curve = BRep_Tool::Curve(edge, a, b);
        auto spline = Handle(Geom_BSplineCurve)::DownCast(curve);
        if (!spline.IsNull()) {
            GeomConvert_BSplineCurveToBezierCurve spans(spline, a, b, Precision::PConfusion());
            for (int i = 1; i <= spans.NbArcs(); ++i) monotone_parts(spans.Arc(i), pieces);
        } else if (auto bezier = Handle(Geom_BezierCurve)::DownCast(curve); !bezier.IsNull()) {
            auto part = Handle(Geom_BezierCurve)::DownCast(bezier->Copy());
            part->Segment(a,b);
            monotone_parts(part, pieces);
        } else pieces.push_back(edge);
    }
    if (pieces.size() < 2) return;
    BOPAlgo_Builder split;
    split.SetNonDestructive(true);
    for (const auto& piece : pieces) split.AddArgument(piece);
    split.Perform();
    if (split.HasErrors()) throw std::invalid_argument("Could not validate the sketch intersection");
    TopTools_IndexedMapOfShape unique;
    TopExp::MapShapes(split.Shape(), TopAbs_EDGE, unique);
    // A partial retrace can split one edge and absorb another, leaving
    // the total count unchanged. Check each original edge as well.
    if (size_t(unique.Extent()) != pieces.size() ||
        std::any_of(pieces.begin(), pieces.end(), [&](const auto& piece) {
            return split.IsDeleted(piece) || split.Modified(piece).Size() > 1;
        }))
        throw std::invalid_argument("The 3D sketch intersects itself or overlaps");
    Edges checked;
    for (const auto& edge : unique) checked.push_back(TopoDS::Edge(edge));
    bool closed;
    double length;
    order_path(checked, false, &closed, &length);
}
}

extern "C" int pamat_intersect_sketch(const PamatShape* const* first, size_t n,
    const PamatShape* const* second, size_t m, const double* u, const double* v,
    void (*sink)(void*, PamatShape*, const double*, size_t), void* context, char* error, size_t size) {
    return checked([&] {
        gp_Vec a(u[0],u[1],u[2]), b(v[0],v[1],v[2]);
        const double sine = a.Crossed(b).Magnitude();
        if (sine <= Precision::Angular()) throw std::invalid_argument("Select nonparallel sketch planes");
        Bnd_Box bounds;
        auto left = input_edges(first, n, bounds);
        auto right = input_edges(second, m, bounds);
        // If p + t*a = q + s*b then |t| <= |q-p| / |a cross b|.
        const double reach = (std::sqrt(bounds.SquareExtent()) + 1.) / sine;
        auto firstFaces = curtains(left, a * reach);
        auto secondFaces = curtains(right, b * reach);
        Edges edges;
        for (const auto& f : firstFaces) for (const auto& g : secondFaces) {
            // Coincident projection planes share an area. Section would report
            // the arbitrary boundary of our bounded projection as a closed path.
            BRepAdaptor_Surface leftSurface(TopoDS::Face(f)), rightSurface(TopoDS::Face(g));
            if (leftSurface.GetType() == GeomAbs_Plane && rightSurface.GetType() == GeomAbs_Plane) {
                auto p = leftSurface.Plane(), q = rightSurface.Plane();
                if (p.Axis().Direction().IsParallel(q.Axis().Direction(), Precision::Angular()) &&
                    p.Distance(q.Location()) <= tol)
                    throw std::invalid_argument("The sketch projections overlap in a plane");
            }
            BRepAlgoAPI_Section section(f, g, false);
            section.SetNonDestructive(true);
            section.Approximation(true);
            section.Build();
            if (!section.IsDone()) throw std::invalid_argument("Could not intersect the sketch projections");
            TopTools_IndexedMapOfShape result;
            TopExp::MapShapes(section.Shape(), TopAbs_EDGE, result);
            for (const auto& edge : result) edges.push_back(TopoDS::Edge(edge));
        }
        if (edges.empty()) throw std::invalid_argument("The sketch projections have no common path");
        bool closed;
        double length;
        auto order = order_path(edges, false, &closed, &length);
        validate(edges);
        for (auto [index, backwards] : order) {
            auto shape = std::make_unique<PamatShape>();
            auto edge = edges[index];
            if (backwards) edge.Reverse();
            shape->value = edge;
            BRepAdaptor_Curve c(edge);
            GCPnts_QuasiUniformDeflection sampling(c, .01);
            if (!sampling.IsDone()) throw std::invalid_argument("Could not display the 3D sketch");
            std::vector<double> points;
            for (int i = 1; i <= sampling.NbPoints(); ++i) {
                auto p = sampling.Value(edge.Orientation() == TopAbs_REVERSED ? sampling.NbPoints()+1-i : i);
                points.insert(points.end(), {p.X(),p.Y(),p.Z()});
            }
            sink(context, shape.release(), points.data(), points.size()/3);
        }
    }, error, size);
}
