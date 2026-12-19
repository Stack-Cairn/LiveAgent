import UIKit
import WebKit

/// Shows the WebUI served by the configured Gateway.
final class WebViewController: UIViewController {
    var onChangeGateway: (() -> Void)?
    /// The server redirected HTTP to HTTPS on the same host.
    var onUpgrade: ((GatewayAddress) -> Void)?

    private let gateway: GatewayAddress
    private var webView: WKWebView!
    private let spinner = UIActivityIndicatorView(style: .large)
    private let errorView = UIStackView()
    private let errorLabel = UILabel()
    private var checkedForWebUI = false
    private var statusBarStyle = UIStatusBarStyle.default

    init(gateway: GatewayAddress) {
        self.gateway = gateway
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { statusBarStyle }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        webView = makeWebView()
        configureErrorView()
        spinner.hidesWhenStopped = true

        for subview in [webView, spinner, errorView] as [UIView] {
            subview.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(subview)
        }
        let safeArea = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: safeArea.topAnchor),
            webView.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor),
            // Follows the keyboard, so the composer stays visible while typing.
            webView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            spinner.centerXAnchor.constraint(equalTo: safeArea.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: safeArea.centerYAnchor),
            errorView.centerYAnchor.constraint(equalTo: safeArea.centerYAnchor),
            errorView.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor, constant: 24),
            errorView.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor, constant: -24),
        ])
        load()
    }

    private func makeWebView() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.preferences.isElementFullscreenEnabled = true
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        configuration.applicationNameForUserAgent = "LiveAgentMobile/\(version)"

        if let url = Bundle.main.url(forResource: "bridge", withExtension: "js"),
           let source = try? String(contentsOf: url, encoding: .utf8) {
            configuration.userContentController.addUserScript(
                WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        configuration.userContentController.add(WeakMessageHandler(self), name: "liveagentMobile")

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = .clear
        // The WebUI lays itself out to the viewport and scrolls inside its own panes.
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        #if DEBUG
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        #endif
        return webView
    }

    private func configureErrorView() {
        let title = UILabel()
        title.text = NSLocalizedString("error_title", comment: "")
        title.font = .preferredFont(forTextStyle: .headline)
        title.adjustsFontForContentSizeCategory = true
        errorLabel.font = .preferredFont(forTextStyle: .body)
        errorLabel.adjustsFontForContentSizeCategory = true
        errorLabel.textColor = .secondaryLabel
        for label in [title, errorLabel] {
            label.numberOfLines = 0
            label.textAlignment = .center
        }

        var retryStyle = UIButton.Configuration.filled()
        retryStyle.title = NSLocalizedString("retry", comment: "")
        let retry = UIButton(configuration: retryStyle, primaryAction: UIAction { [weak self] _ in self?.load() })
        var changeStyle = UIButton.Configuration.plain()
        changeStyle.title = NSLocalizedString("change_gateway", comment: "")
        let change = UIButton(
            configuration: changeStyle, primaryAction: UIAction { [weak self] _ in self?.onChangeGateway?() })

        for item in [title, errorLabel, retry, change] { errorView.addArrangedSubview(item) }
        errorView.axis = .vertical
        errorView.alignment = .center
        errorView.spacing = 12
        errorView.isHidden = true
    }

    private func load() {
        guard let url = URL(string: gateway.origin + "/") else { return }
        errorView.isHidden = true
        webView.isHidden = false
        spinner.startAnimating()
        webView.load(URLRequest(url: url))
    }

    private func showError(_ detail: String) {
        spinner.stopAnimating()
        webView.isHidden = true
        view.backgroundColor = .systemBackground
        statusBarStyle = .default
        setNeedsStatusBarAppearanceUpdate()
        errorLabel.text = "\(gateway.origin)\n\(detail)"
        errorView.isHidden = false
        UIAccessibility.post(notification: .screenChanged, argument: errorView)
    }

    private func openExternal(_ url: URL) {
        // Never forward other schemes a page might produce to arbitrary apps.
        guard ["http", "https", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "") else { return }
        UIApplication.shared.open(url)
    }

    private func warnIfNotWebUI() {
        guard !checkedForWebUI else { return }
        checkedForWebUI = true
        webView.evaluateJavaScript("document.documentElement.dataset.liveagentWebui || ''") { [weak self] marker, _ in
            guard let self, marker as? String != "gateway", self.presentedViewController == nil else { return }
            let alert = UIAlertController(
                title: NSLocalizedString("not_gateway_title", comment: ""),
                message: String(format: NSLocalizedString("not_gateway_message", comment: ""), self.gateway.origin),
                preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: NSLocalizedString("keep_open", comment: ""), style: .cancel))
            alert.addAction(
                UIAlertAction(title: NSLocalizedString("change_gateway", comment: ""), style: .default) {
                    [weak self] _ in self?.onChangeGateway?()
                })
            self.present(alert, animated: true)
        }
    }

    // MARK: Bridge

    fileprivate func handle(_ message: BridgeMessage) {
        switch message {
        case let .theme(red, green, blue, dark):
            view.backgroundColor = UIColor(red: red, green: green, blue: blue, alpha: 1)
            statusBarStyle = dark ? .lightContent : .darkContent
            setNeedsStatusBarAppearanceUpdate()
        case let .download(name, data):
            share(name: name, data: data)
        case let .downloadFailed(tooLarge):
            notify(tooLarge ? "download_too_large" : "download_failed")
        }
    }

    /// The share sheet covers Save to Files, Save Image and sending to other apps.
    private func share(name: String, data: Data) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let file = folder.appendingPathComponent(name)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: file)
        } catch {
            notify("download_failed")
            return
        }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: folder) }
        // iPad shows the sheet as a popover and needs an anchor.
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
        sheet.popoverPresentationController?.permittedArrowDirections = []
        present(sheet, animated: true)
    }

    private func notify(_ key: String) {
        let alert = UIAlertController(
            title: nil, message: NSLocalizedString(key, comment: ""), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("ok", comment: ""), style: .default))
        present(alert, animated: true)
    }
}

