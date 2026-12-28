use super::*;

impl SolidMaterial {
    pub(super) fn validate(&self) -> Result<()> {
        let a = &self.appearance;
        let invalid = |message| CoreError::new(ErrorCode::InvalidParameter, message);
        if [&self.id, &self.name, &self.collection]
            .iter()
            .any(|s| s.trim().is_empty())
        {
            return Err(invalid(
                "A material needs an identifier, name and collection",
            ));
        }
        if !self.density.is_finite()
            || self.density <= 0.0
            || self.cost_per_kg.is_some_and(|p| !p.is_finite() || p < 0.0)
        {
            return Err(invalid(
                "Density must be positive and price cannot be negative",
            ));
        }
        if a.color.len() != 7
            || !a.color.starts_with('#')
            || !a.color[1..].bytes().all(|b| b.is_ascii_hexdigit())
            || ![
                a.metalness,
                a.roughness,
                a.anisotropy,
                a.clearcoat,
                a.transmission,
            ]
            .iter()
            .all(|v| (0.0..=1.0).contains(v))
            || !(1.0..=2.333).contains(&a.ior)
        {
            return Err(invalid("Invalid material appearance"));
        }
        Ok(())
    }
}

fn preset(
    collection: &str,
    name: &str,
    density: f64,
    price: f64,
    color: &str,
    roughness: f64,
) -> SolidMaterial {
    SolidMaterial {
        id: format!("system/{collection}/{name}"),
        collection: collection.into(),
        name: name.into(),
        density,
        cost_per_kg: Some(price),
        currency: Currency::Eur,
        appearance: MaterialAppearance {
            color: color.into(),
            metalness: 1.,
            roughness,
            anisotropy: 0.25,
            clearcoat: 0.,
            transmission: 0.,
            ior: 1.5,
        },
    }
}

fn steel_304(name: &str, roughness: f64, brushing: f64) -> SolidMaterial {
    let mut steel = preset("Stainless steel", name, 8000., 2.79, "#c8ced2", roughness);
    steel.appearance.anisotropy = brushing;
    steel
}

impl Default for SolidMaterial {
    fn default() -> Self {
        steel_304("Stainless steel 304 · Satin", 0.48, 0.65)
    }
}

pub(super) fn original_304() -> SolidMaterial {
    steel_304("Stainless steel 304", 0.34, 0.25)
}

pub(super) fn catalog() -> Vec<SolidMaterial> {
    system_collections()
        .into_iter()
        .flat_map(|group| group.sections)
        .flat_map(|section| section.materials)
        .collect()
}

