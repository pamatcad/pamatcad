use super::*;

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "UPPERCASE")]
pub enum Currency {
    Eur,
    Usd,
    Gbp,
    Chf,
    Cad,
    Aud,
    Nzd,
    Jpy,
    Cny,
    Inr,
    Sek,
    Nok,
    Dkk,
    Pln,
    Czk,
    Huf,
    Ron,
    Uah,
    Try,
    Brl,
    Mxn,
    Zar,
    Krw,
    Sgd,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MaterialAppearance {
    pub color: String,
    pub metalness: f64,
    pub roughness: f64,
    pub anisotropy: f64,
    pub clearcoat: f64,
    pub transmission: f64,
    pub ior: f64,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SolidMaterial {
    pub id: String,
    pub collection: String,
    pub name: String,
    pub density: f64,
    pub cost_per_kg: Option<f64>,
    pub currency: Currency,
    pub appearance: MaterialAppearance,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MaterialCollection {
    pub name: String,
    pub sections: Vec<MaterialSection>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MaterialSection {
    pub name: String,
    pub materials: Vec<SolidMaterial>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MaterialAssignment {
    pub body: BodyRef,
    pub material: SolidMaterial,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PhysicalQuery {
    pub body: BodyRef,
    #[ts(optional)]
    pub placement: Option<PlacementMatrix>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalProperties {
    pub dimensions_mm: [f64; 3],
    pub center_of_mass_mm: [f64; 3],
    pub area_mm2: f64,
    pub volume_mm3: f64,
    pub mass_kg: f64,
    pub cost: Option<f64>,
    pub material: SolidMaterial,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MaterialQuery {}

#[derive(Debug, Serialize, TS)]
pub struct MaterialLibrary {
    pub revision: u32,
    pub system: Vec<MaterialCollection>,
    pub user: Vec<MaterialCollection>,
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum MaterialChange {
    CreateCollection {
        name: String,
    },
    RenameCollection {
        collection: String,
        name: String,
    },
    DeleteCollection {
        collection: String,
    },
    CreateSection {
        collection: String,
        name: String,
    },
    RenameSection {
        collection: String,
        section: String,
        name: String,
    },
    DeleteSection {
        collection: String,
        section: String,
    },
    CopyMaterial {
        source: SolidMaterial,
        collection: String,
        section: String,
        #[ts(optional)]
        currency: Option<Currency>,
    },
    UpdateMaterial {
        material: SolidMaterial,
    },
    DeleteMaterial {
        id: String,
    },
}

#[cfg_attr(feature = "api-schema", derive(schemars::JsonSchema))]
#[derive(Debug, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MaterialEdits {
    pub changes: Vec<MaterialChange>,
    #[ts(optional)]
    pub revision: Option<u32>,
    #[serde(default)]
    pub preview: bool,
}
