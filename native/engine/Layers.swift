// What a read of the screen says beyond its elements: which presented layer takes the touches of what is behind it, what is
// loading, and where a screen another process draws lies in the app that shows it. The phone is asked through a closure, so
// all of it is checked without one (test/layers).
import Foundation

// MARK: In front, or beside

/**
 * Whether a node is the view UIKit lays over the whole screen behind something it presents: a popover's or a half sheet's
 * "dismiss popup" region (its id is the same in every language), or a sheet's dimming view, unnamed, three times the
 * screen's size each way and around it (the Home screen has a view of that size too, from its top left corner on).
 */
func isDimming(_ node: [String: Any], screen: CGRect) -> Bool {
  if (node["AXUniqueId"] as? String) == "PopoverDismissRegion" { return true }
  guard !hasText(node), let f = frameOf(node) else { return false }
  return f.width >= screen.width * 2.5 && f.height >= screen.height * 2.5 && abs(f.midX - screen.midX) <= screen.width * 0.25 && abs(f.midY - screen.midY) <= screen.height * 0.25
}

/**
 * Each layer presented over the screen with "covers" on its dimming view: whether a touch beside the layer reaches what is
 * behind it. Its size does not say it (LIM-412, December 19, 2026): a half sheet, 386 by 451 points of an iPhone's screen,
 * takes every touch, and a small sheet that leaves the app behind usable has the same dimming view. So the elements behind
 * that can be seen beside the layer, three at most, are asked by a hit test each: one that answers is usable, and where
 * none does the layer is all there is to tap. The last layer is asked first; those before one that covers are covered.
 */
@MainActor
func withLayers(_ tree: Any, display: CGSize, hit: (CGPoint) async -> [String: Any]?) async -> Any {
  guard var roots = tree as? [[String: Any]], let app = roots.first, let screen = frameOf(app), screen.width > 0 else { return tree }
  let area = display.width > 0 ? CGRect(origin: .zero, size: display).intersection(screen) : screen
  // The tree in order: each dimming view with the box of what it was presented with, and the elements with words.
  var layers: [(path: [Int], order: Int, box: CGRect)] = [], words: [(order: Int, node: [String: Any], frame: CGRect)] = [], order = 0
  /** Whether the node or one under it is named: the innermost named ones count (an app's icon on the Home screen has parts with no name). */
  @discardableResult func walk(_ node: [String: Any], _ path: [Int]) -> Bool {
    order += 1
    let mine = order, children = (node["children"] as? [[String: Any]]) ?? []
    var named = false
    for (i, child) in children.enumerated() {
      if isDimming(child, screen: screen) {
        let presented = children[(i + 1)...].filter(hasText).compactMap(frameOf).map { $0.intersection(area) }.filter { !$0.isNull && $0.width > 0 }
        if let first = presented.first { layers.append((path + [i], order + 1, presented.dropFirst().reduce(first) { $0.union($1) })) }
      }
      if walk(child, path + [i]) { named = true }
    }
    guard !named else { return true }
    guard !((node["AXLabel"] as? String) ?? "").trimmingCharacters(in: .whitespaces).isEmpty else { return false }
    if let f = frameOf(node), f.width >= 4, f.height >= 4, area.contains(CGPoint(x: f.midX, y: f.midY)) { words.append((mine, node, f)) }
    return true
  }
  for (i, root) in roots.enumerated() { walk(root, [i]) }
  guard !layers.isEmpty else { return tree }
  for layer in layers.reversed() {
    // The screen has one of its own, before all it shows: with nothing behind it, it is no layer.
    guard words.contains(where: { $0.order < layer.order }) else { continue }
    // Behind it and in sight beside it, the farthest from the layer first (what lies at its edge may be under its shadow).
    let distance = { (f: CGRect) in max(layer.box.minY - f.midY, f.midY - layer.box.maxY, layer.box.minX - f.midX, f.midX - layer.box.maxX) }
    let behind = words.filter { $0.order < layer.order && distance($0.frame) > 4 && !isDimming($0.node, screen: screen) }.sorted { distance($0.frame) > distance($1.frame) }.prefix(3)
    var covers = true
    for one in behind {
      let point = CGPoint(x: one.frame.midX, y: one.frame.midY)
      guard let answer = await hit(point) else { continue }
      // What answers for the whole screen (the app, the sheet's own container) is not the element asked for.
      let whole = frameOf(answer).map { $0.width * $0.height >= screen.width * screen.height * 0.9 } ?? true
      if !isDimming(answer, screen: screen), !whole || sameElement(one.node, answer), intValue(answer["pid"]) == intValue(one.node["pid"]) { covers = false; break }
    }
    roots[layer.path[0]] = setting(roots[layer.path[0]], layer.path.dropFirst(), "covers", covers)
    if covers { break }
  }
  return roots
}

