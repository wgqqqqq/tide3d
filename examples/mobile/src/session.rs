//! Keep the CPU session across surface changes. Each new GPU gets a renderer.
use tide3d::{AppResult, Frame, wgpu::Device};
use winit::event::{Touch, TouchPhase};

pub use selected::*;

#[cfg(feature = "expedition")]
mod selected {
    use super::*;
    #[cfg(feature = "aurora")]
    use crate::adventure::Aurora as GameState;
    #[cfg(not(feature = "aurora"))]
    use crate::adventure::Expedition as GameState;
    pub use tide3d::SceneRenderer as Renderer;
    use tide3d::{
        App,
        platform::{GameHost, TouchPhase as Phase},
    };

    pub struct Session {
        app: App,
        host: GameHost<GameState>,
    }

    impl Session {
        pub fn new() -> Result<Self, String> {
            let (app, game) = crate::adventure::build()?;
            Ok(Self {
                app,
                host: GameHost::new(game),
            })
        }

        pub fn renderer(device: &Device) -> Renderer {
            Renderer::new(device)
        }
        pub fn draw(&mut self, renderer: &mut Renderer, frame: Frame<'_>) -> AppResult {
            renderer.render(frame, &mut self.app)
        }

        pub fn reset(&mut self) {
            self.host.reset_transients(&mut self.app);
        }
        pub fn resize(&mut self, width: u32, height: u32) {
            self.host.resize(&mut self.app, width, height);
        }
        pub fn focus(&mut self, focused: bool) {
            self.host.focus(&mut self.app, focused);
        }
        pub fn visible(&mut self, visible: bool) {
            self.host.visible(&mut self.app, visible);
        }
        pub fn suspend(&mut self) {
            self.host.suspend(&mut self.app);
        }
        pub fn resume(&mut self) {
            self.host.resume();
            self.focus(true);
            self.visible(true);
        }
        pub fn advance(&mut self, seconds: f64) -> bool {
            self.host.frame(&mut self.app, seconds)
        }
        pub fn touch(&mut self, touch: Touch) {
            let phase = match touch.phase {
                TouchPhase::Started => Phase::Start,
                TouchPhase::Moved => Phase::Move,
                TouchPhase::Ended => Phase::End,
                TouchPhase::Cancelled => Phase::Cancel,
            };
            self.host.touch(
                &mut self.app,
                touch.id,
                phase,
                [touch.location.x as f32, touch.location.y as f32],
            );
        }
    }
}

// Island uses orbit and pinch instead of the standard character controls.
#[cfg(not(feature = "expedition"))]
mod selected {
    use super::*;
    use crate::{
        common,
        controls::{Controls, Gesture},
        game::Island,
    };
    pub use tide3d::Renderer;

    pub struct Session {
        game: Island,
        controls: Controls,
        last: Option<f64>,
        size: [u32; 2],
    }

    impl Session {
        pub fn new() -> Result<Self, String> {
            Ok(Self {
                game: if cfg!(feature = "mission") {
                    Island::mission()
                } else {
                    Island::new()
                },
                controls: Controls::default(),
                last: None,
                size: [0; 2],
            })
        }
        pub fn renderer(device: &Device) -> Renderer {
            Renderer::with_finish(device, common::FINISH)
        }
        pub fn draw(&mut self, renderer: &mut Renderer, frame: Frame<'_>) -> AppResult {
            renderer.sync(frame.device, frame.queue, self.game.instances());
            renderer.draw(frame, &self.game.camera());
            Ok(())
        }
        pub fn reset(&mut self) {
            self.controls = Controls::default();
            self.last = None;
            self.game.advance(0., 0., 0.);
        }
        pub fn resize(&mut self, width: u32, height: u32) {
            if self.size != [width, height] {
                self.size = [width, height];
                self.reset();
            }
        }
        pub fn focus(&mut self, focused: bool) {
            if !focused {
                self.reset();
            }
        }
        pub fn visible(&mut self, visible: bool) {
            if !visible {
                self.reset();
            }
        }
        pub fn suspend(&mut self) {
            self.reset();
        }
        pub fn resume(&mut self) {}
        pub fn advance(&mut self, seconds: f64) -> bool {
            let [x, z] = self.controls.steering;
            let elapsed = self.last.map_or(0., |last| (seconds - last) as f32);
            self.game.advance(elapsed, x, z);
            let moving = [x, z] != [0., 0.] && !self.game.docked();
            self.last = moving.then_some(seconds);
            moving
        }
        pub fn touch(&mut self, touch: Touch) {
            let size = self.size.map(|v| v as f32);
            let point = [touch.location.x as f32, touch.location.y as f32];
            let gesture = match touch.phase {
                TouchPhase::Started if self.game.docked() => Gesture::Reset,
                TouchPhase::Started => self.controls.start(touch.id, point),
                TouchPhase::Moved => self.controls.drag(touch.id, point, size),
                TouchPhase::Ended | TouchPhase::Cancelled => {
                    self.controls.end(touch.id);
                    Gesture::None
                }
            };
            match gesture {
                Gesture::None => (),
                Gesture::Zoom(factor) => self.game.zoom_by(factor),
                Gesture::Orbit(angle) => self.game.orbit(angle),
                Gesture::Reset => {
                    self.reset();
                    self.game.reset();
                }
            }
        }
    }
}
