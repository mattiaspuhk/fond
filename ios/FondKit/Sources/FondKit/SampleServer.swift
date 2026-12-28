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

    public func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        let linked = #"{"instagram":{"username":"sample_account"},"save_count":\#(saves.count)}"#
        let answer: String
        switch operationID {
        case "getMe": answer = isLinked.withLock(\.self) ? linked : #"{"save_count":0}"#
        case "previewLink": answer = #"{"username":"sample_account","save_count":\#(saves.count)}"#
        case "claimLink":
            isLinked.withLock { $0 = true }
            answer = linked
        case "listSaves": answer = #"{"saves":[\#(saves.joined(separator: ","))]}"#
        case "signOut": return (HTTPResponse(status: .noContent), nil)
        default: return (HTTPResponse(status: .notImplemented), nil)
        }
        return (HTTPResponse(status: .ok, headerFields: [.contentType: "application/json"]), HTTPBody(answer))
    }

    /// One of each way a save can read, newest first, and then enough others to fill the board.
    private var saves: [String] {
        [
            save(0.02, "other", state: "reading"),
            save(0.4, "food_place", title: "The noodles worth queueing for", places: [
                #"{"name":"Tiny Noodle Bar","source":"creator","area":{"value":"Soho","source":"creator"},"city":{"value":"London","source":"estimated"}}"#,
            ]),
            save(3, "travel_spot", title: "Five views in Lisbon worth the climb", places: (1...5).map { #"{"name":"Viewpoint \#($0)","source":"creator"}"# }),
            save(26, "travel_spot", places: [#"{"name":"Cadini di Misurina","source":"estimated","country":{"value":"Italy","source":"estimated"}}"#]),
            save(50, "recipe", title: "One-pan orzo with lemon and feta"),
            save(75, "outfit", title: "Three ways to wear a linen jacket"),
            save(200, "home_tech", title: "A lamp that clips onto a shelf"),
            save(220, "food_place", places: [#"{"name":"Casa Lume","source":"estimated","city":{"value":"Porto","source":"estimated"}}"#]),
            save(230, "food_place", places: [#"{"name":"The Long Table","source":"creator","area":{"value":"Peckham","source":"creator"},"city":{"value":"London","source":"creator"}}"#]),
            save(240, "food_place", title: "Where to eat in Margate", places: (1...4).map { #"{"name":"Table \#($0)","source":"creator"}"# }),
            save(250, "food_place", title: "The tiny bakery behind the station that sells out of cardamom buns before nine every single morning"),
            save(260, "recipe", title: "Crispy chilli eggs"),
            save(270, "recipe", title: "Slow tomato butter beans"),
            save(280, "recipe", title: "No-knead focaccia"),
            save(290, "outfit", title: "The only white shirt you need"),
            save(300, "travel_spot", title: "A lake that stays warm until October"),
            save(310, "home_tech", title: "Hide the cables under your desk"),
            save(400, "other", state: "unreadable"),
        ]
    }

    private func save(_ hoursAgo: Double, _ category: String, title: String? = nil, places: [String] = [], state: String = "read") -> String {
        let savedAt = Date.now.addingTimeInterval(-hoursAgo * 3600).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        let title = title.map { #""title":{"value":"\#($0)","source":"estimated"},"# } ?? ""
        return #"{"id":"sample-\#(hoursAgo)","saved_at":"\#(savedAt)","category":"\#(category)",\#(title)"places":[\#(places.joined(separator: ","))],"state":"\#(state)"}"#
    }
}

extension Session {
    /// Signed in to the made-up server, with no Instagram connected yet. Nothing is kept on the phone.
    public static func sample() -> Session {
        Session(server: URL(string: "https://fond.example")!, tokens: MemoryTokenStore("SAMPLE"), transport: SampleServer())
    }
}
#endif