private func setting(_ node: [String: Any], _ path: ArraySlice<Int>, _ key: String, _ value: Any) -> [String: Any] {
  var out = node
  guard let next = path.first else { out[key] = value; return out }
  guard var children = node["children"] as? [[String: Any]], children.indices.contains(next) else { return node }
  children[next] = setting(children[next], path.dropFirst(), key, value)
  out["children"] = children
  return out
}

// MARK: Out of sight

/** Whether an element, or one under it, has something to read: a container's own name (a "Toolbar" group) is none (readable, snapshot.ts). */
private func readable(_ node: [String: Any]) -> Bool {
  let role = node["role"] as? String ?? ""
  if !["", "AXGroup", "AXApplication", "AXScrollArea", "AXWindow", "AXTabGroup", "AXSegmentedControl"].contains(role), ["AXLabel", "AXUniqueId"].contains(where: { !((node[$0] as? String) ?? "").isEmpty }) { return true }
  return ((node["children"] as? [[String: Any]]) ?? []).contains(where: readable)
}
/**
 * The tree with "behind" on a large part that is not on the glass though it comes after the one that is. An app that keeps
 * its screens in one container may have them in an order that is not the one they are drawn in (Sauce Labs' demo app:
 * the empty cart's view after the catalogue's, the catalogue shown; December 19, 2026), and by the order and the size the
 * later one was taken for a screen in front. So it is asked: where it has its largest words, three places at most, a
 * touch reaches an element of its own, or at two of them or more one of the part before it, and then it is behind that.
 */
@MainActor
func withBehind(_ tree: Any, display: CGSize, hit: (CGPoint) async -> [String: Any]?) async -> Any {
  guard var roots = tree as? [[String: Any]], let app = roots.first, let screen = frameOf(app), screen.width > 0 else { return tree }
  let area = display.width > 0 ? CGRect(origin: .zero, size: display).intersection(screen) : screen
  let size = { (f: CGRect) in f.isNull ? 0 : Double(f.width * f.height) }, whole = size(area)
  func all(_ node: [String: Any]) -> [[String: Any]] { [node] + ((node["children"] as? [[String: Any]]) ?? []).flatMap(all) }
  // Where the tree first has more than one part with words, the place where a later part counts as a screen in front
  // (coveringPart, src/look/snapshot.ts). Nowhere deeper: what a map shows over itself answers as the map does.
  var level = roots, path: [Int] = []
  while true {
    let parts = level.enumerated().filter { readable($0.element) }
    if parts.count != 1 || path.count > 60 { break }
    path.append(parts[0].offset); level = (parts[0].element["children"] as? [[String: Any]]) ?? []
  }
  guard !path.isEmpty else { return tree }
  let large = level.enumerated().compactMap { i, child in frameOf(child).map { (i: i, node: child, frame: $0.intersection(area)) } }.filter { size($0.frame) >= whole * 0.5 && readable($0.node) }
  let pairs = large.dropFirst().compactMap { later -> (path: [Int], part: [String: Any], before: [[String: Any]])? in
    let before = large.filter { $0.i < later.i && size($0.frame.intersection(later.frame)) >= size($0.frame) * 0.8 }
    return before.isEmpty ? nil : (path + [later.i], later.node, before.map(\.node))
  }
  for pair in pairs {
    let own = all(pair.part), others = pair.before.flatMap(all)
    let words = own.filter { (($0["children"] as? [Any]) ?? []).isEmpty && !(($0["AXLabel"] as? String) ?? "").isEmpty }.compactMap { n in frameOf(n) }.filter { $0.width >= 4 && $0.height >= 4 && area.contains(CGPoint(x: $0.midX, y: $0.midY)) }
    var elsewhere = 0
    for f in words.sorted(by: { size($0) > size($1) }).prefix(3) {
      guard let answer = await hit(CGPoint(x: f.midX, y: f.midY)) else { continue }
      if own.contains(where: { sameElement($0, answer) }) { elsewhere = 0; break }
      if others.contains(where: { sameElement($0, answer) }) { elsewhere += 1 }
    }
    if elsewhere >= 2 { roots[pair.path[0]] = setting(roots[pair.path[0]], pair.path.dropFirst(), "behind", true) }
  }
  return roots
}

// MARK: Loading

/** Roles that say something is loading. */
let loadingRoles: Set<String> = ["AXProgressIndicator", "AXBusyIndicator"]
/**
 * Whether an element says it is loading: UIKit's indicator by its role, and what has the trait "updates frequently" with
 * the value 1, an activity indicator's own value while it spins. SwiftUI's ProgressView is the second on iOS 27 (an
 * AXGenericElement, or the button it is the label of; LIM-409, December 19, 2026), so the role alone missed it. A bar
 * that says how far it is has a percentage there.
 */
