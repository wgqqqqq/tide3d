// The measurement package uses this layer to observe wgpu's own drawables.
// No extra acquisition, presentation, or wait is performed.
#import <UIKit/UIKit.h>
#import <QuartzCore/CAMetalLayer.h>
#include <math.h>

@interface TideTimedLayer : CAMetalLayer
@property(nonatomic, strong) NSMutableData *stamps;
@end

@implementation TideTimedLayer
// The iPhoneSimulator SDK omits both addPresentedHandler and presentedTime.
// Still exercise the view/layer integration there without inventing timestamps.
#if !TARGET_OS_SIMULATOR
- (id<CAMetalDrawable>)nextDrawable {
    id<CAMetalDrawable> drawable = [super nextDrawable];
    NSMutableData *data = self.stamps;
    if (!drawable || !data) return drawable;

    // Index by acquisition, not callback order. A pending slot (-1) is
    // different from a skipped drawable (zero). Never retain a drawable.
    NSUInteger offset;
    @synchronized (data) {
        offset = data.length;
        int64_t pending = -1;
        [data appendBytes:&pending length:sizeof(pending)];
    }
    [drawable addPresentedHandler:^(id<MTLDrawable> frame) {
        double time = frame.presentedTime;
        int64_t us = isfinite(time) && time >= 0 ? llround(time * 1e6) : -2;
        @synchronized (data) {
            [data replaceBytesInRange:NSMakeRange(offset, sizeof(us)) withBytes:&us];
        }
    }];
    return drawable;
}
#endif
@end

@interface TideTimedView : UIView
@end

@implementation TideTimedView
+ (Class)layerClass { return [TideTimedLayer class]; }
@end

// All calls below are synchronous on the window's main thread.
void *tide3d_ios_attach_display(void *root, void **layer) {
    UIView *parent = (__bridge UIView *)root;
    TideTimedView *view = [[TideTimedView alloc] initWithFrame:parent.bounds];
    view.userInteractionEnabled = NO;
    view.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    [parent addSubview:view];
    view.contentScaleFactor = parent.contentScaleFactor;
    TideTimedLayer *surface = (TideTimedLayer *)view.layer;
    surface.stamps = [NSMutableData data];
    *layer = (__bridge void *)surface;
    return (__bridge_retained void *)view;
}

size_t tide3d_ios_read_display(void *handle, int64_t *out, size_t capacity, int32_t finish) {
    TideTimedView *view = (__bridge TideTimedView *)handle;
    TideTimedLayer *layer = (TideTimedLayer *)view.layer;
    NSMutableData *data = layer.stamps;
    if (finish) layer.stamps = nil;
    @synchronized (data) {
        size_t n = data.length / sizeof(int64_t);
        if (n == capacity) [data getBytes:out length:n * sizeof(int64_t)];
        return n;
    }
}

void tide3d_ios_detach_display(void *handle) {
    TideTimedView *view = (__bridge_transfer TideTimedView *)handle;
    [view removeFromSuperview];
}
