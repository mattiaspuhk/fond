import FondUI
import SwiftUI

@main struct FondApp: App {
    var body: some Scene {
        WindowGroup {
            // The server's public address, the same as PUBLIC_BASE_URL. Its domain also goes under Associated Domains.
            FondRoot(server: URL(string: "https://fond.example")!, instagramName: nil)
        }
    }
}
