import XCTest
#if canImport(ReppyCore)
@testable import ReppyCore
#else
@testable import REPPY
#endif

final class BackendHTTPTests: XCTestCase {
    func testConnectionMessagesSeparateDNSFromInterruptedRequests() {
        let dns = "Не удалось найти сервер REPPY. Попробуй ещё раз позже."
        XCTAssertEqual(APIError.connectionMessage(for: NSError(domain: NSURLErrorDomain, code: -1003)), dns)
        XCTAssertEqual(APIError.connectionMessage(for: URLError(.dnsLookupFailed)), dns)
        for code in [URLError.Code.networkConnectionLost, .notConnectedToInternet, .timedOut] {
            XCTAssertEqual(APIError.connectionMessage(for: URLError(code)), "Связь прервалась. Проверь подключение и попробуй ещё раз.")
        }
        XCTAssertNil(APIError.connectionMessage(for: URLError(.cancelled)))
        XCTAssertNil(APIError.connectionMessage(for: NSError(domain: "unrelated", code: -1003)))
    }

    func testConfirmedEmailAndCode() {
        let email = "coach+work@example.com"
        XCTAssertEqual(EmailOTP.address("  Coach+Work@EXAMPLE.com "), email)
        for value in ["", "name@", "name@@host.com", "name@example", "name@host..com", "na me@example.com", "user@USERS.REPPY.INVALID"] {
            XCTAssertNil(EmailOTP.address(value))
        }
        XCTAssertFalse(EmailOTP.validCode("1234567"))
        XCTAssertFalse(EmailOTP.validCode("12а456"))
        XCTAssertTrue(EmailOTP.validCode("012345"))
        XCTAssertNil(AuthSession.User(id: "a", email: email).confirmedEmail)
        XCTAssertNil(AuthSession.User(id: "a", email: "stub@users.reppy.invalid", email_confirmed_at: "today").confirmedEmail)
        XCTAssertEqual(AuthSession.User(id: "a", email: email, email_confirmed_at: "today").confirmedEmail, email)
    }

    func testOnlyAbsentOrTechnicalEmailCanBeLinked() {
        XCTAssertTrue(AuthSession.User(id: "a").canLinkEmail)
        XCTAssertTrue(AuthSession.User(id: "a", email: "  ").canLinkEmail)
        XCTAssertTrue(AuthSession.User(id: "a", email: "Foo@USERS.REPPY.INVALID ", email_confirmed_at: "today").canLinkEmail)
        for value in ["coach@example.com", "x@other.invalid", "name@users.reppy.invalid.example.com"] {
            XCTAssertFalse(AuthSession.User(id: "a", email: value).canLinkEmail)
            XCTAssertFalse(AuthSession.User(id: "a", email: value, email_confirmed_at: "today").canLinkEmail)
        }
    }

    func testRussianPhoneAndSMSCode() {
        for value in ["+7 (912) 345-67-89", "8 912 3456789", "+79123456789"] {
            XCTAssertEqual(PhoneOTP.number(value), "+79123456789")
        }
        for value in ["+77012345678", "+74951234567", "9111234567", "+7912345678", "+7912345678a", "+791234567890", "+79123456789#"] {
            XCTAssertNil(PhoneOTP.number(value))
        }
        XCTAssertTrue(PhoneOTP.validCode("012345"))
        XCTAssertFalse(PhoneOTP.validCode("12345"))
        XCTAssertFalse(PhoneOTP.validCode("12345a"))
        XCTAssertNil(AuthSession.User(id: "a", phone: "79123456789").confirmedPhone)
        XCTAssertEqual(AuthSession.User(id: "a", phone: "79123456789", phone_confirmed_at: "today").confirmedPhone, "+79123456789")
    }

