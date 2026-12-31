import Foundation
import Testing
@testable import FondKit

@MainActor struct SampleServerTests {
    @Test func everyScreenHasSomethingToShow() async throws {
        let session = Session.sample()
        try await session.refresh()
        #expect(session.isSignedIn && session.me?.instagram == nil)

        let code = try #require(LinkCode(SampleServer.link))
        let preview = try await session.preview(code)
        #expect(session.me?.instagram == nil)
        try await session.claim(code)
        try await session.refresh()
        #expect(session.me?.instagram?.username == preview.username)

        let list = SavesList(session: session)
        try await list.refresh()
        #expect(list.saves.count == preview.saveCount && list.saves.count == session.me?.saveCount)
        #expect(Set(list.saves.map(\.id)).count == list.saves.count)
        #expect(list.saves.map(\.savedAt) == list.saves.map(\.savedAt).sorted(by: >))
        #expect(Set(list.saves.map(\.category)) == Set(Category.allCases))
        #expect(Set(list.saves.map(\.state)) == [.reading, .read, .unreadable])
        #expect(list.sections.map(\.category) == Category.allCases)
        #expect(list.reading.count + list.sections.flatMap(\.saves).count == list.saves.count)
        #expect(list.saves[1].headline == "Tiny Noodle Bar" && list.saves[1].detail == "Soho, probably London")
        #expect(list.saves[3].headline == "Probably Cadini di Misurina")

        await session.signOut()
        #expect(!session.isSignedIn)
    }

    @Test func remembersWhatWasDoneToASave() async throws {
        let list = SavesList(session: Session.sample(isLinked: true))
        try await list.refresh()
        let count = list.saves.count
        try await list.move(list.saves[1], to: .recipe)
        try await list.delete(list.saves[2])
        try await list.finishUndo()
        try await list.refresh()
        #expect(list.saves.count == count - 1 && list.saves[1].category == .recipe)
    }

    @Test func remembersAPlaceThatWasPutRight() async throws {
        let list = SavesList(session: Session.sample(isLinked: true))
        try await list.refresh()
        let guess = try #require(list.saves.first { $0.name == "Casa Lume" })
        try await list.correctPlace(guess, guess.places[0], name: "Bao", city: "Leeds", applePlaceID: "IFAKE1")
        try await list.refresh()
        #expect(list.latest(guess.id)?.headline == "Bao")
        #expect(try await list.overview().cities.first { $0.name == "Leeds" }?.probably == 0)
        try await list.takeBack()
        try await list.refresh()
        #expect(list.latest(guess.id) == guess)
    }

    @Test func remembersWhichMapsApp() async throws {
        let session = Session.sample()
        try await session.refresh()
        try await session.setMapsApp(.google)
        try await session.claim(#require(LinkCode(SampleServer.link)))
        #expect(session.me?.mapsApp == .google)
    }

    @Test func hasACompleteRecipeAPartialOneAndOneWithoutAmounts() async throws {
        let list = SavesList(session: Session.sample(isLinked: true))
        try await list.refresh()
        let sources = list.saves.compactMap(\.recipe).map { Set($0.ingredients.map(\.amount?.source)) }
        #expect(sources == [[.creator], [.creator, .website, .estimated, nil], [nil], [.website]])
        #expect(list.saves.contains { $0.category == .recipe && $0.recipe == nil })
    }

    @Test func takesALinkAndAFile() async throws {
        let session = Session.sample(isLinked: true), list = SavesList(session: session)
        try await list.refresh()
        let added = try await list.add(linkIn: "example.com/orzo")
        await list.follow(added.save, askingEvery: .zero)
        #expect(list.saves[0].headline == "A page on example.com")
        #expect(try await !list.add(linkIn: "https://example.com/orzo").isNew)
        await #expect(throws: FondError.refused(.fromInstagram)) { try await list.add(linkIn: "https://www.instagram.com/p/FAKE/") }

        let count = list.saves.count
        try await session.importSaves(from: Data(), askingEvery: .zero)
        try await list.refresh()
        #expect(list.saves.count == count && list.linkCount == 240 && session.lastImport?.added == 240)
        try await session.importSaves(from: Data(), askingEvery: .zero)
        #expect(session.lastImport?.added == 0)
    }

    @Test func withoutInstagramThereIsOnlyWhatWasAddedHere() async throws {
        let session = Session.sample(), list = SavesList(session: session)
        try await list.refresh()
        #expect(list.saves.isEmpty)
        _ = try await list.add(linkIn: "example.com/orzo")
        try await session.importSaves(from: Data(), askingEvery: .zero)
        try await list.refresh()
        #expect(list.saves.count == 1 && list.linkCount == 240 && session.me?.instagram == nil && session.me?.saveCount == 241)
        try await session.claim(#require(LinkCode(SampleServer.link)))
        try await list.refresh()
        #expect(list.saves.count > 10 && list.linkCount == 240)
    }

    @Test func startsOverEveryTime() async throws {
        try await Session.sample().claim(#require(LinkCode(SampleServer.link)))
        let again = Session.sample()
        try await again.refresh()
        #expect(again.me?.instagram == nil)
    }
}
