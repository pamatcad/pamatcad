use super::{apply_boolean, targets};
use crate::{engine::modeling::{ModelingCommand, ProposedChanges}, error::{CoreError, ErrorCode, Result},
    kernel::{CellPartition, Shape, SweepOptions}, model::Scene, protocol::*, sketch::{Boundary, Frame}};

fn invalid(message: &str) -> CoreError { CoreError::new(ErrorCode::InvalidParameter, message) }
impl SweepInputs {
    pub(crate) fn scene_id(&self) -> Result<&str> { profile_scene(&self.profile) }
}
fn profile_scene(profile: &Profiles) -> Result<&str> {
    match profile {
        Profiles::Face(f) => Some(f.scene_id()), Profiles::Faces(fs) => fs.first().map(FaceRef::scene_id),
        p => p.regions().first().map(|r| r.scene_id.as_str()),
    }.ok_or_else(|| invalid("Select a closed Sweep profile"))
}
fn profiles(input: &Profiles) -> Vec<ProfileRef> {
    match input { Profiles::Face(f) => vec![ProfileRef::Face(f.clone())], Profiles::Faces(fs) => fs.iter().cloned().map(ProfileRef::Face).collect(),
        p => p.regions().iter().cloned().map(ProfileRef::Region).collect() }
}
pub(crate) fn resolve_profile(scene: &Scene, profile: &ProfileRef) -> Result<(Shape, Option<usize>, Frame)> {
    if profile.scene_id() != scene.data.id { return Err(invalid("Profile belongs to another scene")); }
    match profile {
        ProfileRef::Face(f) => { let (body,slot) = scene.resolve_face(f)?; Ok((body.shape.clone(), Some(slot), body.shape.face_frame(slot)?)) },
        ProfileRef::Region(r) => {
            let sketch = scene.sketches.get(&r.sketch_id).filter(|s| s.data.completed).ok_or_else(|| invalid("Select a profile in a completed sketch"))?;
            let Boundary::Profile(p) = sketch.profile(r)?;
            crate::kernel::sketch::validate_revolve_curves(sketch, &p.edges, &[p.shape.as_ref()])?;
            Ok((p.shape.as_ref().clone(), None, sketch.frame))
        }
    }
}
impl ModelingCommand for Sweep {
    const REUSE_PREVIEW: bool = true;

    fn provisional(&self) -> bool { self.draft == Some(true) }
    fn scene_id(&self) -> Result<&str> { profile_scene(&self.profile) }
    fn operation(self) -> Operation { Operation::Sweep { inputs: SweepInputs { profile: self.profile, path: self.path, targets: self.targets }, parameters: self.parameters, resolved_mode: None } }
    fn evaluate(self, scene: &Scene) -> Result<ProposedChanges> {
        self.build_sweep(scene, false)
    }
    fn evaluate_preview(self, scene: &Scene, _: &mut crate::engine::modeling::PreviewData) -> Result<ProposedChanges> {
        let draft = self.provisional();
        self.build_sweep(scene, draft)
    }
}

