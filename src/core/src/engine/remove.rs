use super::{modeling::ProposedChanges, Engine};
use crate::{
    error::{CoreError, ErrorCode, Result},
    model::{output::occurrences, Scene},
    protocol::*,
};
use std::collections::BTreeSet;

impl Engine {
    pub(super) fn remove_objects(&mut self, input: RemoveObjects) -> Result<Vec<Feature>> {
        let id = input.scene_id;
        self.require_creation(&id)?;
        if self
            .scene(&id)?
            .sketches
            .values()
            .any(|s| !s.data.completed)
        {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Finish the sketch before removing objects",
            ));
        }
        let mut targets = input.targets;
        if targets.is_empty() || targets.iter().collect::<BTreeSet<_>>().len() != targets.len() {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Select distinct objects to remove",
            ));
        }
        // Remove explicitly selected members before an ancestor can take them with it.
        targets.sort_by_key(|target| match target {
            RemoveTarget::Part { occurrence } => usize::MAX - occurrence.matches('|').count(),
            _ => 0,
        });
        let mut staged = self.insertion_stage(&id)?;
        let mut features = Vec::with_capacity(targets.len());
        for target in targets {
            let changes = staged.scene(&id)?.evaluate_removal(target)?;
            staged.next_revision += 1;
            features.push(staged.commit_recomputed(id.clone(), changes, None, None)?);
            let scene=staged.scene(&id)?;
            if scene.timeline.iter().any(|entry|matches!(entry,TimelineEntry::AssemblyJoint{..}|TimelineEntry::AssemblyConstraint{..}|TimelineEntry::AssemblyConnector{..}|TimelineEntry::AssemblyRigidGroup{..} | TimelineEntry::AssemblyMotionLink{..} | TimelineEntry::AssemblyGuidedChain{..})){
                super::assembly::inspect(scene).map_err(|mut error|{
                    error.message=format!("Resolve the affected assembly relationship before removing its geometry. {}",error.message);
                    error
                })?;
            }
            staged.checkpoint(&id)?;
        }
        self.publish_insertion(&id, staged)?;
        let parts = self.scene(&id)?.parts();
        self.active_parts
            .retain(|(_, scene), part| scene != &id || parts.definitions.contains_key(part));
        Ok(features)
    }
}

impl Parts {
    // A nested instance can appear through several linked parents. Keep its
    // other paths and retire definitions only when no live path reaches them.
    pub(super) fn remove_occurrence(&mut self, path: &str) {
        self.removed_occurrences.push(path.into());
        self.placements.retain(|p,_| !crate::model::output::within(p,path));
        self.flexible.retain(|p| !crate::model::output::within(p,path));
        let live = occurrences(self);
        let instances: BTreeSet<_> = live
            .keys()
            .filter_map(|p| p.rsplit('|').next().map(str::to_owned))
            .collect();
        let definitions: BTreeSet<_> = live.values().map(|o| o.part.to_owned()).collect();
        self.instances
            .retain(|id, _| instances.contains(id.as_str()));
        self.definitions
            .retain(|id, _| definitions.contains(id.as_str()));
        self.removed_occurrences
            .retain(|p| instances.contains(p.rsplit('|').next().unwrap()));
    }
}

impl Scene {
    pub(super) fn evaluate_removal(&self, target: RemoveTarget) -> Result<ProposedChanges> {
        let missing = || {
            CoreError::new(
                ErrorCode::NotFound,
                "Removal target is unavailable at this timeline position",
            )
        };
        let objects = match &target {
            RemoveTarget::Part { occurrence } => {
                let mut parts = self.parts();
                if !occurrences(&parts).contains_key(occurrence) {
                    return Err(missing());
                }
                parts.remove_occurrence(occurrence);
                let meshes = self.mesh_bodies();
                let c = &self.data.construction;
                parts
                    .owners
                    .iter()
                    .filter(|(id, _)| {
                        self.bodies.contains_key(*id)
                            || meshes.contains_key(*id)
                            || self.sketches.contains_key(*id)
                            || c.planes.iter().any(|p| &p.reference.id == *id)
                            || c.axes.iter().any(|a| &a.reference.id == *id)
                            || c.helices.iter().any(|p| &p.reference.id == *id)
                            || c.points.iter().any(|p| &p.reference.id == *id)
                    })
                    .filter(|(_, owner)| !parts.definitions.contains_key(*owner))
                    .map(|(id, _)| id.clone())
                    .collect()
            }
            RemoveTarget::Body { id } => {
                if !self.bodies.contains_key(id) && !self.mesh_bodies().contains_key(id) {
                    return Err(missing());
                }
                vec![id.clone()]
            }
            RemoveTarget::Sketch { id } => {
                if !self.sketches.get(id).is_some_and(|s| s.data.completed) && self.intersection(id).is_none() {
                    return Err(missing());
                }
                vec![id.clone()]
            }
            RemoveTarget::Construction { id } => {
                let c = &self.data.construction;
                if !(self.is_member_construction(id)
                    || self.features.get(id).is_some_and(|f| matches!(f.data.operation, Operation::Helix {..})))
                    || !(c.planes.iter().any(|p| p.reference.id == *id)
                        || c.axes.iter().any(|a| a.reference.id == *id)
                        || c.helices.iter().any(|p| p.reference.id == *id)
                        || c.points.iter().any(|p| p.reference.id == *id))
                {
                    return Err(CoreError::new(
                        ErrorCode::InvalidParameter,
                        "Select an existing custom plane, axis, helix or point. The origin is permanent.",
                    ));
                }
                vec![id.clone()]
            }
        };
        let removed = objects
            .iter()
            .filter_map(|id| self.bodies.get(id).map(|b| b.reference.clone()))
            .collect();
        Ok(ProposedChanges {
            intersection: None,
            operation: Operation::Remove { target, objects },
            created: vec![],
            updated: vec![],
            removed,
            pattern_tools: vec![],
        })
    }

    pub(crate) fn removed_objects(&self) -> impl Iterator<Item = &String> {
        self.features
            .values()
            .filter_map(|f| match &f.data.operation {
                Operation::Remove { objects, .. } => Some(objects.iter()),
                _ => None,
            })
            .flatten()
    }

    pub(super) fn install_removal(&mut self, feature: &Feature) {
        let Operation::Remove { objects, .. } = &feature.operation else {
            return;
        };
        let c = &mut self.data.construction;
        for id in objects {
            self.sketches.remove(id);
            c.planes.retain(|p| p.reference.id != *id);
            c.axes.retain(|a| a.reference.id != *id);
            c.helices.retain(|p| p.reference.id != *id);
            c.points.retain(|p| p.reference.id != *id);
        }
    }
}
