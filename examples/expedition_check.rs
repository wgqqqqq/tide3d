//! Replay the desktop game without a window and verify the real color passes.
#[path = "common/capture.rs"]
mod capture;
#[allow(dead_code)]
#[path = "expedition.rs"]
mod expedition;
use serde_json::json;
use std::{fs, io::BufWriter};
use tide3d::{prelude::*, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 1280,
    height: 720,
    depth_or_array_layers: 1,
};

fn difference(a: &[u8], b: &[u8]) -> usize {
    a.as_chunks::<4>()
        .0
        .iter()
        .zip(b.as_chunks::<4>().0)
        .filter(|(x, y)| x != y)
        .count()
}

fn main() -> Result<()> {
    let host = capture::Host::new()?;
    let mut view = SceneRenderer::new(&host.device);
    let (mut app, game) = expedition::build()?;
    // Match direct geometry when checking the indirect path.
    app.lod_pixels = 0.;
    let mut run = GameLoop::new(game);
    let start = run.game.cell();
    app.input.set(Action::Forward, true);
    app.input.set(Action::Sprint, true);
    fs::create_dir_all("target/expedition")?;
    let mut frames = vec![];
    let mut changed = 0;
    for frame in 0..=222 {
        if frame > 0 {
            app.input.set(Action::Jump, frame == 88);
            run.advance(
                &mut app,
                Time {
                    delta: 1. / 60.,
                    elapsed: frame as f32 / 60.,
                    aspect: SIZE.width as f32 / SIZE.height as f32,
                },
            );
        }
        if !matches!(frame, 0 | 60 | 105 | 185 | 222) {
            continue;
        }
        app.set_render_mode(RenderMode::GpuDriven);
        let pixels = host.capture(&mut view, &mut app)?;
        let graph = view.frame_graph();
        assert!(graph.shadow_draws > 0);
        app.gpu_driven = false;
        let direct = host.capture(&mut view, &mut app)?;
        let mismatches = difference(&pixels, &direct);
        assert_eq!(mismatches, 0, "direct and indirect color at frame {frame}");
        if frame == 105 {
            assert!(run.game.position().y > 0.6);
            app.shadows = false;
            let lit = host.capture(&mut view, &mut app)?;
            changed = difference(&pixels, &lit);
            assert_eq!(view.frame_graph().shadow_draws, 0);
            assert!(changed > 1000, "missing directional shadows");
            app.shadows = true;
        }
        let cell = run.game.cell();
        frames.push(json!({"frame":frame,"collected":run.game.collected(),"cell":[cell.x,cell.z],"position":run.game.position().to_array(),"shadow_draws":graph.shadow_draws,"different_pixels":mismatches,"path":format!("{:?}",graph.path)}));
        let file = fs::File::create(format!("target/expedition/{frame:03}.png"))?;
        let mut png = png::Encoder::new(BufWriter::new(file), SIZE.width, SIZE.height);
        png.set_color(png::ColorType::Rgba);
        png.set_depth(png::BitDepth::Eight);
        let mut writer = png.write_header()?;
        writer.write_image_data(&pixels)?;
        writer.finish()?;
    }
    assert!(run.game.finished());
    assert_ne!(run.game.cell(), start);
    assert_eq!(run.game.collected(), 6);
    assert!(run.game.position().z < -16.7);
    println!(
        "{}",
        serde_json::to_string_pretty(
            &json!({"adapter":host.device.adapter_info().name,"size":[SIZE.width,SIZE.height],"shadow_changed_pixels":changed,"frames":frames})
        )?
    );
    Ok(())
}
