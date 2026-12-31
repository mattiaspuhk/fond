import FondKit
import SwiftUI

/// The whole app. The app target only says which server it talks to.
public struct FondRoot: View {
    @State private var real: Session
    /// Made-up data, which only debug builds can start. Signing out of it goes back to the real session.
    @State private var sample: Session?
    /// The server on this Mac, which only debug builds can use.
    @State private var local: Session?
    @State private var linkCode: LinkCode?
    @State private var problem: String?
    @State private var isInSettings = false
    /// That their account is deleted, for the Welcome screen. An alert would get lost while Settings closes.
    @State private var goodbye: String?
    /// They want to look around before connecting Instagram.
    @State private var isConnectingLater = false
    private let instagram: URL?

    private var session: Session { [sample, local].compactMap(\.self).first(where: \.isSignedIn) ?? real }

    /// - Parameter instagramName: Fond's own Instagram account, without the @.
    public init(server: URL, instagramName: String?) {
        self.init(session: Session(server: server), instagram: instagramName.flatMap { URL(string: "https://ig.me/m/\($0)") })
        #if DEBUG
        _local = State(initialValue: LocalServer().session())
        #endif
    }

    init(session: Session, instagram: URL?) {
        _real = State(initialValue: session)
        self.instagram = instagram
    }

    public var body: some View {
        Group {
            if !session.isSignedIn {
                WelcomeView(message: goodbye ?? (linkCode == nil ? nil : "Sign in to connect your Instagram.")) {
                    #if DEBUG
                    WithoutApple(useLocal: { local = $0 }, useSample: { sample = .sample() })
                    #endif
                }
            } else if let me = session.me {
                if me.instagram == nil, me.saveCount == 0, !isConnectingLater { ConnectView(instagram: instagramLink) { isConnectingLater = true } } else { HomeView(session: session).id(ObjectIdentifier(session)) }
            } else if let problem {
                ContentUnavailableView { Label("Fond isn't answering", systemImage: "wifi.slash") } description: { Text(problem) } actions: { Button("Try again") { Task { await load() } }.secondButton() }
            } else {
                ProgressView()
            }
        }
        .environment(\.isInSettings, $isInSettings)
        // Here and not on the button, because bringing in the first saves changes the screen below it.
        .sheet(isPresented: Binding { isInSettings && session.isSignedIn } set: { isInSettings = $0 }) { SettingsView(instagram: instagramLink) }
        .environment(session)
        .environment(\.goodbye, $goodbye) // after the sheet, or Settings doesn't get it
        .task(id: session.isSignedIn ? ObjectIdentifier(session) : nil) { await load() }
        .onOpenURL { if let code = LinkCode($0) { ask(about: code) } }
        #if DEBUG
        // Sample data has no Instagram to go to, so "Open Instagram" skips to the link Fond would send back.
        .environment(\.openURL, OpenURLAction { url in
            guard session === sample, let code = LinkCode(url) else { return .systemAction }
            ask(about: code)
            return .handled
        })
        .environment(\.localSession, session === local ? $local : nil)
        #endif
        // Signed out, the code waits until they have signed in.
        .sheet(item: Binding { session.isSignedIn ? linkCode : nil } set: { linkCode = $0 }) { LinkView(code: $0).environment(session) }
    }

    /// Only one sheet at a time, and this is the one they're waiting for.
    private func ask(about code: LinkCode) { (linkCode, isInSettings) = (code, false) }

    private var instagramLink: URL? {
        #if DEBUG
        if session === sample { return SampleServer.link }
        #endif
        return instagram
    }

    private func load() async {
        guard session.isSignedIn else { return (isInSettings, isConnectingLater) = (false, false) }
        (problem, goodbye) = (nil, nil)
        problem = await problemWith { try await session.refresh() }
    }
}

extension EnvironmentValues {
    /// Whether Settings is open, from any screen.
    @Entry var isInSettings: Binding<Bool> = .constant(false)
    @Entry var goodbye: Binding<String?> = .constant(nil)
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
        .safeAreaBar(edge: .bottom) { action.mainButton().scenePadding() }
    }
}

/// White on black, and black on white in dark mode. The system's `.background` turns grey on a low sheet.
private struct MainButtonText: ShapeStyle {
    func resolve(in environment: EnvironmentValues) -> Color.Resolved { (environment.colorScheme == .dark ? Color.black : .white).resolve(in: environment) }
}

extension View {
    /// The one button that matters most on a screen: black, or white in dark mode, so it never competes with a category's colour.
    func mainButton() -> some View {
        buttonStyle(.borderedProminent).controlSize(.large).fontWeight(.semibold).tint(.primary).foregroundStyle(MainButtonText())
    }

    /// Everything else a screen offers: grey.
    func secondButton() -> some View {
        buttonStyle(.bordered).controlSize(.large).fontWeight(.semibold).tint(.secondary).foregroundStyle(.primary)
    }

    /// A low sheet lets the cards behind it shine through, which makes its text hard to read.
    func overCards() -> some View { presentationBackground { Rectangle().fill(SolidSheet()) } }

    /// A sheet's title, small and in the middle.
    @ViewBuilder func smallTitle() -> some View {
        #if os(iOS)
        navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }

    func alert(for problem: Binding<String?>) -> some View {
        alert("That didn't work", isPresented: Binding { problem.wrappedValue != nil } set: { if !$0 { problem.wrappedValue = nil } }) {
            Button("OK") {}
        } message: {
            Text(verbatim: problem.wrappedValue ?? "")
        }
    }
}
