// Called between benchmark passes, with all counters initialized to zero.
#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <mach/mach.h>
#import <sys/resource.h>

// Main-thread only, for the separate unattended measurement package.
void tide3d_ios_keep_awake(int32_t enabled) {
    UIApplication.sharedApplication.idleTimerDisabled = enabled != 0;
}

// Host process CPU only, including worker threads. WebKit subprocesses
// belong to a different accounting domain. Query between measured windows.
int32_t tide3d_ios_power(uint64_t *cpu_us) {
    struct rusage usage = {0};
    if (getrusage(RUSAGE_SELF, &usage) == 0) {
        *cpu_us = ((uint64_t)usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) * 1000000
            + usage.ru_utime.tv_usec + usage.ru_stime.tv_usec;
    }
    @autoreleasepool {
        return NSProcessInfo.processInfo.lowPowerModeEnabled ? 1 : 0;
    }
}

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
