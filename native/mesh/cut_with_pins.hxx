#pragma once
#include <gp_Pnt.hxx>
#include <gp_Pnt2d.hxx>
#include <gp_Vec.hxx>
#include <math_Gauss.hxx>
#include <array>
#include <algorithm>
#include <cstdint>
#include <cmath>
#include <memory>
#include <queue>
#include <vector>

namespace pins {
using Point = std::array<double,3>;
constexpr double tol = 1e-6;
inline gp_Pnt point(const Point& p) { return {p[0],p[1],p[2]}; }

// Matches PinCut in kernel/occt/cut_with_pins.rs. Samples are in this local frame.
struct PinCut {
    Point origin, u, v, normal;
    double radius, depth, offset, slope, limit, halfHeight;
    uint32_t sides; // 0 round, 3 equilateral, 4 rectangular
    bool automatic, reverse, smooth, legacyRectangle;
    // radius is the distance from the axis to a side (half width for
    // rectangles). Delta moves every wall outwards by the same distance.
    double inradius() const { return std::min(radius,halfHeight); }
    double reach(double delta) const {
        if (sides==3) return 2*(radius+delta);
        if (sides==4) return std::hypot(radius+delta,halfHeight+delta);
        return radius+delta;
    }
    gp_XYZ corner(unsigned i,double delta) const {
        double x=radius+delta,y=halfHeight+delta;
        if (sides==3) return {i==2?0.:(i==0?-1.:1.)*std::sqrt(3.)*x,i==2?2*x:-x,0.};
        return {i==0||i==3?-x:x,i<2?-y:y,0.};
    }
    // Unit outward normals and the side distances define the same
    // half-spaces for socket clipping and ray/seat intersections.
    gp_XYZ wall(unsigned i) const {
        gp_XYZ d=corner((i+1)%sides,0)-corner(i,0);
        return gp_XYZ(d.Y(),-d.X(),0.).Normalized();
    }
    double support(unsigned i) const { return sides==4 && !(i%2)?halfHeight:radius; }
    gp_Vec axis() const { return {normal[0], normal[1], normal[2]}; }
    gp_Pnt at(double x, double y, double z) const {
        return point(origin).Translated(gp_Vec(u[0],u[1],u[2])*x + gp_Vec(v[0],v[1],v[2])*y + axis()*z);
    }

