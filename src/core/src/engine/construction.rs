use super::*;

impl Engine {
    pub(super) fn resize_construction_plane(
        &mut self,
        input: ResizePlane,
    ) -> Result<ConstructionPlane> {
        let d = input.display;
        if [d.min_u, d.max_u, d.min_v, d.max_v]
            .iter()
            .any(|v| !v.is_finite() || v.abs() > 1e9)
            || d.max_u - d.min_u < 1e-6
            || d.max_v - d.min_v < 1e-6
        {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Plane bounds must be finite and have positive width and height",
            ));
        }
        let id = &input.plane.scene_id;
        let mut result = self.scene(id)?.plane(&input.plane)?.clone();
        result.display = d;
        let mut displays = self.scenes[id].data.construction.plane_displays.clone();
        displays.insert(input.plane.id.clone(), d);
        self.scenes
            .get_mut(id)
            .unwrap()
            .apply_plane_displays(&displays);
        if let Some(view) = self.timeline_views.get_mut(id) {
            view.apply_plane_displays(&displays);
        }
        if let Some(edit) = self.sketch_edits.get_mut(id) {
            if let Some(view) = &mut edit.previous_view {
                view.apply_plane_displays(&displays);
            }
        }
        if let Some(doc) = self.timelines.get_mut(id) {
            for branch in doc.branches.values_mut() {
                branch.scene.apply_plane_displays(&displays);
            }
        }
        Ok(result)
    }
}
