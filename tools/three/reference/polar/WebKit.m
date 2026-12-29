// Standalone macOS WebGL control. No Tide3D library or rendering callbacks.
// Usage: Player index.html [record-dir unique-test-store-uuid]
//        Player --remove-test-store unique-test-store-uuid
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface Player : NSObject <NSApplicationDelegate, WKNavigationDelegate>
@property NSWindow *window;
@property WKWebView *view;
@property NSString *record;
@end

static void fail(NSString *message) {
    fprintf(stderr, "%s\n", [message UTF8String]);
    exit(1);
}

@implementation Player
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)app { return YES; }
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    NSArray *args = NSProcessInfo.processInfo.arguments;
    if (args.count == 3 && [args[1] isEqual:@"--remove-test-store"]) {
        NSUUID *store = [[NSUUID alloc] initWithUUIDString:args[2]];
        if (!store) fail(@"Invalid test profile");
        // Initialize WebKit's main run loop even though cleanup has no view.
        [WKWebsiteDataStore nonPersistentDataStore];
        [WKWebsiteDataStore removeDataStoreForIdentifier:store completionHandler:^(NSError *error) {
            if (error) fail(error.description);
            [NSApp terminate:nil];
        }];
        return;
    }
    if (args.count != 2 && args.count != 4) fail(@"Expected index.html [directory UUID]");
    if (args.count == 4) self.record = args[2];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    if (self.record) {
        NSUUID *store = [[NSUUID alloc] initWithUUIDString:args[3]];
        if (!store) fail(@"Invalid test profile");
        config.websiteDataStore = [WKWebsiteDataStore dataStoreForIdentifier:store];
    }
    NSRect frame = NSMakeRect(0, 0, 1280, 800);
    self.window = [[NSWindow alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable|NSWindowStyleMaskResizable|NSWindowStyleMaskMiniaturizable
        backing:NSBackingStoreBuffered defer:NO];
    self.window.releasedWhenClosed = NO;
    self.window.title = @"three.js · WebKit · WebGL 2";
    self.view = [[WKWebView alloc] initWithFrame:frame configuration:config];
    self.view.navigationDelegate = self;
    self.window.contentView = self.view;
    [self.window center];
    // Keep part of both rendering surfaces visible during simultaneous play.
    if (self.record && NSProcessInfo.processInfo.environment[@"POLAR_PAIR"]) {
        NSPoint origin = self.window.frame.origin;
        origin.x -= 110;
        [self.window setFrameOrigin:origin];
    }
    [self.window makeKeyAndOrderFront:nil];
    [self.window makeFirstResponder:self.view];
    [NSApp activate];
    NSURL *url = [NSURL fileURLWithPath:args[1]];
    [self.view loadFileURL:url allowingReadAccessToURL:url.URLByDeletingLastPathComponent];
    if (self.record) {
        [self performSelector:@selector(poll) withObject:nil afterDelay:0.2];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 210*NSEC_PER_SEC), dispatch_get_main_queue(), ^{fail(@"Replay timeout");});
    }
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)nav {
    if (webView.title.length) self.window.title = [webView.title stringByAppendingString:@" · WebKit · WebGL 2"];
}
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {
    fail(error.description);
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView { fail(@"WebKit terminated"); }
- (void)finishReplay {
    // The capture page may report its renderer separately from the game state.
    [self.view evaluateJavaScript:@"JSON.stringify(window.__tideCaptureInfo?.() ?? null)"
        completionHandler:^(id result, NSError *error) {
            if (error) fail(error.description);
            fprintf(stdout, "%s\n", [result UTF8String]);
            // Let pending WebKit storage messages drain before the next process.
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{[NSApp terminate:nil];});
        }];
}
- (void)poll {
    [self.view evaluateJavaScript:@"JSON.stringify(window.__fault||window.__tideReplayProbe||null)"
        completionHandler:^(id result, NSError *error){
        if (error) fail(error.description);
        if (!result || [result isEqual:@"null"]) {
            [self performSelector:@selector(poll) withObject:nil afterDelay:0.04];
            return;
        }
        NSData *bytes = [result dataUsingEncoding:NSUTF8StringEncoding];
        NSDictionary *state = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
        if (![state isKindOfClass:NSDictionary.class]) fail(result);
        NSString *tag = state[@"capture"];
        if (![tag isKindOfClass:NSString.class] || !tag.length ||
            [tag rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyz0123456789-"].invertedSet].location != NSNotFound) fail(@"Invalid capture name");
        NSString *base = [self.record stringByAppendingPathComponent:tag];
        if (![bytes writeToFile:[base stringByAppendingString:@".json"] atomically:YES]) fail(@"Cannot record");
        WKSnapshotConfiguration *shot = [WKSnapshotConfiguration new];
        shot.snapshotWidth = @(1280.0/self.window.backingScaleFactor);
        [self.view takeSnapshotWithConfiguration:shot completionHandler:^(NSImage *image,NSError *fault){
            if (fault || !image) fail(fault.description ?: @"No frame");
            NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithData:image.TIFFRepresentation];
            NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if (![png writeToFile:[base stringByAppendingString:@".png"] atomically:YES]) fail(@"Cannot save image");
            fprintf(stderr,"Captured %s %ldx%ld\n",tag.UTF8String,(long)bitmap.pixelsWide,(long)bitmap.pixelsHigh);
            if ([state[@"done"] boolValue]) {
                [self finishReplay];
            } else {
                [self.view evaluateJavaScript:@"window.__tideReplayProbe=null" completionHandler:^(id value,NSError *err){
                    if (err) fail(err.description);
                    [self performSelector:@selector(poll) withObject:nil afterDelay:0.05];
                }];
            }
        }];
    }];
}
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        Player *app = [Player new];
        NSApp.delegate = app;
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        NSMenu *menu = [NSMenu new];
        NSMenuItem *item = [NSMenuItem new];
        NSMenu *sub = [NSMenu new];
        [sub addItemWithTitle:@"退出" action:@selector(terminate:) keyEquivalent:@"q"];
        [menu addItem:item];
        item.submenu = sub;
        NSApp.mainMenu = menu;
        [NSApp run];
    }
    return 0;
}
