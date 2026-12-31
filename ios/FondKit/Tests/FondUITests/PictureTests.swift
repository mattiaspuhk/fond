import CoreGraphics
@testable import FondUI
import Foundation
import ImageIO
import Synchronization
import Testing
import UniformTypeIdentifiers

/// A site that sends as much as anyone will take, 64 KB at a time.
private final class EndlessSite: URLProtocol, @unchecked Sendable {
    static let piece = 64 * 1024
    static let sent = Mutex(0)
    private let isOver = Mutex(false)

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        // "/<status>/<length it claims, or none>/<pieces>"
        let asked = request.url!.pathComponents
        let headers = asked[2] == "none" ? [:] : ["Content-Length": asked[2]]
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: Int(asked[1])!, httpVersion: nil, headerFields: headers)!, cacheStoragePolicy: .notAllowed)
        let (pieces, me) = (Int(asked[3])!, self)
        Thread.detachNewThread {
            for _ in 0..<pieces where !me.isOver.withLock({ $0 }) {
                Self.sent.withLock { $0 += Self.piece }
                me.client?.urlProtocol(me, didLoad: Data(count: Self.piece))
                Thread.sleep(forTimeInterval: 0.002)
            }
            if !me.isOver.withLock({ $0 }) { me.client?.urlProtocolDidFinishLoading(me) }
        }
    }
    override func stopLoading() { isOver.withLock { $0 = true } }
}

@Suite(.serialized) struct PictureTests {
    private let web: URLSession = {
        let settings = URLSessionConfiguration.ephemeral
        settings.protocolClasses = [EndlessSite.self]
        return URLSession(configuration: settings)
    }()
    private let most = 1024 * 1024

    private func load(_ path: String) async throws -> (data: Data?, sent: Int) {
        EndlessSite.sent.withLock { $0 = 0 }
        let data = try await Pictures.bytes(at: URL(string: "https://example.com/\(path)")!, atMost: most, from: web)
        try await Task.sleep(for: .milliseconds(100)) // for what is still on its way
        return (data, EndlessSite.sent.withLock { $0 })
    }

    @Test func aPictureThatFitsComesInWhole() async throws {
        #expect(try await load("200/none/16").data?.count == most)
    }

    @Test(arguments: ["200/none/1000", "200/900000000/1000", "404/none/1000"]) func anythingElseIsLeftHalfway(path: String) async throws {
        let (data, sent) = try await load(path)
        #expect(data == nil)
        #expect(sent < 20 * 1024 * 1024) // of 62 MB
    }

    @Test func aPictureTooLargeToDrawIsNotDrawn() async throws {
        let context = try #require(CGContext(data: nil, width: 100, height: 50, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        let file = NSMutableData()
        let writer = try #require(CGImageDestinationCreateWithData(file, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(writer, try #require(context.makeImage()), nil)
        #expect(CGImageDestinationFinalize(writer))
        #expect(await Pictures.shrunk(file as Data, side: 20)?.width == 30)
        #expect(await Pictures.shrunk(file as Data, side: 20, mostPixels: 5000) != nil)
        #expect(await Pictures.shrunk(file as Data, side: 20, mostPixels: 4999) == nil)
    }
}
