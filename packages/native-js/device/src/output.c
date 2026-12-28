// Called only by the effect worker. All writes have a bounded wait.
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

#ifdef __ANDROID__
#include <aaudio/AAudio.h>

void tide_pcm_close(void *stream) {
    AAudioStream_requestStop(stream);
    AAudioStream_close(stream);
}

void *tide_pcm_open(void) {
    AAudioStreamBuilder *builder = NULL;
    AAudioStream *stream = NULL;
    if (AAudio_createStreamBuilder(&builder) != AAUDIO_OK) return NULL;
    AAudioStreamBuilder_setDirection(builder, AAUDIO_DIRECTION_OUTPUT);
    AAudioStreamBuilder_setFormat(builder, AAUDIO_FORMAT_PCM_FLOAT);
    AAudioStreamBuilder_setChannelCount(builder, 2);
    AAudioStreamBuilder_setSampleRate(builder, 48000);
    aaudio_result_t result = AAudioStreamBuilder_openStream(builder, &stream);
    AAudioStreamBuilder_delete(builder);
    if (result != AAUDIO_OK) return NULL;
    if (AAudioStream_getChannelCount(stream) != 2 ||
        AAudioStream_getFormat(stream) != AAUDIO_FORMAT_PCM_FLOAT ||
        AAudioStream_getSampleRate(stream) != 48000 ||
        AAudioStream_requestStart(stream) != AAUDIO_OK) {
        tide_pcm_close(stream);
        return NULL;
    }
    return stream;
}

bool tide_pcm_write(void *stream, const float *samples, int32_t frames) {
    int32_t offset = 0;
    while (offset < frames) {
        int32_t count = AAudioStream_write(stream, samples + offset * 2,
                                          frames - offset, 100000000LL);
        if (count <= 0) return false;
        offset += count;
    }
    return true;
}
#else
#include <AudioToolbox/AudioToolbox.h>
#include <stdatomic.h>
#include <string.h>
#include <unistd.h>

enum { SLOTS = 4, BYTES = 480 * 2 * sizeof(float) };
typedef struct {
    AudioQueueRef queue;
    AudioQueueBufferRef buffers[SLOTS];
    atomic_bool busy[SLOTS];
    uint32_t next;
    bool started;
} Output;

// AudioQueue returns a slot when it has finished reading that buffer.
static void complete(void *context, AudioQueueRef queue, AudioQueueBufferRef buffer) {
    (void)queue;
    Output *out = context;
    for (int i = 0; i < SLOTS; ++i) {
        if (out->buffers[i] == buffer) atomic_store(&out->busy[i], false);
    }
}

void tide_pcm_close(void *stream) {
    Output *out = stream;
    // Immediate disposal synchronously stops the queue and its callbacks.
    if (AudioQueueDispose(out->queue, true) == noErr) free(out);
}

void *tide_pcm_open(void) {
    AudioStreamBasicDescription fmt = {
        .mSampleRate = 48000, .mFormatID = kAudioFormatLinearPCM,
        .mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
        .mFramesPerPacket = 1, .mBytesPerFrame = 8, .mBytesPerPacket = 8,
        .mChannelsPerFrame = 2, .mBitsPerChannel = 32
    };
    Output *out = calloc(1, sizeof(*out));
    if (!out) return NULL;
    if (AudioQueueNewOutput(&fmt, complete, out, NULL, NULL, 0, &out->queue) != noErr) {
        free(out);
        return NULL;
    }
    for (int i = 0; i < SLOTS; ++i) {
        atomic_init(&out->busy[i], false);
        if (AudioQueueAllocateBuffer(out->queue, BYTES, &out->buffers[i]) != noErr) {
            tide_pcm_close(out);
            return NULL;
        }
    }
    return out;
}

bool tide_pcm_write(void *stream, const float *samples, int32_t frames) {
    Output *out = stream;
    uint32_t i = out->next;
    for (int n = 0; atomic_load(&out->busy[i]); ++n) {
        if (n >= 100) return false;
        usleep(1000);
    }
    AudioQueueBufferRef buffer = out->buffers[i];
    buffer->mAudioDataByteSize = frames * 2 * sizeof(float);
    memcpy(buffer->mAudioData, samples, buffer->mAudioDataByteSize);
    atomic_store(&out->busy[i], true);
    if (AudioQueueEnqueueBuffer(out->queue, buffer, 0, NULL) != noErr) return false;
    out->next = (i + 1) % SLOTS;
    if (!out->started && out->next == 2) {
        if (AudioQueueStart(out->queue, NULL) != noErr) return false;
        out->started = true;
    }
    return true;
}
#endif
