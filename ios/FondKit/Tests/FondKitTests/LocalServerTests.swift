import Foundation
import Synchronization
import Testing
@testable import FondKit

/// Against a stand-in for `pnpm prototype`. All of it is FAKE.
@Suite(.serialized) @MainActor struct LocalServerTests {
    private func server(_ status: Int, _ answer: String) -> (LocalServer, MemoryTokenStore) {
        FakeNetwork.answer.withLock { $0 = (status, answer) }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FakeNetwork.self]
        let tokens = MemoryTokenStore()
        return (LocalServer(address: URL(string: "http://localhost:8801")!, tokens: tokens, network: URLSession(configuration: configuration)), tokens)
    }

    @Test func openingSomeoneKeepsTheirSession() async throws {
        let (server, tokens) = server(200, #"{"who":"yours","session_token":"FAKE_LOCAL"}"#)
        #expect(!server.session().isSignedIn)
        #expect(try await server.open().isSignedIn)
        #expect(tokens.read() == "FAKE_LOCAL")
        #expect(FakeNetwork.seen.withLock(\.self) == "POST /local/session")
    }

    @Test func anAgentIsSentToThisMac() {
        #expect(server(200, "{}").0.session().agentAddress == "http://localhost:8801/mcp")
    }

    @Test func whenItIsNotRunningTheyAreToldWhatToStart() async {
        let error = URLError(.cannotConnectToHost, userInfo: [NSURLErrorFailingURLErrorKey: URL(string: "http://localhost:8801/v1/me")!])
        let thrown = await #expect(throws: FondError.notRunning) { try await FakeServer(.fails(error)).session().0.refresh() }
        #expect(thrown?.message.contains("pnpm prototype") == true)
    }

    @Test func listsWhoThereIs() async throws {
        let (server, _) = server(200, #"{"people":[{"who":"yours","save_count":3},{"who":"demo","save_count":27}]}"#)
        #expect(try await server.people() == [.init(who: .yours, saveCount: 3), .init(who: .demo, saveCount: 27)])
        #expect(FakeNetwork.seen.withLock(\.self) == "GET /local/people")
    }

    @Test(arguments: [(404, #"{"error":"not_found"}"#, FondError.refused(.notFound)), (500, "", .broken), (200, "{}", .broken), (0, "", .notReached)])
    func whatGoesWrongLeavesNobodySignedIn(status: Int, answer: String, expected: FondError) async {
        let (server, tokens) = server(status, answer)
        await #expect(throws: expected) { _ = try await server.open(.yours) }
        #expect(tokens.read() == nil)
    }
}

private final class FakeNetwork: URLProtocol {
    static let answer = Mutex<(status: Int, body: String)>((500, ""))
    static let seen = Mutex("")

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        Self.seen.withLock { $0 = "\(request.httpMethod ?? "") \(request.url?.path() ?? "")" }
        let (status, body) = Self.answer.withLock(\.self)
        guard status > 0 else { return client!.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost)) }
        client!.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client!.urlProtocol(self, didLoad: Data(body.utf8))
        client!.urlProtocolDidFinishLoading(self)
    }
}
