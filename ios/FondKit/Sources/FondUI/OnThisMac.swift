#if DEBUG
import FondKit
import SwiftUI

/// What the Welcome screen offers in debug builds, because nobody can sign in with Apple yet.
struct WithoutApple: View {
    let useLocal: (Session) -> Void
    let useSample: () -> Void
    @State private var isOpening = false
    @State private var problem: String?

    var body: some View {
        VStack(spacing: 16) {
            Button("Use Fond on this Mac") { Task { await open() } }.disabled(isOpening)
            Button("Try with sample data", action: useSample)
        }
        .padding(.bottom)
        .alert(for: $problem)
    }

    private func open() async {
        isOpening = true
        defer { isOpening = false }
        problem = await problemOnThisMac { useLocal(try await LocalServer().open()) }
    }
}

extension EnvironmentValues {
    /// The session on this Mac's server, to switch to another person there. nil unless that's the one in use.
    @Entry var localSession: Binding<Session?>?
}

/// In Settings: your saves or the demo ones.
struct OnThisMacSection: View {
    @Environment(\.localSession) private var localSession
    @AppStorage(LocalServer.personKey) private var current = LocalServer.Person.demo
    @State private var people: [LocalServer.Someone] = []
    @State private var problem: String?

    var body: some View {
        if let localSession {
            Section {
                ForEach(people, id: \.who) { person in
                    Button { Task { await open(person.who, in: localSession) } } label: {
                        LabeledContent(person.who == .yours ? "Your saves" : "Demo saves") {
                            HStack {
                                Text(person.saveCount, format: .number)
                                if person.who == current { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.primary).accessibilityHidden(true) }
                            }
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(person.who == current ? .isSelected : [])
                }
                if let problem { Text(verbatim: problem) }
            } header: {
                Text("Fond on this Mac")
            } footer: {
                if !people.isEmpty, !people.contains(where: { $0.who == .yours }) { Text(verbatim: "To see your own saves here, run “pnpm prototype:pull” on this Mac.") }
            }
            .task { problem = await problemOnThisMac { people = try await LocalServer().people() } }
        }
    }

    private func open(_ person: LocalServer.Person, in session: Binding<Session?>) async {
        guard person != current else { return }
        problem = await problemOnThisMac {
            try await session.wrappedValue?.finishSending() // before the token changes
            session.wrappedValue = try await LocalServer().open(person)
        }
    }
}

/// Runs something and gives back what to tell the person, who is also the one that runs the server.
@MainActor private func problemOnThisMac(_ work: () async throws -> Void) async -> String? {
    do {
        try await work()
        return nil
    } catch FondError.notReached {
        return "Fond isn't running on this Mac. Start it with “pnpm prototype” in the server folder."
    } catch FondError.refused(.notFound) {
        return "Those saves aren't here. To add the demo ones, stop “pnpm prototype” and start it again. To add yours, run “pnpm prototype:pull”."
    } catch {
        return await problemWith { throw error }
    }
}
#endif
