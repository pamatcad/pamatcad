pub(crate) mod intersect;
mod display;
mod persistence;
pub(crate) use persistence::SavedSketch;
mod edit;
mod fitting;
mod offsets;
mod patterns;
pub mod primitives;
mod projections;
mod regions;
mod solver;
pub(crate) use solver::capture_line_distance_sides;
mod splines;
mod text;
pub(crate) use text::GlyphCache;
pub mod types;
pub use regions::Boundary;

use crate::{
    error::{CoreError, ErrorCode, Result},
    protocol::*,
};
use regions::Region;
use std::collections::BTreeMap;
use std::{cell::RefCell, rc::Rc};

pub const LINEAR_TOLERANCE: f64 = 1e-7;

pub use crate::protocol::PlaneFrame as Frame;

impl Frame {
    pub fn builtin(plane: Plane) -> Self {
        let x = [1., 0., 0.];
        let y = [0., 1., 0.];
        let z = [0., 0., 1.];
        let (u, v, normal) = match plane {
            Plane::Xy => (x, y, z),
            Plane::Xz => (x, z, [0., -1., 0.]),
            Plane::Yz => (y, z, x),
        };
        Self {
            origin: [0.; 3],
            u,
            v,
            normal,
        }
    }

    pub fn point(self, [u, v]: [f64; 2]) -> [f64; 3] {
        std::array::from_fn(|i| self.origin[i] + u * self.u[i] + v * self.v[i])
    }

    pub(crate) fn coplanar_with(self, other: Self) -> bool {
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let delta = std::array::from_fn(|i| other.origin[i] - self.origin[i]);
        dot(other.normal, self.u).hypot(dot(other.normal, self.v)) <= 1e-12
            && dot(delta, self.normal).abs() <= LINEAR_TOLERANCE
    }
}

pub enum DragGoal {
    Point(String, [f64; 2]),
    CircularEdge(String, [f64; 2]),
}

#[derive(Clone)]
pub struct Sketch {
    pub data: SketchData,
    pub frame: Frame,
    pub regions: Vec<Region>,
    pub(crate) profile_sources: BTreeMap<String, Vec<String>>,
    retained_profiles: BTreeMap<String, Boundary>,
    pub entities: BTreeMap<String, SketchEntity>,
    pub constraints: BTreeMap<String, SketchConstraint>,
    pub dimensions: BTreeMap<String, SketchDimension>,
    pub fixed: BTreeMap<String, BTreeMap<String, Vec<f64>>>,
    pub bindings: BTreeMap<String, BTreeMap<String, FormulaValueRef>>,
    pub status: SketchSolveStatus,
    pub revision: u64,
    pub auto_recompute: bool,
    pub next_id: u64,
    pub saved: Option<Box<Sketch>>,
    pub projections: BTreeMap<String, SketchProjection>,
    pub texts: BTreeMap<String, SketchText>,
    pub ellipse_axes: BTreeMap<String, [Option<String>; 2]>,
    pub splines: BTreeMap<String, SketchSpline>,
    pub offsets: BTreeMap<String, SketchOffset>,
    pub patterns: BTreeMap<String, SketchPattern>,
    pub(crate) pattern_axes: BTreeMap<String, AxisGeometry>,
    solver_cache: solver::Cache,
    region_cache: RefCell<Option<Rc<regions::Cached>>>,
    // Belongs to this evaluated snapshot, never to a sketch ID or edit counter.
    pub(crate) display_digest: std::cell::OnceCell<String>,
    curve_cache: RefCell<BTreeMap<String, Rc<display::CachedCurve>>>,
    glyph_cache: Rc<RefCell<GlyphCache>>,
}

