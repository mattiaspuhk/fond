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
        try await list.confirmPlace(list.saves[0], list.saves[0].places[0])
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
        try await list.confirmPlace(list.saves[0], list.saves[0].places[0])
        try await list.takeBack()
        #expect(list.saves[0].category == .foodPlace && list.saves[0].isGuess && list.undo == nil)
        #expect(sent(server).last == #"PATCH /v1/saves/a {"confirmed_place":""}"#)
    }

    @Test func puttingAPlaceRightMakesItTheirsAndCanBeTakenBack() async throws {
        let (list, server) = try await list(ok, ok, ok, ok, ok)
        let before = list.saves[0].places
        try await list.correctPlace(list.saves[0], list.saves[0].places[0], name: " Bao ", city: "London", applePlaceID: "IFAKE1")
        let place = list.saves[0].places[0]
        #expect(list.saves[0].headline == "Bao" && list.saves[0].detail == "London" && place.source == .user && place.city?.source == .user)
        #expect(place.mapsLink(in: .apple).absoluteString == "https://maps.apple.com/place?place-id=IFAKE1" && list.undo?.message == "It's Bao")
        try await list.correctPlace(list.saves[0], list.saves[0].places[0], name: "Buns", city: "", applePlaceID: nil)
        try await list.takeBack()
        #expect(list.saves[0].places == [place])
        try await list.correctPlace(list.saves[0], list.saves[0].places[0], name: "Bao", city: "London", applePlaceID: "IFAKE1") // nothing new
        try await list.correctPlace(list.saves[0], list.saves[0].places[0], name: "  ", city: "London", applePlaceID: nil)
        #expect(server.seen.count == 4)
        let sent = try server.seen.dropFirst().map { try JSONDecoder().decode(Components.Schemas.SaveChange.self, from: Data($0.body.utf8)).place }
        #expect(sent == [
            PlaceChange(foundName: "Casa Lume", name: "Bao", city: "London", applePlaceId: "IFAKE1"),
            PlaceChange(foundName: "Casa Lume", name: "Buns"),
            PlaceChange(foundName: "Casa Lume", name: "Bao", city: "London", applePlaceId: "IFAKE1"),
        ])
        #expect(SaveChange.putBack(before[0]).body.place == PlaceChange(foundName: "Casa Lume"))
    }

    @Test func fixingTheCityLeavesTheCreatorsNameAlone() async throws {
        let bao = save("a", #""places":[{"name":"Bao","source":"creator","area":{"value":"Soho","source":"creator"},"city":{"value":"Leeds","source":"estimated"},"country":{"value":"UK","source":"estimated"}}],"state":"read""#)
        let (list, server) = try await list(ok, ok, saves: [bao])
        #expect(list.saves[0].facts.map(\.canFix) == [false, true]) // the city says which country
        try await list.correctCity(list.saves[0], list.saves[0].places[0], "London")
        #expect(list.saves[0].places[0].source == .creator && list.saves[0].detail == "Soho, London")
        #expect(list.saves[0].facts.map(\.source) == ["The creator said so", "You said so"] && !list.saves[0].facts.contains(where: \.canFix))
        try await list.takeBack()
        #expect(list.saves[0].detail == "Soho, probably Leeds")
        #expect(sent(server).last == #"PATCH /v1/saves/a {"place":{"found_name":"Bao"}}"#)
    }

    @Test func onePlaceOfSeveralCanBeConfirmedOrPutRightAndTakenBack() async throws {
        let places = #""places":[{"name":"Lumo","source":"creator","city":{"value":"Hamburg","source":"creator"},"found_name":"Lumo, Hamburg"},{"name":"Lumo","source":"estimated","city":{"value":"Berlin","source":"estimated"},"country":{"value":"Germany","source":"estimated"},"found_name":"Lumo, Berlin"},{"name":"Bao","source":"creator"}],"state":"read""#
        let (list, server) = try await list(ok, ok, ok, ok, ok, saves: [save("a", places)])
        let before = list.saves[0].places
        try await list.confirmPlace(list.saves[0], before[1])
        #expect(!list.saves[0].places[1].isGuess && list.saves[0].places[1].whereItIs == "Berlin" && list.saves[0].places[1].country == before[1].country)
        #expect([list.saves[0].places[0], list.saves[0].places[2]] == [before[0], before[2]] && list.undo?.message == "It's Lumo")
        try await list.takeBack()
        #expect(list.saves[0].places == before)
        try await list.correctPlace(list.saves[0], before[0], name: "Luma", city: "Hamburg", applePlaceID: "IFAKE1")
        try await list.confirmPlace(list.saves[0], before[2], applePlaceID: "IFAKE2")
        #expect(list.saves[0].places.map(\.name) == ["Luma", "Lumo", "Bao"] && list.saves[0].places[2].source == .creator)
        try await list.takeBack()
        #expect(list.saves[0].places[2] == before[2])
        let sent = try server.seen.dropFirst().map { try JSONDecoder().decode(Components.Schemas.SaveChange.self, from: Data($0.body.utf8)).place }
        #expect(sent == [
            PlaceChange(foundName: "Lumo, Berlin", name: "Lumo", city: "Berlin"),
            PlaceChange(foundName: "Lumo, Berlin"),
            PlaceChange(foundName: "Lumo, Hamburg", name: "Luma", city: "Hamburg", applePlaceId: "IFAKE1"),
            PlaceChange(foundName: "Bao", name: "Bao", applePlaceId: "IFAKE2"),
            PlaceChange(foundName: "Bao"),
        ])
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

    @Test func signingOutSendsWhatWasHeldBackFirst() async throws {
        let server = FakeServer([page([guess, save("b")]), ok, ok, ok])
        let (session, _) = server.session()
        let list = SavesList(session: session)
        try await list.refresh()
        try await list.delete(list.saves[0])
        let note = Task { try await list.setNote(list.saves[0], "Window seat") } // still on its way
        await Task.yield()
        await session.signOut()
        try await note.value
        #expect(sent(server) == [#"PATCH /v1/saves/b {"note":"Windowseat"}"#, "DELETE /v1/saves/a ", "DELETE /v1/session "])
        #expect(server.seen.allSatisfy { $0.token == "Bearer FAKE_TOKEN" })
        #expect(!session.isSignedIn && list.undo == nil)
    }

    @Test func signingOutWorksWhenTheDeletionCannotBeSent() async throws {
        let server = FakeServer([page([guess]), lost, lost])
        let (session, _) = server.session()
        let list = SavesList(session: session)
        try await list.refresh()
        try await list.delete(list.saves[0])
        await session.signOut()
        #expect(!session.isSignedIn && server.seen.count == 3)
    }

    @Test func someoneElseIsOnlyOpenedOnceTheDeletionIsSent() async throws {
        let server = FakeServer([page([guess]), lost, ok])
        let (session, _) = server.session()
        let list = SavesList(session: session)
        try await list.refresh()
        try await list.delete(list.saves[0])
        await #expect(throws: FondError.notReached) { try await session.finishSending() }
        #expect(list.saves.map(\.id) == ["a"]) // back on the board, as after any deletion that fails
        try await list.delete(list.saves[0])
        try await session.finishSending()
        #expect(sent(server) == ["DELETE /v1/saves/a ", "DELETE /v1/saves/a "])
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
