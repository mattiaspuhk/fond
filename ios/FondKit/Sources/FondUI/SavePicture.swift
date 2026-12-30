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

    static func kept(_ url: URL) -> CGImage? { cache.object(forKey: url as NSURL) }

    static func load(_ url: URL, side: CGFloat) async -> CGImage? {
        // The save page is wider than a card.
        if let kept = kept(url), CGFloat(max(kept.width, kept.height)) >= side * 0.9 { return kept }
        guard let (data, answer) = try? await web.data(from: url), data.count <= mostBytes, (answer as? HTTPURLResponse).map({ $0.statusCode == 200 }) ?? true,
              let small = await shrunk(data, side: side) else { return kept(url) }
        cache.setObject(small, forKey: url as NSURL)
        return small
    }

    @concurrent private static func shrunk(_ data: Data, side: CGFloat) async -> CGImage? {
        // Wide pictures are cut at the sides, so they need more than the side that shows.
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: side * 1.5] as CFDictionary
        return CGImageSourceCreateWithData(data as CFData, nil).flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options) }
    }
}
