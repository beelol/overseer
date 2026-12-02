import ExpoModulesCore

public final class OverseerInstanceModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OverseerInstance")
    Function("getInstanceLaunch") { () -> [String: Any] in
#if DEBUG && targetEnvironment(simulator)
      return Self.readLaunch(ProcessInfo.processInfo.arguments)
#else
      return ["status": "standard"]
#endif
    }
  }

  private static func readLaunch(_ arguments: [String]) -> [String: Any] {
    let allowed = Set(["--overseer-instance", "--overseer-host", "--overseer-port", "--overseer-fingerprint"])
    var values: [String: String] = [:]
    var sawOverseerArgument = false
    var index = 0
    while index < arguments.count {
      let key = arguments[index]
      if key.hasPrefix("--overseer-") {
        sawOverseerArgument = true
        guard allowed.contains(key), index + 1 < arguments.count, values[key] == nil else {
          return ["status": "invalid"]
        }
        values[key] = arguments[index + 1]
        index += 2
      }
      else { index += 1 }
    }
    if !sawOverseerArgument { return ["status": "standard"] }
    guard
      let instance = values["--overseer-instance"],
      let host = values["--overseer-host"],
      let portText = values["--overseer-port"], let port = Int(portText),
      let fingerprint = values["--overseer-fingerprint"],
      values.count == allowed.count
    else { return ["status": "invalid"] }
    return ["status": "development", "instance": instance, "host": host, "port": port, "fingerprint": fingerprint]
  }
}
