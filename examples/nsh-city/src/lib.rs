//! One Native Shell viewport. At most one of the two renderers is mounted.
use nsh_core::{
    element::{NativeEvent, gpu_view, web_view_html},
    prelude::*,
};
use nsh_gpu::GpuViewExt;
use serde_json::{Value, json};
use std::time::Instant;
use tide3d_js::nsh::GameView;

#[path = "../../common/telemetry.rs"]
mod telemetry;

#[native_module("tide3d/city")]
fn native(registry: &mut Registry) {
    registry.register::<App>();
}

const PAPER: u32 = 0xfff8e9;
const INK: u32 = 0x123d43;
const SEA: u32 = 0x087469;
const SUN: u32 = 0xc44c2d;
const BUNDLE: &str = include_str!("../../../target/city/native.js");
const PAGE: &str = include_str!("../../../target/city/three.html");

fn button(
    id: &str,
    label: impl Fn() -> &'static str + 'static,
    color: impl Fn() -> u32 + 'static,
    press: impl Fn() + 'static,
) -> impl IntoElement {
    view()
        .test_id(id)
        .role(AccessibilityRole::Button)
        .flex_1()
        .h_11()
        .items_center()
        .justify_center()
        .rounded(px(10.))
        .bg(move || rgb(color()))
        .active(|s| s.opacity(0.72))
        .on_press(press)
        .child(text(label).text_color(rgb(PAPER)).text_size(px(14.)))
}

#[component]
pub fn App() -> impl IntoElement {
    #[cfg(target_os = "macos")]
    {
        nsh_core::element::desktop::window()
            .id("main")
            .title("掌上城市 · Tide3D")
            .default_size(size(px(680.), px(810.)))
            .content(panel)
    }
    #[cfg(not(target_os = "macos"))]
    {
        panel()
    }
}

