// An app turned on a one-screen phone (Turn.swift), checked with any Swift and no Simulator, on reads of one app on iOS
// 27.2's iPhone 17 Pro, turned right, turned left and kept upright, with what the phone answered at every point of a
// 20-point grid of its panel, the panel's own upright points (the fixtures' "truth"):
//   swiftc -o /tmp/turn-test native/engine/Geometry.swift native/engine/Tree.swift native/engine/Turn.swift native/engine/test/turn/main.swift && /tmp/turn-test test/fixtures [OUT]
// With OUT, each tree as the engine now answers it is written there (OUT/turn-*.json), for snapshot.ts.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String) { if !ok { failures += 1; print("FAIL \(what)") } }
let folder = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "test/fixtures"
let out = CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : nil

struct Fixture {
  let tree: [[String: Any]]
  /** CoreSimulator's host side's UI orientation of the screen when it was read, and the guest's own report of its turn. */
  let host: UInt32?
  let guest: String?
  /** The panel, upright: its pixels, scale and no turn (as the engine has it before a turn). */
  let panel: ScreenGeometry
  let answers: [[String: Any]?]
  let grid: [Int]
  let step: Double, columns: Int, rows: Int
  /** The grid's point nearest a point of the panel (its upright points). */
  func nearest(_ p: CGPoint) -> (column: Int, row: Int) {
    (min(columns - 1, max(0, Int(((Double(p.x) - step / 2) / step).rounded()))), min(rows - 1, max(0, Int(((Double(p.y) - step / 2) / step).rounded()))))
  }
  func gridPoint(_ c: (column: Int, row: Int)) -> CGPoint { CGPoint(x: step / 2 + Double(c.column) * step, y: step / 2 + Double(c.row) * step) }
  /** What the phone answers at a point of the panel, in its upright points (frames in the app's own points). */
  func hit(_ p: CGPoint) -> [String: Any]? {
    let c = nearest(p)
    return answers[grid[c.row * columns + c.column]]
  }
}

func fixture(_ name: String) -> Fixture? {
  guard let data = try? Data(contentsOf: URL(fileURLWithPath: "\(folder)/\(name).json")) else { return nil }
  let json = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
  let screen = json["screen"] as! [String: Any], truth = json["truth"] as! [String: Any]
  let scale = number(screen["scale"])!
  let panel = ScreenGeometry(native: CGSize(width: number(screen["width"])!, height: number(screen["height"])!), scale: CGFloat(scale), rotation: 0)
  let step = number(truth["step"])!, width = number(truth["width"])!, height = number(truth["height"])!
  let columns = Int(((width - step / 2) / step).rounded(.down)) + 1, rows = Int(((height - step / 2) / step).rounded(.down)) + 1
  let grid = (truth["grid"] as! [Any]).map { intValue($0)! }
  precondition(grid.count == columns * rows, "\(name): the grid is \(grid.count) points, not \(columns) by \(rows)")
  return Fixture(tree: json["tree"] as! [[String: Any]], host: intValue(json["host_ui_orientation"]).map(UInt32.init),
                 guest: (json["guest_panel"] as? [String: Any])?["currentOrientation"] as? String, panel: panel, answers: (truth["answers"] as! [Any]).map { $0 as? [String: Any] },
                 grid: grid, step: step, columns: columns, rows: rows)
}

func all(_ tree: Any) -> [[String: Any]] { (tree as? [[String: Any]] ?? []).flatMap { [$0] + all($0["children"] ?? []) } }
func label(_ n: [String: Any]) -> String { ((n["AXLabel"] as? String) ?? "").trimmingCharacters(in: .whitespaces) }
/** The elements the agent is shown: named, innermost (a scroll bar aside), with a middle on the screen. */
let containers: Set<String> = ["", "AXGroup", "AXApplication", "AXScrollArea", "AXWindow", "AXTabGroup", "AXSegmentedControl"]
func listed(_ tree: Any, on screen: CGRect) -> [(label: String, frame: CGRect)] {
  var found: [(label: String, frame: CGRect)] = []
  func walk(_ n: [String: Any]) {
    if !label(n).isEmpty, !label(n).hasSuffix("scroll bar, 1 page"), !label(n).contains(" scroll bar, "), !containers.contains((n["role"] as? String) ?? ""),
       let f = frameOf(n), f.width > 0, f.height > 0, screen.contains(CGPoint(x: f.midX, y: f.midY)) { found.append((label(n), f)) }
    for c in (n["children"] as? [[String: Any]]) ?? [] { walk(c) }
  }
  for n in (tree as? [[String: Any]]) ?? [] { walk(n) }
  return found
}

