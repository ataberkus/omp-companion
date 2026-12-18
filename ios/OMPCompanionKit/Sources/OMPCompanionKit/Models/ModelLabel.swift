/// A model selector as the app shows it: the model's display name, then the thinking level unless it is off
/// (the web's `modelLabel(model, thinking)`).
enum ModelLabel {
    static func format(_ selector: String?, thinking: String?, name: (String) -> String?) -> String? {
        guard let selector, !selector.isEmpty else { return nil }
        let display = name(selector)
            ?? (selector.split(separator: "/").dropFirst().first.map(String.init) ?? selector)
        if let thinking, !thinking.isEmpty, thinking != "off" {
            return "\(display) · \(thinking)"
        }
        return display
    }
}
