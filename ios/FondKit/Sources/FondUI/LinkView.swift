import FondKit
import SwiftUI

/// Asks before linking. Anyone could send someone a link to their own Instagram, so the name has to be seen first.
struct LinkView: View {
    let code: LinkCode
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var preview: LinkPreview?
    @State private var isClaiming = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            ScrollingPage {
                if let preview {
                    Text(verbatim: preview.username.map { "Connect @\($0)?" } ?? "Connect this Instagram account?").font(.title2.bold())
                    Text("^[\(preview.saveCount) save](inflect: true) will show up here.").foregroundStyle(.secondary)
                    if let saved = session.me?.saveCount, saved > 0 { Text("What you've saved here stays too.").foregroundStyle(.secondary) }
                    if preview.username == nil { Text("Instagram didn't tell us its name.") }
                    Text("Only continue if this is your account and you asked Fond for this link.").foregroundStyle(.secondary)
                } else if problem == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
                if let problem { Text(verbatim: problem) }
            } action: {
                if preview != nil { Button { Task { await claim() } } label: { Text("Connect").frame(maxWidth: .infinity) }.disabled(isClaiming) }
            }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(isClaiming) } }
        }
        .presentationDetents([.medium, .large])
        .overCards()
        .interactiveDismissDisabled(isClaiming)
        .task { problem = await problemWith { preview = try await session.preview(code) } }
    }

    private func claim() async {
        isClaiming = true
        defer { isClaiming = false }
        problem = await problemWith { try await session.claim(code) }
        if problem == nil { dismiss() }
    }
}
