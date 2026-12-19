import UIKit

/// Switches the window between the Gateway address form and the WebUI.
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    private static let changeGatewayShortcut = "change-gateway"

    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        self.window = window
        if let address = GatewayStore.address {
            showWebUI(address)
        } else {
            window.rootViewController = makeSetup(canCancel: false)
        }
        window.makeKeyAndVisible()
        if options.shortcutItem?.type == Self.changeGatewayShortcut {
            DispatchQueue.main.async { self.presentSetup() }
        }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let handled = shortcutItem.type == Self.changeGatewayShortcut
        if handled { presentSetup() }
        completionHandler(handled)
    }

    private func showWebUI(_ address: GatewayAddress) {
        let controller = WebViewController(gateway: address)
        controller.onChangeGateway = { [weak self] in self?.presentSetup() }
        controller.onUpgrade = { [weak self] upgraded in
            GatewayStore.address = upgraded
            self?.showWebUI(upgraded)
        }
        window?.rootViewController = controller
        publishShortcut()
    }

    private func presentSetup() {
        // Without a saved address the form already is the root.
        guard let root = window?.rootViewController as? WebViewController else { return }
        let present = { root.present(self.makeSetup(canCancel: true), animated: true) }
        if root.presentedViewController is UINavigationController { return }
        if root.presentedViewController != nil {
            root.dismiss(animated: false, completion: present)
        } else {
            present()
        }
    }

    private func makeSetup(canCancel: Bool) -> UIViewController {
        let setup = SetupViewController(canCancel: canCancel)
        setup.onConnect = { [weak self] address in
            GatewayStore.address = address
            self?.window?.rootViewController?.dismiss(animated: false)
            self?.showWebUI(address)
        }
        return UINavigationController(rootViewController: setup)
    }

    /// Long-press entry on the app icon, for Gateways too old to show one in their WebUI.
    private func publishShortcut() {
        UIApplication.shared.shortcutItems = [
            UIApplicationShortcutItem(
                type: Self.changeGatewayShortcut,
                localizedTitle: NSLocalizedString("change_gateway", comment: ""),
                localizedSubtitle: nil,
                icon: UIApplicationShortcutIcon(systemImageName: "arrow.left.arrow.right")
            )
        ]
    }
}
