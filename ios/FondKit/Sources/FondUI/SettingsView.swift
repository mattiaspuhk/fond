import FondKit
import SwiftUI

struct SettingsButton: View {
    @State private var isOpen = false

    var body: some View {
        Button("Settings", systemImage: "gearshape") { isOpen = true }.sheet(isPresented: $isOpen) { SettingsView() }
    }
}

struct SettingsView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var isAsking = false
    @State private var isChanging = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            Form {
                LabeledContent("Instagram") { Text(verbatim: session.me?.instagram.map { $0.username.map { "@\($0)" } ?? "Connected" } ?? "Not connected") }
                NavigationLink("Connect your agent") { AgentsView() }
                if let app = session.me?.mapsApp {
                    Section {
                        Picker("Open places in", selection: Binding { app } set: { change(to: $0) }) {
                            Text("Apple Maps").tag(MapsApp.apple)
                            Text("Google Maps").tag(MapsApp.google)
                        }
                        .disabled(isChanging)
                    } footer: {
                        Text("Google Maps searches by name and city, so check that it finds the right one.")
                    }
                }
                #if DEBUG
                OnThisMacSection()
                #endif
                ExportButton()
                Button("Sign out", role: .destructive) { isAsking = true }
                    .confirmationDialog("Sign out of Fond on this iPhone?", isPresented: $isAsking, titleVisibility: .visible) {
                        Button("Sign out", role: .destructive) { Task { await session.signOut() } }
                    } message: {
                        Text("Your saves stay where they are.")
                    }
                NavigationLink("Delete my account") { DeleteAccountView() }
                LegalLinks()
            }
            .navigationTitle("Settings")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .alert(for: $problem)
        }
    }

    private func change(to app: MapsApp) {
        isChanging = true
        Task {
            problem = await problemWith { try await session.setMapsApp(app) }
            isChanging = false
        }
    }
}