// Nominal room-temperature densities (kg/m³) and illustrative EUR/kg, never live quotes.
fn system_collections() -> Vec<MaterialCollection> {
    let mut common = MaterialCollection {
        name: "Common materials".into(),
        sections: vec![],
    };
    let mut plastics = MaterialCollection {
        name: "Plastics".into(),
        sections: vec![],
    };
    let mut glassware = MaterialSection {
        name: "Standard glass".into(),
        materials: vec![],
    };
    let stainless = vec![
        original_304(),
        steel_304("Stainless steel 304 · Polished", 0.18, 0.05),
        SolidMaterial::default(),
        steel_304("Stainless steel 304 · Matte", 0.75, 0.10),
    ];
    common.sections.push(MaterialSection {
        name: "Stainless steel".into(),
        materials: stainless,
    });
    for (group, name, density, price, color, roughness) in [
        (
            "Stainless steel",
            "Stainless steel 316",
            8000.,
            4.2,
            "#c8ced2",
            0.30,
        ),
        (
            "Stainless steel",
            "Stainless steel 316L",
            8000.,
            4.5,
            "#ccd1d4",
            0.28,
        ),
        (
            "Stainless steel",
            "Stainless steel 430",
            7750.,
            2.,
            "#babfc2",
            0.40,
        ),
        ("Black steel", "S235", 7850., 0.9, "#50565a", 0.58),
        ("Black steel", "Mild steel", 7850., 0.9, "#565b60", 0.56),
        ("Black steel", "S355", 7850., 1.1, "#45494e", 0.55),
        ("Black steel", "AISI 1018", 7870., 1.2, "#626569", 0.48),
        ("Black steel", "AISI 1045", 7850., 1.5, "#55595d", 0.42),
        ("Black steel", "AISI 4140", 7850., 2., "#4b5054", 0.38),
        ("Aluminum", "Aluminum 1050", 2710., 3., "#e0e3e5", 0.40),
        ("Aluminum", "Aluminum 5052-H32", 2680., 4., "#d6dbe0", 0.42),
        ("Aluminum", "Aluminum 5083", 2660., 4., "#d6dbe0", 0.42),
        ("Aluminum", "Aluminum 6061", 2700., 4.5, "#dce1e4", 0.38),
        ("Aluminum", "Aluminum 6082", 2700., 4.5, "#d8dfe2", 0.37),
        ("Aluminum", "Aluminum 7075", 2810., 6., "#d2d7da", 0.35),
        (
            "Bronze",
            "Phosphor bronze CuSn6",
            8800.,
            15.5,
            "#c48b57",
            0.32,
        ),
        (
            "Bronze",
            "Aluminum bronze C95400",
            7450.,
            14.,
            "#d7ac66",
            0.38,
        ),
        (
            "Bronze",
            "Bearing bronze C93200",
            8930.,
            14.,
            "#bd844e",
            0.36,
        ),
        ("Brass", "Brass C26000", 8530., 11.01, "#e5bf74", 0.26),
        ("Brass", "Brass C36000", 8490., 10.5, "#dbb467", 0.31),
        ("Brass", "Brass CW617N", 8430., 10.5, "#ddb568", 0.32),
        ("Copper", "Copper C11000", 8940., 13.03, "#ed996f", 0.29),
        (
            "Copper",
            "Oxygen-free copper C10100",
            8940.,
            14.,
            "#f2a17a",
            0.22,
        ),
        (
            "Copper",
            "Beryllium copper C17200",
            8250.,
            35.,
            "#ca855b",
            0.34,
        ),
        ("Iron", "Pure iron", 7870., 2., "#999da0", 0.5),
        ("Iron", "Grey cast iron", 7200., 1.5, "#686967", 0.76),
        ("Iron", "Ductile cast iron", 7100., 1.7, "#757672", 0.66),
        ("Titanium", "Titanium Grade 2", 4510., 30., "#a3a2a0", 0.4),
        ("Titanium", "Titanium Grade 5", 4430., 45., "#a09fa4", 0.35),
        ("Gold", "Gold 24K", 19320., 120000., "#ffd46a", 0.18),
        ("Gold", "Yellow gold 18K", 15600., 90000., "#eec36b", 0.22),
        ("Lead", "Lead", 11340., 2.5, "#757987", 0.6),
    ] {
        // Keep the original preset category for IDs and existing flat-list queries.
        let section = if group == "Black steel" {
            "Steel"
        } else {
            group
        };
        let index = common
            .sections
            .iter()
            .position(|s| s.name == section)
            .unwrap_or_else(|| {
                common.sections.push(MaterialSection {
                    name: section.into(),
                    materials: vec![],
                });
                common.sections.len() - 1
            });
        common.sections[index]
            .materials
            .push(preset(group, name, density, price, color, roughness));
    }
    for (polymer, density, price, roughness) in [
        ("ABS", 1040., 2.5, 0.42),
        ("POM", 1410., 4., 0.28),
        ("PA6", 1140., 3., 0.44),
        ("PA12", 1010., 9., 0.55),
        ("PLA", 1240., 3., 0.48),
    ] {
        let mut section = MaterialSection {
            name: polymer.into(),
            materials: vec![],
        };
        for (shade, color) in [
            ("Black", "#24262a"),
            ("White", "#f3f2ee"),
            ("Gray", "#858990"),
            ("Silver", "#bcc2c9"),
            ("Red", "#cd302e"),
            ("Yellow", "#f6c02f"),
            ("Green", "#26955c"),
            ("Orange", "#f27223"),
        ] {
            let mut item = preset(
                polymer,
                &format!("{polymer} {shade}"),
                density,
                price,
                color,
                roughness,
            );
            item.appearance.metalness = 0.;
            item.appearance.anisotropy = 0.;
            item.appearance.clearcoat = 0.12;
            section.materials.push(item);
        }
        plastics.sections.push(section);
    }
    for (name, color, roughness) in [
        ("Clear glass", "#f2fffc", 0.06),
        ("Frosted glass", "#eff9ff", 0.55),
        ("Tinted glass", "#72aca2", 0.12),
    ] {
        let mut glass = preset("Glass", name, 2500., 1.5, color, roughness);
        glass.appearance.metalness = 0.;
        glass.appearance.anisotropy = 0.;
        glass.appearance.transmission = 0.94;
        glass.appearance.ior = 1.52;
        glassware.materials.push(glass);
    }
    vec![
        common,
        plastics,
        MaterialCollection {
            name: "Glass".into(),
            sections: vec![glassware],
        },
    ]
}

