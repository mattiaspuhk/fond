import FondKit
import SwiftUI

/// Signed in, but Fond doesn't know their Instagram yet, so there is nothing to show.
struct ConnectView: View {
    let instagram: URL?
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 20) {
                Text("Connect your Instagram to see what you've saved.").font(.title3)
                Label("Send \"connect\" to Fond on Instagram.", systemImage: "1.circle")
                Label("Open the link Fond sends back, on this iPhone.", systemImage: "2.circle")
                Spacer()
                if let instagram {
                    Button { openURL(instagram) } label: { Text("Open Instagram").frame(maxWidth: .infinity) }
                        .buttonStyle(.borderedProminent).controlSize(.large)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(24)
            .navigationTitle("Almost there")
            .toolbar { SettingsButton() }
        }
    }
}
