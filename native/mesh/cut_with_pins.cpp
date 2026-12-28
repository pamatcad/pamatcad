#include "../occt/parallel.hxx"
#include "cut_with_pins.hxx"
#include <BRepMesh_Triangulator.hxx>
#include <algorithm>
#include <numeric>
#include <queue>
#include <unordered_set>
#include <unordered_map>

namespace {
using namespace pins;
using V = gp_XYZ;
using Index = uint32_t;
using Face = std::array<Index,3>;
using Edge = uint64_t;
constexpr Index none = UINT32_MAX;
constexpr double pi = 3.141592653589793;
constexpr auto incomplete = "The surface paths do not form a simple closed seam";

V xyz(Point p) { return {p[0],p[1],p[2]}; }
Point coords(V p) { return {p.X(),p.Y(),p.Z()}; }
double cross(V a,V b) { return a.X()*b.Y()-a.Y()*b.X(); }
double angle(V a) { return std::atan2(a.Y(),a.X()); }
Edge edge(Index a, Index b) { return (Edge(std::min(a,b))<<32) | std::max(a,b); }

struct Bounds {
    V lo{1e100,1e100,1e100}, hi{-1e100,-1e100,-1e100};
    void add(V p) {
        for (int j=1;j<=3;++j) {
            lo.SetCoord(j,std::min(lo.Coord(j),p.Coord(j)));
            hi.SetCoord(j,std::max(hi.Coord(j),p.Coord(j)));
        }
    }
    bool meets(const Bounds& b) const {
        for (int j=1;j<=3;++j)
            if (hi.Coord(j)<b.lo.Coord(j) || b.hi.Coord(j)<lo.Coord(j)) return false;
        return true;
    }
};

// A hierarchy of triangle bounds in cut coordinates. No pointers into the
// caller's mesh survive a call. Only the faces in queried leaves are visited.
struct Tree {
    struct Node { Bounds box; Index start,end,left=0,right=0; };
    std::vector<Node> nodes;
    std::vector<Index> order;
    std::vector<V> local;
    Index build(const Face* faces, Index start, Index end, std::vector<Node>& out, int depth=-1) {
        Index id=out.size();
        Node node{{},start,end};
        out.push_back(node);
        if (depth==0) return id;
        for (Index i=start;i<end;++i)
            for (auto v:faces[order[i]]) node.box.add(local[v]);
        if (end-start>48) {
            V d=node.box.hi-node.box.lo;
            int k=d.X()>d.Y()?1:2;
            if (d.Z()>d.Coord(k)) k=3;
            double mid=(node.box.hi.Coord(k)+node.box.lo.Coord(k))*0.5;
            auto split=std::partition(order.begin()+start,order.begin()+end,[&](Index f) {
                return local[faces[f][0]].Coord(k)<mid;
            });
            Index m=split-order.begin();
            if (std::min(m-start,end-m)<(end-start)/8) m=(start+end)/2;
            node.left=build(faces,start,m,out,depth-1);
            node.right=build(faces,m,end,out,depth-1);
        }
        out[id]=node;
        return id;
    }
    template<class Visit> void query(const Bounds& box, Visit visit, Index i=0) const {
        const auto& node=nodes[i];
        if (!node.box.meets(box)) return;
        if (node.left) {
            query(box,visit,node.left);
            query(box,visit,node.right);
        } else for (Index j=node.start;j<node.end;++j) visit(order[j]);
    }
};

// Link incidences per low vertex. This avoids sorting millions of edges
// or allocating one hash node per edge on a dense scan.
bool validate(const std::vector<V>& points,const Face* faces,Index count) {
    struct Incidence { Index other,next; int balance,count; };
    std::vector<Index> heads(points.size(),none);
    std::vector<Incidence> edges;
    edges.reserve(count*3/2);
    double volume=0;
    for (Index i=0;i<count;++i) {
        const auto& t=faces[i];
        volume+=points[t[0]].Dot(points[t[1]].Crossed(points[t[2]]));
        for (int j=0;j<3;++j) {
            Index a=t[j], b=t[(j+1)%3];
            int sign=a<b?1:-1;
            if (a>b) std::swap(a,b);
            Index k=heads[a];
            while (k!=none && edges[k].other!=b) k=edges[k].next;
            if (k==none) {
                k=edges.size();
                edges.push_back({b,heads[a],0,0});
                heads[a]=k;
            }
            edges[k].balance+=sign;
            ++edges[k].count;
        }
    }
    for (auto e:edges) if (e.count!=2 || e.balance)
        throw std::invalid_argument("Select a closed, consistently oriented mesh");
    return volume<0;
}

struct Surface {
    std::vector<V> rim;
    std::unique_ptr<HeightFit> fit;
    V origin;
    // A shifted cut has a level seat, blending into the fixed rim.
    double shift=0,seat=0;
    double height(V p) const {
        V sample=p+origin;
        double theta=angle(sample);
        auto it=std::upper_bound(rim.begin(),rim.end(),theta,[](double t,V a){return t<angle(a);});
        V a=it==rim.begin()?rim.back():*(it-1), b=it==rim.end()?rim.front():*it;
        double u=cross(sample,b)/cross(a,b), v=cross(a,sample)/cross(a,b);
        double z=(fit?fit->height(sample.X(),sample.Y()):u*a.Z()+v*b.Z())-origin.Z();
        if (shift==0) return z;
        double r=std::hypot(p.X(),p.Y());
        if (r<=seat) return shift;
        if (u+v>=1) return z;
        double t=(1-u-v)*r/(r-seat*(u+v));
        return z*(1-t)+shift*t;
    }
};

struct Part {
    std::vector<Point> points;
    std::vector<Face> faces;
    std::vector<Index> boundary, runs;
    Index basePoints=0,baseFaces=0,unchanged=0;
    Bounds bounds;
    Index add(V p) {
        points.push_back(coords(p));
        return points.size()-1;
    }
    void tri(Index a,Index b,Index c,bool flip=false) {
        if (a!=b && a!=c && b!=c) faces.push_back(flip?Face{a,c,b}:Face{a,b,c});
    }
};

struct Split {
    Tree tree;
    Surface surface;
    Part parts[2]; // below and above
    std::vector<V> seam,source,outline;
    bool inverted=false,repaired=false;
    int small=0;
    V world(const PinCut& cut,V p) const {
        return cut.at(p.X(),p.Y(),p.Z()).XYZ();
    }
};

// Distance from a display pick to its closest facet (including edges).
double distance2(V p,V a,V b,V c) {
    V n=(b-a).Crossed(c-a);
    double best=1e100;
    bool inside=true;
    for (auto q:{a,b,c}) {
        V e=q-c;
        if (e.SquareModulus()>0) {
            V d=p-c;
            inside &= n.Dot(e.Crossed(d))>=0;
            best=std::min(best,(d-e*std::clamp(d.Dot(e)/e.SquareModulus(),0.,1.)).SquareModulus());
        }
        c=q;
    }
    if (inside && n.SquareModulus()>0) return std::pow((p-a).Dot(n),2)/n.SquareModulus();
    return best;
}

// Mutable local refinement. The first count faces keep their source indices,
// allowing the preview to continue to reference every unmodified triangle.
Index crossing_wall(const Split&,const Face*,const V*,double);
struct Boundary {
    Split& split;
    const PinCut& cut;
    const Face* source;
    Index count;
    std::vector<V>& points;
    std::vector<Index> head, next;
    std::vector<Face> extra;
    std::vector<bool> retired;
    std::vector<Index> loop;
    std::vector<V> guide;
    std::unordered_set<Index> anchors;
    double snap;

