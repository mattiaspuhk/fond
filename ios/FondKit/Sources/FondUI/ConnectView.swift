import FondKit
import SwiftUI

/// Signed in, but Fond doesn't know their Instagram yet, so there is nothing to show.
struct ConnectView: View {
    let instagram: URL?
    let later: () -> Void

    var body: some View {
        NavigationStack {
            ConnectSteps(instagram: instagram)
                .navigationTitle("Almost there")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Later", action: later) }
                    ToolbarItem(placement: .primaryAction) { SettingsButton() }
                }
        }
    }
}

struct ConnectSteps: View {
    let instagram: URL?
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollingPage {
            Text("Connect your Instagram to see what you've saved.").font(.title3)
            Label("Send \"connect\" to Fond on Instagram.", systemImage: "1.circle")
            Label("Open the link Fond sends back, on this iPhone.", systemImage: "2.circle")
        } action: {
            if let instagram { Button { openURL(instagram) } label: { Text("Open Instagram").frame(maxWidth: .infinity) } }
        }
    }
}