impl Sweep {
    fn build_sweep(mut self, scene: &Scene, draft: bool) -> Result<ProposedChanges> {
        self = scene.bind_faces(self)?;
        let initial_refs = profiles(&self.profile);
        if initial_refs.is_empty() { return Err(invalid("Select a closed Sweep profile")); }
        let initial = initial_refs.iter().map(|p| resolve_profile(scene,p)).collect::<Result<Vec<_>>>()?;
        let first = initial[0].2;
        let mut seen = std::collections::BTreeSet::new();
        for (reference,(_,_,frame)) in initial_refs.iter().zip(&initial) {
            if !first.coplanar_with(*frame) || !seen.insert(serde_json::to_string(reference).unwrap()) { return Err(invalid("Select distinct coplanar Sweep profiles")); }
        }
        let curves = self.path.curves.iter_mut().map(|c| scene.construction_curve(c)).collect::<Result<Vec<_>>>()?;
        let curve_keys = self.path.curves.iter().map(|c| match c {
            ConstructionCurve::Helix { helix } => format!("helix/{}",helix.id),
            ConstructionCurve::Sketch { curve } => format!("sketch/{}/{}",curve.sketch_id,curve.id),
            ConstructionCurve::Edge { edge, .. } => format!("edge/{}/{}",edge.body_id,edge.edge_id),
        }).collect::<Vec<_>>();
        let scaling = matches!(self.parameters.section, SweepSection::Scale { .. });
        let (mut options, guide, supports) = sweep_options(scene, first, self.path.reverse,
            &mut self.parameters.orientation, &mut self.parameters.placement, self.parameters.transition, scaling)?;
        let mut extra = vec![];
        let mut percentages = vec![0.];
        match &mut self.parameters.section {
            SweepSection::Constant => {},
            SweepSection::Scale{end_percent} => {
                options.end_scale = end_scale(scene, end_percent)?;
            },
            SweepSection::Sections{sections} => {
                if initial.len()!=1 || sections.is_empty() {return Err(invalid("Multiple sections require one initial profile and a final section"));}
                if options.contact==2 {return Err(invalid("Guide contact on border requires a single section"));}
                for station in sections { add_station(scene, &mut percentages, &mut station.percentage)?; extra.push(resolve_profile(scene,&station.profile)?);
                }
                if (percentages.last().unwrap()-100.).abs()>1e-9 {return Err(invalid("The final section must be at 100 percent"));}
            }
        }
        let mut shapes=vec![];
        for (index, (shape,slot,_)) in initial.iter().enumerate() {
            let mut profiles=vec![(shape,*slot)]; profiles.extend(extra.iter().map(|(s,i,_)|(s,*i)));
            shapes.push(Shape::sweep(&profiles,&percentages,&curves,&curve_keys,&guide,&supports,&options, draft, index)?);
        }
        if draft {
            return Ok(ProposedChanges {
                intersection: None, pattern_tools: vec![], created: shapes, updated: vec![],
                removed: vec![], operation: self.operation(),
            });
        }
        for i in 0..shapes.len(){for j in 0..i {shapes[i].reject_revolve_overlap(&shapes[j])?;}}
        let mode=self.parameters.mode.unwrap_or(ExtrudeMode::NewBody);
        if mode==ExtrudeMode::NewBody && self.targets.is_some(){return Err(invalid("New-body Sweep does not accept targets"));}
        let bodies=if mode==ExtrudeMode::NewBody {vec![]} else {targets(scene,self.targets.as_deref())?};
        let body_shapes=bodies.iter().map(|b|&b.shape).collect::<Vec<_>>();
        let mut partition=if bodies.is_empty(){None}else{Some(CellPartition::new(&body_shapes,&shapes,mode)?)};
        let resolved=if mode==ExtrudeMode::Auto {partition.as_ref().map_or(ExtrudeMode::NewBody,|p|p.mode)}else{mode};
        let mut changes=ProposedChanges {
            intersection: None,
            pattern_tools: shapes.clone(),created:vec![],updated:vec![],removed:vec![],operation:Operation::Sweep {
            inputs:SweepInputs{profile:self.profile,path:self.path,targets:self.targets},parameters:self.parameters,
            resolved_mode:(mode==ExtrudeMode::Auto).then_some(resolved)}};
        if resolved==ExtrudeMode::NewBody {
            drop(partition);for(i,s)in shapes.iter_mut().enumerate(){s.record_profile(i);}changes.created=shapes;
        }else{
            let p=partition.as_mut().ok_or_else(||invalid("Sweep requires a target body"))?;
            let source_indices=initial_refs.iter().filter_map(|r|if let ProfileRef::Face(f)=r{Some(f)}else{None})
                .map(|f|{let(b,_)=scene.resolve_face(f)?;Ok(bodies.iter().position(|t|t.reference==b.reference))}).collect::<Result<Vec<_>>>()?;
            apply_boolean(&bodies,&shapes,&source_indices,p,&mut changes)?;
        }
        Ok(changes)
    }
}