    Boundary(Split& s,const PinCut& c,const Face* f,Index n)
        : split(s),cut(c),source(f),count(n),points(s.tree.local),
          head(points.size(),none),next(3*n),retired(n,false),snap(c.limit*1e-6) {
        for (Index i=0;i<n;++i) link(i);
    }
    Face face(Index i) const { return i<count?source[i]:extra[i-count]; }
    void link(Index i) {
        auto t=face(i);
        for (Index k=0;k<3;++k) {
            next[3*i+k]=head[t[k]];
            head[t[k]]=3*i+k;
        }
    }
    void add(Index a,Index b,Index c) {
        extra.push_back({a,b,c});
        retired.push_back(false);
        next.resize(next.size()+3);
        link(retired.size()-1);
    }
    Index vertex(V p) {
        head.push_back(none);
        points.push_back(p);
        split.source.push_back(split.world(cut,p));
        return points.size()-1;
    }
    Index directed(Index a,Index b) const {
        for (Index k=head[a];k!=none;k=next[k])
            if (!retired[k/3] && face(k/3)[(k+1)%3]==b) return k;
        return none;
    }
    Index on_edge(Index a,Index b,V p) {
        if ((points[a]-p).Modulus()<=snap) return a;
        if ((points[b]-p).Modulus()<=snap) return b;
        Index v=vertex(p);
        for (int j=0;j<2;++j) {
            Index k=directed(a,b);
            if (k==none) throw std::invalid_argument("Surface paths overlap. Adjust the adjacent picks");
            Index c=face(k/3)[(k+2)%3];
            retired[k/3]=true;
            add(a,v,c);
            add(v,b,c);
            std::swap(a,b);
        }
        return v;
    }
    Index anchor(V p,double eps) {
        Index best=none;
        double d=eps*eps;
        V pad(eps,eps,eps);
        auto test=[&](Index f){
            if (retired[f]) return;
            auto t=face(f);
            double distance=distance2(p,points[t[0]],points[t[1]],points[t[2]]);
            if (distance<d || (distance==d && f<best)) { d=distance; best=f; }
        };
        split.tree.query({p-pad,p+pad},test);
        for (Index i=count;i<retired.size();++i) test(i);
        if (best==none) throw std::invalid_argument("Pick points on the selected body surface");
        auto t=face(best);
        V a=points[t[0]],normal=(points[t[1]]-a).Crossed(points[t[2]]-a);
        normal.Normalize();
        p-=normal*normal.Dot(p-a);
        V q;
        double dist=1e100;
        int closest=0;
        bool outside=false;
        for (int j=0;j<3;++j) {
            V u=points[t[j]],e=points[t[(j+1)%3]]-u;
            outside |= normal.Dot(e.Crossed(p-u))<0;
            V x=u+e*std::clamp(e.Dot(p-u)/e.SquareModulus(),0.,1.);
            if ((p-x).Modulus()<dist) { closest=j; q=x; dist=(p-x).Modulus(); }
        }
        if (outside || dist<snap) return on_edge(t[closest],t[(closest+1)%3],q);
        Index v=vertex(p);
        retired[best]=true;
        for (int j=0;j<3;++j) add(t[j],t[(j+1)%3],v);
        return v;
    }

    // A* over surface triangles with shared edge samples. The straight-line
    // heuristic never jumps through a fold. Only visited nodes are allocated.
    struct Node { Index a,b; V p; double cost=1e100; Index from=none; };
    std::vector<Node> path(Index start,Index finish) const {
        using Entry=std::pair<double,Index>;
        std::priority_queue<Entry,std::vector<Entry>,std::greater<Entry>> queue;
        std::unordered_map<Edge,Index> ids;
        std::vector<Node> nodes;
        const Index steps=count<10000?12:4;
        V axis=points[finish]-points[start];
        auto station=[&](Index v) {
            V d=points[v]-points[start];
            return d.Z()-axis.Z()*d.Dot(axis)/axis.SquareModulus();
        };
        auto visit=[&](Index a,Index b,Index k,Index from,double cost,V prev) {
            if (b<a) {std::swap(a,b);if (k<steps) k=steps-k;}
            // STL and archive import limits keep vertex indices below 2^28.
            Edge id=(edge(a,b)<<4)|k;
            auto [it,inserted]=ids.emplace(id,nodes.size());
            if (inserted) {
                double t=k==steps?station(a)/(station(a)-station(b)):double(k)/steps;
                nodes.push_back({a,b,points[a]+(points[b]-points[a])*t});
            }
            auto& node=nodes[it->second];
            double d=cost+(prev-node.p).Modulus();
            if (d>=node.cost) return;
            node.cost=d;
            node.from=from;
            queue.emplace(d+(node.p-points[finish]).Modulus(),it->second);
        };
        visit(start,start,0,none,0,points[start]);
        while (!queue.empty()) {
            auto [estimate,i]=queue.top();
            queue.pop();
            auto node=nodes[i];
            if (estimate>node.cost+(node.p-points[finish]).Modulus()) continue;
            if (node.a==finish && node.b==finish) {
                std::vector<Node> route;
                for (;i!=none;i=nodes[i].from) route.push_back(nodes[i]);
                std::reverse(route.begin(),route.end());
                return route;
            }
            for (Index h=head[node.a];h!=none;h=next[h]) {
                if (retired[h/3]) continue;
                auto t=face(h/3);
                if (node.a!=node.b && t[(h+1)%3]!=node.b && t[(h+2)%3]!=node.b) continue;
                for (int j=0;j<3;++j) {
                    Index a=t[j],b=t[(j+1)%3];
                    if (a!=node.a && a!=node.b) visit(a,a,0,i,node.cost,node.p);
                    if ((a==node.a || b==node.a) && (a==node.b || b==node.b)) continue;
                    if (station(a)*station(b)<0) visit(a,b,steps,i,node.cost,node.p);
                    for (Index k=1;k<steps;++k) visit(a,b,k,i,node.cost,node.p);
                }
            }
        }
        throw std::invalid_argument("The picks lie on disconnected surfaces");
    }