    // The projected area moment weights the enclosed region, independent
    // of the number of picks or tessellation vertices on each edge.
    gp_XYZ pinCentre(const std::vector<gp_XYZ>& rim) const {
        if (legacyRectangle) return {};
        double twiceArea=0;
        gp_XYZ centre;
        auto cross=[](gp_XYZ a,gp_XYZ b){return a.X()*b.Y()-a.Y()*b.X();};
        gp_XYZ a=rim.back();
        for (auto b:rim) {
            double w=cross(a,b);
            twiceArea+=w;
            centre+=(a+b)*w;
            a=b;
        }
        if (std::abs(twiceArea)<tol*tol) throw std::invalid_argument("The cut outline has no projected area");
        centre/=3*twiceArea;
        centre.SetZ(0);
        if (centre.Modulus()<tol*0.01) centre={};

        // Only a concave outline can put its centroid outside. Check the
        // projected socket there before the full 3D material test.
        bool concave=false;
        double extent=0;
        for (size_t i=0;i<rim.size();++i) {
            auto b=rim[i],c=rim[(i+1)%rim.size()];
            concave|=cross(b-a,c-b)*twiceArea<0;
            extent=std::max({extent,std::abs(b.X()-centre.X()),std::abs(b.Y()-centre.Y())});
            a=b;
        }
        if (!concave) return centre;
        // Signed distance to the rim minus the room needed for the socket.
        // For polygons use the separating axes of each segment and profile.
        auto clearance=[&](gp_XYZ p) {
            bool inside=false;
            double gap=1e100,nearest=1e100;
            gp_XYZ u=rim.back()-p;
            u.SetZ(0);
            for (auto v:rim) {
                v-=p;
                v.SetZ(0);
                gp_XYZ d=v-u;
                if ((u.Y()>0)!=(v.Y()>0) && cross(u,v)/d.Y()>0) inside=!inside;
                if (d.SquareModulus()>0) {
                    nearest=std::min(nearest,(u-d*std::clamp(u.Dot(d)/d.SquareModulus(),0.,1.)).Modulus());
                    if (sides) {
                        gp_XYZ n=gp_XYZ(d.Y(),-d.X(),0).Normalized();
                        if (n.Dot(u)<0) n.Reverse();
                        double separation=-1e100,projection=-1e100;
                        for (unsigned j=0;j<sides;++j) {
                            auto axis=wall(j);
                            separation=std::max(separation,std::min(u.Dot(axis),v.Dot(axis))-support(j)-offset);
                            projection=std::max(projection,corner(j,offset).Dot(n));
                        }
                        gap=std::min(gap,std::max(separation,u.Dot(n)-projection));
                    }
                }
                u=v;
            }
            if (!inside) return -nearest-inradius()-offset;
            return sides?gap:nearest-radius-offset;
        };
        if (clearance(centre)>tol) return centre;
        // Search nearest cells first. A cell cannot gain more clearance
        // than its half diagonal. Bound work for densely sampled seams.
        struct Cell {
            gp_XYZ p;
            double half,lower;
            bool operator<(const Cell& other) const { return lower>other.lower; }
        };
        std::priority_queue<Cell> cells;
        cells.push({centre,extent,0});
        gp_XYZ best=centre;
        double distance=1e100;
        const double resolution=std::max(20*tol,limit*0.001);
        for (int step=0;step<8192 && !cells.empty();++step) {
            auto cell=cells.top();
            cells.pop();
            if (cell.lower>=distance-resolution) break;
            double gap=clearance(cell.p);
            if (gap+cell.half*std::sqrt(2.)<=20*tol) continue;
            double r=(cell.p-centre).Modulus();
            if (gap>20*tol && r<distance) { best=cell.p;distance=r; }
            double h=cell.half/2;
            if (h<resolution/4) continue;
            for (double x:{-h,h}) for (double y:{-h,h}) {
                auto q=cell.p+gp_XYZ(x,y,0);
                double lower=(q-centre).Modulus()-h*std::sqrt(2.);
                if (lower<distance) cells.push({q,h,lower});
            }
        }
        return best;
    }
};

struct HeightFit {
    double reach = 0;
    int n;
    std::vector<gp_Pnt2d> uv;
    math_Vector rhs;
    math_Vector w;
    static double kernel(double d2) { return d2>0 ? d2*std::log(d2) : 0.; }
    std::unique_ptr<math_Gauss> solve;
    HeightFit(const Point* samples, int n) : n(n), rhs(0,n+3,0.), w(0,n+3,0.) {
        for (int i=0; i<n; ++i) reach = std::max(reach, std::hypot(samples[i][0],samples[i][1])*1.06);
        for (int i=0; i<n; ++i) uv.emplace_back(samples[i][0]/reach,samples[i][1]/reach);
        uv.emplace_back(0,0);
        math_Matrix a(0,n+3,0,n+3,0.);
        for (int i=0; i<=n; ++i) {
            for (int j=0; j<=n; ++j) a(i,j)=kernel(uv[i].SquareDistance(uv[j]));
            a(i,n+1)=a(n+1,i)=1;
            a(i,n+2)=a(n+2,i)=uv[i].X();
            a(i,n+3)=a(n+3,i)=uv[i].Y();
            if (i<n) rhs(i)=samples[i][2];
        }
        solve=std::make_unique<math_Gauss>(a,1e-13);
        if (!solve->IsDone()) throw std::invalid_argument("Spread the cut points farther apart");
        w=rhs;
        solve->Solve(w);
    }
    double height(double x, double y) const {
        x/=reach; y/=reach;
        double z=w(n+1)+w(n+2)*x+w(n+3)*y;
        for (int k=0; k<=n; ++k) z+=w(k)*kernel(gp_Pnt2d(x,y).SquareDistance(uv[k]));
        return z;
    }
};

template<class Fits> void limit_depth(PinCut& cut, Fits fits) {
    if (fits()) return;
    if (!cut.automatic) throw std::invalid_argument("Reduce the pin size, depth, taper or clearance to fit the body");
    double low=0, high=cut.depth;
    for (int i=0; i<28 && high-low>tol; ++i) {
        cut.depth=(low+high)*0.5;
        if (fits()) low=cut.depth;
        else high=cut.depth;
    }
    if (low<=10*tol) throw std::invalid_argument("Insufficient material for this pin and socket");
    cut.depth=low;
}

}
