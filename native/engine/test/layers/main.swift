// What the engine adds to a read (Layers.swift), checked with any Swift and no Simulator, on trees read from iOS 27.2:
//   swiftc -o /tmp/layers-test native/engine/Tree.swift native/engine/Layers.swift native/engine/test/layers/main.swift && /tmp/layers-test test/fixtures
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String) { if !ok { failures += 1; print("FAIL \(what)") } }
let folder = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "test/fixtures"
let display = CGSize(width: 402, height: 874)

/** A fixture as the phone gave it: without what Layers.swift says of it. */
func fixture(_ name: String) -> [[String: Any]] {
  func plain(_ node: [String: Any]) -> [String: Any] {
    var out = node
    out["covers"] = nil; out["loading"] = nil; out["behind"] = nil; out["pid"] = 100
    if let children = node["children"] as? [[String: Any]] { out["children"] = children.map(plain) }
    return out
  }
  let data = try! Data(contentsOf: URL(fileURLWithPath: "\(folder)/\(name).json"))
  return (try! JSONSerialization.jsonObject(with: data) as! [[String: Any]]).map(plain)
}
func all(_ tree: Any) -> [[String: Any]] {
  (tree as? [[String: Any]] ?? []).flatMap { [$0] + all($0["children"] ?? []) }
}
func covers(_ tree: Any) -> [Bool] { all(tree).compactMap { $0["covers"] as? Bool } }
func size(_ n: [String: Any]) -> CGFloat { frameOf(n).map { $0.width * $0.height } ?? 0 }
/** A phone whose touches beside a layer reach what is behind it: the smallest named element there. */
func through(_ tree: [[String: Any]]) -> (CGPoint) async -> [String: Any]? {
  { point in all(tree).filter { n in !((n["AXLabel"] as? String) ?? "").isEmpty && (n["AXUniqueId"] as? String) != "PopoverDismissRegion" && frameOf(n)?.contains(point) == true }.min { size($0) < size($1) } }
}
let region: [String: Any] = ["role": "AXGroup", "AXLabel": "dismiss popup", "AXUniqueId": "PopoverDismissRegion", "pid": 100, "frame": ["x": -402.0, "y": -874.0, "width": 1206.0, "height": 2622.0]]

