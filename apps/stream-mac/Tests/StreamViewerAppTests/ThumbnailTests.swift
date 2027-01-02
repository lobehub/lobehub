import AppKit
import CoreVideo
import Testing
@testable import StreamViewerApp

private func buffer(width: Int, height: Int) -> CVPixelBuffer {
  var buffer: CVPixelBuffer?
  CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA,
                      [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &buffer)
  CVPixelBufferLockBaseAddress(buffer!, [])
  memset(CVPixelBufferGetBaseAddress(buffer!), 0x80, CVPixelBufferGetDataSize(buffer!))
  CVPixelBufferUnlockBaseAddress(buffer!, [])
  return buffer!
}

@Test func aThumbnailKeepsTheShapeWithinTheLongestSide() throws {
  let jpeg = try #require(Thumbnail.jpeg(from: buffer(width: 1920, height: 1080), maxSide: 640))
  let image = try #require(NSBitmapImageRep(data: jpeg))
  #expect(image.pixelsWide == 640)
  #expect(image.pixelsHigh == 360)
  #expect(jpeg.prefix(2) == Data([0xFF, 0xD8]))
}

@Test func aSmallPictureIsNotEnlarged() throws {
  let jpeg = try #require(Thumbnail.jpeg(from: buffer(width: 320, height: 200), maxSide: 640))
  #expect(NSBitmapImageRep(data: jpeg)?.pixelsWide == 320)
}
