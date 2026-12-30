import CoreTransferable
import FondKit
import SwiftUI

/// "Add a link": a web page's address, typed or pasted.
struct AddLinkSheet: View {
    let list: SavesList
    /// Opens one they had already.
    let show: (Save) -> Void
    @State private var link = ""
    @State private var isSaving = false
    @State private var had: Save?
    @State private var problem: String?
    @FocusState private var isTyping: Bool
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollingPage {
                Text("A recipe, a restaurant or anything else on the web. Fond reads the page and sorts it.")
                HStack(spacing: 8) {
                    TextField("Link", text: $link, prompt: Text(verbatim: "example.com/recipe"))
                        .focused($isTyping)
                        .autocorrectionDisabled()
                        .asAddress()
                        .submitLabel(.done)
                        .onSubmit(save)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 50)
                        .background(.fill.quaternary, in: SaveCard.shape)
                    PasteButton(payloadType: Pasted.self) { pasted in link = pasted.first?.words ?? link }
                        .labelStyle(.iconOnly)
                        .buttonBorderShape(.capsule)
                        .tint(.secondary)
                }
                if let problem {
                    Label { Text(verbatim: problem) } icon: { Image(systemName: "exclamationmark.circle") }
                } else if let had {
                    Label("You saved this page before.", systemImage: "checkmark.circle")
                    Button("Show it") {
                        dismiss()
                        show(had)
                    }
                    .secondButton()
                } else {
                    Text("Posts from Instagram come in through the collection you share with Fond.").font(.subheadline).foregroundStyle(QuietText())
                }
            } action: {
                Button(action: save) {
                    ZStack {
                        Text("Save").opacity(isSaving ? 0 : 1)
                        if isSaving { ProgressView() }
                    }
                    .frame(maxWidth: .infinity)
                }
                .disabled(isSaving || link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .navigationTitle("Add a link")
            .smallTitle()
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
        }
        .onChange(of: link) { (problem, had) = (nil, nil) }
        .onAppear { isTyping = true }
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .overCards()
    }

    private func save() {
        guard !isSaving else { return }
        isSaving = true
        Task {
            defer { isSaving = false }
            problem = await problemWith {
                let added = try await list.add(linkIn: link)
                if added.isNew { dismiss() } else { had = added.save }
                Task { await list.follow(added.save) } // goes on after the sheet has closed
            }
            if let words = problem ?? (had == nil ? nil : "You saved this page before.") { AccessibilityNotification.Announcement(words).post() }
        }
    }
}

/// What was copied. Some apps copy a link as a link, others as text.
private struct Pasted: Transferable {
    let words: String

    static var transferRepresentation: some TransferRepresentation {
        ProxyRepresentation(importing: { (url: URL) in Pasted(words: url.absoluteString) })
        ProxyRepresentation(importing: { (text: String) in Pasted(words: text) })
    }
}

private extension View {
    @ViewBuilder func asAddress() -> some View {
        #if os(iOS)
        keyboardType(.URL).textInputAutocapitalization(.never).textContentType(.URL)
        #else
        self
        #endif
    }
}