@MainActor
func run() async {
  // In front or beside: as a touch beside it goes, never by its size (LIM-412).
  for name in ["ios27-half-sheet", "ios27-popover"] {
    check(covers(await withLayers(fixture(name), display: display) { _ in region }) == [true], "\(name): a touch beside it closes it, so it covers")
  }
  check(covers(await withLayers(fixture("ios27-locked-sheet"), display: display) { _ in nil }) == [true], "a sheet that must be answered: a touch beside it reaches nothing, so it covers")
  // The app itself, or a container as large as the screen, is no element behind the sheet that can be used.
  let locked = fixture("ios27-locked-sheet"), itself = locked[0].filter { $0.key != "children" }
  check(covers(await withLayers(locked, display: display) { _ in itself }) == [true], "an answer for the whole screen is not the element asked for")
  let beside = fixture("ios27-sheet-beside")
  check(covers(await withLayers(beside, display: display, hit: through(beside))) == [false], "a sheet that leaves the screen behind it usable does not cover")
  // The Home screen: a view three times the screen's size that is no dimming view, and icons with nameless parts.
  func at(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> [String: Any] { ["x": x, "y": y, "width": w, "height": h] }
  let icon: [String: Any] = ["role": "AXButton", "AXLabel": "Fitness", "pid": 100, "frame": at(28, 88, 68, 91), "children": [["role": "AXGroup", "pid": 100, "frame": at(30, 90, 64, 64)]]]
  let clock: [String: Any] = ["role": "AXStaticText", "AXLabel": "10:33 AM", "pid": 100, "frame": at(51, 22, 45, 20)]
  func home(_ large: [String: Any]) -> [[String: Any]] { [["role": "AXApplication", "AXLabel": " ", "pid": 100, "frame": at(0, 0, 402, 874), "children": [["role": "AXGroup", "pid": 100, "frame": at(0, 0, 402, 874), "children": [icon]], ["role": "AXGroup", "pid": 100, "frame": large], clock]]] }
  check(covers(await withLayers(home(at(0, 0, 1206, 2622)), display: display) { _ in nil }).isEmpty, "the Home screen has no layer in front")
  let seen = home(at(-402, -874, 1206, 2622))
  check(covers(await withLayers(seen, display: display, hit: through(seen))) == [false], "an icon whose parts have no name is asked too")
  var asked = 0
  _ = await withLayers(fixture("ios27-loading"), display: display) { _ in asked += 1; return nil }
  check(asked == 0, "a screen with nothing over it is asked nothing")

  // Drawn behind the part before it in the tree: the empty cart, with the catalogue on the glass.
  let shop = fixture("ios27-hidden-part")
  func hidden(_ tree: Any) -> [[String: Any]] { all(tree).filter { $0["behind"] as? Bool == true } }
  let list: [String: Any] = ["role": "AXGroup", "pid": 100, "frame": ["x": 0.0, "y": 196.0, "width": 402.0, "height": 582.0]]
  let cart = hidden(await withBehind(shop, display: display) { _ in list })
  check(cart.count == 1 && all(cart).contains { ($0["AXLabel"] as? String) == "Go Shopping" }, "the part whose places answer the list before it is behind it")
  let words = all(shop).first { ($0["AXLabel"] as? String)?.hasPrefix("Oh no!") == true }
  check(hidden(await withBehind(shop, display: display) { _ in words }).isEmpty, "one that answers for itself is in front")
  check(hidden(await withBehind(shop, display: display) { _ in nil }).isEmpty, "no answer says nothing")
  asked = 0
  _ = await withBehind(fixture("ios27-loading"), display: display) { _ in asked += 1; return nil }
  check(asked == 0, "a screen of one part is asked nothing")

  // Loading: SwiftUI's indicator by its trait and value (LIM-409), not a bar that says how far it is.
  let spinner: [String: Any] = ["role": "AXGenericElement", "AXLabel": "Signing in", "AXValue": "1", "traits": ["UpdatesFrequently", "Scrollable"], "frame": ["x": 119.0, "y": 428.0, "width": 164.0, "height": 47.0]]
  let follow: [String: Any] = ["role": "AXButton", "AXValue": "1", "traits": ["Button", "UpdatesFrequently"], "frame": ["x": 16.0, "y": 671.0, "width": 370.0, "height": 52.0]]
  let bar: [String: Any] = ["role": "AXGenericElement", "AXLabel": "Downloading", "AXValue": "17%", "traits": ["UpdatesFrequently"], "frame": ["x": 16.0, "y": 700.0, "width": 370.0, "height": 58.0]]
  let toggle: [String: Any] = ["role": "AXCheckBox", "AXLabel": "Airplane", "AXValue": "1", "traits": ["Button", "ToggleButton"], "frame": ["x": 16.0, "y": 200.0, "width": 370.0, "height": 52.0]]
  let kit: [String: Any] = ["role": "AXProgressIndicator", "AXLabel": "In progress", "frame": ["x": 190.0, "y": 900.0, "width": 20.0, "height": 20.0]]
  let (marked, places) = withLoading([["role": "AXApplication", "children": [spinner, follow, bar, toggle, kit]]], display: display)
  check(all(marked).map { $0["loading"] as? Bool ?? false } == [false, true, true, false, false, true], "the spinner, the button showing one and UIKit's indicator load; a bar with its percentage and a switch that is on do not")
  check(places.count == 2, "what is below the screen is in no one's sight")
  let upload: [String: Any] = ["role": "AXProgressIndicator", "AXLabel": "Upload", "AXValue": "45%"]
  check(!isLoading(upload) && isLoading(["role": "AXProgressIndicator", "AXValue": "1"]), "UIKit's bar says how far it is too; its indicator spins")

  // iOS's own processes: those that show a screen in an app, and those that start by themselves and show none.
  let shows = [("ContactsViewService", "com.apple.people-picker"), ("PhotosPicker", "com.apple.mobileslideshow.photo-picker"), ("com.apple.DocumentManager.Service", "com.apple.DocumentManager.Service"), ("EventKitUIRemoteUIExtension", "com.apple.calendar.EventKitUIRemoteUIService"), ("QuickLookUIExtension", "com.apple.quicklook.UIExtensionPoint"), ("SaveToFiles", "com.apple.ui-services")]
  for (name, point) in shows { check(showsScreen(name: name, point: point), "\(name) shows a screen in the app") }
  for name in ["SharingUIService", "SafariViewService", "MailCompositionService"] { check(showsScreen(name: name, point: nil), "\(name) is an app that does") }
  for (name, point) in [("GeneralMapsWidget", "com.apple.widgetkit-extension"), ("AlarmIntentsExtension", "com.apple.appintents-extension"), ("RemindersSpotlightIndexExtension", "com.apple.spotlight.index"), ("NLPLearnerExtension", "com.apple.mlhost.worker")] { check(!showsScreen(name: name, point: point), "\(name) shows none") }
  check(!showsScreen(name: "InputUI", point: nil), "the keyboard is none")

  // Another process's screen goes where the app has its empty view: the last of that size at the point that answered.
  func view(_ x: Double, _ y: Double, _ w: Double, _ h: Double, _ children: [[String: Any]] = []) -> [String: Any] { ["role": "AXGroup", "frame": ["x": x, "y": y, "width": w, "height": h], "children": children] }
  let app: [[String: Any]] = [["role": "AXApplication", "AXLabel": "A11", "frame": ["x": 0.0, "y": 0.0, "width": 402.0, "height": 874.0],
    "children": [view(0, 0, 402, 874, [["role": "AXButton", "AXLabel": "Share words", "frame": ["x": 16.0, "y": 440.0, "width": 370.0, "height": 46.0]]]), view(0, 0, 402, 874, [region, view(9, 501, 384, 364, [view(9, 501, 384, 364)])])]]]
  let found = emptyView(app, size: CGSize(width: 384, height: 364), scale: 1, at: CGPoint(x: 201, y: 743))
  check(found?.path == [0, 1, 1, 0] && found?.frame == CGRect(x: 9, y: 501, width: 384, height: 364), "the share sheet's view: \(String(describing: found))")
  check(emptyView(app, size: CGSize(width: 384, height: 364), scale: 1, at: CGPoint(x: 201, y: 200)) == nil, "not where the point is another's")
  let copy: [String: Any] = ["role": "AXButton", "AXLabel": "Copy", "frame": ["x": 24.0, "y": 260.0, "width": 74.0, "height": 74.0]]
  let sheet = moved(view(0, 0, 384, 364, [copy]), .zero, Placement(x: 9, y: 501, scale: 1))
  let whole = [inserting(sheet, into: app[0], [1, 1, 0])]
  check(all(whole).first { ($0["AXLabel"] as? String) == "Copy" }.flatMap(frameOf) == CGRect(x: 33, y: 761, width: 74, height: 74), "its button lies on the screen's points")
  check(nodeCount(whole) == nodeCount(app) + 2, "nothing of the app's went")
  // Its edges, by asking whose a point is, when the app has no view of its size.
  let edges = await measureHosted(inside: CGPoint(x: 201, y: 743), area: CGRect(origin: .zero, size: display)) { x, y in CGRect(x: 9, y: 501, width: 384, height: 364).contains(CGPoint(x: x, y: y)) }
  check(edges.map { abs($0.minX - 9) < 1 && abs($0.minY - 501) < 1 && abs($0.width - 384) < 2 && abs($0.height - 364) < 2 } == true, "its edges: \(String(describing: edges))")
}
await run()
print(failures == 0 ? "all checks passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
