import AuthenticationServices
import FondKit
import SwiftUI

struct WelcomeView: View {
    let isLinking: Bool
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
            if isLinking { Text("Sign in to connect your Instagram.").font(.callout).foregroundStyle(.secondary) }
            // No name or email: Fond has no use for them.
            SignInWithAppleButton { request in
                nonce = SignInNonce()
                request.requestedScopes = []
                request.nonce = nonce.hash
            } onCompletion: { result in
                Task { await signIn(result) }
            }
            .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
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
        isSigningIn = true
        defer { isSigningIn = false }
        problem = await problemWith {
            let credential: ASAuthorizationAppleIDCredential?
            do {
                credential = try result.get().credential as? ASAuthorizationAppleIDCredential
            } catch let error as ASAuthorizationError where error.code == .canceled {
                throw CancellationError()
            }
            guard let identityToken = credential?.identityToken, let code = credential?.authorizationCode else { throw FondError.refused(.signInRefused) }
            try await session.signIn(identityToken: String(decoding: identityToken, as: UTF8.self), authorizationCode: String(decoding: code, as: UTF8.self), nonce: nonce)
        }
    }
}
