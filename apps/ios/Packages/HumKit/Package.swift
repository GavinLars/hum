// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "HumKit",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
    ],
    products: [
        .library(
            name: "HumKit",
            targets: ["HumKit"]
        ),
    ],
    targets: [
        .target(
            name: "HumKit",
            path: "Sources/HumKit"
        ),
        .testTarget(
            name: "HumKitTests",
            dependencies: ["HumKit"],
            path: "Tests/HumKitTests"
        ),
    ]
)
