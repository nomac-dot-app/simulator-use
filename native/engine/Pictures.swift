// A screenshot's encodings: the opaque PNG of a screen and the JPEG sized to points (the screenshot op, main.swift). Kept
// apart from the engine's frameworks so its test builds with any Swift (native/engine/test/pictures/main.swift).
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/**
 * The space a Simulator's screen holds: its buffer's bytes are sRGB values (simctl's screenshot has them as they are),
 * though FBSimulatorControl's picture of it names the display's profile (Display P3).
 */
let screenColorSpace = CGColorSpace(name: CGColorSpace.sRGB)!

func isScreenColorSpace(_ space: CGColorSpace?) -> Bool {
  guard let space else { return false }
  if space.name == CGColorSpace.sRGB { return true }
  guard let icc = space.copyICCData() as Data?, let srgb = screenColorSpace.copyICCData() as Data? else { return false }
  return icc == srgb
}

/**
 * The same bytes named sRGB, never converted: a conversion from the P3 the picture names saturates every colour (an sRGB
 * orange 204,102,51 came out 219,94,31). A picture with another number of colours is left as it is.
 */
func withScreenColors(_ image: CGImage) -> CGImage {
  isScreenColorSpace(image.colorSpace) ? image : image.copy(colorSpace: screenColorSpace) ?? image
}

/** A screenshot as an opaque PNG of the screen's bytes, named sRGB: a screen has no transparency, so the file carries no alpha channel. */
func opaquePNG(_ data: Data) throws -> Data {
  guard let source = CGImageSourceCreateWithData(data as CFData, nil), let decoded = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw EngineError(message: "screenshot could not be decoded") }
  let opaque = [.none, .noneSkipFirst, .noneSkipLast].contains(decoded.alphaInfo)
  if opaque && isScreenColorSpace(decoded.colorSpace) { return data }
  let image = withScreenColors(decoded)
  var flat = image
  if !opaque {
    // Drawn in the space the image now names: the same bytes, without the alpha channel.
    guard let ctx = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: screenColorSpace, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { throw EngineError(message: "png encoder unavailable") }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    guard let made = ctx.makeImage() else { throw EngineError(message: "png encoder unavailable") }
    flat = made
  }
  let result = NSMutableData()
  guard let dest = CGImageDestinationCreateWithData(result, UTType.png.identifier as CFString, 1, nil) else { throw EngineError(message: "png encoder unavailable") }
  CGImageDestinationAddImage(dest, flat, nil)
  guard CGImageDestinationFinalize(dest) else { throw EngineError(message: "png encoding failed") }
  return result as Data
}

/** A screenshot as a JPEG of the screen's bytes, named sRGB, optionally sized to points (width, height). */
func jpeg(fromPNG data: Data, maxPoints: (Double, Double)?, quality: Double) throws -> Data {
  guard let source = CGImageSourceCreateWithData(data as CFData, nil), let decoded = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw EngineError(message: "screenshot could not be decoded") }
  let image = withScreenColors(decoded)
  var out = image
  if let (w, h) = maxPoints, w > 0, h > 0, let ctx = CGContext(data: nil, width: Int(w), height: Int(h), bitsPerComponent: 8, bytesPerRow: 0, space: screenColorSpace, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) {
    ctx.interpolationQuality = .medium
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    if let scaled = ctx.makeImage() { out = scaled }
  }
  let result = NSMutableData()
  guard let dest = CGImageDestinationCreateWithData(result, UTType.jpeg.identifier as CFString, 1, nil) else { throw EngineError(message: "jpeg encoder unavailable") }
  CGImageDestinationAddImage(dest, out, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  guard CGImageDestinationFinalize(dest) else { throw EngineError(message: "jpeg encoding failed") }
  return result as Data
}
