#if DEBUG
import Foundation
import HTTPTypes
import OpenAPIRuntime
import Synchronization

/// Stands in for the server, so the app can be tried without an Apple or Instagram account. Everything it says is made up.
/// Only in debug builds.
public final class SampleServer: ClientTransport {
    /// What Fond would send on Instagram after "connect".
    public static let link = URL(string: "https://fond.example/l/SAMPLE")!

    private let isLinked = Mutex(false)
    private let mapsApp = Mutex(MapsApp.apple)
    private let saves = Mutex(SampleServer.made)
    private let agents = Mutex([AgentToken(id: "sample-agent", name: "Claude Code", createdAt: .now.addingTimeInterval(-9 * 86_400), lastUsedAt: .now.addingTimeInterval(-3 * 3600))])

    private let connections = Mutex([AgentConnection(id: "sample-connection", name: "Sample agent", site: "agent.example", createdAt: .now.addingTimeInterval(-2 * 86_400), lastUsedAt: .now.addingTimeInterval(-20 * 60))])

    public func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        let count = saves.withLock(\.count)
        let maps = mapsApp.withLock(\.rawValue)
        let linked = #"{"instagram":{"username":"sample_account"},"save_count":\#(count),"maps_app":"\#(maps)"}"#
        let answer: String
        switch operationID {
        case "getMe": answer = isLinked.withLock(\.self) ? linked : #"{"save_count":0,"maps_app":"\#(maps)"}"#
        case "changeMe":
            guard let body else { return (HTTPResponse(status: .badRequest), nil) }
            let wanted = try JSONDecoder().decode(Components.Schemas.MeChange.self, from: try await Data(collecting: body, upTo: 10_000)).mapsApp
            mapsApp.withLock { $0 = wanted }
            answer = linked.replacing(#""maps_app":"\#(maps)""#, with: #""maps_app":"\#(wanted.rawValue)""#)
        case "previewLink": answer = #"{"username":"sample_account","save_count":\#(count)}"#
        case "claimLink":
            isLinked.withLock { $0 = true }
            answer = linked
        case "listSaves": answer = String(decoding: try JSONEncoder.fond.encode(Components.Schemas.SavesPage(saves: saves.withLock(\.self))), as: UTF8.self)
        case "searchSaves":
            guard let body else { return (HTTPResponse(status: .badRequest), nil) }
            let search = try JSONDecoder().decode(Components.Schemas.Search.self, from: try await Data(collecting: body, upTo: 10_000))
            let found = read.filter { $0.isFound(by: search) }
            answer = String(decoding: try JSONEncoder.fond.encode(Components.Schemas.SavesPage(saves: found)), as: UTF8.self)
        case "getOverview":
            let categories = Category.allCases.map { category in Components.Schemas.CategoryCount(category: category, count: read.count { $0.category == category }) }
            let cities = Dictionary(grouping: read.filter { $0.places.contains { $0.city != nil } }) { $0.places.lazy.compactMap(\.city).first!.value }.map { name, saves in
                CityCount(name: name, count: saves.count, probably: saves.count { $0.places.allSatisfy { ($0.city?.source ?? .estimated) == .estimated && $0.confirmed != true } })
            }
            answer = String(decoding: try JSONEncoder.fond.encode(Overview(categories: categories.filter { $0.count > 0 }, cities: cities.sorted { ($1.count, $0.name) < ($0.count, $1.name) })), as: UTF8.self)
        case "changeSave", "deleteSave":
            let id = request.path?.split(separator: "/").last.map(String.init)
            var changes: [SaveChange] = [.delete]
            if operationID == "changeSave", let body {
                let sent = try JSONDecoder().decode(Components.Schemas.SaveChange.self, from: try await Data(collecting: body, upTo: 10_000))
                changes = [sent.category.map(SaveChange.move), sent.note.map(SaveChange.note), sent.done.map(SaveChange.done), sent.confirmedPlace.map(SaveChange.confirm), sent.place.map { Self.change($0, to: id) }].compactMap(\.self)
            }
            saves.withLock { saves in saves = saves.compactMap { save in save.id == id ? changes.reduce(save) { save, change in save.flatMap(change.applied) } : save } }
            return (HTTPResponse(status: .noContent), nil)
        case "listAgentTokens": answer = String(decoding: try JSONEncoder.fond.encode(Components.Schemas.AgentTokens(tokens: agents.withLock(\.self))), as: UTF8.self)
        case "createAgentToken":
            guard let body else { return (HTTPResponse(status: .badRequest), nil) }
            let name = try JSONDecoder().decode(Components.Schemas.AgentName.self, from: try await Data(collecting: body, upTo: 10_000)).name
            let new = AgentToken(id: "sample-agent-\(UUID())", name: name, createdAt: .now)
            agents.withLock { $0.insert(new, at: 0) }
            answer = String(decoding: try JSONEncoder.fond.encode(NewAgentToken(token: "fond_pat_SAMPLE", saved: new)), as: UTF8.self)
        case "revokeAgentToken":
            let id = request.path?.split(separator: "/").last.map(String.init)
            agents.withLock { $0.removeAll { $0.id == id } }
            return (HTTPResponse(status: .noContent), nil)
        case "listAgentConnections": answer = String(decoding: try JSONEncoder.fond.encode(AgentConnections(canSignIn: true, connections: connections.withLock(\.self))), as: UTF8.self)
        case "disconnectAgent":
            let id = request.path?.split(separator: "/").last.map(String.init)
            connections.withLock { $0.removeAll { $0.id == id } }
            return (HTTPResponse(status: .noContent), nil)
        case "exportMe":
            let export = AccountExport(exportedAt: .now, accountMadeAt: .now.addingTimeInterval(-30 * 86_400), instagram: isLinked.withLock(\.self) ? .init(username: "sample_account") : nil, mapsApp: mapsApp.withLock(\.self), saves: saves.withLock(\.self), agents: agents.withLock(\.self), agentConnections: connections.withLock(\.self))
            answer = String(decoding: try JSONEncoder.fond.encode(export), as: UTF8.self)
        case "deleteMe":
            saves.withLock { $0 = [] }
            agents.withLock { $0 = [] }
            connections.withLock { $0 = [] }
            answer = #"{"left_at_apple":false}"#
        case "signOut": return (HTTPResponse(status: .noContent), nil)
        default: return (HTTPResponse(status: .notImplemented), nil)
        }
        return (HTTPResponse(status: .ok, headerFields: [.contentType: "application/json"]), HTTPBody(answer))
    }

