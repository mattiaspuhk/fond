import FondKit
import SwiftUI

struct SettingsButton: View {
    @Environment(\.isInSettings) private var isInSettings

    var body: some View { Button("Settings", systemImage: "gearshape") { isInSettings.wrappedValue = true } }
}

struct SettingsView: View {
    /// Fond's own chat.
    let instagram: URL?
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var isAsking = false
    @State private var isChanging = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            Form {
                // Where the saves come from, and who else reads them.
                Section {
                    if let connected = session.me?.instagram {
                        LabeledContent("Instagram") { Text(verbatim: connected.username.map { "@\($0)" } ?? "Connected") }
                    } else {
                        NavigationLink { ConnectSteps(instagram: instagram).navigationTitle("Connect Instagram").smallTitle() } label: { LabeledContent("Instagram") { Text("Not connected") } }
                    }
                    NavigationLink("Import saves") { ImportView() }
                    NavigationLink("Connect your agent") { AgentsView() }
                }
                #if DEBUG
                OnThisMacSection()
                #endif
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
                LegalLinks()
                // Ways to leave, the one that can't be undone last. The export comes first, for those who want a copy.
                Section {
                    ExportButton()
                    Button("Sign out") { isAsking = true }
                        .tint(.primary)
                        .confirmationDialog("Sign out of Fond on this iPhone?", isPresented: $isAsking, titleVisibility: .visible) {
                            Button("Sign out", role: .destructive) { Task { await session.signOut() } }
                        } message: {
                            Text("Your saves stay where they are.")
                        }
                    NavigationLink { DeleteAccountView() } label: { Text("Delete my account").foregroundStyle(.red) }
                }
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