extension WebViewController: WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        // New windows (no target frame) go through createWebViewWith below.
        guard let frame = navigationAction.targetFrame, frame.isMainFrame, let url = navigationAction.request.url
        else {
            decisionHandler(.allow)
            return
        }
        switch decideNavigation(gateway: gateway, url: url.absoluteString) {
        case .allow:
            decisionHandler(.allow)
            return
        case .external:
            openExternal(url)
        case .changeGateway:
            onChangeGateway?()
        case .upgrade:
            if let upgraded = GatewayAddress.parse(url.absoluteString) {
                // Replaces this controller; let the delegate callback finish first.
                DispatchQueue.main.async { self.onUpgrade?(upgraded) }
            }
        case .block:
            break
        }
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if navigationResponse.isForMainFrame,
           let response = navigationResponse.response as? HTTPURLResponse, response.statusCode >= 400 {
            decisionHandler(.cancel)
            showError(String(format: NSLocalizedString("error_http_status", comment: ""), response.statusCode))
            return
        }
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        spinner.stopAnimating()
        warnIfNotWebUI()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let error = error as NSError
        // Navigations this delegate cancelled itself also end up here.
        let cancelled = error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled
        let interruptedByPolicy = error.domain == "WebKitErrorDomain" && error.code == 102
        if cancelled || interruptedByPolicy { return }
        showError(error.localizedDescription)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        load()
    }
}

extension WebViewController: WKUIDelegate {
    /// `window.open` and `target="_blank"` open in the system browser.
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url { openExternal(url) }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        // iOS still shows its own microphone prompt the first time.
        decisionHandler(type == .microphone && origin.matches(gateway) ? .grant : .deny)
    }
}

/// WKUserContentController retains its handlers; this breaks the cycle.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var owner: WebViewController?

    init(_ owner: WebViewController) {
        self.owner = owner
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let owner, message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.matches(owner.gatewayAddress),
              let text = message.body as? String, let parsed = BridgeMessage(json: text)
        else { return }
        owner.handle(parsed)
    }
}

extension WebViewController {
    fileprivate var gatewayAddress: GatewayAddress { gateway }
}

extension WKSecurityOrigin {
    /// `port` is 0 for the scheme's default port.
    fileprivate func matches(_ address: GatewayAddress) -> Bool {
        let host = self.host.contains(":") && !self.host.hasPrefix("[") ? "[\(self.host)]" : self.host
        let suffix = port == 0 ? "" : ":\(port)"
        return GatewayAddress.parse("\(self.protocol)://\(host)\(suffix)") == address
    }
}
