import Foundation

/// Runs a command line tool and gives its standard output; throws on a non-zero exit or a timeout.
enum Run {
  struct Failure: Error, CustomStringConvertible { var description: String }

  static func output(_ executable: String, _ arguments: [String], environment: [String: String]? = nil,
                     timeout: TimeInterval = 30) throws -> Data {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    if let environment { process.environment = ProcessInfo.processInfo.environment.merging(environment) { $1 } }
    let out = Pipe(), err = Pipe()
    process.standardOutput = out
    process.standardError = err
    process.standardInput = FileHandle.nullDevice
    let done = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in done.signal() }
    try process.run()
    // Read while it runs: a full pipe would stall it.
    var output = Data()
    let reader = DispatchQueue(label: "lobehub.run.read")
    let read = DispatchGroup()
    read.enter()
    reader.async {
      output = out.fileHandleForReading.readDataToEndOfFile()
      read.leave()
    }
    if done.wait(timeout: .now() + timeout) == .timedOut {
      process.terminate()
      throw Failure(description: "\((executable as NSString).lastPathComponent) timed out")
    }
    read.wait()
    guard process.terminationStatus == 0 else {
      let message = String(decoding: err.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
      throw Failure(description: message.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    return output
  }
}
