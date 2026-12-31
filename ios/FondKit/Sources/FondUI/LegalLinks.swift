import FondKit
import SwiftUI

/// The pages on our server that say what Fond does with their data.
struct LegalLinks: View {
    @Environment(Session.self) private var session

    var body: some View {
        Section {
            Link("Privacy", destination: session.privacyPage)
            Link("Terms", destination: session.termsPage)
        }
        .tint(.primary)
    }
}