#[test]
fn system_material_sections() {
    let groups = system_collections();
    assert_eq!(groups[0].name, "Common materials");
    assert_eq!(groups[0].sections[0].name, "Stainless steel");
    assert_eq!(groups[0].sections[1].name, "Steel");
    assert_eq!(
        groups[0].sections[1].materials[0].id,
        "system/Black steel/S235"
    );
    assert_eq!(groups[1].name, "Plastics");
    assert_eq!(groups[1].sections.len(), 5);
    assert!(groups[1].sections.iter().all(|s| s.materials.len() == 8));
    assert_eq!(groups[2].name, "Glass");
    assert_eq!(groups[2].sections[0].name, "Standard glass");
}

impl Engine {
    // Resolve links in timeline order, including sources consumed by later operations.
    // Explicit overrides live outside geometry checkpoints and survive recomputation.
    pub(super) fn material_map<'a>(
        &'a self,
        scene: &'a Scene,
    ) -> BTreeMap<String, &'a SolidMaterial> {
        let doc = &self.timelines[&scene.data.id];
        let mut assigned: BTreeMap<_, _> = doc
            .materials
            .iter()
            .map(|(id, m)| (id.clone(), m))
            .collect();
        for entry in &scene.timeline {
            let Some(stored) = scene.features.get(entry.id()) else {
                continue;
            };
            let feature = &stored.data;
            for (i, body) in feature.new_solids.iter().enumerate() {
                if assigned.contains_key(&body.id) {
                    continue;
                }
                if let Operation::BaseFlange { inputs } = &feature.operation {
                    if let Some(id) = &inputs.rule.material_id {
                        static SYSTEM: std::sync::OnceLock<Vec<SolidMaterial>> = std::sync::OnceLock::new();
                        if let Some(material) = SYSTEM.get_or_init(catalog).iter().find(|m| m.id == *id) {
                            assigned.insert(body.id.clone(), material);
                        }
                    }
                    continue;
                }
                let source = match &feature.operation {
                    Operation::SplitBody { inputs } => Some(&inputs.target.id),
                    Operation::Boolean { inputs } => Some(&inputs.main.id),
                    op if op.copy_keys().is_some() => {
                        op.copy_keys().and_then(|keys| keys.get(i)).and_then(|key| {
                            let mut parts = key.split('/');
                            let owner = parts.next()?;
                            if let Some(original) = scene.features.get(owner) {
                                let index = parts.next()?.parse::<usize>().unwrap_or(0);
                                original
                                    .data
                                    .new_solids
                                    .get(index)
                                    .or_else(|| original.data.affected_solids.first())
                                    .map(|r| &r.id)
                            } else {
                                assigned.get_key_value(owner).map(|(k, _)| k)
                            }
                        })
                    }
                    _ => feature.affected_solids.first().map(|r| &r.id),
                };
                if let Some(material) = source.and_then(|id| assigned.get(id)).copied() {
                    assigned.insert(body.id.clone(), material);
                }
            }
        }
        assigned
    }

    pub(super) fn set_material(&mut self, input: MaterialAssignment) -> Result<SolidMaterial> {
        self.body(&input.body)?;
        input.material.validate()?;
        let doc = self.timelines.get_mut(&input.body.scene_id).unwrap();
        doc.materials.insert(input.body.id, input.material.clone());
        doc.revision += 1;
        Ok(input.material)
    }

    pub(super) fn physical_properties(&self, query: PhysicalQuery) -> Result<PhysicalProperties> {
        let body = self.body(&query.body)?;
        if !body.shape.is_solid() { return Err(CoreError::new(ErrorCode::InvalidParameter, "Use surface properties for an open sheet")); }
        let scene = self.scene(&query.body.scene_id)?;
        let material = self
            .material_map(scene)
            .get(&query.body.id)
            .copied()
            .unwrap_or(&self.timelines[&query.body.scene_id].default_material);
        let placed;
        let shape = if let Some(matrix) = query.placement {
            for (i, row) in matrix.iter().enumerate() {
                for (j, other) in matrix.iter().enumerate() {
                    let dot: f64 = (0..3).map(|k| row[k] * other[k]).sum();
                    let expected = if i == j { 1. } else { 0. };
                    if !dot.is_finite() || (dot - expected).abs() > 1e-8 {
                        return Err(CoreError::new(
                            ErrorCode::InvalidParameter,
                            "Use a rigid body placement",
                        ));
                    }
                }
            }
            placed = body.shape.transformed(&matrix)?;
            &placed
        } else {
            &body.shape
        };
        let [x, y, z, cx, cy, cz, area_mm2] = shape.physical_properties()?;
        let volume_mm3 = body.shape.volume()?;
        let mass_kg = volume_mm3 * material.density / 1e9;
        let cost = material.cost_per_kg.map(|price| price * mass_kg);
        if !mass_kg.is_finite() || cost.is_some_and(|c| !c.is_finite()) {
            return Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Material mass or cost out of range",
            ));
        }
        Ok(PhysicalProperties {
            dimensions_mm: [x, y, z],
            center_of_mass_mm: [cx, cy, cz],
            area_mm2,
            volume_mm3,
            mass_kg,
            cost,
            material: material.clone(),
        })
    }
}

