import UIKit

/// Asks for the Gateway address.
final class SetupViewController: UIViewController, UITextFieldDelegate {
    var onConnect: ((GatewayAddress) -> Void)?

    private let canCancel: Bool
    private let addressField = UITextField()
    private let errorLabel = UILabel()

    init(canCancel: Bool) {
        self.canCancel = canCancel
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        if canCancel {
            navigationItem.leftBarButtonItem = UIBarButtonItem(
                systemItem: .cancel,
                primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) }
            )
        }

        let title = makeLabel("setup_title", style: .title1)
        title.accessibilityTraits = .header
        let description = makeLabel("setup_description", style: .body)
        description.textColor = .secondaryLabel
        let caption = makeLabel("setup_address_label", style: .subheadline)

        addressField.text = GatewayStore.address?.origin
        addressField.placeholder = "https://gateway.example.com"
        addressField.accessibilityLabel = NSLocalizedString("setup_address_label", comment: "")
        addressField.font = .preferredFont(forTextStyle: .body)
        addressField.adjustsFontForContentSizeCategory = true
        addressField.borderStyle = .roundedRect
        addressField.keyboardType = .URL
        addressField.textContentType = .URL
        addressField.autocapitalizationType = .none
        addressField.autocorrectionType = .no
        addressField.clearButtonMode = .whileEditing
        addressField.returnKeyType = .go
        addressField.delegate = self
        addressField.addAction(
            UIAction { [weak self] _ in self?.errorLabel.isHidden = true }, for: .editingChanged)
        addressField.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true

        errorLabel.text = NSLocalizedString("setup_invalid", comment: "")
        errorLabel.font = .preferredFont(forTextStyle: .footnote)
        errorLabel.adjustsFontForContentSizeCategory = true
        errorLabel.textColor = .systemRed
        errorLabel.numberOfLines = 0
        errorLabel.isHidden = true

        var configuration = UIButton.Configuration.filled()
        configuration.title = NSLocalizedString("setup_connect", comment: "")
        configuration.buttonSize = .large
        let connectButton = UIButton(
            configuration: configuration, primaryAction: UIAction { [weak self] _ in self?.submit() })

        let stack = UIStackView(arrangedSubviews: [
            title, description, caption, addressField, errorLabel, connectButton,
        ])
        stack.axis = .vertical
        stack.spacing = 12
        stack.setCustomSpacing(32, after: description)
        stack.setCustomSpacing(24, after: errorLabel)
        stack.translatesAutoresizingMaskIntoConstraints = false

        let scroll = UIScrollView()
        scroll.keyboardDismissMode = .interactive
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(stack)
        view.addSubview(scroll)

        let width = stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -48)
        width.priority = .defaultHigh
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
            stack.centerXAnchor.constraint(equalTo: scroll.frameLayoutGuide.centerXAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 480),
            width,
        ])
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        submit()
        return false
    }

    private func makeLabel(_ key: String, style: UIFont.TextStyle) -> UILabel {
        let label = UILabel()
        label.text = NSLocalizedString(key, comment: "")
        label.font = .preferredFont(forTextStyle: style)
        label.adjustsFontForContentSizeCategory = true
        label.numberOfLines = 0
        return label
    }

    private func submit() {
        guard let address = GatewayAddress.parse(addressField.text ?? "") else {
            errorLabel.isHidden = false
            UIAccessibility.post(notification: .announcement, argument: errorLabel.text)
            return
        }
        guard address.isPublicCleartext else {
            onConnect?(address)
            return
        }
        let alert = UIAlertController(
            title: NSLocalizedString("setup_cleartext_title", comment: ""),
            message: String(format: NSLocalizedString("setup_cleartext_message", comment: ""), address.origin),
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: NSLocalizedString("cancel", comment: ""), style: .cancel))
        alert.addAction(
            UIAlertAction(title: NSLocalizedString("setup_cleartext_continue", comment: ""), style: .destructive) {
                [weak self] _ in self?.onConnect?(address)
            })
        present(alert, animated: true)
    }
}