func isLoading(_ node: [String: Any]) -> Bool {
  let value = node["AXValue"].map { "\($0)" } ?? ""
  if loadingRoles.contains(node["role"] as? String ?? "") { return value.isEmpty || value == "1" }
  guard let traits = node["traits"] as? [String], traits.contains("UpdatesFrequently") else { return false }
  return value == "1"
}
/** The tree with "loading" on every element that is, and the places of those on the display. */
func withLoading(_ tree: Any, display: CGSize) -> (tree: Any, places: [CGRect]) {
  var places: [CGRect] = []
  func walk(_ any: Any) -> Any {
    if let list = any as? [Any] { return list.map(walk) }
    guard var node = any as? [String: Any] else { return any }
    if isLoading(node) {
      node["loading"] = true
      if let f = frameOf(node), f.width > 0, f.maxX > 0, f.maxY > 0, display.width == 0 || (f.minX < display.width && f.minY < display.height) { places.append(f) }
    }
    if let children = node["children"] { node["children"] = walk(children) }
    return node
  }
  return (walk(tree), places)
}

// MARK: One of iOS's own screens

/**
 * Whether one of iOS's own processes shows a screen in an app, by its name and, for an extension, its extension point: a
 * picker, a view service, the share sheet, a preview. Most of its extensions show none there (widgets, intents, what
 * feeds Spotlight or a machine's learning), and they start by themselves at any time.
 */
func showsScreen(name: String, point: String?) -> Bool {
  let kinds = ["picker", "viewservice", "uiservice", "uiextension", "remoteui", "remoteview", "documentmanager.service", "share-services", "sharingui", "quicklook.preview", "contact-view", "product-page", "compose-review", "compositionservice", "photo-editing", "translation-ui", "ui-services"]
  let said = [name, point ?? ""].map { $0.lowercased() }
  return kinds.contains { kind in said.contains { $0.contains(kind) } }
}

// MARK: Another process's screen in the app's tree

/** A node's frames moved from a process's own points onto the screen. */
func moved(_ node: [String: Any], _ from: CGPoint, _ p: Placement) -> [String: Any] {
  placed(node, Placement(x: p.x - from.x * p.scale, y: p.y - from.y * p.scale, scale: p.scale))
}
/**
 * The empty view of the app that shows a screen of this size at this point: the last one in the tree (what is presented
 * last comes last), as the path of children to it. size is in the hosted screen's own points, scale those points' size
 * on the screen.
 */
func emptyView(_ roots: [[String: Any]], size: CGSize, scale: Double, at point: CGPoint) -> (path: [Int], frame: CGRect)? {
  var found: (path: [Int], frame: CGRect)? = nil
  func walk(_ node: [String: Any], _ path: [Int]) {
    let children = (node["children"] as? [[String: Any]]) ?? []
    if children.isEmpty, path.count > 1, !hasText(node), let f = frameOf(node), abs(f.width - size.width * scale) <= 1.5, abs(f.height - size.height * scale) <= 1.5, f.insetBy(dx: -1, dy: -1).contains(point) { found = (path, f) }
    for (i, child) in children.enumerated() { walk(child, path + [i]) }
  }
  for (i, root) in roots.enumerated() { walk(root, [i]) }
  return found
}

func inserting(_ child: [String: Any], into node: [String: Any], _ path: ArraySlice<Int>) -> [String: Any] {
  var out = node
  var children = (node["children"] as? [[String: Any]]) ?? []
  if let next = path.first, children.indices.contains(next) { children[next] = inserting(child, into: children[next], path.dropFirst()) }
  else { children.append(child) }
  out["children"] = children
  return out
}

/** Whether SpringBoard's tree has an app's card: it is showing something over that app. */
func hasCard(_ node: [String: Any]) -> Bool {
  if let id = node["AXUniqueId"] as? String, id.hasPrefix("card:") { return true }
  return ((node["children"] as? [[String: Any]]) ?? []).contains(where: hasCard)
}

/** The box of the screen that answers for this process around a point of it, each edge to half a point. */
@MainActor
func measureHosted(inside p: CGPoint, area: CGRect, mine: (Double, Double) async -> Bool) async -> CGRect? {
  /** From a point that is the process's towards an edge of the screen: the last one that is. */
  func edge(_ from: Double, _ to: Double, _ ask: (Double) async -> Bool) async -> Double {
    if await ask(to) { return to }
    var inside = from, outside = to
    while abs(outside - inside) > 0.5 { let middle = (inside + outside) / 2; if await ask(middle) { inside = middle } else { outside = middle } }
    return inside
  }
  let left = await edge(p.x, area.minX) { await mine($0, p.y) }, right = await edge(p.x, area.maxX - 0.5) { await mine($0, p.y) }
  let top = await edge(p.y, area.minY) { await mine(p.x, $0) }, bottom = await edge(p.y, area.maxY - 0.5) { await mine(p.x, $0) }
  guard right > left, bottom > top else { return nil }
  return CGRect(x: left, y: top, width: right - left, height: bottom - top)
}
