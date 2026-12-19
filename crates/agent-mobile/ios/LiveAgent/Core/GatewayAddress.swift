import Foundation

/// Origin (`scheme://host[:port]`) of a LiveAgent Gateway. The WebUI is always
/// served from the origin root, so paths and queries the user pastes are dropped.
///
/// Tested against `test/gateway-address-cases.json`.
struct GatewayAddress: Equatable {
    let scheme: String
    let host: String
    let port: Int?

    var origin: String {
        "\(scheme)://\(host)" + (port.map { ":\($0)" } ?? "")
    }

    /// HTTP to a host outside the local network: the token crosses the internet unencrypted.
    var isPublicCleartext: Bool {
        scheme == "http" && !Self.isLocalHost(host)
    }

    static func parse(_ input: String) -> GatewayAddress? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if text.contains("://") { return fromURL(text) }
        // No scheme typed: LAN hosts rarely have TLS, everything else should.
        guard let guess = fromURL("https://\(text)") else { return nil }
        return isLocalHost(guess.host) ? fromURL("http://\(text)") : guess
    }

    private static func fromURL(_ url: String) -> GatewayAddress? {
        // Recent Foundation percent-encodes invalid characters instead of failing.
        guard !url.contains(where: \.isWhitespace),
              let components = URLComponents(string: url),
              let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https",
              components.user == nil, components.password == nil,
              var host = components.host?.lowercased(), !host.isEmpty
        else { return nil }
        // IPv6 hosts come back with or without brackets depending on the OS version.
        if host.contains(":"), !host.hasPrefix("[") { host = "[\(host)]" }
        if let port = components.port, !(1...65535).contains(port) { return nil }
        let defaultPort = scheme == "https" ? 443 : 80
        return GatewayAddress(
            scheme: scheme,
            host: host,
            port: components.port == defaultPort ? nil : components.port
        )
    }

    private static let localSuffixes = [".local", ".lan", ".internal", ".home.arpa", ".localhost"]

    private static func isLocalHost(_ host: String) -> Bool {
        if host.hasPrefix("[") {
            let address = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            let localPrefix = "^(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):"
            return address == "::1" || address.range(of: localPrefix, options: .regularExpression) != nil
        }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        let octets = labels.compactMap { Int($0) }.filter { (0...255).contains($0) }
        if labels.count == 4, octets.count == 4 {
            let (a, b) = (octets[0], octets[1])
            return a == 10 || a == 127
                || (a == 172 && (16...31).contains(b))
                || (a == 192 && b == 168)
                || (a == 169 && b == 254)
                || (a == 100 && (64...127).contains(b)) // CGNAT range, used by Tailscale
        }
        return !host.contains(".") || localSuffixes.contains(where: host.hasSuffix)
    }
}

/// What to do with a top-level navigation started inside the web view.
enum NavigationAction: String {
    case allow
    case external
    case upgrade
    case changeGateway = "change-gateway"
    case block
}

/// Opened by the WebUI's "change Gateway" entries (web/src/lib/mobileShell.ts).
let changeGatewayURL = "liveagent://change-gateway"

func decideNavigation(gateway: GatewayAddress, url: String) -> NavigationAction {
    if url == changeGatewayURL { return .changeGateway }
    switch url.prefix(while: { $0 != ":" }).lowercased() {
    case "http", "https":
        guard let target = GatewayAddress.parse(url) else { return .external }
        if target == gateway {
            // Tunnels publish arbitrary sites under the Gateway origin; keep them
            // away from the page that holds the access token.
            let path = URLComponents(string: url)?.percentEncodedPath ?? ""
            return path.hasPrefix("/t/") ? .external : .allow
        }
        let isUpgrade = target.host == gateway.host && gateway.scheme == "http" && target.scheme == "https"
        return isUpgrade ? .upgrade : .external
    case "mailto", "tel":
        return .external
    default:
        return .block
    }
}
