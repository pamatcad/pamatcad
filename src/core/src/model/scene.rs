use crate::{
    error::{CoreError, ErrorCode, Result},
    kernel::Shape,
    protocol::*,
    sketch::Sketch,
};
use std::{collections::BTreeMap, ops::Range};

#[derive(Clone)]
pub struct Body {
    pub reference: BodyRef,
    pub shape: Shape,
    pub created_at: u64,
    pub revision: u64,
}

#[derive(Clone)]
pub struct StoredFeature {
    pub(crate) intersection: Option<crate::sketch::intersect::IntersectionGeometry>,
    pub pattern_tools: Vec<Shape>,
    pub tool_revision: u64,
    pub data: Feature,
    pub faces_by_body: BTreeMap<String, Vec<(usize, Range<usize>)>>,
    pub fillet_faces: BTreeMap<String, Vec<(usize, bool, Vec<String>)>>,
    pub chamfer_faces: BTreeMap<String, Vec<(usize, bool, Vec<String>)>>,
}

#[derive(Clone)]
pub struct Scene {
    pub(crate) face_topology: super::FaceTopology,
    pub data: SceneData,
    pub sketches: BTreeMap<String, Sketch>,
    pub parameters: BTreeMap<String, DocumentParameter>,
    pub bodies: BTreeMap<String, Body>,
    pub timeline: Vec<TimelineEntry>,
    pub features: BTreeMap<String, std::rc::Rc<StoredFeature>>,
    // Historical body/slot pairs resolve directly to distinct current descendants.
    pub face_successors: BTreeMap<(String, usize), Vec<(String, usize)>>,
}

impl Scene {
    pub fn new(id: String, name: Option<String>, units: SceneUnits) -> Self {
        let plane = |name| PlaneRef {
            scene_id: id.clone(),
            id: format!("{id}:origin:{name}"),
        };
        let planes = Planes {
            xy: plane("xy"),
            xz: plane("xz"),
            yz: plane("yz"),
        };
        let plane_objects = [(&planes.xy, Plane::Xy), (&planes.xz, Plane::Xz), (&planes.yz, Plane::Yz)]
            .into_iter().map(|(reference, plane)| ConstructionPlane {
                reference: reference.clone(), name: format!("{:?}", plane).to_uppercase(),
                frame: PlaneFrame::builtin(plane), display: PlaneDisplay::builtin(),
            }).collect();
        let axis = |name: &str| AxisRef { scene_id: id.clone(), id: format!("{id}:origin:{name}") };
        let axes = Axes { x: axis("x"), y: axis("y"), z: axis("z") };
        let objects = [(&axes.x, "X axis", [1., 0., 0.]), (&axes.y, "Y axis", [0., 1., 0.]), (&axes.z, "Z axis", [0., 0., 1.])]
            .into_iter().map(|(reference, name, direction)| ConstructionAxis {
                reference: reference.clone(), name: name.into(), geometry: AxisGeometry { origin: [0.; 3], direction },
            }).collect();
        Self {
            face_topology: Default::default(),
            data: SceneData {
                id,
                name,
                units,
                construction: Construction {
                    builtin: BuiltinConstruction { planes, axes },
                    axes: objects,
                    planes: plane_objects,
                    points: vec![], helices: vec![], thread_annotations:vec![],
                    plane_displays: BTreeMap::new(),
                },
            },
            sketches: BTreeMap::new(),
            parameters: BTreeMap::new(),
            bodies: BTreeMap::new(),
            timeline: Vec::new(),
            features: BTreeMap::new(),
            face_successors: BTreeMap::new(),
        }
    }

    pub(crate) fn apply_plane_displays(&mut self, displays: &BTreeMap<String, PlaneDisplay>) {
        self.data.construction.plane_displays = displays.clone();
        for p in &mut self.data.construction.planes {p.display=displays.get(&p.reference.id).copied().unwrap_or_else(||if p.reference.id.starts_with(&format!("{}:origin:",self.data.id)){PlaneDisplay::builtin()}else{PlaneDisplay::default()});}
    }

    pub fn has_plane(&self, plane: &PlaneRef) -> bool { self.plane(plane).is_ok() }

    pub(crate) fn plane(&self, reference: &PlaneRef) -> Result<&ConstructionPlane> {
        self.data.construction.planes.iter().find(|p| p.reference == *reference)
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Construction plane does not exist in this scene"))
    }

    pub(crate) fn support_frame(&self, support: &SketchSupport) -> Result<PlaneFrame> {
        match support {
            SketchSupport::Plane(p) => Ok(self.plane(p)?.frame),
            SketchSupport::Face(f) => { let (body, slot) = self.resolve_face(f)?; body.shape.face_frame(slot) }
        }
    }

