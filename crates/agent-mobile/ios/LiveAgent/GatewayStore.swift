import Foundation

/// Remembers the Gateway origin. The access token stays in the WebUI's own storage.
enum GatewayStore {
    private static let key = "gatewayOrigin"

    static var address: GatewayAddress? {
        get { UserDefaults.standard.string(forKey: key).flatMap(GatewayAddress.parse) }
        set { UserDefaults.standard.set(newValue?.origin, forKey: key) }
    }
}
