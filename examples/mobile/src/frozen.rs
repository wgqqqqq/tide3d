//! Pure Rust fixture host. It accepts a single read-only view packaged by
//! the developer. No JS engine, browser UI, writable script or file picker.
#[path = "packet_bench.rs"]
mod bench;
use std::path::PathBuf;
use tide3d::{AppResult, Frame, wgpu as gpu};
use tide3d_three::packet::PreparedScene;

pub type Renderer = Option<PreparedScene>;
pub struct Session {
    read: Box<dyn Fn() -> Result<Vec<u8>, String>>,
    output: PathBuf,
    completed: Option<PreparedScene>,
    ran: bool,
}
impl Session {
    #[cfg(target_os = "android")]
    pub fn new(app: &winit::platform::android::activity::AndroidApp) -> Result<Self, String> {
        use std::io::Read;
        let assets = app.asset_manager();
        let read = move || {
            let mut f = assets.open(c"view.tide").ok_or("Missing view.tide")?;
            let mut bytes = Vec::with_capacity(f.length());
            f.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            Ok(bytes)
        };
        Ok(Self {
            read: Box::new(read),
            output: app.internal_data_path().ok_or("Missing data directory")?,
            completed: None,
            ran: false,
        })
    }
    #[cfg(target_os = "ios")]
    pub fn new() -> Result<Self, String> {
        let path = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .with_file_name("view.tide");
        let read = move || std::fs::read(&path).map_err(|e| e.to_string());
        let output = PathBuf::from(std::env::var_os("HOME").ok_or("Missing application home")?)
            .join("Documents");
        Ok(Self {
            read: Box::new(read),
            output,
            completed: None,
            ran: false,
        })
    }
    pub fn measure(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        stage: impl Fn(),
    ) -> Result<bool, String> {
        if !self.ran {
            self.completed = Some(
                bench::run(device, queue, (self.read)()?, &self.output, stage)
                    .map_err(|e| e.to_string())?,
            );
            self.ran = true;
        }
        Ok(false)
    }
    pub fn renderer(_: &gpu::Device) -> Renderer {
        None
    }
    pub fn draw(&mut self, renderer: &mut Renderer, frame: Frame<'_>) -> AppResult {
        if renderer.is_none() {
            *renderer = Some(match self.completed.take() {
                Some(scene) => scene,
                None => PreparedScene::new(frame.device, frame.queue, &(self.read)()?)?,
            });
        }
        renderer.as_mut().unwrap().draw(frame)
    }
    pub fn advance(&mut self, _: f64) -> bool {
        false
    }
    pub fn touch(&mut self, _: winit::event::Touch) {}
    pub fn resize(&mut self, _: u32, _: u32) {}
    pub fn reset(&mut self) {}
    pub fn suspend(&mut self) {}
    pub fn resume(&mut self) {}
    pub fn focus(&mut self, _: bool) {}
    pub fn visible(&mut self, _: bool) {}
}
