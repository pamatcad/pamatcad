#pragma once

#include <ChFi3d_FilBuilder.hxx>
#include <ChFiDS_FilSpine.hxx>
#include <ChFiDS_Stripe.hxx>
#include <Law_Composite.hxx>
#include <Law_Function.hxx>
#include <TopOpeBRepBuild_HBuilder.hxx>
#include <array>
#include <map>
#include <functional>

namespace {
// Degree-five Bernstein pieces represent constants, linear/PCHIP blends and
// quintic transitions exactly. Distances are physical arc lengths, in mm.
struct RadiusPiece { double first, last; std::array<double, 6> poles; };
using RadiusProfile = std::vector<RadiusPiece>;
using EdgeProfiles = std::map<size_t, RadiusProfile>;

static double bernstein(std::array<double, 6> poles, double t, int degree = 5) {
    for (int n = degree; n > 0; --n) for (int i = 0; i < n; ++i)
        poles[i] = (1 - t) * poles[i] + t * poles[i + 1];
    return poles[0];
}

static RadiusPiece radius_linear(double a, double b, double first, double last) {
    RadiusPiece p{a, b, {}};
    for (int i = 0; i <= 5; ++i) p.poles[i] = first + (last - first) * i / 5.;
    return p;
}

static RadiusPiece radius_slice(const RadiusPiece& source, double a, double b) {
    auto split = [](std::array<double, 6> poles, double t, bool right) {
        std::array<double, 6> result;
        result[right ? 5 : 0] = poles[right ? 5 : 0];
        for (int level = 1; level <= 5; ++level) {
            for (int i = 0; i <= 5 - level; ++i) poles[i] = (1 - t) * poles[i] + t * poles[i + 1];
            result[right ? 5 - level : level] = poles[right ? 5 - level : 0];
        }
        return result;
    };
    const double t0 = (a - source.first) / (source.last - source.first);
    const double t1 = (b - source.first) / (source.last - source.first);
    auto poles = split(source.poles, std::clamp(t1, 0., 1.), false);
    if (t0 > 0 && t1 > 0) poles = split(poles, t0 / t1, true);
    return {a, b, poles};
}

static RadiusProfile radius_interpolation(const std::vector<double>& points, double length, double smoothing, bool closed) {
    const size_t n = points.size() / 2;
    std::vector<double> x(n), y(n), h(n - 1), d(n - 1), m(n, 0);
    for (size_t i = 0; i < n; ++i) { x[i] = points[2*i] * length; y[i] = points[2*i+1]; }
    for (size_t i = 0; i + 1 < n; ++i) { h[i] = x[i+1] - x[i]; d[i] = (y[i+1] - y[i]) / h[i]; }
    const auto slope = [](double a, double b, double ha, double hb) {
        if (a == 0 || b == 0 || std::signbit(a) != std::signbit(b)) return 0.;
        const double w1 = 2*hb + ha, w2 = hb + 2*ha;
        return (w1 + w2) / (w1/a + w2/b);
    };
    const auto end = [](double a, double b, double ha, double hb) {
        double result = ((2*ha + hb)*a - ha*b) / (ha + hb);
        if (a == 0 || std::signbit(result) != std::signbit(a)) return 0.;
        if (std::signbit(a) != std::signbit(b) && std::abs(result) > 3*std::abs(a)) result = 3*a;
        return result;
    };
    if (n == 2) m[0] = m[1] = d[0];
    else {
        m[0] = end(d[0], d[1], h[0], h[1]);
        m[n-1] = end(d[n-2], d[n-3], h[n-2], h[n-3]);
        for (size_t i = 1; i + 1 < n; ++i) m[i] = slope(d[i-1], d[i], h[i-1], h[i]);
    }
    if (closed) m[0] = m[n-1] = slope(d.back(), d.front(), h.back(), h.front());
    RadiusProfile result;
    for (size_t i = 0; i + 1 < n; ++i) {
        std::vector<double> poles{y[i], y[i] + h[i]*m[i]/3, y[i+1] - h[i]*m[i+1]/3, y[i+1]};
        // Degree elevation preserves the cubic exactly.
        for (int degree = 3; degree < 5; ++degree) {
            std::vector<double> next(degree + 2); next.front() = poles.front(); next.back() = poles.back();
            for (int k = 1; k <= degree; ++k) { const double t = double(k)/(degree+1); next[k] = t*poles[k-1] + (1-t)*poles[k]; }
            poles = std::move(next);
        }
        auto p = radius_linear(x[i], x[i+1], y[i], y[i+1]);
        for (int k = 0; k <= 5; ++k) p.poles[k] = (1-smoothing)*p.poles[k] + smoothing*poles[k];
        result.push_back(p);
    }
    return result;
}

class RadiusLaw : public Law_Function {
    RadiusProfile pieces;
    bool periodic;
    double first, last;
    std::vector<double> breaks() const {
        std::vector<double> result{first, last};
        const double length = pieces.back().last;
        const int lo = periodic ? int(std::floor(first/length)) : 0;
        const int hi = periodic ? int(std::ceil(last/length)) : 0;
        for (int cycle = lo; cycle <= hi; ++cycle) for (const auto& p : pieces)
            for (double at : {p.first + cycle*length, p.last + cycle*length})
                if (at > first + 1e-10 && at < last - 1e-10) result.push_back(at);
        std::sort(result.begin(), result.end());
        result.erase(std::unique(result.begin(), result.end(), [](double a, double b) { return std::abs(a-b) < 1e-10; }), result.end());
        return result;
    }
public:
    RadiusLaw(RadiusProfile p, bool closed, double a, double b) : pieces(std::move(p)), periodic(closed), first(a), last(b) {}
    GeomAbs_Shape Continuity() const override { return GeomAbs_C0; }
    int NbIntervals(const GeomAbs_Shape s) const override { return s == GeomAbs_C0 ? 1 : int(breaks().size()) - 1; }
    void Intervals(NCollection_Array1<double>& out, const GeomAbs_Shape s) const override {
        auto values = s == GeomAbs_C0 ? std::vector<double>{first, last} : breaks();
        for (size_t i = 0; i < values.size(); ++i) out.SetValue(out.Lower()+int(i), values[i]);
    }
    double Value(double x) override { double f, d, dd; D2(x, f, d, dd); return f; }
    void D1(double x, double& f, double& d) override { double dd; D2(x, f, d, dd); }
    void D2(double x, double& f, double& d, double& dd) override {
        const double length = pieces.back().last;
        if (periodic) { x = std::fmod(x, length); if (x < 0) x += length; }
        if (x < 0 || x > length) { f = x < 0 ? pieces.front().poles.front() : pieces.back().poles.back(); d = dd = 0; return; }
        const auto it = std::lower_bound(pieces.begin(), pieces.end(), x, [](const RadiusPiece& p, double at) { return p.last < at; });
        const auto& p = it == pieces.end() ? pieces.back() : *it;
        const double h = p.last-p.first, t = std::clamp((x-p.first)/h, 0., 1.);
        f = bernstein(p.poles, t);
        std::array<double, 6> delta{};
        for (int i = 0; i < 5; ++i) delta[i] = 5*(p.poles[i+1]-p.poles[i])/h;
        d = bernstein(delta, t, 4);
        for (int i = 0; i < 4; ++i) delta[i] = 4*(delta[i+1]-delta[i])/h;
        dd = bernstein(delta, t, 3);
    }
    occ::handle<Law_Function> Trim(double a, double b, double) const override { return new RadiusLaw(pieces, periodic, a, b); }
    void Bounds(double& a, double& b) override { a = first; b = last; }
};

// OCCT 8.0.1's SetRadius(Law_Function) discards its temporary composite.
// Install the exact law when OCCT creates an elementary spine instead; retain
// its normal contour construction, walking, corner handling and history.
class RadiusSpine : public ChFiDS_FilSpine {
    occ::handle<Law_Function> profile;
public:
    RadiusSpine(const ChFiDS_FilSpine& source, const occ::handle<Law_Function>& law) : ChFiDS_FilSpine(source), profile(law) {}
    void AppendElSpine(const occ::handle<ChFiDS_ElSpine>& spine) override {
        ChFiDS_FilSpine::AppendElSpine(spine);
        auto law = Law(spine);
        law->ChangeLaws().Clear();
        law->ChangeLaws().Append(profile->Trim(spine->FirstParameter(), spine->LastParameter(), Precision::Confusion()));
    }
};

class RadiusBuilder : public ChFi3d_FilBuilder {
public:
    explicit RadiusBuilder(const TopoDS_Shape& shape) : ChFi3d_FilBuilder(shape, ChFi3d_Rational) {}
    void install(int contour, const RadiusProfile& pieces, bool closed) {
        auto source = occ::down_cast<ChFiDS_FilSpine>(Value(contour));
        // SetRadius deduplicates by exact equality. Arc-length slicing can leave
        // roundoff-sized differences at a shared boundary; OCCT's temporary
        // interpolator rejects those near-coincident sample parameters.
        double previous = -1;
        for (const auto& p : pieces) for (double t : {0., .5, 1.})
            if (const double at = p.first+t*(p.last-p.first); at-previous > Precision::Confusion()) {
                source->SetRadius(gp_XY(at, bernstein(p.poles, t)), 0);
                previous = at;
            }
        occ::handle<Law_Function> law = new RadiusLaw(pieces, closed, 0, pieces.back().last);
        int index = 0;
        for (const auto& stripe : myListStripe) if (++index == contour) stripe->ChangeSpine() = new RadiusSpine(*source, law);
    }
};

class ProfileFillet : public BRepBuilderAPI_MakeShape {
    RadiusBuilder builder;
public:
    ProfileFillet(const TopoDS_Shape& shape, const std::vector<TopoDS_Edge>& edges,
        const std::function<RadiusProfile(const ChFiDS_Spine&)>& profile) : builder(shape) {
        for (const auto& edge : edges) builder.Add(edge);
        for (int c = 1; c <= builder.NbElements(); ++c) builder.install(c, profile(*builder.Value(c)), builder.Closed(c));
        builder.Compute();
        if (!builder.IsDone()) throw std::invalid_argument("Could not build the requested fillet radius profile");
        myShape = builder.Shape(); Done();
    }
    const NCollection_List<TopoDS_Shape>& Modified(const TopoDS_Shape& source) override {
        myGenerated.Clear();
        for (const auto state : {TopAbs_OUT, TopAbs_IN, TopAbs_ON})
            if (builder.Builder()->IsSplit(source, state)) for (const auto& shape : builder.Builder()->Splits(source, state)) myGenerated.Append(shape);
        return myGenerated;
    }
    const NCollection_List<TopoDS_Shape>& Generated(const TopoDS_Shape& source) override { return builder.Generated(source); }
};
}
