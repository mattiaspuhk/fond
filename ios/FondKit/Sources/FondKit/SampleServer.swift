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

    private let isLinked: Mutex<Bool>
    private let mapsApp = Mutex(MapsApp.apple)
    private let saves = Mutex(SampleServer.made)
    private let imports = Mutex<[Import]>([])
    private let agents = Mutex([AgentToken(id: "sample-agent", name: "Claude Code", createdAt: .now.addingTimeInterval(-9 * 86_400), lastUsedAt: .now.addingTimeInterval(-3 * 3600))])

    private let connections = Mutex([AgentConnection(id: "sample-connection", name: "Sample agent", site: "agent.example", createdAt: .now.addingTimeInterval(-2 * 86_400), lastUsedAt: .now.addingTimeInterval(-20 * 60))])

    init(isLinked: Bool = false) { self.isLinked = Mutex(isLinked) }

    public func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        let count = saves.withLock(\.count), here = theirs.count
        let instagram = #""instagram":{"username":"sample_account"},"#
        func me(_ maps: MapsApp) -> String { isLinked.withLock(\.self) ? #"{\#(instagram)"save_count":\#(count),"maps_app":"\#(maps.rawValue)"}"# : #"{"save_count":\#(here),"maps_app":"\#(maps.rawValue)"}"# }
        let answer: String
        switch operationID {
        case "getMe": answer = me(mapsApp.withLock(\.self))
        case "changeMe":
            guard let body else { return (HTTPResponse(status: .badRequest), nil) }
            let wanted = try JSONDecoder().decode(Components.Schemas.MeChange.self, from: try await Data(collecting: body, upTo: 10_000)).mapsApp
            mapsApp.withLock { $0 = wanted }
            answer = me(wanted)
        case "previewLink": answer = #"{"username":"sample_account","save_count":\#(count)}"#
        case "claimLink":
            isLinked.withLock { $0 = true }
            answer = me(mapsApp.withLock(\.self))
        case "listSaves":
            let all = theirs, links = all.filter(\.isOnlyALink)
            let page = request.path?.contains("only=links") == true ? SavesPage(saves: links) : SavesPage(saves: all.filter { !$0.isOnlyALink }, linkCount: links.count)
            answer = String(decoding: try JSONEncoder.fond.encode(page), as: UTF8.self)
        case "saveLink":
            guard let body else { return (HTTPResponse(status: .badRequest), nil) }
            let words = try JSONDecoder().decode(Components.Schemas.NewLink.self, from: try await Data(collecting: body, upTo: 10_000)).link
            guard let url = URL(string: words.contains("://") ? words : "https://\(words)"), let site = url.host(), site.contains(".") else { return Self.refused(.notALink) }
            if site.hasSuffix("instagram.com") { return Self.refused(.fromInstagram) }
            if site.hasSuffix("tiktok.com") { return Self.refused(.fromTiktok) }
            let had = saves.withLock { saves in saves.first { $0.url == url.absoluteString } }
            let save = had ?? Save(id: "sample-link-\(UUID())", savedAt: .now, category: .other, places: [], tips: [], state: .reading, url: url.absoluteString, website: .init(site: site), done: false)
            if had == nil { saves.withLock { $0.insert(save, at: 0) } }
            answer = String(decoding: try JSONEncoder.fond.encode(Components.Schemas.SavedLink(save: save, isNew: had == nil)), as: UTF8.self)
        case "getSave":
            // By the time the app asks, the page has been read.
            let id = request.path?.split(separator: "/").last.map(String.init)
            let found: Save? = saves.withLock { saves in
                guard let place = saves.firstIndex(where: { $0.id == id }) else { return nil }
                if saves[place].state == .reading, let site = saves[place].website?.site { (saves[place].state, saves[place].title) = (.read, .init(value: "A page on \(site)", source: .website)) }
                return saves[place]
            }
            guard let found else { return Self.refused(.notFound) }
            answer = String(decoding: try JSONEncoder.fond.encode(found), as: UTF8.self)
        case "startImport":
            let isFirst = imports.withLock(\.isEmpty), old = isFirst ? Self.old : []
            saves.withLock { $0 += old }
            let new = Import(id: "sample-import-\(UUID())", status: .saving, total: Self.old.count, done: 0, added: 0, known: 0, skipped: 0)
            imports.withLock { $0.append(new) }
            return (HTTPResponse(status: .accepted, headerFields: [.contentType: "application/json"]), HTTPBody(String(decoding: try JSONEncoder.fond.encode(new), as: UTF8.self)))
        case "getImport":
            let now: Import? = imports.withLock { imports in
                guard var now = imports.popLast() else { return nil }
                now.done = min(now.total, now.done + 100)
                now.added = imports.isEmpty ? now.done : 0
                now.status = now.done == now.total ? .done : .saving
                imports.append(now)
                return now
            }
            answer = String(decoding: try JSONEncoder.fond.encode(now), as: UTF8.self)
        case "searchSaves":
            guard let body else { return (HTTPResponse(status: .badRequest), nil) }
            let search = try JSONDecoder().decode(Components.Schemas.Search.self, from: try await Data(collecting: body, upTo: 10_000))
            let found = read.filter { $0.isFound(by: search) }
            answer = String(decoding: try JSONEncoder.fond.encode(Components.Schemas.SavesPage(saves: found)), as: UTF8.self)
        case "getOverview":
            let categories = Category.allCases.map { category in Components.Schemas.CategoryCount(category: category, count: read.count { $0.category == category }) }
            let cities = Dictionary(grouping: read.filter { $0.places.contains { $0.city != nil } }) { $0.places.lazy.compactMap(\.listedCity).first! }.map { name, saves in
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
            let export = AccountExport(exportedAt: .now, accountMadeAt: .now.addingTimeInterval(-30 * 86_400), instagram: isLinked.withLock(\.self) ? .init(username: "sample_account") : nil, mapsApp: mapsApp.withLock(\.self), saves: theirs, imports: imports.withLock(\.self).reversed().map { .init(id: $0.id, status: .init(rawValue: $0.status.rawValue)!, total: $0.total, done: $0.done, added: $0.added, known: $0.known, skipped: $0.skipped, startedAt: .now) }, agents: agents.withLock(\.self), agentConnections: connections.withLock(\.self))
            answer = String(decoding: try JSONEncoder.fond.encode(export), as: UTF8.self)
        case "deleteMe":
            saves.withLock { $0 = [] }
            imports.withLock { $0 = [] }
            agents.withLock { $0 = [] }
            connections.withLock { $0 = [] }
            answer = #"{"left_at_apple":false}"#
        case "signOut": return (HTTPResponse(status: .noContent), nil)
        default: return (HTTPResponse(status: .notImplemented), nil)
        }
        return (HTTPResponse(status: .ok, headerFields: [.contentType: "application/json"]), HTTPBody(answer))
    }

    private static func refused(_ why: Refusal) -> (HTTPResponse, HTTPBody?) {
        (HTTPResponse(status: why == .notFound ? .notFound : .unprocessableContent, headerFields: [.contentType: "application/json"]), HTTPBody(#"{"error":"\#(why.rawValue)"}"#))
    }

    /// With only what it goes by, a place goes back to what was found.
    private static func change(_ place: PlaceChange, to id: Save.ID?) -> SaveChange {
        let found = made.first { $0.id == id }?.places.first { $0.foundAs == place.foundName }
        return place.name == nil && place.city == nil ? found.map(SaveChange.putBack) ?? .place(place) : .place(place)
    }

    /// Until Instagram is connected, only what was added in the app.
    private var theirs: [Save] {
        let isLinked = isLinked.withLock(\.self)
        return saves.withLock(\.self).filter { isLinked || $0.state == .linkOnly || $0.id.hasPrefix("sample-link") }
    }

    private var read: [Save] { theirs.filter { $0.state != .reading && !$0.isOnlyALink } }

    /// One of each way a save can read, newest first, and then enough others to fill the board. The saves are made up.
    /// Those in Lisbon, Florence, Munich, New York and Copenhagen, Dishoom and Sky Garden name real, well-known places, because the map can only show what Apple has.
    private static var made: [Save] {
        [
            save(0.02, "other", state: "reading"),
            save(0.4, "food_place", title: "The noodles worth queueing for", places: [
                #"{"name":"Tiny Noodle Bar","source":"creator","area":{"value":"Soho","source":"creator"},"city":{"value":"London","source":"estimated"}}"#,
            ], says: says("Hand-pulled noodles in a room with twelve seats", "A counter with twelve seats and one cook, who pulls the noodles to order. The broth is the reason people queue.", "get: Cumin lamb noodles", "get: Smacked cucumber on the side", "price: About £14 a bowl", "when: Before 12 or after 2:30, when the queue is short", "booking: Walk-ins only")),
            save(3, "travel_spot", title: "Five views in Lisbon worth the climb", places: (1...5).map { #"{"name":"Viewpoint \#($0)","source":"creator"}"# }, says: says("Five climbs, each with a different side of the city", "Five lookouts over Lisbon that take a climb. They are close enough to walk from one to the next in a day.", "why @ Viewpoint 1: The whole river, and the bridge at the end of it", "when @ Viewpoint 1: Sunrise, before the tour groups", "why @ Viewpoint 2: The castle right across from you", "getting_there @ Viewpoint 3: Take the lift from the square below", "why @ Viewpoint 4: The quiet one, with a kiosk that sells coffee", "good_to_know: Wear shoes with grip, because the stones are slippery")),
            save(26, "travel_spot", places: [#"{"name":"Cadini di Misurina","source":"estimated","country":{"value":"Italy","source":"estimated"}}"#], says: says("Jagged peaks a short walk from the car park", "A row of sharp peaks above a lake, seen from a ledge at the end of an easy path.", "getting_there: Park at the hut and walk for 20 minutes", "when: Late afternoon, when the rock turns orange")),
            save(27, "other", state: "reading", more: #","paused_until":"\#(Date.now.addingTimeInterval(9 * 3600).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)))""#),
            save(50, "recipe", title: "One-pan orzo with lemon and feta", says: says("One pan and very little washing up", "Orzo that cooks in its own stock and ends up creamy without any cream. Dinner for two on a weeknight.", "good_to_know: Any small pasta works", "good_to_know: Add a splash of water when it gets too thick"), more: complete),
            save(75, "outfit", title: "Three ways to wear a linen jacket", says: says("Over a white tee, belted, or with the sleeves pushed up", "One linen jacket worn three ways, from a day at work to dinner.", "get: Linen jacket over a white tee", "get: Belted, with wide trousers", "get: Sleeves pushed up, with loafers")),
            save(200, "home_tech", title: "A lamp that clips onto a shelf", says: says("Rechargeable, dims, and needs no drilling", "A small lamp for a dark bookshelf in a rented flat. It clips on and charges by cable.", "price: £25", "good_to_know: One charge lasts about a week")),
            save(220, "food_place", places: [#"{"name":"Casa Lume","source":"estimated","city":{"value":"Porto","source":"estimated"}}"#]),
            save(230, "food_place", places: [#"{"name":"The Long Table","source":"creator","area":{"value":"Peckham","source":"creator"},"city":{"value":"London","source":"creator"}}"#], says: says("One long table and whatever came in that morning", "Everybody sits at the same table and eats the same four courses.", "price: £45 for four courses", "booking: Tables for the month open on the 1st"), more: #","url":"https://www.instagram.com/","note":"Book the window seat""#),
            save(231, "travel_spot", title: "A long weekend in Lisbon", places: [
                #"{"name":"Pastéis de Belém","source":"creator","city":{"value":"Lisbon","source":"creator"},"country":{"value":"Portugal","source":"estimated"}}"#,
                #"{"name":"Castelo de São Jorge","source":"estimated","city":{"value":"Lisbon","source":"estimated"},"country":{"value":"Portugal","source":"estimated"}}"#,
                #"{"name":"Lumo Bakery","source":"creator","area":{"value":"Alfama","source":"creator"},"city":{"value":"Lisbon","source":"creator"},"found_name":"Lumo Bakery, Lisbon"}"#,
                #"{"name":"Lumo Bakery","source":"creator","city":{"value":"Porto","source":"estimated"},"found_name":"Lumo Bakery, Porto"}"#,
            ], says: says("Tarts, a castle with peacocks and two bakeries", "Four stops for a long weekend, mostly on foot.", "get @ Pastéis de Belém: Warm custard tarts with cinnamon", "good_to_know @ Pastéis de Belém: Skip the takeaway line and sit inside", "why @ Castelo de São Jorge: Peacocks, and the river below you", "getting_there: Tram 28 stops near all of them")),
            save(232, "travel_spot", places: [#"{"name":"Uffizi Gallery","source":"creator","city":{"value":"Florence","source":"creator"}}"#], says: says("Botticelli without the crowd", "The gallery with the Birth of Venus. An early ticket gives you the first rooms nearly to yourself.", "when: The first slot of the day", "booking: Book online a few days ahead")),
            save(233, "food_place", places: [#"{"name":"Hofbräuhaus","source":"creator","city":{"value":"Munich","source":"creator"},"found_name":"Hofbräuhaus","apple_place_id":"I45243EBBC6AACD41"}"#], says: says("Pretzels as big as a plate", "A beer hall with long tables and a brass band.", "get: A pretzel to share, then the roast pork")),
            save(234, "food_place", places: [#"{"name":"Katz's Delicatessen","source":"creator","city":{"value":"New York","source":"estimated"}}"#], says: says("Pastrami on rye, cut by hand", "A deli where the meat is cut by hand while you watch.", "get: Pastrami on rye with mustard", "good_to_know: Keep the ticket they give you at the door")),
            save(235, "food_place", title: "The smoked meat sandwich everyone talks about", places: [#"{"name":"Katz's Delicatessen","source":"creator","city":{"value":"New York","source":"creator"}}"#]),
            save(236, "food_place", places: [#"{"name":"Noma","source":"creator","city":{"value":"Copenhagen","source":"creator"}}"#]),
            save(237, "food_place", places: [#"{"name":"Dishoom","source":"creator","city":{"value":"London","source":"creator"}}"#], says: says("Bacon naan for breakfast", "A Bombay café that is quieter in the morning than at night.", "get: The bacon naan and a chai", "when: Breakfast, when there is no queue")), // has several
            save(238, "travel_spot", places: [#"{"name":"Sky Garden","source":"creator","city":{"value":"City of London","source":"creator"},"usual_city":"London"}"#], says: says("Free views over London from a rooftop garden", "A public garden at the top of a tower, with the whole river in view.", "price: Free", "booking: Tickets come out three weeks ahead")),
            save(240, "food_place", title: "Where to eat in Margate", places: (1...4).map { #"{"name":"Table \#($0)","source":"creator"}"# }),
            save(250, "food_place", title: "The tiny bakery behind the station that sells out of cardamom buns before nine every single morning"),
            save(260, "recipe", title: "Crispy chilli eggs", more: partial),
            save(270, "recipe", title: "Slow tomato butter beans", more: withoutAmounts),
            save(280, "recipe", title: "No-knead focaccia"),
            save(290, "outfit", title: "The only white shirt you need"),
            save(300, "travel_spot", title: "A lake that stays warm until October", says: says("Swimming in autumn, with hardly anyone there")),
            save(310, "home_tech", title: "Hide the cables under your desk", says: says("One wire tray and two clamps", "A tray that clamps under the desk and holds every cable.", "get: One wire tray and two clamps", "good_to_know: It takes ten minutes and no screws")),
            save(320, "food_place", title: "Bakery Example", places: [#"{"name":"Bakery Example","source":"website","address":{"value":"1 Made-up Street","source":"website"},"city":{"value":"Leeds","source":"website"}}"#], says: says("Sourdough, and buns on Saturdays", "A neighbourhood bakery that sells out by noon.", "when: Open Tuesday to Saturday from 8:00", "get: Cardamom buns, only on Saturdays", by: "website"), more: page("bakery.example", picture: true), titleSource: "website"),
            save(330, "recipe", title: "Overnight oats with plums", says: says("Breakfast that makes itself overnight", "Oats soaked in milk, with plums on top."), more: page("oats.example", picture: true) + fromPage, titleSource: "website"),
            save(340, "other", title: "How to repair a wool jumper", more: page("mending.example"), titleSource: "website"),
            save(400, "other", state: "unreadable"),
            save(410, "other", state: "unreadable", more: page("closed.example")),
        ]
    }

    /// What a file from Instagram brings in: links and nothing else.
    private static let old: [Save] = (0..<240).map { number in
        let author = ["sample.kitchen", "sample_trips", "sample.rooms", nil][number % 4]
        return save(3000 + Double(number * 37), "other", state: "link_only", more: #","url":"https://www.instagram.com/p/SAMPLE\#(number)/""# + (author.map { #","author":"\#($0)""# } ?? ""))
    }

    private static func page(_ site: String, picture: Bool = false) -> String {
        #","url":"https://\#(site)/page","website":{"site":"\#(site)"\#(picture ? #","image":"\#(self.picture)""# : "")}"#
    }
    /// A made-up picture: one colour that turns into another.
    private static let picture = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAACqUlEQVR42g3Moc6uIACA4XNhf7FYLBaLxWKxUCivQYJjc2NuzICFQpEgwZksJK7sfM8FPP/+BJWgFjSCVtAJesEgGAWTQAikAMEiWAWbYBccglPgBUFwCW7BI/j3J6kktaSRtJJO0ksGySiZJEIiJUgWySrZJLvkkJwSLwmSS3JLHvmLZqqZeqaZaWe6mX5mmBlnphkxI2eYWWbWmW1mnzlmzhk/E2aumXvmmX+RolLUikbRKjpFrxgUo2JSCIVUoFgUq2JT7IpDcSq8Iiguxa141C/SVJpa02haTafpNYNm1EwaoZEaNItm1WyaXXNoTo3XBM2luTWP/kWGylAbGkNr6Ay9YTCMhskgDNKAYTGshs2wGw7DafCGYLgMt+Exv8hSWWpLY2ktnaW3DJbRMlmERVqwLJbVsll2y2E5Ld4SLJfltjz2FzkqR+1oHK2jc/SOwTE6JodwSAeOxbE6NsfuOBynwzuC43Lcjsf9Ik/lqT2Np/V0nt4zeEbP5BEe6cGzeFbP5tk9h+f0eE/wXJ7b8/hfFKgCdaAJtIEu0AeGwBiYAiIgAwSWwBrYAnvgCJwBHwiBK3AHnvCLIlWkjjSRNtJF+sgQGSNTRERkhMgSWSNbZI8ckTPiIyFyRe7IE39RokrUiSbRJrpEnxgSY2JKiIRMkFgSa2JL7IkjcSZ8IiSuxJ140i96qV7ql+alfele+pfhZXyZXsSLfOFleVlftpf95Xg5X/xLeLle7pfn/UUf1Uf90Xy0H91H/zF8jB/Th/iQH3wsH+vH9rF/HB/nh/8IH9fH/fF8vyhTZepMk2kzXabPDJkxM2VERmbILJk1s2X2zJE5Mz4TMlfmzjz5FxWqQl1oCm2hK/SFoTAWpoIoyAKFpbAWtsJeOApnwRdC4SrchafwH/zkR/+nR2z9AAAAAElFTkSuQmCC"
    /// Everything from the page.
    private static let fromPage = #"""
        ,"recipe":{"servings":{"value":2,"source":"website"},"ingredients":[
        {"name":"oats","source":"website","amount":{"value":"100 g","source":"website"},"optional":false},
        {"name":"milk","source":"website","amount":{"value":"250 ml","source":"website"},"optional":false},
        {"name":"plums","source":"website","amount":{"value":"4","source":"website"},"optional":false}],
        "steps":[{"value":"Mix the oats and milk and leave them overnight.","source":"website"},{"value":"Top with sliced plums.","source":"website"}]}
        """#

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
        {"name":"sesame seeds","source":"website","part":"sauce","optional":false},
        {"name":"spring onions","source":"estimated","part":"sauce","optional":false}],
        "steps":[{"value":"Fry the eggs in hot oil until the edges are crisp.","source":"creator"},{"value":"Warm the sauce for 2 minutes.","source":"website"},{"value":"Scatter over the spring onions.","source":"estimated"}],
        "website_url":"https://fond.example/crispy-chilli-eggs"}
        """#
    private static let withoutAmounts = #"""
        ,"recipe":{"ingredients":[
        {"name":"butter beans","source":"creator","optional":false},{"name":"cherry tomatoes","source":"creator","optional":false},{"name":"garlic","source":"creator","optional":false},{"name":"olive oil","source":"creator","optional":false}],
        "steps":[{"value":"Roast the tomatoes slowly with the garlic and oil until they burst.","source":"creator"},{"value":"Stir in the beans and warm them through.","source":"creator"}]}
        """#

    /// Why it's worth coming back to, what it is, and what's good to know: "get: The pork bun", or "why @ Viewpoint 1: The river" for one of several places.
    private static func says(_ line: String, _ about: String? = nil, _ tips: String..., by source: String = "creator") -> String {
        let tips = tips.map { tip in
            let (what, text) = (tip.prefix { $0 != ":" }.split(separator: " @ "), tip.drop { $0 != ":" }.dropFirst(2))
            return #"{"kind":"\#(what[0])","text":"\#(text)","source":"\#(source)"\#(what.count > 1 ? #","place":"\#(what[1])""# : "")}"#
        }
        return #""line":"\#(line)",\#(about.map { #""about":"\#($0)","# } ?? "")"tips":[\#(tips.joined(separator: ","))]"#
    }

    private static func save(_ hoursAgo: Double, _ category: String, title: String? = nil, places: [String] = [], state: String = "read", says: String = #""tips":[]"#, more: String = "", titleSource: String = "estimated") -> Save {
        let savedAt = Date.now.addingTimeInterval(-hoursAgo * 3600).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        let title = title.map { #""title":{"value":"\#($0)","source":"\#(titleSource)"},"# } ?? ""
        let json = #"{"id":"sample-\#(hoursAgo)","saved_at":"\#(savedAt)","category":"\#(category)",\#(title)"places":[\#(places.joined(separator: ","))],\#(says),"state":"\#(state)","done":false\#(more)}"#
        return try! JSONDecoder.fond.decode(Save.self, from: Data(json.utf8)) // our own words, just above
    }
}

private extension Save {
    /// Roughly as the server does it, which also puts matching names first.
    func isFound(by search: Components.Schemas.Search) -> Bool {
        let said: [String?] = tips.map(\.text) + [title?.value, note, line, about, category.name, author, website?.site] + (recipe?.ingredients.map(\.name) ?? []) + places.flatMap { place -> [String?] in [place.name, place.address?.value, place.area?.value, place.city?.value, place.country?.value] }
        let words = Self.words(said.compactMap(\.self).joined(separator: " "))
        return (search.category == nil || search.category == category)
            && (search.city == nil || places.contains { $0.isIn(search.city!) })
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
    /// Signed in to the made-up server. Nothing is kept on the phone.
    public static func sample(isLinked: Bool = false) -> Session {
        Session(server: URL(string: "https://fond.example")!, tokens: MemoryTokenStore("SAMPLE"), transport: SampleServer(isLinked: isLinked))
    }
}
#endif
