use super::*;

const BOUNDS: [f32; 4] = [-1., -1., 1., 1.];

fn origin(i: usize) -> Pose {
    let x = (i % 13 + 1) as f32 / 16.;
    if i.is_multiple_of(4) {
        [-x, -0.625, 0., -15.]
    } else {
        [x, 0.625, 0., 15.]
    }
}

fn expected(i: usize, tick: u32) -> Instance {
    let [x, z, _, v] = origin(i);
    let direction = v.signum();
    let z = (z + 1. + (tick % 8) as f32 * direction * 0.25).rem_euclid(2.) - 1.;
    model([x, z, 0., direction], 0)
}

#[test]
#[ignore = "requires compute and indexed indirect draws"]
fn simulation_has_no_per_frame_instance_transfer() -> Result<()> {
    let mut rig = Rig::new()?;
    let (d, q) = (&rig.device, &rig.queue);
    for mode in [RenderMode::Direct, RenderMode::GpuDriven] {
        rig.app.set_render_mode(mode);
        let mut renderer = rig.renderer()?;
        let mut reference = rig.renderer()?;
        for n in [10_000, 100_000] {
            let seeds: Vec<_> = (0..n).map(origin).collect();
            let init = renderer.sync_planar_flow(d, q, 1, &seeds, BOUNDS, 0)?;
            assert_eq!((init.scanned, init.bytes), (n, n * 24));
            let driven = mode == RenderMode::GpuDriven;
            let cull = if driven { 3 } else { 0 };
            let mut check = |renderer: &mut BatchRenderer, tick: u32| -> Result<Vec<u8>> {
                // This dense baseline and explicit inspection are test-only.
                let mut rows: Vec<_> = (0..n).map(|i| expected(i, tick)).collect();
                let visible =
                    driven.then(|| rows.iter().filter(|i| i.matrix[14] > 0.).count() as u32);
                let cpu = renderer.resident_instances(1).unwrap();
                assert!(bytemuck::cast_slice::<_, u8>(cpu) == bytemuck::cast_slice::<_, u8>(&rows));
                let image = rig.check(renderer, visible, 1, cull)?;
                reference.sync_dense(d, q, 1, &mut rows)?;
                assert!(image == rig.check(&mut reference, visible, 0, cull)?);
                assert_eq!(renderer.advance_planar_flow(q, 1, 0)?, Default::default());
                assert!(image == rig.check(renderer, visible, 0, 0)?);
                Ok(image)
            };
            // A first advance may be queued before even the first render.
            assert_eq!(renderer.advance_planar_flow(q, 1, 1)?, Default::default());
            let before = check(&mut renderer, 1)?;
            assert_eq!(renderer.advance_planar_flow(q, 1, 1)?, Default::default());
            let after = check(&mut renderer, 2)?;
            assert!(before != after);
            for tick in [3, 4] {
                assert_eq!(renderer.seek_planar_flow(q, 1, tick)?, Default::default());
                check(&mut renderer, tick)?;
            }
            renderer.seek_planar_flow(q, 1, 5)?;
            renderer.seek_planar_flow(q, 1, 6)?;
            renderer.advance_planar_flow(q, 1, 1)?;
            check(&mut renderer, 7)?;
            renderer.seek_planar_flow(q, 1, 3)?;
            renderer.seek_planar_flow(q, 1, 4)?;
            check(&mut renderer, 4)?;
            for delta in [100, 29] {
                assert_eq!(
                    renderer.advance_planar_flow(q, 1, delta)?,
                    Default::default()
                );
            }
            check(&mut renderer, 133)?;
            assert_eq!(
                renderer.seek_planar_flow(q, 1, u32::MAX)?,
                Default::default()
            );
            assert!(renderer.advance_planar_flow(q, 1, 1).is_err());
            check(&mut renderer, u32::MAX)?;
            assert_eq!(renderer.restart_planar_flow(q, 1)?, Default::default());
            check(&mut renderer, 0)?;
            assert_eq!(renderer.seek_planar_flow(q, 1, 55)?, Default::default());
            renderer.restart_planar_flow(q, 1)?;
            renderer.advance_planar_flow(q, 1, 1)?;
            assert!(before == check(&mut renderer, 1)?);
            let mut invalid = seeds.clone();
            invalid[n - 1][3] = f32::NAN;
            assert!(
                renderer
                    .sync_planar_flow(d, q, 1, &invalid, BOUNDS, 0)
                    .is_err()
            );
            assert!(
                renderer
                    .sync_planar_flow(d, q, 1, &seeds, [0.; 4], 0)
                    .is_err()
            );
            assert!(renderer.sync_planar_flow(d, q, 1, &[], BOUNDS, 0).is_err());
            assert_eq!(renderer.advance_planar_flow(q, 1, 1)?, Default::default());
            check(&mut renderer, 2)?;
            let mut ordinary = vec![[0., 0.5, 0., -1.]; n];
            assert_eq!(
                renderer
                    .sync_planar_motion_owned(d, q, 1, &mut ordinary, 0)?
                    .bytes,
                16 * n
            );
            assert!(renderer.restart_planar_flow(q, 1).is_err());
            rig.check(&mut renderer, driven.then_some(n as u32), 1, cull)?;
        }
        renderer.remove(1);
        assert!(renderer.advance_planar_flow(q, 1, 1).is_err());
    }
    Ok(())
}
