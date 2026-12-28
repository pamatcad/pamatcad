//! Mesh intersections in section-plane coordinates. Keep open chains and loops
//! separate, including where their only contact is a single branch vertex.
use super::{vector, PlacedMesh, PlaneFrame};
use crate::model::construction::{dot, sub};
use std::collections::{BTreeMap, BTreeSet};

type P = [f64; 2];
const EPS: f64 = 1e-8;

impl PlacedMesh {
    pub(crate) fn cross_section(&self, frame: PlaneFrame) -> Vec<Vec<P>> {
        let mesh = self.geometry();
        let points: Vec<_> = mesh
            .points
            .iter()
            .map(|&p| {
                let d = sub(vector(self.matrix, p, true), frame.origin);
                let z = dot(d, frame.normal);
                (
                    [dot(d, frame.u), dot(d, frame.v)],
                    if z.abs() < EPS { 0. } else { z },
                )
            })
            .collect();
        // A mesh may duplicate vertices along seams. Weld only coincident cuts.
        let mut cells = BTreeMap::<[i64; 2], Vec<usize>>::new();
        let mut vertices = Vec::<P>::new();
        let mut vertex = |p: P| {
            let key = p.map(|v| (v / EPS).floor() as i64);
            for dx in -1..=1i64 {
                for dy in -1..=1i64 {
                    let cell = [key[0].saturating_add(dx), key[1].saturating_add(dy)];
                    if let Some(ids) = cells.get(&cell) {
                        for &id in ids {
                            let q = vertices[id];
                            if (p[0] - q[0]).hypot(p[1] - q[1]) <= EPS {
                                return id;
                            }
                        }
                    }
                }
            }
            let id = vertices.len();
            vertices.push(p);
            cells.entry(key).or_default().push(id);
            id
        };
        let mut edges = BTreeSet::new();
        let mut flat = BTreeSet::new();
        for tri in &mesh.triangles {
            let t = tri.map(|id| points[id as usize]);
            if t.iter().all(|v| v.1 > 0.) || t.iter().all(|v| v.1 < 0.) {
                continue;
            }
            let coplanar = t.iter().all(|v| v.1 == 0.);
            let mut ends = [0; 2];
            let mut n = 0;
            for i in 0..3 {
                let ((a, z), (b, w)) = (t[i], t[(i + 1) % 3]);
                if coplanar {
                    let (u, v) = (vertex(a), vertex(b));
                    let edge = (u.min(v), u.max(v));
                    // Two coplanar triangles share an interior diagonal.
                    if u != v && !flat.insert(edge) {
                        flat.remove(&edge);
                    }
                } else if z == 0. || (z < 0. && w > 0.) || (z > 0. && w < 0.) {
                    ends[n] = vertex(if z == 0. {
                        a
                    } else {
                        std::array::from_fn(|k| a[k] + (b[k] - a[k]) * (z / (z - w)))
                    });
                    n += 1;
                }
            }
            let [a, b] = ends;
            if n == 2 && a != b {
                edges.insert((a.min(b), a.max(b)));
            }
        }
        edges.extend(flat);
        let mut adjacent = vec![vec![]; vertices.len()];
        for &(a, b) in &edges {
            adjacent[a].push(b);
            adjacent[b].push(a);
        }
        let mut paths = vec![];
        // Visit endpoints first, then the remaining cycles.
        for cycle in [false, true] {
            for (start, neighbors) in adjacent.iter().enumerate() {
                if (neighbors.len() == 2) != cycle {
                    continue;
                }
                for &next in neighbors {
                    let (mut a, mut b) = (start, next);
                    let mut path = vec![];
                    while edges.remove(&(a.min(b), a.max(b))) {
                        if path.is_empty() {
                            path.push(vertices[a]);
                        }
                        path.push(vertices[b]);
                        if b == start || adjacent[b].len() != 2 {
                            break;
                        }
                        let other = adjacent[b][usize::from(adjacent[b][0] == a)];
                        (a, b) = (b, other);
                    }
                    if !path.is_empty() {
                        paths.push(path);
                    }
                }
            }
        }
        paths
    }
}