impl Sketch {
    pub(crate) fn new(
        id: String,
        plane: SketchSupport,
        frame: Frame,
        glyph_cache: Rc<RefCell<GlyphCache>>,
    ) -> Self {
        let mut sketch = Self {
            data: SketchData {
                owner_part: None,
                id,
                scene_id: plane.scene_id().to_owned(),
                plane,
                completed: false,
                name: None,
            },
            frame,
            regions: Vec::new(),
            profile_sources: BTreeMap::new(),
            retained_profiles: BTreeMap::new(),
            entities: BTreeMap::new(),
            constraints: BTreeMap::new(),
            dimensions: BTreeMap::new(),
            fixed: BTreeMap::new(),
            bindings: BTreeMap::new(),
            status: SketchSolveStatus {
                state: SketchSolveState::Underconstrained,
                degrees_of_freedom: 0,
                movable_entities: vec![],
                entities: vec![],
                warnings: vec![],
            },
            revision: 0,
            auto_recompute: true,
            next_id: 0,
            saved: None,
            projections: BTreeMap::new(),
            texts: BTreeMap::new(),
            ellipse_axes: BTreeMap::new(),
            splines: BTreeMap::new(),
            offsets: BTreeMap::new(),
            patterns: BTreeMap::new(),
            pattern_axes: BTreeMap::new(),
            solver_cache: solver::Cache::default(),
            region_cache: RefCell::default(),
            display_digest: Default::default(),
            curve_cache: RefCell::default(),
            glyph_cache,
        };
        let origin = sketch.entity_ref("origin");
        sketch.entities.insert(
            "origin".into(),
            SketchEntity {
                reference: origin.clone(),
                geometry: SketchGeometry::Point { position: [0., 0.] },
                construction: true,
                projected: false,
                allow_collapse: false,
            },
        );
        sketch.constraints.insert(
            "origin-fixed".into(),
            SketchConstraint {
                id: "origin-fixed".into(),
                kind: ConstraintKind::Fix,
                parameters: ConstraintParameters {
                    points: vec![origin],
                    curves: vec![],
                },
            },
        );
        sketch.fixed.insert(
            "origin-fixed".into(),
            BTreeMap::from([("origin".into(), vec![0., 0.])]),
        );
        sketch
    }

