import Foundation
import Testing
@testable import FondKit

@MainActor struct ChangingSavesTests {
    private let ok = FakeServer.Answer.json(204, "")
    private let lost = FakeServer.Answer.fails(URLError(.notConnectedToInternet))
    private let guess = save("a", #""places":[{"name":"Casa Lume","source":"estimated","city":{"value":"Porto","source":"estimated"}}],"state":"read""#)

    private func list(_ answers: FakeServer.Answer..., saves: [String]? = nil) async throws -> (SavesList, FakeServer) {
        let server = FakeServer([page(saves ?? [guess, save("b")])] + answers)
        let list = SavesList(session: server.session().0)
        try await list.refresh()
        return (list, server)
    }
    private func page(_ saves: [String]) -> FakeServer.Answer { .ok(#"{"saves":[\#(saves.joined(separator: ","))]}"#) }
    private func sent(_ server: FakeServer) -> [String] { server.seen.dropFirst().map { "\($0.method) \($0.path) \($0.body.filter { !$0.isWhitespace })" } }

    @Test func aChangeShowsAndIsSent() async throws {
        let (list, server) = try await list(ok, ok, ok, ok)
        try await list.setDone(list.saves[0], true)
        try await list.setNote(list.saves[0], "  Window seat ")
        try await list.setNote(list.saves[0], "Window seat") // nothing new
        try await list.move(list.saves[0], to: .travelSpot)
        try await list.move(list.saves[0], to: .travelSpot)
        #expect(list.undo?.message == "Moved to Travel spots")
        try await list.confirmPlace(list.saves[0])
        #expect(list.saves[0].headline == "Casa Lume" && list.saves[0].detail == "Porto")
        #expect(list.saves[0].places[0].source == .estimated)
        #expect(list.saves[0].done && list.saves[0].note == "Window seat" && list.saves[0].category == .travelSpot)
        #expect(sent(server) == [#"PATCH /v1/saves/a {"done":true}"#, #"PATCH /v1/saves/a {"note":"Windowseat"}"#, #"PATCH /v1/saves/a {"category":"travel_spot"}"#, #"PATCH /v1/saves/a {"confirmed_place":"CasaLume"}"#])
    }

    @Test func aRefusedChangeGoesAwayAgainAndNothingElseDoes() async throws {
        let (list, _) = try await list(ok, lost)
        try await list.setDone(list.saves[0], true)
        await #expect(throws: FondError.notReached) { try await list.move(list.saves[0], to: .recipe) }
        #expect(list.saves[0].category == .foodPlace && list.saves[0].done && list.undo == nil)
    }

    @Test func movingAndConfirmingCanBeTakenBack() async throws {
        let (list, server) = try await list(ok, ok, ok, ok)
        try await list.move(list.saves[0], to: .recipe)
        try await list.takeBack()
        try await list.confirmPlace(list.saves[0])
        try await list.takeBack()
        #expect(list.saves[0].category == .foodPlace && list.saves[0].isGuess && list.undo == nil)
        #expect(sent(server).last == #"PATCH /v1/saves/a {"confirmed_place":""}"#)
    }

    @Test func aDeletionIsSentOnlyOnceItCannotBeTakenBack() async throws {
        let (list, server) = try await list(ok)
        try await list.delete(list.saves[0])
        #expect(list.saves.map(\.id) == ["b"] && list.undo?.message == "Deleted “Probably Casa Lume”")
        try await list.takeBack()
        try await list.finishUndo()
        #expect(list.saves.map(\.id) == ["a", "b"] && sent(server).isEmpty)

        try await list.delete(list.saves[0])
        try await list.finishUndo()
        try await list.finishUndo()
        #expect(list.saves.map(\.id) == ["b"] && sent(server) == ["DELETE /v1/saves/a "])
    }

    @Test func refreshingDoesNotBringBackWhatIsBeingDeleted() async throws {
        let (list, _) = try await list(page([guess, save("b")]))
        try await list.delete(list.saves[0])
        try await list.refresh()
        #expect(list.saves.map(\.id) == ["b"])
    }

    @Test func theNextChangeSendsTheDeletionBeforeIt() async throws {
        let (list, server) = try await list(ok, ok, lost)
        try await list.delete(list.saves[0])
        try await list.move(list.saves[0], to: .recipe)
        #expect(sent(server) == ["DELETE /v1/saves/a ", #"PATCH /v1/saves/b {"category":"recipe"}"#])
        try await list.delete(list.saves[0])
        await #expect(throws: FondError.notReached) { try await list.finishUndo() }
        #expect(list.saves.map(\.id) == ["b"]) // back again
    }

    @Test func aSaveThatIsGoneLeavesTheBoard() async throws {
        let (list, _) = try await list(.refused(404, "not_found"), .refused(404, "not_found"))
        await #expect(throws: FondError.refused(.notFound)) { try await list.setDone(list.saves[0], true) }
        try await list.delete(list.saves[0])
        try await list.finishUndo() // already deleted, so nothing to say
        #expect(list.saves.isEmpty)
    }

    @Test func tappingTwiceEndsOnTheSecondTapAlsoWhenTheScreenIsLeft() async throws {
        let (list, server) = try await list(ok, ok)
        let save = list.saves[0]
        let first = Task { try await list.setDone(save, true) }, second = Task { try await list.setDone(save, false) }
        first.cancel()
        _ = await (first.result, second.result)
        #expect(!list.saves[0].done && sent(server).count == 2 && sent(server)[1].contains("false"))
    }
}
