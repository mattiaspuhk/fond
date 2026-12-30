import FondKit
import SwiftUI

/// Says what goes and what stays, and then deletes the account for good.
struct DeleteAccountView: View {
    @Environment(Session.self) private var session
    @Environment(\.goodbye) private var goodbye
    @ScaledMetric private var iconWidth = 26
    @State private var isAsking = false
    @State private var isDeleting = false
    @State private var problem: String?

    var body: some View {
        ScrollingPage {
            Text("This deletes everything Fond has about you, for good.").font(.headline)
            VStack(alignment: .leading, spacing: 10) {
                Label("Your saves, with your notes", systemImage: "square.stack")
                Label("What you sent Fond on Instagram", systemImage: "message")
                Label("The agents you connected", systemImage: "laptopcomputer")
                Label("Your sign-in, on every device", systemImage: "iphone")
            }
            .labelReservedIconWidth(iconWidth)
            Text("A post or a page that someone else saved too stays for them, without any sign of you.").foregroundStyle(QuietText())
            Text("If you save to a collection you share with Fond after this, a new account starts. To stop that, remove Fond from the collection on Instagram.").foregroundStyle(QuietText())
            Text("To keep a copy, go back and export your data first.").foregroundStyle(QuietText())
        } action: {
            Button { isAsking = true } label: { Text("Delete my account").frame(maxWidth: .infinity) }
                .disabled(isDeleting)
                .overlay { if isDeleting { ProgressView() } }
                .confirmationDialog("Delete your account and all your saves?", isPresented: $isAsking, titleVisibility: .visible) {
                    Button("Delete everything", role: .destructive) { Task { await delete() } }
                } message: {
                    Text("You can't undo this.")
                }
        }
        .navigationTitle("Delete my account")
        .smallTitle()
        .navigationBarBackButtonHidden(isDeleting)
        .interactiveDismissDisabled(isDeleting)
        .alert(for: $problem)
    }

    private func delete() async {
        isDeleting = true
        defer { isDeleting = false }
        problem = await problemWith {
            let isLeftAtApple = try await session.deleteAccount()
            let words = "Your account is deleted, with everything Fond had about you." + (isLeftAtApple ? " Fond is still in your Apple Account. To remove it, open the Settings app, tap your name, then Sign in with Apple, then Fond." : "")
            goodbye.wrappedValue = words
            AccessibilityNotification.Announcement(words).post()
        }
    }
}
