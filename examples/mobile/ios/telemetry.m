// Called between benchmark passes, with all counters initialized to zero.
#import <Foundation/Foundation.h>
#import <mach/mach.h>

int32_t tide3d_ios_sample(uint64_t *rss, uint64_t *peak, uint64_t *footprint) {
    task_vm_info_data_t vm = {0};
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&vm, &count) == KERN_SUCCESS &&
        count >= TASK_VM_INFO_REV1_COUNT) {
        *rss = vm.resident_size / 1024;
        *peak = vm.resident_size_peak / 1024;
        *footprint = vm.phys_footprint / 1024;
    }
    @autoreleasepool {
        return (int32_t)NSProcessInfo.processInfo.thermalState;
    }
}
