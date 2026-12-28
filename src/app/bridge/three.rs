//! One typed-array layout shared by the browser and native JS hosts.
use super::{App, AppResult, BatchRenderer, Frame, Mat4, Vec3};
use crate::{
    AmbientLight, Fog, PointLight, StandardMaterial, SunLight,
    driven::HostView,
    lighting::{MAX_MATERIALS, radiance},
};

impl BatchRenderer {
    /// Render a frame from packages/three/scene.js. The caller owns the scene
    /// graph and supplies a dedicated App as reusable settings storage.
    pub fn render_three(
        &mut self,
        frame: Frame<'_>,
        settings: &mut App,
        view: &[f32],
        palette: &[f32],
    ) -> AppResult {
        let host = decode(settings, view, palette)?;
        self.prepare(&frame, settings)?;
        self.renderer.set_host_view(host);
        self.renderer.draw_projected(
            frame,
            Mat4::from_cols_slice(view),
            Vec3::from_slice(&view[16..19]),
        );
        Ok(())
    }
}

// clip[16], position[3], background, ambient[2], sun[5], hemisphere[3],
// fog[3], shadow settings[4], light clip[16], orthographic view vector[3].
// Each trailing point contributes color, intensity, position[3] and range.
fn decode(app: &mut App, view: &[f32], palette: &[f32]) -> Result<HostView, String> {
    let (h, lights) = view.split_at_checked(56).ok_or("Truncated view")?;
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
    for &[rgb, intensity, x, y, z, range] in lights.as_chunks::<6>().0 {
        app.add_light(
            PointLight::new(rgb as u32, intensity)
                .at(x, y, z)
                .range(range),
        )?;
    }
    app.fog = (h[32] > 0.).then(|| Fog::new(h[30] as u32, h[31], h[32]));
    // The light camera comes from the host. Native App cascades are separate.
    app.shadows = false;
    let mut host = HostView::default();
    host.sky[..3].copy_from_slice(&radiance(h[27] as u32, h[29].max(0.))?);
    host.ground[..3].copy_from_slice(&radiance(h[28] as u32, h[29].max(0.))?);
    host.ortho[..3].copy_from_slice(&h[53..56]);
    host.sky[3] = 1.; // Host lighting and no implicit studio response.
    if h[33] > 0. && h[23] > 0. && h[36] > 0. {
        host.side = (h[33] as u32).clamp(1, 2048);
        host.shadow = Mat4::from_cols_slice(&h[37..53]);
        host.ortho[3] = h[34]; // shadow bias
        host.ground[3] = h[35]; // normal bias
        host.sky[3] += h[36].min(1.);
    }
    app.materials.clear();
    for (i, &[r, g, b, flags, metal, rough, emission, intensity]) in
        palette.as_chunks::<8>().0.iter().enumerate()
    {
        if !(0.0..=15.0).contains(&flags) || flags.fract() != 0. {
            return Err("Invalid material flags".into());
        }
        let flags = flags as u32;
        if flags & 4 != 0 {
            host.casters[i / 32] |= 1 << (i % 32);
        }
        if flags & 8 != 0 {
            host.receivers[i / 32] |= 1 << (i % 32);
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
    fn hemisphere_and_shadow_flags_preserve_physical_materials() {
        let mut app = App::new();
        let mut view = [0.; 62];
        view[22..30].copy_from_slice(&[0xffffff as f32, 3., 0., 1., 0., 0xff0000 as f32, 255., 2.]);
        view[33..37].copy_from_slice(&[4096., -0.001, 0.01, 0.6]);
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
        for flags in [-1., 0.5, 16.] {
            row[3] = flags;
            assert!(decode(&mut app, &view, &row).is_err());
        }
    }
}
