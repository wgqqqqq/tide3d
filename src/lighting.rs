//! Opaque, linear-light materials and lighting for the instanced renderer.
//! Hex colors are sRGB. Intensities scale the corresponding linear RGB.
use crate::{
    Material, Vec3,
    driven::{UploadPlan, Writes},
};
use wgpu::{self as gpu, util::DeviceExt};

/// Shared budget for point lights and spotlights.
pub const MAX_POINT_LIGHTS: usize = 8;
/// The last byte value, 255, is reserved for objects without an assigned material.
pub const MAX_MATERIALS: usize = 255;

/// Response to scene lighting on opaque materials.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Shading {
    #[default]
    Standard,
    Lambert,
    Toon,
}

/// Surface factors multiply the instance color and the geometry's base color map.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StandardMaterial {
    /// Linear RGB, white by default.
    pub base_color: [f32; 3],
    pub metallic: f32,
    pub roughness: f32,
    pub emissive: u32,
    pub emissive_intensity: f32,
    /// Skip all light sources. Emission is still added to the base color.
    pub unlit: bool,
    pub shading: Shading,
    /// A fixed diffuse hemisphere (sky, ground, intensity), in place of scene lighting.
    pub hemisphere: Option<(u32, u32, f32)>,
}

impl Default for StandardMaterial {
    fn default() -> Self {
        Self {
            base_color: [1.; 3],
            metallic: 0.,
            roughness: 0.65,
            emissive: 0,
            emissive_intensity: 0.,
            unlit: false,
            shading: Shading::Standard,
            hemisphere: None,
        }
    }
}

impl From<&Material> for StandardMaterial {
    fn from(value: &Material) -> Self {
        let [r, g, b, _] = value.base_color;
        Self::new()
            .linear_color([r, g, b])
            .metallic(value.metallic)
            .roughness(value.roughness)
    }
}

impl StandardMaterial {
    /// Use diffuse reflectance without a specular lobe.
    pub fn lambert(mut self) -> Self {
        self.unlit = false;
        self.hemisphere = None;
        self.shading = Shading::Lambert;
        self
    }
    /// Two bands per direct light and constant ambient fill.
    pub fn toon(mut self) -> Self {
        self.unlit = false;
        self.hemisphere = None;
        self.shading = Shading::Toon;
        self
    }

    pub fn new() -> Self {
        Self::default()
    }
    /// Tint the geometry with an sRGB color.
    pub fn color(self, hex: u32) -> Self {
        self.linear_color(linear(hex, 1.))
    }
    pub fn linear_color(mut self, rgb: [f32; 3]) -> Self {
        self.base_color = rgb;
        self
    }
    /// Zero for a dielectric, one for a conductor.
    pub fn metallic(mut self, value: f32) -> Self {
        self.metallic = value;
        self
    }
    /// Perceptual roughness from zero (polished) to one (matte).
    pub fn roughness(mut self, value: f32) -> Self {
        self.roughness = value;
        self
    }
    pub fn emissive(mut self, hex: u32, intensity: f32) -> Self {
        self.emissive = hex;
        self.emissive_intensity = intensity;
        self
    }
    /// Diffuse shading under a +Y sky and a -Y ground. Colors are sRGB.
    /// This replaces the scene lights and ignores metallic and roughness.
    pub fn hemisphere(mut self, sky: u32, ground: u32, intensity: f32) -> Self {
        self.hemisphere = Some((sky, ground, intensity));
        self.unlit = false;
        self
    }

    pub fn unlit(mut self) -> Self {
        self.hemisphere = None;
        self.unlit = true;
        self
    }
}

/// Constant environment radiance used for diffuse and specular ambient lighting.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AmbientLight {
    pub color: u32,
    pub intensity: f32,
}

impl AmbientLight {
    pub fn new(color: u32, intensity: f32) -> Self {
        Self { color, intensity }
    }
}

/// A directional light. The direction points from the scene toward the sun.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SunLight {
    pub color: u32,
    pub intensity: f32,
    pub direction: Vec3,
}

impl SunLight {
    pub fn new(color: u32, intensity: f32) -> Self {
        Self {
            color,
            intensity,
            direction: Vec3::new(-0.53, 0.78, 0.42),
        }
    }
    pub fn from(mut self, x: f32, y: f32, z: f32) -> Self {
        self.direction = Vec3::new(x, y, z);
        self
    }
}

