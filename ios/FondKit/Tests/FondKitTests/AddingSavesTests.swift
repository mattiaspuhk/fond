import Foundation
import Testing
@testable import FondKit

@MainActor struct AddingSavesTests {
    private let site = #""url":"https://example.com/orzo","website":{"site":"example.com"}"#
    private func page(_ saves: [String], links: Int = 0, next: String? = nil) -> FakeServer.Answer {
        .ok(#"{"saves":[\#(saves.joined(separator: ","))],"link_count":\#(links)\#(next.map { #","next":"\#($0)""# } ?? "")}"#)
    }
    private func link(_ id: String, _ day: String = "2023-03-04", more: String = "") -> String {
        #"{"id":"\#(id)","saved_at":"\#(day)T12:00:00.000Z","category":"other","done":false,"places":[],"tips":[],"state":"link_only","url":"https://www.instagram.com/p/FAKE/"\#(more)}"#
    }
    private func reading(_ id: String) -> String { save(id, #""places":[],"state":"reading",\#(site)"#, category: "other") }

    // MARK: A link

    @Test func aLinkShowsAtOnceAndThenWhatWasRead() async throws {
        let server = FakeServer(page([save("a")]), .ok(#"{"save":\#(reading("new")),"is_new":true}"#), .ok(reading("new")), .fails(URLError(.timedOut)), .ok(save("new", #""title":{"value":"Orzo","source":"website"},"places":[],"state":"read",\#(site)"#, category: "recipe")))
        let list = SavesList(session: server.session().0)
        try await list.refresh()
        let added = try await list.add(linkIn: "Look: https://example.com/orzo")
        #expect(added.isNew && list.reading.map(\.id) == ["new"] && list.reading[0].headline == "Looking at example.com")
        await list.follow(added.save, askingEvery: .zero)
        #expect(list.latest("new")?.headline == "Orzo" && list.latest("new")?.detail == "example.com" && list.saves.count == 2)
        #expect(server.seen.dropFirst().map { "\($0.method) \($0.path)" } == ["POST /v1/saves", "GET /v1/saves/new", "GET /v1/saves/new", "GET /v1/saves/new"])
        #expect(server.seen[1].body.contains("Look: https:"))
    }

    @Test func oneTheyHadIsNotShownTwice() async throws {
        let had = save("a", #""places":[],"state":"read",\#(site)"#)
        let server = FakeServer(page([had]), .ok(#"{"save":\#(had),"is_new":false}"#))
        let list = SavesList(session: server.session().0)
        try await list.refresh()
        let added = try await list.add(linkIn: "example.com/orzo")
        await list.follow(added.save, askingEvery: .zero)
        #expect(!added.isNew && list.saves.map(\.id) == ["a"] && server.seen.count == 2)
    }

    @Test func aPageThatTurnsOutToBeOneTheyHadMakesWayForIt() async throws {
        let server = FakeServer(.ok(#"{"save":\#(reading("new")),"is_new":true}"#), .refused(404, "not_found"), page([save("a")]))
        let list = SavesList(session: server.session().0)
        let added = try await list.add(linkIn: "example.com/orzo?ref=1")
        await list.follow(added.save, askingEvery: .zero)
        #expect(list.saves.map(\.id) == ["a"])
    }

    @Test func newSavesShowUpByThemselves() async throws {
        let read = save("new", #""title":{"value":"Orzo","source":"creator"},"places":[],"state":"read""#, category: "recipe")
        let server = FakeServer(page([save("a")]), page([reading("new"), save("a")]), .fails(URLError(.timedOut)), page([read, save("a")]))
        let list = SavesList(session: server.session().0)
        try await list.refresh()
        let watching = Task { await list.keepUp(soon: .milliseconds(1), later: .seconds(60)) }
        defer { watching.cancel() }
        while list.latest("new")?.state != .read { try await Task.sleep(for: .milliseconds(1)) }
        #expect(list.saves.map(\.id) == ["new", "a"] && list.saves[0].headline == "Orzo")
        try await Task.sleep(for: .milliseconds(50))
        #expect(server.seen.count == 4) // nothing is being read any more, so the next time is much later
    }

    @Test func catchingUpKeepsThePagesThatWereLoaded() async throws {
        let server = FakeServer(page([save("d"), save("c")], next: "c"), page([save("b"), save("a")], next: "a"), page([save("e"), save("c")], next: "c"), page([save("g"), save("f")], next: "f"), page([save("e")]))
        let list = SavesList(session: server.session().0)
        try await list.refresh()
        try await list.loadMore(at: list.saves[1])
        try await list.catchUp() // e is new, and d was deleted elsewhere
        #expect(list.saves.map(\.id) == ["e", "c", "b", "a"])
        try await list.catchUp() // more is new than fits a page
        #expect(list.saves.map(\.id) == ["g", "f"])
        try await list.loadMore(at: list.saves[1])
        #expect(list.saves.map(\.id) == ["g", "f", "e"] && server.seen.last?.path.contains("after=f") == true)
    }

    @Test(arguments: [("from_instagram", "collection"), ("from_tiktok", "TikTok"), ("not_a_link", "isn't a link")])
    func aLinkThatIsNotForHereSaysWhereItBelongs(why: String, words: String) async throws {
        let list = SavesList(session: FakeServer(.refused(422, why)).session().0)
        let error = await #expect(throws: FondError.self) { try await list.add(linkIn: "FAKE") }
        #expect(error?.message.contains(words) == true && list.saves.isEmpty)
    }

    @Test func tooManyInAMinuteSaysToWait() async throws {
        let list = SavesList(session: FakeServer(.refused(429, "too_many_requests")).session().0)
        let error = await #expect(throws: FondError.refused(.tooManyRequests)) { try await list.add(linkIn: "example.com") }
        #expect(error?.message.contains("Wait a minute") == true)
    }

    @Test func aPageThatHasToWaitForTomorrowSaysSo() async throws {
        let later = Date.now.addingTimeInterval(3600).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        let paused = save("new", #""places":[],"state":"reading","paused_until":"\#(later)",\#(site)"#, category: "other")
        let list = SavesList(session: FakeServer(.ok(#"{"save":\#(reading("new")),"is_new":true}"#), .ok(paused), .fails(CancellationError())).session().0)
        let added = try await list.add(linkIn: "example.com/orzo")
        await list.follow(added.save, askingEvery: .zero)
        #expect(list.reading.pause()?.contains("1 save is waiting") == true)
    }

    // MARK: Old saves

    @Test func oldLinksStayOffTheBoardUntilTheyGetACategory() async throws {
        let server = FakeServer(page([save("a")], links: 2), page([link("x"), link("y", "2023-03-01")]), .json(204, ""), .json(204, ""), .json(204, ""))
        let list = SavesList(session: server.session().0), older = OlderSaves(in: list)
        try await list.refresh()
        try await older.refresh()
        #expect(list.saves.map(\.id) == ["a"] && list.linkCount == 2 && older.saves.map(\.id) == ["x", "y"])
        #expect(server.seen[1].path == "/v1/saves?only=links")

        try await list.move(older.saves[0], to: .recipe)
        #expect(list.saves.map(\.id) == ["a", "x"] && list.linkCount == 1 && older.saves.map(\.id) == ["y"])
        try await list.takeBack()
        #expect(list.saves.map(\.id) == ["a"] && list.linkCount == 2 && older.saves.count == 2)
        try await list.delete(older.saves[0])
        try await list.finishUndo()
        #expect(list.linkCount == 1 && older.saves.map(\.id) == ["y"])
    }

    @Test func signingOutSendsADeletionThatWasHeldBackAlsoOfAPageOrAnOldLink() async throws {
        for old in [true, false] {
            let server = FakeServer(page([save("a", #""places":[],"state":"read",\#(site)"#)], links: 1), page([link("x")]), .json(204, ""), .json(204, ""))
            let (session, _) = server.session()
            let list = SavesList(session: session), older = OlderSaves(in: list)
            try await list.refresh()
            try await older.refresh()
            try await list.delete(old ? older.saves[0] : list.saves[0])
            await session.signOut()
            #expect(server.seen.dropFirst(2).map { "\($0.method) \($0.path)" } == ["DELETE /v1/saves/\(old ? "x" : "a")", "DELETE /v1/session"])
        }
    }

    @Test func signingOutRightAfterAddingALinkStillSendsTheDeletion() async throws {
        let server = FakeServer(.ok(#"{"save":\#(reading("new")),"is_new":true}"#), .json(204, ""), .json(204, ""))
        let (session, _) = server.session()
        let list = SavesList(session: session)
        try await list.delete(try await list.add(linkIn: "example.com/orzo").save)
        await session.signOut()
        #expect(server.seen.map { "\($0.method) \($0.path)" } == ["POST /v1/saves", "DELETE /v1/saves/new", "DELETE /v1/session"])
    }

    @Test func oldLinksComeInPagesAndByMonth() async throws {
        let server = FakeServer(page([link("a", "2023-03-04"), link("b", "2023-03-01")], links: 3, next: "b"), .ok(#"{"saves":[\#(link("c", "2022-12-24"))]}"#))
        let older = OlderSaves(in: SavesList(session: server.session().0))
        try await older.refresh()
        try await older.loadMore(at: older.saves[0]) // not the last one
        #expect(server.seen.count == 1)
        try await older.loadMore(at: older.saves[1])
        #expect(older.months.map(\.saves.count) == [2, 1])
        #expect(server.seen[1].path.contains("after=b") && server.seen[1].path.contains("only=links"))
    }

    // MARK: A file

    private func state(_ status: String, done: Int, added: Int = 0, known: Int = 0) -> String { #"{"id":"FAKE","status":"\#(status)","total":300,"done":\#(done),"added":\#(added),"known":\#(known),"skipped":0}"# }

    @Test func aFileIsHandedOverAndFollowedToTheEnd() async throws {
        let server = FakeServer(.json(202, state("saving", done: 0)), .ok(state("saving", done: 100)), .fails(URLError(.notConnectedToInternet)), .json(500, "FAKE"), .json(502, "FAKE"), .ok(state("done", done: 300, added: 290, known: 5)), .ok(linked))
        let (session, _) = server.session()
        try await session.importSaves(from: Data("FAKE file".utf8), askingEvery: .zero)
        #expect(session.lastImport?.status == .done && session.me?.saveCount == 2)
        #expect(server.seen[0].body == "FAKE file" && server.seen[1].path == "/v1/imports/FAKE")
        #expect(session.lastImport?.result == "Added 290 saves. You had 10 already. Fond had read 5 of the new ones before, so those are on your board with the details. Of the others Fond only knows the link. You find them under Older saves, at the end of the board.")
    }

    @Test func aFileFondDoesNotKnowIsRefused() async throws {
        let (session, _) = FakeServer(.refused(422, "unknown_file")).session()
        await #expect(throws: FondError.refused(.unknownFile)) { try await session.importSaves(from: Data()) }
        #expect(session.lastImport == nil)
    }

    @Test(arguments: [("too_many_posts", FondError.refused(.tooManyPosts), "50,000"), ("too_many_old_saves", .refused(.tooManyOldSaves), "100,000 old saves"), ("still_importing", .refused(.stillImporting), "still adding")])
    func aFileFondCannotTakeSaysWhy(why: String, error: FondError, words: String) async throws {
        let (session, _) = FakeServer(.refused(422, why)).session()
        await #expect(throws: error) { try await session.importSaves(from: Data()) }
        #expect(error.message.contains(words))
    }

    @Test func followingAFileStopsWhenTheyAreSignedOut() async throws {
        let (session, _) = FakeServer(.json(202, state("saving", done: 0)), .json(500, "FAKE"), .refused(401, "signed_out")).session()
        await #expect(throws: FondError.refused(.signedOut)) { try await session.importSaves(from: Data(), askingEvery: .zero) }
        #expect(session.lastImport == nil)
    }

    @Test func saysWhatCameOfIt() {
        func result(_ total: Int, added: Int, known: Int = 0, status: Import.StatusPayload = .done) -> String { Import(id: "FAKE", status: status, total: total, done: status == .failed ? 100 : total, added: added, known: known, skipped: 0).result }
        #expect(result(0, added: 0) == "There were no posts in this file.")
        #expect(result(5, added: 0) == "You had all of these already.")
        #expect(result(1, added: 1) == "Added 1 save. Fond only knows its link. You find it under Older saves, at the end of the board.")
        #expect(result(1, added: 1, known: 1) == "Added 1 save. Fond had read 1 of the new ones before, so that one is on your board with the details.")
        #expect(result(300, added: 100, status: .failed).hasSuffix("Choose the file again to add the rest."))
    }

    @Test func onlyTheListOfSavesIsSent() {
        #expect(ExportFile.problem(with: "saved_posts.json", bytes: 400_000) == nil && ExportFile.problem(with: "Saved_posts (1).json", bytes: 1) == nil)
        #expect(ExportFile.problem(with: "liked_posts.json", bytes: 1)?.contains("saved_posts.json") == true)
        #expect(ExportFile.problem(with: "saved_posts.json", bytes: 20 * 1024 * 1024 + 1)?.contains("20 MB") == true)
    }

    // MARK: How they read

    @Test func anOldLinkSaysWhoAndWhy() throws {
        let post = try decoded(link("a", more: #","author":"fake.kitchen""#))
        #expect(post.headline == "Post by @fake.kitchen" && post.detail == nil && post.isOnlyALink)
        #expect(post.whatIsMissing?.contains("doesn't open links to Instagram") == true && post.origin().contains("the file you brought in"))
        #expect(try decoded(link("a")).headline == "Saved post")
    }

    @Test func aPageThatCouldNotBeReadSaysSoUnderItsAddress() throws {
        let page = try decoded(save("a", #""places":[],"state":"unreadable",\#(site)"#, category: "other"))
        #expect(page.headline == "example.com" && page.detail == "Couldn't read this page" && page.whatIsMissing != nil)
        #expect(page.link?.absoluteString == "https://example.com/orzo" && page.origin().hasSuffix("from example.com."))
        let post = try decoded(save("a", #""places":[],"state":"unreadable""#))
        #expect(post.headline == "Couldn't read this post" && post.whatIsMissing?.contains("save it once more") == true)
    }

    @Test func onlySafeAddressesAreOpenedOrLoaded() throws {
        func web(_ url: String, _ image: String) throws -> Save { try decoded(save("a", #""places":[],"state":"read","url":"\#(url)","website":{"site":"example.com","image":"\#(image)"}"#)) }
        let good = try web("http://example.com/a", "https://example.com/a.jpg")
        #expect(good.link != nil && good.picture != nil)
        let bad = try web("javascript:alert(1)", "http://example.com/a.jpg")
        #expect(bad.link == nil && bad.picture == nil)
        #expect(try decoded(save("a", #""places":[],"state":"read","url":"http://example.com/a""#)).link == nil)
    }
}
