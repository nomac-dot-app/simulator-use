// Screens another process draws inside the frontmost app: the photo, file, contact, font and colour pickers, the share
// sheet, Safari inside an app, the calendar's event editor, Quick Look's document.
//
// Accessibility gives the frontmost app's tree without them (the app has an empty view where they are), so a read listed
// the screen behind and a step found nothing to tap (LIM-410, December 19, 2026). A hit test does know them: it answers
// with the element the other process has at that point. So a few points of the screen are asked whose they are, and each
// other process found is read as the app is: whole, from its application element (the translator's request for an
// application by pid), 30 to 120 ms on iOS 27.2. Its tree then goes into the app's, at the empty view that shows it, with
// its frames moved there: a full screen process has the screen's points, a card its own from its own top left (the share
// sheet: 384 by 364 at 9, 501).
import Foundation
import AppKit
import ObjectiveC
@preconcurrency import FBControlCore
@preconcurrency import FBSimulatorControl

private typealias FrontmostIMP = @convention(c) (AnyObject, Selector, UInt32, NSString?) -> AnyObject?
private typealias SendIMP = @convention(c) (AnyObject, Selector, AnyObject) -> AnyObject?
/** The process the next frontmost read gives the tree of, in place of the frontmost app (nil: the frontmost app). */
private var readInstead: pid_t? = nil
private var frontmostHooked = false

/**
 * FBSimulatorControl reads an application only as the frontmost one, so the translator's answer to "which app is in front"
 * is given here while readInstead is set: the application element of that process, asked with the read's own token (it
 * routes the request to this Simulator).
 */
private func hookFrontmost() -> Bool {
  if frontmostHooked { return true }
  let selector = NSSelectorFromString("frontmostApplicationWithDisplayId:bridgeDelegateToken:")
  guard let translator: AnyClass = NSClassFromString("AXPTranslator"), let method = class_getInstanceMethod(translator, selector) else { return false }
  let original = unsafeBitCast(method_getImplementation(method), to: FrontmostIMP.self)
  let block: @convention(block) (AnyObject, UInt32, NSString?) -> AnyObject? = { translator, display, token in
    guard let pid = readInstead else { return original(translator, selector, display, token) }
    return applicationElement(translator, pid: pid, token: token)
  }
  method_setImplementation(method, imp_implementationWithBlock(block))
  frontmostHooked = true
  return true
}

/** The translator's request for an application by its pid (type 1), as the translation object of its root element. */
private func applicationElement(_ translator: AnyObject, pid: pid_t, token: NSString?) -> AnyObject? {
  guard let requestClass = NSClassFromString("AXPTranslatorRequest") as? NSObject.Type, let objectClass = NSClassFromString("AXPTranslationObject") as? NSObject.Type else { return nil }
  // The token travels on the request's translation object; without one the request reaches no Simulator.
  let carrier = objectClass.init()
  carrier.setValue(token, forKey: "bridgeDelegateToken"); carrier.setValue(pid, forKey: "pid")
  let request = requestClass.init()
  request.setValue(1, forKey: "requestType"); request.setValue(carrier, forKey: "translation"); request.setValue(["pid": pid] as NSDictionary, forKey: "parameters")
  let send = NSSelectorFromString("sendTranslatorRequest:")
  guard let method = class_getInstanceMethod(type(of: translator), send) else { return nil }
  let response = unsafeBitCast(method_getImplementation(method), to: SendIMP.self)(translator, send, request) as? NSObject
  guard let root = response?.value(forKey: "resultData") as? NSObject, root.isKind(of: objectClass) else { return nil }
  root.setValue(token, forKey: "bridgeDelegateToken")
  return root
}

/** The whole tree of one of the phone's processes, in its own points; nil when it has none (or is gone). */
@MainActor
func processTree(_ simulator: FBSimulator, pid: Int, keys: Set<FBAXKeys>) async -> [String: Any]? {
  guard hookFrontmost() else { return nil }
  readInstead = pid_t(pid)
  defer { readInstead = nil }
  guard let element = try? await frontmostElement(simulator, reload: false) else { return nil }
  defer { element.close() }
  guard let read = try? element.serialize(with: FBAccessibilityRequestOptions(nestedFormat: true, keys: keys)).elements else { return nil }
  let tree = withDefaults(read)
  guard let root = (tree as? [[String: Any]])?.first ?? (tree as? [String: Any]), intValue(root["pid"]) == pid else { return nil }
  return root
}

/** The path of a process's executable: a Simulator's processes are processes of the Mac. */
func processPath(_ pid: Int) -> String {
  var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
  guard proc_pidpath(pid_t(pid), &path, UInt32(path.count)) > 0 else { return "" }
  return String(cString: path)
}
func processName(_ pid: Int) -> String { (processPath(pid) as NSString).lastPathComponent }
/**
 * Processes whose elements are not a screen of their own inside the app: SpringBoard (the status bar, a banner), and a web
 * page's (read from the page, src/web, or by webScan).
 */
func isHost(_ name: String) -> Bool { !name.isEmpty && name != "SpringBoard" && !name.hasPrefix("com.apple.WebKit") }

/** Where another process's screen was last found: how its own points (from its root's origin) go to the screen's. */
var lastHosted: [Int: (origin: CGPoint, placement: Placement)] = [:]

/**
 * The points asked, as shares of the screen: down its middle, and at both sides halfway. Every one of these screens but
 * a small control covers one of them (the share sheet covers the lower four of the middle ones).
 */
