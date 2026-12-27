//! Optional adapter for a static instance snapshot in a Native Shell GPU view.
use crate::{Camera, Frame, Instance, Renderer};
use nsh_gpu::{GpuContext, GpuFrame, GpuRenderer};
use std::sync::Arc;

pub struct View {
    instances: Arc<[Instance]>,
    camera: Camera,
    finish: Option<&'static str>,
    renderer: Option<Renderer>,
}
impl View {
    pub fn new(instances: Arc<[Instance]>, camera: Camera) -> Self {
        Self {
            instances,
            camera,
            finish: None,
            renderer: None,
        }
    }
    pub fn with_finish(mut self, source: &'static str) -> Self {
        self.finish = Some(source);
        self
    }
}
impl GpuRenderer for View {
    fn prepare(&mut self, cx: &GpuContext<'_>) {
        let mut renderer = match self.finish {
            Some(source) => Renderer::with_finish(cx.device(), source),
            None => Renderer::new(cx.device()),
        };
        renderer.sync(cx.device(), cx.queue(), &self.instances);
        self.renderer = Some(renderer);
    }
    fn render(&mut self, frame: &mut GpuFrame<'_>) {
        let target = frame.target().clone();
        let device = frame.device().clone();
        let queue = frame.queue().clone();
        let dst = Frame {
            device: &device,
            queue: &queue,
            target: &target,
            format: frame.format(),
            size: (frame.width(), frame.height()),
            encoder: frame.encoder(),
        };
        self.renderer
            .as_mut()
            .expect("NSH must prepare first")
            .draw(dst, &self.camera);
    }
}