    // Try to follow the fitted surface between the same two anchors. Walk
    // adjacent facets only, never a second layer seen along the same ray.
    // The bound is continuous: distance to the guide can increase by at
    // most the distance travelled from a tested midpoint.
    bool fit_span(std::vector<Node>& guide) const {
        auto clearance=[&](V p) {
            double best=1e100;
            for (size_t i=1;i<guide.size();++i) {
                V a=guide[i-1].p,e=guide[i].p-a;
                double t=e.SquareModulus()?std::clamp(e.Dot(p-a)/e.SquareModulus(),0.,1.):0.;
                best=std::min(best,(p-a-e*t).SquareModulus());
            }
            return cut.limit-std::sqrt(best);
        };
        auto within=[&](V a,V b) {
            std::vector<std::pair<V,V>> todo={{a,b}};
            while (!todo.empty()) {
                auto [p,q]=todo.back();
                todo.pop_back();
                V m=(p+q)*0.5;
                double r=(p-m).Modulus(),margin=clearance(m);
                if (margin>=r+snap) continue;
                if (margin<snap || r<snap) return false;
                todo.emplace_back(p,m);
                todo.emplace_back(m,q);
            }
            return true;
        };
        auto residual=[&](Index i){return points[i].Z()-split.surface.height(points[i]);};
        Index first=guide.front().a,last=guide.back().a;
        if (directed(first,last)!=none) return false;
        for (Index h=head[first];h!=none;h=next[h]) {
            if (retired[h/3]) continue;
            auto t=face(h/3);
            Index a=t[(h+1)%3],b=t[(h+2)%3];
            if (residual(a)*residual(b)>=0) continue;
            std::vector<Node> fitted={guide.front()};
            std::unordered_set<Edge> seen;
            while (seen.insert(edge(a,b)).second) {
                double x=residual(a),y=residual(b);
                V p=points[a]+(points[b]-points[a])*(x/(x-y));
                if (std::abs(p.Z()-split.surface.height(p))>snap) {
                    V lo=points[a],hi=points[b];
                    for (int step=0;step<28;++step) {
                        p=(lo+hi)*0.5;
                        if ((p.Z()-split.surface.height(p)>0)==(x>0)) lo=p;
                        else hi=p;
                    }
                }
                if (!within(fitted.back().p,p)) break;
                fitted.push_back({a,b,p});
                Index k=directed(b,a);
                if (k==none) break;
                Index c=face(k/3)[(k+2)%3];
                if (c==last) {
                    if (!within(p,points[c])) break;
                    fitted.push_back(guide.back());
                    guide=std::move(fitted);
                    return true;
                }
                if (c==first || std::abs(residual(c))<=snap) break;
                if (x*residual(c)>0) a=c; else b=c;
            }
        }
        return false;
    }

    void trace(const Point* samples,size_t n,double eps,bool adjust) {
        std::vector<Index> picks;
        for (size_t i=0;i<n;++i) picks.push_back(anchor(xyz(samples[i]),eps));
        std::unordered_set<Index> visited;
        for (size_t i=0;i<n;++i) {
            if (picks[i]==picks[(i+1)%n]) throw std::invalid_argument("Pick distinct points along the seam");
            auto route=path(picks[i],picks[(i+1)%n]);
            // Unfold adjacent triangles about each shared edge. Minimizing
            // both incident segments removes the discrete edge sampling bias.
            for (int pass=0;pass<96;++pass) {
                double movement=0;
                for (size_t k=1;k+1<route.size();++k) {
                    size_t j=pass%2?k:route.size()-1-k;
                    auto& hit=route[j];
                    if (hit.a==hit.b) continue;
                    V a=points[hit.a],e=points[hit.b]-a;
                    V u=route[j-1].p-a,v=route[j+1].p-a;
                    double x=e.Dot(u)/e.SquareModulus(),y=e.Dot(v)/e.SquareModulus();
                    double du=(u-e*x).Modulus(),dv=(v-e*y).Modulus();
                    if (du+dv<snap) continue;
                    V q=a+e*std::clamp((x*dv+y*du)/(du+dv),0.,1.);
                    movement=std::max(movement,(q-hit.p).Modulus());
                    hit.p=q;
                }
                if (movement<snap*0.01) break;
            }
            if (adjust) {
                anchors.insert(picks[i]);
                if (i==0) guide.push_back(route.front().p);
                for (size_t k=1;k<route.size();++k) guide.push_back(route[k].p);
            }
            // The fitted seam may slide along the same crossed edges. Pair
            // each endpoint with its location on the shortest path. Linear
            // interpolation then bounds the entire segment, even on a fold.
            if (adjust && !fit_span(route)) for (auto& hit:route) if (hit.a!=hit.b) {
                V a=points[hit.a],b=points[hit.b];
                auto residual=[&](V p){return p.Z()-split.surface.height(p);};
                double u=residual(a),v=residual(b);
                if (u*v>=0) continue;
                V q=a+(b-a)*(u/(u-v));
                V move=q-hit.p;
                if (move.Modulus()>cut.limit) move*=cut.limit/move.Modulus();
                V candidate=hit.p+move;
                if ((candidate-a).Modulus()>snap && (candidate-b).Modulus()>snap &&
                    (candidate-hit.p).Modulus()<=cut.limit) hit.p=candidate;
            }
            auto fail=[&](){
                for (auto& node:route) split.seam.push_back(node.p);
                throw std::invalid_argument("Surface paths overlap at span "+std::to_string(i+1)+". Adjust those picks");
            };
            if (route.size()<2) fail();
            for (size_t j=0;j+1<route.size();++j) {
                auto& hit=route[j];
                Index v=hit.a==hit.b?hit.a:on_edge(hit.a,hit.b,hit.p);
                if (v==route.back().a || (!loop.empty() && v==loop.back())) continue;
                if (!visited.insert(v).second || (!loop.empty() && directed(loop.back(),v)==none)) fail();
                loop.push_back(v);
            }
        }
        if (loop.size()<3 || directed(loop.back(),loop.front())==none) throw std::invalid_argument(incomplete);
        for (Index i:loop) split.seam.push_back(points[i]);
    }

    // A folded outline can separate the shell yet cross itself in the
    // projection used to triangulate the caps. A star-shaped rim is simple.
    bool crosses() const {
        auto at=[&](size_t i){return points[loop[i%loop.size()]];};
        for (size_t i=0;i<loop.size();++i) {
            V a=at(i),b=at(i+1);
            if (cross(a,b)>0) continue;
            for (size_t j=0;j<loop.size();++j) {
                V c=at(j),d=at(j+1);
                if (cross(b-a,c-a)*cross(b-a,d-a)<0 && cross(d-c,a-c)*cross(d-c,b-c)<0)
                    return true;
            }
        }
        return false;
    }