let hostedProbes: [(x: Double, y: Double)] = [(0.5, 0.1), (0.5, 0.25), (0.5, 0.4), (0.5, 0.55), (0.5, 0.7), (0.5, 0.85), (0.5, 0.94), (0.15, 0.5), (0.85, 0.5)]

/** A read asks this long at most: a hit is 4 ms on a warm phone, and can take seconds right after a boot. */
let hostedTime: TimeInterval = 1
/** Processes whose place was not found, and when: not measured again at once (it takes some 40 hits). */
private var notPlaced: [Int: Date] = [:]
let notPlacedRetry: TimeInterval = 2

/** A hit on another process's screen comes in that process's points: onto the screen, as its tree was. */
func hostedOnScreen(_ hit: [String: Any]) -> [String: Any]? {
  guard let pid = intValue(hit["pid"]), let at = lastHosted[pid] else { return nil }
  return moved(hit, at.origin, at.placement)
}

/**
 * The app's tree with every screen another process shows in it. A process that shows one but has no tree yet (it is
 * still starting) is said in the read's report, and so is one whose place was not found (its elements are left out: a
 * tap at frames that are not the screen's would hit something else).
 */
@MainActor
func withHostedScreens(_ simulator: FBSimulator, _ tree: Any, keys: Set<FBAXKeys>) async -> Any {
  guard var roots = tree as? [[String: Any]], let app = roots.first, let screen = frameOf(app), screen.width > 0, let appPid = intValue(app["pid"]) else { return tree }
  let start = Date()
  let area = display.width > 0 ? CGRect(origin: .zero, size: display) : screen
  // SpringBoard is in front on the Home screen too, where widgets and icons are other processes': only when it shows
  // something over an app (that app's card is in its tree) is another process there a screen.
  if ((app["AXLabel"] as? String) ?? "").trimmingCharacters(in: .whitespaces).isEmpty, !hasCard(app) { lastHosted = [:]; return tree }
  var hits: [Int: [(at: CGPoint, hit: [String: Any])]] = [:], order: [Int] = []
  var late: Bool { Date().timeIntervalSince(start) > hostedTime }
  for probe in hostedProbes where !late {
    let point = CGPoint(x: area.width * probe.x, y: area.height * probe.y)
    guard let hit = await rawHit(simulator, point.x, point.y), let pid = intValue(hit["pid"]), pid > 0, pid != appPid else { continue }
    if hits[pid] == nil { order.append(pid) }
    hits[pid, default: []].append((point, hit))
  }
  var places: [Int: (origin: CGPoint, placement: Placement)] = [:], report: [[String: Any]] = []
  for pid in order {
    let name = processName(pid)
    guard isHost(name), let seen = hits[pid] else { continue }
    var said: [String: Any] = ["process": name, "pid": pid, "points": seen.count]
    defer { report.append(said) }
    guard let root = await processTree(simulator, pid: pid, keys: keys), let own = frameOf(root), own.width > 0, own.height > 0 else { said["state"] = "no tree"; continue }
    // The app in a window (an iPhone app on an iPad): what it shows is scaled as the app is.
    let window = lastPlacement.flatMap { $0.pid == appPid ? $0.placement : nil } ?? .identity
    var place: Placement? = nil, path: [Int]? = nil
    if let view = emptyView(roots, size: own.size, scale: window.scale, at: seen[0].at) {
      place = Placement(x: view.frame.minX, y: view.frame.minY, scale: window.scale); path = view.path
    } else if abs(own.width * window.scale - screen.width) <= 1.5, abs(own.height * window.scale - screen.height) <= 1.5 {
      place = Placement(x: screen.minX, y: screen.minY, scale: window.scale)
    } else if Date().timeIntervalSince(notPlaced[pid] ?? .distantPast) > notPlacedRetry, let edges = await measureHosted(inside: seen[0].at, area: area, mine: { x, y in late ? false : intValue(await rawHit(simulator, x, y)?["pid"]) == pid }), abs(edges.width - own.width * window.scale) <= 4, abs(edges.height - own.height * window.scale) <= 4 {
      place = Placement(x: edges.minX, y: edges.minY, scale: window.scale)
    }
    if place != nil { notPlaced[pid] = nil } else if Date().timeIntervalSince(notPlaced[pid] ?? .distantPast) > notPlacedRetry { notPlaced[pid] = Date() }
    guard let place else { said["state"] = "not placed"; said["size"] = rectArray(own); hostedSinceInput.insert(pid_t(pid)); continue }
    places[pid] = (own.origin, place)
    var shown = moved(root, own.origin, place)
    // Its root says it is another process's screen, not an application beside the app's.
    shown["role"] = "AXGroup"; shown["hosted_by"] = name
    said["state"] = hasText(shown) ? "read" : "empty"; said["nodes"] = nodeCount(shown)
    if hasText(shown) { hostedSinceInput.insert(pid_t(pid)) }
    if let path { roots[path[0]] = inserting(shown, into: roots[path[0]], path.dropFirst()) }
    else { var first = roots[0]; first["children"] = ((first["children"] as? [Any]) ?? []) + [shown]; roots[0] = first }
  }
  lastHosted = places
  if !report.isEmpty { lastReadReport["hosted"] = report; lastReadReport["hosted_ms"] = ms(start) }
  return roots
}
