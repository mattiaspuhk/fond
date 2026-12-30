import FondKit
import ImageIO
import SwiftUI

/// A web page's own picture, edge to edge above the save's name. Takes no room when there's none to be had.
struct SavePicture: View {
    let url: URL
    let width: CGFloat
    let height: CGFloat
    @State private var image: CGImage?
    @State private var isGone = false
    @Environment(\.displayScale) private var scale

    var body: some View {
        if !isGone {
            Rectangle().fill(.black.opacity(0.08))
                .frame(width: width, height: height)
                .overlay { if let shown = image ?? Pictures.kept(url) { Image(decorative: shown, scale: scale).resizable().scaledToFill().allowsHitTesting(false) } }
                .clipped()
                .task(id: url) {
                    image = await Pictures.load(url, side: max(width, height) * scale)
                    isGone = image == nil && !Task.isCancelled
                }
        }
    }
}

/// Pictures from other people's sites, made small before they're drawn. Sites get no cookies.
@MainActor enum Pictures {
    private static let cache: NSCache<NSURL, CGImage> = {
        let cache = NSCache<NSURL, CGImage>()
        cache.countLimit = 200
        return cache
    }()
    private static let web: URLSession = {
        let settings = URLSessionConfiguration.default
        settings.httpCookieStorage = nil
        settings.urlCredentialStorage = nil
        settings.timeoutIntervalForRequest = 20
        settings.timeoutIntervalForResource = 60
        return URLSession(configuration: settings)
    }()
    private static let mostBytes = 15 * 1024 * 1024
    /// Twice what the largest phone camera makes. A small file can hold a picture that takes gigabytes to draw.
    nonisolated static let mostPixels = 100_000_000

    static func kept(_ url: URL) -> CGImage? { cache.object(forKey: url as NSURL) }

    static func load(_ url: URL, side: CGFloat) async -> CGImage? {
        // The save page is wider than a card.
        if let kept = kept(url), CGFloat(max(kept.width, kept.height)) >= side * 0.9 { return kept }
        guard let data = try? await bytes(at: url, atMost: mostBytes, from: web), let small = await shrunk(data, side: side) else { return kept(url) }
        cache.setObject(small, forKey: url as NSURL)
        return small
    }

    /// Nil when there's more, or no picture. Hangs up as soon as that's clear, because it's paid for by whoever holds the phone.
    @concurrent static func bytes(at url: URL, atMost most: Int, from web: URLSession) async throws -> Data? {
        let (bytes, answer) = try await web.bytes(from: url)
        defer { bytes.task.cancel() } // does nothing once it's all in
        guard (answer as? HTTPURLResponse)?.statusCode ?? 200 == 200, answer.expectedContentLength <= most else { return nil }
        var data = Data()
        data.reserveCapacity(max(0, Int(answer.expectedContentLength)))
        for try await byte in bytes {
            guard data.count < most else { return nil }
            data.append(byte)
        }
        return data
    }

    @concurrent static func shrunk(_ data: Data, side: CGFloat, mostPixels: Int = mostPixels) async -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let about = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = about[kCGImagePropertyPixelWidth] as? Int, let height = about[kCGImagePropertyPixelHeight] as? Int,
              width <= mostPixels / max(1, height) else { return nil }
        // Wide pictures are cut at the sides, so they need more than the side that shows.
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: side * 1.5] as CFDictionary
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options)
    }
}
