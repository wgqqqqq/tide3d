//! Repeatable no-window test of all four runtime systems together.
#[allow(dead_code)]
#[path = "atoll.rs"]
mod atoll;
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
    let (mut app, game) = atoll::build()?;
    let mut run = GameLoop::new(game);
    fs::create_dir_all("target/atoll")?;
    let mut frames = vec![];
    let mut cues = vec![];
    let start = run.game.cell();
    let time = Time {
        delta: 1. / 60.,
        aspect: 1.6,
        elapsed: 0.,
    };
    app.input.set(Action::Forward, true);
    app.input.set(Action::Sprint, true);
    for step in 0..=315 {
        if step != 0 {
            app.input.set(Action::Jump, step == 81);
            run.advance(&mut app, time);
            cues.extend(run.game.sounds.drain().map(|e| e.cue));
        }
        if !matches!(step, 0 | 55 | 97 | 162 | 245 | 315) {
            continue;
        }
        let mut image = host.capture(&mut view, &mut app)?;
        // Converge pending transfers before comparing each checkpoint.
        for _ in 0..4 {
            if view.frame_graph().terrain.uploaded_bytes == 0 {
                break;
            }
            image = host.capture(&mut view, &mut app)?;
        }
        let graph = view.frame_graph();
        assert!(graph.terrain.indirect && graph.terrain.draws == 1);
        assert_eq!(graph.terrain.resident, 106);
        assert_eq!(graph.crowd_actors, 10_000);
        assert!(graph.shadow_draws >= 81);
        let mut png = png::Encoder::new(
            BufWriter::new(fs::File::create(format!("target/atoll/{step:03}.png"))?),
            SIZE.width,
            SIZE.height,
        );
        png.set_color(png::ColorType::Rgba);
        png.set_depth(png::BitDepth::Eight);
        let mut w = png.write_header()?;
        w.write_image_data(&image)?;
        w.finish()?;
        let cell = run.game.cell();
        frames.push(json!({"step":step,"eye_cell":[cell.x,cell.z],"progress":run.game.progress(),
            "position":run.game.position().to_array(),"terrain_pages":graph.terrain.resident,
            "terrain_draws":graph.terrain.draws,"actor_slots":graph.crowd_actors,"shadow_draws":graph.shadow_draws}));
    }
    assert_eq!(run.game.progress(), (6, true));
    assert_ne!(start, run.game.cell());
    for cue in ["jump", "land", "gate", "thud", "pickup"] {
        assert!(cues.contains(&cue), "{cue}");
    }
    app.input.release_all();
    app.input.set(Action::Interact, true);
    run.advance(&mut app, time);
    assert_eq!(run.game.cell(), start);
    assert_eq!(run.game.progress(), (0, false));
    println!(
        "{}",
        serde_json::to_string_pretty(
            &json!({"adapter":host.device.adapter_info().name,"frames":frames,"reset":true,"cues":cues})
        )?
    );
    Ok(())
}