    // Only on a failed loop. Contract everything outside the corridor,
    // then solve a directed minimum cut on the remaining face adjacency.
    // Forward angular edges give a single-valued cap around the pin axis.
    bool repair(const std::unordered_set<Edge>& barrier) {
        const double limit=cut.limit;
        std::vector<double> dist(points.size(),2*limit);
        using Entry=std::pair<double,Index>;
        std::priority_queue<Entry,std::vector<Entry>,std::greater<Entry>> queue;
        for (auto v:loop) {
            double best=2*limit;
            for (size_t j=1;j<guide.size();++j) {
                V d=points[v]-guide[j-1],e=guide[j]-guide[j-1];
                if (e.SquareModulus()>0) d-=e*std::clamp(e.Dot(d)/e.SquareModulus(),0.,1.);
                best=std::min(best,d.Modulus());
            }
            if (best>limit+snap) return false;
            dist[v]=std::min(best,limit);
            queue.emplace(dist[v],v);
        }
        // Surface travel gives an upper bound on distance to the original
        // guide. Propagate over connected edges only, never across air.
        while (!queue.empty()) {
            auto [d,v]=queue.top();queue.pop();
            if (d>dist[v]) continue;
            for (Index h=head[v];h!=none;h=next[h]) {
                if (retired[h/3]) continue;
                Index b=face(h/3)[(h+1)%3];
                double nextDist=d+(points[v]-points[b]).Modulus();
                if (nextDist<limit && nextDist<dist[b]) queue.emplace(dist[b]=nextDist,b);
            }
        }
        auto allowed=[&](Index a,Index b) {
            if (dist[a]>limit || dist[b]>limit) return false;
            if (barrier.count(edge(a,b))) return true;
            // Bound every point of the edge by the closer endpoint.
            return dist[a]+dist[b]+(points[a]-points[b]).Modulus()<=2*limit;
        };
        std::vector<Index> component(retired.size(),none),pending,links;
        Index count=0;
        for (Index start=0;start<retired.size();++start) {
            if (retired[start] || component[start]!=none) continue;
            pending.push_back(start);
            component[start]=count;
            while (!pending.empty()) {
                Index f=pending.back();pending.pop_back();
                auto t=face(f);
                for (int k=0;k<3;++k) {
                    Index a=t[k],b=t[(k+1)%3];
                    if (allowed(a,b)) {
                        if (a<b) links.push_back(3*f+k);
                        continue;
                    }
                    Index g=directed(b,a)/3;
                    if (component[g]==none) {
                        pending.push_back(g);
                        component[g]=count;
                    }
                }
            }
            ++count;
        }
        struct Arc {Index to,back; double capacity;};
        std::vector<std::vector<Arc>> graph(count+2);
        Index s=count,t=count+1;
        auto pair=[&](Index a,Index b,double forward,double reverse) {
            if (a==b) return;
            Index x=graph[a].size(),y=graph[b].size();
            graph[a].push_back({b,y,forward});
            graph[b].push_back({a,x,reverse});
        };
        constexpr double locked=1e15;
        for (auto h:links) {
            auto f=face(h/3);
            Index a=f[h%3],b=f[(h+1)%3];
            double direction=cross(points[a],points[b]);
            // A topologically valid edge can still put the cap through a
            // fold. Reject it before committing the new boundary.
            if (std::abs(direction)<=limit*limit*1e-10) direction=0;
            else {
                V wedge[]={points[a],points[b],V(0,0,0)};
                if (crossing_wall(split,source,wedge,limit*1e-7)!=none) direction=0;
            }
            double weight=(points[a]-points[b]).Modulus()/limit;
            weight*=barrier.count(edge(a,b))?0.001:1+(dist[a]+dist[b])/limit;
            pair(component[h/3],component[directed(b,a)/3],direction>0?weight:locked,direction<0?weight:locked);
        }
        // Prefer retaining the old cut, especially the picked anchors.
        // Soft costs let it detour around a bridge touching a pick.
        for (size_t i=0;i<loop.size();++i) {
            Index a=loop[i],b=loop[(i+1)%loop.size()];
            double w=(points[a]-points[b]).Modulus()/limit;
            if (anchors.count(a)||anchors.count(b)) w+=2;
            pair(s,component[directed(a,b)/3],w,0);
            pair(component[directed(b,a)/3],t,w,0);
        }
        std::vector<Index> parent(graph.size()),via(graph.size());
        for (;;) {
            std::fill(parent.begin(),parent.end(),none);
            pending={s};parent[s]=s;
            for (size_t k=0;k<pending.size() && parent[t]==none;++k) {
                Index a=pending[k];
                for (Index j=0;j<graph[a].size();++j) {
                    auto& e=graph[a][j];
                    if (e.capacity<=1e-12 || parent[e.to]!=none) continue;
                    parent[e.to]=a;via[e.to]=j;pending.push_back(e.to);
                }
            }
            if (parent[t]==none) break;
            double flow=locked;
            for (Index v=t;v!=s;v=parent[v]) flow=std::min(flow,graph[parent[v]][via[v]].capacity);
            for (Index v=t;v!=s;v=parent[v]) {
                auto& e=graph[parent[v]][via[v]];
                e.capacity-=flow;
                graph[v][e.back].capacity+=flow;
            }
        }
        std::unordered_map<Index,Index> successor;
        for (auto h:links) {
            auto f=face(h/3);
            Index a=f[h%3],b=f[(h+1)%3];
            bool left=parent[component[h/3]]!=none,right=parent[component[directed(b,a)/3]]!=none;
            if (left==right) continue;
            if (!left) std::swap(a,b);
            if (cross(points[a],points[b])<=0 || !successor.emplace(a,b).second) return false;
        }
        Index first=none;
        for (auto v:loop) if (successor.count(v)) {first=v;break;}
        if (first==none) return false;
        std::vector<Index> result;
        double sweep=0;
        for (Index v=first;;) {
            auto it=successor.find(v);
            if (it==successor.end()) return false;
            result.push_back(v);
            Index w=it->second;
            V a=points[v],b=points[w];
            sweep+=std::atan2(cross(a,b),a.X()*b.X()+a.Y()*b.Y());
            successor.erase(it);
            v=w;
            if (v==first) break;
        }
        if (!successor.empty() || std::abs(sweep-2*pi)>1e-6) return false;
        for (Index v:anchors) {
            double d=1e100;
            for (size_t i=0;i<result.size();++i) {
                V a=points[result[i]],e=points[result[(i+1)%result.size()]]-a,q=points[v]-a;
                d=std::min(d,(q-e*std::clamp(q.Dot(e)/e.SquareModulus(),0.,1.)).Modulus());
            }
            if (d>limit) return false;
        }
        split.repaired=true;
        loop.swap(result);
        split.seam.clear();
        for (auto v:loop) split.seam.push_back(points[v]);
        return true;
    }

