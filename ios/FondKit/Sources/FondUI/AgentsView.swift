import FondKit
import SwiftUI

/// Which AI agents can read their saves: let one in, see when each last came, and shut one out.
struct AgentsView: View {
    @Environment(Session.self) private var session
    /// nil until the server has answered. The first are those that signed in, the others were given a token.
    @State private var agents: (signedIn: AgentConnections, tokens: [AgentToken])?
    @State private var isAdding = false
    @State private var notLoaded: String?
    @State private var problem: String?

    var body: some View {
        Form {
            Section {
                Button("Connect an agent", systemImage: "plus") { isAdding = true }.tint(.primary).listItemTint(.primary).disabled(agents == nil)
            } footer: {
                Text("An AI agent, such as Claude, can use your saves to plan a trip. It can read all of them, with your notes, and can't change anything.")
            }
            if let notLoaded {
                Section {
                    Text(verbatim: notLoaded)
                    Button("Try again") { Task { await load() } }
                }
            }
            if let agents {
                if !agents.tokens.isEmpty || !agents.signedIn.connections.isEmpty {
                    Section("Can read your saves") {
                        ForEach(agents.signedIn.connections) { agent in
                            AgentRow(name: agent.name, detail: agent.fromWhere(), button: "Disconnect", warning: "It can't read anything from now on. To let it in again, sign in from it again.") { await take { try await session.disconnect(agent.id) } }
                        }
                        ForEach(agents.tokens) { agent in
                            AgentRow(name: agent.name, detail: agent.lastUsed(), button: "Remove", warning: "Its token stops working at once. To let it in again, connect it again.") { await take { try await session.revokeAgentToken(agent.id) } }
                        }
                    }
                }
            } else if notLoaded == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("Connect your agent")
        .smallTitle()
        .task { await load() }
        .refreshable { await load() }
        .sheet(isPresented: $isAdding, onDismiss: { Task { await load() } }) { NewAgentSheet(canSignIn: agents?.signedIn.canSignIn == true) }
        .alert(for: $problem)
    }

    private func load() async {
        notLoaded = await problemWith {
            async let signedIn = session.agentConnections()
            async let tokens = session.agentTokens()
            agents = try await (signedIn, tokens)
        }
    }

    private func take(away: () async throws -> Void) async {
        problem = await problemWith(away)
        await load()
    }
}

/// An agent, with the button that shuts it out.
private struct AgentRow: View {
    /// Its own words, or the person's.
    let name: String
    let detail: String
    let button: LocalizedStringKey
    let warning: LocalizedStringKey
    let shutOut: () async -> Void
    @State private var isAsking = false

    var body: some View {
        // Next to each other, or below each other when the letters are large.
        ViewThatFits(in: .horizontal) {
            HStack { words.lineLimit(1); Spacer(minLength: 12); action }
            VStack(alignment: .leading, spacing: 8) { words; action }
        }
        .confirmationDialog("Stop this agent from reading your saves?", isPresented: $isAsking, titleVisibility: .visible) {
            Button(button, role: .destructive) { Task { await shutOut() } }
        } message: {
            Text(warning)
        }
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: name)
            Text(verbatim: detail).font(.subheadline).foregroundStyle(QuietText())
        }
        .accessibilityElement(children: .combine)
    }

    private var action: some View {
        Button(button, role: .destructive) { isAsking = true }
            .buttonStyle(.borderless)
            .accessibilityLabel(Text("\(Text(button)) \(name)"))
    }
}

/// How to let an agent in. It signs in by itself when it can. Otherwise it gets a name here, and then its token, which
/// is shown only this once.
private struct NewAgentSheet: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    let canSignIn: Bool
    @State private var withToken = false
    @State private var name = "Claude Code"
    @State private var new: NewAgentToken?
    @State private var isMaking = false
    @State private var problem: String?

    /// What the server takes.
    private let longest = 100

    var body: some View {
        NavigationStack {
            ScrollingPage {
                if let new { made(new) } else if canSignIn, !withToken { signingIn } else { asking }
            } action: {
                if canSignIn, !withToken {
                    Button { dismiss() } label: { Text("Done").frame(maxWidth: .infinity) }
                } else if new == nil {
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

    @ViewBuilder private var signingIn: some View {
        Text("Add Fond to your agent. It opens a page where you sign in and allow it to read your saves.").font(.headline)
        ToCopy(title: "For Claude Code, paste this in Terminal", words: session.claudeCodeCommand(), button: "Copy command")
        ToCopy(title: "For another agent, add this address", words: session.agentAddress, button: "Copy address")
        Text("Some agents can't sign in. They need a token, which you copy once.").font(.subheadline).foregroundStyle(QuietText())
        Button { withToken = true } label: { Text("Use a token instead").frame(maxWidth: .infinity) }.secondButton()
    }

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
