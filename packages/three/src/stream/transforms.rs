//! Decode a JS transform packet once per binding. Subsequent draws supply
//! only the absolute time, parent and material slot.
use super::{Bridge, Mat4, layout};
use tide3d::{TransformOp, TransformProgram};

pub(super) struct Binding {
    program: TransformProgram,
    published: Option<(u64, u32, Option<Mat4>)>,
}

fn index(n: f64) -> Result<usize, &'static str> {
    if (0.0..1024.).contains(&n) && n.fract() == 0. {
        Ok(n as usize)
    } else {
        Err("Invalid transform index")
    }
}

fn decode(packet: &[f64], data: &[f64]) -> Result<TransformProgram, &'static str> {
    use TransformOp::*;
    let Some((stream, output)) = packet.split_last_chunk::<12>() else {
        return Err("Missing affine transform outputs");
    };
    let (instructions, rest) = stream.as_chunks::<3>();
    if !rest.is_empty() || instructions.is_empty() || instructions.len() > 1024 {
        return Err("Expected 1 to 1024 transform instructions");
    }
    let Some((&count, rows)) = data.split_first() else {
        return Err("Missing transform count");
    };
    if !(1.0..=1_000_000.).contains(&count) || count.fract() != 0. {
        return Err("Invalid transform count");
    }
    let mut ops = Vec::with_capacity(instructions.len());
    for &[code, a, b] in instructions {
        ops.push(match (code, a, b) {
            (0., _, 0.) => Constant(a),
            (1., 0., 0.) => Time,
            (2., _, 0.) => Input(index(a)?),
            (3., _, _) => Add(index(a)?, index(b)?),
            (4., _, _) => Sub(index(a)?, index(b)?),
            (5., _, _) => Mul(index(a)?, index(b)?),
            (6., _, _) => Div(index(a)?, index(b)?),
            (7., _, 0.) => Sin(index(a)?),
            (8., _, 0.) => Cos(index(a)?),
            (9., _, 0.) => Neg(index(a)?),
            (10., _, _) => Min(index(a)?, index(b)?),
            (11., _, _) => Max(index(a)?, index(b)?),
            (12., _, 0.) => Sqrt(index(a)?),
            (13., _, 0.) => Abs(index(a)?),
            _ => return Err("Invalid transform instruction"),
        });
    }
    let mut outputs = [0; 12];
    for (dst, &src) in outputs.iter_mut().zip(output) {
        *dst = index(src)?;
    }
    TransformProgram::new(ops, outputs, count as usize, rows.to_vec())
}

impl Bridge {
    /// Install immutable inputs for a draw. Instructions are triples
    /// [opcode, a, b] followed by 12 row-major result indices. Attributes
    /// start with the instance count. A rejected setup preserves the binding.
    pub fn transform_setup(
        &mut self,
        id: u32,
        program: &[f64],
        attributes: &[f64],
    ) -> Result<(), String> {
        if !self.renderer.contains(id) {
            return Err("Upload geometry before binding transforms".into());
        }
        let program = decode(program, attributes)?;
        self.streams.remove(id);
        self.streams.transforms.insert(
            id,
            Binding {
                program,
                published: None,
            },
        );
        Ok(())
    }

