import FondKit
import SwiftUI

/// "Import saves": how to get the list of old saves from Instagram, and then handing it over.
struct ImportView: View {
    @Environment(Session.self) private var session
    @State private var isChoosing = false
    @State private var isSending = false
    @State private var problem: String?

    var body: some View {
        ScrollingPage {
            if let problem { Label { Text(verbatim: problem) } icon: { Image(systemName: "exclamationmark.circle") } }
            if let running = session.lastImport, running.status == .saving {
                ProgressView(value: Double(running.done), total: Double(max(running.total, 1))) { Text(verbatim: running.progress).monospacedDigit() }.tint(.primary)
                Text("You can leave this page. Fond goes on by itself.").foregroundStyle(QuietText())
            } else if let over = session.lastImport, problem == nil { // that was about another file
                Label { Text(verbatim: over.result) } icon: { Image(systemName: over.status == .done ? "checkmark.circle" : "exclamationmark.circle") }
            } else {
                Text("Instagram can give you a file with everything you saved there. Fond takes the link, the date and who posted it, and doesn't keep the file.")
                Label("In Instagram, go to Settings, Accounts Centre, Your information and permissions, and then Export your information.", systemImage: "1.circle")
                Label("Create an export to your device. Choose only Saved, all time, and JSON as the format.", systemImage: "2.circle")
                Label("Instagram tells you when the file is ready, which can take days. Download it, and tap it in the Files app to unpack it.", systemImage: "3.circle")
                Label("Come back here and choose saved_posts.json. It's in the folder your_instagram_activity, under saved.", systemImage: "4.circle")
            }
        } action: {
            Button { isChoosing = true } label: {
                Text(session.lastImport == nil ? "Choose the file" : "Choose another file").frame(maxWidth: .infinity)
            }
            .disabled(isSending || session.lastImport?.status == .saving)
        }
        .navigationTitle("Import saves")
        .smallTitle()
        .fileImporter(isPresented: $isChoosing, allowedContentTypes: [.json]) { chosen in
            Task {
                isSending = true
                defer { isSending = false }
                problem = nil
                problem = await bringIn(chosen)
                if let problem { AccessibilityNotification.Announcement(problem).post() }
            }
        }
        .onChange(of: session.lastImport?.status) { if let over = session.lastImport, over.status != .saving { AccessibilityNotification.Announcement(over.result).post() } }
    }

    /// Gives back what to tell the person when it didn't work.
    private func bringIn(_ chosen: Result<URL, any Error>) async -> String? {
        guard case .success(let file) = chosen else { return Self.unreadable }
        let isOurs = file.startAccessingSecurityScopedResource()
        defer { if isOurs { file.stopAccessingSecurityScopedResource() } }
        guard let bytes = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize else { return Self.unreadable }
        if let problem = ExportFile.problem(with: file.lastPathComponent, bytes: bytes) { return problem }
        guard let data = try? Data(contentsOf: file) else { return Self.unreadable }
        return await problemWith { try await session.importSaves(from: data) }
    }

    private static let unreadable = "This file can't be opened. Try choosing it again."
}
