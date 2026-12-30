import CryptoKit
import Foundation
import Observation
import OpenAPIRuntime
import OpenAPIURLSession

/// Who is signed in, and everything the app asks the server.
@MainActor @Observable
public final class Session {
    public private(set) var isSignedIn: Bool
    /// nil until the server has answered for the first time.
    public private(set) var me: Me?
    /// The file with old saves they gave last, for as long as the app is open.
    public private(set) var lastImport: Import?

    /// Set by the list of saves, which holds a deletion back for as long as it can be undone.
    @ObservationIgnored var sendTheRest: (() async throws -> Void)?

    let server: URL
    private let client: Client
    private let tokens: any TokenStore

    public init(server: URL, tokens: any TokenStore = KeychainTokenStore(), transport: any ClientTransport = URLSessionTransport()) {
        (self.server, self.tokens) = (server, tokens)
        isSignedIn = tokens.read() != nil
        // The server writes milliseconds, which the default format refuses.
        client = Client(serverURL: server, configuration: .init(dateTranscoder: .iso8601WithFractionalSeconds), transport: transport, middlewares: [SessionMiddleware(tokens: tokens)])
    }

    public func signIn(identityToken: String, authorizationCode: String, nonce: SignInNonce) async throws {
        let signedIn = try await asFondError {
            try await client.signIn(body: .json(.init(identityToken: identityToken, authorizationCode: authorizationCode, nonce: nonce.secret))).ok.body.json
        }
        try tokens.write(signedIn.sessionToken)
        (me, isSignedIn) = (signedIn.me, true)
    }

    /// Call before someone else is signed in here: what was changed is sent as the person who changed it.
    public func finishSending() async throws { try await sendTheRest?() }

    /// Always signs this phone out. When the server can't be reached, it keeps a session that nobody has the token of.
    public func signOut() async {
        try? await finishSending()
        _ = try? await client.signOut()
        forget()
    }

    /// Everything the app shows them, for a file they can keep.
    public func export() async throws -> AccountExport {
        try await signedIn { try await client.exportMe().ok.body.json }
    }

    /// Deletes the account and everything about them, and signs out. True when Fond is still in their Apple Account
    /// and only they can remove it. Then they stay on this screen, to be told how, until `signOut()`.
    public func deleteAccount() async throws -> Bool {
        let isLeftAtApple = try await signedIn { try await client.deleteMe().ok.body.json }.leftAtApple
        if !isLeftAtApple { forget() }
        return isLeftAtApple
    }

    public func refresh() async throws {
        me = try await signedIn { try await client.getMe().ok.body.json }
    }

    /// Shows at once, and goes back when the server doesn't take it.
    public func setMapsApp(_ app: MapsApp) async throws {
        guard let before = me?.mapsApp, before != app else { return }
        me?.mapsApp = app
        do {
            me = try await signedIn { try await client.changeMe(body: .json(.init(mapsApp: app))).ok.body.json }
        } catch {
            me?.mapsApp = before
            throw error
        }
    }

    /// Whose Instagram a link is for. Changes nothing.
    public func preview(_ code: LinkCode) async throws -> LinkPreview {
        try await signedIn { try await client.previewLink(body: .json(.init(code: code.value))).ok.body.json }
    }

    public func claim(_ code: LinkCode) async throws {
        me = try await signedIn { try await client.claimLink(body: .json(.init(code: code.value))).ok.body.json }
    }

    func saves(after: String? = nil, onlyLinks: Bool = false) async throws -> SavesPage {
        try await signedIn { try await client.listSaves(query: .init(after: after, only: onlyLinks ? .links : nil)).ok.body.json }
    }

    func save(_ id: Save.ID) async throws -> Save {
        try await signedIn { try await client.getSave(path: .init(id: id)).ok.body.json }
    }

