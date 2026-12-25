// SpringBoard on a phone with two screens (the iPhone Duo): the Home screen, the App Switcher and iOS's own screens are
// one process with windows on both screens. Nothing here needs a Simulator (test/folds checks it on trees read from a Duo).
//
// What its tree is, measured on iOS 27.2's iPhone Duo (December 24, 2026), read by the screen in use:
// - The root's children are the windows of both screens, each in its own screen's points; the root itself reports the
//   outer screen's size (466x678) whichever screen is read. Folded open, the outer screen's windows (the dock, from the
//   last time it was in use) came first, were taken for a screen in front, and the Home screen was listed as that dock
//   at the outer screen's points; closed, the inner screen's dock was listed beside the outer's.
// - On a screen the guest turns (the inner one, open or half open: drawn 951x669 of a 669x951 panel), SpringBoard's
//   windows and everything in them are in the panel's own unturned points (Safari in the dock at 316,16 where it is drawn
//   at 871,316), where an app's windows are drawn as they are seen. Its hit tests answer in those points too.
// - The Home screen's icons are listed under both screens' windows alike, each with the frame of one of its two views,
//   the outer screen's or the inner's, whichever: open, Calendar at the outer screen's place and Health, in the row
//   below it, at the inner's. A hit test on the screen in use names the icon that is there, with its frame on that screen
//   (Calendar at the inner's place), in 3 ms.
//
// - Which of the two an icon's or a widget's frame is shows in its name under it ("label-view"): text lies across the
//   screen it is measured on, so turned as drawn, a name that stands up was measured on the other screen's turn.
// - A widget draws in a process of its own: a hit test over it answers nothing, but for a few points at its edge. Once it
//   draws its placeholder (on a phone Mac, a minute or so after the Duo first opens; blank before, the open Home screen's
//   widgets still blank at 30 s), a hit over it answers that process's own text (redacted, in the widget's own points),
//   which is the widget's content, never something in front of it (iOS 27.2, m7, December 25, 2026).
//
// So the other screen's windows go, the screen in use's are turned as drawn, and each named element on the screen is
// checked by a hit test at its middle: one the hit names stays (at the hit's frame); one whose frame is this screen's
// (its name lies across, or it is in this screen's windows alone) stays where its frame says, unless something named is
// in front of all of it; any other is looked for by hits across the screen and moved where one names it, or goes when
// none does.
import Foundation

/** Where a top-level window's frames are: as drawn, the panel's unturned points or pixels, or on another screen. */
enum WindowFrames { case drawn, unturned, pixels, otherScreen, unknown }

/** Which screen a window of this size belongs to, and in which points its frames are. */
func windowFrames(_ size: CGSize, inUse g: ScreenGeometry, others: [ScreenGeometry]) -> WindowFrames {
  func same(_ a: CGSize, _ b: CGSize) -> Bool { abs(a.width - b.width) < 1 && abs(a.height - b.height) < 1 }
  func eitherWay(_ s: CGSize) -> [CGSize] { [s, CGSize(width: s.height, height: s.width)] }
  func unturnedPoints(_ s: ScreenGeometry) -> CGSize { CGSize(width: s.native.width / s.scale, height: s.native.height / s.scale) }
  if same(size, g.points) { return .drawn }
  if same(size, unturnedPoints(g)) { return .unturned }
  if same(size, g.native) { return .pixels }
  // Another screen's in any of the ways it can be drawn; unless the screen in use is as large (a phone whose screens
  // are alike tells its windows apart by nothing here).
  let mine = eitherWay(unturnedPoints(g)) + eitherWay(g.native)
  for o in others where (eitherWay(unturnedPoints(o)) + eitherWay(o.native)).contains(where: { same($0, size) }) && !mine.contains(where: { same($0, size) }) {
    return .otherScreen
  }
  return .unknown
}

/** A box in a window's points as drawn on the screen in use. */
func drawnRect(_ r: CGRect, _ frames: WindowFrames, _ g: ScreenGeometry) -> CGRect {
  switch frames {
  case .unturned: return g.logicalRect(nativePixels: CGRect(x: r.minX * g.scale, y: r.minY * g.scale, width: r.width * g.scale, height: r.height * g.scale))
  case .pixels: return g.logicalRect(nativePixels: r)
  default: return r
  }
}

