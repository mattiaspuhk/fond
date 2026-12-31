import Foundation
import HTTPTypes
import OpenAPIRuntime

public typealias Me = Components.Schemas.Me
public typealias MapsApp = Components.Schemas.MapsApp
public typealias Save = Components.Schemas.Save
extension Save: Identifiable {}
public typealias Place = Components.Schemas.Place
/// One thing the post says that's good to know.
public typealias Tip = Components.Schemas.Tip
public typealias TipKind = Components.Schemas.TipKind
public typealias PlaceChange = Components.Schemas.PlaceChange
public typealias Category = Components.Schemas.Category
/// How many saves there are in each category and city.
public typealias Overview = Components.Schemas.Overview
public typealias CategoryCount = Components.Schemas.CategoryCount
public typealias CityCount = Components.Schemas.CityCount
/// An agent that can read their saves.
public typealias AgentToken = Components.Schemas.AgentToken
extension AgentToken: Identifiable {}
/// An agent they let in by signing in, and where it comes from.
public typealias AgentConnection = Components.Schemas.AgentConnection
extension AgentConnection: Identifiable {}
public typealias AgentConnections = Components.Schemas.AgentConnections
public typealias NewAgentToken = Components.Schemas.NewAgentToken
/// Saves, and where the next ones start.
typealias SavesPage = Components.Schemas.SavesPage
/// How far bringing in old saves is.
public typealias Import = Components.Schemas.Import
public typealias LinkPreview = Components.Schemas.LinkPreview
public typealias Refusal = Components.Schemas.ApiError._ErrorPayload

public enum FondError: Error, Equatable {
    /// The server understood, and said no.
    case refused(Refusal)
    /// No connection, or no answer in time.
    case notReached
    /// Something is wrong on our side.
    case broken
    #if DEBUG
    /// The server on this Mac isn't running, so there's no connection to check.
    case notRunning
    #endif
}

/// Runs a call and turns everything that can go wrong into a FondError. Cancelling isn't going wrong, so it stays as it is.
nonisolated(nonsending) func asFondError<T>(_ call: () async throws -> T) async throws -> T {
    do {
        return try await call()
    } catch {
        let cause = (error as? ClientError)?.underlyingError ?? error
        if let cause = cause as? FondError { throw cause }
        if cause is CancellationError || (cause as? URLError)?.code == .cancelled { throw CancellationError() }
        guard let cause = cause as? URLError else { throw FondError.broken }
        #if DEBUG
        if cause.code == .cannotConnectToHost, cause.failingURL?.host() == "localhost" { throw FondError.notRunning }
        #endif
        throw FondError.notReached
    }
}

/// Signs every request with the session token, and stops at any answer that isn't a success.
struct SessionMiddleware: ClientMiddleware {
    let tokens: any TokenStore

    func intercept(
        _ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String,
        next: @concurrent @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var request = request
        if let token = tokens.read() { request.headerFields[.authorization] = "Bearer \(token)" }
        let (response, answer) = try await next(request, body, baseURL)
        if response.status.kind == .successful { return (response, answer) }
        guard let answer, let data = try? await Data(collecting: answer, upTo: 10_000),
              let refusal = try? JSONDecoder().decode(Components.Schemas.ApiError.self, from: data) else { throw FondError.broken }
        throw FondError.refused(refusal.error)
    }
}
