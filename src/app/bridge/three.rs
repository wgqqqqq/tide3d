//! One typed-array layout shared by the browser and native JS hosts.
use super::{App, AppResult, BatchRenderer, Frame, Mat4, Vec3};
use crate::{
    AmbientLight, Fog, PointLight, SpotLight, StandardMaterial, SunLight,
    driven::{CameraOutput, HostView, TransparentBatch},
    lighting::{MAX_MATERIALS, radiance},
};

impl BatchRenderer {
    /// Sample count for a host shader layer sharing this camera's attachments.
    pub fn three_view_samples(view: &[f32]) -> Result<u32, String> {
        let (_, _, mode) = view_trailers(view.get(56..).ok_or("Truncated view")?)?;
        Ok(if mode == SampleMode::Single {
            1
        } else {
            crate::driven::SAMPLES
        })
    }

    /// Compile the projected color and shadow states for a future view. Returns
    /// (new pipelines, resident pipelines). Uses the current workload to select
    /// the instance path. Does not draw, tick, allocate attachments, or update
    /// the frame graph. Transmission captures and custom layers remain lazy.
    pub fn prewarm_three(
        &mut self,
        format: crate::wgpu::TextureFormat,
        view: &[f32],
        palette: &[f32],
    ) -> Result<(usize, usize), String> {
        let mut app = App::new();
        let host = decode(&mut app, view, palette)?;
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(mode) = self.three_mode {
            app.set_render_mode(mode);
        }
        let work = self.renderer.workload();
        let available = self.renderer.indirect_available();
        let path = self.selector.clone().select(&app, available, false, work);
        let indirect = available && !work.oversized && path == super::adaptive::Selection::PerBatch;
        Ok(self.renderer.warm_host(
            format,
            &host,
            app.lighting.has_direct_lights(),
            palette.len() / 8,
            indirect,
        ))
    }

    /// Check a frozen view with the live decoder before uploading any meshes.
    pub fn validate_three_view(view: &[f32], palette: &[f32]) -> AppResult {
        decode(&mut App::new(), view, palette).map(|_| ())
    }

