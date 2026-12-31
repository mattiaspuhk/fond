import CoreLocation
import Foundation
import Testing
@testable import FondKit

/// The matching rule against the real Apple Maps, with real, well-known places. Off by default: it needs a connection,
/// and Apple allows about 50 searches a minute, so there are nine sets to run a minute apart. The rule was made with the
/// first seven. The fourth has the places of the demo saves, five and six are about neighbourhoods, seven is about addresses,
/// as web pages give them, and eight and nine have names as people write them, to see how good the questions are.
/// FOND_REAL_MAP=1 swift test --filter RealAppleMap, then the same with 2 to 9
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

    /// Names as people write them, which Apple often has another way.
    private static let there8: [Case] = [
        food("Berthillon", "Paris", "France", "FR", area: "Île Saint-Louis", at: (48.8517, 2.3567)), food("Angelina", "Paris", "France", "FR", area: "Rue de Rivoli", at: (48.8651, 2.3285)),
        food("Gelateria del Teatro", "Rome", "Italy", "IT", at: (41.9000, 12.4698)), food("Da Michele", "Naples", "Italy", "IT", at: (40.8498, 14.2633)),
        food("Tim Ho Wan", "Hong Kong", nil, "HK", area: "Sham Shui Po", at: (22.3307, 114.1625)), food("Nishiki Market", "Kyoto", "Japan", "JP", at: (35.0050, 135.7649)),
        food("Borough Market", "London", "UK", "GB", at: (51.5055, -0.0910)), food("Flat White", "London", "UK", "GB", area: "Soho", at: (51.5137, -0.1345)),
        food("La Boqueria", "Barcelona", "Spain", "ES", at: (41.3817, 2.1716)), food("Cafe Louvre", "Prague", "Czech Republic", "CZ", at: (50.0820, 14.4190)),
        spot("Colosseum", "Rome", "Italy", "IT", at: (41.8902, 12.4922)), spot("Trevi Fountain", "Rome", "Italy", "IT", at: (41.9009, 12.4833)),
        spot("Jerónimos Monastery", "Lisbon", "Portugal", "PT", at: (38.6979, -9.2068)), spot("Santa Justa Lift", "Lisbon", "Portugal", "PT", at: (38.7121, -9.1394)),
        spot("Park Güell", "Barcelona", "Spain", "ES", at: (41.4145, 2.1527)), spot("Golden Pavilion", "Kyoto", "Japan", "JP", at: (35.0394, 135.7292)),
        spot("Little Mermaid", "Copenhagen", "Denmark", "DK", at: (55.6929, 12.5993)), spot("Rosenborg Castle", "Copenhagen", "Denmark", "DK", at: (55.6858, 12.5774)),
        spot("Charlottenburg Palace", "Berlin", "Germany", "DE", at: (52.5209, 13.2957)), spot("Mont Saint-Michel", nil, "France", "FR", at: (48.6361, -1.5115)),
        spot("Toompea Castle", "Tallinn", "Estonia", "EE", at: (59.4357, 24.7372)), spot("V&A", "London", "UK", "GB", at: (51.4966, -0.1722)),
        spot("The Met", "New York", "USA", "US", at: (40.7794, -73.9632)), spot("Dom Luís I Bridge", "Porto", "Portugal", "PT", at: (41.1400, -8.6094)),
    ]
    private static let notThere8: [Case] = [
        food("Golden Spoon Kitchen", "London", "UK", nil), food("Osteria della Luna Storta", "Rome", "Italy", nil), food("Bar Sirena Azul", "Barcelona", "Spain", nil),
        food("Kohvik Udu", "Tallinn", "Estonia", nil), food("Mirror Noodle House", "New York", "USA", nil), food("Casa Andorinha", "Lisbon", "Portugal", nil),
        spot("Whispering Garden", "London", "UK", nil), spot("Sunset Rooftop", "Lisbon", "Portugal", nil), spot("Secret Staircase", "Paris", "France", nil),
        spot("Emerald Pool", "Rome", "Italy", nil), spot("Colosseum", "Paris", "France", nil), spot("Golden Pavilion", "Lisbon", "Portugal", nil),
    ]

    private static let there9: [Case] = [
        food("L'As du Fallafel", "Paris", "France", "FR", area: "Le Marais", at: (48.8574, 2.3591)), food("Gordon's Wine Bar", "London", "UK", "GB", at: (51.5080, -0.1236)),
        food("E5 Bakehouse", "London", "UK", "GB", area: "London Fields", at: (51.5424, -0.0573)), food("Bar Luce", "Milan", "Italy", "IT", at: (45.4441, 9.2059)),
        food("Café A Brasileira", "Lisbon", "Portugal", "PT", area: "Chiado", at: (38.7107, -9.1421)), food("Mercado de San Miguel", "Madrid", "Spain", "ES", at: (40.4154, -3.7090)),
        food("Torvehallerne", "Copenhagen", "Denmark", "DK", at: (55.6838, 12.5698)), food("Los Tacos No. 1", "New York", "USA", "US", area: "Chelsea Market", at: (40.7424, -74.0060)),
        food("Monmouth Coffee", "London", "UK", "GB", area: "Borough", at: (51.5053, -0.0913)), food("Ichiran Ramen", "Tokyo", "Japan", "JP", area: "Shibuya", at: (35.6611, 139.7009)),
        food("Pizzeria Sorbillo", "Naples", "Italy", "IT", at: (40.8503, 14.2553)),
        spot("St. Peter's Basilica", "Rome", "Italy", "IT", at: (41.9022, 12.4539)), spot("Spanish Steps", "Rome", "Italy", "IT", at: (41.9058, 12.4823)),
        spot("Sacré-Cœur", "Paris", "France", "FR", at: (48.8867, 2.3431)), spot("Notre Dame", "Paris", "France", "FR", at: (48.8530, 2.3499)),
        spot("Alexander Nevsky Cathedral", "Tallinn", "Estonia", "EE", at: (59.4358, 24.7394)), spot("Prague Castle", "Prague", "Czech Republic", "CZ", at: (50.0900, 14.4000)),
        spot("Royal Alcázar", "Seville", "Spain", "ES", at: (37.3831, -5.9902)), spot("Plaza de España", "Seville", "Spain", "ES", at: (37.3772, -5.9869)),
        spot("Carmo Convent", "Lisbon", "Portugal", "PT", at: (38.7120, -9.1406)), spot("Clérigos Tower", "Porto", "Portugal", "PT", at: (41.1458, -8.6139)),
        spot("Batalha Monastery", "Batalha", "Portugal", "PT", at: (39.6597, -8.8257)), spot("Schönbrunn Palace", "Vienna", "Austria", "AT", at: (48.1845, 16.3122)),
        spot("Kinkaku-ji", "Kyoto", "Japan", "JP", at: (35.0394, 135.7292)), spot("Meiji Shrine", "Tokyo", "Japan", "JP", at: (35.6764, 139.6993)),
        spot("Round Tower", "Copenhagen", "Denmark", "DK", at: (55.6813, 12.5757)), spot("Church of Our Saviour", "Copenhagen", "Denmark", "DK", at: (55.6728, 12.5940)),
        spot("Vasa Museum", "Stockholm", "Sweden", "SE", at: (59.3280, 18.0914)), spot("Suomenlinna Fortress", "Helsinki", "Finland", "FI", at: (60.1454, 24.9881)),
        spot("Temppeliaukio Church", "Helsinki", "Finland", "FI", at: (60.1730, 24.9252)), spot("Duomo", "Florence", "Italy", "IT", at: (43.7731, 11.2560)),
        spot("Boboli Gardens", "Florence", "Italy", "IT", at: (43.7625, 11.2485)), spot("Milan Cathedral", "Milan", "Italy", "IT", at: (45.4642, 9.1916)),
    ]
    private static let notThere9: [Case] = [
        food("Pizzeria Sorbillo", "Palermo", "Italy", nil), food("Torvehallerne", "Stockholm", "Sweden", nil), food("Gordon's Wine Bar", "Bristol", "UK", nil),
        food("Bar Fantasma Rosa", "Madrid", "Spain", nil), food("Moonlight Dumpling House", "London", "UK", nil),
        spot("Sacré-Cœur", "Lyon", "France", nil), spot("Vasa Museum", "Oslo", "Norway", nil), spot("Schönbrunn Palace", "Salzburg", "Austria", nil),
        spot("Clérigos Tower", "Lisbon", "Portugal", nil), spot("Castle of Echoes", "Lisbon", "Portugal", nil), spot("Museum of Lost Socks", "Berlin", "Germany", nil),
        spot("Hidden Lantern Garden", "Kyoto", "Japan", nil),
    ]

    /// Where the right one is, for the places the rule isn't sure of and the sets don't say it of.
    private static let known: [String: (Double, Double)] = [
        "Roscioli": (41.8942, 12.4743), "Uffizi Gallery": (43.7679, 11.2555), "Kadriorg Park": (59.4392, 24.7931), "Sagrada Família": (41.4036, 2.1744),
        "Sukiyabashi Jiro": (35.6726, 139.7641), "Pujol": (19.4324, -99.1947), "Louvre Museum": (48.8610, 2.3359), "Fushimi Inari Taisha": (34.9671, 135.7733),
        "Trolltunga": (60.1332, 6.7547), "Alhambra": (37.1767, -3.5897), "Da Enzo al 29": (41.8881, 12.4778), "F12": (59.3287, 18.0600), "Taberna da Rua das Flores": (38.7100, -9.1436),
        "Pena Palace": (38.7876, -9.3905), "Time Out Market": (38.7071, -9.1457), "Prolog Coffee Bar": (55.6682, 12.5576), "Calouste Gulbenkian Museum": (38.7378, -9.1535),
        "Museu Nacional do Azulejo": (38.7249, -9.1135), "Castelo de São Jorge": (38.7139, -9.1335), "MAAT": (38.6960, -9.1934), "Louisiana Museum of Modern Art": (55.9692, 12.5424),
    ]

    @Test func findsWhatIsThereAndNothingElse() async throws {
        let (there, notThere) = switch ProcessInfo.processInfo.environment["FOND_REAL_MAP"] {
        case "2": (Self.there2, Self.notThere2)
        case "3": (Self.there3, Self.notThere3)
        case "4": (Self.there4, [])
        case "6": (Self.there6, Self.notThere6)
        case "5": (Self.there5, Self.notThere5)
        case "7": (Self.there7, Self.notThere7)
        case "8": (Self.there8, Self.notThere8)
        case "9": (Self.there9, Self.notThere9)
        default: (Self.there, Self.notThere)
        }
        let map = RealAppleMap()
        var middles: [String: Spot?] = [:] // SavedMap remembers them too, because Apple limits these as well
        var (right, missed, wrong, firstWrong) = (0, 0, 0, 0)
        var (askedRight, askedToChoose, askedWrong) = (0, 0, 0)
        /// Some sets are more than Apple allows in a minute.
        func patient<T>(_ ask: () async throws -> T) async throws -> T {
            do { return try await ask() } catch AppleMapError.tooMany {
                try await Task.sleep(for: .seconds(61))
                return try await ask()
            }
        }
        func middle(_ name: String) async throws -> Spot? {
            if let known = middles[name] { return known }
            let found = try await patient { try await map.city(name) }
            middles[name] = .some(found)
            return found
        }
        for item in there + notThere {
            let wanted = Wanted(try place(item), in: item.category)
            var spots: [Spot] = [], all: [Spot] = [], searches = 0
            let match = try await wanted.find { words in
                let found = try await patient { try await map.search(words) }
                if searches == 0 { spots = found }
                all += found
                searches += 1
                return found
            } middle: { try await middle($0) }
            let suggested = match == nil ? try await wanted.suggestions(in: all) { try await middle($0) } : []
            if let first = suggested.first {
                let at = item.at ?? Self.known[item.name].map { CLLocation(latitude: $0.0, longitude: $0.1) }
                func isIt(_ spot: Spot) -> Bool { item.expected != nil && at.map { $0.distance(from: spot.location) < Wanted.samePlace } == true }
                if isIt(first) { askedRight += 1 } else if suggested.count > 1 { askedToChoose += 1 } else { askedWrong += 1 }
                print(isIt(first) ? "asked right" : suggested.count > 1 ? "asked which" : "ASKED WRONG", wanted.searchWords, "->", suggested.map { "\($0.name), \($0.fullAddress ?? "-")" }.joined(separator: " | "))
            }
            let isRight = item.expected == nil ? match == nil : match?.country == item.expected && Wanted.words(match!.name) == Wanted.words(item.called ?? item.name) && item.at.map { $0.distance(from: match!.location) < 500 } != false
            if isRight { right += 1 } else if match == nil { missed += 1 } else { wrong += 1 }
            if let first = spots.first, item.expected == nil || first.country != item.expected { firstWrong += 1 }
            print(isRight ? "ok    " : match == nil ? "missed" : "WRONG ", wanted.searchWords, "->", match.map { "\($0.name), \($0.within)" } ?? "none", "| first of \(spots.count):", spots.first.map { "\($0.name), \($0.city ?? "-")" } ?? "-", searches > 1 ? "| asked again" : "")
        }
        print("\(there.count) real, \(notThere.count) not: \(right) right, \(missed) missed, \(wrong) wrong. Taking the first result: at least \(firstWrong) wrong")
        print("Of the \(missed) missed: \(askedRight) asked about with the right one first, \(askedWrong) with only a wrong one, \(askedToChoose) a choice of several")
        #expect(wrong == 0)
        #expect(askedWrong <= 1)
    }

    private func place(_ item: Case) throws -> Place {
        func detail(_ value: String?) -> Components.Schemas.Detail? { value.map { .init(value: $0, source: .creator) } }
        return Place(name: item.name, source: .creator, address: detail(item.address), area: detail(item.area), city: detail(item.city), country: detail(item.country))
    }
    private static func food(_ name: String, _ city: String?, _ country: String?, _ expected: String?, area: String? = nil, called: String? = nil, at: (Double, Double)? = nil, address: String? = nil) -> Case { Case(name: name, city: city, country: country, category: .foodPlace, area: area, expected: expected, called: called, at: at.map { CLLocation(latitude: $0.0, longitude: $0.1) }, address: address) }
    private static func spot(_ name: String, _ city: String?, _ country: String?, _ expected: String?, area: String? = nil, called: String? = nil, at: (Double, Double)? = nil) -> Case { Case(name: name, city: city, country: country, category: .travelSpot, area: area, expected: expected, called: called, at: at.map { CLLocation(latitude: $0.0, longitude: $0.1) }, address: nil) }
}
