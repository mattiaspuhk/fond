import FondKit
import SwiftUI

/// The tabs, and what they share: the saves, Undo and what went wrong.
struct HomeView: View {
    @State private var list: SavesList
    @State private var map: SavedMap
    @State private var tab = Page.board
    @State private var problem: String?
    @State private var typed = ""
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityVoiceOverEnabled) private var isVoiceOverOn

    private enum Page { case board, map, search }

    init(session: Session) {
        let list = SavesList(session: session)
        (_list, _map) = (State(initialValue: list), State(initialValue: SavedMap(in: list)))
    }

    var body: some View {
        TabView(selection: $tab) {
            Tab("Board", systemImage: "square.grid.2x2.fill", value: Page.board) { BoardView(list: list, problem: $problem).undoToast(of: list, takeBack: takeBack) }
            Tab("Map", systemImage: "map.fill", value: Page.map) { SavedMapView(list: list, map: map, problem: $problem).undoToast(of: list, takeBack: takeBack) }
            Tab(value: Page.search, role: .search) { SearchView(typed: $typed, list: list, problem: $problem).undoToast(of: list, takeBack: takeBack) }
        }
        // Tapping Search opens the keyboard with the field right above it, by the thumb. Otherwise iOS 27 puts the field at the top.
        .tabViewSearchActivation(.searchTabSelection)
        .autocorrectionDisabled() // names of places aren't in the dictionary
        .tint(.primary)
        .environment(map)
        .onChange(of: map.toShow) { if map.toShow != nil { tab = .map } }
        .task(id: list.undo?.id) { await letUndoPass() }
        // Starts again when they come back to the app, for example from saving something on Instagram.
        .task(id: scenePhase == .active) { if scenePhase == .active { await list.keepUp() } }
        .onChange(of: scenePhase) { if scenePhase == .background { run { try await list.finishUndo() } } }
        .alert(for: $problem)
    }

    private func takeBack() { run { try await list.takeBack() } }

    /// Undo stays for 5 seconds, and longer when it has to be found by listening.
    private func letUndoPass() async {
        guard let undo = list.undo else { return }
        AccessibilityNotification.Announcement(undo.message).post()
        try? await Task.sleep(for: .seconds(isVoiceOverOn ? 20 : 5))
        if !Task.isCancelled { run { try await list.finishUndo() } }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        Task { problem = await problemWith(work) ?? problem }
    }
}

private extension View {
    /// Inside a tab, so that it sits above the tab bar.
    func undoToast(of list: SavesList, takeBack: @escaping () -> Void) -> some View { modifier(ShowsUndo(list: list, takeBack: takeBack)) }
}

private struct ShowsUndo: ViewModifier {
    let list: SavesList
    let takeBack: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .bottom) {
                if let undo = list.undo {
                    UndoToast(undo: undo, takeBack: takeBack)
                        .id(undo.id)
                        .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(.smooth(duration: 0.35), value: list.undo?.id)
    }
}
