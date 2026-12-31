import Foundation

/// Their Instagram account, saves and agents, as the app shows them.
public typealias AccountExport = Components.Schemas.Export

extension AccountExport {
    /// Writes a file that people and programs can read, in a folder of its own. Delete it once it has been shared.
    public func write() throws -> URL {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let folder = URL.temporaryDirectory.appending(component: "Export-\(UUID())")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(component: "Fond \(exportedAt.formatted(.iso8601.year().month().day())).json")
        try encoder.encode(self).write(to: file, options: .completeFileProtection)
        return file
    }
}

extension Session {
    public var privacyPage: URL { server.appending(path: "privacy") }
    public var termsPage: URL { server.appending(path: "terms") }
}
