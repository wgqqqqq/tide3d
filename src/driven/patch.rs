//! Ordered changes to a retained external batch. Both inputs borrow storage
//! from the producer. Only the renderer owns the packed instance snapshot.
use super::{
    DrivenRenderer, Instance, Key, MIN_GAP, STRIDE, SyncStats, UploadPlan, finite_matrix, gpu,
};

impl DrivenRenderer {
    pub(crate) fn patch_external(
        &mut self,
        queue: &gpu::Queue,
        id: u32,
        count: usize,
        slot: u8,
        matrices: &[(usize, [f32; 16])],
        tints: &[(usize, [u8; 3])],
    ) -> Result<Option<SyncStats>, String> {
        let batch = self
            .batches
            .iter_mut()
            .find(|b| b.key == Key::External(id))
            .filter(|b| b.output.is_none())
            .ok_or("Missing matrix patch base")?;
        // A planar stream could still be awaiting compute expansion. Replacing
        // it needs sync_source's complete ownership and history transition.
        if batch.planar.is_some() {
            return Ok(None);
        }
        if count == 0 || batch.previous.len() != count || batch.previous[0].color[3] != slot {
            return Err("Mismatched matrix patch base".into());
        }
        let data = batch.data.as_ref().ok_or("Missing instance buffer")?;
        let Some((writes, sparse, moved)) = apply(&mut batch.previous, matrices, tints, slot)?
        else {
            return Ok(None);
        };
        if moved {
            batch.visible_for = None;
            self.grouped.dirty |= count == 1;
        }
        let mut stats = SyncStats {
            sparse,
            ..Default::default()
        };
        for span in writes.ranges() {
            stats.write(
                queue,
                &data.source,
                span.start as u64 * STRIDE,
                bytemuck::cast_slice(&batch.previous[span.clone()]),
            );
        }
        self.uploads.instances.add(stats);
        Ok(Some(stats))
    }
}

// Merge both channels directly into the last accepted records. The first pass
// validates the entire packet, so a late bad row cannot publish a prefix.
// Repeated or unsorted indices retain full-update last-write semantics.
fn apply(
    rows: &mut [Instance],
    mut matrices: &[(usize, [f32; 16])],
    mut tints: &[(usize, [u8; 3])],
    slot: u8,
) -> Result<Option<(UploadPlan, usize, bool)>, String> {
    if !matrices.is_sorted_by(|a, b| a.0 < b.0) || !tints.is_sorted_by(|a, b| a.0 < b.0) {
        return Ok(None);
    }
    if matrices.last().is_some_and(|r| r.0 >= rows.len()) {
        return Err("Invalid matrix patch offset".into());
    }
    if tints.last().is_some_and(|r| r.0 >= rows.len()) {
        return Err("Invalid tint patch offset".into());
    }
    if !matrices.iter().all(|(_, m)| finite_matrix(m)) {
        return Err("non-finite instance transform".into());
    }
    let mut plan = UploadPlan::default();
    let (mut first, mut end, mut inspected, mut moved) = (usize::MAX, 0, 0, false);
    while !matrices.is_empty() || !tints.is_empty() {
        let matrix = matrices.first().map_or(usize::MAX, |r| r.0);
        let tint = tints.first().map_or(usize::MAX, |r| r.0);
        let at = matrix.min(tint);
        let row = &mut rows[at];
        inspected += 1;
        let mut dirty = false;
        if at == matrix {
            dirty = row.matrix != matrices[0].1;
            moved |= dirty;
            row.matrix = matrices[0].1;
            matrices = &matrices[1..];
        }
        if at == tint {
            let [r, g, b] = tints[0].1;
            let color = [r, g, b, slot];
            dirty |= row.color != color;
            row.color = color;
            tints = &tints[1..];
        }
        if dirty {
            if end == 0 {
                first = at;
            } else if at - end >= MIN_GAP {
                plan.keep_gap(end..at);
            }
            end = at + 1;
        }
    }
    if end != 0 {
        plan = plan.finish(first, end);
    }
    Ok(Some((plan, inspected, moved)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::driven::MAX_WRITES;
    const ORIGINAL: Instance = Instance {
        matrix: [0.; 16],
        color: [1, 2, 3, 4],
    };

    #[test]
    fn bounded_spans_reconstruct_every_changed_record() {
        let mut rows = vec![ORIGINAL; 4096];
        let mut expected = rows.clone();
        let mut uploaded = rows.clone();
        for step in [1, 5, 9, 13, 307, 777, 4095] {
            let mut matrices = Vec::new();
            let mut tints = Vec::new();
            for at in (0..rows.len()).step_by(step) {
                if at % 2 == 0 || at % 3 == 0 {
                    expected[at].matrix[12] = (at + step) as f32;
                    matrices.push((at, expected[at].matrix));
                }
                if at % 2 != 0 || at % 3 == 0 {
                    let rgb = [step as u8, at as u8, 91];
                    expected[at].color[..3].copy_from_slice(&rgb);
                    tints.push((at, rgb));
                }
            }
            let (plan, inspected, moved) = apply(&mut rows, &matrices, &tints, 4).unwrap().unwrap();
            assert_eq!(inspected, rows.len().div_ceil(step));
            assert!(moved);
            assert!(plan.ranges().len() <= MAX_WRITES);
            assert_eq!(
                plan.ranges(),
                UploadPlan::new(&uploaded, &expected).ranges()
            );
            for span in plan.ranges() {
                uploaded[span.clone()].copy_from_slice(&rows[span.clone()]);
            }
            assert_eq!(uploaded, expected);
            let (plan, _, moved) = apply(&mut rows, &matrices, &tints, 4).unwrap().unwrap();
            assert!(!moved && plan.ranges().is_empty());
        }
        let (plan, _, moved) = apply(&mut rows, &[], &[(32, [77; 3])], 4).unwrap().unwrap();
        assert!(!moved);
        assert_eq!(plan.ranges().len(), 1);
        assert_eq!(plan.ranges()[0], 32..33);
    }

    #[test]
    fn invalid_or_unordered_patch_cannot_publish_a_prefix() {
        let mut rows = [ORIGINAL; 8];
        let first = (1, [1.; 16]);
        let tint = (0, [4; 3]);
        assert!(apply(&mut rows, &[first, (7, [f32::NAN; 16])], &[tint], 4).is_err());
        assert!(apply(&mut rows, &[first, (8, [2.; 16])], &[tint], 4).is_err());
        assert!(apply(&mut rows, &[first], &[tint, (8, [3; 3])], 4).is_err());
        assert!(
            apply(&mut rows, &[first, first], &[tint], 4)
                .unwrap()
                .is_none()
        );
        assert!(
            apply(&mut rows, &[first], &[(5, [2; 3]), tint], 4)
                .unwrap()
                .is_none()
        );
        assert_eq!(rows, [ORIGINAL; 8]);
    }
}
