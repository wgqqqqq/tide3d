// Development-only macOS IOReport consumer. No private API in the renderer.
// The command stream lets the harness sample immediately around a timed pass.
#include <CoreFoundation/CoreFoundation.h>
#include <stdio.h>
#include <stdint.h>
#include <string.h>
#include <time.h>

extern CFDictionaryRef IOReportCopyChannelsInGroup(CFStringRef, CFStringRef, uint64_t, uint64_t, uint64_t);
extern void *IOReportCreateSubscription(void *, CFMutableDictionaryRef, CFMutableDictionaryRef *, uint64_t, CFTypeRef);
extern CFDictionaryRef IOReportCreateSamples(void *, CFMutableDictionaryRef, CFTypeRef);
extern CFDictionaryRef IOReportCreateSamplesDelta(CFDictionaryRef, CFDictionaryRef, CFTypeRef);
extern CFStringRef IOReportChannelGetChannelName(CFDictionaryRef);
extern CFStringRef IOReportChannelGetUnitLabel(CFDictionaryRef);
extern int64_t IOReportSimpleGetIntegerValue(CFDictionaryRef, int);

int main(void) {
    CFDictionaryRef group = IOReportCopyChannelsInGroup(CFSTR("Energy Model"), NULL, 0, 0, 0);
    if (!group) return 1;
    CFMutableDictionaryRef channels = CFDictionaryCreateMutableCopy(NULL, 0, group), actual = NULL;
    void *sub = IOReportCreateSubscription(NULL, channels, &actual, 0, NULL);
    if (!sub) return 2;
    CFDictionaryRef previous = IOReportCreateSamples(sub, channels, NULL);
    uint64_t start = clock_gettime_nsec_np(CLOCK_MONOTONIC);
    if (!previous) return 3;
    puts("ready");
    fflush(stdout);
    while (getchar() != EOF) {
        CFDictionaryRef next = IOReportCreateSamples(sub, channels, NULL);
        uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC);
        if (!next) return 4;
        CFDictionaryRef delta = IOReportCreateSamplesDelta(previous, next, NULL);
        if (!delta) return 5;
        CFArrayRef rows = CFDictionaryGetValue(delta, CFSTR("IOReportChannels"));
        if (!rows) return 6;
        printf("{\"seconds\":%.9f", (now - start) / 1e9);
        for (CFIndex i=0; i<CFArrayGetCount(rows); i++) {
            CFDictionaryRef row = CFArrayGetValueAtIndex(rows, i);
            CFStringRef name = IOReportChannelGetChannelName(row);
            CFStringRef unit = IOReportChannelGetUnitLabel(row);
            char s[192]={0}, u[32]={0};
            if (!name || !unit) continue;
            CFStringGetCString(name, s, sizeof s, kCFStringEncodingUTF8);
            CFStringGetCString(unit, u, sizeof u, kCFStringEncodingUTF8);
            if (strcmp(s,"GPU Energy") && strcmp(s,"CPU Energy")) continue;
            printf(",\"%s [%s]\":%lld",s,u,(long long)IOReportSimpleGetIntegerValue(row,0));
        }
        puts("}");
        fflush(stdout);
        CFRelease(delta);
        CFRelease(previous);
        start=now;
        previous=next;
    }
}
