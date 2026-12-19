// A read's elements as dictionaries: their numbers, frames and words, and their place on the screen. Nothing here needs a
// Simulator (test/layers checks what is built on it).
import Foundation
#if canImport(AppKit)
import AppKit
#endif

func nodeCount(_ tree: Any) -> Int {
  if let list = tree as? [Any] { return list.reduce(0) { $0 + nodeCount($1) } }
  guard let n = tree as? [String: Any] else { return 0 }
  return 1 + ((n["children"] as? [Any]).map(nodeCount) ?? 0)
}
/**
 * A number from FBSimulatorControl's dictionaries. A pid comes as a pid_t (Int32) inside Any, which `as? Int`
 * does not take: every pid read that way was nil.
 */
func intValue(_ value: Any?) -> Int? {
  if let i = value as? Int { return i }
  if let i = value as? Int32 { return Int(i) }
  if let n = value as? NSNumber { return n.intValue }
  return nil
}
/** A number as FBSimulatorControl's dictionaries hold it: a Double, or an NSNumber that `as? Double` does not always take. */
func number(_ value: Any?) -> Double? {
  if let d = value as? Double { return d }
  if let n = value as? NSNumber { return n.doubleValue }
  if let f = value as? CGFloat { return Double(f) }
  return nil
}
/** An element's frame: FBSimulatorControl's "frame" dictionary, or its "AXFrame" string. */
func frameOf(_ node: [String: Any]) -> CGRect? {
  if let f = node["frame"] as? [String: Any], let x = number(f["x"]), let y = number(f["y"]), let w = number(f["width"]), let h = number(f["height"]) {
    return CGRect(x: x, y: y, width: w, height: h)
  }
  if let text = node["AXFrame"] as? String { return NSRectFromString(text) }
  return nil
}
/** Where an app's own points are on the screen (onScreen in main.swift says when they are not the screen's). */
struct Placement: Equatable {
  var x: Double, y: Double, scale: Double
  static let identity = Placement(x: 0, y: 0, scale: 1)
  /** Within a point and a percent of none: an app's own rounding, not a window. */
  var isIdentity: Bool { abs(x) < 1.5 && abs(y) < 1.5 && abs(scale - 1) < 0.01 }
  func rect(_ r: CGRect) -> CGRect { CGRect(x: x + r.minX * scale, y: y + r.minY * scale, width: r.width * scale, height: r.height * scale) }
}
/** A node and everything under it with its frames moved and scaled onto the screen. */
func placed(_ node: [String: Any], _ p: Placement) -> [String: Any] {
  var n = node
  if let f = node["frame"] as? [String: Any], let r = frameOf(["frame": f]) {
    let m = p.rect(r); n["frame"] = ["x": m.minX, "y": m.minY, "width": m.width, "height": m.height]
  }
  if let text = node["AXFrame"] as? String { n["AXFrame"] = NSStringFromRect(p.rect(NSRectFromString(text))) }
  if let kids = node["children"] as? [[String: Any]] { n["children"] = kids.map { placed($0, p) } }
  return n
}
/** Some text in the element or under it, scroll bars aside. */
func hasText(_ node: [String: Any]) -> Bool {
  if (node["role"] as? String) == "AXSlider" { return false }
  for key in ["AXLabel", "AXValue"] {
    if let text = node[key] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
  }
  return ((node["children"] as? [[String: Any]]) ?? []).contains(where: hasText)
}

/**
 * Whether two reads of an element agree: its label, value, id, role and app, and its frame to 1.5 points; or, with
 * easing (a control that is still easing into place: iOS 27's glass buttons report their frame as it is drawn, a few
 * points off until they rest), frames that mostly cover each other.
 */
func sameElement(_ a: [String: Any], _ b: [String: Any], easing: Bool = false) -> Bool {
  let text = { (n: [String: Any], key: String) in n[key].map { "\($0)" } ?? "" }
  // pid too: the same screen drawn again by a relaunched app is another app's tree.
  guard ["AXLabel", "AXValue", "AXUniqueId", "role", "pid"].allSatisfy({ text(a, $0) == text(b, $0) }), let fa = frameOf(a), let fb = frameOf(b) else { return false }
  if abs(fa.minX - fb.minX) <= 1.5 && abs(fa.minY - fb.minY) <= 1.5 && abs(fa.width - fb.width) <= 1.5 && abs(fa.height - fb.height) <= 1.5 { return true }
  guard easing else { return false }
  let shared = fa.intersection(fb)
  return !shared.isNull && shared.width * shared.height >= 0.6 * max(fa.width * fa.height, fb.width * fb.height)
}
