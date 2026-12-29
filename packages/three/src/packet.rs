//! One frozen frame for measuring the Rust renderer independently of scene
//! construction, JavaScript, UI and simulation. TIDEGPU1 uses little-endian
//! scalars and u32 element counts (not byte sizes) for every array.

use super::Bridge;
use std::collections::HashSet;
use tide3d::{
    Frame,
    lighting::{MAX_MATERIALS, MAX_POINT_LIGHTS},
    wgpu,
};

#[cfg(any(target_arch = "wasm32", feature = "pass-packet"))]
#[path = "frozen_passes.rs"]
mod passes;

pub struct PreparedScene {
    #[cfg(any(target_arch = "wasm32", feature = "pass-packet"))]
    passes: Option<Box<passes::Captured>>,
    bridge: Bridge,
    view: Vec<f32>,
    palette: Vec<f32>,
}

impl PreparedScene {
    /// Stream each batch into the renderer once, retaining no packet bytes.
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, bytes: &[u8]) -> Result<Self, String> {
        let mut bridge = Bridge::new(device, queue);
        #[cfg(any(target_arch = "wasm32", feature = "pass-packet"))]
        if let Some(body) = bytes.strip_prefix(b"TIDEPAS1") {
            let passes = passes::Captured::new(device, queue, Reader(body))?;
            return Ok(Self {
                bridge,
                view: Vec::new(),
                palette: Vec::new(),
                passes: Some(Box::new(passes)),
            });
        }
        let (view, palette) = decode(bytes, |b| {
            bridge.upload(
                b.id,
                &b.vertices,
                b.indices,
                b.width,
                b.height,
                b.rgba.to_vec(),
                b.map_id,
            )?;
            bridge.sync(b.id, b.slot, &b.parent, &b.transforms, &b.colors)?;
            Ok(())
        })?;
        Ok(Self {
            bridge,
            view,
            palette,
            #[cfg(any(target_arch = "wasm32", feature = "pass-packet"))]
            passes: None,
        })
    }

    pub fn draw(&mut self, frame: Frame<'_>) -> Result<(), String> {
        #[cfg(any(target_arch = "wasm32", feature = "pass-packet"))]
        if let Some(p) = &mut self.passes {
            return p.draw(frame);
        }
        self.bridge.draw(frame, &self.view, &self.palette)
    }

    pub fn draws(&self) -> usize {
        #[cfg(any(target_arch = "wasm32", feature = "pass-packet"))]
        if let Some(p) = &self.passes {
            return p.draws;
        }
        self.bridge.draws()
    }

    pub fn path(&self) -> String {
        #[cfg(any(target_arch = "wasm32", feature = "pass-packet"))]
        if let Some(p) = &self.passes {
            return format!("ShaderPass({})", p.count());
        }
        self.bridge.path()
    }

    pub fn instances(&self) -> usize {
        #[cfg(any(target_arch = "wasm32", feature = "pass-packet"))]
        if let Some(p) = &self.passes {
            return p.instances;
        }
        self.bridge.instances()
    }

    pub fn bridge(&self) -> &Bridge {
        &self.bridge
    }
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn u32(&mut self) -> Result<u32, String> {
        let (word, remaining) = self
            .0
            .split_first_chunk()
            .ok_or("Truncated TIDEGPU1 integer")?;
        self.0 = remaining;
        Ok(u32::from_le_bytes(*word))
    }

    fn array(&mut self, stride: usize) -> Result<&'a [u8], String> {
        let n = (self.u32()? as usize)
            .checked_mul(stride)
            .ok_or("TIDEGPU1 length overflow")?;
        let (data, remaining) = self
            .0
            .split_at_checked(n)
            .ok_or("Truncated TIDEGPU1 array")?;
        self.0 = remaining;
        Ok(data)
    }

    fn floats(&mut self) -> Result<Vec<f32>, String> {
        let words = self.array(4)?.as_chunks::<4>().0;
        let data: Vec<_> = words.iter().copied().map(f32::from_le_bytes).collect();
        if data.iter().any(|x| !x.is_finite()) {
            return Err("Nonfinite TIDEGPU1 float".into());
        }
        Ok(data)
    }
}