/**
 * How many of the elements shown a tap at the place a turn gives lands on: the grid point nearest each element's middle,
 * turned to the panel, where that point is inside the element as drawn, answers with the element (its words, or a part
 * of it). Elements smaller than the grid's gaps are passed by.
 */
func landed(_ f: Fixture, turn: Int, _ tree: Any) -> (hits: Int, misses: [String], passed: Int) {
  var g = f.panel; g.rotation = turn
  let screen = CGRect(origin: .zero, size: g.points)
  var hits = 0, passed = 0, misses: [String] = []
  for e in listed(tree, on: screen) {
    let at = g.nativePoint(CGPoint(x: e.frame.midX, y: e.frame.midY))
    let q = f.gridPoint(f.nearest(at))
    // The grid point back in the app's points, as drawn.
    let back = g.logical(nativePixel: q.x * g.scale, q.y * g.scale)
    guard e.frame.insetBy(dx: 1, dy: 1).contains(back) else { passed += 1; continue }
    let answer = f.hit(q)
    let named = answer.map { label($0) == e.label } ?? false
    let inside = answer.flatMap(frameOf).map { e.frame.insetBy(dx: -1, dy: -1).contains($0) } ?? false
    if named || inside { hits += 1 } else { misses.append("\"\(e.label)\" at \(Int(e.frame.midX)),\(Int(e.frame.midY)) (panel \(Int(q.x)),\(Int(q.y)): \(answer.map { "\"\(label($0))\"" } ?? "nothing"))") }
  }
  return (hits, misses, passed)
}

