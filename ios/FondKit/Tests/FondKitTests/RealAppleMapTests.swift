import Foundation
import Testing
@testable import FondKit

/// The matching rule against the real Apple Maps, with real, well-known places. Off by default: it needs a connection,
/// and Apple allows about 50 searches a minute, so there are three sets to run a minute apart. The rule was made with the first two.
/// FOND_REAL_MAP=1 swift test --filter RealAppleMap, then the same with 2 and 3
@MainActor @Suite(.enabled(if: ProcessInfo.processInfo.environment["FOND_REAL_MAP"] != nil)) struct RealAppleMapTests {
    private struct Case { let name: String, city: String?, country: String?, category: FondKit.Category, area: String?, expected: String?, called: String? }

    /// The last word is the country it has to be in, and `called` its name on the map when that's another one.
    private static let there: [Case] = [
        food("Padella", "London", "UK", "GB"), food("Bao", "London", "United Kingdom", "GB"), food("Dishoom", "London", "UK", "GB", area: "Shoreditch", called: "Dishoom Shoreditch"),
        food("The Ledbury", "London", nil, "GB"), food("Hofbräuhaus", "Munich", "Germany", "DE"), food("Pastéis de Belém", "Lisbon", "Portugal", "PT"),
        food("Katz's Delicatessen", "New York", "USA", "US"), food("Noma", "Copenhagen", "Denmark", "DK"), food("Septime", "Paris", "France", "FR"),
        food("Bar Brutal", "Barcelona", "Spain", "ES"), food("Café Central", "Vienna", "Austria", "AT"), food("Roscioli", "Rome", "Italy", "IT"),
        food("Majestic Café", "Porto", "Portugal", "PT"), food("Lucali", "Brooklyn", "USA", "US"), food("Tartine Bakery", "San Francisco", "USA", "US"),
        spot("Uffizi Gallery", "Florence", "Italy", "IT"), spot("Senso-ji", "Tokyo", "Japan", "JP"), spot("Sagrada Família", "Barcelona", "Spain", "ES"),
        spot("Tower of London", "London", "UK", "GB"), spot("Livraria Lello", "Porto", "Portugal", "PT"), spot("Anne Frank House", "Amsterdam", "Netherlands", "NL"),
        spot("Cadini di Misurina", nil, "Italy", "IT"), spot("Lake Bled", nil, "Slovenia", "SI", called: "Lake Bled, Slovenia"), spot("Kadriorg Park", "Tallinn", "Estonia", "EE"),
    ]
    /// Not real, in another city, or with several branches.
    private static let notThere: [Case] = [
        food("Casa Lume", "Porto", "Portugal", nil), food("Tiny Noodle Bar", "London", "UK", nil), food("The Long Table", "Margate", "UK", nil),
        food("Dishoom", "London", "UK", nil), food("Joe's Pizza", "New York", "USA", nil), food("Pret A Manger", "London", "UK", nil),
        food("Katz's Delicatessen", "Boston", "USA", nil), food("Padella", "Manchester", "UK", nil), food("Noma", "Lisbon", "Portugal", nil),
        food("Hofbräuhaus", "Hamburg", "Germany", nil), food("The Ledbury", "Manchester", "UK", nil), food("Bao", nil, nil, nil),
        food("Rosa's", nil, "Italy", nil), food("Lumo Bakery", "Berlin", "Germany", nil), spot("Tower of London", "Paris", "France", nil),
        spot("Uffizi Gallery", "Rome", "Italy", nil), spot("Blue Lake", nil, "Italy", nil), spot("Viewpoint", "Lisbon", "Portugal", nil),
    ]

    private static let there2: [Case] = [
        food("St. John", "London", "UK", "GB"), food("Brasserie Lipp", "Paris", "France", "FR"), food("Café de Flore", "Paris", nil, "FR"),
        food("Ciclo", "Tallinn", "Estonia", "EE"), food("Zuni Café", "San Francisco", "USA", "US"), food("Harry's Bar", "Venice", "Italy", "IT"),
        food("Sukiyabashi Jiro", "Tokyo", "Japan", "JP"), food("Pujol", "Mexico City", "Mexico", "MX"), food("Cervejaria Ramiro", "Lisbon", "Portugal", "PT"),
        food("Coffee Collective", "Copenhagen", "Denmark", "DK", area: "Nørrebro"), food("Figlmüller", "Vienna", "Austria", "AT"), food("El Xampanyet", "Barcelona", "Spain", "ES"),
        spot("Louvre Museum", "Paris", "France", "FR"), spot("Fushimi Inari Taisha", "Kyoto", "Japan", "JP"), spot("Trolltunga", nil, "Norway", "NO"),
        spot("Plitvice Lakes National Park", nil, "Croatia", "HR"), spot("Belém Tower", "Lisbon", "Portugal", "PT"), spot("Alhambra", "Granada", "Spain", "ES"),
        spot("Charles Bridge", "Prague", "Czech Republic", "CZ"), spot("Tate Modern", "London", "UK", "GB"),
    ]
    private static let notThere2: [Case] = [
        food("Starbucks", "Seattle", "USA", nil), food("Five Guys", "Paris", "France", nil), food("Blue Bottle Coffee", "Tokyo", "Japan", nil),
        food("Pujol", "Madrid", "Spain", nil), food("Zuni Café", "Los Angeles", "USA", nil), food("Brasserie Lipp", "Brussels", "Belgium", nil),
        food("Figlmüller", "Prague", "Czech Republic", nil), food("Sukiyabashi Jiro", "Kyoto", "Japan", nil), food("Olive & Ember", "Lisbon", "Portugal", nil),
        food("Nonna Tilda", "Rome", "Italy", nil), food("Kafe Vaikus", "Tallinn", "Estonia", nil), food("The Corner Table", nil, "UK", nil),
        spot("Louvre Museum", "Lyon", "France", nil), spot("Charles Bridge", "Vienna", "Austria", nil), spot("Tate Modern", "Edinburgh", "UK", nil),
        spot("Secret Beach", nil, "Greece", nil), spot("Hidden Waterfall", nil, "Iceland", nil), spot("Trolltunga", nil, "Sweden", nil),
    ]

    private static let there3: [Case] = [
        food("Barrafina", "London", "UK", "GB", area: "Soho"), food("Chiltern Firehouse", "London", "UK", "GB"), food("Le Servan", "Paris", "France", "FR"),
        food("Clamato", "Paris", "France", "FR"), food("Quimet & Quimet", "Barcelona", "Spain", "ES"), food("Da Enzo al 29", "Rome", "Italy", "IT"),
        food("Trattoria Mario", "Florence", "Italy", "IT"), food("F12", "Stockholm", "Sweden", "SE"), food("Olympia", "Helsinki", "Finland", "FI"),
        food("Russ & Daughters", "New York", "USA", "US"), food("Swan Oyster Depot", "San Francisco", "USA", "US"), food("Taberna da Rua das Flores", "Lisbon", "Portugal", "PT"),
        food("Barrafina", "Madrid", "Spain", "ES"), food("Eataly", "Porto", "Portugal", "PT"),
        spot("Pena Palace", "Sintra", "Portugal", "PT"), spot("Rijksmuseum", "Amsterdam", "Netherlands", "NL"), spot("Neuschwanstein Castle", nil, "Germany", "DE"),
        spot("Preikestolen", nil, "Norway", "NO"), spot("Pantheon", "Rome", "Italy", "IT"), spot("Lake Bohinj", nil, "Slovenia", "SI"),
    ]
    private static let notThere3: [Case] = [
        food("Le Servan", "Nice", "France", nil), food("Caravan", "London", "UK", nil),
        food("Quimet & Quimet", "Valencia", "Spain", nil), food("Russ & Daughters", "Chicago", "USA", nil), food("Shake Shack", "New York", "USA", nil),
        food("Mirabel & Finch", "London", "UK", nil), food("Ravintola Lumikuu", "Helsinki", "Finland", nil),
        food("Honest Burgers", "London", "UK", nil), spot("Rijksmuseum", "Rotterdam", "Netherlands", nil), spot("Pena Palace", "Porto", "Portugal", nil),
        spot("Black Lake", nil, "Italy", nil), spot("Pantheon", "Milan", "Italy", nil), spot("Old Mill Viewpoint", nil, "Portugal", nil),
    ]

    @Test func findsWhatIsThereAndNothingElse() async throws {
        let (there, notThere) = switch ProcessInfo.processInfo.environment["FOND_REAL_MAP"] {
        case "2": (Self.there2, Self.notThere2)
        case "3": (Self.there3, Self.notThere3)
        default: (Self.there, Self.notThere)
        }
        let map = RealAppleMap()
        var (right, missed, wrong, firstWrong) = (0, 0, 0, 0)
        for item in there + notThere {
            let wanted = Wanted(try place(item), in: item.category)
            let spots = try await map.search(wanted.searchWords)
            let match = try await wanted.match(in: spots) { try await map.city([item.city, item.country].compactMap(\.self).joined(separator: ", ")) }
            let isRight = item.expected == nil ? match == nil : match?.country == item.expected && Wanted.words(match!.name) == Wanted.words(item.called ?? item.name)
            if isRight { right += 1 } else if match == nil { missed += 1 } else { wrong += 1 }
            if let first = spots.first, item.expected == nil || first.country != item.expected { firstWrong += 1 }
            print(isRight ? "ok    " : match == nil ? "missed" : "WRONG ", wanted.searchWords, "->", match.map { "\($0.name), \($0.within)" } ?? "none", "| first of \(spots.count):", spots.first.map { "\($0.name), \($0.city ?? "-")" } ?? "-")
        }
        print("\(there.count) real, \(notThere.count) not: \(right) right, \(missed) missed, \(wrong) wrong. Taking the first result: at least \(firstWrong) wrong")
        #expect(wrong == 0)
    }

    private func place(_ item: Case) throws -> Place {
        func detail(_ value: String?) -> Components.Schemas.Detail? { value.map { .init(value: $0, source: .creator) } }
        return Place(name: item.name, source: .creator, area: detail(item.area), city: detail(item.city), country: detail(item.country))
    }
    private static func food(_ name: String, _ city: String?, _ country: String?, _ expected: String?, area: String? = nil, called: String? = nil) -> Case { Case(name: name, city: city, country: country, category: .foodPlace, area: area, expected: expected, called: called) }
    private static func spot(_ name: String, _ city: String?, _ country: String?, _ expected: String?, called: String? = nil) -> Case { Case(name: name, city: city, country: country, category: .travelSpot, area: nil, expected: expected, called: called) }
}