    func testCancellationIsRecognizedWithoutHidingRealNetworkErrors() {
        XCTAssertTrue(APIError.isCancellation(URLError(.cancelled)))
        XCTAssertTrue(APIError.isCancellation(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)))
        #if compiler(>=5.5)
        XCTAssertTrue(APIError.isCancellation(CancellationError()))
        #endif
        XCTAssertFalse(APIError.isCancellation(URLError(.cannotFindHost)))
        XCTAssertFalse(APIError.isCancellation(APIError.conflict))
    }
    private let url = URL(string: "https://example.supabase.co")!
    private func configuration() throws -> PublicBackendConfiguration { try PublicBackendConfiguration(url: url, key: "sb_publishable_test") }
    private func jwt(role: String) -> String {
        let payload = Data("{\"role\":\"\(role)\"}".utf8).base64EncodedString().replacingOccurrences(of: "=", with: "").replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        return "e30.\(payload).c2ln"
    }
    func testOnlyPublicKeysCanBeUsedByTheApp() throws {
        XCTAssertNoThrow(try configuration())
        XCTAssertNoThrow(try PublicBackendConfiguration(url: url, key: jwt(role: "anon")))
        for key in ["", "sb_secret_private", jwt(role: "service_role"), jwt(role: "authenticated"), "$(SUPABASE_KEY)", "sb_publishable_", "sb_publishable_test\r\nx-private: value"] {
            XCTAssertThrowsError(try PublicBackendConfiguration(url: url, key: key), key)
        }
    }
    func testConfigurationRejectsCredentialsPathsAndUnencryptedEndpoints() {
        for address in ["http://example.supabase.co", "https://user:password@example.supabase.co", "https://example.supabase.co/rest", "https://example.supabase.co?apikey=secret", "https://example.supabase.co#secret"] {
            XCTAssertThrowsError(try PublicBackendConfiguration(url: URL(string: address)!, key: "sb_publishable_test"))
        }
    }
    func testRevisionQueryPreservesTimezoneOffsetAndSpecialCharacters() throws {
        let query = ["updated_at": "eq.2026-10-29T12:00:00+03:00", "name": "eq.Жим + тяга & кор"]
        let request = try BackendHTTP.request(configuration: configuration(), path: "rest/v1/students", query: query, bearer: "access")
        let encoded = try XCTUnwrap(request.url?.absoluteString)
        XCTAssertTrue(encoded.contains("%2B03:00")); XCTAssertFalse(encoded.contains("+"))
        let decoded = URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: decoded.map { ($0.name, $0.value ?? "") }), query)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access")
        XCTAssertEqual(request.value(forHTTPHeaderField: "apikey"), "sb_publishable_test")
    }
    func testRequestPreservesMutationMethodBodyAndPreference() throws {
        let body = Data("{\"revision\":7}".utf8)
        let request = try BackendHTTP.request(configuration: configuration(), path: "rest/v1/assignments", method: "PATCH", query: ["revision": "eq.7"], body: body, prefer: "return=representation")
        XCTAssertEqual(request.httpMethod, "PATCH"); XCTAssertEqual(request.httpBody, body)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Prefer"), "return=representation")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer sb_publishable_test")
    }
    func testPathsCannotEscapeTheConfiguredBackend() throws {
        let config = try configuration()
        for path in ["", "//evil.test", "https://evil.test", "../auth", "rest/v1/../../auth", "rest?apikey=other", "rest#fragment"] {
            XCTAssertThrowsError(try BackendHTTP.request(configuration: config, path: path))
        }
    }
    func testConflictAndPublicAuthorizationErrorsRemainDistinct() throws {
        let denied = HTTPURLResponse(url: url, statusCode: 401, httpVersion: nil, headerFields: nil)!
        let payload = Data("{\"error\":\"Telegram не подтвердил вход\"}".utf8)
        XCTAssertThrowsError(try BackendHTTP.validate(payload, response: denied, requiresSession: true)) { XCTAssertEqual($0 as? APIError, .signedOut) }
        XCTAssertThrowsError(try BackendHTTP.validate(payload, response: denied, requiresSession: false)) { XCTAssertEqual($0 as? APIError, .message("Telegram не подтвердил вход")) }
        let conflict = HTTPURLResponse(url: url, statusCode: 409, httpVersion: nil, headerFields: nil)!
        XCTAssertThrowsError(try BackendHTTP.validate(Data("{\"code\":\"40001\"}".utf8), response: conflict, requiresSession: true)) { XCTAssertEqual($0 as? APIError, .conflict) }
        XCTAssertThrowsError(try BackendHTTP.validate(Data("{\"code\":\"PT409\"}".utf8), response: conflict, requiresSession: true)) { XCTAssertEqual($0 as? APIError, .conflict) }
    }
    func testEmptySuccessAndMalformedErrorResponses() throws {
        let success = HTTPURLResponse(url: url, statusCode: 204, httpVersion: nil, headerFields: nil)!
        XCTAssertEqual(try BackendHTTP.validate(Data(), response: success, requiresSession: true), Data())
        let failed = HTTPURLResponse(url: url, statusCode: 503, httpVersion: nil, headerFields: nil)!
        XCTAssertThrowsError(try BackendHTTP.validate(Data("<html>unavailable</html>".utf8), response: failed, requiresSession: true)) { XCTAssertEqual($0 as? APIError, .message("Ошибка сервера (503).")) }
    }
    func testSessionExpiryIsNormalizedOnceAndRefreshedBeforeExpiration() throws {
        let data = Data("{\"access_token\":\"a\",\"refresh_token\":\"r\",\"expires_in\":3600,\"user\":{\"id\":\"account\"}}".utf8)
        let initial = try JSONDecoder().decode(AuthSession.self, from: data)
        let normalized = try initial.normalized(now: Date(timeIntervalSince1970: 1000))
        XCTAssertEqual(normalized.expires_at, 4600)
        XCTAssertFalse(normalized.needsRefresh(now: Date(timeIntervalSince1970: 4000)))
        XCTAssertTrue(normalized.needsRefresh(now: Date(timeIntervalSince1970: 4550)))
        XCTAssertEqual(try normalized.normalized(now: Date(timeIntervalSince1970: 6000)).expires_at, 4600)
    }
}