fn panel() -> impl IntoElement {
    let start = Instant::now();
    let trial = std::env::var("TIDE_CITY_TRIAL")
        .ok()
        .filter(|s| matches!(s.as_str(), "gpu" | "three"));
    let gpu = signal(trial.as_deref() != Some("three"));
    let replay = trial.is_some();
    let count = std::env::var("TIDE_CITY_COUNT")
        .ok()
        .and_then(|n| n.parse::<usize>().ok())
        .filter(|n| matches!(n, 100 | 10000 | 100000))
        .unwrap_or(100);
    let kernel = std::env::var_os("TIDE_CITY_KERNEL").is_some();
    let copy = std::env::var_os("TIDE_CITY_COPY").is_some();
    let live = std::env::var_os("TIDE_CITY_LIVE").is_some();
    let manual = std::env::var_os("TIDE_CITY_MANUAL").is_some();
    let serial = std::env::var_os("TIDE_CITY_SERIAL").is_some();
    let worker = std::env::var_os("TIDE_CITY_WORKER").is_some();
    let cycles = std::env::var("TIDE_CITY_CYCLES")
        .ok()
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|n| (1..=120).contains(n))
        .unwrap_or(1);
    let defaults = move || {
        json!({"closed":false,"zoom":false,"night":false,"paused":false,"reset":0,
        "trial":replay,"kernel":kernel,"cycles":cycles,"count":count,"copy":copy,"serial":serial,"live":live,"manual":manual,
        "shots":cfg!(all(target_os="ios",target_abi="sim"))})
    };
    let input = signal(defaults());
    let report = signal(Value::Null);
    let site = element_ref();
    let receive = move |mut value: Value| {
        if replay || value["error"].is_string() {
            if replay && value["capture"].is_string() {
                // Sample the UI process between phases, outside the render callback.
                // WKWebView content and GPU processes are not included.
                let mut sample = telemetry::sample();
                if let Some(map) = sample.as_object_mut() {
                    map.remove("pid");
                }
                value["hostProcess"] = sample;
            }
            value["hostMs"] = json!(start.elapsed().as_secs_f64() * 1000.);
            eprintln!("CITY {value}");
        }
        report.set(value);
    };
    let select = move |native: bool| {
        if gpu.get() != native {
            report.set(Value::Null);
            let mut next = defaults();
            next["count"] = input.get()["count"].clone();
            input.set(next);
            gpu.set(native);
        }
    };
    let action = move |key: &'static str| {
        if report.get().is_null() || replay {
            return;
        }
        let mut next = input.get();
        if matches!(key, "reset" | "count") {
            let count = next["count"].as_u64().unwrap_or(100);
            let seq = next["reset"].as_u64().unwrap_or(0) + 1;
            next = defaults();
            next["reset"] = json!(seq);
            next["count"] = json!(if key == "reset" {
                count
            } else {
                match count {
                    100 => 10000,
                    10000 => 100000,
                    _ => 100,
                }
            });
        } else {
            next[key] = json!(next[key] != true);
        }
        if !gpu.get() {
            site.inject_java_script(format!(
                "globalThis.__tideViewInput?.(JSON.stringify({next}))"
            ));
        }
        input.set(next);
    };
    let title = move || {
        let s = report.get();
        if let Some(error) = s["error"].as_str() {
            return error.to_owned();
        }
        if s.is_null() {
            return "正在加载街区…".to_owned();
        }
        if let Some(moving) = s["moving"].as_u64() {
            return format!("移动 {moving} 辆    ·    已配送 {} 单", s["delivered"]);
        }
        let jobs = s["repairs"].as_u64().unwrap_or(0);
        let task = if s["won"] == true {
            "抢修完成"
        } else if s["closed"] != true {
            "封路抢修"
        } else if jobs >= 120 {
            "可以通车"
        } else {
            "绕行配送"
        };
        format!(
            "{}   {} / 120     ·     已配送 {} 单",
            task,
            jobs.min(120),
            s["delivered"]
        )
    };
    let gpu_viewport = move || {
        gpu_view()
            .renderer(move || {
                let view = GameView::new(BUNDLE);
                let view = if worker {
                    view
                } else {
                    view.on_render_thread()
                };
                if replay && count > 100 {
                    view.profile_on_state()
                } else if replay {
                    view.profile_once()
                } else {
                    view
                }
            })
            .prop("input", move || input.get())
            .prop("paused", move || input.get()["paused"].clone())
            .on_native_event(move |e: &NativeEvent| match e.name.as_ref() {
                "state" => receive(e.data.clone()),
                "startup" => eprintln!("STARTUP {}", e.data),
                "profile" => eprintln!("PROFILE {}", e.data),
                "error" => receive(json!({"error":e.data})),
                _ => (),
            })
            .flex_1()
    };
    let web_viewport = move || {
        let html = PAGE.replacen(
            "/*initial*/",
            &format!("window.initialCity={};", input.get()),
            1,
        );
        web_view_html(html, None)
            .element_ref(&site)
            .on_message(move |msg: &str| {
                if let Ok(data) = serde_json::from_str(msg) {
                    receive(data)
                }
            })
            .flex_1()
    };
    view()
        .flex_1()
        .bg(rgb(PAPER))
        .child(view().h(move || safe_area().top))
        .child(
            view()
                .p_3()
                .gap_2()
                .child(
                    view()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .child(text("掌上城市").text_size(px(23.)).text_color(rgb(INK)))
                        .child(
                            view()
                                .test_id("scale")
                                .role(AccessibilityRole::Button)
                                .on_press(move || action("count"))
                                .px_3()
                                .h_9()
                                .justify_center()
                                .rounded(px(10.))
                                .bg(rgb(SEA))
                                .child(
                                    text(move || match input.get()["count"].as_u64() {
                                        Some(10000) => "1 万辆  ⇄",
                                        Some(100000) => "10 万辆  ⇄",
                                        _ => "100 辆  ⇄",
                                    })
                                    .text_size(px(14.))
                                    .text_color(rgb(PAPER)),
                                ),
                        ),
                )
                .child(
                    view()
                        .flex_row()
                        .gap_2()
                        .child(button(
                            "gpu",
                            || "GPUView  ·  Tide3D",
                            move || if gpu.get() { SEA } else { INK },
                            move || select(true),
                        ))
                        .child(button(
                            "web",
                            || "WebView  ·  three.js",
                            move || if gpu.get() { INK } else { SEA },
                            move || select(false),
                        )),
                ),
        )
        .child(when(move || gpu.get(), gpu_viewport).otherwise(web_viewport))
        .child(
            view()
                .p_3()
                .gap_2()
                .child(text(title).text_color(rgb(INK)).text_size(px(16.)))
                .child(
                    text(move || {
                        let s = report.get();
                        if s.is_null() {
                            return "滨海环岛   /   交通调度".to_owned();
                        }
                        format!(
                            "提交 {} 辆     等待 {}     绕行 {}     步 {}",
                            s["visible"], s["waiting"], s["rerouted"], s["tick"]
                        )
                    })
                    .text_color(rgb(SEA))
                    .text_size(px(13.)),
                )
                .child(
                    view()
                        .flex_row()
                        .gap_2()
                        .child(button(
                            "close",
                            move || {
                                if report.get()["closed"] == true {
                                    "通车"
                                } else {
                                    "封路"
                                }
                            },
                            || SUN,
                            move || action("closed"),
                        ))
                        .child(button(
                            "zoom",
                            move || {
                                if report.get()["zoom"] == true {
                                    "全城"
                                } else {
                                    "近景"
                                }
                            },
                            || INK,
                            move || action("zoom"),
                        ))
                        .child(button(
                            "night",
                            move || {
                                if report.get()["night"] == true {
                                    "白天"
                                } else {
                                    "夜景"
                                }
                            },
                            || INK,
                            move || action("night"),
                        ))
                        .child(button(
                            "pause",
                            move || {
                                if report.get()["paused"] == true {
                                    "继续"
                                } else {
                                    "暂停"
                                }
                            },
                            || INK,
                            move || action("paused"),
                        ))
                        .child(button("reset", || "重开", || SEA, move || action("reset"))),
                ),
        )
        .child(view().h(move || safe_area().bottom))
}
