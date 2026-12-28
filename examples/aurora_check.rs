//! Replay the same touch events as a mobile host and inspect real GPU frames.
#[allow(dead_code)]
#[path = "aurora.rs"]
mod aurora;
#[path = "common/capture.rs"]
mod capture;
use serde_json::json;
use std::{fs, io::BufWriter};
use tide3d::{prelude::*, wgpu as gpu};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 1280,
    height: 800,
    depth_or_array_layers: 1,
};

fn main() -> Result<()> {
    let host = capture::Host::new()?;
    let mut view = SceneRenderer::new(&host.device);
    let (mut app, game) = aurora::build()?;
    let mut run = GameHost::new(game);
    run.resize(&mut app, SIZE.width, SIZE.height);
    fs::create_dir_all("target/aurora")?;
    let mut frames = vec![];
    let mut loaded = false;
    for i in 0..=350 {
        let gesture = match i {
            5 => Some((1, TouchPhase::Start, [1100., 650.])),
            8 => Some((1, TouchPhase::End, [1100., 650.])),
            105 => Some((2, TouchPhase::Start, [170., 600.])),
            106 => Some((2, TouchPhase::Move, [170., 240.])),
            331 => Some((2, TouchPhase::End, [170., 240.])),
            _ => None,
        };
        if let Some((id, phase, p)) = gesture {
            run.touch(&mut app, id, phase, p);
        }
        if i == 50 {
            run.suspend(&mut app);
            let before = run.tick();
            assert!(!run.frame(&mut app, 4.));
            run.resume();
            assert!(run.frame(&mut app, 5.));
            assert_eq!(before, run.tick());
        }
        run.frame(&mut app, i as f64 / 60. + if i >= 50 { 5. } else { 0. });
        if !matches!(i, 0..=7 | 35 | 132 | 192 | 260 | 350) {
            continue;
        }
        let image = host.capture(&mut view, &mut app)?;
        let stats = view.geometry_stats();
        let graph = view.frame_graph();
        assert_eq!(
            (graph.crowd_actors, graph.shadow_maps, graph.post_draws),
            (1, 3, 4)
        );
        assert!(stats.uploaded_bytes <= 64 << 10 && stats.resident_bytes <= 1 << 20);
        loaded |= stats.fine > 0;
        frames.push(json!({"frame":i,"progress":run.game().progress(),"fine":stats.fine,"page_bytes":stats.uploaded_bytes,"triangles":stats.selected_triangles}));
        if (1..=7).contains(&i) {
            continue;
        }
        let mut encoder = png::Encoder::new(
            BufWriter::new(fs::File::create(format!("target/aurora/{i:03}.png"))?),
            SIZE.width,
            SIZE.height,
        );
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header()?;
        writer.write_image_data(&image)?;
        writer.finish()?;
    }
    assert!(loaded);
    assert_eq!(run.game().progress(), (6, true));
    run.touch(&mut app, 3, TouchPhase::Start, [1210., 50.]);
    run.frame(&mut app, 11.);
    assert_eq!(run.game().progress(), (0, false));
    println!(
        "{}",
        json!({"adapter":host.device.adapter_info().name,"frames":frames,"reset":true,"resume":true})
    );
    Ok(())
}
