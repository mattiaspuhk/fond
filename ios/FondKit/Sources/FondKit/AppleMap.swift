import MapKit

/// What we ask Apple Maps. Tests use another one.
@MainActor protocol AppleMap {
    /// nil when Apple says there's no such place. It says the same after about 50 of these in a minute.
    func spot(_ placeID: String) async throws -> Spot?
    func search(_ words: String) async throws -> [Spot]
    /// The middle of a city or a neighbourhood.
    func city(_ name: String) async throws -> Spot?
}

enum AppleMapError: Error { case tooMany }

struct RealAppleMap: AppleMap {
    func spot(_ placeID: String) async throws -> Spot? {
        guard let id = MKMapItem.Identifier(rawValue: placeID) else { return nil }
        return try await orNil { Spot(try await MKMapItemRequest(mapItemIdentifier: id).mapItem, id: placeID) }
    }

    func search(_ words: String) async throws -> [Spot] {
        let request = MKLocalSearch.Request()
        request.naturalLanguageQuery = words
        request.resultTypes = [.pointOfInterest, .physicalFeature] // a lake or a viewpoint can be a place too
        // Without an ID there would be nothing to keep when someone says it's the right one.
        return try await orNil { try await MKLocalSearch(request: request).start().mapItems.compactMap { item in item.identifier.flatMap { Spot(item, id: $0.rawValue) } } } ?? []
    }

    func city(_ name: String) async throws -> Spot? {
        try await orNil { try await MKGeocodingRequest(addressString: name)?.mapItems.first.map { item in
            var spot = Spot(item, id: name)
            // Deprecated, but the only thing that says how big it is.
            if let region = item.placemark.region as? CLCircularRegion { spot.radius = region.radius }
            return spot
        } } ?? nil
    }

    private func orNil<T>(_ ask: () async throws -> T) async throws -> T? {
        do {
            return try await ask()
        } catch {
            try Task.checkCancellation()
            switch (error as? MKError)?.code {
            case .placemarkNotFound: return nil
            case .loadingThrottled: throw AppleMapError.tooMany
            default: throw error
            }
        }
    }
}

private extension Spot {
    init(_ item: MKMapItem, id: String) {
        let address = item.addressRepresentations
        let food: Set<MKPointOfInterestCategory> = [.restaurant, .cafe, .bakery, .brewery, .winery, .distillery, .nightlife, .foodMarket]
        let sights: Set<MKPointOfInterestCategory> = [.beach, .castle, .fortress, .hiking, .landmark, .museum, .nationalMonument, .nationalPark, .park]
        self.init(
            id: id, name: item.name ?? "", city: address?.cityName,
            within: address?.cityWithContext?.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) } ?? [],
            country: address?.region?.identifier, address: item.address?.shortAddress, isFood: item.pointOfInterestCategory.map(food.contains) ?? false, isSight: item.pointOfInterestCategory.map(sights.contains) ?? true,
            location: item.location, fullAddress: item.address?.fullAddress.replacing("\n", with: ", "), hasKind: item.pointOfInterestCategory != nil,
            isChurch: item.pointOfInterestCategory?.rawValue == "MKPOICategoryReligiousSite", // it has no name in Swift yet
            item: item
        )
    }
}