/** A node with its frame (and AXFrame) replaced. */
func withFrame(_ node: [String: Any], _ r: CGRect) -> [String: Any] {
  var n = node
  if node["frame"] != nil || node["AXFrame"] == nil { n["frame"] = ["x": Double(r.minX), "y": Double(r.minY), "width": Double(r.width), "height": Double(r.height)] }
  if node["AXFrame"] != nil { n["AXFrame"] = NSStringFromRect(r) }
  return n
}

/** A node and everything under it with each frame passed through map. */
func mapFrames(_ node: [String: Any], _ map: (CGRect) -> CGRect) -> [String: Any] {
  var n = frameOf(node).map { withFrame(node, map($0)) } ?? node
  if let kids = node["children"] as? [[String: Any]] { n["children"] = kids.map { mapFrames($0, map) } }
  return n
}

/** An element (a hit test's answer: one, or a list) from a window's points to the screen's as drawn. */
func drawnElement(_ found: Any, _ frames: WindowFrames, _ g: ScreenGeometry) -> Any {
  if let list = found as? [[String: Any]] { return list.map { mapFrames($0, { drawnRect($0, frames, g) }) } }
  if let one = found as? [String: Any] { return mapFrames(one, { drawnRect($0, frames, g) }) }
  return found
}

private func words(_ node: [String: Any]) -> String { ((node["AXLabel"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
private func uid(_ node: [String: Any]) -> String { (node["AXUniqueId"] as? String) ?? "" }
private func kids(_ node: [String: Any]) -> [[String: Any]] { (node["children"] as? [[String: Any]]) ?? [] }
/** Named: a label, on anything but a scroll bar (an icon's and a widget's have one each, under the name that counts). */
private func named(_ node: [String: Any]) -> Bool { !words(node).isEmpty && (node["role"] as? String) != "AXSlider" }
private func namesSomethingBelow(_ node: [String: Any]) -> Bool { kids(node).contains { named($0) || namesSomethingBelow($0) } }
/** Whether two boxes are of a size, either way round (the other screen's turn of it): a quarter, or 8 points. */
private func sameSize(_ a: CGRect, _ b: CGRect) -> Bool {
  let x = [a.width, a.height].sorted(), y = [b.width, b.height].sorted()
  return zip(x, y).allSatisfy { abs($0 - $1) <= max(8, 0.25 * max($0, $1)) }
}
/**
 * Whether a hit's answer is this element: its label, its id where both have one, and its size (an icon and a widget of
 * the same app have the same name and id: Calendar is a widget beside the Calendar icon).
 */
private func isHit(_ answer: [String: Any], _ node: [String: Any]) -> Bool {
  guard words(answer) == words(node), uid(answer).isEmpty || uid(node).isEmpty || uid(answer) == uid(node) else { return false }
  guard let a = frameOf(answer), let b = frameOf(node) else { return true }
  return sameSize(a, b)
}
/**
 * Whether an icon's or a widget's name under it stands up: SpringBoard's text, drawn across, whose box is taller than wide
 * in these points was measured on the other screen's turn. (Its id, "label-view", is the same in every language.)
 */
func nameStandsUp(_ node: [String: Any]) -> Bool {
  for child in kids(node) {
    if uid(child) == "label-view", let f = frameOf(child), f.width > 0, f.height > f.width * 1.2 { return true }
    if nameStandsUp(child) { return true }
  }
  return false
}

/** Whether an icon or a widget has its name under it (SpringBoard's "label-view"). */
func hasNameBelow(_ node: [String: Any]) -> Bool { kids(node).contains { uid($0) == "label-view" || hasNameBelow($0) } }

/** What became of SpringBoard's tree, for the read's answer (diagnostics). */
struct FoldedReport {
  var windowsDropped = 0, windowsTurned = 0, checked = 0, confirmed = 0, moved = 0, placedBeside = 0, hidden = 0, dropped = 0, scanHits = 0
  var dictionary: [String: Any] { ["windows_dropped": windowsDropped, "windows_turned": windowsTurned, "checked": checked, "confirmed": confirmed, "moved": moved, "placed_beside": placedBeside, "hidden": hidden, "dropped": dropped, "scan_hits": scanHits] }
}

/**
 * SpringBoard's tree on a phone with two screens, as the screen in use shows it (see the top of this file): the other
 * screen's windows left out, the rest in the screen's points as drawn, the root the size of the screen, and each named
 * element on the screen where a hit test finds it. hit: the element at a point of the screen in use, its frames drawn.
 * budget: how long the search for elements not where their frames say may take.
 */
@MainActor
func foldedSpringBoard(_ tree: Any, inUse g: ScreenGeometry, others: [ScreenGeometry], budget: TimeInterval = 1.5,
                       hit: (CGPoint) async -> [String: Any]?) async -> (tree: Any, report: FoldedReport) {
  var report = FoldedReport()
  guard var roots = tree as? [[String: Any]], let root = roots.first else { return (tree, report) }
  let screen = CGRect(origin: .zero, size: g.points)
  // The screen in use's windows, as drawn.
  var windows: [[String: Any]] = [], read: [[String: Any]] = []
  for window in kids(root) {
    let frames = frameOf(window).map { windowFrames($0.size, inUse: g, others: others) } ?? .unknown
    switch frames {
    case .otherScreen: report.windowsDropped += 1; continue
    case .unturned, .pixels: report.windowsTurned += 1; windows.append(mapFrames(window) { drawnRect($0, frames, g) })
    default: windows.append(window)
    }
    read.append(window)
  }
  var top = withFrame(root, screen)
  top["children"] = windows
  // The Home screen's icons are listed under both screens' windows alike: the same name, id and frame in two windows.
  // Such a one's frame may be either screen's; one in the screen in use's windows alone is in its points.
  func key(_ node: [String: Any]) -> String {
    let f = frameOf(node) ?? .zero
    return "\(words(node))#\(uid(node))#\(Int(f.minX.rounded())),\(Int(f.minY.rounded())),\(Int(f.width.rounded())),\(Int(f.height.rounded()))"
  }
  var windowsOf: [String: Set<Int>] = [:]
  func note(_ node: [String: Any], _ window: Int) {
    if named(node), !namesSomethingBelow(node) { windowsOf[key(node), default: []].insert(window) }
    kids(node).forEach { note($0, window) }
  }
  for (i, window) in kids(root).enumerated() { note(window, i) }

  // An element measured on the other screen, as that screen draws it: as read when the screen in use is the turned one
  // (the other is drawn as its points are), else turned within its box as the guest turns the other screen's points.
  func upright(_ node: [String: Any]) -> [String: Any] {
    guard !g.turned, let box = frameOf(node) else { return node }
    return mapFrames(node) { r in CGRect(x: box.minX + (box.maxY - r.maxY), y: box.minY + (r.minX - box.minX), width: r.height, height: r.width) }
  }
  // Each named element on the screen, by the path of children to it, checked where its frame says it is.
  // A move takes the element as read when it was measured on the other screen's turn: its frame and everything in it
  // are then as the screen in use draws them, so the box moves onto the one found without turning.
  enum Fate { case stays, moves(CGRect, from: [String: Any]?), goes }
  var fates: [[Int]: Fate] = [:]
  var sought: [(path: [Int], node: [String: Any], frame: CGRect, asRead: [String: Any])] = []
  var placed: [CGRect] = []
  typealias Found = (path: [Int], node: [String: Any], frame: CGRect, mirrored: Bool, asRead: [String: Any], within: Set<String>)
  var found: [Found] = []
  func collect(_ node: [String: Any], _ asRead: [String: Any], _ path: [Int], _ within: Set<String>) {
    if named(node), !namesSomethingBelow(node), let f = frameOf(node), f.width > 0, f.height > 0 {
      found.append((path, node, f, (windowsOf[key(asRead)]?.count ?? 0) > 1, asRead, within))
    }
    let below = named(node) ? within.union(["\(words(node))#\(uid(node))"]) : within
    for (i, (child, childAsRead)) in zip(kids(node), kids(asRead)).enumerated() { collect(child, childAsRead, path + [i], below) }
  }
  for (i, window) in windows.enumerated() { collect(window, read[i], [i], []) }
  /**
   * Whether a hit's answer is something named in front of this element (not it, nor what holds it). What is in front of
   * the Home screen (a menu, the App Switcher's cards) is SpringBoard's own: another process's answer is a widget's content.
   */
  let springBoard = intValue(root["pid"])
  func covers(_ answer: [String: Any], _ one: Found) -> Bool {
    if let pid = intValue(answer["pid"]), let springBoard, pid != springBoard { return false }
    return !words(answer).isEmpty && !isHit(answer, one.node) && !one.within.contains("\(words(answer))#\(uid(answer))")
  }
  /** Whether what is in front at an element's middle (or other things) is in front of all of it: four more hits inside it. */
  func coveredAll(_ one: Found, by answer: [String: Any]) async -> Bool {
    if let over = frameOf(answer), over.insetBy(dx: -1, dy: -1).contains(one.frame) { return true }
    let f = one.frame
    for (fx, fy) in [(0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)] {
      guard let there = await hit(CGPoint(x: f.minX + f.width * fx, y: f.minY + f.height * fy)), covers(there, one) else { return false }
    }
    return true
  }
  for one in found {
    let middle = CGPoint(x: one.frame.midX, y: one.frame.midY)
    // Its frame is this screen's when its name lies across as drawn, or it is in this screen's windows alone; it is the
    // other screen's when its name stands up (measured on the other screen's turn).
    let turnedWrong = nameStandsUp(one.node)
    let trusted = !turnedWrong && (!one.mirrored || hasNameBelow(one.node))
    guard screen.contains(middle) else {
      // Off the screen (another page of icons): where its frame says, unless its frame is the other screen's turn.
      if turnedWrong { fates[one.path] = .goes; report.dropped += 1 }
      continue
    }
    report.checked += 1
    let answer = await hit(middle)
    if let answer, isHit(answer, one.node) {
      report.confirmed += 1
      if let at = frameOf(answer), at.width > 0, abs(at.minX - one.frame.minX) > 1.5 || abs(at.minY - one.frame.minY) > 1.5 || abs(at.width - one.frame.width) > 1.5 || abs(at.height - one.frame.height) > 1.5 {
        fates[one.path] = .moves(at, from: turnedWrong ? upright(one.asRead) : nil)
        placed.append(at)
      } else {
        placed.append(one.frame)
      }
    } else if let answer, words(answer).isEmpty, let at = frameOf(answer), one.frame.insetBy(dx: -1, dy: -1).contains(at) {
      // A nameless part of it (an icon's picture) answers for it.
      report.confirmed += 1
      placed.append(one.frame)
    } else if trusted, let answer, covers(answer, one), await coveredAll(one, by: answer) {
      // Its frame is this screen's, and something named is in front of all of it (a menu and its dimming, an App
      // Switcher's card over the dock): hidden.
      fates[one.path] = .goes
      report.hidden += 1
    } else if trusted {
      // Its frame is this screen's, and something else answers in front of part of it (a card over another) or nothing
      // does (a widget draws in a process of its own): where its frame says.
      placed.append(one.frame)
    } else {
      // Its frame may be the other screen's, and the hit does not name it: it is elsewhere.
      sought.append((one.path, one.node, one.frame, one.asRead))
    }
  }
  // What the hits did not find where its frame says: looked for across the screen, a point every so often (as close as
  // the smallest of them is wide, so each is met), where nothing found is; moved where a hit names it, else it goes.
  // Too small to look for in a few hundred hits (the status bar's words, which are noise here anyway): it goes.
  let small = sought.filter { min($0.frame.width, $0.frame.height) < 32 }
  for one in small { fates[one.path] = .goes; report.dropped += 1 }
  sought.removeAll { min($0.frame.width, $0.frame.height) < 32 }
  if !sought.isEmpty {
    let side = sought.map { min($0.frame.width, $0.frame.height) }.min() ?? 44
    let step = max(32, min(60, side * 0.9))
    let deadline = Date().addingTimeInterval(budget)
    var at: [Int: CGRect] = [:]
    var y = step / 2
    scan: while y < screen.height {
      var x = step / 2
      while x < screen.width {
        let point = CGPoint(x: x, y: y)
        x += step
        if placed.contains(where: { $0.contains(point) }) || at.values.contains(where: { $0.contains(point) }) { continue }
        if Date() > deadline { break scan }
        report.scanHits += 1
        guard let answer = await hit(point), !words(answer).isEmpty, let frame = frameOf(answer) else { continue }
        if let i = sought.indices.first(where: { at[$0] == nil && isHit(answer, sought[$0].node) }) {
          at[i] = frame
          if at.count == sought.count { break scan }
        }
      }
      y += step
    }
    // A widget answers no hit but at its edge. On the turned screen, one the hits did not find goes where the others
    // found in its window moved from their frames as read, the other screen's (a page of the Home screen is laid out
    // alike on both screens, moved as a whole), when at least two moved alike, nothing found is there and no hit names
    // something else there.
    if g.turned {
      var moves: [(window: Int, by: CGPoint)] = []
      for (i, one) in sought.enumerated() { if let to = at[i], let from = frameOf(one.asRead) { moves.append((one.path[0], CGPoint(x: to.minX - from.minX, y: to.minY - from.minY))) } }
      func alike(_ a: CGPoint, _ all: [CGPoint]) -> Int { all.filter { abs($0.x - a.x) <= 2 && abs($0.y - a.y) <= 2 }.count }
      for (i, one) in sought.enumerated() where at[i] == nil {
        let theirs = moves.filter { $0.window == one.path[0] }.map(\.by)
        guard let from = frameOf(one.asRead), let by = theirs.max(by: { alike($0, theirs) < alike($1, theirs) }), alike(by, theirs) >= 2 else { continue }
        let there = from.offsetBy(dx: by.x, dy: by.y)
        let taken = placed + Array(at.values)
        guard screen.contains(CGPoint(x: there.midX, y: there.midY)),
              !taken.contains(where: { let o = $0.intersection(there); return !o.isNull && o.width * o.height > 0.25 * min($0.width * $0.height, there.width * there.height) }) else { continue }
        if let answer = await hit(CGPoint(x: there.midX, y: there.midY)), !words(answer).isEmpty, !isHit(answer, one.node) { continue }
        at[i] = there
        report.placedBeside += 1
      }
    }
    for (i, one) in sought.enumerated() {
      if let frame = at[i] { fates[one.path] = .moves(frame, from: nameStandsUp(one.node) ? upright(one.asRead) : nil); report.moved += 1 } else { fates[one.path] = .goes; report.dropped += 1 }
    }
  }
  guard !fates.isEmpty else { roots[0] = top; return (roots, report) }

  /** A box moved onto another, everything in it with it. */
  func onto(_ from: CGRect, _ to: CGRect) -> (CGRect) -> CGRect {
    let sx = from.width > 0 ? to.width / from.width : 1, sy = from.height > 0 ? to.height / from.height : 1
    return { r in CGRect(x: to.minX + (r.minX - from.minX) * sx, y: to.minY + (r.minY - from.minY) * sy, width: r.width * sx, height: r.height * sy) }
  }
  func apply(_ node: [String: Any], _ path: [Int]) -> [String: Any]? {
    switch fates[path] {
    case .goes: return nil
    case .moves(let to, let asRead): let node = asRead ?? node; if let from = frameOf(node) { return mapFrames(node, onto(from, to)) }
    default: break
    }
    guard !kids(node).isEmpty else { return node }
    var n = node
    n["children"] = kids(node).enumerated().compactMap { apply($0.element, path + [$0.offset]) }
    return n
  }
  top["children"] = windows.enumerated().compactMap { apply($0.element, [$0.offset]) }
  roots[0] = top
  return (roots, report)
}
