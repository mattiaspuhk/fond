import FondKit
import SwiftUI

/// Which AI agents can read their saves: let one in, see when each last came, and shut one out.
struct AgentsView: View {
    @Environment(Session.self) private var session
    /// nil until the server has answered.
    @State private var agents: [AgentToken]?
    @State private var isAdding = false
    @State private var isRemoving: AgentToken?
    @State private var notLoaded: String?
    @State private var problem: String?

    var body: some View {
        Form {
            Section {
                Button("Connect an agent", systemImage: "plus") { isAdding = true }.tint(.primary).listItemTint(.primary)
            } footer: {
                Text("An AI agent on your computer, such as Claude Code, can use your saves to plan a trip. It can read all of them, with your notes, and can't change anything.")
            }
            if let notLoaded {
                Section {
                    Text(verbatim: notLoaded)
                    Button("Try again") { Task { await load() } }
                }
            }
            if let agents {
                if !agents.isEmpty { Section("Can read your saves") { ForEach(agents) { row($0) } } }
            } else if notLoaded == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("Connect your agent")
        .smallTitle()
        .task { await load() }
        .refreshable { await load() }
        .sheet(isPresented: $isAdding, onDismiss: { Task { await load() } }) { NewAgentSheet() }
        .alert(for: $problem)
    }

    private func row(_ agent: AgentToken) -> some View {
        // Next to each other, or below each other when the letters are large.
        ViewThatFits(in: .horizontal) {
            HStack { words(agent).lineLimit(1); Spacer(minLength: 12); remove(agent) }
            VStack(alignment: .leading, spacing: 8) { words(agent); remove(agent) }
        }
        .confirmationDialog("Stop this agent from reading your saves?", isPresented: Binding { isRemoving?.id == agent.id } set: { if !$0 { isRemoving = nil } }, titleVisibility: .visible) {
            Button("Remove", role: .destructive) { Task { await take(away: agent) } }
        } message: {
            Text("Its token stops working at once. To let it in again, connect it again.")
        }
    }

    private func words(_ agent: AgentToken) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: agent.name)
            Text(verbatim: agent.lastUsed()).font(.subheadline).foregroundStyle(QuietText())
        }
        .accessibilityElement(children: .combine)
    }

    private func remove(_ agent: AgentToken) -> some View {
        Button("Remove", role: .destructive) { isRemoving = agent }
            .buttonStyle(.borderless)
            .accessibilityLabel(Text(verbatim: "Remove \(agent.name)"))
    }

    private func load() async {
        notLoaded = await problemWith { agents = try await session.agentTokens() }
    }

    private func take(away agent: AgentToken) async {
        problem = await problemWith { try await session.revokeAgentToken(agent.id) }
        await load()
    }
}

/// Gives an agent a name, and then shows its token. That is the only time anyone can see it.
private struct NewAgentSheet: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var name = "Claude Code"
    @State private var new: NewAgentToken?
    @State private var isMaking = false
    @State private var problem: String?

    /// What the server takes.
    private let longest = 100

    var body: some View {
        NavigationStack {
            ScrollingPage {
                if let new { made(new) } else { asking }
            } action: {
                if new == nil {
                    Button { Task { await make() } } label: { Text("Create token").frame(maxWidth: .infinity) }.disabled(isMaking || words.isEmpty)
                } else {
                    Button { dismiss() } label: { Text("Done").frame(maxWidth: .infinity) }
                }
            }
            .navigationTitle(new == nil ? "Connect an agent" : "Your token")
            .smallTitle()
            .toolbar { if new == nil { ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() }.disabled(isMaking) } } }
        }
        // Swiping it away would lose the token for good.
        .interactiveDismissDisabled(isMaking || new != nil)
        .alert(for: $problem)
    }

    private var words: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    @ViewBuilder private var asking: some View {
        Text("What do you call it?").font(.headline)
        TextField("Name", text: $name)
            .autocorrectionDisabled()
            .padding(16)
            .background(.fill.quaternary, in: SaveCard.shape)
            .onChange(of: name) { if name.utf16.count > longest { name = String(decoding: name.utf16.prefix(longest), as: UTF16.self) } }
        Text("So you know which one it is when you want to remove it.").font(.subheadline).foregroundStyle(QuietText())
    }

    @ViewBuilder private func made(_ new: NewAgentToken) -> some View {
        Text("Copy it now. Fond shows it only once.").font(.headline)
        Text("Anyone who has it can read your saves and notes, so keep it to yourself.").foregroundStyle(QuietText())
        ToCopy(title: "For Claude Code, paste this in Terminal", words: session.claudeCodeCommand(for: new), button: "Copy command")
        ToCopy(title: "For another agent: the address", words: session.agentAddress, button: "Copy address")
        ToCopy(title: "And the token, as a bearer token", words: new.token, button: "Copy token")
    }

    private func make() async {
        isMaking = true
        defer { isMaking = false }
        problem = await problemWith { new = try await session.createAgentToken(name: words) }
    }
}

private struct ToCopy: View {
    let title: LocalizedStringKey
    let words: String
    let button: LocalizedStringKey
    @State private var copies = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.subheadline).foregroundStyle(QuietText())
            Text(verbatim: words).font(.footnote.monospaced()).textSelection(.enabled)
            Button { copy() } label: { Label(copies > 0 ? "Copied" : button, systemImage: copies > 0 ? "checkmark" : "square.on.square").frame(maxWidth: .infinity) }.secondButton()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.fill.quaternary, in: SaveCard.shape)
        .sensoryFeedback(.success, trigger: copies)
    }

    private func copy() {
        #if os(iOS)
        // It's a secret, so it leaves the clipboard after ten minutes. Their own Mac may have it: that's where it goes.
        UIPasteboard.general.setItems([["public.utf8-plain-text": words]], options: [.expirationDate: Date.now.addingTimeInterval(600)])
        #endif
        copies += 1
        AccessibilityNotification.Announcement("Copied").post()
    }
}