struct Batch<'a> {
    id: u32,
    slot: u32,
    width: u32,
    height: u32,
    map_id: u32,
    vertices: Vec<f32>,
    indices: Vec<u32>,
    rgba: &'a [u8],
    parent: Vec<f32>,
    transforms: Vec<f32>,
    colors: Vec<f32>,
}

fn decode(
    bytes: &[u8],
    mut upload: impl FnMut(Batch<'_>) -> Result<(), String>,
) -> Result<(Vec<f32>, Vec<f32>), String> {
    let mut reader = Reader(
        bytes
            .strip_prefix(b"TIDEGPU1")
            .ok_or("Expected TIDEGPU1 header")?,
    );
    let count = reader.u32()?;
    let view = reader.floats()?;
    let palette = reader.floats()?;
    let base_len = match view.as_slice() {
        [data @ .., -4., 0.] if data.len() % 6 == 2 => data.len(),
        [data @ .., mode, exposure]
            if matches!(*mode, -2. | -3.) && data.len() % 6 == 2 && *exposure >= 0. =>
        {
            data.len()
        }
        _ => view.len(),
    };
    if !(56..=56 + MAX_POINT_LIGHTS * 12).contains(&base_len)
        || !(base_len - 56).is_multiple_of(6)
        || !palette.len().is_multiple_of(8)
        || palette.len() > MAX_MATERIALS * 8
    {
        return Err("Invalid TIDEGPU1 view or material layout".into());
    }
    // Point lights take one row, spotlights take two. Enforce the shared
    // budget before uploading any geometry from the capture.
    let mut lights = view[56..base_len].as_chunks::<6>().0.iter();
    let mut count_lights = 0;
    while let Some(row) = lights.next() {
        count_lights += 1;
        if count_lights > MAX_POINT_LIGHTS || (row[0] < 0. && lights.next().is_none()) {
            return Err("Invalid TIDEGPU1 local light layout".into());
        }
    }
    let mut ids = HashSet::new();
    let mut images = HashSet::new();
    for _ in 0..count {
        let b = Batch {
            id: reader.u32()?,
            slot: reader.u32()?,
            width: reader.u32()?,
            height: reader.u32()?,
            map_id: reader.u32()?,
            vertices: reader.floats()?,
            indices: reader
                .array(4)?
                .as_chunks::<4>()
                .0
                .iter()
                .copied()
                .map(u32::from_le_bytes)
                .collect(),
            rgba: reader.array(1)?,
            parent: reader.floats()?,
            transforms: reader.floats()?,
            colors: reader.floats()?,
        };
        if !ids.insert(b.id) || b.slot as usize >= palette.len() / 8 {
            return Err("Duplicate batch or missing material slot".into());
        }
        if b.vertices.is_empty()
            || !b.vertices.len().is_multiple_of(8)
            || b.indices.is_empty()
            || !b.indices.len().is_multiple_of(3)
            || b.indices
                .iter()
                .any(|&i| i as usize >= b.vertices.len() / 8)
            || !matches!(b.parent.len(), 0 | 16)
            || !b.transforms.len().is_multiple_of(16)
            || !(b.colors.is_empty() || b.colors.len() == b.transforms.len() / 16 * 3)
        {
            return Err(format!(
                "Invalid geometry or instance arrays for batch {}",
                b.id
            ));
        }
        if b.rgba.is_empty() {
            if b.width != 0 || b.height != 0 || (b.map_id != 0 && !images.contains(&b.map_id)) {
                return Err("Missing or forward-referenced TIDEGPU1 texture".into());
            }
        } else if !b.rgba.len().is_multiple_of(4)
            || u64::from(b.width) * u64::from(b.height) != (b.rgba.len() / 4) as u64
            || (b.map_id != 0 && !images.insert(b.map_id))
        {
            return Err("Invalid or duplicate TIDEGPU1 texture".into());
        }
        upload(b)?;
    }
    if !reader.0.is_empty() {
        return Err("Trailing TIDEGPU1 bytes".into());
    }
    Ok((view, palette))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(bytes: &mut Vec<u8>, data: &[u32]) {
        bytes.extend(data.iter().flat_map(|x| x.to_le_bytes()));
    }

    fn fixture() -> Vec<u8> {
        let mut bytes = b"TIDEGPU1".to_vec();
        words(&mut bytes, &[2, 56]);
        words(&mut bytes, &[0; 56]);
        words(&mut bytes, &[8]);
        words(&mut bytes, &[0; 8]);
        for id in [1, 2] {
            let side = u32::from(id == 1);
            words(&mut bytes, &[id, 0, side, side, 12, 24]);
            for x in [0f32, 1., 2.] {
                words(&mut bytes, &[x.to_bits(), 0, 0, 0, 0, 1f32.to_bits(), 0, 0]);
            }
            words(&mut bytes, &[3, 0, 1, 2, 4 * side]);
            if side == 1 {
                bytes.extend([255, 0, 0, 255]);
            }
            words(&mut bytes, &[0, 16]);
            words(
                &mut bytes,
                &tide3d::Mat4::IDENTITY.to_cols_array().map(f32::to_bits),
            );
            words(&mut bytes, &[0]);
        }
        bytes
    }

    #[test]
    fn frozen_view_counts_spot_rows_once() {
        fn view_with(lights: &[f32]) -> Vec<u8> {
            let mut bytes = b"TIDEGPU1".to_vec();
            words(&mut bytes, &[0, 56 + lights.len() as u32 + 2]);
            words(&mut bytes, &[0; 56]);
            for x in lights {
                words(&mut bytes, &[x.to_bits()]);
            }
            words(&mut bytes, &[(-2f32).to_bits(), 1f32.to_bits(), 0]);
            bytes
        }
        let spots = [-1., 1., 0., 1., 0., 0., 0., 0., 0., 1., 0., 2.].repeat(MAX_POINT_LIGHTS);
        assert!(decode(&view_with(&spots), |_| Ok(())).is_ok());
        assert!(decode(&view_with(&spots[..6]), |_| Ok(())).is_err());
        assert!(decode(&view_with(&[0.; 6 * (MAX_POINT_LIGHTS + 1)]), |_| Ok(())).is_err());
    }

    #[test]
    fn upload_in_order_and_share_one_texture() {
        let mut seen = Vec::new();
        let (view, palette) = decode(&fixture(), |b| {
            assert_eq!(b.vertices[16], 2.);
            assert_eq!(b.indices, [0, 1, 2]);
            seen.push((b.id, b.map_id, b.rgba.len()));
            Ok(())
        })
        .unwrap();
        assert_eq!((view.len(), palette.len()), (56, 8));
        assert_eq!(seen, [(1, 12, 4), (2, 12, 0)]);
    }

    #[test]
    fn malformed_packets_fail_before_out_of_bounds_reads() {
        let bytes = fixture();
        for n in 0..bytes.len() {
            assert!(decode(&bytes[..n], |_| Ok(())).is_err());
        }
        let mut extra = bytes.clone();
        extra.push(0);
        assert!(decode(&extra, |_| Ok(())).is_err());
        let batch = 8 + 4 + 4 + 56 * 4 + 4 + 8 * 4;
        for (offset, value) in [
            (0, 0),
            (12, u32::MAX),
            (16, f32::NAN.to_bits()),
            (batch + 4, 1),
            (batch + 16, 0),
            (batch + 20, 0xffff_ffff),
            (batch + 24 + 24 * 4 + 4, 3),
        ] {
            let mut bad = bytes.clone();
            bad[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
            assert!(decode(&bad, |_| Ok(())).is_err());
        }
    }
}
