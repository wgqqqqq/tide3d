//! CPU-side lighting tables shared by QuickJS and Wasm. The renderer and
//! frame recorder always see the complete table, never the patch stream.
use tide3d::lighting::MAX_MATERIALS;

/// Apply sorted (slot, eight floats) records to a regular or offscreen palette.
pub fn apply(palette: &mut Vec<f32>, count: f64, edits: &[f32]) -> Result<(), &'static str> {
    let len = count as usize;
    let (rows, tail) = edits.as_chunks::<9>();
    if len > MAX_MATERIALS || count != len as f64 || !tail.is_empty() || rows.len() > len {
        return Err("Invalid material packet");
    }
    // Validate first, including every new slot. Neither a malformed tail nor
    // an incomplete expansion can leave a later frame with a partial palette.
    let mut existing = palette.len() / 8;
    let mut next = 0;
    for row in rows {
        let i = row[0] as usize;
        if row[0] != i as f32 || i < next || i >= len || i > existing {
            return Err("Invalid material edit slot");
        }
        if !row[1..].iter().all(|n| n.is_finite()) {
            return Err("Invalid material values");
        }
        next = i + 1;
        existing = existing.max(next);
    }
    if len > existing {
        return Err("Missing material row");
    }
    palette.resize(8 * len, 0.);
    for row in rows {
        let start = row[0] as usize * 8;
        palette[start..start + 8].copy_from_slice(&row[1..]);
    }
    Ok(())
}

/// Last successfully submitted offscreen table, independent of the canvas.
/// A single entry bounds storage, including when a game cycles through targets.
#[derive(Default)]
pub struct CameraPalette {
    rows: Vec<f32>,
    target: Option<u32>,
    revision: u64,
}

impl CameraPalette {
    pub fn release(&mut self, id: u32) {
        if self.target == Some(id) {
            self.target = None;
        }
    }

    /// A zero base replaces all rows. A stale base returns zero without
    /// drawing, allowing a full retry in the same frame. Never publish edits
    /// if validation or the draw failed, even when the rows were changed.
    pub fn submit(
        &mut self,
        id: u32,
        base: f64,
        count: f64,
        data: &[f32],
        draw: impl FnOnce(&[f32]) -> Result<(), String>,
    ) -> Result<f64, String> {
        if base != 0. && (self.target != Some(id) || base != self.revision as f64) {
            return Ok(0.);
        }
        self.target = None;
        if base == 0. {
            if count > MAX_MATERIALS as f64
                || count != (data.len() / 8) as f64
                || !data.len().is_multiple_of(8)
                || !data.iter().all(|v| v.is_finite())
            {
                return Err("Invalid camera material table".into());
            }
            self.rows.clear();
            self.rows.extend_from_slice(data);
        } else {
            apply(&mut self.rows, count, data)?;
        }
        draw(&self.rows)?;
        self.revision += 1;
        self.target = Some(id);
        Ok(self.revision as f64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sparse_replacements_growth_and_truncation() {
        let mut palette = vec![1.; 24];
        let mut edits = [2.; 18];
        edits[0] = 1.;
        edits[9] = 3.;
        apply(&mut palette, 4., &edits).unwrap();
        assert_eq!(palette, [[1.; 8], [2.; 8], [1.; 8], [2.; 8]].concat());
        apply(&mut palette, 2., &[]).unwrap();
        assert_eq!(palette, [[1.; 8], [2.; 8]].concat());
        apply(&mut palette, 0., &[]).unwrap();
        assert!(palette.is_empty());
    }

    #[test]
    fn reject_missing_reordered_and_invalid_edits_before_commit() {
        let original = vec![3.; 16];
        let mut palette = original.clone();
        let mut malformed = vec![2.; 18];
        malformed[0] = 0.;
        for (n, packet) in [
            (3., &[][..]),
            (3., &malformed[..8]),
            (3., &malformed[..9]),
            (4., &malformed[..]),
            (2., &malformed[..]),
            (2., &[0.; 18]),
            (2., &[0.5; 9]),
            (2., &[-1.; 9]),
            (f64::NAN, &[]),
            (0.5, &[]),
            (256., &[]),
        ] {
            assert!(apply(&mut palette, n, packet).is_err());
            assert_eq!(palette, original);
        }
        malformed[0] = 1.;
        malformed[9] = 0.;
        assert!(apply(&mut palette, 2., &malformed).is_err());
        malformed[9] = 2.;
        malformed[17] = f32::NAN;
        assert!(apply(&mut palette, 3., &malformed).is_err());
        assert_eq!(palette, original);
    }

    #[test]
    fn camera_slots_require_the_last_successful_target_and_revision() {
        let mut table = CameraPalette::default();
        let start = table.submit(1, 0., 2., &[1.; 16], |_| Ok(())).unwrap();
        let next = table
            .submit(
                1,
                start,
                2.,
                &[1., 2., 2., 2., 2., 2., 2., 2., 2.],
                |rows| {
                    assert_eq!(rows, [[1.; 8], [2.; 8]].concat());
                    Ok(())
                },
            )
            .unwrap();
        assert_ne!(start, next);
        for (id, base) in [(1, start), (2, next)] {
            assert_eq!(table.submit(id, base, 2., &[], |_| panic!()).unwrap(), 0.);
        }
        table.release(2);
        let last = table
            .submit(1, next, 1., &[], |rows| {
                assert_eq!(rows, [1.; 8]);
                Ok(())
            })
            .unwrap();
        table.release(1);
        assert_eq!(table.submit(1, last, 1., &[], |_| panic!()).unwrap(), 0.);
        let fresh = table
            .submit(1, 0., 0., &[], |rows| {
                assert!(rows.is_empty());
                Ok(())
            })
            .unwrap();
        assert_ne!(fresh, last);
    }

    #[test]
    fn camera_failure_after_applying_edits_requires_a_full_replacement() {
        let mut table = CameraPalette::default();
        for (count, data) in [
            (1., &[1.; 7][..]),
            (1., &[1.; 9]),
            (1., &[f32::NAN; 8]),
            (0.5, &[]),
        ] {
            assert!(table.submit(1, 0., count, data, |_| panic!()).is_err());
        }
        let first = table.submit(1, 0., 1., &[1.; 8], |_| Ok(())).unwrap();
        assert!(
            table
                .submit(1, first, 1., &[0.; 9], |_| Err("draw rejected".into()))
                .is_err()
        );
        assert_eq!(table.submit(1, first, 1., &[], |_| panic!()).unwrap(), 0.);
        let retry = table
            .submit(1, 0., 1., &[2.; 8], |rows| {
                assert_eq!(rows, [2.; 8]);
                Ok(())
            })
            .unwrap();
        assert!(table.submit(1, retry, 2., &[], |_| panic!()).is_err());
        assert_eq!(table.submit(1, retry, 1., &[], |_| panic!()).unwrap(), 0.);
    }
}