    /// Generate the renderer's packed stream directly. Ordinary instance
    /// writes, geometry replacement and removal all end this binding.
    pub fn transform_sync(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        time: f64,
    ) -> Result<usize, String> {
        let (color, root) = layout(slot, parent)?;
        let binding = self
            .streams
            .transforms
            .get_mut(&id)
            .ok_or("Missing transform binding")?;
        let profile = &mut self.streams.profile;
        let revision = (time.to_bits(), slot, root);
        if binding.published == Some(revision) {
            profile.transform_skips = profile.transform_skips.saturating_add(1);
            return Ok(0);
        }
        #[cfg(not(target_arch = "wasm32"))]
        let start = std::time::Instant::now();
        binding
            .program
            .write_instances(&mut self.scratch, time, color, root)?;
        let count = self.scratch.len();
        #[cfg(not(target_arch = "wasm32"))]
        let extracted = std::time::Instant::now();
        let stats = self
            .renderer
            .sync_owned(&self.device, &self.queue, id, &mut self.scratch)?;
        binding.published = Some(revision);
        #[cfg(feature = "frame-tape")]
        crate::recording::unsupported("transform_sync");
        #[cfg(not(target_arch = "wasm32"))]
        {
            profile.extract_ms += extracted.duration_since(start).as_secs_f64() * 1000.;
            profile.upload_ms += extracted.elapsed().as_secs_f64() * 1000.;
        }
        profile.transform_instances = profile.transform_instances.saturating_add(count);
        profile.transform_batches = profile.transform_batches.saturating_add(1);
        profile.bytes = profile.bytes.saturating_add(stats.bytes);
        profile.record_writes(&stats);
        Ok(stats.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // X = input + time, identity basis.
    const PROGRAM: [f64; 27] = [
        0., 1., 0., 0., 0., 0., 1., 0., 0., 2., 0., 0., 3., 3., 2., 0., 1., 1., 4., 1., 0., 1., 1.,
        1., 1., 0., 1.,
    ];

    #[test]
    fn packet_requires_integer_backward_references_and_exact_layout() {
        let data = [2., -1., 2.];
        assert!(decode(&PROGRAM, &data).is_ok());
        assert!(decode(&PROGRAM[1..], &data).is_err());
        assert!(decode(&PROGRAM[..11], &data).is_err());
        assert!(decode(&[0.; 1025 * 3 + 12], &[1.]).is_err());
        for (i, bad) in [
            (0, 14.),
            (0, 0.5),
            (1, f64::NAN),
            (7, 3.),
            (10, 1024.),
            (13, 4.),
            (14, -1.),
            (15, 5.),
            (16, 0.5),
        ] {
            let mut program = PROGRAM;
            program[i] = bad;
            assert!(decode(&program, &data).is_err());
        }
        for bad in [0., 1., -1., 1.5, 1_000_001., f64::NAN] {
            assert!(decode(&PROGRAM, &[bad, 1., 1.]).is_err());
        }
        let mut uniform = PROGRAM;
        uniform[9] = 0.;
        let mut out = Vec::new();
        decode(&uniform, &[3.])
            .unwrap()
            .write_instances(&mut out, -3.25, [255; 4], None)
            .unwrap();
        assert_eq!(out.len(), 3);
        assert!(out.iter().all(|v| v.matrix[12] == -3.25));
    }

    #[test]
    #[ignore = "requires a wgpu adapter"]
    #[cfg(not(target_arch = "wasm32"))]
    fn binding_lifetime_replay_and_instance_ownership() -> Result<(), Box<dyn std::error::Error>> {
        use tide3d::{Instance, Vec3, wgpu};
        let adapter =
            pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default()))?;
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        let mut bridge = Bridge::new(&device, &queue);
        let vertices = [[0., 0.], [1., 0.], [0., 1.]].map(|[x, y]| [x, y, 0., 0., 0., 1., x, y]);
        let upload =
            |b: &mut Bridge| b.upload(7, vertices.as_flattened(), vec![0, 1, 2], 0, 0, vec![], 0);
        let bind = |b: &mut Bridge| b.transform_setup(7, &PROGRAM, &[2., -1., 2.]);
        let submit = |b: &mut Bridge| b.transform_sync(7, 3, &[], 1.);
        assert!(bind(&mut bridge).is_err());
        upload(&mut bridge)?;
        assert!(submit(&mut bridge).is_err());
        bind(&mut bridge)?;
        let bytes = 2 * size_of::<Instance>();
        assert_eq!(submit(&mut bridge)?, bytes);
        assert_eq!(
            bridge.transform_sync(7, 3, &Mat4::IDENTITY.to_cols_array(), 1.)?,
            0
        );
        let p = bridge.take_stream_profile();
        assert_eq!(
            (
                p.transform_batches,
                p.transform_instances,
                p.transform_skips
            ),
            (1, 2, 1)
        );
        assert_eq!((p.instance_writes, p.instance_allocations), (1, 1));
        let parent = Mat4::from_translation(Vec3::Y).to_cols_array();
        assert_eq!(bridge.transform_sync(7, 3, &parent, 1.)?, bytes);
        assert_eq!(bridge.transform_sync(7, 4, &parent, 1.)?, bytes);
        let resident = bridge.renderer.resident_instances(7).unwrap();
        assert_eq!(&resident[1].matrix[12..15], &[3., 1., 0.]);
        assert_eq!(resident[1].color, [255, 255, 255, 4]);
        assert_eq!(bridge.transform_sync(7, 4, &parent, 4.)?, bytes);
        assert_eq!(submit(&mut bridge)?, bytes);
        assert!(bridge.transform_setup(7, &[], &[]).is_err());
        assert!(bridge.transform_sync(7, 3, &[], f64::MAX).is_err());
        assert!(bridge.transform_sync(7, 255, &[], 1.).is_err());
        assert!(bridge.sync(7, 0, &[], &[0.], &[]).is_err());
        assert_eq!(submit(&mut bridge)?, 0);
        assert_eq!(bridge.take_stream_profile().instance_allocations, 0);

        // Rebinding changed attributes must ignore the previously published time.
        bridge.transform_setup(7, &PROGRAM, &[2., 2., 3.])?;
        assert_eq!(submit(&mut bridge)?, bytes);
        bridge.sync_channel(7, &[], &[], &[0.; 6])?;
        assert!(submit(&mut bridge).is_err());
        bind(&mut bridge)?;
        submit(&mut bridge)?;
        bridge.sync(7, 0, &[], &[], &[])?;
        assert!(submit(&mut bridge).is_err());
        bind(&mut bridge)?;
        upload(&mut bridge)?;
        assert!(submit(&mut bridge).is_err());
        bind(&mut bridge)?;
        bridge.remove(7);
        assert!(bridge.streams.transforms.is_empty());
        upload(&mut bridge)?;
        bind(&mut bridge)?;
        bridge.clear();
        assert!(bridge.streams.transforms.is_empty());
        queue.submit([]);
        device.poll(wgpu::PollType::wait_indefinitely())?;
        Ok(())
    }
}
