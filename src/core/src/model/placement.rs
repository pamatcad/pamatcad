use super::Scene;
use crate::{error::Result, protocol::*};

pub(crate) const IDENTITY: PlacementMatrix = [[1., 0., 0., 0.], [0., 1., 0., 0.], [0., 0., 1., 0.]];

pub(crate) fn compose(a: PlacementMatrix, b: PlacementMatrix) -> PlacementMatrix {
    std::array::from_fn(|i| {
        std::array::from_fn(|j| {
            (0..3).map(|k| a[i][k] * b[k][j]).sum::<f64>() + if j == 3 { a[i][3] } else { 0. }
        })
    })
}

pub(crate) fn inverse(m: PlacementMatrix) -> PlacementMatrix {
    std::array::from_fn(|i| {
        std::array::from_fn(|j| {
            if j < 3 {
                m[j][i]
            } else {
                -(0..3).map(|k| m[k][i] * m[k][3]).sum::<f64>()
            }
        })
    })
}

pub(crate) fn vector(m: PlacementMatrix, v: [f64; 3], point: bool) -> [f64; 3] {
    std::array::from_fn(|i| {
        (0..3).map(|k| m[i][k] * v[k]).sum::<f64>() + if point { m[i][3] } else { 0. }
    })
}

pub(crate) fn placed_frame(m: PlacementMatrix, frame: PlaneFrame) -> PlaneFrame {
    let u = vector(m, frame.u, false);
    let v = vector(m, frame.v, false);
    PlaneFrame {
        origin: vector(m, frame.origin, true),
        u,
        v,
        normal: [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ],
    }
}

impl SpatialTransform {
    pub(crate) fn resolve(&mut self, scene: &Scene) -> Result<PlacementMatrix> {
        self.resolve_with_origin(scene, [0.; 3])
    }

    pub(crate) fn resolve_with_origin(
        &mut self,
        scene: &Scene,
        default_origin: [f64; 3],
    ) -> Result<PlacementMatrix> {
        self.resolve_in_basis(scene, default_origin, IDENTITY)
    }

    pub(crate) fn resolve_in_basis(
        &mut self,
        scene: &Scene,
        default_origin: [f64; 3],
        mut basis: PlacementMatrix,
    ) -> Result<PlacementMatrix> {
        let mut matrix = IDENTITY;
        let origin;
        let mut translation = [0.; 3];
        match self {
            Self::Move {
                pivot,
                translation: distances,
                rotation,
            } => {
                origin = if let Some(point) = pivot {
                    scene.construction_point(point)?
                } else {
                    default_origin
                };
                for axis in 0..3 {
                    translation[axis] =
                        distances[axis].resolve_in_scene(scene, scene.data.units.length)?;
                    let (s, c) = rotation[axis]
                        .resolve_in_scene(scene, scene.data.units.angle)?
                        .to_radians()
                        .sin_cos();
                    let mut turn = IDENTITY;
                    let a = (axis + 1) % 3;
                    let b = (axis + 2) % 3;
                    turn[a][a] = c;
                    turn[a][b] = -s;
                    turn[b][a] = s;
                    turn[b][b] = c;
                    matrix = compose(turn, matrix);
                }
                // The selected basis controls directions. The pivot stays in parent coordinates.
                for row in &mut basis {
                    row[3] = 0.;
                }
                if basis != IDENTITY {
                    translation = vector(basis, translation, false);
                    matrix = compose(basis, compose(matrix, inverse(basis)));
                }
            }
            Self::Mirror { plane } => {
                let frame = scene.support_frame(plane)?;
                origin = frame.origin;
                for i in 0..3 {
                    for j in 0..3 {
                        matrix[i][j] -= 2. * frame.normal[i] * frame.normal[j];
                    }
                }
            }
        }
        for i in 0..3 {
            matrix[i][3] =
                origin[i] + translation[i] - (0..3).map(|j| matrix[i][j] * origin[j]).sum::<f64>();
        }
        Ok(matrix)
    }
}
