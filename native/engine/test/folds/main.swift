// A foldable's SpringBoard (Folds.swift), checked with any Swift and no Simulator, on trees read from an iPhone Duo on iOS
// 27.2 with what the phone answered at every point of a 20-point grid of the screen (the fixtures' "truth"):
//   swiftc -o /tmp/folds-test native/engine/Geometry.swift native/engine/Tree.swift native/engine/Folds.swift native/engine/test/folds/main.swift && /tmp/folds-test test/fixtures [OUT]
// With OUT, each tree as the engine now answers it is written there (OUT/duo-*.json), for snapshot.ts.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String) { if !ok { failures += 1; print("FAIL \(what)") } }
let folder = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "test/fixtures"
let out = CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : nil

let inner = ScreenGeometry(native: CGSize(width: 2007, height: 2853), scale: 3, rotation: 0)
let outer = ScreenGeometry(native: CGSize(width: 1398, height: 2034), scale: 3, rotation: 0)

struct Fixture {
  let tree: [[String: Any]]
  let screen: ScreenGeometry
  let other: ScreenGeometry
  let answers: [[String: Any]?]
  let grid: [Int]
  let step: Double, columns: Int, rows: Int
  /** What the phone answers at a point of the screen in use, as the engine has it (its frames drawn: onScreen). */
  func hit(_ p: CGPoint) -> [String: Any]? {
    let column = min(columns - 1, max(0, Int(((Double(p.x) - step / 2) / step).rounded())))
    let row = min(rows - 1, max(0, Int(((Double(p.y) - step / 2) / step).rounded())))
    guard let answer = answers[grid[row * columns + column]] else { return nil }
    return screen.turned ? drawnElement(answer, .unturned, screen) as? [String: Any] : answer
  }
  /** Every place the phone names something on the screen: its name, id and frame there (drawn). */
  var named: [(label: String, id: String, frame: CGRect)] {
    var seen = Set<String>()
    return answers.compactMap { $0 }.compactMap { a in
      guard let label = a["AXLabel"] as? String, !label.isEmpty, let f = frameOf((screen.turned ? drawnElement(a, .unturned, screen) : a) as! [String: Any]) else { return nil }
      let key = "\(label)|\(Int(f.minX))|\(Int(f.minY))"
      guard seen.insert(key).inserted else { return nil }
      return (label, (a["AXUniqueId"] as? String) ?? "", f)
    }
  }
}

func fixture(_ name: String) -> Fixture {
  let data = try! Data(contentsOf: URL(fileURLWithPath: "\(folder)/\(name).json"))
  let json = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
  let screen = json["screen"] as! [String: Any], truth = json["truth"] as! [String: Any]
  let isInner = (screen["role"] as? String) == "inner"
  var g = isInner ? inner : outer
  if isInner, (screen["width"] as! Double) > (screen["height"] as! Double) { g.rotation = 90 }
  let step = truth["step"] as! Double, width = truth["width"] as! Double, height = truth["height"] as! Double
  let columns = Int(((width - step / 2) / step).rounded(.down)) + 1, rows = Int(((height - step / 2) / step).rounded(.down)) + 1
  let grid = truth["grid"] as! [Int]
  precondition(grid.count == columns * rows, "\(name): the grid is \(grid.count) points, not \(columns) by \(rows)")
  return Fixture(tree: json["tree"] as! [[String: Any]], screen: g, other: isInner ? outer : inner,
                 answers: (truth["answers"] as! [Any]).map { $0 as? [String: Any] }, grid: grid, step: step, columns: columns, rows: rows)
}

func all(_ tree: Any) -> [[String: Any]] { (tree as? [[String: Any]] ?? []).flatMap { [$0] + all($0["children"] ?? []) } }
func label(_ n: [String: Any]) -> String { ((n["AXLabel"] as? String) ?? "").trimmingCharacters(in: .whitespaces) }
/** The elements the agent is shown: named, innermost (a scroll bar aside), with a middle on the screen. */
let containers: Set<String> = ["", "AXGroup", "AXApplication", "AXScrollArea", "AXWindow", "AXTabGroup", "AXSegmentedControl"]
func listed(_ tree: Any, on screen: CGRect) -> [(label: String, frame: CGRect, within: [String])] {
  var out: [(label: String, frame: CGRect, within: [String])] = []
  func walk(_ n: [String: Any], _ within: [String]) {
    if !label(n).isEmpty, (n["role"] as? String) != "AXSlider", !containers.contains((n["role"] as? String) ?? ""), let f = frameOf(n), f.width > 0, f.height > 0, screen.contains(CGPoint(x: f.midX, y: f.midY)) {
      out.append((label(n), f, within))
    }
    for c in (n["children"] as? [[String: Any]]) ?? [] { walk(c, within + [label(n)]) }
  }
  for n in (tree as? [[String: Any]]) ?? [] { walk(n, []) }
  return out
}

