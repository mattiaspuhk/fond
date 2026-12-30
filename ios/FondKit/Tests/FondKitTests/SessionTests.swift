import CryptoKit
import Foundation
import Testing
@testable import FondKit

@MainActor struct SessionTests {
    @Test func signingInKeepsTheTokenAndUsesIt() async throws {
        let server = FakeServer(.ok(#"{"session_token":"FAKE_NEW","me":{"save_count":0,"maps_app":"apple"}}"#), .ok(linked))
        let (session, tokens) = server.session(token: nil)
        #expect(!session.isSignedIn)

        let nonce = SignInNonce()
        try await session.signIn(identityToken: "FAKE_ID", authorizationCode: "FAKE_CODE", nonce: nonce)
        #expect(session.isSignedIn && session.me?.instagram == nil)
        #expect(tokens.read() == "FAKE_NEW")
        #expect(server.seen[0].token == nil)
        #expect(server.seen[0].body.contains(nonce.secret) && !server.seen[0].body.contains(nonce.hash))

        try await session.refresh()
        #expect(session.me?.instagram?.username == "fake_ann")
        #expect(server.seen[1] == .init(method: "GET", path: "/v1/me", token: "Bearer FAKE_NEW", body: ""))
    }

    @Test func aRefusedSignInLeavesThePhoneSignedOut() async {
        let (session, tokens) = FakeServer(.refused(401, "sign_in_refused")).session(token: nil)
        await #expect(throws: FondError.refused(.signInRefused)) { try await session.signIn(identityToken: "x", authorizationCode: "x", nonce: .init()) }
        #expect(!session.isSignedIn && tokens.read() == nil)
    }

    @Test func aSessionTheServerForgotSignsThePhoneOut() async {
        let (session, tokens) = FakeServer(.refused(401, "signed_out")).session()
        #expect(session.isSignedIn)
        await #expect(throws: FondError.refused(.signedOut)) { try await session.refresh() }
        #expect(!session.isSignedIn && session.me == nil && tokens.read() == nil)
    }

    @Test(arguments: [
        (FakeServer.Answer.fails(URLError(.notConnectedToInternet)), FondError.notReached),
        (.json(500, "Internal Server Error"), .broken), (.json(502, "<html>"), .broken), (.ok("{}"), .broken), (.refused(400, "bad_request"), .refused(.badRequest)),
    ])
    func anythingElseThatGoesWrongDoesNot(answer: FakeServer.Answer, expected: FondError) async {
        let (session, tokens) = FakeServer(answer).session()
        await #expect(throws: expected) { try await session.refresh() }
        #expect(session.isSignedIn && tokens.read() == "FAKE_TOKEN")
    }

    @Test func theMapsAppShowsAtOnceAndGoesBackWhenRefused() async throws {
        let server = FakeServer(.ok(linked), .ok(linked.replacing("apple", with: "google")), .fails(URLError(.notConnectedToInternet)))
        let (session, _) = server.session()
        try await session.refresh()
        try await session.setMapsApp(.google)
        try await session.setMapsApp(.google) // nothing new
        await #expect(throws: FondError.notReached) { try await session.setMapsApp(.apple) }
        #expect(session.me?.mapsApp == .google && server.seen.count == 3)
        #expect(server.seen[1].method == "PATCH" && server.seen[1].path == "/v1/me" && server.seen[1].body.contains("google"))
    }

    @Test func cancellingIsNotAnError() async {
        let (session, _) = FakeServer(.fails(URLError(.cancelled))).session()
        await #expect(throws: CancellationError.self) { try await session.refresh() }
    }

    @Test(arguments: [FakeServer.Answer.json(204, ""), .fails(URLError(.notConnectedToInternet)), .refused(401, "signed_out")])
    func signingOutAlwaysWorks(answer: FakeServer.Answer) async {
        let server = FakeServer(answer)
        let (session, tokens) = server.session()
        await session.signOut()
        #expect(!session.isSignedIn && tokens.read() == nil)
        #expect(server.seen[0] == .init(method: "DELETE", path: "/v1/session", token: "Bearer FAKE_TOKEN", body: ""))
    }

    @Test func aLinkIsShownFirstAndThenClaimed() async throws {
        let server = FakeServer(.ok(#"{"username":"fake_ann","save_count":2}"#), .ok(linked))
        let (session, _) = server.session()
        let code = try #require(LinkCode(URL(string: "https://fond.example/l/c0de")!))
        #expect(try await session.preview(code) == .init(username: "fake_ann", saveCount: 2))
        #expect(session.me == nil)
        try await session.claim(code)
        #expect(session.me?.saveCount == 2)
        #expect(server.seen.map(\.path) == ["/v1/link/preview", "/v1/link/claim"])
        #expect(try server.seen.allSatisfy { try JSONDecoder().decode([String: String].self, from: Data($0.body.utf8)) == ["code": "c0de"] })
    }

    @Test(arguments: [(410, "link_expired", Refusal.linkExpired), (409, "already_linked", .alreadyLinked), (409, "instagram_taken", .instagramTaken)])
    func aRefusedLinkSaysWhy(status: Int, why: String, expected: Refusal) async throws {
        let (session, _) = FakeServer(.refused(status, why)).session()
        let code = try #require(LinkCode(URL(string: "https://fond.example/l/c0de")!))
        await #expect(throws: FondError.refused(expected)) { try await session.claim(code) }
        #expect(session.isSignedIn)
    }

    @Test(arguments: ["https://fond.example/", "https://fond.example/l", "https://fond.example/l/", "https://fond.example/s/c0de", "https://fond.example/l/c0de/more"])
    func otherLinksAreNotForLinking(url: String) { #expect(LinkCode(URL(string: url)!) == nil) }

    @Test func aNonceIsLongNewAndHashedLikeOnTheServer() {
        let (one, other) = (SignInNonce(), SignInNonce())
        #expect(one.secret.count == 64 && one.secret != other.secret)
        #expect(one.hash.count == 64 && one.hash == SHA256.hash(data: Data(one.secret.utf8)).map { String(format: "%02x", $0) }.joined())
    }
}

@MainActor struct SavesListTests {
    private func page(_ ids: [String], next: String? = nil) -> FakeServer.Answer {
        .ok(#"{"saves":[\#(ids.map { save($0) }.joined(separator: ","))]\#(next.map { #","next":"\#($0)""# } ?? "")}"#)
    }

    @Test func loadsTheNextPageAtTheLastRowOnly() async throws {
        let server = FakeServer(page(["a", "b"], next: "b"), page(["c"]))
        let list = SavesList(session: server.session().0)
        #expect(!list.hasLoaded)
        try await list.refresh()
        #expect(list.hasLoaded && list.saves.map(\.id) == ["a", "b"])
        try await list.loadMore(at: list.saves[0])
        #expect(server.seen.count == 1)
        try await list.loadMore(at: list.saves[1])
        #expect(list.saves.map(\.id) == ["a", "b", "c"])
        #expect(server.seen.map(\.path) == ["/v1/saves", "/v1/saves?after=b"])
        try await list.loadMore(at: list.saves[2]) // there is no more
        #expect(server.seen.count == 2)
    }

    @Test func aFailedRefreshKeepsWhatWasThere() async throws {
        let list = SavesList(session: FakeServer(page(["a"]), .fails(URLError(.timedOut))).session().0)
        try await list.refresh()
        await #expect(throws: FondError.notReached) { try await list.refresh() }
        #expect(list.saves.map(\.id) == ["a"])
    }

    @Test func readsTheServersDates() async throws {
        let list = SavesList(session: FakeServer(page(["a"])).session().0)
        try await list.refresh()
        #expect(abs(list.saves[0].savedAt.timeIntervalSince1970 - 1_797_508_800.123) < 0.01)
    }
}
