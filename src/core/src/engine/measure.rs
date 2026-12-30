use crate::{
    error::{CoreError, ErrorCode, Result},
    kernel::MeasurementShape,
    model::{Body, Scene},
    protocol::{
        ConstructionPointInput, MeasureAngle, MeasureDistance, MeasureGeometry, MeasurePair,
        MeasurePick, MeasuredItem, Measurement,
    },
};

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}

fn measurement_body<'a>(
    scene: &'a Scene,
    scene_id: &str,
    body_id: &str,
    revision: &str,
) -> Result<&'a Body> {
    if scene_id != scene.data.id {
        return Err(invalid("Measurement input belongs to another scene"));
    }
    let body = scene
        .bodies
        .get(body_id)
        .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Measurement body is unavailable"))?;
    if body.revision.to_string() != revision {
        return Err(invalid(
            "Measurement selection is stale. Select the geometry again.",
        ));
    }
    Ok(body)
}

fn resolve(
    scene: &Scene,
    pick: MeasurePick,
) -> Result<(MeasurementShape, MeasuredItem, Option<[f64; 3]>)> {
    if pick
        .hit
        .is_some_and(|point| point.iter().any(|value| !value.is_finite()))
    {
        return Err(invalid("Measurement click must be a finite point"));
    }
    let position = match pick.geometry {
        MeasureGeometry::Point(point) => {
            scene.construction_point(&mut ConstructionPointInput::Construction { point })?
        }
        MeasureGeometry::SketchPoint(point) => {
            scene.construction_point(&mut ConstructionPointInput::Sketch { point })?
        }
        MeasureGeometry::Vertex(vertex) => {
            let body =
                measurement_body(scene, &vertex.scene_id, &vertex.body_id, &vertex.revision)?;
            let shape = MeasurementShape::vertex(&body.shape, vertex.vertex_id)?;
            let position = shape.sample([0.; 3])?;
            return Ok((shape, MeasuredItem::Point { position }, Some(position)));
        }
        MeasureGeometry::Edge(edge) => {
            let body = measurement_body(scene, &edge.scene_id, &edge.body_id, &edge.revision)?;
            let shape = MeasurementShape::edge(&body.shape, edge.edge_id)?;
            let item = MeasuredItem::Edge {
                length_mm: shape.edge_length_mm,
                radius_mm: shape.radius_mm,
            };
            let anchor = pick.hit.map(|hit| shape.sample(hit)).transpose()?;
            return Ok((shape, item, anchor));
        }
        MeasureGeometry::Face(face) => {
            let (body, slot) = scene.resolve_face(&face)?;
            let shape = MeasurementShape::face(&body.shape, slot)?;
            let properties = body.shape.face_properties(slot)?;
            let item = MeasuredItem::Face {
                area_mm2: properties.area_mm2,
                surface: properties.surface,
                radius_mm: shape.radius_mm,
            };
            let anchor = pick.hit.map(|hit| shape.sample(hit)).transpose()?;
            return Ok((shape, item, anchor));
        }
    };
    Ok((
        MeasurementShape::point(position)?,
        MeasuredItem::Point { position },
        Some(position),
    ))
}

fn difference(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|axis| b[axis] - a[axis])
}

fn norm(v: [f64; 3]) -> f64 {
    v[0].hypot(v[1]).hypot(v[2])
}

fn distance(endpoints: [[f64; 3]; 2]) -> MeasureDistance {
    MeasureDistance {
        distance_mm: norm(difference(endpoints[0], endpoints[1])),
        endpoints,
    }
}

fn angle(points: [[f64; 3]; 3]) -> MeasureAngle {
    let a = difference(points[1], points[0]);
    let b = difference(points[1], points[2]);
    let degrees = |omit: Option<usize>| {
        let project = |mut vector: [f64; 3]| {
            if let Some(axis) = omit {
                vector[axis] = 0.;
            }
            vector
        };
        let (a, b) = (project(a), project(b));
        let (la, lb) = (norm(a), norm(b));
        if la <= 1e-9 || lb <= 1e-9 {
            return None;
        }
        let a = a.map(|value| value / la);
        let b = b.map(|value| value / lb);
        let cross = std::array::from_fn(|i| {
            a[(i + 1) % 3] * b[(i + 2) % 3] - a[(i + 2) % 3] * b[(i + 1) % 3]
        });
        let dot = a.into_iter().zip(b).map(|(x, y)| x * y).sum();
        Some(norm(cross).atan2(dot).to_degrees())
    };
    MeasureAngle {
        points,
        degrees: degrees(None),
        xy_degrees: degrees(Some(2)),
        xz_degrees: degrees(Some(1)),
        yz_degrees: degrees(Some(0)),
    }
}

pub(super) fn measure(scene: &Scene, picks: Vec<MeasurePick>) -> Result<Measurement> {
    if !(1..=3).contains(&picks.len()) {
        return Err(invalid("Select between one and three items to measure"));
    }
    let mut shapes = Vec::new();
    let mut items = Vec::new();
    let mut anchors = Vec::new();
    for pick in picks {
        let (shape, item, anchor) = resolve(scene, pick)?;
        shapes.push(shape);
        items.push(item);
        anchors.push(anchor);
    }
    let mut pairs = Vec::new();
    for (i, pair) in shapes.windows(2).enumerate() {
        let j = i + 1;
        let (shortest, longest) = pair[0].distances(&pair[1])?;
        let components_mm = difference(shortest[0], shortest[1]).map(f64::abs);
        let shortest = distance(shortest);
        let point_pair = matches!(items[i], MeasuredItem::Point { .. })
            && matches!(items[j], MeasuredItem::Point { .. });
        pairs.push(MeasurePair {
            items: [i, j],
            components_mm,
            shortest,
            longest: if point_pair { None } else { longest.map(distance) },
        });
    }
    let angle = match anchors.as_slice() {
        [Some(a), Some(b), Some(c)] => Some(angle([*a, *b, *c])),
        _ => None,
    };
    Ok(Measurement {
        items,
        pairs,
        angle,
    })
}