@MainActor
func run() async {
  // The Home screen under a menu is where the phone names it without one.
  // (And the App Switcher's cards are over it.)
  let base = ["duo-open-home-menu": "duo-open-home", "duo-open-switcher": "duo-open-home"]
  for name in ["duo-open-home", "duo-book-home", "duo-open-home-menu", "duo-open-switcher", "duo-closed-home"] {
    guard FileManager.default.fileExists(atPath: "\(folder)/\(name).json") else { check(false, "\(name): no fixture"); continue }
    let f = fixture(name)
    let namedHere = f.named + (base[name].map { fixture($0).named } ?? [])
    var asked = 0
    let (tree, report) = await foldedSpringBoard(f.tree, inUse: f.screen, others: [f.other]) { p in asked += 1; return f.hit(p) }
    let screen = CGRect(origin: .zero, size: f.screen.points)
    let root = (tree as! [[String: Any]])[0]
    check(frameOf(root) == screen, "\(name): the root is the screen in use (\(String(describing: frameOf(root))))")
    let windows = (root["children"] as? [[String: Any]]) ?? []
    let otherSizes = [f.other.points, CGSize(width: f.other.points.height, height: f.other.points.width)]
    check(!windows.contains { w in frameOf(w).map { s in otherSizes.contains { abs($0.width - s.width) < 1 && abs($0.height - s.height) < 1 } } ?? false }, "\(name): none of the other screen's windows is left")
    let shown = listed(tree, on: screen)
    // Each element shown is where the phone names it: its frame is one the phone gives that name (or nothing answers at
    // its middle: a widget's drawing).
    let at = { (a: CGRect, b: CGRect) in abs(a.midX - b.midX) <= 2 && abs(a.midY - b.midY) <= 2 }
    // (Under a menu, where nothing is named without it.)
    let quiet = { (g: Fixture, p: CGPoint) in g.hit(p).map { label($0).isEmpty } ?? true }
    for e in shown {
      let middle = CGPoint(x: e.frame.midX, y: e.frame.midY), there = f.hit(middle)
      // (A symbol in a menu's button: the hit names the button.)
      let inside = there.map { e.within.contains(label($0)) } ?? false
      let ok = inside || quiet(f, middle) || (base[name].map { quiet(fixture($0), middle) } ?? false) || namedHere.contains { $0.label == e.label && at($0.frame, e.frame) }
      check(ok, "\(name): \"\(e.label)\" at \(Int(e.frame.midX)),\(Int(e.frame.midY)) is where the phone names \(there.map { "\"\(label($0))\"" } ?? "nothing")")
    }
    // No icon's or widget's name stands up: none is left at the other screen's turn of its frame.
    for n in all(tree) where (n["AXUniqueId"] as? String) == "label-view" {
      if let r = frameOf(n), r.width > 0, screen.contains(CGPoint(x: r.midX, y: r.midY)) { check(r.height <= r.width * 1.2, "\(name): a name stands up at \(Int(r.midX)),\(Int(r.midY))") }
    }
    // Each thing the phone names on the screen (as large as an icon's side) is shown there: what a hit at its middle
    // names, and what the tree as read has there (a widget answers few hits).
    var asRead: [(label: String, frame: CGRect)] = []
    for w in (f.tree[0]["children"] as? [[String: Any]]) ?? [] {
      guard let size = frameOf(w)?.size else { continue }
      let frames = windowFrames(size, inUse: f.screen, others: [f.other])
      if frames != .otherScreen { asRead += all([mapFrames(w) { drawnRect($0, frames, f.screen) }]).compactMap { n in frameOf(n).map { (label(n), $0) } } }
    }
    // (Not what is as large as the screen: the region under a menu that closes it, which a hit names wherever the menu is
    // not, and the tree as read never holds.)
    for n in f.named where min(n.frame.width, n.frame.height) >= 32 && screen.contains(CGPoint(x: n.frame.midX, y: n.frame.midY))
      && !(n.frame.width >= screen.width - 1 && n.frame.height >= screen.height - 1) {
      let atMiddle = f.hit(CGPoint(x: n.frame.midX, y: n.frame.midY)).map { label($0) == n.label } ?? false
      guard atMiddle || asRead.contains(where: { $0.label == n.label && at($0.frame, n.frame) }) else { continue }
      check(shown.contains { $0.label == n.label && abs($0.frame.midX - n.frame.midX) <= 2 && abs($0.frame.midY - n.frame.midY) <= 2 },
            "\(name): \"\(n.label)\", which the phone names at \(Int(n.frame.midX)),\(Int(n.frame.midY)), is shown there")
    }
    // A widget whose only frame as read is the other screen's (it answers no hit at its middle) is placed beside the
    // icons found on its page: the small Maps widget, drawn at 544,144 open and 586,144 half open.
    // (A Home screen laid out without that widget, as a phone Mac's Duo was, has its Maps an icon.)
    let smallMaps = all(f.tree).contains { label($0) == "Maps" && frameOf($0).map { abs($0.width - 162) < 1 && abs($0.height - 185) < 1 } ?? false }
    if smallMaps, let want = ["duo-open-home": CGPoint(x: 544, y: 144), "duo-book-home": CGPoint(x: 586, y: 144)][name] {
      check(shown.contains { $0.label == "Maps" && abs($0.frame.midX - want.x) <= 3 && abs($0.frame.midY - want.y) <= 3 }, "\(name): the small Maps widget at \(Int(want.x)),\(Int(want.y))")
    }
    // What is behind all of something in front is not listed: the dock behind the App Switcher's cards, the Home screen
    // behind a menu's dimming.
    if name == "duo-open-switcher" || name == "duo-open-home-menu" {
      for hidden in name == "duo-open-switcher" ? ["Safari", "Messages"] : ["Health", "Siri", "Reminders", "Batteries"] {
        check(!shown.contains { $0.label == hidden }, "\(name): \(hidden), behind what is in front, is not listed")
      }
    }
    // Once each: the dock was listed for both screens.
    for dock in ["Safari", "Messages"] where f.named.contains(where: { $0.label == dock }) && name != "duo-open-switcher" {
      check(shown.filter { $0.label == dock }.count == 1, "\(name): \(dock) is shown once (\(shown.filter { $0.label == dock }.map { "\(Int($0.frame.midX)),\(Int($0.frame.midY))" }))")
    }
    print("\(name): \(shown.count) shown, \(asked) hits, \(report.dictionary)")
    if let out {
      try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
      try! JSONSerialization.data(withJSONObject: tree, options: [.sortedKeys]).write(to: URL(fileURLWithPath: "\(out)/\(name).json"))
    }
  }

  // The windows: the screen in use's as drawn or unturned, the other screen's in any of its ways.
  var open = inner; open.rotation = 90
  check(windowFrames(CGSize(width: 951, height: 669), inUse: open, others: [outer]) == .drawn, "the inner screen's drawn size")
  check(windowFrames(CGSize(width: 669, height: 951), inUse: open, others: [outer]) == .unturned, "the inner panel's own points")
  check(windowFrames(CGSize(width: 2007, height: 2853), inUse: open, others: [outer]) == .pixels, "the inner panel's pixels")
  check(windowFrames(CGSize(width: 466, height: 678), inUse: open, others: [outer]) == .otherScreen, "the outer screen's, while the inner is in use")
  check(windowFrames(CGSize(width: 1398, height: 2034), inUse: open, others: [outer]) == .otherScreen, "the outer screen's pixels")
  check(windowFrames(CGSize(width: 669, height: 951), inUse: outer, others: [open]) == .otherScreen, "the inner screen's, while the outer is in use")
  check(windowFrames(CGSize(width: 466, height: 678), inUse: outer, others: [open]) == .drawn, "the outer screen's own")
  check(windowFrames(CGSize(width: 300, height: 200), inUse: open, others: [outer]) == .unknown, "a window of no screen's size")
  // Safari in the dock, at the inner panel's 316,16 (64 by 64), is drawn at 871,316.
  check(drawnRect(CGRect(x: 316, y: 16, width: 64, height: 64), .unturned, open) == CGRect(x: 871, y: 316, width: 64, height: 64), "unturned points as drawn")
  // An app's tree (not SpringBoard's) is never given here; a tree with nothing is left as it is.
  let (empty, _) = await foldedSpringBoard([[String: Any]](), inUse: open, others: [outer]) { _ in nil }
  check((empty as? [[String: Any]])?.isEmpty == true, "an empty read stays empty")

  print(failures == 0 ? "folds: all passed" : "folds: \(failures) failed")
  exit(failures == 0 ? 0 : 1)
}
Task { await run() }
RunLoop.main.run()
