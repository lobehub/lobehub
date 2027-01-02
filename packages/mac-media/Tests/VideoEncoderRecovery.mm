// Hardware regression test with synthetic pixels, independent of Screen Recording permission.
// From packages/mac-media:
// clang++ -std=c++17 -fobjc-arc -ISources/MacMedia/encode Tests/VideoEncoderRecovery.mm \
//   Sources/MacMedia/encode/VideoEncoder.mm -framework VideoToolbox -framework CoreMedia \
//   -framework Foundation -framework CoreVideo -o /tmp/video-recovery && /tmp/video-recovery
#import <Foundation/Foundation.h>
#include "VideoEncoder.h"

#include <cstring>
#include <unistd.h>

using namespace lobestream;

int main() {
  @autoreleasepool {
    CVPixelBufferRef pixels = nullptr;
    NSDictionary *attrs = @{(id)kCVPixelBufferIOSurfacePropertiesKey : @{}};
    if (CVPixelBufferCreate(nullptr, 3840, 2160, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                            (__bridge CFDictionaryRef)attrs, &pixels) != kCVReturnSuccess) return 1;
    // Dense rows of small, high-contrast marks make a keyframe larger than the initial budget.
    CVPixelBufferLockBaseAddress(pixels, 0);
    auto *luma = static_cast<uint8_t *>(CVPixelBufferGetBaseAddressOfPlane(pixels, 0));
    size_t stride = CVPixelBufferGetBytesPerRowOfPlane(pixels, 0);
    for (int y = 0; y < 2160; ++y) {
      for (int x = 0; x < 3840; ++x) {
        int pattern = (x / 17 + 7 * y / 25) * 41;
        bool ink = y % 25 < 15 && x % 17 < 10 && (x / 2 + y / 4 + pattern) % 7 < 3;
        luma[y * stride + x] = ink ? 36 : 230;
      }
    }
    memset(CVPixelBufferGetBaseAddressOfPlane(pixels, 1), 128, 1080 * CVPixelBufferGetBytesPerRowOfPlane(pixels, 1));
    CVPixelBufferUnlockBaseAddress(pixels, 0);

    EncoderConfig config;
    config.codec = Codec::HEVC;
    config.bitrate = 2'000'000;
    std::atomic<bool> started{false}, recovered{false};
    VideoEncoder encoder(config, [&](EncodedFrame &&frame) {
      if (!frame.key || frame.paramSets.size() != 3 || frame.data.empty()) return;
      if (frame.captureUs == 0) started = true;
      if (frame.captureUs == 2'000'000) recovered = true;
    });
    for (int i = 0; i < 90; ++i) {
      encoder.Encode(pixels, i * 20'000);
      usleep(20'000);
    }
    // No new capture follows. A single replay of the cached picture must be decodable.
    encoder.SetBitrate(40'000'000);
    encoder.RequestRestart();
    encoder.Encode(pixels, 2'000'000);
    encoder.Close();
    CVPixelBufferRelease(pixels);
    printf("first keyframe %d, recovery keyframe %d, skips %d, errors %d\n",
           started.load(), recovered.load(), encoder.droppedFrames(), encoder.outputErrors());
    return started && recovered && encoder.outputErrors() == 0 ? 0 : 1;
  }
}
