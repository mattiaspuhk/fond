/// One thing someone does to a save.
enum SaveChange: Equatable, Sendable {
    case move(Category)
    /// Empty takes it away.
    case note(String)
    case done(Bool)
    /// The guessed place with this name is right. Empty takes that back.
    case confirm(String)
    /// What a place really is, in their own words.
    case place(PlaceChange)
    /// Undoes that: the place as it was before.
    case putBack(Place)
    case delete

    /// The save as it will be. nil when it's gone.
    func applied(to save: Save) -> Save? {
        var save = save
        switch self {
        case .move(let category): save.category = category
        case .note(let note): save.note = note.isEmpty ? nil : note
        case .done(let done): save.done = done
        case .confirm(let name): for i in save.places.indices { save.places[i].confirmed = save.places[i].source == .estimated && save.places[i].name == name ? true : nil }
        case .place(let change): for i in save.places.indices where save.places[i].foundAs == change.foundName { save.places[i] = save.places[i].corrected(change) }
        case .putBack(let place): for i in save.places.indices where save.places[i].foundAs == place.foundAs { save.places[i] = place }
        case .delete: return nil
        }
        return save
    }

    var body: Components.Schemas.SaveChange {
        switch self {
        case .move(let category): .init(category: category)
        case .note(let note): .init(note: note)
        case .done(let done): .init(done: done)
        case .confirm(let name): .init(confirmedPlace: name)
        case .place(let change): .init(place: change)
        case .putBack(let place): .init(place: place.asChange)
        case .delete: .init()
        }
    }
}
