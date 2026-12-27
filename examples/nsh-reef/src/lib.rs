//! Native Shell mounts the GPU view and owns its render thread.
use nsh_core::{
    JsonValue,
    element::{desktop::window, gpu_view},
    prelude::*,
};
use nsh_gpu::GpuViewExt;
use tide3d::{
    Mesh, Vec3,
    mesh::PerspectiveCamera,
    nsh::{MeshScene, MeshView},
};
use tide3d_gltf::Model;

struct Fish(Model);

impl MeshScene for Fish {
    fn meshes(&self) -> &[Mesh] {
        self.0.meshes()
    }

    fn sample(&mut self, seconds: f32) -> Result<(), String> {
        let duration = self.0.duration();
        self.0.sample(if duration > 0. {
            seconds % duration
        } else {
            0.
        })
    }

    fn camera(&self, yaw: f32, aspect: f32) -> PerspectiveCamera {
        let fov_y = 34_f32.to_radians();
        let distance = 2.15_f32.max(3.45 / aspect) / (0.5 * fov_y).tan() + 0.25;
        let (s, c) = yaw.sin_cos();
        PerspectiveCamera {
            eye: Vec3::new(s, 0.1, c) * distance,
            target: Vec3::ZERO,
            fov_y,
            near: 0.05,
            far: 150.,
        }
    }
}

#[native_module("tide3d/reef")]
fn native(registry: &mut Registry) {
    registry.register::<App>();
}

fn control(
    label: impl Fn() -> &'static str + 'static,
    press: impl Fn() + 'static,
) -> impl IntoElement {
    view()
        .flex_1()
        .h_11()
        .items_center()
        .justify_center()
        .rounded(px(12.))
        .bg(rgb(0x104060))
        .role(AccessibilityRole::Button)
        .active(|s| s.opacity(0.7))
        .on_press(press)
        .child(text(label).text_color(rgb(0xf9fbff)))
}

#[component]
pub fn App() -> impl IntoElement {
    window().id("main").title("Tide3D · Reef").content(|| {
        let paused = signal(false);
        let mounted = signal(true);
        let yaw = signal(0_f32);
        let scene = move || {
            gpu_view()
                .renderer(|| {
                    let model = Model::from_glb(include_bytes!("../../data/reef.glb"))
                        .expect("the checked-in reef fixture must load");
                    MeshView::new(Fish(model))
                })
                .prop("paused", move || JsonValue::from(paused.get()))
                .prop("yaw", move || JsonValue::from(yaw.get()))
                .flex_1()
        };

        let controls = view()
            .flex_row()
            .gap_2()
            .p_3()
            .child(control(|| "左转", move || yaw.update(|x| *x -= 0.4)))
            .child(control(
                move || if paused.get() { "继续" } else { "暂停" },
                move || paused.update(|x| *x = !*x),
            ))
            .child(control(|| "右转", move || yaw.update(|x| *x += 0.4)))
            .child(control(
                move || if mounted.get() { "卸载" } else { "挂载" },
                move || mounted.update(|x| *x = !*x),
            ));

        view()
            .flex_1()
            .bg(rgb(0x051328))
            .child(when(move || mounted.get(), scene).otherwise(|| {
                view()
                    .flex_1()
                    .items_center()
                    .justify_center()
                    .child(text("视图已卸载，点挂载重新加载模型").text_color(rgb(0xb3d8f2)))
            }))
            .child(controls)
    })
}
