#include <CoreText/CoreText.h>
#include <math.h>

// Render one bounded GamePanel label. Let Core Text select fallback glyphs,
// including CJK, without reading system font files or shipping them in a game.
unsigned tide_panel_mask(const UInt8 *bytes, size_t length, unsigned size,
                         unsigned limit, unsigned height, UInt8 *pixels) {
    CFStringRef text = CFStringCreateWithBytes(NULL, bytes, length, kCFStringEncodingUTF8, false);
    if (!text) return 0;
    CTFontRef font = CTFontCreateUIFontForLanguage(kCTFontUIFontSystem, size, NULL);
    if (!font) {
        CFRelease(text);
        return 0;
    }
    const void *keys[] = {kCTFontAttributeName};
    const void *values[] = {font};
    CFDictionaryRef attributes = CFDictionaryCreate(NULL, keys, values, 1,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFAttributedStringRef label = CFAttributedStringCreate(NULL, text, attributes);
    CTLineRef line = CTLineCreateWithAttributedString(label);
    CGFloat ascent, descent;
    double advance = CTLineGetTypographicBounds(line, &ascent, &descent, NULL);
    unsigned width = advance > 0 ? (unsigned)fmin(limit, ceil(advance)) : 0;
    if (width) {
        CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
        CGContextRef ctx = CGBitmapContextCreate(pixels, width, height, 8, width * 4, rgb,
            kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        if (ctx) {
            if (advance > width) CGContextScaleCTM(ctx, width / advance, 1);
            CGContextSetTextPosition(ctx, 0, (height - ascent + descent) * 0.5);
            CTLineDraw(line, ctx);
            CGContextRelease(ctx);
        } else {
            width = 0;
        }
        CGColorSpaceRelease(rgb);
    }
    CFRelease(line);
    CFRelease(label);
    CFRelease(attributes);
    CFRelease(font);
    CFRelease(text);
    return width;
}
