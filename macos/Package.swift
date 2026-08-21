// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "CodexTweaksMac",
    platforms: [
        .macOS(.v13),
    ],
    products: [
        .executable(name: "CodexTweaks", targets: ["CodexTweaksApp"]),
    ],
    targets: [
        .target(
            name: "CodexTweaksCore",
            path: "Sources/CodexTweaksCore"
        ),
        .executableTarget(
            name: "CodexTweaksApp",
            dependencies: ["CodexTweaksCore"],
            path: "Sources/CodexTweaksApp"
        ),
        .testTarget(
            name: "CodexTweaksCoreTests",
            dependencies: ["CodexTweaksCore"],
            path: "Tests/CodexTweaksCoreTests"
        ),
    ],
    swiftLanguageModes: [.v5]
)
