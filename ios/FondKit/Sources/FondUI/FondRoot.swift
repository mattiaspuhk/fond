import FondKit
import SwiftUI

/// The whole app. The app target only says which server it talks to.
public struct FondRoot: View {
    @State private var session: Session
    @State private var linkCode: LinkCode?
    @State private var problem: String?
    private let instagram: URL?

    /// - Parameter instagramName: Fond's own Instagram account, without the @.
    public init(server: URL, instagramName: String?) {
        self.init(session: Session(server: server), instagram: instagramName.flatMap { URL(string: "https://ig.me/m/\($0)") })
    }

    init(session: Session, instagram: URL?) {
        _session = State(initialValue: session)
        self.instagram = instagram
    }

    public var body: some View {
        Group {
            if !session.isSignedIn {
                WelcomeView(isLinking: linkCode != nil)
            } else if let me = session.me {
                if me.instagram == nil { ConnectView(instagram: instagram) } else { SavesView(session: session) }
            } else if let problem {
                ContentUnavailableView { Label("Fond isn't answering", systemImage: "wifi.slash") } description: { Text(problem) } actions: { Button("Try again") { Task { await load() } } }
            } else {
                ProgressView()
            }
        }
        .environment(session)
        .task(id: session.isSignedIn) { await load() }
        .onOpenURL { linkCode = LinkCode($0) ?? linkCode }
        // Signed out, the code waits until they have signed in.
        .sheet(item: Binding { session.isSignedIn ? linkCode : nil } set: { linkCode = $0 }) { LinkView(code: $0).environment(session) }
    }

    private func load() async {
        guard session.isSignedIn else { return }
        problem = nil
        problem = await problemWith { try await session.refresh() }
    }
}

/// Runs something and gives back what to tell the person, or nil when there's nothing to say.
@MainActor func problemWith(_ work: () async throws -> Void) async -> String? {
    do {
        try await work()
        return nil
    } catch is CancellationError {
        return nil
    } catch {
        return (error as? FondError ?? .broken).message
    }
}

/// Text that scrolls when it doesn't fit, as with large letters, above a button that stays in view.
struct ScrollingPage<Content: View, Action: View>: View {
    @ViewBuilder let content: Content
    @ViewBuilder let action: Action

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) { content }
                .frame(maxWidth: .infinity, alignment: .leading)
                .scenePadding(.horizontal)
                .padding(.vertical)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaBar(edge: .bottom) { action.buttonStyle(.borderedProminent).controlSize(.large).scenePadding() }
    }
}

extension View {
    func alert(for problem: Binding<String?>) -> some View {
        alert("That didn't work", isPresented: Binding { problem.wrappedValue != nil } set: { if !$0 { problem.wrappedValue = nil } }) {
            Button("OK") {}
        } message: {
            Text(verbatim: problem.wrappedValue ?? "")
        }
    }
}
