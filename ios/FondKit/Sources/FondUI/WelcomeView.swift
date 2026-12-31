import AuthenticationServices
import FondKit
import SwiftUI

struct WelcomeView<Others: View>: View {
    /// Why they are here, when there's something to say.
    let message: String?
    /// Other ways in, which only debug builds have. They come first, because signing in with Apple doesn't work there yet.
    @ViewBuilder let others: Others
    @Environment(Session.self) private var session
    @Environment(\.colorScheme) private var colorScheme
    @State private var nonce = SignInNonce()
    @State private var isSigningIn = false
    @State private var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Spacer()
            Text("Fond").font(.largeTitle.bold())
            Text("Everything you saved, sorted.").font(.title3).foregroundStyle(.secondary)
            Spacer()
            if let message { Text(verbatim: message).font(.callout).foregroundStyle(QuietText()) }
            others
            // No name or email: Fond has no use for them.
            SignInWithAppleButton { request in
                nonce = SignInNonce()
                request.requestedScopes = []
                request.nonce = nonce.hash
            } onCompletion: { result in
                Task { await signIn(result) }
            }
            #if DEBUG
            .signInWithAppleButtonStyle(colorScheme == .dark ? .black : .white) // not the main button here
            .overlay { Capsule().strokeBorder(.tertiary).allowsHitTesting(false) }
            #else
            .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
            #endif
            .id(colorScheme) // the button keeps its first colour otherwise
            .frame(height: 50)
            .clipShape(.capsule)
            .disabled(isSigningIn)
            .overlay { if isSigningIn { ProgressView().controlSize(.large) } }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .scenePadding()
        .alert(for: $problem)
    }

    private func signIn(_ result: Result<ASAuthorization, any Error>) async {
        #if DEBUG
        if case .failure(let error as ASAuthorizationError) = result, error.code == .unknown {
            return problem = "Signing in with Apple needs an Apple developer team, and Fond doesn't have one yet. Tap “Use Fond on this Mac” instead."
        }
        #endif
        isSigningIn = true
        defer { isSigningIn = false }
        problem = await problemWith {
            let credential: ASAuthorizationAppleIDCredential?
            do {
                credential = try result.get().credential as? ASAuthorizationAppleIDCredential
            } catch let error as ASAuthorizationError {
                throw error.code == .canceled ? CancellationError() : FondError.refused(.signInRefused)
            }
            guard let identityToken = credential?.identityToken, let code = credential?.authorizationCode else { throw FondError.refused(.signInRefused) }
            try await session.signIn(identityToken: String(decoding: identityToken, as: UTF8.self), authorizationCode: String(decoding: code, as: UTF8.self), nonce: nonce)
        }
    }
}
