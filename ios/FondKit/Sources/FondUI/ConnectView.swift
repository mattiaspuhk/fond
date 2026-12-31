import FondKit
import SwiftUI

/// Signed in, but Fond doesn't know their Instagram yet, so there is nothing to show.
struct ConnectView: View {
    let instagram: URL?
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationStack {
            ScrollingPage {
                Text("Connect your Instagram to see what you've saved.").font(.title3)
                Label("Send \"connect\" to Fond on Instagram.", systemImage: "1.circle")
                Label("Open the link Fond sends back, on this iPhone.", systemImage: "2.circle")
            } action: {
                if let instagram { Button { openURL(instagram) } label: { Text("Open Instagram").frame(maxWidth: .infinity) } }
            }
            .navigationTitle("Almost there")
            .toolbar { ToolbarItem(placement: .primaryAction) { SettingsButton() } }
        }
    }
}
