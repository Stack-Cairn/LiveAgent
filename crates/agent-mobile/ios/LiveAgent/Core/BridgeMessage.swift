import Foundation

/// Messages posted by `shared/bridge.js`.
enum BridgeMessage: Equatable {
    case theme(red: Double, green: Double, blue: Double, dark: Bool)
    case download(name: String, data: Data)
    case downloadFailed(tooLarge: Bool)

    private struct Payload: Decodable {
        let type: String
        let color: String?
        let dark: Bool?
        let name: String?
        let data: Data?
        let reason: String?
    }

    init?(json: String) {
        // JSONDecoder decodes Data from base64 by default, which is what bridge.js sends.
        guard let payload = try? JSONDecoder().decode(Payload.self, from: Data(json.utf8)) else { return nil }
        switch payload.type {
        case "theme":
            guard let color = payload.color, color.count == 7, color.hasPrefix("#"),
                  let rgb = UInt32(color.dropFirst(), radix: 16)
            else { return nil }
            self = .theme(
                red: Double((rgb >> 16) & 0xFF) / 255,
                green: Double((rgb >> 8) & 0xFF) / 255,
                blue: Double(rgb & 0xFF) / 255,
                dark: payload.dark ?? false
            )
        case "download":
            guard let name = payload.name, let data = payload.data else { return nil }
            self = .download(name: Self.safeFileName(name), data: data)
        case "download-failed":
            self = .downloadFailed(tooLarge: payload.reason == "too-large")
        default:
            return nil
        }
    }

    /// The name becomes a path component of a temporary file, so it must not traverse.
    private static func safeFileName(_ name: String) -> String {
        let cleaned = name
            .components(separatedBy: CharacterSet(charactersIn: "/\\:").union(.controlCharacters))
            .joined(separator: "_")
        return cleaned.isEmpty || cleaned == "." || cleaned == ".." ? "download" : cleaned
    }
}