#[derive(Default, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PersonalLibrary {
    revision: u32,
    next_id: u32,
    collections: Vec<MaterialCollection>,
}

fn invalid(message: impl Into<String>) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}

fn unique_name<'a>(
    name: &str,
    existing: impl Iterator<Item = &'a String>,
    old: Option<&str>,
) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(invalid("Enter a name of up to 80 characters"));
    }
    let key = name.to_lowercase();
    if existing
        .filter(|n| Some(n.as_str()) != old)
        .any(|n| n.to_lowercase() == key)
    {
        return Err(invalid("This name is already in use"));
    }
    Ok(name.into())
}

impl PersonalLibrary {
    pub(super) fn library(&self) -> MaterialLibrary {
        MaterialLibrary {
            revision: self.revision,
            system: system_collections(),
            user: self.collections.clone(),
        }
    }

    fn collection(&mut self, name: &str) -> Result<&mut MaterialCollection> {
        self.collections
            .iter_mut()
            .find(|c| c.name == name)
            .ok_or_else(|| invalid("Select a collection in My collections"))
    }

    fn section(&mut self, collection: &str, name: &str) -> Result<&mut MaterialSection> {
        self.collection(collection)?
            .sections
            .iter_mut()
            .find(|s| s.name == name)
            .ok_or_else(|| invalid("Select an existing section"))
    }

    fn apply(&mut self, change: MaterialChange) -> Result<()> {
        use MaterialChange::*;
        match change {
            CreateCollection { name } => {
                let name = unique_name(&name, self.collections.iter().map(|g| &g.name), None)?;
                self.collections.push(MaterialCollection {
                    name,
                    sections: vec![],
                });
            }
            RenameCollection { collection, name } => {
                let name = unique_name(
                    &name,
                    self.collections.iter().map(|g| &g.name),
                    Some(&collection),
                )?;
                let group = self.collection(&collection)?;
                for m in group.sections.iter_mut().flat_map(|s| &mut s.materials) {
                    m.collection.clone_from(&name);
                }
                group.name = name;
            }
            DeleteCollection { collection } => {
                self.collection(&collection)?;
                self.collections.retain(|c| c.name != collection);
            }
            CreateSection { collection, name } => {
                let group = self.collection(&collection)?;
                let name = unique_name(&name, group.sections.iter().map(|s| &s.name), None)?;
                group.sections.push(MaterialSection {
                    name,
                    materials: vec![],
                });
            }
            RenameSection {
                collection,
                section,
                name,
            } => {
                let group = self.collection(&collection)?;
                let name = unique_name(
                    &name,
                    group.sections.iter().map(|s| &s.name),
                    Some(&section),
                )?;
                self.section(&collection, &section)?.name = name;
            }
            DeleteSection {
                collection,
                section,
            } => {
                self.section(&collection, &section)?;
                self.collection(&collection)?
                    .sections
                    .retain(|s| s.name != section);
            }
            CopyMaterial {
                mut source,
                collection,
                section,
                currency,
            } => {
                source.validate()?;
                self.next_id = self
                    .next_id
                    .checked_add(1)
                    .ok_or_else(|| invalid("Material ID limit reached"))?;
                source.id = format!("user/{}", self.next_id);
                source.collection.clone_from(&collection);
                if let Some(currency) = currency.filter(|c| *c != source.currency) {
                    source.currency = currency;
                    source.cost_per_kg = None;
                }
                let destination = self.section(&collection, &section)?;
                let base = source.name.clone();
                let mut n = 1;
                while destination.materials.iter().any(|m| m.name == source.name) {
                    n += 1;
                    source.name = format!("{base} ({n})");
                }
                destination.materials.push(source);
            }
            UpdateMaterial { material } => {
                material.validate()?;
                let item = self
                    .collection(&material.collection)?
                    .sections
                    .iter_mut()
                    .flat_map(|s| &mut s.materials)
                    .find(|m| m.id == material.id)
                    .ok_or_else(|| invalid("Select a personal material in this collection"))?;
                *item = material;
            }
            DeleteMaterial { id } => {
                let section = self
                    .collections
                    .iter_mut()
                    .flat_map(|g| &mut g.sections)
                    .find(|s| s.materials.iter().any(|m| m.id == id))
                    .ok_or_else(|| invalid("Select a personal material"))?;
                section.materials.retain(|m| m.id != id);
            }
        }
        Ok(())
    }