/// An inverse-square light. Intensity is measured one world unit from the source.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PointLight {
    pub color: u32,
    pub intensity: f32,
    pub position: Vec3,
    pub range: f32,
    /// Disable distance attenuation for stylized lights. Range clipping is retained.
    pub constant: bool,
}

impl PointLight {
    pub fn new(color: u32, intensity: f32) -> Self {
        Self {
            color,
            intensity,
            position: Vec3::ZERO,
            range: 0.,
            constant: false,
        }
    }
    pub fn at(mut self, x: f32, y: f32, z: f32) -> Self {
        self.position = Vec3::new(x, y, z);
        self
    }
    /// Fade to zero at this distance. Zero means an unlimited range.
    pub fn range(mut self, distance: f32) -> Self {
        self.range = distance;
        self
    }
}

/// An unshadowed cone directed from a world-space position toward a target.
/// Angle is the outer half-angle (radians). Penumbra softens its outer fraction.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SpotLight {
    pub color: u32,
    pub intensity: f32,
    pub position: Vec3,
    pub target: Vec3,
    pub range: f32,
    pub angle: f32,
    pub penumbra: f32,
    pub decay: f32,
}

impl SpotLight {
    pub fn new(color: u32, intensity: f32) -> Self {
        Self {
            color,
            intensity,
            position: Vec3::Y,
            target: Vec3::ZERO,
            range: 0.,
            angle: std::f32::consts::FRAC_PI_3,
            penumbra: 0.,
            decay: 2.,
        }
    }
    pub fn at(mut self, x: f32, y: f32, z: f32) -> Self {
        self.position = Vec3::new(x, y, z);
        self
    }
    pub fn target(mut self, x: f32, y: f32, z: f32) -> Self {
        self.target = Vec3::new(x, y, z);
        self
    }
    /// Zero means an unlimited range.
    pub fn range(mut self, distance: f32) -> Self {
        self.range = distance;
        self
    }
    pub fn cone(mut self, angle: f32, penumbra: f32) -> Self {
        self.angle = angle;
        self.penumbra = penumbra;
        self
    }
    /// Distance exponent. Defaults to inverse-square.
    pub fn decay(mut self, exponent: f32) -> Self {
        self.decay = exponent;
        self
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Lighting {
    pub ambient: AmbientLight,
    pub sun: SunLight,
    /// At most [MAX_POINT_LIGHTS] point lights and spotlights combined.
    pub points: Vec<PointLight>,
    pub spots: Vec<SpotLight>,
}

impl Default for Lighting {
    fn default() -> Self {
        Self {
            ambient: AmbientLight::new(0xd9e7ff, 0.42),
            sun: SunLight::new(0xffedd7, 3.4),
            points: Vec::new(),
            spots: Vec::new(),
        }
    }
}

impl Lighting {
    pub(crate) fn has_direct_lights(&self) -> bool {
        self.sun.intensity != 0. || self.local_count() != 0
    }

    pub(crate) fn local_count(&self) -> usize {
        self.points.len() + self.spots.len()
    }

    /// No incoming light. Emissive and unlit surfaces still show up.
    pub fn dark() -> Self {
        Self {
            ambient: AmbientLight::new(0xffffff, 0.),
            sun: SunLight::new(0xffffff, 0.),
            points: Vec::new(),
            spots: Vec::new(),
        }
    }
}

fn linear(hex: u32, intensity: f32) -> [f32; 3] {
    let [_, r, g, b] = hex.to_be_bytes();
    [r, g, b].map(|c| {
        let x = f32::from(c) / 255.;
        let channel = if x <= 0.04045 {
            x / 12.92
        } else {
            ((x + 0.055) / 1.055).powf(2.4)
        };
        channel * intensity
    })
}

/// Smooth distance fog, measured in positive camera-space depth.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Fog {
    pub color: u32,
    pub near: f32,
    pub far: f32,
}
impl Fog {
    pub fn new(color: u32, near: f32, far: f32) -> Self {
        Self { color, near, far }
    }
    pub(crate) fn pack(fog: Option<Self>) -> Result<[f32; 8], String> {
        let Some(f) = fog else { return Ok([0.; 8]) };
        if !f.near.is_finite() || !f.far.is_finite() || f.near < 0. || f.near >= f.far {
            return Err("Expected 0 <= fog near < fog far".into());
        }
        let [r, g, b] = linear(f.color, 1.);
        Ok([r, g, b, f.near, f.far, 0., 0., 0.])
    }
}

pub(crate) fn radiance(hex: u32, intensity: f32) -> Result<[f32; 3], String> {
    if intensity < 0. || !intensity.is_finite() {
        return Err("Expected finite, nonnegative light and emission intensities".into());
    }
    Ok(linear(hex, intensity))
}

// All WGSL members occupy whole 16-byte rows. The complete block fits the
// 16 KiB uniform binding limit even on the direct-only device profile.
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct PackedLights {
    ambient: [f32; 3],
    count: u32,
    sun: [f32; 3],
    studio: u32,
    direction: [f32; 4],
    points: [[[f32; 4]; 2]; MAX_POINT_LIGHTS],
    cones: [[[f32; 4]; 2]; MAX_POINT_LIGHTS],
}

impl TryFrom<&Lighting> for PackedLights {
    type Error = String;
    fn try_from(value: &Lighting) -> Result<Self, String> {
        if value.local_count() > MAX_POINT_LIGHTS {
            return Err(format!(
                "Expected at most {MAX_POINT_LIGHTS} point lights and spotlights combined"
            ));
        }
        let direction = value
            .sun
            .direction
            .try_normalize()
            .ok_or("Expected a finite, nonzero sun direction")?;
        let mut points = [[[0.; 4]; 2]; MAX_POINT_LIGHTS];
        let mut cones = points;
        for (row, light) in points.iter_mut().zip(&value.points) {
            if !light.position.is_finite() || light.range < 0. || !light.range.is_finite() {
                return Err(
                    "Expected a finite point light position and nonnegative finite range".into(),
                );
            }
            row[0] = light.position.extend(light.range).to_array();
            row[1][3] = if light.constant { 1. } else { 0. };
            row[1][..3].copy_from_slice(&radiance(light.color, light.intensity)?);
        }
        for (i, light) in value.spots.iter().enumerate() {
            let slot = i + value.points.len();
            let row = &mut points[slot];
            let direction = (light.position - light.target)
                .try_normalize()
                .ok_or("SpotLight needs a finite position and distinct finite target")?;
            if !light.range.is_finite()
                || light.range < 0.
                || !light.decay.is_finite()
                || light.decay < 0.
                || !(light.angle > 0. && light.angle <= std::f32::consts::FRAC_PI_2)
                || !(0. ..=1.).contains(&light.penumbra)
            {
                return Err("Invalid SpotLight range, decay, angle or penumbra".into());
            }
            row[0] = light.position.extend(light.range).to_array();
            row[1][..3].copy_from_slice(&radiance(light.color, light.intensity)?);
            cones[slot][0] = direction.extend(light.angle.cos()).to_array();
            cones[slot][1] = [
                (light.angle * (1. - light.penumbra)).cos(),
                light.decay,
                1.,
                0.,
            ];
        }
        Ok(Self {
            ambient: radiance(value.ambient.color, value.ambient.intensity)?,
            count: value.local_count() as u32,
            sun: radiance(value.sun.color, value.sun.intensity)?,
            studio: u32::from(*value == Lighting::default()),
            direction: direction.extend(0.).to_array(),
            points,
            cones,
        })
    }
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct PackedMaterial {
    base_color: [f32; 3],
    metallic: f32,
    emission: [f32; 3],
    roughness: f32,
    flags: [u32; 4],
}

impl TryFrom<StandardMaterial> for PackedMaterial {
    type Error = String;
    fn try_from(value: StandardMaterial) -> Result<Self, String> {
        // Linear material factors can amplify a texture beyond display white.
        if !value
            .base_color
            .into_iter()
            .all(|v| (0.0..=65504.0).contains(&v))
        {
            return Err("Expected finite material RGB in 0..=65504".into());
        }
        if ![value.metallic, value.roughness]
            .into_iter()
            .all(|v| (0.0..=1.0).contains(&v))
        {
            return Err("Expected metallic and roughness values in 0..=1".into());
        }
        Ok(Self {
            base_color: value.base_color,
            metallic: value.metallic,
            emission: radiance(value.emissive, value.emissive_intensity)?,
            roughness: value.roughness,
            flags: if value.unlit {
                [1, 0, 0, 0]
            } else if let Some((sky, ground, strength)) = value.hemisphere {
                radiance(sky, strength)?;
                [2, sky, ground, strength.to_bits()]
            } else {
                match value.shading {
                    Shading::Standard => [0; 4],
                    Shading::Toon => [3, 0, 0, 0],
                    Shading::Lambert => [4, 0, 0, 0],
                }
            },
        })
    }
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Uniforms {
    lights: PackedLights,
    materials: [PackedMaterial; MAX_MATERIALS + 1],
    dfg: [u32; 256], // immutable RG16 Unorm, read as 64 vec4u rows
}

pub(crate) struct LightBuffer {
    pub buffer: gpu::Buffer,
    lights: Lighting,
    materials: Vec<StandardMaterial>,
}

impl LightBuffer {
    pub(crate) fn has_direct_lights(&self) -> bool {
        self.lights.has_direct_lights()
    }