    // Flood faces across every edge except the chosen cycle. Other nearby
    // sheets, even ones intersected by the fitted plane, stay untouched.
    void separate(bool retry=true) {
        std::unordered_set<Edge> barrier;
        for (size_t i=0;i<loop.size();++i) barrier.insert(edge(loop[i],loop[(i+1)%loop.size()]));
        std::vector<int8_t> side(retired.size(),-1);
        std::vector<Index> pending;
        for (int j=0;j<2;++j) {
            Index seed=directed(loop[j],loop[1-j])/3;
            if (side[seed]>=0 || (j==0 && crosses())) {
                if (retry && repair(barrier)) return separate(false);
                if (side[seed]>=0) throw std::invalid_argument("This seam leaves another connection between the two sides");
                throw std::invalid_argument("The folded seam cannot be filled within the 5% limit");
            }
            pending.push_back(seed);
            side[seed]=j;
            while (!pending.empty()) {
                Index f=pending.back();
                pending.pop_back();
                auto t=face(f);
                for (int k=0;k<3;++k) {
                    Index a=t[k],b=t[(k+1)%3];
                    if (barrier.count(edge(a,b))) continue;
                    Index h=directed(b,a);
                    if (h==none) throw std::invalid_argument("Select a closed mesh");
                    if (side[h/3]<0) { side[h/3]=j; pending.push_back(h/3); }
                }
            }
        }
        // The labels and seam are now fixed. Keep face and vertex order within each half.
        pamat::parallel_ranges(2,count>=32768?1:2,[&](size_t begin,size_t end){
            std::vector<Index> remap(points.size(),none);
            for (size_t j=begin;j<end;++j) {
                auto& part=split.parts[j==split.inverted?1:0];
                if (j!=begin) std::fill(remap.begin(),remap.end(),none);
                auto copy=[&](Index v) {
                    if (remap[v]==none) remap[v]=part.add(split.source[v]);
                    return remap[v];
                };
                for (Index f=0;f<retired.size();++f) {
                    if (retired[f]) continue;
                    if (side[f]<0) throw std::invalid_argument("Select a connected mesh");
                    if (side[f]!=j) continue;
                    Face t=face(f);
                    for (auto& v:t) v=copy(v);
                    part.tri(t[0],t[1],t[2],split.inverted);
                    if (f<count) {
                        if (!part.runs.empty() && part.runs.back()==f) ++part.runs.back();
                        else part.runs.insert(part.runs.end(),{f,f+1});
                        ++part.unchanged;
                    }
                }
                for (auto v:loop) part.boundary.push_back(copy(v));
                part.baseFaces=part.faces.size();
                part.basePoints=part.points.size();
                for (const auto& p:part.points) part.bounds.add(xyz(p));
            }
        });
    }
};

extern "C" int pamat_pin_section(const PinCut* cut, const Point* points, Index vertices,
    const Face* faces, Index count, const double (*matrix)[4], const Point* samples, size_t n,
    bool solid, Split** output, void (*receive)(void*,const Point*,size_t),void* context,char* error,size_t size) {
    return checked([&]{
        auto split=std::make_unique<Split>();
        Tree& tree=split->tree;
        auto& local=tree.local;
        local.resize(vertices);
        split->source.resize(vertices);
        pamat::parallel_ranges(vertices,8192,[&](size_t begin,size_t end){
            for (size_t i=begin;i<end;++i) {
                V d;
                for (int j=0;j<3;++j) {
                    auto row=matrix[j];
                    d.SetCoord(j+1,row[0]*points[i][0]+row[1]*points[i][1]+row[2]*points[i][2]+row[3]);
                }
                split->source[i]=d;
                d-=xyz(cut->origin);
                local[i]=V(d.Dot(xyz(cut->u)),d.Dot(xyz(cut->v)),d.Dot(xyz(cut->normal)));
            }
        });
        tree.order.resize(count);
        std::iota(tree.order.begin(),tree.order.end(),0);
        if (count>=65536 && pamat::parallel_enabled()) {
            // Split the top three levels exactly as in the serial tree. Each
            // remaining subtree partitions a disjoint interval of order.
            tree.build(faces,0,count,tree.nodes,3);
            std::vector<Index> roots;
            for (Index i=0;i<tree.nodes.size();++i)
                if (!tree.nodes[i].left) roots.push_back(i);
            std::vector<std::vector<Tree::Node>> subtrees(roots.size());
            pamat::parallel_ranges(roots.size()+1,1,[&](size_t begin,size_t end){
                for (size_t job=begin;job<end;++job) {
                    if (!job) {
                        split->inverted=validate(local,faces,count);
                        continue;
                    }
                    const auto& node=tree.nodes[roots[job-1]];
                    tree.build(faces,node.start,node.end,subtrees[job-1]);
                }
            });
            // Relocate child indices without changing traversal or tie breaking.
            for (size_t i=0;i<roots.size();++i) {
                auto& nodes=subtrees[i];
                const Index offset=tree.nodes.size()-1;
                for (auto& node:nodes) if (node.left) {
                    node.left+=offset;
                    node.right+=offset;
                }
                tree.nodes[roots[i]]=nodes.front();
                tree.nodes.insert(tree.nodes.end(),nodes.begin()+1,nodes.end());
            }
        } else {
            split->inverted=validate(local,faces,count);
            tree.build(faces,0,count,tree.nodes);
        }
        auto box=tree.nodes.front().box;
        const double eps=std::min(cut->limit,std::max(1e-8,(box.hi-box.lo).Modulus()*(solid?0.0006:1e-6)));
        auto& surface=split->surface;
        bool planar=true;
        for (size_t i=0;i<n;++i) {
            surface.rim.push_back(xyz(samples[i]));
            planar &= std::abs(samples[i][2])<tol;
        }
        if (cut->smooth && !planar) surface.fit=std::make_unique<HeightFit>(samples,n);
        Boundary boundary(*split,*cut,faces,count);
        try {
            boundary.trace(samples,n,eps,!solid);
            if (!solid) boundary.separate();
        } catch (const std::invalid_argument&) {
            std::vector<Point> failed;
            for (auto v:split->seam) failed.push_back(coords(v));
            if (!failed.empty()) receive(context,failed.data(),failed.size());
            throw;
        }
        std::vector<Point> guide;
        for (auto v:split->seam) guide.push_back(coords(v));
        receive(context,guide.data(),guide.size());
        if (solid) {
            *output=nullptr;
            return;
        }
        split->outline=split->seam;
        auto& parts=split->parts;
        auto size=[&](int i){ const auto& b=parts[i].bounds; return (b.hi-b.lo).SquareModulus(); };
        std::vector<V>().swap(split->source);
        const double delta=size(0)-size(1);
        if (std::abs(delta)>1e-12*std::max(size(0),size(1))) split->small=delta>0?1:0;
        else {
            const auto& a=parts[0].bounds;
            const auto& b=parts[1].bounds;
            split->small=coords(a.lo+a.hi)<coords(b.lo+b.hi)?1:0;
        }
        *output=split.release();
    },error,size);
}
extern "C" void pamat_drop_pin_mesh(Split* split) { delete split; }

// Clip a candidate facet to the socket's axial interval and minimize
// x²+y²-r(z)² along its edges. Also catch a cap wholly inside a broad face.
bool touches(V a,V b,V c,double low,double high,const PinCut& cut) {
    const double margin=cut.offset+10*tol, slope=cut.slope, radius=cut.radius+margin;
    std::array<V,12> poly{a,b,c},tmp;
    int n=3;
    auto clip=[&](V normal,double distance) {
        int m=0;
        for (int i=0;i<n;++i) {
            V u=poly[i],v=poly[(i+1)%n];
            double du=u.Dot(normal)-distance,dv=v.Dot(normal)-distance;
            if (du<=0) tmp[m++]=u;
            if ((du<0 && dv>0) || (du>0 && dv<0))
                tmp[m++]=u+(v-u)*(du/(du-dv));
        }
        n=m;
        std::copy_n(tmp.begin(),n,poly.begin());
    };
    clip({0,0,-1},-low);
    clip({0,0,1},high);
    if (cut.sides) {
        for (unsigned i=0;i<cut.sides && n;++i) {
            V wall=cut.wall(i);
            wall.SetZ(slope);
            clip(wall,cut.support(i)+margin);
        }
        return n>0;
    }
    bool inside=false;
    for (int i=0;i<n;++i) {
        V u=poly[i],v=poly[(i+1)%n],d=v-u;
        if ((u.Y()>0)!=(v.Y()>0) && cross(u,v)/d.Y()>0) inside=!inside;
        double r=radius-slope*u.Z(), dr=-slope*d.Z();
        double A=d.X()*d.X()+d.Y()*d.Y()-dr*dr;
        double B=u.X()*d.X()+u.Y()*d.Y()-r*dr;
        double C=u.X()*u.X()+u.Y()*u.Y()-r*r;
        if (C<=0 || (A>0 && B<0 && -B<A && A*C<=B*B)) return true;
    }
    return inside;
}

void fit(Split& split,PinCut& cut,const Face* faces,double sign) {
    double low=-20*tol;
    double shift=split.surface.shift;
    if (shift==0) {
        for (auto v:split.seam) low=std::min(low,sign*v.Z()-20*tol);
    }
    const double r=cut.inradius()+cut.offset+10*tol;
    const auto& tree=split.tree;
    limit_depth(cut,[&](){
        double high=cut.depth+cut.offset+10*tol;
        if (cut.inradius()-cut.depth*cut.slope<=tol || r-high*cut.slope<=11*tol) return false;
        double width=cut.reach(cut.offset+10*tol-low*cut.slope);
        bool clear=true;
        Bounds envelope{{-width,-width,shift+(sign>0?low:-high)},
                        {width,width,shift+(sign>0?high:-low)}};
        const auto& origin=split.surface.origin;
        tree.query({envelope.lo+origin,envelope.hi+origin},[&](Index f){
            if (!clear) return;
            auto p=[&](int i){ V v=tree.local[faces[f][i]]-origin; v.SetZ(sign*(v.Z()-shift)); return v; };
            if (touches(p(0),p(1),p(2),low,high,cut)) clear=false;
        });
        return clear;
    });
}

// Reject a cap that slices through a second fold or cavity. Test in local
// coordinates so the tolerance scales with the pick span. Boundary contact
// is expected, only crossings through the interior count.
bool pierces(V a,V b,const V* tri,double eps) {
    V u=tri[1]-tri[0],v=tri[2]-tri[0],n=u.Crossed(v);
    double x=n.Dot(a-tri[0]),y=n.Dot(b-tri[0]);
    if ((x>0)==(y>0) || std::min(std::abs(x),std::abs(y))<=eps*n.Modulus()) return false;
    V p=a+(b-a)*(x/(x-y))-tri[0];
    double i=p.Crossed(v).Dot(n),j=u.Crossed(p).Dot(n);
    double margin=eps*n.Modulus();
    return i>margin*v.Modulus() && j>margin*u.Modulus() &&
           n.SquareModulus()-i-j>margin*(v-u).Modulus();
}

Index crossing_wall(const Split& split,const Face* faces,const V* cap,double eps) {
    const auto& tree=split.tree;
    const auto& origin=split.surface.origin;
    Bounds box;
    for (int i=0;i<3;++i) box.add(cap[i]);
    Index hit=none;
    tree.query({box.lo+origin,box.hi+origin},[&](Index id) {
        if (hit!=none) return;
        auto t=faces[id];
        V wall[]={tree.local[t[0]]-origin,tree.local[t[1]]-origin,tree.local[t[2]]-origin};
        for (int k=1;k<=3;++k) {
            double a=wall[0].Coord(k),b=wall[1].Coord(k),c=wall[2].Coord(k);
            if (std::min({a,b,c})>box.hi.Coord(k) || std::max({a,b,c})<box.lo.Coord(k)) return;
        }
        for (int i=0;i<3;++i) {
            if (pierces(wall[i],wall[(i+1)%3],cap,eps) || pierces(cap[i],cap[(i+1)%3],wall,eps)) {
                hit=id;
                break;
            }
        }
    });
    return hit;
}

void check_caps(const Split& split,const PinCut& cut,const Face* faces,const Part& part,Index start,Index* failed) {
    // Each query only reads the tree. Resolve the earliest failing face
    // afterwards so a folded cap highlights the same span at any thread count.
    const size_t count=part.faces.size()-start;
    std::vector<Index> walls(count,none);
    pamat::parallel_ranges(count,256,[&](size_t begin,size_t end){
        for (size_t i=begin;i<end;++i) {
            V cap[3];
            for (int j=0;j<3;++j) {
                V p=xyz(part.points[part.faces[start+i][j]])-xyz(cut.origin);
                cap[j]=V(p.Dot(xyz(cut.u)),p.Dot(xyz(cut.v)),p.Dot(xyz(cut.normal)));
            }
            walls[i]=crossing_wall(split,faces,cap,cut.limit*1e-7);
            if (walls[i]!=none) break;
        }
    });
    for (auto wall:walls) if (wall!=none) {
        V p=split.tree.local[faces[wall][0]]-split.surface.origin;
        double best=1e100;
        for (Index i=0;i<split.seam.size();++i) {
            double d=(p-split.seam[i]).SquareModulus();
            if (d<best) { best=d; *failed=i; }
        }
        throw std::invalid_argument("The cap crosses another wall. Move the highlighted span away from the fold");
    }

}

// Use constrained planar triangulation for a concave rim. The outer and
// inner wires reference existing vertices, so neither side needs welding.
void fill(const Split& split,const PinCut& cut,const Face* faces,Part& part,const std::vector<V>& outer,const std::vector<V>& inner,
          const std::vector<Index>& base,bool flip) {
    NCollection_DynamicArray<gp_XYZ> xy;
    NCollection_List<NCollection_Sequence<int>> wires;
    std::vector<Index> ids=part.boundary;
    ids.insert(ids.end(),base.begin(),base.end());
    for (auto ring:{&outer,&inner}) {
        auto& wire=wires.Append(NCollection_Sequence<int>());
        for (auto p:*ring) {
            if (ring==&inner) wire.Prepend(xy.Size());
            else wire.Append(xy.Size());
            xy.Append({p.X()/cut.limit,p.Y()/cut.limit,0});
        }
    }
    NCollection_List<Poly_Triangle> triangles;
    BRepMesh_Triangulator mesh(xy,wires,gp_Dir(0,0,1));
    if (!mesh.Perform(triangles) || size_t(triangles.Extent())!=ids.size())
        throw std::invalid_argument("Could not fill the mesh cut around this pin");
    std::vector<V> nodes=outer;
    nodes.insert(nodes.end(),inner.begin(),inner.end());
    std::vector<Face> cells;
    for (const auto& t:triangles) {
        int a,b,c; t.Get(a,b,c);
        cells.push_back({Index(a-1),Index(b-1),Index(c-1)});
    }
    // A flat projection can span a valley with a chord between two points
    // on the rim. Refine interior edges against the fitted height, sharing
    // the same midpoint on both incident triangles. Never split the rim.
    std::unordered_set<Edge> fixed;
    for (Index i=0;i<outer.size();++i) fixed.insert(edge(i,(i+1)%outer.size()));
    for (Index i=0;i<inner.size();++i) fixed.insert(edge(outer.size()+i,outer.size()+(i+1)%inner.size()));
    for (int pass=0;pass<8;++pass) {
        std::unordered_map<Edge,Index> mid;
        for (auto t:cells) {
            V cap[]={nodes[t[0]],nodes[t[1]],nodes[t[2]]};
            Index wall=pass<3?none:crossing_wall(split,faces,cap,cut.limit*1e-7);
            if (pass>=3 && wall==none) continue;
            for (int k=0;k<3;++k) {
                Index a=t[k],b=t[(k+1)%3];
                Edge key=edge(a,b);
                if (fixed.count(key) || mid.count(key)) continue;
                V p=(nodes[a]+nodes[b])*0.5;
                double z=split.surface.height(p);
                if (wall==none) {
                    if (std::abs(z-p.Z())<cut.limit*0.003) continue;
                } else {
                    // A chord across a tight concavity may poke outside.
                    // Constrain the new interior sample to the material
                    // side of that facet, keeping the entire seam fixed.
                    auto v=faces[wall];
                    const auto& pts=split.tree.local;
                    V q=pts[v[0]],normal=(pts[v[1]]-q).Crossed(pts[v[2]]-q);
                    q-=split.surface.origin;
                    if (split.inverted) normal.Reverse();
                    normal.Normalize();
                    if (std::abs(normal.Z())>1e-6) {
                        V sample(p.X(),p.Y(),z);
                        double outside=(sample-q).Dot(normal)+cut.limit*1e-5;
                        if (outside>0) z-=outside/normal.Z();
                    }
                    z=std::clamp(z,p.Z()-cut.limit*0.01,p.Z()+cut.limit*0.01);
                }
                p.SetZ(z);
                mid.emplace(key,nodes.size());
                nodes.push_back(p);
                ids.push_back(part.add(split.world(cut,p)));
            }
        }
        if (mid.empty()) { if (pass>=3) break; pass=2; continue; }
        std::vector<Face> refined;
        for (auto t:cells) {
            std::vector<Face> pending{t};
            for (int i=0;i<3;++i) {
                Index a=t[i],b=t[(i+1)%3];
                auto it=mid.find(edge(a,b));
                if (it==mid.end()) continue;
                for (auto& f:pending) {
                    auto start=std::find(f.begin(),f.end(),a);
                    if (start==f.end()) continue;
                    int j=start-f.begin();
                    if (f[(j+1)%3]!=b) continue;
                    Index c=f[(j+2)%3];
                    f={a,it->second,c};
                    pending.push_back({it->second,b,c});
                    break;
                }
            }
            refined.insert(refined.end(),pending.begin(),pending.end());
        }
        cells.swap(refined);
    }
    for (auto t:cells) part.tri(ids.at(t[0]),ids.at(t[1]),ids.at(t[2]),flip);
}

// A radial strip keeps each fan crease on an edge. On a smooth cut,
// sample additional rings between the connector and the outside wall.
bool radial_fill(Split& split,const PinCut& cut,int side,const std::vector<V>& inner,
                 const std::vector<Index>& base) {
    auto& part=split.parts[side];
    const auto& outer=split.seam;
    const Index m=outer.size(),n=inner.size();
    for (Index i=0;i<m;++i)
        if (cross(outer[i],outer[(i+1)%m])<=0) return false;
    auto theta=[](V v){double t=angle(v);return t<0?t+2*pi:t;};
    Index start=0;
    for (Index i=1;i<m;++i) if (theta(outer[i])<theta(outer[start])) start=i;
    const auto before=part.faces.size(),points=part.points.size();
    std::vector<Index> ids=base;
    std::vector<V> ring=inner;
    if (split.surface.fit) {
        for (int step=1;step<6;++step) {
            Index k=0;
            std::vector<Index> next;
            for (Index j=0;j<n;++j) {
                V p=inner[j];
                while (k<m && theta(outer[(start+k)%m])<=theta(p)) ++k;
                V a=outer[(start+k+m-1)%m],b=outer[(start+k)%m];
                double scale=cross(a,b)/cross(p,b-a);
                if (!(scale>1)) throw std::invalid_argument("Socket extends beyond the mesh seam");
                V q=p*(1+(scale-1)*step/6.);
                double z=split.surface.height(q);
                if (split.repaired) {
                    V rim=a+(b-a)*(cross(p,a)/cross(b-a,p));
                    z+=(rim.Z()-split.surface.height(rim))*step/6.;
                }
                q.SetZ(z);
                ring[j]=q;
                next.push_back(part.add(split.world(cut,q)));
            }
            for (Index j=0;j<n;++j) {
                Index l=(j+1)%n;
                part.tri(next[j],next[l],ids[j],side);
                part.tri(ids[j],next[l],ids[l],side);
            }
            ids=std::move(next);
        }
    }
    Index i=0,j=0;
    while (i<m || j<n) {
        Index a=(start+i+m-1)%m,b=(start+i)%m,u=(j+n-1)%n,v=j%n;
        bool advance=i<m && (j==n || theta(outer[b])<=theta(ring[v])+1e-10);
        V p=outer[a],q=advance?outer[b]:ring[v],r=ring[u];
        if (cross(q-p,r-p)<=0) {
            part.faces.resize(before);
            part.points.resize(points);
            return false;
        }
        part.tri(part.boundary[a],advance?part.boundary[b]:ids[v],ids[u],side);
        if (advance) ++i; else ++j;
    }
    return true;
}

Index connector(Split& split,const PinCut& cut,const Face* faces,int side,double sign,double clearance) {
    auto& part=split.parts[side];
    part.points.resize(part.basePoints);
    part.faces.resize(part.baseFaces);
    const auto& surface=split.surface;
    const double end=cut.depth+clearance;
    // Intersect a generator of the tapered profile with the fitted surface.
    // The generator can follow a corner or the boundary along a fixed ray.
    auto seat=[&](double gap,auto position) {
        double delta=gap;
        for (int k=0;k<24;++k) {
            V p=position(delta);
            p.SetZ(surface.height(p));
            double z=sign*(p.Z()-surface.shift);
            double next=gap-z*cut.slope;
            if (cut.inradius()+delta<=tol) break;
            if (std::abs(next-delta)<1e-10 || (k==23 && std::abs(next-delta)<tol)) {
                if (z>=gap+cut.depth-tol) break;
                return p;
            }
            delta=next;
        }
        throw std::invalid_argument("Reduce the taper or increase depth to clear the cut surface");
    };
    std::vector<double> angles;
    for (int i=0;i<96;++i) angles.push_back(2*pi*i/96);
    // A non-square rectangle changes corner angles with taper and offset.
    // Include both sets on both caps to preserve the same outer triangulation.
    for (unsigned i=0;i<cut.sides;++i) {
        for (double gap:{0.,cut.offset}) {
            V corner=seat(gap,[&](double delta){return cut.corner(i,delta);});
            angles.push_back(angle(corner)<0?angle(corner)+2*pi:angle(corner));
        }
    }
    for (auto p:surface.rim) {
        p-=surface.origin;
        angles.push_back(angle(p)<0?angle(p)+2*pi:angle(p));
    }
    // Match angular stations on repaired rims so the last strip cannot
    // span a detour across a narrow fold.
    if (split.repaired) {
        for (auto p:split.seam) angles.push_back(angle(p)<0?angle(p)+2*pi:angle(p));
    }
    std::sort(angles.begin(),angles.end());
    angles.erase(std::unique(angles.begin(),angles.end(),[](double a,double b){return b-a<1e-6;}),angles.end());
    if (2*pi-angles.back()<1e-6) angles.pop_back();
    auto add=[&](V v){ return part.add(split.world(cut,v)); };
    Index centre=add({0,0,surface.shift+sign*end});
    std::vector<V> inner;
    std::vector<Index> base,tip,collar;
    for (double theta:angles) {
        V ray(std::cos(theta),std::sin(theta),0);
        auto along=[&](double delta) {
            double radius=cut.radius+delta;
            if (cut.sides) {
                radius=1e100;
                for (unsigned i=0;i<cut.sides;++i) {
                    double dot=cut.wall(i).Dot(ray);
                    if (dot>0) radius=std::min(radius,(cut.support(i)+delta)/dot);
                }
            }
            return ray*radius;
        };
        // Both caps have identical triangulation outside the socket. Only the
        // pin-side cap needs the extra strip across the radial clearance.
        V p=seat(cut.offset,along);
        inner.push_back(p);
        collar.push_back(add(p));
        V foot=clearance==cut.offset?p:seat(clearance,along);
        base.push_back(clearance==cut.offset?collar.back():add(foot));
        // Map corresponding positions on each wall to the tip. Using the
        // original ray at the tip would bevel rectangular corners.
        double bottom=clearance-sign*(foot.Z()-surface.shift)*cut.slope;
        double top=clearance-end*cut.slope;
        V q=along(top);
        if (cut.sides==4) {
            q.SetX(foot.X()*(cut.radius+top)/(cut.radius+bottom));
            q.SetY(foot.Y()*(cut.halfHeight+top)/(cut.halfHeight+bottom));
        }
        q.SetZ(surface.shift+sign*end);
        tip.push_back(add(q));
    }
    for (Index i=0;i<base.size();++i) {
        Index j=(i+1)%base.size();
        part.tri(collar[i],collar[j],base[i],side);
        part.tri(base[i],collar[j],base[j],side);
        part.tri(base[i],base[j],tip[j],side);
        part.tri(base[i],tip[j],tip[i],side);
        part.tri(centre,tip[i],tip[j],side);
    }
    Index firstCap=part.faces.size();
    if (!radial_fill(split,cut,side,inner,collar))
        fill(split,cut,faces,part,split.seam,inner,collar,side);
    return firstCap;
}

// The first material interval along the inward axis. A recessed end
// can leave the unshifted centre in air. Never skip through a cavity to
// reach another interval. Face orientation distinguishes entry from exit.
std::pair<double,double> centre_range(const Split& split,const Face* faces,double direction,double span) {
    double entry=1e100,exit=1e100;
    const auto& tree=split.tree;
    const auto& origin=split.surface.origin;
    tree.query({origin+V(0,0,direction>0?0.:-1e100),origin+V(0,0,direction>0?1e100:0.)},[&](Index f) {
        auto t=faces[f];
        V a=tree.local[t[0]]-origin,b=tree.local[t[1]]-origin,c=tree.local[t[2]]-origin;
        double d=cross(b-a,c-a);
        if (d==0) return;
        double u=cross(b,c)/d,v=cross(c,a)/d,w=cross(a,b)/d;
        if (u<0 || v<0 || w<0) return;
        double z=direction*(a.Z()*u+b.Z()*v+c.Z()*w);
        if (z<0) return;
        if ((direction*d>0)!=split.inverted) exit=std::min(exit,z);
        else entry=std::min(entry,z);
    });
    if (exit==1e100) throw std::invalid_argument("The centroid must lie inside material");
    return {entry<exit?entry+20*tol:0.,std::min(span,exit-20*tol)};
}

using Sink=void(*)(void*,const Point*,size_t,const Face*,size_t,const Index*,size_t,size_t,size_t,size_t,const Point*);
extern "C" int pamat_cut_pin_mesh(PinCut* cut,Split* split,const Face* faces,
    Index* failed,Sink receive,void* context,char* error,size_t size) {
    return checked([&]{
        int socket=cut->reverse?split->small:1-split->small;
        double sign=socket?1:-1;
        auto& surface=split->surface;
        // Keep the cached tree and outline in the original pick frame.
        // Only the connector and cap use coordinates relative to the pin.
        surface.origin=V();
        surface.shift=0;
        V centre=cut->pinCentre(split->outline);
        centre.SetZ(surface.height(centre));
        surface.origin=centre;
        cut->origin=coords(split->world(*cut,centre));
        for (Index i=0;i<split->outline.size();++i) split->seam[i]=split->outline[i]-centre;
        const double requested=cut->depth;
        bool fitted=false;
        auto attempt=[&](double shift) {
            surface.shift=shift;
            surface.seat=cut->reach(cut->offset);
            cut->depth=requested;
            fit(*split,*cut,faces,sign);
            fitted=true;
            // Both pieces use the same outer cap. Do not publish either
            // piece until the connector and both fills have succeeded.
            Index start=0;
            std::exception_ptr secondFailure;
            pamat::parallel_ranges(2,split->seam.size()>=256?1:2,[&](size_t begin,size_t end){
                if (!begin) start=connector(*split,*cut,faces,0,sign,socket==0?cut->offset:0.);
                if (end==2) {
                    try { connector(*split,*cut,faces,1,sign,socket==1?cut->offset:0.); }
                    catch (...) { secondFailure=std::current_exception(); }
                }
            });
            check_caps(*split,*cut,faces,split->parts[0],start,failed);
            if (secondFailure) std::rethrow_exception(secondFailure);
        };
        double direction=split->small?-1.:1.;
        const double span=cut->limit/0.05;
        auto [start,reach]=centre_range(*split,faces,direction,span);
        try {
            if (start>0 || reach<=0) throw std::invalid_argument("The centroid must lie inside material");
            attempt(0);
        } catch (const std::invalid_argument&) {
            if (reach<=start) throw;
            // Preserve explicit breakthrough errors if the original seat
            // works with a shorter pin. Other failures may move the seat,
            // but must still satisfy every explicit input.
            if (!fitted && !cut->automatic && start==0) {
                PinCut automatic=*cut;
                automatic.automatic=true;
                bool shorterFits=false;
                try { fit(*split,automatic,faces,sign); shorterFits=true; }
                catch (const std::invalid_argument&) {}
                if (shorterFits) throw;
            }
            // Keep the seat inside the projected rim and do not jump
            // across a cavity along the centre line.
            for (size_t j=0;j<split->seam.size();++j) {
                V a=split->seam[j],e=split->seam[(j+1)%split->seam.size()]-a;
                a.SetZ(0); e.SetZ(0);
                if (e.SquareModulus()>0) a+=e*std::clamp(-a.Dot(e)/e.SquareModulus(),0.,1.);
                if (a.Modulus()<=cut->reach(cut->offset)+tol) throw;
            }
            Index initial=*failed;
            auto works=[&](double d) {
                try { attempt(direction*d); return true; }
                catch (const std::invalid_argument&) { return false; }
            };
            // A fold can create disjoint feasible ranges. Bracket the
            // first observed fit before refining its near end.
            double low=start,high=0;
            for (int i=1;i<=64;++i) {
                double d=start+(reach-start)*i/64;
                if (works(d)) {high=d;break;}
                low=d;
            }
            if (!high) { *failed=initial; throw; }
            for (int j=0;j<12 && high-low>tol;++j) {
                double mid=(low+high)*0.5;
                if (works(mid)) high=mid; else low=mid;
            }
            attempt(direction*high);
        }
        auto base=split->world(*cut,V(0,0,surface.shift));
        for (int i=0;i<2;++i) {
            int side=i?split->small:1-split->small;
            auto& p=split->parts[side];
            Point shift=coords(xyz(cut->normal)*(i?(side?2.:-2.)*cut->depth:0.));
            if (side!=socket) base+=xyz(shift);
            receive(context,p.points.data(),p.points.size(),p.faces.data(),p.faces.size(),
                    p.runs.data(),p.runs.size(),p.unchanged,p.basePoints,p.baseFaces,&shift);
        }
        // Keep the cached split in the original frame, including on orientation changes.
        cut->origin=coords(base);
        cut->normal=coords(xyz(cut->normal)*sign);
    },error,size);
}
} // namespace
