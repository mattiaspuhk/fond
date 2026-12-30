#if DEBUG
import Foundation

/// Fond running on this Mac (`pnpm prototype`), for trying the app with real saves and without an Apple account.
/// Only in debug builds, and only that server lets anyone in this way. Its two routes aren't in openapi.json.
public struct LocalServer: Sendable {
    /// Whose saves to look at. Yours are there once `pnpm prototype:pull` has copied them.
    public enum Person: String, Codable, Sendable { case yours, demo }
    public struct Someone: Decodable, Sendable, Equatable {
        public let who: Person, saveCount: Int
        enum CodingKeys: String, CodingKey { case who, saveCount = "save_count" }
    }

    /// Who was opened last, in the app's settings.
    public static let personKey = "fond.local.person"

    private struct Opened: Decodable { let who: Person, session_token: String }
    private struct Everyone: Decodable { let people: [Someone] }

    private let address: URL
    private let tokens: any TokenStore
    private let network: URLSession

    public init() {
        // Another port, when there is more than one server.
        let other = ProcessInfo.processInfo.environment["FOND_LOCAL_SERVER"].flatMap(URL.init)
        self.init(address: other ?? URL(string: "http://localhost:8801")!, tokens: KeychainTokenStore(service: "fond.session.local"))
    }

    init(address: URL, tokens: any TokenStore, network: URLSession = .shared) { (self.address, self.tokens, self.network) = (address, tokens, network) }

    /// The session from last time, signed in or not.
    @MainActor public func session() -> Session { Session(server: address, tokens: tokens) }

    public func people() async throws -> [Someone] { try await ask("local/people", for: Everyone.self).people }

    /// Signs in as one of the two. Left out: yours when they're there, or else the demo saves.
    @MainActor public func open(_ person: Person? = nil) async throws -> Session {
        let opened = try await ask("local/session", sending: person.map { ["who": $0] } ?? [:], for: Opened.self)
        try tokens.write(opened.session_token)
        UserDefaults.standard.set(opened.who.rawValue, forKey: Self.personKey)
        return session()
    }

    private func ask<Answer: Decodable>(_ path: String, sending body: [String: Person]? = nil, for: Answer.Type) async throws -> Answer {
        try await asFondError {
            var request = URLRequest(url: address.appending(path: path))
            if let body { (request.httpMethod, request.httpBody) = ("POST", try JSONEncoder().encode(body)) }
            let (data, response) = try await network.data(for: request)
            switch (response as? HTTPURLResponse)?.statusCode {
            case 200: return try JSONDecoder().decode(Answer.self, from: data)
            case 404: throw FondError.refused(.notFound)
            default: throw FondError.broken
            }
        }
    }
}
#endif
