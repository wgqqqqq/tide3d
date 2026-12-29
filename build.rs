// Integrate the split-sum GGX scale and bias at build time. The fragment
// shader uses the same 16×16 grid as three.js r188. No LUT asset, JS runtime
// or target-side initialization is required.
use std::{env, f64::consts::TAU, fs, path::Path};

fn integrate(roughness: f64, nv: f64) -> u32 {
    const SAMPLES: u32 = 4096;
    let a2 = roughness.powi(4);
    let smith = |x: f64| (x * x * (1. - a2) + a2).sqrt();
    let vx = (1. - nv * nv).sqrt();
    let (mut scale, mut bias) = (0., 0.);
    // Importance sample GGX half-vectors with a Hammersley sequence.
    for i in 0..SAMPLES {
        let xi = f64::from(i.reverse_bits()) / 4294967296.;
        let phi = TAU * f64::from(i) / f64::from(SAMPLES);
        let nh = ((1. - xi) / (1. + (a2 - 1.) * xi)).sqrt();
        let vh = nv * nh + vx * (1. - nh * nh).sqrt() * phi.cos();
        let nl = 2. * vh * nh - nv;
        if nl > 0. {
            // Height-correlated Smith visibility divided by the GGX PDF.
            let weight = 2. * nl * vh / (nh * (nl * smith(nv) + nv * smith(nl)));
            let fresnel = (1. - vh).powi(5);
            scale += weight * (1. - fresnel);
            bias += weight * fresnel;
        }
    }
    let encode = |x: f64| ((x / f64::from(SAMPLES)).clamp(0., 1.) * 65535.).round() as u32;
    encode(scale) | (encode(bias) << 16)
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let center = |i: usize| (i as f64 + 0.5) / 16.;
    let lut: [u32; 256] = std::array::from_fn(|i| integrate(center(i % 16), center(i / 16)));
    let dir = env::var_os("OUT_DIR").unwrap();
    fs::write(Path::new(&dir).join("dfg.rs"), format!("{lut:?}")).unwrap();
}
