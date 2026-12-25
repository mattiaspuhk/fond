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
            VStack(alignment: .leading, spacing: 16) {
                if let preview {
                    Text(verbatim: preview.username.map { "Connect @\($0)?" } ?? "Connect this Instagram account?").font(.title2.bold())
                    Text("^[\(preview.saveCount) save](inflect: true) will show up here.").foregroundStyle(.secondary)
                    if preview.username == nil { Text("Instagram didn't tell us its name.") }
                    Text("Only continue if this is your account and you asked Fond for this link.").foregroundStyle(.secondary)
                } else if problem == nil {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                if let problem { Text(verbatim: problem) }
                Spacer()
                if preview != nil {
                    Button { Task { await claim() } } label: { Text("Connect").frame(maxWidth: .infinity) }
                        .buttonStyle(.borderedProminent).controlSize(.large).disabled(isClaiming)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(24)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(isClaiming) } }
        }
        .presentationDetents([.medium, .large])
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
