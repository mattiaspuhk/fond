import Foundation

/// How bringing in old saves reads.
extension Import {
    public var progress: String { "Saving \(done.formatted()) of \(total.formatted())" }

    /// What came of it, once it's over.
    public var result: String {
        if total == 0 { return "There were no posts in this file." }
        let had = done - added
        return [
            added == 0 ? "You had all of these already." : "Added \(Self.saves(added)).",
            added > 0 && had > 0 ? "You had \(had.formatted()) already." : nil,
            known > 0 ? "Fond had read \(known.formatted()) of the new ones before, so \(known == 1 ? "that one is" : "those are") on your board with the details." : nil,
            added > known ? "\(known > 0 ? "Of the others Fond only knows the link" : added == 1 ? "Fond only knows its link" : "Fond only knows their links"). You find \(added - known == 1 && known == 0 ? "it" : "them") under Older saves, at the end of the board." : nil,
            status == .failed ? "Then something went wrong. Choose the file again to add the rest." : nil,
        ].compactMap(\.self).joined(separator: " ")
    }

    private static func saves(_ count: Int) -> String { count == 1 ? "1 save" : "\(count.formatted()) saves" }
}

/// A file someone picked, before it's sent.
public enum ExportFile {
    /// What the server takes.
    public static let mostBytes = 20 * 1024 * 1024

    /// Instagram writes liked posts and others in the same way, so only the name tells them apart.
    public static func problem(with name: String, bytes: Int) -> String? {
        if !name.lowercased().contains("saved") { return "This file is called \(name). The one with your saves is called saved_posts.json." }
        return bytes > mostBytes ? FondError.refused(.tooBig).message : nil
    }
}
