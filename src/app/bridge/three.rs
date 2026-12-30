//! One typed-array layout shared by the browser and native JS hosts.
use super::{App, AppResult, BatchRenderer, Frame, Mat4, Vec3};
use crate::{
    AmbientLight, Fog, PointLight, SpotLight, StandardMaterial, SunLight,
    driven::HostView,
    lighting::{MAX_MATERIALS, radiance},
};

impl BatchRenderer {
    /// Check a frozen view with the live decoder before uploading any meshes.
    pub fn validate_three_view(view: &[f32], palette: &[f32]) -> AppResult {
        decode(&mut App::new(), view, palette).map(|_| ())
    }

    /// Render a frame from packages/three/scene.js. The caller owns the scene
    /// graph and supplies a dedicated App as reusable settings storage.
    /// Native diagnostics may set TIDE_RENDER_MODE=direct|gpu|auto before
    /// creating the renderer. Inspect frame_graph().path for actual execution.
    pub fn render_three(
        &mut self,
        frame: Frame<'_>,
        settings: &mut App,
        view: &[f32],
        palette: &[f32],
    ) -> AppResult {
        self.render_three_with_layer(frame, settings, view, palette, None)
    }

    /// Inject host-defined mesh draws into the same projected color/depth pass.
    pub fn render_three_with_layer(
        &mut self,
        frame: Frame<'_>,
        settings: &mut App,
        view: &[f32],
        palette: &[f32],
        layer: Option<&crate::driven::ColorLayer<'_>>,
    ) -> AppResult {
        let host = decode(settings, view, palette)?;
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(mode) = self.three_mode {
            settings.set_render_mode(mode);
        }
        self.prepare(&frame, settings)?;
        self.renderer.set_host_view(host)?;
        self.poses.encode(frame.encoder);
        self.shades.encode(frame.encoder);
        self.renderer.draw_projected_with(
            frame,
            Mat4::from_cols_slice(view),
            Vec3::from_slice(&view[16..19]),
            layer,
        );
        Ok(())
    }
}

// Above the RGB24 range and exactly representable in f32. A shadow
// record always starts on a six-word boundary after all local lights.
const SHADOW_TAG: f32 = 16_777_216.;
const LINEAR_SKY_TAG: f32 = 16_777_218.;

fn view_projections(app: &App, host: &mut HostView, mut rows: &[f32]) -> Result<(), String> {
    while !rows.is_empty() {
        if let [LINEAR_SKY_TAG, intensity, flip, 0., 0., 0.] = rows {
            if *intensity < 0. || flip.abs() != 1. {
                return Err("Invalid linear sky settings".into());
            }
            host.projector[2] = *flip;
            host.projector[3] = *intensity;
            return Ok(());
        }
        let [
            SHADOW_TAG,
            slot,
            faces,
            side,
            bias,
            normal,
            intensity,
            radius,
            rest @ ..,
        ] = rows
        else {
            return Err("Invalid shadow record".into());
        };
        if slot.fract() != 0. || !(0. ..=app.lighting.local_count() as f32).contains(slot) {
            return Err("Invalid shadow light slot".into());
        }
        let slot = *slot as usize;
        let params = [*bias, *normal, *intensity, *radius];
        let point = slot
            .checked_sub(1)
            .and_then(|i| app.lighting.points.get(i))
            .filter(|p| !p.constant);
        if let Some(light) = point {
            let [near, far, 0., 0., tail @ ..] = rest else {
                return Err("Truncated point shadow".into());
            };
            if *faces != 6. || *near <= 0. || near >= far {
                return Err("Invalid point shadow faces or near/far".into());
            }
            // Camera order matches cube_face() in shading.wgsl. Use an
            // independent 90-degree projection per axis, never a radial
            // depth comparison against perspective shadow maps.
            let projection = Mat4::perspective_rh(std::f32::consts::FRAC_PI_2, 1., *near, *far);
            let clips = [Vec3::X, -Vec3::X, Vec3::Y, -Vec3::Y, Vec3::Z, -Vec3::Z].map(|axis| {
                let up = if axis.y == 0. { Vec3::Y } else { Vec3::Z };
                projection * Mat4::look_to_rh(light.position, axis, up)
            });
            host.add_shadow(slot, *side, params, &clips)?;
            rows = tail;
        } else {
            if *faces != 1. {
                return Err("Expected one directional or spot shadow face".into());
            }
            let (matrix, tail) = rest
                .split_at_checked(16)
                .ok_or("Truncated light projection")?;
            host.add_shadow(slot, *side, params, &[Mat4::from_cols_slice(matrix)])?;
            rows = tail;
        }
    }
    Ok(())
}

