// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "FondKit",
    // macOS is only here so that `swift test` runs without a simulator.
    platforms: [.iOS(.v26), .macOS(.v26)],
    products: [.library(name: "FondUI", targets: ["FondUI"])],
    dependencies: [
        .package(url: "https://github.com/apple/swift-openapi-generator", from: "1.14.4"),
        .package(url: "https://github.com/apple/swift-openapi-runtime", from: "1.13.4"),
        .package(url: "https://github.com/apple/swift-openapi-urlsession", from: "1.4.0"),
        .package(url: "https://github.com/apple/swift-http-types", from: "1.9.0"),
    ],
    targets: [
        // The client is generated from openapi.json on every build. `pnpm openapi` on the server writes that file.
        .target(
            name: "FondKit",
            dependencies: [
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "OpenAPIURLSession", package: "swift-openapi-urlsession"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
            ],
            plugins: [.plugin(name: "OpenAPIGenerator", package: "swift-openapi-generator")]
        ),
        .target(name: "FondUI", dependencies: ["FondKit"], resources: [.copy("Fonts")]),
        .testTarget(name: "FondKitTests", dependencies: ["FondKit", .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime")]),
        .testTarget(name: "FondUITests", dependencies: ["FondUI"]),
    ]
)
