// swift-tools-version: 6.0
// LoomKit: the LOOM-8 (M-VAVE FM-1) sample bank, codec and USB-MIDI protocol, no UI.
// Builds and tests with the Command Line Tools alone (`swift test`); the iOS app links it.
import PackageDescription

let package = Package(
    name: "LoomKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "LoomKit", targets: ["LoomKit"]),
        .library(name: "LoomMIDI", targets: ["LoomMIDI"]),
        .executable(name: "loomctl", targets: ["loomctl"]),
    ],
    targets: [
        .target(name: "LoomKit"),
        .target(name: "LoomMIDI", dependencies: ["LoomKit"]),
        .executableTarget(name: "loomctl", dependencies: ["LoomKit", "LoomMIDI"]),
        .testTarget(
            name: "LoomKitTests",
            dependencies: ["LoomKit"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
