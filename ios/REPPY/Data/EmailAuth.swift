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

enum EmailAuthError: LocalizedError {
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
        if let message = APIError.connectionMessage(for: error) { return message }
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
    func sendEmail(_ email: String, intent: EmailIntent) async throws {
        guard EmailOTP.address(email) == email, intent != .link else { throw APIError.invalidResponse }
        _ = try await request("auth/v1/otp", method: "POST",
                              body: ["email": email, "create_user": intent.canCreate], authenticated: false)
    }

    func verifyEmail(_ email: String, code: String, intent: EmailIntent) async throws {
        guard EmailOTP.address(email) == email, EmailOTP.validCode(code), intent != .link else { throw APIError.invalidResponse }
        let bytes = try await request("auth/v1/verify", method: "POST",
                                      body: ["email": email, "token": code, "type": "email"], authenticated: false)
        var next = try JSONDecoder().decode(AuthSession.self, from: bytes)
        guard next.user.confirmedEmail == email else { throw EmailAuthError.identity }
        // Only local, explicit actions may request profile creation.
        next.pendingTrainerName = nil
        next.pendingStudentName = nil
        next.pendingInvitation = nil
        switch intent {
        case let .trainer(name): next.pendingTrainerName = name
        case let .student(token, name):
            next.pendingInvitation = token
            next.pendingStudentName = name
        case .login: break
        case .link: throw APIError.invalidResponse
        }
        try accept(next)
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
