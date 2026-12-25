// An app turned on a one-screen phone: an iPhone app that turns itself to landscape (requestGeometryUpdate, or landscape
// alone in its Info.plist) while the phone stays upright. Nothing here needs a Simulator (test/turn checks it on reads of
// one app turned right, turned left and kept upright, with what the phone answered at every point of a 20-point grid).
//
// What the phone gives, measured on iOS 27.2's iPhone 17 Pro (402x874 points), December 25, 2026, with an app whose page
// turns itself right (.landscapeRight) or left (.landscapeLeft):
// - The screen's buffer stays the panel's own upright pixels, the app drawn turned on it: turned right, the app's top is
//   at the panel's right edge (its point x, y on the panel's 402 - y, x); turned left, at its left edge (y, 874 - x).
// - The app's root and its windows are 874x402, and every element is in the app's own turned points: "Far right" at
//   764,111, off the panel. A tap by label sent those numbers as the panel's points, and nothing happened.
// - A hit test takes the panel's own upright points and answers in the app's turned points (SpringBoard's elements, the
//   Dynamic Island, in the panel's upright points, as on a Duo's turned screen: Folds.swift).
// - Taps, a scroll's drag and a slider's drag sent at the panel's points the turn gives landed: Far right, Far left and
//   Middle each way, the list scrolled 169 points, the slider went from 0.2 to 0.81.
// - The guest's own display report (AXe 2.0's ActivePanelReader, a process in the phone) says the panel's turn:
//   currentOrientation rot270 turned right, rot90 left, rot0 upright, the turns of Geometry.swift; and CoreSimulator's
//   host side says it at once in the screen's UI orientation: 4 turned right, 3 left, 1 upright.
// So a turned app is handled as a Duo's turned screen is (Geometry.swift): the screen takes the turn, the agent's points,
// frames and screenshots are as the app is drawn, and hits and touches are turned to the panel's points on their way.
import Foundation
import CoreGraphics

/**
 * The turns that put an app of this frame on the panel (its upright points): a quarter either way when it is the panel
 * across (874x402 on a 402x874 panel), none when it is the panel itself, or anything else (an iPhone app in a window on an
 * iPad).
 */
func appTurns(app: CGRect, upright: CGSize) -> [Int] {
  guard upright.width > 0, abs(upright.width - upright.height) >= 1, abs(app.minX) < 1, abs(app.minY) < 1,
        abs(app.width - upright.height) < 1, abs(app.height - upright.width) < 1 else { return [] }
  return [270, 90]
}

/** The turn CoreSimulator's host side gives for a screen's UI orientation (measured: 1 upright, 3 turned left, 4 right). */
func turnOf(uiOrientation: UInt32) -> Int? {
  switch uiOrientation {
  case 1: return 0
  case 3: return 90
  case 4: return 270
  default: return nil
  }
}

/** An element a turn is checked against: its frame in the app's points, and its words when it has some. */
struct TurnProbe {
  let label: String
  let frame: CGRect
}

/**
 * Up to six of the app's leaves, those with words first, spread from top to bottom and away from the app's middle (a
 * quarter turn either way puts the app's middle on the same point of the panel): what a turn is checked against.
 */
func turnProbes(_ root: [String: Any], app: CGRect) -> [TurnProbe] {
  var named: [TurnProbe] = [], plain: [TurnProbe] = []
  func walk(_ n: [String: Any]) {
    let kids = (n["children"] as? [[String: Any]]) ?? []
    if kids.isEmpty, let f = frameOf(n), f.width >= 4, f.height >= 4, f.width < app.width * 0.8, f.height < app.height * 0.5,
       app.insetBy(dx: 2, dy: 2).contains(CGPoint(x: f.midX, y: f.midY)), hypot(f.midX - app.midX, f.midY - app.midY) > 24 {
      let label = ((n["AXLabel"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if label.isEmpty { plain.append(TurnProbe(label: "", frame: f)) } else { named.append(TurnProbe(label: label, frame: f)) }
    }
    kids.forEach(walk)
  }
  walk(root)
  func spread(_ list: [TurnProbe], _ count: Int) -> [TurnProbe] {
    let sorted = list.sorted { $0.frame.midY != $1.frame.midY ? $0.frame.midY < $1.frame.midY : $0.frame.midX < $1.frame.midX }
    guard sorted.count > count, count > 1 else { return Array(sorted.prefix(count)) }
    return (0..<count).map { sorted[$0 * (sorted.count - 1) / (count - 1)] }
  }
  let words = spread(named, 4)
  return words + spread(plain, 6 - words.count)
}

/** Whether a hit (its frame in the app's points) is the probe: the same frame to two points, and its words if it has some. */
func isTurnProbe(_ hit: [String: Any]?, _ probe: TurnProbe) -> Bool {
  guard let hit, let f = frameOf(hit) else { return false }
  if !probe.label.isEmpty, ((hit["AXLabel"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines) != probe.label { return false }
  return abs(f.minX - probe.frame.minX) <= 2 && abs(f.minY - probe.frame.minY) <= 2 && abs(f.width - probe.frame.width) <= 2 && abs(f.height - probe.frame.height) <= 2
}

/** The panel with a turn. */
func turned(_ panel: ScreenGeometry, _ turn: Int) -> ScreenGeometry {
  var g = panel
  g.rotation = turn
  return g
}

/**
 * Which of the turns the app is drawn in. Each probe's middle in the app's points is turned to the panel's points by a turn
 * and hit there (hit takes the panel's upright points): the turn every probe answers to, else the one most answer to.
 * The host's word (turnOf) is tried first, and decides alone when no hit tells (an app with nothing to check against,
 * a game drawn in one view) or both turns are answered alike; nil when neither says.
 */
func confirmTurn(_ root: [String: Any], app: CGRect, panel: ScreenGeometry, turns: [Int], host: Int?, hit: (CGPoint) async -> [String: Any]?) async -> Int? {
  let said = host.flatMap { turns.contains($0) ? $0 : nil }
  let probes = turnProbes(root, app: app)
  guard !probes.isEmpty else { return said }
  var best: (turn: Int, score: Int)? = nil, tie = false
  for turn in said.map({ s in [s] + turns.filter { $0 != s } }) ?? turns {
    let g = turned(panel, turn)
    var score = 0
    for probe in probes where isTurnProbe(await hit(g.nativePoint(CGPoint(x: probe.frame.midX, y: probe.frame.midY))), probe) { score += 1 }
    if score == probes.count { return turn }
    if score > (best?.score ?? 0) { best = (turn, score); tie = false } else if score > 0 && score == best?.score { tie = true }
  }
  return tie || best == nil ? said : best?.turn
}

/** Whether the app is still drawn as it was: its first probe answers at its point turned (one hit); without one, the host's word. */
func stillTurned(_ root: [String: Any], app: CGRect, panel: ScreenGeometry, host: () async -> Int?, hit: (CGPoint) async -> [String: Any]?) async -> Bool {
  guard let probe = turnProbes(root, app: app).first else { return await host() == panel.rotation }
  return isTurnProbe(await hit(panel.nativePoint(CGPoint(x: probe.frame.midX, y: probe.frame.midY))), probe)
}

/** The tree with its root marked turned (the app's turn on the panel), for simulator-use's look. */
func markedTurned(_ tree: Any, _ turn: Int) -> Any {
  guard turn != 0, var roots = tree as? [[String: Any]], !roots.isEmpty else { return tree }
  roots[0]["turned"] = turn
  return roots
}