pub(crate) fn sweep_options<'a>(
    scene: &'a Scene, first: Frame, reverse: bool, orientation: &mut SweepOrientation,
    placement: &mut SweepPlacement, transition: SweepTransition, scaling: bool,
) -> Result<(SweepOptions, Vec<Shape>, Vec<(&'a Shape, usize)>)> {
    let rotation = placement.rotation.resolve_in_scene(scene, scene.data.units.angle)?;
    let mut options = SweepOptions { orientation: 0, transition: match transition { SweepTransition::Transformed=>0, SweepTransition::Miter=>1, SweepTransition::Round=>2 },
        correction: (placement.alignment == SweepAlignment::NormalToPath) as i32, contact: 0, correspondence: 1,
        reverse: reverse as i32, guide_reverse: 0, frame: [0.;12], rotation: rotation.to_radians(), end_scale: 1.,
        separated_coil: 0 };
    if options.transition == 2 && options.correction == 0 { return Err(invalid("Round corners require perpendicular profile alignment")); }
    let mut frame = first;
    let mut guide = vec![];
    let mut supports = vec![];
    match orientation {
        SweepOrientation::CorrectedFrenet => {}, SweepOrientation::Frenet => options.orientation=1,
        SweepOrientation::FixedFrame{frame: reference} => { options.orientation=2; if let Some(r)=reference { frame=scene.support_frame(r)?; } },
        SweepOrientation::FixedBinormal{axis} => {options.orientation=3; frame.normal=axis.resolve(scene)?.direction;},
        SweepOrientation::SupportSurface{faces} => { options.orientation=4; if faces.is_empty(){return Err(invalid("Select supporting faces"));}
            for f in faces {let (body,slot)=scene.resolve_face(f)?;supports.push((&body.shape,slot));} },
        SweepOrientation::Guide{path,contact,correspondence} => { options.orientation=5; options.guide_reverse=path.reverse as i32;
            options.contact=match contact {SweepContact::None=>0,SweepContact::Contact=>1,SweepContact::Border=>2};
            options.correspondence=matches!(correspondence,SweepCorrespondence::Length) as i32;
            guide=path.curves.iter_mut().map(|c|scene.construction_curve(c)).collect::<Result<Vec<_>>>()?;
            if scaling {return Err(invalid("Guide orientation cannot use independent percentage scaling"));} },
        SweepOrientation::Discrete => options.orientation=6,
    }
    options.frame[..3].copy_from_slice(&frame.origin); options.frame[3..6].copy_from_slice(&frame.u);
    options.frame[6..9].copy_from_slice(&frame.v); options.frame[9..].copy_from_slice(&frame.normal);
    if options.orientation == 5 && guide.is_empty() { return Err(invalid("Select the guide path")); }
    Ok((options, guide, supports))
}

pub(crate) fn end_scale(scene: &Scene, formula: &mut Formula<ScalarUnit>) -> Result<f64> {
    let factor = formula.resolve_in_scene(scene, ScalarUnit::Scalar)? / 100.;
    if !factor.is_finite() || factor <= 0. { return Err(invalid("End size must be a positive percentage")); }
    Ok(factor)
}

pub(crate) fn add_station(scene: &Scene, percentages: &mut Vec<f64>, formula: &mut Formula<ScalarUnit>) -> Result<()> {
    let p = formula.resolve_in_scene(scene, ScalarUnit::Scalar)?;
    if !p.is_finite() || p <= *percentages.last().unwrap() || p > 100. {
        return Err(invalid("Section positions must increase from above 0 to 100 percent"));
    }
    percentages.push(p);
    Ok(())
}