    pub fn new(device: &gpu::Device) -> Self {
        let lights = Lighting::default();
        let uniforms = Uniforms {
            lights: PackedLights::try_from(&lights).unwrap(),
            materials: [PackedMaterial::try_from(StandardMaterial::default()).unwrap();
                MAX_MATERIALS + 1],
            dfg: include!(concat!(env!("OUT_DIR"), "/dfg.rs")),
        };
        let buffer = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("Tide3D lights and materials"),
            contents: bytemuck::bytes_of(&uniforms),
            usage: gpu::BufferUsages::UNIFORM | gpu::BufferUsages::COPY_DST,
        });
        Self {
            buffer,
            lights,
            materials: Vec::new(),
        }
    }

    pub fn sync(
        &mut self,
        queue: &gpu::Queue,
        lights: &Lighting,
        materials: &[StandardMaterial],
        writes: &mut Writes,
    ) -> Result<usize, String> {
        if materials.len() > MAX_MATERIALS {
            return Err(format!("Expected at most {MAX_MATERIALS} materials"));
        }
        let lighting = (&self.lights != lights)
            .then(|| PackedLights::try_from(lights))
            .transpose()?;
        // Validate both ranges before scheduling either write. Reset dropped
        // slots so a renderer can be reused for a different scene.
        let plan = UploadPlan::new(&self.materials, materials);
        let dropped = self.materials.len().saturating_sub(materials.len());
        let mut rows = Vec::new();
        for span in plan.ranges() {
            for &material in &materials[span.clone()] {
                rows.push(PackedMaterial::try_from(material)?);
            }
        }
        if dropped > 0 {
            rows.resize(
                rows.len() + dropped,
                PackedMaterial::try_from(StandardMaterial::default())?,
            );
        }
        let before = writes.bytes;
        if let Some(data) = lighting {
            // No cone writes for point-only frames. Clear old cones once
            // when switching back so a reused slot cannot inherit a beam.
            let len = if self.lights.spots.is_empty() && lights.spots.is_empty() {
                std::mem::offset_of!(PackedLights, cones)
            } else {
                size_of::<PackedLights>()
            };
            writes.write(queue, &self.buffer, 0, &bytemuck::bytes_of(&data)[..len]);
            self.lights.clone_from(lights);
        }
        if !rows.is_empty() {
            let mut data = rows.as_slice();
            let mut write = |start: usize, len: usize| {
                let offset = size_of::<PackedLights>() + start * size_of::<PackedMaterial>();
                let (span, tail) = data.split_at(len);
                writes.write(
                    queue,
                    &self.buffer,
                    offset as u64,
                    bytemuck::cast_slice(span),
                );
                data = tail;
            };
            for span in plan.ranges() {
                write(span.start, span.len());
            }
            if dropped > 0 {
                write(materials.len(), dropped);
            }
            self.materials.clear();
            self.materials.extend_from_slice(materials);
        }
        Ok(writes.bytes - before)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uniform_layout_and_defaults() {
        assert_eq!(size_of::<PackedLights>(), 560);
        assert_eq!(size_of::<PackedMaterial>(), 48);
        assert_eq!(size_of::<Uniforms>(), 13872);
        assert_eq!(
            PackedLights::try_from(&Lighting::default()).unwrap().studio,
            1
        );
        assert_eq!(PackedLights::try_from(&Lighting::dark()).unwrap().studio, 0);
        let material = PackedMaterial::try_from(
            StandardMaterial::new()
                .color(0x808080)
                .emissive(0xff0000, 2.),
        )
        .unwrap();
        assert!((material.base_color[0] - 0.21586).abs() < 1e-5);
        assert_eq!(material.emission, [2., 0., 0.]);
    }

    #[test]
    fn spot_light_packs_world_direction_radiance_and_cone() {
        let mut lights = Lighting::dark();
        lights.points.push(PointLight::new(0, 1.));
        let beam = SpotLight::new(0xff0000, 4.)
            .at(1., 5., -7.)
            .target(1., 2., -3.)
            .cone(1., 0.25)
            .range(10.)
            .decay(1.5);
        lights.spots.push(beam);
        let data = PackedLights::try_from(&lights).unwrap();
        assert_eq!(data.count, 2);
        assert_eq!(data.cones[0][1], [0.; 4]);
        assert_eq!(data.points[1][0], [1., 5., -7., 10.]);
        assert_eq!(data.points[1][1], [4., 0., 0., 0.]);
        assert_eq!(data.cones[1][0], [0., 0.6, -0.8, 1f32.cos()]);
        assert_eq!(data.cones[1][1], [0.75f32.cos(), 1.5, 1., 0.]);
        for bad in [
            beam.target(1., 5., -7.),
            beam.range(-1.),
            beam.decay(f32::NAN),
            beam.cone(0., 0.),
            beam.cone(1., 1.1),
            beam.cone(2., 0.),
        ] {
            lights.spots[0] = bad;
            assert!(PackedLights::try_from(&lights).is_err());
        }
        lights.spots = vec![beam; MAX_POINT_LIGHTS];
        assert!(PackedLights::try_from(&lights).is_err());
    }

    #[test]
    fn diffuse_hemisphere_shares_the_material_row() {
        let mat = StandardMaterial::new().hemisphere(0xaabbcc, 0x102030, 3.);
        let packed = PackedMaterial::try_from(mat).unwrap();
        assert_eq!(packed.flags, [2, 0xaabbcc, 0x102030, 3f32.to_bits()]);
        assert_eq!(PackedMaterial::try_from(mat.unlit()).unwrap().flags[0], 1);
        assert!(PackedMaterial::try_from(mat.hemisphere(1, 2, -1.)).is_err());
    }

    #[test]
    fn invalid_parameters_are_rejected() {
        let mut lights = Lighting::default();
        lights.points.push(PointLight::new(0xffffff, 2.).range(-1.));
        assert!(PackedLights::try_from(&lights).is_err());
        lights.points = vec![PointLight::new(0, 1.); MAX_POINT_LIGHTS + 1];
        assert!(PackedLights::try_from(&lights).is_err());
        lights.points.clear();
        lights.sun = SunLight::new(0, 0.).from(0., 0., 0.);
        assert!(PackedLights::try_from(&lights).is_err());
        for m in [
            StandardMaterial::new().roughness(f32::NAN),
            StandardMaterial::new().metallic(1.01),
            StandardMaterial::new().emissive(0, -1.),
        ] {
            assert!(PackedMaterial::try_from(m).is_err());
        }
    }
}

#[test]
fn shading_builders_select_one_lighting_response() {
    let m = StandardMaterial::new().unlit().toon();
    assert_eq!(PackedMaterial::try_from(m).unwrap().flags[0], 3);
    let m = m.hemisphere(0, 0, 1.);
    assert_eq!(PackedMaterial::try_from(m).unwrap().flags[0], 2);
    let m = m.lambert();
    assert_eq!(PackedMaterial::try_from(m).unwrap().flags[0], 4);
    assert_eq!(PackedMaterial::try_from(m.unlit()).unwrap().flags[0], 1);
}
