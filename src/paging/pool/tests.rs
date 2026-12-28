use super::*;

const LIMITS: PageBudget = PageBudget {
    gpu_bytes: 48,
    page_bytes: 16,
    upload_bytes: 8,
};

#[test]
fn valid_limits_reserve_spare_and_bound_allocations() {
    assert_eq!(LIMITS.capacity(48), Ok(2));
    assert!(LIMITS.capacity(47).is_err());
    for limits in [
        PageBudget {
            gpu_bytes: 28,
            ..LIMITS
        },
        PageBudget {
            upload_bytes: 0,
            ..LIMITS
        },
        PageBudget {
            upload_bytes: 7,
            ..LIMITS
        },
        PageBudget {
            page_bytes: 0,
            ..LIMITS
        },
    ] {
        assert!(limits.capacity(1000).is_err());
    }
}

fn populate(view: &FloatingOrigin, stream: &mut Source, tag: u8) {
    stream.plan(view.pages().iter().map(|&k| (k, 16))).unwrap();
    while let Some(job) = stream.next_job() {
        let n = if job.key().detail == Detail::Coarse {
            4
        } else {
            16
        };
        assert!(job.complete(Ok(vec![tag; n])));
    }
}

#[test]
fn partial_upload_is_invisible_and_replacements_rotate_slots() {
    let view = FloatingOrigin::new(16., 0, 0).unwrap();
    let cell = view.center();
    let fine = view.pages()[1];
    let mut stream = Source::new(32, Vec::len);
    let mut table = Table::new(LIMITS, 48).unwrap();
    let mut gpu = [0; 48];
    let upload = |table: &mut Table, stream: &Source, gpu: &mut [u8; 48]| {
        table.upload(&view, stream, |i, d| gpu[i..i + d.len()].copy_from_slice(d))
    };
    populate(&view, &mut stream, 1);
    let initial = upload(&mut table, &stream, &mut gpu);
    assert_eq!(
        (
            initial.uploaded_bytes,
            initial.published,
            initial.partial_bytes
        ),
        (8, 1, 4)
    );
    assert_eq!(table.page(cell).unwrap().0, Detail::Coarse);
    assert_eq!(upload(&mut table, &stream, &mut gpu).partial_bytes, 12);
    assert_eq!(upload(&mut table, &stream, &mut gpu).uploaded_bytes, 4);
    let (detail, p) = table.page(cell).unwrap();
    assert_eq!(detail, Detail::Fine);
    let first = p.slot;
    assert_eq!(upload(&mut table, &stream, &mut gpu).uploaded_bytes, 0);
    for rev in [2, 3] {
        assert!(stream.reload(&fine));
        assert!(stream.next_job().unwrap().complete(Ok(vec![rev; 16])));
        let queued = upload(&mut table, &stream, &mut gpu);
        assert_eq!(queued.discarded, rev == 3);
        assert_eq!(table.page(cell).unwrap().1.slot, first);
        assert_eq!(gpu[first * 16], 1);
    }
    assert_eq!(upload(&mut table, &stream, &mut gpu).published, 1);
    let slot = table.page(cell).unwrap().1.slot;
    assert_ne!(slot, first);
    assert_eq!(&gpu[slot * 16..slot * 16 + 16], &[3; 16]);
    assert!(stream.reload(&fine));
    assert!(stream.next_job().unwrap().complete(Ok(vec![4; 15])));
    assert_eq!(upload(&mut table, &stream, &mut gpu).rejected, 1);
    assert_eq!(table.page(cell).unwrap().1.slot, slot);
}

#[test]
fn jump_discards_partial_upload_and_invalidates_outstanding_ticket() {
    let mut view = FloatingOrigin::new(16., 0, 0).unwrap();
    let home = view.center();
    let mut stream = Source::new(32, Vec::len);
    let mut table = Table::new(LIMITS, 48).unwrap();
    populate(&view, &mut stream, 1);
    let noop = |_: usize, _: &[u8]| {};
    assert_eq!(table.upload(&view, &stream, noop).partial_bytes, 4);
    view.update([-160., 0., 0.]).unwrap();
    stream.plan(view.pages().iter().map(|&k| (k, 16))).unwrap();
    let stale = stream.next_job().unwrap();
    let away = table.upload(&view, &stream, noop);
    assert_eq!(
        (away.evicted, away.uploaded_bytes, away.discarded),
        (1, 0, true)
    );
    assert!(table.page(home).is_none());
    view.update([0.; 3]).unwrap();
    populate(&view, &mut stream, 2);
    assert!(!stale.complete(Ok(vec![9; 4])));
    let back = table.upload(&view, &stream, noop);
    assert_eq!((back.uploaded_bytes, back.partial_bytes), (8, 4));
    assert_eq!(table.page(home).unwrap().0, Detail::Coarse);
}

#[test]
fn coarse_coverage_wins_when_only_two_pages_fit() {
    let view = FloatingOrigin::new(16., 1, 0).unwrap();
    let mut stream = Source::new(160, Vec::len);
    let mut table = Table::new(LIMITS, 48).unwrap();
    populate(&view, &mut stream, 1);
    let stats = table.upload(&view, &stream, |_, _| {});
    assert_eq!((stats.resident, stats.skipped), (2, 8));
    assert_eq!(table.page(view.center()).unwrap().0, Detail::Coarse);
    assert!(table.page(view.cells()[1]).is_some());
    assert!(table.page(view.cells()[2]).is_none());
}
