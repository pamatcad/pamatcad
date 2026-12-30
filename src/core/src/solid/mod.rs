mod helical;
pub(crate) mod thread;
mod pattern;
pub(crate) mod align;
pub mod fillet;
pub mod chamfer;
mod offset_face;
mod shell;
mod split_body;
mod boolean;
pub mod extrude;
mod extrude_extent;
mod extrude_faces;

pub mod revolve;
pub mod sweep;
pub mod loft;
use crate::{
    engine::modeling::{BodyUpdate, ProposedChanges},
    error::{CoreError, ErrorCode, Result},
    kernel::{CellPartition, Shape},
    model::{Body, Scene},
    protocol::*,
};
pub(super) fn targets<'a>(
    scene: &'a Scene,
    selection: Option<&[BodyRef]>,
) -> Result<Vec<&'a Body>> {
    let Some(selection) = selection else {
        return Ok(scene.bodies.values().filter(|b|b.shape.is_solid()).collect());
    };
    let mut seen = std::collections::BTreeSet::new();
    selection
        .iter()
        .map(|target| {
            if target.scene_id != scene.data.id || !seen.insert(&target.id) {
                return Err(CoreError::new(
                    ErrorCode::InvalidParameter,
                    "Targets must be distinct bodies in the profile's scene",
                ));
            }
            scene
                .bodies
                .get(&target.id).filter(|b|b.shape.is_solid())
                .ok_or_else(|| CoreError::new(ErrorCode::NotFound, "Target does not exist"))
        })
        .collect()
}

pub(super) fn apply_boolean(
    targets: &[&Body],
    tools: &[Shape],
    sources: &[Option<usize>],
    partition: &mut CellPartition<'_>,
    changes: &mut ProposedChanges,
) -> Result<()> {
    for group in 0..partition.group_count {
        let (bodies, profiles) = partition.members(group);
        let oldest = bodies
            .iter()
            .min_by_key(|&&i| targets[i].created_at)
            .copied()
            .ok_or_else(|| {
                CoreError::new(
                    ErrorCode::InvalidParameter,
                    "Each join profile must connect to a target",
                )
            })?;
        let mut owners = profiles
            .iter()
            .filter_map(|&i| sources.get(i).copied().flatten())
            .filter(|i| bodies.contains(i));
        let survivor = match owners.next() {
            Some(first) if owners.all(|i| i == first) => first,
            _ => oldest,
        };
        let body = targets[survivor];
        let mut offset = body.shape.slot_count();
        let mut inherited_slots = vec![(body.reference.id.clone(), 0..offset)];
        for &i in bodies.iter().filter(|&&i| i != survivor) {
            let end = offset + targets[i].shape.slot_count();
            inherited_slots.push((targets[i].reference.id.clone(), offset..end));
            changes.removed.push(targets[i].reference.clone());
            offset = end;
        }
        let mut profile_slots = Vec::new();
        for &i in profiles {
            let end = offset + tools[i].slot_count();
            if tools[i].profile_slots.is_empty() {
                profile_slots.push((i, offset..end));
            } else {
                profile_slots.extend(tools[i].profile_slots.iter().map(|(profile, slots)|
                    (*profile, offset + slots.start..offset + slots.end)));
            }
            offset = end;
        }
        let (shapes, material_changed) = partition.result(group, survivor)?;
        if shapes.is_empty() && material_changed {
            changes.removed.push(body.reference.clone());
        }
        for (index, mut shape) in shapes.into_iter().enumerate() {
            shape.profile_slots = profile_slots.clone();
            for (source, slots) in &inherited_slots {
                for (old_slot, slot) in slots.clone().enumerate() {
                    let descendants = shape.face_ids(Some(slot..slot + 1))?;
                    shape
                        .inherited_faces
                        .push(((source.clone(), old_slot), descendants));
                }
            }
            if index == 0 {
                changes.updated.push(BodyUpdate {
                    body: Body {
                        reference: body.reference.clone(),
                        created_at: body.created_at,
                        revision: 0,
                        shape,
                    },
                    material_changed,
                });
            } else {
                changes.created.push(shape);
            }
        }
    }
    if changes.updated.is_empty() && changes.removed.is_empty() {
        return Err(CoreError::new(
            ErrorCode::InvalidParameter,
            match partition.mode {
                ExtrudeMode::Join => "Join neither adds material nor merges bodies",
                ExtrudeMode::Intersect => {
                    "Intersect removes no material from its overlapping targets"
                }
                _ => "Cut removes no material from its targets",
            },
        ));
    }
    Ok(())
}