// clip[16], position[3], background, ambient[2], sun[5], hemisphere[3],
// fog[3], shadow settings[4], light clip[16], orthographic view vector[3].
// Point: color, intensity, position[3], range. Spot: -(color+1) in place of
// color, followed by a second row of target[3], angle, penumbra and decay.
fn decode(app: &mut App, view: &[f32], palette: &[f32]) -> Result<HostView, String> {
    let (h, lights) = view.split_at_checked(56).ok_or("Truncated view")?;
    // The camera/light packet (with or without exposure) has even length.
    // Transparent draws add four words each, then the negative row count.
    let (lights, order) = if !lights.len().is_multiple_of(2) {
        let (&tag, data) = lights.split_last().unwrap();
        if tag.fract() != 0. || tag >= 0. || -tag > (data.len() / 4) as f32 {
            return Err("Invalid transparent draw count".into());
        }
        data.split_at(data.len() - (-tag as usize) * 4)
    } else {
        (lights, &[][..])
    };
    // Optional two-word trailer after complete local light records. Previous
    // views remain valid, including those with two-word suffixes inside lights.
    let (lights, exposure, neutral, linear_target) = match lights {
        // A sampled camera pass stores linear radiance. The final canvas
        // shader owns the display transfer, even for an ordinary RGBA8 target.
        [points @ .., -4., 0.] if points.len().is_multiple_of(6) => (points, None, false, true),
        [points @ .., mode, exposure]
            if matches!(*mode, -2. | -3.) && points.len().is_multiple_of(6) && *exposure >= 0. =>
        {
            (points, Some(*exposure), *mode == -3., false)
        }
        _ => (lights, None, false, false),
    };
    if !view.iter().chain(palette).all(|v| v.is_finite())
        || !lights.len().is_multiple_of(6)
        || !palette.len().is_multiple_of(8)
        || palette.len() > MAX_MATERIALS * 8
    {
        return Err("Invalid view or material data".into());
    }
    app.background = h[19] as u32;
    app.lighting.ambient = AmbientLight::new(h[20] as u32, h[21]);
    app.lighting.sun = SunLight::new(h[22] as u32, h[23]).from(h[24], h[25], h[26]);
    app.lighting.points.clear();
    app.lighting.spots.clear();
    let mut rows = lights.as_chunks::<6>().0.iter();
    let mut extra = &[][..];
    while let Some(&[rgb, intensity, x, y, z, range]) = rows.next() {
        if matches!(rgb, SHADOW_TAG | LINEAR_SKY_TAG) {
            extra = &lights[lights.len() - (rows.len() + 1) * 6..];
            break;
        }
        if rgb.fract() != 0. || !(-16_777_216. ..=16_777_215.).contains(&rgb) {
            return Err("Invalid local light color or tag".into());
        }
        if rgb < 0. {
            let &[tx, ty, tz, angle, penumbra, decay] = rows.next().ok_or("Truncated SpotLight")?;
            app.add_light(
                SpotLight::new((-rgb - 1.) as u32, intensity)
                    .at(x, y, z)
                    .range(range)
                    .target(tx, ty, tz)
                    .cone(angle, penumbra)
                    .decay(decay),
            )?;
        } else if range == -2. {
            // Keep the eight-slot light layout. Approximate secondary suns
            // with an unattenuated source far beyond ordinary scene bounds.
            let direction = Vec3::new(x, y, z)
                .try_normalize()
                .ok_or("Invalid additional directional light")?;
            let mut light = PointLight::new(rgb as u32, intensity);
            light.constant = true;
            light.position = direction * 1e12;
            app.add_light(light)?;
        } else {
            app.add_light(
                PointLight::new(rgb as u32, intensity)
                    .at(x, y, z)
                    .range(range),
            )?;
        }
    }
    app.fog = (h[32] > 0.).then(|| Fog::new(h[30] as u32, h[31], h[32]));
    // The light camera comes from the host. Native App cascades are separate.
    app.shadows = false;
    let mut host = HostView {
        less_equal_depth: true,
        exposure,
        neutral,
        linear_target,
        ..Default::default()
    };
    for &[batch, group, object, id] in order.as_chunks::<4>().0 {
        if !(1. ..=16_777_216.).contains(&batch)
            || batch.fract() != 0.
            || id < 0.
            || id.fract() != 0.
            || host
                .transparent_order
                .insert(batch as u32, [group, object, id])
                .is_some()
        {
            return Err("Invalid or duplicate transparent batch".into());
        }
    }
    // h[32] holds the linear far plane, zero for no fog or -1 for FogExp2.
    if h[32] == -1. && h[31] >= 0. {
        host.fog_exp2[..3].copy_from_slice(&radiance(h[30] as u32, 1.)?);
        host.fog_exp2[3] = h[31];
    } else if h[32] < 0. {
        return Err("Invalid fog mode or negative FogExp2 density".into());
    }
    host.sky[..3].copy_from_slice(&radiance(h[27] as u32, h[29].max(0.))?);
    host.ground[..3].copy_from_slice(&radiance(h[28] as u32, h[29].max(0.))?);
    host.ortho[..3].copy_from_slice(&h[53..56]);
    host.sky[3] = 1.; // Host lighting and no implicit studio response.
    // A negative size reuses the shadow camera for the first spot.
    // Bits 12..13 describe the optional projected image and its Y convention.
    let mut side = h[33] as u32;
    if h[33] < 0. {
        let code = (-h[33]) as u32;
        side = code % 4096;
        let mode = code / 4096;
        if h[33].fract() != 0. || app.lighting.spots.is_empty() || mode > 2 || side > 2048 {
            return Err("Invalid spotlight projection".into());
        }
        host.projector = [(app.lighting.points.len() + 1) as f32, mode as f32, 0., 0.];
        host.shadow = Mat4::from_cols_slice(&h[37..53]);
    }
    if h[33].fract() != 0. || side > 2048 {
        return Err("Expected square shadow map up to 2048 pixels per side".into());
    }
    if side > 0 && (h[33] < 0. || h[23] > 0.) && h[36] > 0. {
        host.shadow = Mat4::from_cols_slice(&h[37..53]);
        host.add_shadow(
            host.projector[0] as usize,
            side as f32,
            [h[34], h[35], h[36], 1.],
            &[host.shadow],
        )?;
    }
    view_projections(app, &mut host, extra)?;
    app.materials.clear();
    for (i, &[r, g, b, flags, metal, rough, emission, intensity]) in
        palette.as_chunks::<8>().0.iter().enumerate()
    {
        if !(0.0..=16_777_215.0).contains(&flags) || flags.fract() != 0. {
            return Err("Invalid material flags".into());
        }
        // Lower 24 bits are exact integers in f32 (shader/shadow bits,
        // transparent, !depthWrite, !depthTest, inverse opacity, alphaTest).
        // Keep metallic in 0..=1 and use multiples of 2 for material switches.
        let flags = flags as u32;
        let switches = (metal * 0.5).floor();
        let metal = metal - switches * 2.;
        if !(0.0..=1023.0).contains(&switches)
            || (switches as u32 & 128 != 0 && exposure.is_none())
            || metal > 1.
        {
            return Err("Invalid metallic factor or material switches".into());
        }
        // +256 opts out of active tone mapping. +512 restores vertex gain.
        let options = switches as u32;
        // Lighting is already decoded into the palette. Reuse its second
        // bit for BackSide culling independently of the tone mapping option.
        host.options[i / 32][i % 32] = (flags & !2)
            | ((options & 512) >> 8)
            | ((options & 127) << 24)
            | ((options & 256) << 23);
        if exposure.is_some() {
            // The decoded StandardMaterial already carries the lighting model.
            // Reuse its redundant low bit in GPU options as a per-material opt-out.
            let bits = &mut host.options[i / 32][i % 32];
            *bits = (*bits & !1) | ((options >> 7) & 1);
        }
        if flags & 4 != 0 {
            host.casters[i / 32] |= 1 << (i % 32);
        }
        if flags & 8 != 0 {
            host.receivers[i / 32] |= 1 << (i % 32);
        }
        if flags & 16 != 0 {
            host.vertex_colors[i / 32] |= 1 << (i % 32);
        }
        let m = StandardMaterial::new()
            .linear_color([r, g, b])
            .roughness(rough)
            .metallic(metal)
            .emissive(emission as u32, intensity);
        app.materials.push(match flags & 3 {
            0 => m.unlit(),
            1 => m.lambert(),
            2 => m.toon(),
            _ => m,
        });
    }
    Ok(host)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transparent_order_follows_exposure_and_resets_without_changing_lights() {
        let mut app = App::new();
        let mut view = vec![0.; 56];
        view.extend([255., 2., 1., 2., 3., 7., -2., 1.05]);
        view.extend([1., 4., -2., 5., 10., 0., 100., 8., -2.]);
        let host = decode(&mut app, &view, &[]).unwrap();
        assert_eq!(host.transparent_order[&1], [4., -2., 5.]);
        assert_eq!(host.transparent_order[&10], [0., 100., 8.]);
        assert_eq!(host.exposure, Some(1.05));
        assert_eq!(app.lighting.points.len(), 1);
        let reset = decode(&mut app, &view[..64], &[]).unwrap();
        assert!(reset.transparent_order.is_empty());
        view[68] = 1.;
        assert!(decode(&mut app, &view, &[]).is_err());
        for invalid in [0., -1.5, -9., f32::NEG_INFINITY, f32::NAN] {
            *view.last_mut().unwrap() = invalid;
            assert!(decode(&mut app, &view, &[]).is_err());
        }
    }

    #[test]
    fn mixed_shadows_preserve_slots_and_reject_malformed_or_excess_layers() {
        let mut app = App::new();
        let mut view = vec![0.; 56];
        view[23] = 2.;
        view[33] = 512.;
        view[36] = 1.;
        view[37..53].copy_from_slice(&Mat4::IDENTITY.to_cols_array());
        // Place the spot before the point in the input. In the light
        // uniform the point is always packed first.
        view.extend([-2., 1., 2., 2., 2., 15., 0., 0., 0., 0.5, 0.2, 2.]);
        view.extend([255., 1., 1., 2., 3., 10.]);
        view.extend([SHADOW_TAG, 2., 1., 256., 0., 0., 0.75, 3.]);
        view.extend(Mat4::IDENTITY.to_cols_array());
        let point = [
            SHADOW_TAG, 1., 6., 128., -0.01, 0., 1., 2., 0.5, 10., 0., 0.,
        ];
        let start = view.len();
        view.extend(point);
        let host = decode(&mut app, &view, &[]).unwrap();
        assert_eq!(host.layers.len(), 8);
        assert_eq!(host.side, 512);
        assert_eq!(host.shadow_params[1][0], [3., 128., -0.01, 0.]);
        assert_eq!(host.shadow_params[2][1], [0.75, 3., 1., 0.]);
        for (i, axis) in [Vec3::X, -Vec3::X, Vec3::Y, -Vec3::Y, Vec3::Z, -Vec3::Z]
            .iter()
            .enumerate()
        {
            let q = host.layers[i + 2]
                .0
                .project_point3(Vec3::new(1., 2., 3.) + *axis);
            assert!(q.x.abs() < 1e-6 && q.y.abs() < 1e-6 && (0. ..1.).contains(&q.z));
        }
        for (offset, invalid) in [(1, 3.), (1, 1.5), (2, 1.), (3, 4096.), (8, 10.)] {
            view[start + offset] = invalid;
            assert!(decode(&mut app, &view, &[]).is_err());
            view[start + offset] = point[offset];
        }
        assert!(decode(&mut app, &view[..start + 6], &[]).is_err());
        view.extend(point);
        assert!(
            decode(&mut app, &view, &[])
                .err()
                .unwrap()
                .contains("12 shadow layers")
        );
    }

    #[test]
    fn secondary_sun_has_a_constant_unshadowed_direction() {
        let mut app = App::new();
        let mut view = vec![0.; 56];
        view.extend([0xffd5d5 as f32, 4.5, 0., 0., -1., -2., -2., 1.25]);
        let host = decode(&mut app, &view, &[]).unwrap();
        assert_eq!(host.exposure, Some(1.25));
        let light = app.lighting.points[0];
        assert!(light.constant);
        assert_eq!(light.intensity, 4.5);
        assert_eq!(light.color, 0xffd5d5);
        assert!(light.position.z < -1e9);
        view[60] = 0.;
        assert!(decode(&mut app, &view, &[]).is_err());
    }

    #[test]
    fn spot_and_point_rows_preserve_exposure_and_reset() {
        let mut app = App::new();
        let mut view = vec![0.; 56];
        view.extend([
            -16_777_216.,
            3.,
            3.,
            7.,
            11.,
            19.,
            -1.,
            1.,
            5.,
            0.75,
            0.25,
            1.,
            0xff0000 as f32,
            2.,
            0.,
            0.,
            0.,
            18.,
            -2.,
            1.25,
        ]);
        let host = decode(&mut app, &view, &[]).unwrap();
        assert_eq!(host.exposure, Some(1.25));
        assert_eq!(
            app.lighting.points,
            [PointLight::new(0xff0000, 2.).range(18.)]
        );
        assert_eq!(
            app.lighting.spots,
            [SpotLight::new(0xffffff, 3.)
                .at(3., 7., 11.)
                .target(-1., 1., 5.)
                .range(19.)
                .cone(0.75, 0.25)
                .decay(1.)]
        );
        assert!(decode(&mut app, &view[..62], &[]).is_err());
        assert_eq!(decode(&mut app, &view[..56], &[]).unwrap().exposure, None);
        assert_eq!(app.lighting.local_count(), 0);
    }

    #[test]
    fn linear_target_is_one_pass_only() {
        let mut app = App::new();
        let mut view = vec![0.; 56];
        view.extend([-4., 0.]);
        let offscreen = decode(&mut app, &view, &[]).unwrap();
        assert!(offscreen.linear_target && offscreen.exposure.is_none());
        assert!(!decode(&mut app, &view[..56], &[]).unwrap().linear_target);
    }
    #[test]
    fn projected_spot_follows_points_and_resets() {
        let mut app = App::new();
        let mut view = vec![0.; 56];
        view[33] = -5120.;
        view[36] = 1.;
        view[37..53].copy_from_slice(&Mat4::IDENTITY.to_cols_array());
        assert!(decode(&mut app, &view, &[]).is_err());
        view.extend([
            -2., 1., 2., 2., 2., 15., 0., 0., 0., 0.5, 0.2, 2., 255., 1., 0., 0., 0., 15., -3.,
            1.25,
        ]);
        let host = decode(&mut app, &view, &[]).unwrap();
        assert_eq!(host.projector, [2., 1., 0., 0.]);
        assert_eq!(host.shadow, Mat4::IDENTITY);
        assert_eq!(host.side, 1024);
        assert!(host.neutral);
        assert_eq!(host.exposure, Some(1.25));
        view[33] = -12288.;
        assert!(decode(&mut app, &view, &[]).is_err());
        view[33] = 0.;
        let host = decode(&mut app, &view[..56], &[]).unwrap();
        assert!(!host.neutral);
        assert_eq!(host.projector, [0.; 4]);
    }

    #[test]
    fn tone_mapping_preserves_lights_and_resets_between_views() {
        let mut app = App::new();
        let mut view = [0.; 64];
        view[56..].copy_from_slice(&[255., 2., 1., 2., 3., 7., -2., 1.05]);
        let mut rows = [1., 0., 0., 3., 0.45, 0.3, 0., 0.].repeat(2);
        rows[12] += 256.;
        let host = decode(&mut app, &view, &rows).unwrap();
        assert!(host.less_equal_depth);
        assert_eq!(host.exposure, Some(1.05));
        assert_eq!(host.options[0][0] & 1, 0);
        assert_eq!(host.options[0][1] & 1, 1);
        assert_eq!(app.lighting.points.len(), 1);
        assert_eq!(decode(&mut app, &view[..62], &[]).unwrap().exposure, None);
        for invalid in [-1., f32::INFINITY, f32::NAN] {
            view[63] = invalid;
            assert!(decode(&mut app, &view, &rows).is_err());
        }
    }

    #[test]
    fn hemisphere_and_shadow_flags_preserve_physical_materials() {
        let mut app = App::new();
        let mut view = [0.; 62];
        view[22..30].copy_from_slice(&[0xffffff as f32, 3., 0., 1., 0., 0xff0000 as f32, 255., 2.]);
        view[33..37].copy_from_slice(&[2048., -0.001, 0.01, 0.6]);
        view[37..53].copy_from_slice(&Mat4::IDENTITY.to_cols_array());
        view[56..].copy_from_slice(&[255., 2., 1., 2., 3., 7.]);
        let mut rows = [1., 0., 0., 3., 0.45, 0.3, 0., 0.].repeat(MAX_MATERIALS);
        rows[3] += 4.;
        rows[8 * 128 + 3] += 8.;
        rows[8 * 254 + 3] += 12.;
        let host = decode(&mut app, &view, &rows).unwrap();
        assert_eq!(host.casters, [1, 0, 0, 0, 0, 0, 0, 1 << 30]);
        assert_eq!(host.receivers, [0, 0, 0, 0, 1, 0, 0, 1 << 30]);
        assert_eq!(host.side, 2048);
        assert_eq!(host.shadow, Mat4::IDENTITY);
        assert_eq!(host.sky[..3], [2., 0., 0.]);
        assert_eq!(host.ground[..3], [0., 0., 2.]);
        assert_eq!(app.lighting.points.len(), 1);
        assert_eq!(app.materials[0].metallic, 0.45);
        assert_eq!(app.materials[0].roughness, 0.3);
        assert_eq!(app.materials[0].hemisphere, None);

        let host = decode(&mut app, &[0.; 56], &[]).unwrap();
        assert_eq!(host.side, 0);
        assert_eq!(host.receivers, [0; 8]);
        assert!(app.lighting.points.is_empty());
        assert!(app.materials.is_empty());
    }

    #[test]
    fn fog_modes_replace_each_other_and_preserve_light_offsets() {
        let mut app = App::new();
        let mut view = [0.; 62];
        view[30..33].copy_from_slice(&[255., 1., 20.]);
        view[56..].copy_from_slice(&[255., 2., 1., 2., 3., 7.]);
        let host = decode(&mut app, &view, &[]).unwrap();
        assert_eq!(app.fog, Some(Fog::new(255, 1., 20.)));
        assert_eq!(host.fog_exp2, [0.; 4]);

        view[31..33].copy_from_slice(&[0.125, -1.]);
        let host = decode(&mut app, &view, &[]).unwrap();
        assert_eq!(app.fog, None);
        assert_eq!(host.fog_exp2, [0., 0., 1., 0.125]);
        assert_eq!(app.lighting.points.len(), 1);

        for invalid in [-0.01, f32::NAN, f32::INFINITY] {
            view[31] = invalid;
            assert!(decode(&mut app, &view, &[]).is_err());
        }
        view[31] = 0.;
        assert_eq!(decode(&mut app, &view, &[]).unwrap().fog_exp2[3], 0.);
        view[32] = 0.;
        assert_eq!(decode(&mut app, &view, &[]).unwrap().fog_exp2, [0.; 4]);
        assert_eq!(app.fog, None);
    }

    #[test]
    fn vertex_colors_and_shadows_are_independent_across_mask_words() {
        let mut app = App::new();
        let view = [0.; 56];
        let mut rows = [0.; 8 * 255];
        rows[3] = 4.;
        rows[8 * 128 + 3] = 16. + 8.;
        rows[8 * 254 + 3] = 16. + 3.;
        let host = decode(&mut app, &view, &rows).unwrap();
        assert_eq!(host.vertex_colors, [0, 0, 0, 0, 1, 0, 0, 1 << 30]);
        assert_eq!(host.receivers, [0, 0, 0, 0, 1, 0, 0, 0]);
        assert_eq!(host.casters, [1, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(decode(&mut app, &view, &[]).unwrap().vertex_colors, [0; 8]);
    }

    #[test]
    fn coverage_and_surface_switches_survive_float_transport() {
        let mut app = App::new();
        let view = [0.; 56];
        let mut rows = [0.; 8 * 255];
        let flags = 32 | 64 | (96 << 8) | (134 << 16);
        rows[254 * 8 + 3] = flags as f32;
        rows[254 * 8 + 4] = 2. + 4. + 128. + 0.75;
        let host = decode(&mut app, &view, &rows).unwrap();
        assert_eq!(host.options[7][30], flags | (67 << 24));
        assert_eq!(app.materials[254].metallic, 0.75);
        assert_eq!(decode(&mut app, &view, &[]).unwrap().options, [[0; 32]; 8]);
        for invalid in [-1., 1.5, 256.] {
            rows[4] = invalid;
            assert!(decode(&mut app, &view, &rows).is_err());
        }
    }

    #[test]
    fn reject_truncated_or_invalid_views_and_palettes() {
        let mut app = App::new();
        for n in [0, 33, 55, 57] {
            assert!(decode(&mut app, &vec![0.; n], &[]).is_err());
        }
        let view = [0.; 56];
        assert!(decode(&mut app, &view, &[0.; 7]).is_err());
        assert!(decode(&mut app, &view, &[0.; 8 * 256]).is_err());
        assert!(decode(&mut app, &view, &[f32::NAN; 8]).is_err());
        let mut row = [0.; 8];
        for flags in [-1., 0.5, 16_777_216.] {
            row[3] = flags;
            assert!(decode(&mut app, &view, &row).is_err());
        }
    }
}
