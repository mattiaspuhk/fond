import Foundation
import Testing
@testable import FondKit

@MainActor struct SearchTests {
    private let ok = FakeServer.Answer.json(204, "")
    private func page(_ saves: String..., next: String? = nil) -> FakeServer.Answer {
        .ok(#"{"saves":[\#(saves.joined(separator: ","))]\#(next.map { #","next":"\#($0)""# } ?? "")}"#)
    }
    private func start(_ answers: FakeServer.Answer...) async throws -> (SavesList, FoundSaves, FakeServer) {
        let server = FakeServer([page(save("a"))] + answers)
        let list = SavesList(session: server.session().0)
        try await list.refresh()
        return (list, FoundSaves(in: list), server)
    }

    @Test func onlySaysWhatIsLookedFor() async throws {
        let (_, found, server) = try await start(page(save("b"), next: "b"), page(save("c")))
        #expect(found.search == nil && Search(words: " \n").isEmpty)
        let search = Search(words: " ramen ")
        try await found.look(for: search)
        try await found.loadMore(at: found.saves[0])
        try await found.loadMore(at: found.saves[1])
        #expect(found.search == search && found.saves.map(\.id) == ["b", "c"])
        #expect(server.seen.dropFirst().map(\.path) == ["/v1/search", "/v1/search"])
        let sent = server.seen.map { $0.body.filter { !$0.isWhitespace } }
        #expect(sent[1] == #"{"words":"ramen"}"#)
        #expect(sent[2].contains(#""after":"b""#) && sent[2].contains(#""words":"ramen""#))
    }

    @Test func aChangeShowsOnTheBoardAndInTheSearch() async throws {
        let (list, found, _) = try await start(page(save("a"), save("b")), ok, ok, ok)
        try await found.look(for: Search(category: .foodPlace))
        try await list.setDone(found.saves[1], true) // not on the board
        #expect(found.saves[1].done && list.latest("b")?.done == true && list.saves.map(\.id) == ["a"])

        try await list.move(found.saves[0], to: .recipe)
        #expect(found.saves.map(\.id) == ["b"] && list.saves[0].category == .recipe)
        try await list.takeBack()
        #expect(found.saves.map(\.id) == ["a", "b"])

        try await list.delete(found.saves[0])
        #expect(found.saves.map(\.id) == ["b"] && list.saves.isEmpty)
    }

    @Test func anAnswerFromBeforeAChangeIsAskedForAgain() async throws {
        let (list, found, server) = try await start(ok, page(save("a")))
        // The change is accepted while the search is on its way.
        var asked = 0
        let answer = try await list.load { session in
            asked += 1
            if asked == 1 {
                try await list.setDone(list.saves[0], true)
                return SavesPage(saves: [try decoded(save("a"))])
            }
            return try await session.search(Search(words: "x"))
        }
        #expect(asked == 2 && answer.saves.map(\.id) == ["a"] && server.seen.count == 3 && found.saves.isEmpty)
    }

    @Test func whatWasFoundStaysWhenTheNextSearchFails() async throws {
        let (_, found, _) = try await start(page(save("b")), .fails(URLError(.notConnectedToInternet)))
        try await found.look(for: Search(words: "x"))
        await #expect(throws: FondError.notReached) { try await found.look(for: Search(words: "xy")) }
        #expect(found.search == Search(words: "x") && found.saves.map(\.id) == ["b"])
    }

    @Test func anAnswerToWhatSomeoneTypedBeforeIsDropped() async throws {
        let (_, found, _) = try await start(page(save("b")))
        let old = Task { try await found.look(for: Search(words: "x")) }
        old.cancel()
        _ = await old.result
        #expect(found.search == nil)
    }

    @Test func citiesSayHowManyAreGuesses() {
        #expect([(5, 0), (3, 2), (1, 1)].map { CityCount(name: "", count: $0, probably: $1).howMany } == ["5", "3, 2 of them probably", "1, probably"])
    }

    @Test func sampleDataCanBeSearched() async throws {
        let list = SavesList(session: Session.sample(isLinked: true)), found = FoundSaves(in: list)
        let overview = try await list.overview()
        #expect(overview.categories.map(\.category) == Category.allCases)
        #expect(overview.cities.map { "\($0.name) \($0.howMany)" } == ["London 4, 1 of them probably", "New York 2, 1 of them probably", "Copenhagen 1", "Florence 1", "Leeds 1", "Lisbon 1", "Munich 1", "Porto 1, probably"])
        for (search, count) in [(Search(words: "tiny"), 2), (Search(words: "london noodle"), 1), (Search(city: "London"), 4), (Search(words: "zzz"), 0)] {
            try await found.look(for: search)
            #expect(found.saves.count == count)
        }
        for category in overview.categories {
            try await found.look(for: Search(category: category.category))
            #expect(found.saves.count == category.count)
        }
    }
}