@MainActor
func run() async {
  // The size alone: a quarter turn either way when the app is the panel across, never for an upright app or a window.
  let upright = CGSize(width: 402, height: 874)
  check(appTurns(app: CGRect(x: 0, y: 0, width: 874, height: 402), upright: upright) == [270, 90], "the panel across is turned")
  check(appTurns(app: CGRect(x: 0, y: 0, width: 402, height: 874), upright: upright).isEmpty, "the panel upright is not")
  check(appTurns(app: CGRect(x: 79, y: 1, width: 663, height: 1180), upright: CGSize(width: 820, height: 1180)).isEmpty, "an iPhone app in a window on an iPad is not")
  check(appTurns(app: CGRect(x: 0, y: 0, width: 500, height: 500), upright: CGSize(width: 500, height: 500)).isEmpty, "a square panel tells nothing")

  for (name, want) in [("turn-right", 270), ("turn-left", 90), ("turn-upright", 0), ("turn-list", 0)] {
    guard let f = fixture(name) else { check(false, "\(name): no fixture"); continue }
    let root = f.tree[0]
    guard let app = frameOf(root) else { check(false, "\(name): no root frame"); continue }
    let turns = appTurns(app: app, upright: f.panel.points)
    check(turns.isEmpty == (want == 0), "\(name): the root \(app) is \(turns.isEmpty ? "upright" : "across")")
    // The host's word and the guest's own report agree with the turn, in Geometry.swift's terms.
    check(f.host.flatMap(turnOf(uiOrientation:)) == want, "\(name): the host's UI orientation \(f.host.map(String.init) ?? "none") is turn \(want)")
    check(f.guest == "rot\(want)", "\(name): the guest reports \(f.guest ?? "nothing")")
    var asked = 0
    let found = turns.isEmpty ? 0 : await confirmTurn(root, app: app, panel: f.panel, turns: turns, host: nil) { p in asked += 1; return f.hit(p) }
    check(found == want, "\(name): the turn the hits confirm is \(found.map(String.init) ?? "none"), not \(want)")
    check(asked <= 12, "\(name): \(asked) hits to confirm the turn")
    if !turns.isEmpty {
      // The host's word is tried first: all its probes answer, in as many hits as there are probes.
      var first = 0
      let withHost = await confirmTurn(root, app: app, panel: f.panel, turns: turns, host: f.host.flatMap(turnOf(uiOrientation:))) { p in first += 1; return f.hit(p) }
      check(withHost == want && first == turnProbes(root, app: app).count, "\(name): with the host's word, turn \(withHost.map(String.init) ?? "none") in \(first) hits")
      // The hits overrule a host that says the other turn, and either order of the turns finds the same one.
      let other = (want + 180) % 360
      let overruled = await confirmTurn(root, app: app, panel: f.panel, turns: turns.reversed(), host: other) { f.hit($0) }
      check(overruled == want, "\(name): against the host's \(other), the hits confirm \(overruled.map(String.init) ?? "none")")
      // An app with nothing to check against takes the host's word, or stays upright without it.
      let bare: [String: Any] = ["frame": root["frame"]!, "children": [[String: Any]]()]
      let hostOnly = await confirmTurn(bare, app: app, panel: f.panel, turns: turns, host: f.host.flatMap(turnOf(uiOrientation:))) { _ in nil }
      check(hostOnly == want, "\(name): with nothing to check, the host's turn")
      let nothing = await confirmTurn(bare, app: app, panel: f.panel, turns: turns, host: nil) { _ in nil }
      check(nothing == nil, "\(name): with nothing to check and no host, no turn")
      check(await stillTurned(root, app: app, panel: turned(f.panel, want), host: { nil }) { f.hit($0) }, "\(name): still turned \(want)")
      check(!(await stillTurned(root, app: app, panel: turned(f.panel, other), host: { nil }) { f.hit($0) }), "\(name): not turned \(other)")
    }
    // A tap by label lands on its element: every element the agent is shown, at its middle as drawn, turned to the panel.
    let ok = landed(f, turn: found ?? 0, f.tree)
    check(ok.misses.isEmpty, "\(name): taps that miss: \(ok.misses.joined(separator: "; "))")
    check(ok.hits >= 5, "\(name): only \(ok.hits) elements checked (\(ok.passed) smaller than the grid)")
    // Before (the panel's points taken for the app's): most of a turned app's taps went off the screen or elsewhere.
    if want != 0 {
      let before = landed(f, turn: 0, f.tree)
      check(before.hits < ok.hits / 2, "\(name): unturned, \(before.hits) of \(ok.hits) taps would land")
    }
    print("\(name): turn \(found.map(String.init) ?? "none") in \(asked) hits, \(ok.hits) taps land, \(ok.passed) passed by")
    if let out {
      try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
      try! JSONSerialization.data(withJSONObject: markedTurned(f.tree, found ?? 0), options: [.sortedKeys]).write(to: URL(fileURLWithPath: "\(out)/\(name).json"))
    }
  }
  // The host's other words: none is a quarter turn of the app.
  check(turnOf(uiOrientation: 0) == nil && turnOf(uiOrientation: 2) == nil, "the host's unknown and upside down are no turn")
  let plain: [[String: Any]] = [["frame": ["x": 0.0, "y": 0.0, "width": 402.0, "height": 874.0]]]
  check((markedTurned(plain, 0) as? [[String: Any]])?.first?["turned"] == nil, "an upright app is not marked")
  check(intValue((markedTurned(plain, 270) as? [[String: Any]])?.first?["turned"]) == 270, "a turned app is marked")

  print(failures == 0 ? "turn: all passed" : "turn: \(failures) failed")
  exit(failures == 0 ? 0 : 1)
}
Task { await run() }
RunLoop.main.run()