    /// Render a frame from packages/three/scene.js. The caller owns the scene
    /// graph and supplies a dedicated App as reusable settings storage.
    /// As in the SDK, every instance in a draw must share its pipeline state
    /// (including the material program). Per-instance color and factors may vary.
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
        let mut host = decode(settings, view, palette)?;
        // Host shader draws supply their own projection and winding.
        host.bottom_origin &= layer.is_none();
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(mode) = self.three_mode {
            settings.set_render_mode(mode);
        }
        self.prepare(&frame, settings)?;
        self.renderer.set_host_view(host);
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
const MATERIAL_TAG: f32 = 16_777_220.;
const PLANE_TAG: f32 = 16_777_222.;
const DECAY_TAG: f32 = 16_777_224.;
const HEMISPHERE_TAG: f32 = 16_777_226.;
const DYNAMIC_POINT_TAG: f32 = 16_777_228.;
const NODE_TAG: f32 = 16_777_238.;
const COVERAGE_TAG: f32 = 16_777_230.;
const ATMOSPHERE_TAG: f32 = 16_777_240.;
const SORT_DEPTH_TAG: f32 = 16_777_232.;
const DOUBLE_PASS_TAG: f32 = 16_777_242.;
const TRANSMISSION_SCALE_TAG: f32 = 16_777_234.;

fn clip_plane(
    host: &mut HostView,
    i: usize,
    row: &[f32],
    expected_slot: f32,
) -> Result<(), String> {
    let [PLANE_TAG, slot, x, y, z, w] = *row else {
        return Err("Expected a clipping plane".into());
    };
    if slot != expected_slot || Vec3::new(x, y, z).try_normalize().is_none() {
        return Err("Invalid clipping plane normal or material slot".into());
    }
    let target = host
        .clipping
        .get_mut(i)
        .ok_or("At most 32 clipping planes per view")?;
    *target = [x, y, z, w];
    Ok(())
}

fn node_instructions(
    program: &mut Vec<[f32; 4]>,
    code: &[f32],
    output: bool,
) -> Result<bool, String> {
    let mut masked = false;
    for (pc, &[op, a, b, c, d, padding]) in code.as_chunks::<6>().0.iter().enumerate() {
        let arity = match op as u32 {
            0..=6 | 35 | 48 | 50 => 0,
            7 | 18..=29 | 40..=47 | 49 | 52 | 54 | 62..=63 => 1,
            9..=17 | 30..=31 | 36..=39 | 51 | 55..=61 => 2,
            8 | 32..=34 | 53 | 64 => 3,
            _ => return Err("Unknown node instruction".into()),
        };
        let valid_operands = match op as u32 {
            0 => true,
            7 => b.fract() == 0. && (0. ..=255.).contains(&b) && c == 0.,
            40 | 49 => matches!(b, 1. | 3. | 4.) && c == 0.,
            41..=46 => b == 1. && c == 0.,
            47 => b == 3. && c == 0.,
            62 | 63 => matches!(b, 2. | 3. | 4.) && c == 0.,
            _ => [a, b, c][arity..].iter().all(|&x| x == 0.),
        };
        if op < 0.
            || (output && (40. ..=47.).contains(&op))
            || (!output && matches!(op, 48. | 49.))
            || (output && (op == 49.) != (pc + 1 == code.len() / 6))
            || !valid_operands
            || (op != 0. && d != 0.)
            || op.fract() != 0.
            || padding != 0.
            || [a, b, c][..arity]
                .iter()
                .any(|&x| x.fract() != 0. || x < 0. || x >= pc as f32)
        {
            return Err("Invalid node instruction".into());
        }
        if matches!(op, 44. | 45.) {
            masked = true;
        }
        if op == 0. {
            program.push([0.; 4]);
            program.push([a, b, c, d]);
        } else {
            program.push([op, a, b, c]);
        }
    }
    Ok(masked)
}

fn view_projections(
    app: &App,
    host: &mut HostView,
    mut rows: &[f32],
    materials: usize,
) -> Result<(), String> {
    let mut first = 0;
    while !rows.is_empty() {
        if let [
            DYNAMIC_POINT_TAG,
            rgb,
            intensity,
            range,
            decay,
            0.,
            x,
            y,
            z,
            0.,
            0.,
            0.,
            tail @ ..,
        ] = rows
        {
            if rgb.fract() != 0. || !(0. ..=16_777_215.).contains(rgb) || *range < 0. || *decay < 0.
            {
                return Err("Invalid dynamic point light".into());
            }
            let [r, g, b] = radiance(*rgb as u32, *intensity)?;
            host.add_dynamic_point([*x, *y, *z, *range], [r, g, b, *decay])?;
            rows = tail;
            continue;
        }
        if let [
            TRANSMISSION_SCALE_TAG,
            scale,
            interleave,
            0.,
            0.,
            0.,
            tail @ ..,
        ] = rows
        {
            if *scale <= 0. || *scale > 1. || host.transmission_scale.replace(*scale).is_some() {
                return Err("Invalid or duplicate transmission resolution scale".into());
            }
            // Older views use zero padding and draw all glass first.
            host.interleave_transmission = match *interleave {
                0. => false,
                1. => true,
                _ => return Err("Invalid transmission ordering".into()),
            };
            rows = tail;
            continue;
        }
        if let [DOUBLE_PASS_TAG, batch, winding, 0., 0., 0., tail @ ..] = rows {
            let Some(row) = host.transparent.get_mut(&(*batch as u32)) else {
                return Err("Unknown double-pass batch".into());
            };
            if batch.fract() != 0. || !matches!(*winding, 1. | -1.) || row.winding != 0 {
                return Err("Invalid or duplicate transparent winding".into());
            }
            row.winding = *winding as i8;
            rows = tail;
            continue;
        }
        // The JS scene projects the original bounding sphere in double
        // precision. The last three words retain the low parts of the keys
        // lost on f32 conversion. Old depth rows have zero residuals.
        if let [SORT_DEPTH_TAG, batch, depth, dz, dg, dr, tail @ ..] = rows {
            let Some(row) = host.transparent.get_mut(&(*batch as u32)) else {
                return Err("Unknown transparent batch".into());
            };
            if batch.fract() != 0.
                || row
                    .depth
                    .replace(f64::from(*depth) + f64::from(*dz))
                    .is_some()
            {
                return Err("Invalid or duplicate transparent sort depth".into());
            }
            row.order[0] += f64::from(*dg);
            row.order[1] += f64::from(*dr);
            rows = tail;
            continue;
        }
        if let [NODE_TAG, slot, count, output_count, 0., 0., tail @ ..] = rows {
            if slot.fract() != 0.
                || *slot < 0.
                || *slot as usize >= materials
                || [*count, *output_count]
                    .iter()
                    .any(|n| n.fract() != 0. || !(0. ..=48.).contains(n))
                || count + output_count == 0.
            {
                return Err("Invalid node program header".into());
            }
            let i = *slot as usize;
            let info = &mut host.material_view[i / 32][i % 32];
            if *info & 0xffff_0003 != 0 {
                return Err("Conflicting node material metadata".into());
            }
            let (code, tail) = tail
                .split_at_checked((count + output_count) as usize * 6)
                .ok_or("Truncated node program")?;
            // Only ordinary surfaces use these two bytes. Mirror and
            // refraction modes keep reflectivity and refraction ratio.
            // Each stage starts with an independent register file. With a
            // second stage, the leading row holds its relative offset/length.
            let first = host.node_program.len();
            *info |= ((first as u32) << 16) | ((*count as u32) << 24);
            if *output_count > 0. {
                *info |= 1 << 31;
                host.node_program.push([0., *output_count, 0., 0.]);
            }
            let (before, after) = code.split_at(*count as usize * 6);
            let masked = node_instructions(&mut host.node_program, before, false)?;
            if masked {
                host.node_masks[i / 32] |= 1 << (i % 32);
            }
            if !after.is_empty() {
                host.node_program[first][0] = (host.node_program.len() - first) as f32;
                node_instructions(&mut host.node_program, after, true)?;
            }
            if host.node_program.len() > 128 {
                return Err("Node programs exceed 128 vec4 rows per view".into());
            }
            rows = tail;
            continue;
        }
        if let [NODE_TAG, slot, 0., 0., source, 1., tail @ ..] = rows {
            // Share bytecode and uniforms within the view. Only alias a
            // complete, previously validated program, never a raw offset.
            if [*slot, *source]
                .iter()
                .any(|n| n.fract() != 0. || *n < 0. || *n as usize >= materials)
            {
                return Err("Invalid node program reference".into());
            }
            let (i, j) = (*slot as usize, *source as usize);
            let saved = host.material_view[j / 32][j % 32];
            let info = &mut host.material_view[i / 32][i % 32];
            if *info & 0xffff_0003 != 0 || saved & 3 != 0 || saved >> 24 == 0 {
                return Err("Conflicting node program reference".into());
            }
            *info |= saved & 0xffff_0000;
            if host.node_masks[j / 32] & (1 << (j % 32)) != 0 {
                host.node_masks[i / 32] |= 1 << (i % 32);
            }
            rows = tail;
            continue;
        }
        if let [COVERAGE_TAG, slot, flags, 0., 0., 0., tail @ ..] = rows {
            if slot.fract() != 0.
                || *slot < 0.
                || *slot as usize >= materials
                || !matches!(*flags, 1. | 2. | 3. | 4. | 5. | 6. | 7. | 8. | 9.)
                || ((*flags as u32 & 1) != 0
                    && (host.single_sample || host.output.writes_depth_alpha()))
            {
                return Err("Invalid material coverage".into());
            }
            let i = *slot as usize;
            let shift = (i % 8) * 4;
            let word = &mut host.coverage[i / 8];
            if *word & (15 << shift) != 0 {
                return Err("Duplicate material coverage".into());
            }
            *word |= (*flags as u32) << shift;
            rows = tail;
            continue;
        }
        if let [DECAY_TAG, slot, decay, 0., 0., 0., tail @ ..] = rows {
            if *decay < 0.
                || slot.fract() != 0.
                || *slot < 1.
                || *slot as usize > app.lighting.points.len()
                || app.lighting.points[*slot as usize - 1].constant
            {
                return Err("Invalid point light falloff".into());
            }
            let i = *slot as usize - 1;
            host.point_decay[i / 4][i % 4] = 1. + *decay;
            rows = tail;
            continue;
        }
        if let [
            HEMISPHERE_TAG,
            sky,
            ground,
            intensity,
            0.,
            0.,
            x,
            y,
            z,
            0.,
            0.,
            0.,
            tail @ ..,
        ] = rows
        {
            let dir = Vec3::new(*x, *y, *z)
                .try_normalize()
                .ok_or("Invalid hemisphere axis")?;
            let a = radiance(*sky as u32, *intensity)?;
            let b = radiance(*ground as u32, *intensity)?;
            // mix(ground, sky, 0.5 + 0.5 * dot(n, dir)) is affine in n.
            for (c, row) in host.hemisphere.iter_mut().enumerate() {
                let axis = dir * (0.5 * (a[c] - b[c]));
                for (v, term) in row
                    .iter_mut()
                    .zip(axis.extend(0.5 * (a[c] + b[c])).to_array())
                {
                    *v += term;
                }
            }
            rows = tail;
            continue;
        }
        if rows[0] == PLANE_TAG {
            if first != host.ortho[3] as usize {
                return Err("Global planes must precede local clipping".into());
            }
            clip_plane(host, first, &rows[..6], -1.)?;
            first += 1;
            host.ortho[3] = first as f32;
            rows = &rows[6..];
            continue;
        }
        if let [MATERIAL_TAG, slot, flags, strength, ratio, count, tail @ ..] = rows {
            if slot.fract() != 0.
                || *slot < 0.
                || *slot as usize >= materials
                || flags.fract() != 0.
                || !(0. ..=15.).contains(flags)
                || !(0. ..=1.).contains(strength)
                || !(0. ..=1.).contains(ratio)
                || count.fract() != 0.
                || !(0. ..=32.).contains(count)
            {
                return Err("Invalid surface metadata".into());
            }
            let n = *count as usize;
            let (planes, tail) = tail
                .split_at_checked(n * 6)
                .ok_or("Truncated local clipping planes")?;
            for (i, plane) in planes.as_chunks::<6>().0.iter().enumerate() {
                clip_plane(host, first + i, plane, *slot)?;
            }
            let i = *slot as usize;
            let encoded = &mut host.material_view[i / 32][i % 32];
            if *encoded != 0 {
                return Err("Repeated surface metadata".into());
            }
            // Shading and clip flags, plane count and offset, then two UNORM8 factors.
            *encoded = (*flags as u32)
                | ((n as u32) << 4)
                | ((first as u32) << 10)
                | (((strength * 255.).round() as u32) << 16)
                | (((ratio * 255.).round() as u32) << 24);
            first += n;
            rows = tail;
            continue;
        }
        if let [ATMOSPHERE_TAG, 0., rest @ ..] = rows {
            let (sky, tail) = rest.split_at_checked(28).ok_or("Truncated atmosphere")?;
            if host.atmosphere[6][1] != 0. {
                return Err("Duplicate atmosphere".into());
            }
            host.atmosphere =
                crate::Atmosphere::validate(sky.as_chunks::<4>().0.try_into().unwrap())?;
            rows = tail;
            continue;
        }
        if let [LINEAR_SKY_TAG, intensity, flip, blur, mode, 0., tail @ ..] = rows {
            if *intensity < 0.
                || flip.abs() != 1.
                || !(0. ..=1.).contains(blur)
                || !matches!(*mode, 0. | 1. | 2.)
                || (*mode == 2. && *blur != 0.)
            {
                return Err("Invalid linear sky settings".into());
            }
            // +/-1 selects panorama row order. Cubes encode Gaussian
            // width at +2 or prefiltered radiance roughness at -2.
            // A resident sharp HDR sky is already stored north-first.
            host.projector[2] = if *mode == 2. {
                0.5
            } else if *mode == 1. {
                -2. - blur
            } else if *blur > 0. {
                2. + blur
            } else {
                *flip
            };
            host.projector[3] = *intensity;
            rows = tail;
            continue;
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

#[derive(PartialEq, Eq)]
enum SampleMode {
    Single,
    Native,
    BottomOrigin,
}

fn view_trailers(lights: &[f32]) -> Result<(&[f32], &[f32], SampleMode), String> {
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
    // Frozen views predating the optional sample trailer always used 4x.
    // A light has six words. An output transform can add two more.
    let (lights, mode) = match lights {
        [records @ .., -5., 1.] if matches!(records.len() % 6, 0 | 2) => {
            (records, SampleMode::Single)
        }
        [records @ .., -5., 4.] if matches!(records.len() % 6, 0 | 2) => {
            (records, SampleMode::BottomOrigin)
        }
        _ => (lights, SampleMode::Native),
    };
    Ok((lights, order, mode))
}

// clip[16], position[3], background, ambient[2], sun[5], hemisphere[3],
// fog[3], shadow settings[4], light clip[16], orthographic view vector[3].
// Point: color, intensity, position[3], range. Spot: -(color+1) in place of
// color, followed by a second row of target[3], angle, penumbra and decay.
fn decode(app: &mut App, view: &[f32], palette: &[f32]) -> Result<HostView, String> {
    let (h, lights) = view.split_at_checked(56).ok_or("Truncated view")?;
    let (lights, order, mode) = view_trailers(lights)?;
    // Optional two-word trailer after complete local light records. Previous
    // views remain valid, including those with two-word suffixes inside lights.
    // A linear target may carry a resolved view distance in its otherwise
    // unused alpha component for a downstream depth-aware color operation.
    let (lights, exposure, tone_curve, output) = match lights {
        [points @ .., -4., layout] if points.len().is_multiple_of(6) => {
            let output = match *layout {
                0. => CameraOutput::Linear,
                1. => CameraOutput::ColorDepth,
                2. => CameraOutput::NormalMaterial,
                3. => CameraOutput::ReflectanceDepth,
                _ => return Err("Unknown camera output layout".into()),
            };
            (points, None, 0, output)
        }
        [points @ .., mode, exposure]
            if matches!(*mode, -2. | -3. | -6. | -7.)
                && points.len().is_multiple_of(6)
                && *exposure >= 0. =>
        {
            let curve = match *mode {
                -3. => 2,
                -6. => 3,
                -7. => 4,
                _ => 1,
            };
            (points, Some(*exposure), curve, CameraOutput::Display)
        }
        _ => (lights, None, 0, CameraOutput::Display),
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
        if matches!(
            rgb,
            SHADOW_TAG
                | LINEAR_SKY_TAG
                | MATERIAL_TAG
                | PLANE_TAG
                | DECAY_TAG
                | HEMISPHERE_TAG
                | DYNAMIC_POINT_TAG
                | NODE_TAG
                | COVERAGE_TAG
                | ATMOSPHERE_TAG
                | SORT_DEPTH_TAG
                | DOUBLE_PASS_TAG
                | TRANSMISSION_SCALE_TAG
        ) {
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
            // Only the host protocol reserves constant light slots for
            // directional sources. Store the axis, not a distant position.
            let direction = Vec3::new(x, y, z)
                .try_normalize()
                .ok_or("Invalid additional directional light")?;
            let mut light = PointLight::new(rgb as u32, intensity);
            light.constant = true;
            light.position = direction;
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
        depth_only_layer: app.background == 0x0100_0000,
        exposure,
        tone_curve,
        output,
        single_sample: mode == SampleMode::Single,
        bottom_origin: mode == SampleMode::BottomOrigin,
        ..Default::default()
    };
    for &[batch, group, object, id] in order.as_chunks::<4>().0 {
        if !(1. ..=16_777_216.).contains(&batch)
            || batch.fract() != 0.
            || id < 0.
            || id.fract() != 0.
            || host
                .transparent
                .insert(
                    batch as u32,
                    TransparentBatch {
                        order: [group, object, id].map(f64::from),
                        ..Default::default()
                    },
                )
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
    view_projections(app, &mut host, extra, palette.len() / 8)?;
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
        if !(0.0..=4095.0).contains(&switches)
            || switches as u32 & 1536 == 1536
            || (switches as u32 & 128 != 0 && exposure.is_none())
            || metal > 1.
        {
            return Err("Invalid metallic factor or material switches".into());
        }
        // +256 opts out of active tone mapping. +512 restores vertex gain.
        let options = switches as u32;
        // The lighting model and vertex-color mask have separate storage.
        // Reuse those bits for BackSide and FrontSide. An unmarked Rust
        // draw retains two-sided rendering, including the shadow pass.
        // Caster membership is already in host.casters. Reuse its bit
        // for per-fragment face normals on flat-shaded triangles.
        host.options[i / 32][i % 32] = (flags & !(2 | 4 | 16))
            | ((options & 2048) >> 9)
            | ((options & 512) >> 8)
            | ((options & 1024) >> 6)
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
        assert_eq!(host.transparent[&1].order, [4., -2., 5.]);
        assert_eq!(host.transparent[&10].order, [0., 100., 8.]);
        assert_eq!(host.exposure, Some(1.05));
        assert_eq!(app.lighting.points.len(), 1);
        let reset = decode(&mut app, &view[..64], &[]).unwrap();
        assert!(reset.transparent.is_empty());
        view[68] = 1.;
        assert!(decode(&mut app, &view, &[]).is_err());
        for invalid in [0., -1.5, -9., f32::NEG_INFINITY, f32::NAN] {
            *view.last_mut().unwrap() = invalid;
            assert!(decode(&mut app, &view, &[]).is_err());
        }
    }

    #[test]
    fn transparent_winding_is_per_batch_and_validated_before_submission() {
        let mut app = App::new();
        let mut view = vec![0.; 56];
        let split = [DOUBLE_PASS_TAG, 1., -1., 0., 0., 0.];
        let order = [1., 0., 0., 8., 2., 0., 0., 9., -2.];
        view.extend(split);
        view.extend(order);
        let host = decode(&mut app, &view, &[]).unwrap();
        assert_eq!(host.transparent[&1].winding, -1);
        assert_eq!(host.transparent[&2].winding, 0);
        for (offset, value) in [(57, 3.), (57, 1.5), (58, 0.), (58, 2.), (59, 1.)] {
            let mut bad = view.clone();
            bad[offset] = value;
            assert!(decode(&mut app, &bad, &[]).is_err());
        }
        view.truncate(62);
        view.extend(split);
        view.extend(order);
        assert!(decode(&mut app, &view, &[]).is_err());
    }

    #[test]
    fn transmission_view_records_are_unique_bounded_and_local_to_one_frame() {
        let mut app = App::new();
        let mut view = vec![0.; 56];
        let scale = [TRANSMISSION_SCALE_TAG, 0.5, 0., 0., 0., 0.];
        view.extend(scale);
        let depth = [SORT_DEPTH_TAG, 1., 1., -1.0e-9, 0., 1.0e-9];
        view.extend(depth);
        let order = [1., 0., 1., 9., -1.];
        view.extend(order);
        let host = decode(&mut app, &view, &[]).unwrap();
        assert!(host.transparent[&1].depth.unwrap() < 1.);
        assert!(host.transparent[&1].order[1] > 1.);
        assert_eq!(host.transmission_scale, Some(0.5));
        assert!(!host.interleave_transmission);
        view[58] = 1.;
        assert!(
            decode(&mut app, &view, &[])
                .unwrap()
                .interleave_transmission
        );
        let reset = decode(&mut app, &view[..56], &[]).unwrap();
        assert!(reset.transparent.is_empty() && reset.transmission_scale.is_none());
        assert!(!reset.interleave_transmission);
        for bad in [-1., 0.5, 2.] {
            view[58] = bad;
            assert!(decode(&mut app, &view, &[]).is_err());
        }
        view[58] = 0.;
        for bad in [0., -1., 1.01, f32::NAN] {
            view[57] = bad;
            assert!(decode(&mut app, &view, &[]).is_err());
        }
        view[57] = 0.5;
        assert!(decode(&mut app, &view[..68], &[]).is_err());
        for duplicate in [scale, depth] {
            view.truncate(68);
            view.extend(duplicate);
            view.extend(order);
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
        assert_eq!(light.position, Vec3::NEG_Z);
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
        for (tag, output, depth) in [
            (0., CameraOutput::Linear, false),
            (1., CameraOutput::ColorDepth, true),
            (2., CameraOutput::NormalMaterial, false),
            (3., CameraOutput::ReflectanceDepth, true),
        ] {
            view[57] = tag;
            let target = decode(&mut app, &view, &[]).unwrap();
            assert_eq!(target.output, output);
            assert!(target.exposure.is_none());
            assert_eq!(target.output.writes_depth_alpha(), depth);
            assert_eq!(
                decode(&mut app, &view[..56], &[]).unwrap().output,
                CameraOutput::Display
            );
        }
        for invalid in [-1., 2.5, 4., f32::NAN] {
            view[57] = invalid;
            assert!(decode(&mut app, &view, &[]).is_err());
        }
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
        assert_eq!(host.tone_curve, 2);
        assert_eq!(host.exposure, Some(1.25));
        view[33] = -12288.;
        assert!(decode(&mut app, &view, &[]).is_err());
        view[33] = 0.;
        let host = decode(&mut app, &view[..56], &[]).unwrap();
        assert_eq!(host.tone_curve, 0);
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
        for (tag, curve) in [(-2., 1), (-3., 2), (-6., 3), (-7., 4)] {
            view[62] = tag;
            let host = decode(&mut app, &view, &rows).unwrap();
            assert_eq!(host.tone_curve, curve);
            assert_eq!(host.exposure, Some(1.05));
            assert_eq!(host.options[0][1] & 1, 1);
        }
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
    fn face_selection_is_independent_of_vertex_tint_and_metallic() {
        let mut app = App::new();
        let mut rows = [0.; 24];
        rows[3] = 16.;
        rows[8 + 4] = 2048.75;
        rows[16 + 3] = 16.;
        rows[16 + 4] = 1024.25;
        let host = decode(&mut app, &[0.; 56], &rows).unwrap();
        assert_eq!(&host.options[0][..3], &[0, 16, 2]);
        assert_eq!(host.vertex_colors[0], 5);
        assert_eq!(app.materials[1].metallic, 0.75);
        assert_eq!(app.materials[2].metallic, 0.25);
        rows[4] = 3072.;
        assert!(decode(&mut app, &[0.; 56], &rows).is_err());
    }

    #[test]
    fn node_programs_validate_slots_registers_and_budget() {
        let mut app = App::new();
        let mut view = vec![0.; 56];
        let palette = [0.; 16];
        view.extend([NODE_TAG, 0., 2., 0., 0., 0.]);
        view.extend([0., 1., 0.5, 0., 1., 0.]);
        view.extend([40., 0., 4., 0., 0., 0.]);
        view.extend([NODE_TAG, 1., 1., 0., 0., 0.]);
        view.extend([2., 0., 0., 0., 0., 0.]);
        let host = decode(&mut app, &view, &palette).unwrap();
        assert_eq!(host.node_program.len(), 4);
        assert_eq!(host.node_program[1], [1., 0.5, 0., 1.]);
        assert_eq!(host.material_view[0][1], (3 << 16) | (1 << 24));
        for (word, value) in [(57, 2.), (58, 49.), (68, 50.), (69, 1.), (70, 2.), (75, 0.)] {
            let mut bad = view.clone();
            bad[word] = value;
            assert!(decode(&mut app, &bad, &palette).is_err());
        }
        assert!(decode(&mut app, &view[..80], &palette).is_err());
        let mut full = vec![0.; 56];
        for slot in [0., 1.] {
            full.extend([NODE_TAG, slot, 33., 0., 0., 0.]);
            full.extend([0.; 6 * 33]);
        }
        assert!(decode(&mut app, &full, &palette).is_err());
    }

    #[test]
    fn node_predicates_validate_reduction_widths_and_registers() {
        let mut code = vec![1., 0., 0., 0., 0., 0.];
        code.extend([58., 0., 0., 0., 0., 0.]);
        code.extend([62., 1., 2., 0., 0., 0.]);
        code.extend([63., 1., 4., 0., 0., 0.]);
        code.extend([64., 1., 2., 3., 0., 0.]);
        assert!(node_instructions(&mut vec![], &code, false).is_ok());
        for (word, value) in [(8, 1.), (14, 1.), (14, 2.5), (20, 5.), (21, 1.), (27, 4.)] {
            let mut bad = code.clone();
            bad[word] = value;
            assert!(node_instructions(&mut vec![], &bad, false).is_err());
        }
    }

    #[test]
    fn node_output_stages_isolate_registers_and_validate_shared_slots() {
        let mut app = App::new();
        let mut view = vec![0.; 56];
        let palette = [0.; 16];
        view.extend([NODE_TAG, 0., 2., 2., 0., 0.]);
        view.extend([50., 0., 0., 0., 0., 0.]);
        view.extend([44., 0., 1., 0., 0., 0.]);
        view.extend([48., 0., 0., 0., 0., 0.]);
        view.extend([49., 0., 4., 0., 0., 0.]);
        view.extend([NODE_TAG, 1., 0., 0., 0., 1.]);
        let host = decode(&mut app, &view, &palette).unwrap();
        assert_eq!(host.node_program.len(), 5);
        assert_eq!(host.node_program[0], [3., 2., 0., 0.]);
        assert_eq!(host.material_view[0][0], (1 << 31) | (2 << 24));
        assert_eq!(host.material_view[0][1], host.material_view[0][0]);
        assert_eq!(host.node_masks[0], 3);
        // Bad stage length, output read before lighting, a cross-stage read,
        // missing result, invalid source, self alias, and duplicate slot.
        for (word, value) in [
            (59, 49.),
            (62, 48.),
            (81, 1.),
            (80, 40.),
            (90, 2.),
            (90, 1.),
            (87, 0.),
        ] {
            let mut bad = view.clone();
            bad[word] = value;
            assert!(decode(&mut app, &bad, &palette).is_err(), "word {word}");
        }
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
