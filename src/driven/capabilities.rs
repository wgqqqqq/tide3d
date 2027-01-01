//! A device only exposes the features its host requested. Keep the adapter
//! check and the device-side interpretation of those features together.
use super::gpu;
use gpu::{Backend, DownlevelFlags as Flags, Features};

/// Add these optional features to the host's DeviceDescriptor to enable
/// GPU visibility on iOS Metal and hardware BC7/ASTC compressed textures.
/// Tide3D's native and Web hosts call this automatically.
pub fn optional_features(adapter: &gpu::Adapter) -> Features {
    let compression = adapter.features()
        & (Features::TEXTURE_COMPRESSION_BC | Features::TEXTURE_COMPRESSION_ASTC);
    let platform = if cfg!(target_os = "ios") && adapter.get_info().backend == Backend::Metal {
        ios_features(
            adapter.get_downlevel_capabilities().flags,
            adapter.features(),
            cfg!(target_env = "sim"),
        )
    } else {
        Features::empty()
    };
    platform | compression
}

fn ios_features(flags: Flags, available: Features, simulator: bool) -> Features {
    if !flags.contains(Flags::COMPUTE_SHADERS | Flags::VERTEX_STORAGE) {
        return Features::empty();
    }
    // wgpu 30 Metal derives INDIRECT_FIRST_INSTANCE and INDIRECT_EXECUTION
    // from the same Metal feature set. Draws themselves use first_instance=0.
    if flags.contains(Flags::INDIRECT_EXECUTION) {
        available & Features::INDIRECT_FIRST_INSTANCE
    } else if simulator {
        // A conservative vertex-storage capability bit for device-only hosts.
        // The mask shader only reads storage in the vertex stage.
        available & Features::VERTEX_WRITABLE_STORAGE
    } else {
        Features::empty()
    }
}

pub(crate) fn indirect(device: &gpu::Device) -> bool {
    // WebGPU guarantees indirect execution. Avoid adapter_info on Wasm.
    if cfg!(target_arch = "wasm32") {
        return true;
    }
    match device.adapter_info().backend {
        Backend::Vulkan | Backend::Dx12 | Backend::BrowserWebGpu => true,
        Backend::Metal => {
            cfg!(target_os = "macos")
                || (cfg!(target_os = "ios")
                    && device
                        .features()
                        .contains(Features::INDIRECT_FIRST_INSTANCE))
        }
        _ => false,
    }
}

pub(super) fn masked(device: &gpu::Device) -> bool {
    cfg!(all(target_os = "ios", target_env = "sim"))
        && device.adapter_info().backend == Backend::Metal
        && device
            .features()
            .contains(Features::VERTEX_WRITABLE_STORAGE)
        && !indirect(device)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn metal_checks_compute_and_indirect_separately() {
        let base = Flags::COMPUTE_SHADERS | Flags::VERTEX_STORAGE;
        let full = base | Flags::INDIRECT_EXECUTION;
        let indirect = Features::INDIRECT_FIRST_INSTANCE;
        let masked = Features::VERTEX_WRITABLE_STORAGE;
        let both = masked | indirect;
        assert_eq!(ios_features(full, both, false), indirect);
        assert_eq!(ios_features(full, both, true), indirect);
        assert_eq!(ios_features(base, both, true), masked);
        assert!(ios_features(base, both, false).is_empty());
        assert!(ios_features(full, masked, false).is_empty());
        assert!(ios_features(base, indirect, true).is_empty());
        for missing in [Flags::VERTEX_STORAGE, Flags::COMPUTE_SHADERS] {
            assert!(ios_features(full - missing, both, false).is_empty());
            assert!(ios_features(base - missing, both, true).is_empty());
        }
    }
}
