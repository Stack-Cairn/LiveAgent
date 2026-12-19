// swift-tools-version:5.9
// Only for `swift test`: runs the Foundation-only Core sources without Xcode or
// a simulator (also on Linux). The app itself is built from LiveAgent.xcodeproj,
// which compiles the same files.
import PackageDescription

let package = Package(
    name: "LiveAgentCore",
    targets: [
        .target(name: "LiveAgentCore", path: "LiveAgent/Core"),
        .testTarget(name: "CoreTests", dependencies: ["LiveAgentCore"], path: "Tests/CoreTests"),
    ]
)