    /// Saves the web page that these words link to. `isNew` is false when they had it already.
    func saveLink(in words: String) async throws -> (save: Save, isNew: Bool) {
        let saved = try await signedIn { try await client.saveLink(body: .json(.init(link: words))).ok.body.json }
        return (saved.save, saved.isNew)
    }

    /// Hands over Instagram's list of saved posts and returns once all of it is in. `lastImport` says how far it is.
    public func importSaves(from file: Data, askingEvery pause: Duration = .seconds(1)) async throws {
        var now = try await signedIn { try await client.startImport(body: .binary(HTTPBody(file))).accepted.body.json }
        lastImport = now
        defer { if lastImport?.status == .saving { lastImport = nil } }
        var missed = 0
        while now.status == .saving {
            try await Task.sleep(for: pause * min(missed + 1, 30))
            do {
                now = try await signedIn { try await client.getImport(path: .init(id: now.id)).ok.body.json }
                (lastImport, missed) = (now, 0)
            } catch FondError.notReached, FondError.broken { // Fond goes on without us, so ask again, less and less often
                missed += 1
            }
        }
        try? await refresh() // their first saves may be among them
    }

    public func agentTokens() async throws -> [AgentToken] {
        try await signedIn { try await client.listAgentTokens().ok.body.json }.tokens
    }

    public func createAgentToken(name: String) async throws -> NewAgentToken {
        try await signedIn { try await client.createAgentToken(body: .json(.init(name: name))).ok.body.json }
    }

    public func revokeAgentToken(_ id: AgentToken.ID) async throws {
        _ = try await signedIn { try await client.revokeAgentToken(path: .init(id: id)).noContent }
    }

    /// The agents they let in by signing in, and whether the server can let in more that way.
    public func agentConnections() async throws -> AgentConnections {
        try await signedIn { try await client.listAgentConnections().ok.body.json }
    }

    /// One that is gone already, because the agent left by itself, counts as disconnected.
    public func disconnect(_ id: AgentConnection.ID) async throws {
        do {
            _ = try await signedIn { try await client.disconnectAgent(path: .init(id: id)).noContent }
        } catch FondError.refused(.notFound) {}
    }

    func search(_ search: Search, after: String? = nil) async throws -> SavesPage {
        let sent = Components.Schemas.Search(words: search.words.isEmpty ? nil : search.words, category: search.category, city: search.city, after: after)
        return try await signedIn { try await client.searchSaves(body: .json(sent)).ok.body.json }
    }

    func overview() async throws -> Overview {
        try await signedIn { try await client.getOverview().ok.body.json }
    }

    func change(_ save: Save.ID, _ change: SaveChange) async throws {
        try await signedIn {
            if change == .delete { _ = try await client.deleteSave(path: .init(id: save)).noContent } else { _ = try await client.changeSave(path: .init(id: save), body: .json(change.body)).noContent }
        }
    }

    private func signedIn<T>(_ call: () async throws -> T) async throws -> T {
        do {
            return try await asFondError(call)
        } catch FondError.refused(.signedOut) {
            forget()
            throw FondError.refused(.signedOut)
        }
    }

    private func forget() {
        try? tokens.write(nil)
        (me, isSignedIn, lastImport) = (nil, false, nil)
    }
}

/// Ties a sign-in to this app: Apple gets the hash, our server gets the secret and compares.
public struct SignInNonce: Sendable {
    public let secret: String
    public var hash: String { SHA256.hash(data: Data(secret.utf8)).hex }

    public init() { secret = SymmetricKey(size: .bits256).withUnsafeBytes { $0.hex } }
}

private extension Sequence<UInt8> {
    var hex: String { map { String(format: "%02x", $0) }.joined() }
}

/// The code in a link that Fond sent on Instagram, https://<server>/l/<code>.
public struct LinkCode: Identifiable, Hashable, Sendable {
    public let value: String
    public var id: String { value }

    public init?(_ url: URL) {
        let parts = url.pathComponents
        guard parts.count == 3, parts[1] == "l", !parts[2].isEmpty else { return nil }
        value = parts[2]
    }
}
