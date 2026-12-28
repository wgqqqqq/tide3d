//! Paged height fields. A cell has a coarse root and 36 fine meshlets.
//! Both resolutions share identical edge vertices, even across rebases.
use crate::{
    Vec3, Vertex,
    assets::AssetStream,
    paging::{Detail, FloatingOrigin, PageKey},
    world::Jobs,
};
use std::sync::Arc;

pub(crate) const ROOT: usize = 6;
pub(crate) const STEP: usize = 4;
pub(crate) const FINE: usize = ROOT * STEP;
pub(crate) const PAGE: usize = (FINE + 1) * (FINE + 1) * size_of::<Vertex>();
pub(crate) const COARSE_INDICES: usize = ROOT * ROOT * 6;
pub(crate) const FINE_INDICES: usize = FINE * FINE * 6;
pub(crate) type Source = Arc<dyn Fn(f64, f64) -> f32 + Send + Sync>;

/// A procedural surface sampled in absolute XZ coordinates. Use a pure height
/// function. A renderer only asks for new pages as the window moves.
#[derive(Clone)]
pub struct Terrain {
    pub(crate) view: FloatingOrigin,
    pub(crate) height: Source,
    jobs: Jobs,
    /// Surface color in sRGB, 0xRRGGBB.
    pub color: u32,
    /// Refine a resident cell above this projected diameter. Zero keeps fine data.
    pub lod_pixels: f32,
    /// Maximum page payload written per frame, a positive multiple of four.
    pub upload_bytes: usize,
}

impl Terrain {
    /// Start with a nine by nine window and a five by five fine neighborhood.
    pub fn new(
        size: f32,
        height: impl Fn(f64, f64) -> f32 + Send + Sync + 'static,
    ) -> Result<Self, &'static str> {
        Ok(Self::in_view(
            FloatingOrigin::new(size, 4, 2)?,
            Arc::new(height),
        ))
    }

    pub(crate) fn in_view(view: FloatingOrigin, height: Source) -> Self {
        Self {
            view,
            height,
            jobs: Jobs::new(4).with_grain(3),
            color: 0x80b960,
            lod_pixels: 160.,
            upload_bytes: 256 * 1024,
        }
    }
    /// Choose the worker budget for sampling independent pages. The default
    /// uses at most four participants. Use Jobs::serial() for a single thread.
    pub fn jobs(mut self, policy: Jobs) -> Self {
        self.jobs = policy;
        self
    }

    pub fn color(mut self, hex: u32) -> Self {
        self.color = hex;
        self
    }
    /// Adopt the active region window. With no call the window stays at the origin.
    pub fn follow(&mut self, view: &FloatingOrigin) -> &mut Self {
        if self.view.cell_size() != view.cell_size()
            || self.view.absolute(Vec3::ZERO) != view.absolute(Vec3::ZERO)
            || self.view.pages().len() != view.pages().len()
            || self.view.cells().len() != view.cells().len()
        {
            self.view = view.clone();
        }
        self
    }
    pub fn view(&self) -> &FloatingOrigin {
        &self.view
    }

    // Select the same priority prefix and allow the same last whole page
    // as serial generation. Only the owning thread publishes to the stream.
    pub(crate) fn prepare_pages(
        &self,
        stream: &mut AssetStream<Vec<u8>, PageKey>,
        bounds: &mut std::collections::HashMap<PageKey, [f32; 2]>,
    ) -> Result<(), String> {
        let mut issued = Vec::new();
        let mut pages = Vec::new();
        let mut remaining = self.upload_bytes;
        while remaining > 0
            && let Some(job) = stream.next_job()
        {
            let key = *job.key();
            let n = match key.detail {
                Detail::Coarse => ROOT,
                Detail::Fine => FINE,
            };
            remaining = remaining.saturating_sub((n + 1).pow(2) * size_of::<Vertex>());
            pages.push((key, Ok((Vec::new(), [0.; 2]))));
            issued.push(job);
        }
        self.jobs
            .for_each(&mut pages, |_, (key, page)| *page = self.generate(*key));
        // An invalid sample invalidates the whole surface. Publish nothing on failure.
        for (_, page) in &pages {
            if let Err(e) = page {
                return Err(e.clone());
            }
        }
        for (job, (key, page)) in issued.into_iter().zip(pages) {
            let (bytes, range) = page?;
            if !job.complete(Ok(bytes)) {
                return Err("Cancelled terrain page".into());
            }
            bounds.insert(key, range);
        }
        Ok(())
    }

    pub(crate) fn generate(&self, key: PageKey) -> Result<(Vec<u8>, [f32; 2]), String> {
        let n = match key.detail {
            Detail::Coarse => ROOT,
            Detail::Fine => FINE,
        };
        let size = f64::from(self.view.cell_size());
        let unit = size / FINE as f64;
        let mut bytes = Vec::with_capacity((n + 1) * (n + 1) * size_of::<Vertex>());
        let mut bounds = [f32::INFINITY, f32::NEG_INFINITY];
        let sample = &self.height;
        for z in 0..=n {
            for x in 0..=n {
                // Evaluate shared coordinates from the same integer numerator,
                // including the right edge of a tile with a large negative key.
                let coord = |c: i32, i: usize| {
                    (i64::from(c) * FINE as i64 + (i * (FINE / n)) as i64) as f64 * unit
                };
                let (wx, wz) = (coord(key.cell.x, x), coord(key.cell.z, z));
                let y = sample(wx, wz);
                let dx = sample(wx - unit, wz) - sample(wx + unit, wz);
                let dz = sample(wx, wz - unit) - sample(wx, wz + unit);
                let normal = Vec3::new(dx, (2. * unit) as f32, dz)
                    .try_normalize()
                    .ok_or("Invalid terrain normal")?;
                if !y.is_finite() {
                    return Err("Invalid terrain height".into());
                }
                bounds = [bounds[0].min(y), bounds[1].max(y)];
                let uv = [x as f32 / n as f32, z as f32 / n as f32];
                let vertex = Vertex {
                    position: [uv[0] * size as f32, y, uv[1] * size as f32],
                    normal: normal.to_array(),
                    uv,
                };
                bytes.extend_from_slice(bytemuck::bytes_of(&vertex));
            }
        }
        Ok((bytes, bounds))
    }
}

