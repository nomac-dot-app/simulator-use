// What the last input started and is still on its way: something loading, or one of iOS's own screens. And the read's
// layers asked of the phone (Layers.swift).
import Foundation
@preconcurrency import FBControlCore
@preconcurrency import FBSimulatorControl

/** withLayers and withBehind with the phone's own hit tests. */
@MainActor
func withLayers(_ simulator: FBSimulator, _ tree: Any) async -> Any {
  let hit = { (point: CGPoint) async -> [String: Any]? in (await rawHit(simulator, Double(point.x), Double(point.y))).map { onScreen($0, at: point) } as? [String: Any] }
  return await withBehind(await withLayers(tree, display: display, hit: hit), display: display, hit: hit)
}

/** Where something was loading at the last read, and as the last input was sent: what spins all the time holds nothing up. */
var loadingNow: [CGRect] = []
private var loadingAtInput: [CGRect] = []
private var lastInputAt = Date.distantPast
private var processesAtInput: Set<pid_t> = []
/** The other processes whose screens were read since the last input. */
var hostedSinceInput: Set<pid_t> = []
/** What an input starts is waited for this long at most: a load, or one of iOS's own screens. */
let startedByInput: TimeInterval = 15

/** Called as an input is sent: what is on the screen and running now was not started by it. */
func noteInput() {
  loadingAtInput = loadingNow
  processesAtInput = phoneProcesses.children()
  hostedSinceInput = []
  lastInputAt = Date()
}
/** Whether a loading element at this place came with the last input. */
func cameWithInput(_ place: CGRect) -> Bool {
  Date().timeIntervalSince(lastInputAt) < startedByInput && !loadingAtInput.contains { $0.insetBy(dx: -4, dy: -4).intersects(place) }
}
/** What kind of extension an executable is, from its bundle's Info.plist (nil: an app); read once each. */
private var extensionPoints: [String: String] = [:]
private func extensionPoint(_ path: String) -> String? {
  if let known = extensionPoints[path] { return known.isEmpty ? nil : known }
  let info = NSDictionary(contentsOfFile: ((path as NSString).deletingLastPathComponent as NSString).appendingPathComponent("Info.plist"))
  let point = (info?["NSExtension"] as? [String: Any])?["NSExtensionPointIdentifier"] as? String ?? (info?["EXAppExtensionAttributes"] as? [String: Any])?["EXExtensionPointIdentifier"] as? String ?? ""
  extensionPoints[path] = point
  return point.isEmpty ? nil : point
}
/**
 * iOS's own screens that the last input started and that have shown nothing yet, by their process's name: a picker or a
 * share sheet is another process, and the first time it takes 1 to 5 s from its start to its first picture with nothing
 * moving meanwhile. Only those that show one in an app count (showsScreen), and none after it ended.
 */
func startingScreens() -> [String] {
  guard Date().timeIntervalSince(lastInputAt) < startedByInput else { return [] }
  return phoneProcesses.children().subtracting(processesAtInput).subtracting(hostedSinceInput).compactMap { pid in
    let path = processPath(Int(pid))
    guard let inside = path.range(of: "/RuntimeRoot/") else { return nil }
    let own = path[inside.upperBound...], name = processName(Int(pid))
    guard isHost(name), own.contains(".appex/") || own.hasPrefix("Applications/") else { return nil }
    return showsScreen(name: name, point: extensionPoint(path)) ? name : nil
  }.sorted()
}
