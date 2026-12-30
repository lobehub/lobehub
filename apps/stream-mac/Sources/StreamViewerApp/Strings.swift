import StreamLink

/// Shorthand for `ViewerStrings.shared.t`.
func T(_ key: String, _ values: [String: String] = [:]) -> String { ViewerStrings.shared.t(key, values) }
