pub(crate) mod placement;
pub(crate) mod construction;
mod scene;
pub(crate) mod face_identity;
pub(crate) use face_identity::FaceTopology;
pub use scene::{Body, Scene, StoredFeature};
pub(crate) mod output;

pub(crate) mod mesh;