// Keep fixed-length child runs for direct lookup on GPU. On an exterior edge,
// collapse the intermediate vertices onto coarse endpoints. The zero-area
// triangles cost index reads but require no neighbor masks or skirts.
pub(crate) fn indices() -> Vec<u32> {
    let mut out = Vec::with_capacity(COARSE_INDICES + FINE_INDICES);
    for n in [ROOT, FINE] {
        let stride = n / ROOT;
        let snap = |i: usize| {
            if i > n - stride {
                n
            } else {
                i / stride * stride
            }
        };
        let index = |x: usize, z: usize| {
            let a = if z == 0 || z == n { snap(x) } else { x };
            let b = if x == 0 || x == n { snap(z) } else { z };
            (a + b * (n + 1)) as u32
        };
        for tile_z in 0..ROOT {
            for tile_x in 0..ROOT {
                for z in tile_z * stride..(tile_z + 1) * stride {
                    for x in tile_x * stride..(tile_x + 1) * stride {
                        let (a, b, c, d) = (
                            index(x, z),
                            index(x + 1, z),
                            index(x, z + 1),
                            index(x + 1, z + 1),
                        );
                        out.extend([a, c, b, b, c, d]);
                    }
                }
            }
        }
    }
    out
}

/// Submission statistics. Page upload counts exclude transforms and command metadata.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct TerrainStats {
    pub cells: usize,
    pub refined: usize,
    pub resident: usize,
    pub uploaded_bytes: usize,
    pub evicted: usize,
    pub pool_bytes: u64,
    pub draws: usize,
    pub indirect: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn both_levels_cover_every_patch_and_meet_at_identical_edges() {
        let all = indices();
        assert_eq!(all.len(), COARSE_INDICES + FINE_INDICES);
        for (n, data) in [
            (ROOT, &all[..COARSE_INDICES]),
            (FINE, &all[COARSE_INDICES..]),
        ] {
            let stride = n / ROOT;
            let point = |i: u32| [(i as usize % (n + 1)) as i32, (i as usize / (n + 1)) as i32];
            for (k, block) in data.chunks_exact(6 * stride * stride).enumerate() {
                let mut total = 0;
                for tri in block.as_chunks::<3>().0 {
                    let [a, b, c] = tri.map(point);
                    for [x, z] in [a, b, c] {
                        for (coord, tile) in [(x, k % ROOT), (z, k / ROOT)] {
                            assert!(
                                (tile * stride..=(tile + 1) * stride).contains(&(coord as usize))
                            );
                        }
                        if x == 0 || x == n as i32 || z == 0 || z == n as i32 {
                            assert_eq!(x % stride as i32, 0);
                            assert_eq!(z % stride as i32, 0);
                        }
                    }
                    let area = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
                    assert!(area >= 0);
                    total += area;
                }
                assert_eq!(total, 2 * (stride * stride) as i32);
            }
        }
    }
    #[test]
    fn terrain_stream_publishes_the_same_priority_prefix_with_any_worker_budget() {
        let mut t = Terrain::new(8., |x, z| (x.sin() + z.cos()) as f32).unwrap();
        let keys = t.view.pages()[..12].to_vec();
        let page_size = |key: PageKey| {
            if key.detail == Detail::Fine {
                PAGE
            } else {
                (ROOT + 1).pow(2) * size_of::<Vertex>()
            }
        };
        t.upload_bytes = keys[..6].iter().copied().map(page_size).sum::<usize>() + 4;
        let stream = || {
            let mut s = AssetStream::new(keys.len() * PAGE, Vec::len);
            s.plan(keys.iter().map(|&k| (k, PAGE))).unwrap();
            s
        };
        let check = |budget| {
            let mut s = stream();
            let mut b = std::collections::HashMap::new();
            t.clone()
                .jobs(budget)
                .prepare_pages(&mut s, &mut b)
                .unwrap();
            assert_eq!(s.stats().queued, 5);
            assert_eq!(b.len(), 7);
            for key in &keys[..7] {
                let (bytes, h) = t.generate(*key).unwrap();
                assert_eq!(s.get(key).unwrap().as_slice(), bytes);
                assert_eq!(b[key], h);
            }
        };
        check(Jobs::serial());
        check(Jobs::new(4).with_grain(1));
        let mut invalid = stream();
        let mut b = std::collections::HashMap::new();
        let bad = Terrain::new(8., |_, _| f32::NAN).unwrap();
        assert!(bad.prepare_pages(&mut invalid, &mut b).is_err());
        assert!(b.is_empty() && keys.iter().all(|k| invalid.get(k).is_none()));
    }

    #[test]
    fn shared_edge_matches_across_negative_billion_unit_boundary() {
        let t = Terrain::new(8., |x, z| (x.sin() + z.cos()) as f32).unwrap();
        let page = |x, detail| {
            t.generate(PageKey {
                cell: crate::world::Cell { x, z: 3 },
                detail,
            })
            .unwrap()
            .0
        };
        let a = page(-125000001, Detail::Coarse);
        let b = page(-125000000, Detail::Fine);
        let read =
            |buf: &[u8], i: usize| bytemuck::pod_read_unaligned::<Vertex>(&buf[i * 32..][..32]);
        for i in 0..=ROOT {
            let lhs = read(&a, i * (ROOT + 1) + ROOT);
            let rhs = read(&b, i * STEP * (FINE + 1));
            assert_eq!(lhs.normal, rhs.normal);
            assert_eq!(lhs.position[1..], rhs.position[1..]);
        }
    }
}