    pub(super) fn edit(&mut self, input: MaterialEdits) -> Result<MaterialLibrary> {
        if input.revision.is_some_and(|r| r != self.revision) {
            return Err(CoreError::new(
                ErrorCode::InvalidState,
                "Materials changed. Reopen the library before editing.",
            ));
        }
        if input.changes.is_empty() {
            return Ok(self.library());
        }
        let mut next = self.clone();
        for change in input.changes {
            next.apply(change)?;
        }
        if input.preview {
            return Ok(next.library());
        }
        next.revision = next
            .revision
            .checked_add(1)
            .ok_or_else(|| invalid("Material revision limit reached"))?;
        *self = next;
        Ok(self.library())
    }

    fn decode(bytes: &str) -> Result<Self> {
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Legacy {
            name: String,
            items: Vec<SolidMaterial>,
        }
        let malformed = |_: serde_json::Error| invalid("Cannot read the saved material library");
        let data: Self = if bytes.trim_start().starts_with('[') {
            let old: Vec<Legacy> = serde_json::from_str(bytes).map_err(malformed)?;
            let collections = old
                .into_iter()
                .map(|g| MaterialCollection {
                    name: g.name,
                    sections: vec![MaterialSection {
                        name: "General".into(),
                        materials: g.items,
                    }],
                })
                .collect();
            Self {
                collections,
                ..Self::default()
            }
        } else {
            serde_json::from_str(bytes).map_err(malformed)?
        };
        let mut ids = std::collections::BTreeSet::new();
        let mut groups = std::collections::BTreeSet::new();
        for group in &data.collections {
            let mut sections = std::collections::BTreeSet::new();
            if group.name.trim().is_empty() || !groups.insert(group.name.to_lowercase()) {
                return Err(invalid("Invalid saved collection name"));
            }
            for section in &group.sections {
                if section.name.trim().is_empty() || !sections.insert(section.name.to_lowercase()) {
                    return Err(invalid("Invalid saved section name"));
                }
                for m in &section.materials {
                    m.validate()?;
                    if m.collection != group.name
                        || m.id.starts_with("system/")
                        || !ids.insert(&m.id)
                        || m.id
                            .strip_prefix("user/")
                            .is_some_and(|id| id.parse::<u32>().map_or(true, |n| n > data.next_id))
                    {
                        return Err(invalid("Invalid saved material identity"));
                    }
                }
            }
        }
        Ok(data)
    }
}

impl Engine {
    /// Hosts provide opaque persisted bytes. Only a successful commit or migration produces a write.
    pub fn execute_with_material_storage(
        &mut self,
        request: Request,
        stored: Option<&str>,
    ) -> Result<(Response, Option<String>)> {
        if !matches!(
            request,
            Request::MaterialsCollections(_) | Request::MaterialsEdit(_)
        ) {
            return Err(invalid("Expected a material library command"));
        }
        let mut library = stored
            .map(PersonalLibrary::decode)
            .transpose()?
            .unwrap_or_default();
        let previous = library.revision;
        std::mem::swap(&mut self.materials, &mut library);
        let response = self.execute(request);
        std::mem::swap(&mut self.materials, &mut library);
        let response = response?;
        let write = library.revision != previous
            || (matches!(response, Response::MaterialsCollections(_))
                && stored.is_some_and(|s| s.trim_start().starts_with('[')));
        let bytes = if write {
            Some(serde_json::to_string(&library).map_err(|e| invalid(e.to_string()))?)
        } else {
            None
        };
        Ok((response, bytes))
    }
}
