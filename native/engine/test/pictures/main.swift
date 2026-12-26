// A screenshot's colours through the engine's encoders (Pictures.swift), checked with any Swift and no Simulator:
//   swiftc -o /tmp/pictures-test native/engine/Pictures.swift native/engine/test/pictures/main.swift && /tmp/pictures-test
// FBSimulatorControl's screenshot is a PNG whose bytes are the screen's sRGB values but whose profile names the display's
// (Display P3). simctl's screenshot of the same screen has those bytes, so the engine's must too: the opaque PNG (a file)
// and the JPEG (inline, at full size or sized to points) keep every swatch's bytes and name sRGB, never converting from P3
// (which made an sRGB orange 204,102,51 come out 219,94,31 on a NoMac phone).
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/** The engine's error (main.swift), which this test does not build. */
struct EngineError: Error { let message: String }

var failures = 0
func check(_ ok: Bool, _ what: String) { if !ok { failures += 1; print("FAIL \(what)") } }

/** The gamut probe's five swatches as the screen's bytes, and a grey. */
let swatches: [(String, [UInt8])] = [("srgb-orange", [204, 102, 51]), ("p3-orange", [255, 128, 0]), ("p3-red", [255, 0, 0]),
                                     ("p3-green", [0, 255, 0]), ("srgb-blue", [51, 153, 229]), ("grey", [128, 128, 128])]
let side = 48

/** A strip of flat swatches, side x side each, as bytes in space (with an alpha channel, opaque, when alpha). */
func strip(_ space: CGColorSpace, alpha: Bool) -> CGImage {
  let w = side * swatches.count, h = side
  let info = alpha ? CGImageAlphaInfo.premultipliedLast.rawValue : CGImageAlphaInfo.noneSkipLast.rawValue
  let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space, bitmapInfo: info)!
  let bytes = ctx.data!.assumingMemoryBound(to: UInt8.self)
  for y in 0..<h { for x in 0..<w {
    let c = swatches[x / side].1, o = y * w * 4 + x * 4
    bytes[o] = c[0]; bytes[o + 1] = c[1]; bytes[o + 2] = c[2]; bytes[o + 3] = 255
  } }
  return ctx.makeImage()!
}

func encode(_ image: CGImage, _ type: UTType) -> Data {
  let out = NSMutableData()
  let dest = CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(dest, image, nil)
  _ = CGImageDestinationFinalize(dest)
  return out as Data
}

func decode(_ data: Data) -> CGImage? {
  guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
  return CGImageSourceCreateImageAtIndex(source, 0, nil)
}

/** The bytes the file holds at a pixel, as stored: no colour management. */
func stored(_ image: CGImage, _ x: Int, _ y: Int) -> [Int] {
  let data = image.dataProvider!.data! as Data
  let bpp = image.bitsPerPixel / 8, o = y * image.bytesPerRow + x * bpp
  var px = (0..<bpp).map { Int(data[o + $0]) }
  if bpp == 4 && image.bitmapInfo.contains(.byteOrder32Little) { px.reverse() }
  if bpp == 4 && [.premultipliedFirst, .first, .noneSkipFirst].contains(image.alphaInfo) { px.removeFirst() }
  return Array(px.prefix(3))
}

func isSRGB(_ space: CGColorSpace?) -> Bool {
  guard let space else { return false }
  if space.name == CGColorSpace.sRGB { return true }
  guard let icc = space.copyICCData() as Data?, let srgb = CGColorSpace(name: CGColorSpace.sRGB)?.copyICCData() as Data? else { return false }
  return icc == srgb
}

/** Each swatch's centre, at a picture's scale to the strip. */
func swatchesKept(_ image: CGImage, _ what: String, tolerance: Int) {
  let sx = Double(image.width) / Double(side * swatches.count), sy = Double(image.height) / Double(side)
  for (i, (name, want)) in swatches.enumerated() {
    let got = stored(image, Int((Double(i * side) + Double(side) / 2) * sx), Int(Double(side) / 2 * sy))
    check(zip(got, want).allSatisfy { abs($0 - Int($1)) <= tolerance }, "\(what): \(name) \(got), the screen's \(want)")
  }
  check(isSRGB(image.colorSpace), "\(what): names \(image.colorSpace?.name as String? ?? "an unnamed profile"), not sRGB")
}

let p3 = CGColorSpace(name: CGColorSpace.displayP3)!, srgb = CGColorSpace(name: CGColorSpace.sRGB)!

// FBSimulatorControl's screenshot: the screen's bytes with an alpha channel, the profile Display P3.
let shot = encode(strip(p3, alpha: true), .png)
check(decode(shot).map { !isSRGB($0.colorSpace) } ?? false, "the stand-in screenshot names Display P3")

// The file: the opaque PNG.
if let png = try? opaquePNG(shot), let image = decode(png) {
  swatchesKept(image, "the PNG file", tolerance: 0)
  check([.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo), "the PNG file has no alpha channel (\(image.alphaInfo.rawValue))")
} else { check(false, "the PNG file was not made") }

// A screenshot already opaque, still naming Display P3: the same bytes, named sRGB.
if let png = try? opaquePNG(encode(strip(p3, alpha: false), .png)), let image = decode(png) {
  swatchesKept(image, "an opaque P3 PNG", tolerance: 0)
} else { check(false, "the opaque P3 PNG was not made") }

// One already opaque and sRGB comes back as it was, not encoded again.
let plain = encode(strip(srgb, alpha: false), .png)
check((try? opaquePNG(plain)) == plain, "an opaque sRGB PNG is kept as it came")

// The inline picture: the JPEG at full size, and sized to points (a third of the pixels each way).
if let jpg = try? jpeg(fromPNG: shot, maxPoints: nil, quality: 0.7), let image = decode(jpg) {
  swatchesKept(image, "the JPEG", tolerance: 3)
} else { check(false, "the JPEG was not made") }
let points = (Double(side * swatches.count) / 3, Double(side) / 3)
if let jpg = try? jpeg(fromPNG: shot, maxPoints: points, quality: 0.7), let image = decode(jpg) {
  check(image.width == Int(points.0) && image.height == Int(points.1), "the sized JPEG is \(image.width)x\(image.height)")
  swatchesKept(image, "the JPEG sized to points", tolerance: 3)
} else { check(false, "the sized JPEG was not made") }

print(failures == 0 ? "pictures: all checks passed" : "pictures: \(failures) failed")
exit(failures == 0 ? 0 : 1)