    pub(crate) fn install_construction(&mut self, feature: &Feature) {
        if let Operation::Helix { points, .. }=&feature.operation {
            let objects=&mut self.data.construction.helices;
            objects.retain(|p| p.reference.id!=feature.id);
            objects.push(ConstructionHelix { reference:HelixRef {scene_id:self.data.id.clone(),id:feature.id.clone()},name:"Helix".into(),points:points.clone() });
            return;
        }
        let Operation::Construction { definition, resolved: Some(geometry), .. } = &feature.operation else { return; };
        let name=definition.name().to_owned();
        let id = feature.id.clone(); let scene_id = self.data.id.clone();
        let objects = &mut self.data.construction;
        match geometry {
            ConstructionGeometry::Plane { frame } => {
                let display = objects.plane_displays.get(&id).copied().unwrap_or_default();
                objects.planes.retain(|p| p.reference.id != id);
                objects.planes.push(ConstructionPlane { reference: PlaneRef { scene_id, id: id.clone() }, name: name.clone(), frame: *frame, display });
            },
            ConstructionGeometry::Axis { geometry } => {
                objects.axes.retain(|a| a.reference.id != id);
                objects.axes.push(ConstructionAxis { reference: AxisRef { scene_id, id: id.clone() }, name: name.clone(), geometry: geometry.clone() });
            },
            ConstructionGeometry::Point { position } => {
                objects.points.retain(|p| p.reference.id != id);
                objects.points.push(ConstructionPoint { reference: PointRef { scene_id, id: id.clone() }, name: name.clone(), position: *position });
            },
        }
    }

    pub(crate) fn global_axis(&self, axis: GlobalAxis) -> &AxisRef {
        let axes = &self.data.construction.builtin.axes;
        match axis { GlobalAxis::X => &axes.x, GlobalAxis::Y => &axes.y, GlobalAxis::Z => &axes.z }
    }

    pub(crate) fn axis(&self, reference: &AxisRef) -> Result<&ConstructionAxis> {
        if reference.scene_id != self.data.id {
            return Err(CoreError::new(ErrorCode::InvalidParameter, "Construction axis belongs to another scene"));
        }
        self.data.construction.axes.iter().find(|axis| axis.reference == *reference)
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Construction axis does not exist"))
    }

    pub(crate) fn face_descendants(
        &self,
        original: &str,
        slots: Range<usize>,
    ) -> Result<Vec<(&Body, usize)>> {
        let mut faces = std::collections::BTreeSet::new();
        for slot in slots {
            if let Some(descendants) = self.face_successors.get(&(original.to_owned(), slot)) {
                faces.extend(descendants.iter().cloned());
            } else if let Some(body) = self.bodies.get(original) {
                if slot < body.shape.slot_count() {
                    faces.extend(
                        body.shape
                            .face_ids(Some(slot..slot + 1))?
                            .into_iter()
                            .map(|id| (original.to_owned(), id)),
                    );
                }
            }
        }
        Ok(faces
            .into_iter()
            .filter_map(|(id, slot)| self.bodies.get(&id).map(|body| (body, slot)))
            .collect())
    }

    pub(crate) fn resolve_face(&self, face: &FaceRef) -> Result<(&Body, usize)> {
        if face.scene_id() != self.data.id {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Face belongs to another scene",
            ));
        }
        if let FaceRef::Named { face_key, .. } = face {
            let faces = self.face_topology.resolve(self, face_key)?;
            return match faces.as_slice() {
                [face] => Ok(*face),
                [] => Err(CoreError::new(ErrorCode::NotFound, "The referenced face no longer exists")),
                _ => Err(CoreError::new(ErrorCode::AmbiguousFace, "Multiple matching faces: the reference has several surviving descendants")),
            };
        }
        let body_id = match face {
            FaceRef::Named { .. } => unreachable!(),
            FaceRef::Origin { body_id, .. } | FaceRef::Selected { body_id, .. } => body_id,
        };
        let slots = match face {
            FaceRef::Named { .. } => unreachable!(),
            FaceRef::Selected { face_id, .. } => vec![*face_id],
            FaceRef::Origin { origin, .. } => {
                let feature = self
                    .features
                    .get(&origin.feature)
                    .filter(|feature| feature.data.new_solids.iter().any(|r| &r.id == body_id))
                    .ok_or_else(|| {
                        CoreError::new(
                            ErrorCode::NotFound,
                            "This feature did not create the selected body",
                        )
                    })?;
                feature
                    .faces_by_body
                    .get(body_id)
                    .into_iter()
                    .flatten()
                    .map(|(_, range)| match origin.role {
                        FaceRole::EndCap1 => range.start,
                    })
                    .collect()
            }
        };
        let mut faces = Vec::new();
        for slot in slots {
            faces.extend(self.face_descendants(body_id, slot..slot.saturating_add(1))?);
        }
        faces.sort_by(|(a, i), (b, j)| (&a.reference.id, i).cmp(&(&b.reference.id, j)));
        faces.dedup_by(|(a, i), (b, j)| a.reference.id == b.reference.id && i == j);
        match faces.as_slice() {
            [face] => Ok(*face),
            [] => Err(CoreError::new(ErrorCode::NotFound, "No matching face")),
            _ => Err(CoreError::new(
                ErrorCode::AmbiguousFace,
                "Multiple matching faces",
            )),
        }
    }
}
