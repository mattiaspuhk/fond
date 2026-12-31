import Foundation
import Testing
@testable import FondKit

@MainActor struct AgentTests {
    private let agent = #"{"id":"a","name":"Claude Code","created_at":"2026-12-17T12:00:00.123Z"}"#

    @Test func aTokenIsMadeListedAndRevoked() async throws {
        let server = FakeServer(.ok(#"{"token":"fond_pat_FAKE","saved":\#(agent)}"#), .ok(#"{"tokens":[\#(agent)]}"#), .json(204, ""))
        let (session, _) = server.session()
        let new = try await session.createAgentToken(name: "Claude Code")
        #expect(new.token == "fond_pat_FAKE")
        #expect(try await session.agentTokens() == [new.saved])
        try await session.revokeAgentToken("a")
        #expect(server.seen.map(\.method) == ["POST", "GET", "DELETE"])
        #expect(server.seen.map(\.path) == ["/v1/agent-tokens", "/v1/agent-tokens", "/v1/agent-tokens/a"])
        #expect(try JSONDecoder().decode([String: String].self, from: Data(server.seen[0].body.utf8)) == ["name": "Claude Code"])
        #expect(session.claudeCodeCommand(for: new) == #"claude mcp remove --scope user fond >/dev/null 2>&1; claude mcp add --transport http --scope user fond https://fond.example/mcp --header "Authorization: Bearer fond_pat_FAKE""#)
    }

    @Test func anAgentThatSignedInIsListedAndDisconnected() async throws {
        let server = FakeServer(.ok(#"{"can_sign_in":true,"connections":[{"id":"c","name":"FAKE agent","site":"agent.example","created_at":"2026-12-17T12:00:00.123Z"}]}"#), .json(204, ""), .refused(404, "not_found"), .refused(400, "bad_request"))
        let (session, _) = server.session()
        let found = try await session.agentConnections()
        #expect(found.canSignIn)
        #expect(found.connections.map { $0.fromWhere() } == ["From agent.example. Not used yet"])
        try await session.disconnect("c")
        try await session.disconnect("c") // the agent left by itself in the meantime
        await #expect(throws: FondError.refused(.badRequest)) { try await session.disconnect("c") }
        #expect(server.seen.map(\.method) == ["GET", "DELETE", "DELETE", "DELETE"])
        #expect(server.seen[1].path == "/v1/agent-connections/c")
        #expect(session.claudeCodeCommand() == "claude mcp remove --scope user fond >/dev/null 2>&1; claude mcp add --transport http --scope user fond https://fond.example/mcp && claude mcp login fond")
    }

    @Test func aServerThatForgotTheSessionSignsThePhoneOut() async {
        let (session, _) = FakeServer(.refused(401, "signed_out")).session()
        await #expect(throws: FondError.refused(.signedOut)) { try await session.agentTokens() }
        #expect(!session.isSignedIn)
    }

    @Test func saysWhenAnAgentLastCame() {
        let now = Date.now
        func agent(_ ago: TimeInterval?) -> AgentToken { .init(id: "a", name: "x", createdAt: now, lastUsedAt: ago.map { now.addingTimeInterval(-$0) }) }
        #expect(agent(nil).lastUsed(now: now) == "Not used yet")
        #expect(agent(3 * 3600).lastUsed(now: now) == "Last used 3 hours ago")
        #expect(agent(-60).lastUsed(now: now) == "Last used now") // the server's clock is ahead
    }

    @Test func theSampleServerRemembersThem() async throws {
        let session = Session.sample()
        let before = try await session.agentTokens()
        let new = try await session.createAgentToken(name: "Other")
        #expect(try await session.agentTokens() == [new.saved] + before)
        try await session.revokeAgentToken(new.saved.id)
        #expect(try await session.agentTokens() == before)
        try await session.disconnect(session.agentConnections().connections[0].id)
        #expect(try await session.agentConnections().connections.isEmpty)
    }
}
