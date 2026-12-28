//! Android 37.1 gfxstream can crash in vkQueueSubmit when a timeline
//! signal is accompanied by only binary waits. Waiting for zero on our own
//! timeline leaves execution unconstrained while asking wgpu to provide the
//! wait value array too. Only enabled in the emulator test build.
use ash::vk;
use tide3d::wgpu::{self as gpu, hal::api::Vulkan};

pub struct Timeline {
    handle: vk::Semaphore,
    queue: gpu::Queue,
    device: gpu::Device,
}
impl Timeline {
    pub fn new(device: &gpu::Device, queue: &gpu::Queue) -> Result<Self, String> {
        // SAFETY: The queue owns the Vulkan device. We only create our own
        // semaphore, and keep both owner handles alive until Drop.
        let hal = unsafe { queue.as_hal::<Vulkan>() }.ok_or("Expected Vulkan queue")?;
        // wgpu-hal 30 enables supported timeline semaphores on Vulkan 1.2+.
        // Reject older or partial implementations before creating one.
        // SAFETY: The borrowed HAL handle, physical device and instance all
        // belong to the same live wgpu device. Output structures are local.
        unsafe {
            let vkdev = device.as_hal::<Vulkan>().ok_or("Expected Vulkan device")?;
            let instance = vkdev.shared_instance().raw_instance();
            let physical = vkdev.raw_physical_device();
            if instance
                .get_physical_device_properties(physical)
                .api_version
                < vk::API_VERSION_1_2
            {
                return Err("The emulator workaround requires Vulkan 1.2".into());
            }
            let mut timeline = vk::PhysicalDeviceTimelineSemaphoreFeatures::default();
            let mut features = vk::PhysicalDeviceFeatures2::default().push_next(&mut timeline);
            instance.get_physical_device_features2(physical, &mut features);
            if timeline.timeline_semaphore == vk::FALSE {
                return Err("The emulator requires timeline semaphores".into());
            }
        }
        let mut ty =
            vk::SemaphoreTypeCreateInfo::default().semaphore_type(vk::SemaphoreType::TIMELINE);
        let info = vk::SemaphoreCreateInfo::default().push_next(&mut ty);
        // SAFETY: The create info and its extension live through this call.
        let handle =
            unsafe { hal.raw_device().create_semaphore(&info, None) }.map_err(|e| e.to_string())?;
        Ok(Self {
            handle,
            queue: queue.clone(),
            device: device.clone(),
        })
    }

    pub fn stage(&self) {
        // SAFETY: This is the queue used at creation, and the semaphore
        // remains alive through completion of all staged waits.
        let hal = unsafe { self.queue.as_hal::<Vulkan>() }.expect("Vulkan queue");
        hal.remove_wait_semaphore(self.handle);
        hal.add_wait_semaphore(self.handle, Some(0), vk::PipelineStageFlags::TOP_OF_PIPE);
    }
}
impl Drop for Timeline {
    fn drop(&mut self) {
        // This example has one submitter. Remove unused waits and wait for
        // submitted work before releasing the semaphore on its original device.
        let _ = self.device.poll(gpu::PollType::wait_indefinitely());
        // SAFETY: The owned queue is still live. No other owner uses handle.
        unsafe {
            if let Some(hal) = self.queue.as_hal::<Vulkan>() {
                hal.remove_wait_semaphore(self.handle);
                hal.raw_device().destroy_semaphore(self.handle, None);
            }
        }
    }
}