    /// With only what it goes by, a place goes back to what was found.
    private static func change(_ place: PlaceChange, to id: Save.ID?) -> SaveChange {
        let found = made.first { $0.id == id }?.places.first { $0.foundAs == place.foundName }
        return place.name == nil && place.city == nil ? found.map(SaveChange.putBack) ?? .place(place) : .place(place)
    }

    private var read: [Save] { saves.withLock(\.self).filter { $0.state != .reading } }

    /// One of each way a save can read, newest first, and then enough others to fill the board. The saves are made up.
    /// Those in Lisbon, Florence, Munich, New York and Copenhagen name real, well-known places, because the map can only show what Apple has.
    private static var made: [Save] {
        [
            save(0.02, "other", state: "reading"),
            save(0.4, "food_place", title: "The noodles worth queueing for", places: [
                #"{"name":"Tiny Noodle Bar","source":"creator","area":{"value":"Soho","source":"creator"},"city":{"value":"London","source":"estimated"}}"#,
            ]),
            save(3, "travel_spot", title: "Five views in Lisbon worth the climb", places: (1...5).map { #"{"name":"Viewpoint \#($0)","source":"creator"}"# }),
            save(26, "travel_spot", places: [#"{"name":"Cadini di Misurina","source":"estimated","country":{"value":"Italy","source":"estimated"}}"#]),
            save(27, "other", state: "reading", more: #","paused_until":"\#(Date.now.addingTimeInterval(9 * 3600).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)))""#),
            save(50, "recipe", title: "One-pan orzo with lemon and feta", more: complete),
            save(75, "outfit", title: "Three ways to wear a linen jacket"),
            save(200, "home_tech", title: "A lamp that clips onto a shelf"),
            save(220, "food_place", places: [#"{"name":"Casa Lume","source":"estimated","city":{"value":"Porto","source":"estimated"}}"#]),
            save(230, "food_place", places: [#"{"name":"The Long Table","source":"creator","area":{"value":"Peckham","source":"creator"},"city":{"value":"London","source":"creator"}}"#], more: #","url":"https://www.instagram.com/","note":"Book the window seat""#),
            save(231, "travel_spot", title: "A long weekend in Lisbon", places: [
                #"{"name":"Pastéis de Belém","source":"creator","city":{"value":"Lisbon","source":"creator"},"country":{"value":"Portugal","source":"estimated"}}"#,
                #"{"name":"Castelo de São Jorge","source":"estimated","city":{"value":"Lisbon","source":"estimated"},"country":{"value":"Portugal","source":"estimated"}}"#,
                #"{"name":"Lumo Bakery","source":"creator","area":{"value":"Alfama","source":"creator"},"city":{"value":"Lisbon","source":"creator"},"found_name":"Lumo Bakery, Lisbon"}"#,
                #"{"name":"Lumo Bakery","source":"creator","city":{"value":"Porto","source":"estimated"},"found_name":"Lumo Bakery, Porto"}"#,
            ]),
            save(232, "travel_spot", places: [#"{"name":"Uffizi Gallery","source":"creator","city":{"value":"Florence","source":"creator"}}"#]),
            save(233, "food_place", places: [#"{"name":"Hofbräuhaus","source":"creator","city":{"value":"Munich","source":"creator"},"found_name":"Hofbräuhaus","apple_place_id":"I45243EBBC6AACD41"}"#]),
            save(234, "food_place", places: [#"{"name":"Katz's Delicatessen","source":"creator","city":{"value":"New York","source":"estimated"}}"#]),
            save(235, "food_place", title: "The smoked meat sandwich everyone talks about", places: [#"{"name":"Katz's Delicatessen","source":"creator","city":{"value":"New York","source":"creator"}}"#]),
            save(236, "food_place", places: [#"{"name":"Noma","source":"creator","city":{"value":"Copenhagen","source":"creator"}}"#]),
            save(240, "food_place", title: "Where to eat in Margate", places: (1...4).map { #"{"name":"Table \#($0)","source":"creator"}"# }),
            save(250, "food_place", title: "The tiny bakery behind the station that sells out of cardamom buns before nine every single morning"),
            save(260, "recipe", title: "Crispy chilli eggs", more: partial),
            save(270, "recipe", title: "Slow tomato butter beans", more: withoutAmounts),
            save(280, "recipe", title: "No-knead focaccia"),
            save(290, "outfit", title: "The only white shirt you need"),
            save(300, "travel_spot", title: "A lake that stays warm until October"),
            save(310, "home_tech", title: "Hide the cables under your desk"),
            save(400, "other", state: "unreadable"),
        ]
    }

    /// Every amount from the creator.
    private static let complete = #"""
        ,"recipe":{"servings":{"value":2,"source":"creator"},"minutes":{"value":25,"source":"creator"},"ingredients":[
        {"name":"orzo","source":"creator","amount":{"value":"200 g","source":"creator"},"optional":false},
        {"name":"garlic","source":"creator","amount":{"value":"2 cloves","source":"creator"},"preparation":"finely sliced","optional":false},
        {"name":"vegetable stock","source":"creator","amount":{"value":"600 ml","source":"creator"},"optional":false},
        {"name":"lemon","source":"creator","amount":{"value":"1","source":"creator"},"preparation":"zest and juice","optional":false},
        {"name":"feta","source":"creator","amount":{"value":"100 g","source":"creator"},"optional":false},
        {"name":"chilli flakes","source":"creator","amount":{"value":"a pinch","source":"creator"},"optional":true}],
        "steps":[{"value":"Fry the garlic for 1 minute.","source":"creator"},{"value":"Add the orzo and stock and simmer for 12 minutes, stirring now and then.","source":"creator"},{"value":"Stir in the lemon and most of the feta, and crumble the rest on top.","source":"creator"}]}
        """#
    /// Amounts from everywhere, in two components.
    private static let partial = #"""
        ,"recipe":{"servings":{"value":2,"source":"estimated"},"minutes":{"value":15,"source":"website"},"ingredients":[
        {"name":"eggs","source":"creator","part":"eggs","amount":{"value":"4","source":"creator"},"optional":false},
        {"name":"oil","source":"creator","part":"eggs","amount":{"value":"3 tbsp","source":"website"},"optional":false},
        {"name":"soy sauce","source":"creator","part":"sauce","amount":{"value":"2 tbsp","source":"creator"},"optional":false},
        {"name":"rice vinegar","source":"creator","part":"sauce","amount":{"value":"1 tbsp","source":"estimated"},"optional":false},
        {"name":"honey","source":"creator","part":"sauce","optional":false},
        {"name":"spring onions","source":"estimated","part":"sauce","optional":false}],
        "steps":[{"value":"Fry the eggs in hot oil until the edges are crisp.","source":"creator"},{"value":"Warm the sauce for 2 minutes.","source":"website"},{"value":"Scatter over the spring onions.","source":"estimated"}],
        "website_url":"https://fond.example/crispy-chilli-eggs"}
        """#
    private static let withoutAmounts = #"""
        ,"recipe":{"ingredients":[
        {"name":"butter beans","source":"creator","optional":false},{"name":"cherry tomatoes","source":"creator","optional":false},{"name":"garlic","source":"creator","optional":false},{"name":"olive oil","source":"creator","optional":false}],
        "steps":[{"value":"Roast the tomatoes slowly with the garlic and oil until they burst.","source":"creator"},{"value":"Stir in the beans and warm them through.","source":"creator"}]}
        """#

    private static func save(_ hoursAgo: Double, _ category: String, title: String? = nil, places: [String] = [], state: String = "read", more: String = "") -> Save {
        let savedAt = Date.now.addingTimeInterval(-hoursAgo * 3600).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        let title = title.map { #""title":{"value":"\#($0)","source":"estimated"},"# } ?? ""
        let json = #"{"id":"sample-\#(hoursAgo)","saved_at":"\#(savedAt)","category":"\#(category)",\#(title)"places":[\#(places.joined(separator: ","))],"state":"\#(state)","done":false\#(more)}"#
        return try! JSONDecoder.fond.decode(Save.self, from: Data(json.utf8)) // our own words, just above
    }
}

private extension Save {
    /// Roughly as the server does it, which also puts matching names first.
    func isFound(by search: Components.Schemas.Search) -> Bool {
        let said: [String?] = [title?.value, note, category.name] + (recipe?.ingredients.map(\.name) ?? []) + places.flatMap { place -> [String?] in [place.name, place.area?.value, place.city?.value, place.country?.value] }
        let words = Self.words(said.compactMap(\.self).joined(separator: " "))
        return (search.category == nil || search.category == category)
            && (search.city == nil || places.contains { $0.city?.value == search.city })
            && Self.words(search.words ?? "").allSatisfy { wanted in words.contains { $0.hasPrefix(wanted) } }
    }

    static func words(_ text: String) -> [Substring] {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).split { !$0.isLetter && !$0.isNumber }
    }
}

private extension JSONEncoder {
    static var fond: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, to in
            var box = to.singleValueContainer()
            try box.encode(date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
        }
        return encoder
    }
}

private extension JSONDecoder {
    static var fond: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse($0.singleValueContainer().decode(String.self)) }
        return decoder
    }
}

extension Session {
    /// Signed in to the made-up server, with no Instagram connected yet. Nothing is kept on the phone.
    public static func sample() -> Session {
        Session(server: URL(string: "https://fond.example")!, tokens: MemoryTokenStore("SAMPLE"), transport: SampleServer())
    }
}
#endif