    pub fn ensure_editable(&self) -> Result<()> {
        if self.data.completed {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Sketch is already complete",
            ));
        }
        Ok(())
    }

    pub fn complete(&mut self) -> Result<SketchData> {
        self.ensure_editable()?;
        self.display_digest.take();
        let regions = regions::evaluate(self)?;
        self.regions = regions;
        self.restore_profiles();
        self.data.completed = true;
        Ok(self.data.clone())
    }

    pub fn all_regions(&self) -> Result<Vec<RegionRef>> {
        if !self.data.completed {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Complete the sketch before selecting regions",
            ));
        }
        Ok(self.regions.iter().map(|r| r.reference.clone()).collect())
    }

    pub fn entity_ref(&self, id: &str) -> SketchEntityRef {
        SketchEntityRef {
            scene_id: self.data.scene_id.clone(),
            sketch_id: self.data.id.clone(),
            id: id.to_owned(),
        }
    }
    pub fn id(&mut self, kind: &str) -> String {
        self.next_id += 1;
        format!("{kind}{}", self.next_id)
    }
    pub fn check_reference(&self, r: &SketchEntityRef) -> Result<()> {
        if r.scene_id != self.data.scene_id
            || r.sketch_id != self.data.id
            || !self.entities.contains_key(&r.id)
        {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Sketch entity reference does not belong to this sketch",
            ));
        }
        Ok(())
    }
    pub fn state(&self) -> SketchState {
        SketchState {
            sketch: self.data.clone(),
            frame: self.frame,
            entities: self.entities.values().cloned().collect(),
            constraints: self
                .constraints
                .values()
                .filter(|c| c.id != "origin-fixed" && self.text_owner(&c.id).is_none()
                    && self.offset_owner(&c.id).is_none() && self.pattern_owner(&c.id).is_none())
                .cloned()
                .collect(),
            dimensions: self.dimensions.values().cloned().collect(),
            status: self.status.clone(),
            revision: self.revision,
            auto_recompute: self.auto_recompute,
            projections: self.projections.values().cloned().collect(),
            texts: self.texts.values().cloned().collect(),
            splines: self.splines.values().cloned().collect(),
            offsets: self.offsets.values().cloned().collect(),
            patterns: self.patterns.values().cloned().collect(),
        }
    }
    pub fn solve(
        &mut self,
        units: SceneUnits,
        external: &BTreeMap<String, (FormulaValueRef, FormulaQuantity<FormulaUnit>)>,
    ) -> Result<()> {
        solver::solve(self, units, external, &[])?;
        self.refresh_derived(units, external, true)?;
        if self.refresh_texts(units, external)? {
            solver::solve(self, units, external, &[])?;
        }
        Ok(())
    }
    pub fn solve_drag(
        &mut self,
        units: SceneUnits,
        external: &BTreeMap<String, (FormulaValueRef, FormulaQuantity<FormulaUnit>)>,
        targets: &[DragGoal],
    ) -> Result<()> {
        solver::solve(self, units, external, targets)?;
        self.refresh_derived(units, external, true)?;
        if self.refresh_texts(units, external)? {
            solver::solve(self, units, external, &[])?;
        }
        Ok(())
    }
    pub fn matching_constraint(
        &self,
        kind: ConstraintKind,
        parameters: &ConstraintParameters,
    ) -> Result<Option<SketchConstraint>> {
        let mut has_output = false;
        let mut has_editable = false;
        for r in parameters.points.iter().chain(&parameters.curves) {
            self.check_reference(r)?;
            self.ensure_text_outline_editable(&r.id)?;
            if self.pattern_owner(&r.id).is_some() {
                has_output = true;
            } else if r.id != "origin"
                && !self.entities[&r.id].projected
                && self.offset_owner(&r.id).is_none()
            {
                has_editable = true;
            }
        }
        let line_orientation = matches!(kind, ConstraintKind::Horizontal | ConstraintKind::Vertical)
            && !parameters.curves.is_empty();
        if has_output && (!has_editable || kind == ConstraintKind::Fix || line_orientation) {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Pattern geometry is read-only. Constrain editable geometry to it.",
            ));
        }
        // Current constraint kinds are unordered within each reference role.
        // Keep points and curves separate, and preserve the stored input order.
        let ids = |refs: &[SketchEntityRef]| {
            let mut ids: Vec<_> = refs.iter().map(|r| r.id.clone()).collect();
            ids.sort();
            ids
        };
        let points = ids(&parameters.points);
        let curves = ids(&parameters.curves);
        Ok(self
            .constraints
            .values()
            .find(|c| {
                c.kind == kind
                    && ids(&c.parameters.points) == points
                    && ids(&c.parameters.curves) == curves
            })
            .cloned())
    }
    pub fn add_constraint(
        &mut self,
        kind: ConstraintKind,
        parameters: ConstraintParameters,
    ) -> Result<SketchConstraint> {
        if let Some(existing) = self.matching_constraint(kind, &parameters)? {
            return Ok(existing);
        }
        let id = self.id("constraint");
        if kind == ConstraintKind::Fix {
            self.fixed.insert(
                id.clone(),
                solver::fixed_values(
                    self,
                    &parameters
                        .points
                        .iter()
                        .chain(&parameters.curves)
                        .cloned()
                        .collect::<Vec<_>>(),
                )?,
            );
        }
        let constraint = SketchConstraint {
            id: id.clone(),
            kind,
            parameters,
        };
        self.constraints.insert(id, constraint.clone());
        Ok(constraint)
    }
    pub fn point_position(&self, id: &str) -> Result<[f64; 2]> {
        match self.entities.get(id).map(|e| &e.geometry) {
            Some(SketchGeometry::Point { position }) => Ok(*position),
            _ => Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Point does not exist",
            )),
        }
    }
    pub fn validate_dimension(&self, kind: DimensionKind, p: &DimensionParameters) -> Result<()> {
        for reference in p
            .points
            .iter()
            .chain(&p.curves)
            .chain(p.line.iter())
            .chain(p.curve.iter())
        {
            self.ensure_text_outline_editable(&reference.id)?;
            if p.mode == DimensionMode::Driving { self.ensure_pattern_editable(&reference.id)?; }
        }
        let invalid = |message: &str| CoreError::new(ErrorCode::InvalidParameter, message);
        if p.display_kind.is_some() && !matches!(kind, DimensionKind::Radius | DimensionKind::Diameter) {
            return Err(invalid("Display kind requires a radius or diameter dimension"));
        }
        if p.annotation
            .as_ref()
            .is_some_and(|a| a.position.iter().any(|v| !v.is_finite()))
        {
            return Err(invalid("Dimension annotation coordinates must be finite"));
        }
        if p.angle_branch.is_some() && (kind != DimensionKind::Angle || p.curves.len() != 2) {
            return Err(invalid("Angle branch requires two lines"));
        }
        if p.line_distance_side.is_some()
            && (kind != DimensionKind::Distance || p.curves.len() != 2 || !p.points.is_empty()
                || p.mode != DimensionMode::Driving)
        {
            return Err(invalid("Distance side requires a driving distance between two lines"));
        }
        if kind == DimensionKind::Distance && p.curves.len() == 2 {
            let mut vectors = vec![];
            for r in &p.curves {
                self.check_reference(r)?;
                let SketchGeometry::Line { from, to } = &self.entities[&r.id].geometry else {
                    return Err(invalid("Line distance requires two lines"));
                };
                let a = self.point_position(from)?;
                let b = self.point_position(to)?;
                vectors.push([b[0] - a[0], b[1] - a[1]]);
            }
            let (u, v) = (vectors[0], vectors[1]);
            if (u[0] * v[1] - u[1] * v[0]).abs() > 1e-7 * u[0].hypot(u[1]) * v[0].hypot(v[1]) {
                return Err(invalid("Distance between lines requires parallel lines"));
            }
        }
        Ok(())
    }

    pub(super) fn validate_magnitudes(&self) -> Result<()> {
        for entity in self.entities.values() {
            match &entity.geometry {
                SketchGeometry::Point { position } => {
                    for &value in position {
                        FormulaDimension::Length.validate_magnitude(value, "Sketch coordinate")?;
                    }
                }
                SketchGeometry::Line { from, to } => {
                    let a = self.point_position(from)?;
                    let b = self.point_position(to)?;
                    FormulaDimension::Length.validate_magnitude((b[0] - a[0]).hypot(b[1] - a[1]), "Line length")?;
                }
                SketchGeometry::Circle { radius, .. } => {
                    FormulaDimension::Length.validate_magnitude(*radius, "Radius")?;
                }
                SketchGeometry::Arc { radius, start, end, .. } => {
                    FormulaDimension::Length.validate_magnitude(*radius, "Radius")?;
                    for value in [start, end] {
                        FormulaDimension::Angle.validate_magnitude(value.to_degrees(), "Arc angle")?;
                    }
                }
                SketchGeometry::Ellipse { major, minor, angle, .. } => {
                    for &value in [major, minor] {
                        FormulaDimension::Length.validate_magnitude(value, "Ellipse semiaxis")?;
                    }
                    FormulaDimension::Angle.validate_magnitude(angle.to_degrees(), "Ellipse angle")?;
                }
                SketchGeometry::Spline { .. } => (),
            }
        }
        Ok(())
    }

    pub fn validate_geometry(&self) -> Result<()> {
        self.validate_magnitudes()?;
        for (point, (mode, handles)) in self.spline_handles() {
            if mode == SplineHandleMode::Aligned && handles.len() == 2 {
                let c = self.point_position(&point)?;
                let a = self.point_position(&handles[0].id)?;
                let b = self.point_position(&handles[1].id)?;
                if (a[0] - c[0]) * (b[0] - c[0]) + (a[1] - c[1]) * (b[1] - c[1]) > LINEAR_TOLERANCE
                {
                    return Err(CoreError::new(
                        ErrorCode::InvalidParameter,
                        "Aligned spline handles must remain on opposite sides of their fit point",
                    ));
                }
            }
        }
        for d in self.dimensions.values() {
            self.validate_dimension(d.kind, &d.parameters)?;
        }
        for e in self.entities.values() {
            match &e.geometry {
                SketchGeometry::Line { from, to } => {
                    let a = self.point_position(from)?;
                    let b = self.point_position(to)?;
                    if (a[0] - b[0]).hypot(a[1] - b[1]) <= LINEAR_TOLERANCE
                        && !(e.construction && e.allow_collapse)
                    {
                        return Err(CoreError::new(
                            ErrorCode::InvalidParameter,
                            "Line endpoints must differ",
                        ));
                    }
                }
                SketchGeometry::Circle { radius, .. } | SketchGeometry::Arc { radius, .. }
                    if *radius <= LINEAR_TOLERANCE =>
                {
                    return Err(CoreError::new(
                        ErrorCode::InvalidParameter,
                        "Radius must be positive",
                    ))
                }
                SketchGeometry::Ellipse { major, minor, .. }
                    if major.min(*minor) <= LINEAR_TOLERANCE =>
                {
                    return Err(CoreError::new(
                        ErrorCode::InvalidParameter,
                        "Ellipse semiaxes must be positive",
                    ))
                }
                _ => (),
            }
        }
        Ok(())
    }

    pub fn proxy(&self, include_regions: bool) -> Result<SketchProxy> {
        let regions = if include_regions {
            let evaluated;
            let source = if self.data.completed {
                &self.regions
            } else {
                evaluated = regions::evaluate(self)?;
                &evaluated
            };
            Some(
                source
                    .iter()
                    .map(|region| {
                        let Boundary::Profile(profile) = &region.boundary;
                        let loops = profile.loops()?;
                        Ok(SketchRegionProxy {
                            region: region.reference.clone(),
                            boundary: loops.first().cloned().unwrap_or_default(),
                            holes: loops.into_iter().skip(1).collect(),
                        })
                    })
                    .collect::<Result<Vec<_>>>()?,
            )
        } else {
            None
        };
        let retained_regions = if include_regions && self.data.completed && !self.retained_profiles.is_empty() {
            Some(self.retained_profiles.iter().map(|(id, boundary)| {
                let Boundary::Profile(profile) = boundary;
                let loops = profile.loops()?;
                Ok(SketchRegionProxy {
                    region: RegionRef { scene_id: self.data.scene_id.clone(), sketch_id: self.data.id.clone(), id: id.clone() },
                    boundary: loops.first().cloned().unwrap_or_default(),
                    holes: loops.into_iter().skip(1).collect(),
                })
            }).collect::<Result<Vec<_>>>()?)
        } else { None };
        Ok(SketchProxy {
            spatial: None,
            sketch: SketchRef {
                scene_id: self.data.scene_id.clone(),
                id: self.data.id.clone(),
            },
            frame: self.frame,
            regions,
            retained_regions,
            curves: self.display_curves()?,
            points: self
                .entities
                .values()
                .filter_map(|e| {
                    if let SketchGeometry::Point { position } = &e.geometry {
                        Some(SketchPointProxy {
                            entity: e.reference.clone(),
                            position: self.frame.point(*position),
                            construction: e.construction,
                            projected: e.projected,
                        })
                    } else {
                        None
                    }
                })
                .collect(),
        })
    }

    pub fn only_region(&self) -> Result<RegionRef> {
        if !self.data.completed {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Complete the sketch before selecting a region",
            ));
        }
        match self.regions.as_slice() {
            [region] => Ok(region.reference.clone()),
            [] => Err(CoreError::new(
                ErrorCode::NotFound,
                "Sketch has no bounded regions",
            )),
            _ => Err(CoreError::new(
                ErrorCode::AmbiguousRegion,
                "Sketch has more than one region",
            )),
        }
    }

    pub fn profile(&self, reference: &RegionRef) -> Result<&Boundary> {
        if !self.data.completed {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Sketch is not complete",
            ));
        }
        if reference.scene_id != self.data.scene_id || reference.sketch_id != self.data.id {
            return Err(CoreError::new(ErrorCode::NotFound, "Sketch region does not exist"));
        }
        self
            .regions
            .iter()
            .find(|r| r.reference == *reference)
            .map(|r| &r.boundary)
            .or_else(|| self.retained_profiles.get(&reference.id))
            .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Sketch region does not exist"))
    }

    pub(crate) fn retain_profile(&mut self, reference: &RegionRef) {
        if reference.sketch_id != self.data.id || reference.scene_id != self.data.scene_id { return; }
        if let Some(region) = self.regions.iter().find(|r| r.reference == *reference) {
            let Boundary::Profile(profile) = &region.boundary;
            self.profile_sources.entry(reference.id.clone()).or_insert_with(|| profile.source_curves.clone());
        }
    }

    fn restore_profiles(&mut self) {
        self.retained_profiles.clear();
        let mut groups = BTreeMap::new();
        for (id, sources) in &self.profile_sources {
            if self.regions.iter().any(|r| &r.reference.id == id) { continue; }
            // A retained selection follows its original curves, never a frozen
            // shape or a nearest/largest replacement region. Missing boundaries
            // remain unresolved until the consuming feature is evaluated.
            if sources.iter().any(|id| self.entities.get(id).is_none_or(|e| e.construction)) { continue; }
            let profiles = groups.entry(sources.clone()).or_insert_with(|| crate::kernel::sketch::regions(self, sources).ok());
            if let Some(profile) = profiles.as_ref().and_then(|ps| ps.iter().find(|p| format!("region/{}", p.signature) == *id)) {
                self.retained_profiles.insert(id.clone(), Boundary::Profile(profile.clone()));
            }
        }
    }
}
