import FondKit
import SwiftUI

/// Gets everything the app shows them as one file, and opens the share sheet with it.
struct ExportButton: View {
    @Environment(Session.self) private var session
    @State private var file: ExportedFile?
    @State private var isExporting = false
    @State private var problem: String?

    var body: some View {
        Button { Task { await export() } } label: {
            HStack {
                Text("Export my data")
                Spacer()
                if isExporting { ProgressView() }
            }
        }
        .tint(.primary)
        .disabled(isExporting)
        .alert(for: $problem)
        #if os(iOS)
        .sheet(item: $file) { file in
            ShareSheet(file: file.url).ignoresSafeArea().presentationDetents([.medium, .large])
                .onDisappear { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
        }
        #endif
    }

    private func export() async {
        isExporting = true
        defer { isExporting = false }
        problem = await problemWith { file = ExportedFile(url: try await session.export().write()) }
    }
}

private struct ExportedFile: Identifiable {
    let url: URL
    var id: URL { url }
}

#if os(iOS)
/// ShareLink needs the file before anyone taps it. This one is made after.
private struct ShareSheet: UIViewControllerRepresentable {
    let file: URL

    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: [file], applicationActivities: nil) }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
#endif
