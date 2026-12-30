import Foundation
import Testing
@testable import FondKit

@MainActor struct AccountTests {
    @Test func theExportBecomesAFileWithEverythingInIt() async throws {
        let agent = #"{"id":"a","name":"Claude Code","created_at":"2026-12-17T12:00:00.123Z"}"#
        let sent = #"{"exported_at":"2026-12-30T09:00:00.000Z","account_made_at":"2026-12-01T12:00:00.000Z","instagram":{"username":"fake_ann"},"maps_app":"google","saves":[\#(save("s1", #""note":"FAKE / note","places":[],"state":"read""#))],"agents":[\#(agent)],"agent_connections":[{"id":"b","name":"FAKE agent","site":"agent.example","created_at":"2026-12-18T12:00:00.000Z"}]}"#
        let server = FakeServer(.ok(sent))
        let file = try await server.session().0.export().write()
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        #expect(server.seen.map { "\($0.method) \($0.path)" } == ["GET /v1/me/export"])
        #expect(file.lastPathComponent == "Fond 2026-12-30.json")
        let text = try String(contentsOf: file, encoding: .utf8)
        for part in [#""username" : "fake_ann""#, #""note" : "FAKE / note""#, #""name" : "Claude Code""#, #""site" : "agent.example""#, #""saved_at" : "2026-12-17T12:00:00Z""#] { #expect(text.contains(part)) }
    }

    @Test func deletingTheAccountSignsThePhoneOut() async throws {
        let server = FakeServer(.ok(#"{"left_at_apple":false}"#))
        let (session, tokens) = server.session()
        #expect(try await session.deleteAccount() == false)
        #expect(server.seen.map { "\($0.method) \($0.path)" } == ["DELETE /v1/me"])
        #expect(!session.isSignedIn && tokens.read() == nil)
    }

    @Test func whenAppleStillHasFondTheyAreToldBeforeTheyLeave() async throws {
        let (session, tokens) = FakeServer(.ok(#"{"left_at_apple":true}"#), .refused(401, "signed_out")).session()
        #expect(try await session.deleteAccount())
        #expect(session.isSignedIn)
        await session.signOut()
        #expect(!session.isSignedIn && tokens.read() == nil)
    }

    @Test func anAccountThatCouldNotBeDeletedIsStillThere() async {
        let (session, tokens) = FakeServer(.fails(URLError(.notConnectedToInternet))).session()
        await #expect(throws: FondError.notReached) { try await session.deleteAccount() }
        #expect(session.isSignedIn && tokens.read() != nil)
    }

    @Test func theSampleServerDoesBoth() async throws {
        let session = Session.sample(isLinked: true)
        #expect(try await !session.export().saves.isEmpty)
        #expect(try await session.deleteAccount() == false)
        #expect(!session.isSignedIn)
    }
}
