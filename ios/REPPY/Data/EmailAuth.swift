import Foundation

enum EmailIntent: Equatable {
    case login
    case trainer(name: String)
    case student(token: String, name: String?)
    case link

    var canCreate: Bool {
        switch self {
        case .trainer, .student(_, .some): return true
        case .login, .student(_, nil), .link: return false
        }
    }
}

// A send cooldown and a delivered code have different lifetimes. Keep these
// local to a single sign-in or invitation form. Never persist the code.
struct EmailCodeDelivery {
    private var sentTo: String?
    private var canCreate = false
    private var expiresAt = Date.distantPast
    private var limitedAddress: String?
    private var retryAfter = Date.distantPast
    private var verifyAfter = Date.distantPast

    mutating func sent(to address: String, intent: EmailIntent, now: Date = .now) {
        sentTo = address
        canCreate = intent.canCreate
        expiresAt = now.addingTimeInterval(600)
        verifyAfter = .distantPast
        limit(address, seconds: 60, now: now)
    }

    mutating func limit(_ address: String, seconds: Int, verifying: Bool = false, now: Date = .now) {
        let until = now.addingTimeInterval(TimeInterval(seconds))
        if verifying { verifyAfter = until }
        retryAfter = limitedAddress == address ? max(retryAfter, until) : until
        limitedAddress = address
    }

    func verificationDelay(_ address: String?, now: Date = .now) -> Int {
        address == sentTo ? max(0, Int(ceil(verifyAfter.timeIntervalSince(now)))) : 0
    }

    func canResume(_ address: String?, intent: EmailIntent, now: Date = .now) -> Bool {
        address != nil && sentTo == address && canCreate == intent.canCreate && now < expiresAt
    }

    func remaining(_ address: String?, now: Date = .now) -> Int {
        address == limitedAddress ? max(0, Int(ceil(retryAfter.timeIntervalSince(now)))) : 0
    }
}

enum EmailAuthError: LocalizedError, Equatable {
    case rateLimited(seconds: Int), unavailable, service, identity, invalidCode
    var errorDescription: String? {
        switch self {
        case let .rateLimited(seconds): return "Слишком много попыток. Попробуй снова через \(seconds) с."
        case .unavailable: return "Эта почта уже привязана к другому аккаунту."
        case .service: return "Сервер REPPY временно недоступен. Попробуй ещё раз позже."
        case .invalidCode: return "Код неверный или устарел. Попробуй ещё раз."
        case .identity: return "Не удалось подтвердить почту этого аккаунта. Проверь адрес и повтори попытку."
        }
    }

    static func isInvalidCode(_ data: Data) -> Bool {
        guard let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        // GoTrue and link-email use different fields. An HTTP 400 or 403 alone is inconclusive.
        let code = payload["error_code"] as? String ?? payload["code"] as? String ?? payload["error"] as? String
        return code == "otp_expired" || code == "invalid_code" || code == "otp_invalid"
    }

    static func message(for error: Error, verifying: Bool, intent: EmailIntent) -> String {
        if let message = APIError.connectionMessage(for: error) {
            let code = URLError.Code(rawValue: (error as NSError).code)
            if verifying && intent != .link && code != .cannotFindHost && code != .dnsLookupFailed {
                return message + " Если код уже использован, запроси новый."
            }
            return message
        }
        if case APIError.message("Invitation is not available: expired") = error {
            return InvitationFailure.classify(error).message
        }
        if error is EmailAuthError || error as? APIError == .signedOut { return error.localizedDescription }
        if verifying { return "Не удалось проверить код. Попробуй ещё раз." }
        if !intent.canCreate && intent != .link {
            return "Проверь почту. Для первого входа зарегистрируйся как тренер или открой приглашение. Если уже есть аккаунт, войди прежним способом и привяжи почту в профиле."
        }
        return "Не удалось отправить код. Проверь адрес и попробуй позже."
    }
}

struct InvitationFailure {
    let message: String
    var canRetry = true

    static func classify(_ error: Error, accepting: Bool = false) -> Self {
        if let message = APIError.connectionMessage(for: error) { return Self(message: message) }
        if error is EmailAuthError || error as? APIError == .signedOut { return Self(message: error.localizedDescription) }
        if case let APIError.message(reason) = error {
            switch reason {
            case "Invitation is not available: used":
                return Self(message: "Это приглашение уже использовано. Войди в свой аккаунт.", canRetry: false)
            case "Invitation is not available: expired":
                return Self(message: "Срок действия приглашения истёк. Попроси тренера создать новую ссылку.", canRetry: false)
            case "Invitation is not available: revoked", "Invitation is not available: invalid":
                return Self(message: "Приглашение недействительно. Попроси тренера создать новую ссылку.", canRetry: false)
            default: break
            }
        }
        return Self(message: accepting ? "Не удалось принять приглашение. Попробуй ещё раз." : "Не удалось проверить приглашение. Попробуй ещё раз.")
    }
}

