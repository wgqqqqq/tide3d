//! Cache only executable state. A view's textures, uniforms, dimensions and
//! palette slots must never keep a pipeline alive or force a new one.
use super::{Capture, DrawState, Mode, PipelineConfig, Raster, gpu};
use std::collections::HashMap;

// One renderer owns one shader, device and set of layouts. Bound the total
// across color formats, origins, sample counts, capture modes and shadows.
const LIMIT: usize = 128;

#[derive(Clone, Copy, Hash, PartialEq, Eq, Debug)]
struct Key {
    target: Option<PipelineConfig>,
    mode: Mode,
    state: DrawState,
}

struct Cache<T> {
    entries: HashMap<Key, (u64, T)>,
    clock: u64,
    creations: usize,
}

impl<T> Cache<T> {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            clock: 0,
            creations: 0,
        }
    }

    fn get(&mut self, key: Key, create: impl FnOnce() -> T) -> &T {
        self.clock += 1;
        if self.entries.len() == LIMIT && !self.entries.contains_key(&key) {
            // Only scan on a miss at capacity. Encoded commands keep their
            // own references even if another draw evicts this pipeline.
            let oldest = *self
                .entries
                .iter()
                .min_by_key(|(_, (age, _))| age)
                .unwrap()
                .0;
            self.entries.remove(&oldest);
        }
        let (age, pipeline) = self.entries.entry(key).or_insert_with(|| {
            self.creations += 1;
            (self.clock, create())
        });
        *age = self.clock;
        pipeline
    }
}

pub(in crate::driven) struct Pipelines {
    device: gpu::Device,
    cache: Cache<gpu::RenderPipeline>,
}

impl Pipelines {
    pub(in crate::driven) fn new(device: &gpu::Device) -> Self {
        Self {
            device: device.clone(),
            cache: Cache::new(),
        }
    }

    pub(in crate::driven) fn report(&mut self, graph: &mut crate::driven::FrameGraph) {
        graph.raster_pipeline_creations = std::mem::take(&mut self.cache.creations);
        graph.raster_pipeline_count = self.cache.entries.len();
    }

    pub(in crate::driven) fn color(
        &mut self,
        raster: &Raster,
        state: DrawState,
        indirect: bool,
    ) -> &gpu::RenderPipeline {
        let mode = if indirect {
            Mode::Indirect
        } else {
            Mode::Direct
        };
        self.get(raster, mode, state)
    }

    pub(in crate::driven) fn capture(
        &mut self,
        raster: &Raster,
        state: DrawState,
        indirect: bool,
    ) -> &gpu::RenderPipeline {
        let capture = raster.active_transmission().unwrap().capture;
        self.get(raster, Mode::Capture(indirect, capture), state)
    }

    pub(super) fn shadow(&mut self, raster: &Raster, variant: usize) -> &gpu::RenderPipeline {
        let mode = if variant >= 3 {
            Mode::ShadowCutout
        } else {
            Mode::Shadow
        };
        self.get(raster, mode, DrawState(64 * (variant as u16 % 3)))
    }

    fn get(&mut self, raster: &Raster, mode: Mode, state: DrawState) -> &gpu::RenderPipeline {
        let target = match mode {
            // The shadow pass always uses one depth sample and a fixed origin.
            Mode::Shadow | Mode::ShadowCutout => None,
            Mode::Capture(_, Capture::Radiance) => Some(PipelineConfig {
                format: crate::driven::post::HDR,
                ..raster.pipeline.unwrap()
            }),
            _ => raster.pipeline,
        };
        self.variant(
            raster,
            Key {
                target,
                mode,
                state,
            },
        )
    }

    fn variant(&mut self, raster: &Raster, key: Key) -> &gpu::RenderPipeline {
        self.cache.get(key, || {
            raster.build_pipeline(
                &self.device,
                key.target.map(|p| p.format),
                key.mode,
                key.state,
                key.target.is_some_and(|p| p.bottom_origin),
                key.target.map_or(1, |p| p.samples),
            )
        })
    }

    // Resolve the same keys as the draw path. In particular never install the
    // future camera or its attachments into the currently presented Raster.
    pub(in crate::driven) fn warm(
        &mut self,
        raster: &Raster,
        format: gpu::TextureFormat,
        view: &super::HostView,
        lit: bool,
        materials: usize,
        indirect: bool,
    ) -> (usize, usize) {
        let pending = self.cache.creations;
        let shadows = !view.layers.is_empty() && view.casters != [0; 8] && view.receivers != [0; 8];
        let target = Some(PipelineConfig {
            bottom_origin: view.bottom_origin,
            format,
            samples: if view.single_sample {
                1
            } else {
                super::SAMPLES
            },
        });
        let mode = if indirect {
            Mode::Indirect
        } else {
            Mode::Direct
        };
        let split = view.transparent.values().any(|r| r.winding != 0);
        for i in 0..materials {
            let state = view.draw_state(i as u8, lit, shadows);
            self.variant(
                raster,
                Key {
                    target,
                    mode,
                    state,
                },
            );
            if split && state.blended() && state.0 & 192 == 0 {
                for back in [true, false] {
                    self.variant(
                        raster,
                        Key {
                            target,
                            mode,
                            state: state.face(1, back),
                        },
                    );
                }
            }
            if shadows && view.casters[i / 32] & (1 << (i % 32)) != 0 {
                self.shadow(raster, view.shadow_variant(i));
            }
        }
        let created = self.cache.creations - pending;
        self.cache.creations = pending;
        (created, self.cache.entries.len())
    }
}

#[test]
fn variants_evict_the_least_recently_used_pipeline_only_on_a_miss() {
    let mut cache = Cache::new();
    let key = |i| Key {
        mode: Mode::Direct,
        state: DrawState(i as u16),
        target: Some(PipelineConfig {
            format: gpu::TextureFormat::Rgba8Unorm,
            samples: 1,
            bottom_origin: false,
        }),
    };
    for i in 0..LIMIT {
        cache.get(key(i), || i);
    }
    assert_eq!(*cache.get(key(0), || unreachable!()), 0);
    assert_eq!(cache.creations, LIMIT);
    cache.get(key(LIMIT), || LIMIT);
    assert_eq!(cache.entries.len(), LIMIT);
    assert_eq!(cache.creations, LIMIT + 1);
    assert!(cache.entries.contains_key(&key(0)));
    assert!(!cache.entries.contains_key(&key(1)));
    assert_eq!(*cache.get(key(1), || 1000), 1000);
    assert_eq!(cache.entries.len(), LIMIT);
}
