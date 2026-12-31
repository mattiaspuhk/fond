import CoreLocation
import Foundation
import Testing
@testable import FondKit

/// The matching rule against the real Apple Maps, with real, well-known places. Off by default: it needs a connection,
/// and Apple allows about 50 searches a minute, so there are seven sets to run a minute apart. The rule was made with all
/// of them. The fourth has the places of the demo saves, the fifth and sixth are about neighbourhoods, and the last about
/// addresses, as web pages give them.
/// FOND_REAL_MAP=1 swift test --filter RealAppleMap, then the same with 2 to 7
@MainActor @Suite(.enabled(if: ProcessInfo.processInfo.environment["FOND_REAL_MAP"] != nil)) struct RealAppleMapTests {
    private struct Case { let name: String, city: String?, country: String?, category: FondKit.Category, area: String?, expected: String?, called: String?, at: CLLocation?, address: String? }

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

    private static let there4: [Case] = [
        food("Cervejaria Ramiro", "Lisbon", "Portugal", "PT", area: "Intendente"), food("Pastéis de Belém", "Lisbon", "Portugal", "PT", area: "Belém"), food("Manteigaria", "Lisbon", "Portugal", "PT", area: "Chiado", at: (38.7108, -9.1440)),
        food("Time Out Market", "Lisbon", "Portugal", "PT", area: "Cais do Sodré"), food("Padella", "London", "United Kingdom", "GB", area: "Borough"), food("BAO", "London", "United Kingdom", "GB", area: "Lexington Street, Soho", at: (51.5131, -0.1370)),
        food("Hart Bageri", "Copenhagen", "Denmark", "DK", area: "Frederiksberg"), food("Coffee Collective", "Copenhagen", "Denmark", "DK", area: "Jægersborggade", at: (55.6937, 12.5423)), food("Prolog Coffee Bar", "Copenhagen", "Denmark", "DK", area: "Kødbyen"),
        food("Andersen & Maillard", "Copenhagen", "Denmark", "DK", area: "Nørrebro"), spot("Calouste Gulbenkian Museum", "Lisbon", "Portugal", "PT", area: "Avenidas Novas"), spot("Miradouro da Senhora do Monte", "Lisbon", "Portugal", "PT", area: "Graça"),
        spot("Museu Nacional do Azulejo", "Lisbon", "Portugal", "PT"), spot("Livraria Bertrand", "Lisbon", "Portugal", "PT", area: "Chiado"), spot("Oceanário de Lisboa", "Lisbon", "Portugal", "PT", area: "Parque das Nações"),
        spot("LX Factory", "Lisbon", "Portugal", "PT", area: "Alcântara"), spot("Castelo de São Jorge", "Lisbon", "Portugal", "PT"), spot("MAAT", "Lisbon", "Portugal", "PT"),
        spot("Pena Palace", "Sintra", "Portugal", "PT"), spot("glass pyramid", "Paris", "France", "FR"), spot("Barbican Conservatory", "London", "United Kingdom", "GB"),
        spot("Sky Garden", "London", "United Kingdom", "GB", area: "City of London"), spot("Louisiana Museum of Modern Art", "Humlebæk", "Denmark", "DK"),
    ]

    /// Most have branches, so it has to be the right one.
    private static let there5: [Case] = [
        food("Franco Manca", "London", "UK", "GB", area: "Brixton", at: (51.4627, -0.1120)), food("Kiln", "London", "UK", "GB", area: "Soho", at: (51.5113, -0.1355)),
        food("Dishoom", "London", "UK", "GB", area: "King's Cross", called: "Dishoom King's Cross", at: (51.5361, -0.1256)), food("Joe's Pizza", "New York", "USA", "US", area: "Greenwich Village", at: (40.7305, -74.0021)),
        food("Levain Bakery", "New York", "USA", "US", area: "Upper West Side", at: (40.7799, -73.9803)), food("Five Elephant", "Berlin", "Germany", "DE", area: "Kreuzberg", at: (52.4932, 13.4376)),
        food("Gasoline Grill", "Copenhagen", "Denmark", "DK", area: "Landgreven", at: (55.6835, 12.5850)), food("Juno the Bakery", "Copenhagen", "Denmark", "DK", area: "Østerbro", at: (55.7042, 12.5815)),
        food("Breizh Café", "Paris", "France", "FR", area: "Le Marais", at: (48.8611, 2.3621)), food("Winkel 43", "Amsterdam", "Netherlands", "NL", area: "Jordaan", at: (52.3796, 4.8862)),
        food("Afuri", "Tokyo", "Japan", "JP", area: "Ebisu", at: (35.6480, 139.7107)),
    ]
    /// Real, but not in that neighbourhood.
    private static let notThere5: [Case] = [
        food("Kiln", "London", "UK", nil, area: "Brixton"), food("Winkel 43", "Amsterdam", "Netherlands", nil, area: "De Pijp"), food("Juno the Bakery", "Copenhagen", "Denmark", nil, area: "Vesterbro"),
        food("Holybelly", "Paris", "France", nil, area: "Montmartre"), food("Five Elephant", "Berlin", "Germany", nil, area: "Charlottenburg"), food("Cervejaria Ramiro", "Lisbon", "Portugal", nil, area: "Belém"),
        food("Katz's Delicatessen", "New York", "USA", nil, area: "Upper West Side"), food("Café Central", "Vienna", "Austria", nil, area: "Prater"),
    ]

    private static let there6: [Case] = [
        food("Hoppers", "London", "UK", "GB", area: "Soho", called: "Hoppers Soho", at: (51.5131, -0.1312)), food("Pizza Pilgrims", "London", "UK", "GB", area: "Kingly Court", at: (51.5128, -0.1387)),
        food("Rose Bakery", "Paris", "France", "FR", area: "Rue des Martyrs", at: (48.8792, 2.3402)), food("Du Pain et des Idées", "Paris", "France", "FR", area: "Canal Saint-Martin", at: (48.8713, 2.3628)),
        food("Prince Street Pizza", "New York", "USA", "US", area: "Nolita", at: (40.7231, -73.9945)), food("Russ & Daughters", "New York", "USA", "US", area: "Lower East Side", at: (40.7226, -73.9883)),
        food("Foodhallen", "Amsterdam", "Netherlands", "NL", area: "Oud-West", at: (52.3673, 4.8683)), food("Bar Cañete", "Barcelona", "Spain", "ES", area: "El Raval", at: (41.3793, 2.1734)),
        food("Trapizzino", "Rome", "Italy", "IT", area: "Testaccio", at: (41.8784, 12.4757)), food("Curry 36", "Berlin", "Germany", "DE", area: "Kreuzberg", at: (52.4936, 13.3879)),
        spot("Jardim da Estrela", "Lisbon", "Portugal", "PT", area: "Estrela"), spot("Little Venice", "London", "UK", "GB", area: "Maida Vale"),
    ]
    private static let notThere6: [Case] = [
        food("Hoppers", "London", "UK", nil, area: "Greenwich"), food("Du Pain et des Idées", "Paris", "France", nil, area: "Montparnasse"), food("Foodhallen", "Amsterdam", "Netherlands", nil, area: "Noord"),
        food("Bar Cañete", "Barcelona", "Spain", nil, area: "Gràcia"), food("Prince Street Pizza", "New York", "USA", nil, area: "Harlem"), food("Lucali", "New York", "USA", nil, area: "Astoria"),
        spot("Jardim da Estrela", "Lisbon", "Portugal", nil, area: "Belém"), spot("Tate Modern", "London", "UK", nil, area: "Camden"),
    ]

    private static let there7: [Case] = [
        food("Dishoom Covent Garden", "London", "United Kingdom", "GB", at: (51.5124, -0.1269), address: "12 Upper St. Martin’s Lane"), food("Dishoom Shoreditch", "London", "United Kingdom", "GB", at: (51.5246, -0.0771), address: "7 Boundary Street"),
        food("Dishoom", "London", "United Kingdom", "GB", called: "Dishoom Shoreditch", at: (51.5246, -0.0771), address: "7 Boundary Street"), food("Dishoom", "London", "United Kingdom", "GB", called: "Dishoom King's Cross", at: (51.5361, -0.1256), address: "5 Stable Street"),
        food("Hoppers", "London", "United Kingdom", "GB", called: "Hoppers Soho", at: (51.5131, -0.1312), address: "49 Frith Street"), food("Padella", "London", "United Kingdom", "GB", address: "6 Southwark Street"),
        food("Russ & Daughters", "New York", "United States", "US", at: (40.7226, -73.9883), address: "179 East Houston Street"), food("Joe's Pizza", "New York", "United States", "US", at: (40.7305, -74.0021), address: "7 Carmine St"),
        food("Cervejaria Ramiro", "Lisbon", "Portugal", "PT", address: "Av. Almirante Reis 1 H"), food("Septime", "Paris", "France", "FR", address: "80 rue de Charonne"),
    ]
    /// Real, but not at that address.
    private static let notThere7: [Case] = [
        food("Dishoom", "London", "United Kingdom", nil, address: "99 Made-up Street"), food("Joe's Pizza", "New York", "United States", nil, address: "99 Made-up Avenue"), food("Padella", "London", "United Kingdom", nil, address: "99 Made-up Lane"),
    ]

    @Test func findsWhatIsThereAndNothingElse() async throws {
        let (there, notThere) = switch ProcessInfo.processInfo.environment["FOND_REAL_MAP"] {
        case "2": (Self.there2, Self.notThere2)
        case "3": (Self.there3, Self.notThere3)
        case "4": (Self.there4, [])
        case "6": (Self.there6, Self.notThere6)
        case "5": (Self.there5, Self.notThere5)
        case "7": (Self.there7, Self.notThere7)
        default: (Self.there, Self.notThere)
        }
        let map = RealAppleMap()
        var middles: [String: Spot?] = [:] // SavedMap remembers them too, because Apple limits these as well
        var (right, missed, wrong, firstWrong) = (0, 0, 0, 0)
        for item in there + notThere {
            let wanted = Wanted(try place(item), in: item.category)
            var spots: [Spot] = [], searches = 0
            let match = try await wanted.find {
                let found = try await map.search($0)
                if searches == 0 { spots = found }
                searches += 1
                return found
            } middle: {
                if let known = middles[$0] { return known }
                let found = try await map.city($0)
                middles[$0] = .some(found)
                return found
            }
            let isRight = item.expected == nil ? match == nil : match?.country == item.expected && Wanted.words(match!.name) == Wanted.words(item.called ?? item.name) && item.at.map { $0.distance(from: match!.location) < 500 } != false
            if isRight { right += 1 } else if match == nil { missed += 1 } else { wrong += 1 }
            if let first = spots.first, item.expected == nil || first.country != item.expected { firstWrong += 1 }
            print(isRight ? "ok    " : match == nil ? "missed" : "WRONG ", wanted.searchWords, "->", match.map { "\($0.name), \($0.within)" } ?? "none", "| first of \(spots.count):", spots.first.map { "\($0.name), \($0.city ?? "-")" } ?? "-", searches > 1 ? "| asked again" : "")
        }
        print("\(there.count) real, \(notThere.count) not: \(right) right, \(missed) missed, \(wrong) wrong. Taking the first result: at least \(firstWrong) wrong")
        #expect(wrong == 0)
    }

    private func place(_ item: Case) throws -> Place {
        func detail(_ value: String?) -> Components.Schemas.Detail? { value.map { .init(value: $0, source: .creator) } }
        return Place(name: item.name, source: .creator, address: detail(item.address), area: detail(item.area), city: detail(item.city), country: detail(item.country))
    }
    private static func food(_ name: String, _ city: String?, _ country: String?, _ expected: String?, area: String? = nil, called: String? = nil, at: (Double, Double)? = nil, address: String? = nil) -> Case { Case(name: name, city: city, country: country, category: .foodPlace, area: area, expected: expected, called: called, at: at.map { CLLocation(latitude: $0.0, longitude: $0.1) }, address: address) }
    private static func spot(_ name: String, _ city: String?, _ country: String?, _ expected: String?, area: String? = nil, called: String? = nil) -> Case { Case(name: name, city: city, country: country, category: .travelSpot, area: area, expected: expected, called: called, at: nil, address: nil) }
}