extension SupabaseAPI {
    func sendEmail(_ email: String, intent: EmailIntent, invitationExpiry: Date? = nil) async throws {
        guard EmailOTP.address(email) == email, intent != .link else { throw APIError.invalidResponse }
        if case let .student(token, name) = intent {
            let expiry = invitationExpiry ?? Date.now.addingTimeInterval(48 * 3600)
            guard expiry > .now, InvitationToken.parse(token) == token else {
                throw APIError.message("Invitation is not available: expired")
            }
            // Persist before the request. Delivery can succeed even when we lose the response.
            try vault.saveInvitation(InvitationDraft(backend: configuration.url, email: email,
                                                     token: token, name: name, expiresAt: expiry))
        }
        _ = try await request("auth/v1/otp", method: "POST",
                              body: ["email": email, "create_user": intent.canCreate], authenticated: false)
    }

    func verifyEmail(_ email: String, code: String, intent: EmailIntent) async throws {
        guard EmailOTP.address(email) == email, EmailOTP.validCode(code), intent != .link else { throw APIError.invalidResponse }
        var next: AuthSession
        do {
            let bytes = try await request("auth/v1/verify", method: "POST",
                                          body: ["email": email, "token": code, "type": "email"], authenticated: false)
            next = try JSONDecoder().decode(AuthSession.self, from: bytes)
        } catch {
            // Never resend an OTP automatically. A server-side login alone is not a credential.
            guard APIError.connectionMessage(for: error) != nil || error as? EmailAuthError == .service,
                  let recovered = try? await verifiedSession(for: email) else { throw error }
            next = recovered
        }
        guard next.user.confirmedEmail == email else { throw EmailAuthError.identity }
        // Only local, explicit actions may request profile creation.
        next.pendingTrainerName = nil
        next.pendingStudentName = nil
        next.pendingInvitation = nil
        switch intent {
        case let .trainer(name): next.pendingTrainerName = name
        case let .student(token, name):
            if var draft = try vault.readInvitation(), draft.backend == configuration.url,
               draft.email == email, draft.token == token, draft.userID == nil {
                draft.userID = next.user.id
                try vault.saveInvitation(draft)
            }
            next.pendingInvitation = token
            next.pendingStudentName = name
        case .login: break
        case .link: throw APIError.invalidResponse
        }
        try accept(next)
    }

    private func verifiedSession(for email: String) async throws -> AuthSession? {
        guard var candidate = try vault.read(), candidate.user.confirmedEmail == email,
              !candidate.needsRefresh(), session == nil || session?.user.id == candidate.user.id else { return nil }
        let bytes = try await request("auth/v1/user", authenticated: false, verificationBearer: candidate.access_token)
        let user = try JSONDecoder().decode(AuthSession.User.self, from: bytes)
        guard user.id == candidate.user.id, user.confirmedEmail == email,
              try vault.read()?.access_token == candidate.access_token else { return nil }
        candidate.user = user
        return candidate
    }

    // Only resume a draft after authentication. A new explicit link always wins.
    func resumeInvitation() throws -> String? {
        guard var current = session, let email = current.user.confirmedEmail,
              var draft = try vault.readInvitation(), draft.backend == configuration.url else { return nil }
        guard draft.expiresAt > .now else {
            try forgetInvitation(draft.token)
            return nil
        }
        guard draft.email == email, draft.userID == nil || draft.userID == current.user.id,
              current.pendingInvitation == nil || current.pendingInvitation == draft.token else { return nil }
        if draft.userID == nil {
            draft.userID = current.user.id
            try vault.saveInvitation(draft)
        }
        if current.pendingInvitation == nil {
            current.pendingInvitation = draft.token
            current.pendingStudentName = draft.name
            try accept(current)
        }
        return draft.token
    }

    func forgetInvitation(_ token: String) throws {
        if try vault.readInvitation()?.token == token { try vault.saveInvitation(nil) }
        if session?.pendingInvitation == token { try rememberInvitation(nil) }
    }

    func linkEmail(_ email: String, code: String? = nil) async throws -> Bool {
        guard let user = session?.user, EmailOTP.address(email) == email,
              user.canLinkEmail || user.confirmedEmail == email,
              code.map(EmailOTP.validCode) ?? true else { throw EmailAuthError.identity }
        var body = ["email": email]
        body["code"] = code
        let bytes = try await request("functions/v1/link-email", method: "POST", body: body)
        struct Reply: Decodable { let status: String }
        let reply = try JSONDecoder().decode(Reply.self, from: bytes)
        guard session?.user.id == user.id else { throw APIError.signedOut }
        if reply.status == "sent", code == nil { return false }
        guard reply.status == "linked" else { throw EmailAuthError.service }
        _ = try await token(forceRefresh: true)
        guard session?.user.id == user.id, session?.user.confirmedEmail == email else { throw EmailAuthError.identity }
        return true
    }
}
