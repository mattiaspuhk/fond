import Foundation
import HTTPTypes
import OpenAPIRuntime
import Synchronization
@testable import FondKit

/// Stands in for the server. Gives these answers in order. All of them are FAKE.
final class FakeServer: ClientTransport {
    enum Answer {
        case json(Int, String)
        case fails(any Error)
        static func ok(_ json: String) -> Answer { .json(200, json) }
        static func refused(_ status: Int, _ why: String) -> Answer { .json(status, #"{"error":"\#(why)"}"#) }
    }
    struct Seen: Equatable { let method: String, path: String, token: String?, body: String }

    private let state: Mutex<(answers: [Answer], seen: [Seen])>
    var seen: [Seen] { state.withLock { $0.seen } }

    init(_ answers: [Answer]) { state = Mutex((answers, [])) }
    convenience init(_ answers: Answer...) { self.init(answers) }

    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        var sent = ""
        if let body { sent = try await String(collecting: body, upTo: 10_000) }
        let seen = Seen(method: request.method.rawValue, path: request.path ?? "", token: request.headerFields[.authorization], body: sent)
        let answer = state.withLock { state in
            state.seen.append(seen)
            return state.answers.isEmpty ? .json(500, "Asked more often than expected") : state.answers.removeFirst()
        }
        switch answer {
        case .fails(let error): throw error
        case .json(204, _): return (HTTPResponse(status: .noContent), nil)
        case .json(let status, let text): return (HTTPResponse(status: .init(code: status), headerFields: [.contentType: "application/json"]), HTTPBody(text))
        }
    }

    @MainActor func session(token: String? = "FAKE_TOKEN") -> (Session, MemoryTokenStore) {
        let tokens = MemoryTokenStore(token)
        return (Session(server: URL(string: "https://fond.example")!, tokens: tokens, transport: self), tokens)
    }
}

let linked = #"{"instagram":{"username":"fake_ann"},"save_count":2,"maps_app":"apple"}"#

func save(_ id: String, _ more: String = #""places":[],"state":"read""#, category: String = "food_place") -> String {
    #"{"id":"\#(id)","saved_at":"2026-12-17T12:00:00.123Z","category":"\#(category)","done":false,\#(more.contains(#""tips""#) ? "" : #""tips":[],"#)\#(more)}"#
}

func decoded(_ json: String) throws -> Save {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .custom { _ in .now }
    return try decoder.decode(Save.self, from: Data(json.utf8))
}
