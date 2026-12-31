import FondKit
import SwiftUI

struct SettingsButton: ToolbarContent {
    @State private var isOpen = false

    var body: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Button("Settings", systemImage: "gearshape") { isOpen = true }.sheet(isPresented: $isOpen) { SettingsView() }
        }
    }
}

struct SettingsView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var isAsking = false

    var body: some View {
        NavigationStack {
            Form {
                LabeledContent("Instagram") { Text(verbatim: session.me?.instagram.map { $0.username.map { "@\($0)" } ?? "Connected" } ?? "Not connected") }
                Button("Sign out", role: .destructive) { isAsking = true }
                    .confirmationDialog("Sign out of Fond on this iPhone?", isPresented: $isAsking, titleVisibility: .visible) {
                        Button("Sign out", role: .destructive) { Task { await session.signOut() } }
                    } message: {
                        Text("Your saves stay where they are.")
                    }
            }
            .navigationTitle("Settings")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}
