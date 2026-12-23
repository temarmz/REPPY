import SwiftUI
import Network

struct FailedDraft {
    var account: String
    var key: String
}

@MainActor final class AppStore: ObservableObject {
    @Published var profile: Profile?
    @Published var data = AppData() {
        didSet { progressCache.removeAll() }
    }
    private var progressCache: [Set<String>: [ProgressGroup]] = [:]
    func progressGroups(relationshipIDs: Set<String>) -> [ProgressGroup] {
        if let cached = progressCache[relationshipIDs] { return cached }
        let groups = ExerciseProgress.collect(data: data, relationshipIDs: relationshipIDs)
        progressCache[relationshipIDs] = groups
        return groups
    }
    @Published var loading = true
    @Published var busy = false
    @Published var error: String?
    @Published var conflict = false
    @Published var isDemo = false
    @Published var pendingRegistration = false
    @Published var verifiedSession = false
    @Published var needsProfile = false
    @Published var invitation = ""
    var emailPromptAccount: String? {
        guard !isDemo, networkAvailable, !offlineWorkoutsOnly, invitation.isEmpty,
              let session = api?.session, session.pendingInvitation == nil,
              let profile, profile.id == session.user.id, session.user.canLinkEmail else { return nil }
        return profile.id
    }
    var phoneEnabled: Bool {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--audit-phone-auth") { return true }
#endif
        return Bundle.main.object(forInfoDictionaryKey: "REPPY_PHONE_AUTH_ENABLED") as? String == "YES"
    }
    @Published var registrationName = ""
    @Published var networkAvailable = true
    @Published private(set) var offlineWorkoutsOnly = false
    @Published var resumedWorkoutID: String?
    var workoutNetworkAvailable: Bool { networkAvailable || (isDemo && !offlineWorkoutsOnly) }
    @Published var failedDraft: FailedDraft?
    let api: SupabaseAPI?
    private let authorization = TelegramAuthorization()
    private var pendingTelegram: (idToken: String, nonce: String)?
    private var pendingRegistrationToken: String?
    private let observeChanges: Bool
    private lazy var refresh = AppRefreshCoordinator(api: api, observeChanges: observeChanges,
        allowed: { [weak self] in guard let self else { return false }; return !self.busy && !self.conflict && !self.isDemo && self.profile != nil },
        currentAccount: { [weak self] in self?.profile?.id },
        load: { [weak self] in guard let self else { return }; try await self.loadData() },
        report: { [weak self] error in guard let self, self.error == nil else { return }; self.present(error) })
    private let network = NWPathMonitor()
    var accountKey: String {
#if DEBUG
        if isDemo && ProcessInfo.processInfo.arguments.contains("--audit-screen") {
            let arguments = ProcessInfo.processInfo.arguments
            let namespace = arguments.firstIndex(of: "--audit-namespace").flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
            return "visual-audit-" + (profile?.role.rawValue ?? "demo") + (namespace.map { ":" + $0 } ?? "")
        }
#endif
        return isDemo ? "demo" : (profile?.id ?? "anonymous")
    }
    var ownStudent: Student? { data.students.first { $0.account_id == profile?.id } ?? (isDemo ? data.students.first : nil) }
    var ownRelationshipIDs: Set<String> { profile.map { data.relationshipIDs(forAccount: $0.id) } ?? [] }
    var ownSubscriptions: [SubscriptionEntry] { data.subscriptions.filter { ownRelationshipIDs.contains($0.relationship_id) } }
    var ownBalance: Int { ownSubscriptions.reduce(0) { $0 + $1.lesson_delta } }
    var isTrainer: Bool { profile?.role == .trainer }
    init(configuration: AppConfiguration? = .current, transport: URLSession = .shared, vault: any SessionVault = SessionKeychain(), observeChanges: Bool = true) {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--audit-email-auth") {
            api = SupabaseAPI(configuration: EmailAudit.configuration, vault: EmailAudit())
        } else {
            api = configuration.map { SupabaseAPI(configuration: $0, transport: transport, vault: vault) }
        }
#else
        api = configuration.map { SupabaseAPI(configuration: $0, transport: transport, vault: vault) }
#endif
        self.observeChanges = observeChanges
        network.pathUpdateHandler = { [weak self] path in
            let available = path.status == .satisfied
            Task { @MainActor [weak self] in
                guard let self, !self.isDemo else { return }
                let recovered = !self.networkAvailable && available
                self.networkAvailable = available
                if recovered { await self.foreground() }
            }
        }
        network.start(queue: DispatchQueue(label: "app.reppy.connectivity"))
    }
    deinit { network.cancel() }
    func bootstrap() async {
        defer { loading = false }
        do {
#if DEBUG
            // Exercise the real, protected restart path with an isolated demo
            // account. Never access a Keychain session or the live backend here.
            if ScreenAuditHost.route == "offline-workout", ProcessInfo.processInfo.arguments.contains("--demo-student") {
                try openDemo(.student)
                try await prepareOfflineAudit(key: offlineKey)
                guard try recoverWorkouts(for: accountKey) else { throw APIError.invalidResponse }
                return
            }
            if ProcessInfo.processInfo.arguments.contains("--audit-sign-in") {
                pendingRegistration = ProcessInfo.processInfo.arguments.contains("--audit-registration")
                registrationName = pendingRegistration ? "Александр" : ""
                return
            }
#endif
            if ProcessInfo.processInfo.arguments.contains("--demo-trainer") { try openDemo(.trainer); return }
            if ProcessInfo.processInfo.arguments.contains("--demo-student") { try openDemo(.student); return }
            guard let api else { return }
            try api.restore()
            if let session = api.session {
                if !networkAvailable, try recoverWorkouts(for: session.user.id) { return }
                if invitation.isEmpty { invitation = session.pendingInvitation ?? "" }
                else { try api.rememberInvitation(invitationToken) }
                if session.user.confirmedEmail != nil || (phoneEnabled && session.user.confirmedPhone != nil) {
                    try await resumeVerifiedSession()
                } else {
                    try await loadProfile()
                    try await openProfile()
                }
            }
        } catch {
            if OfflineWorkouts.canRecover(from: error), let id = api?.session?.user.id {
                do { if try recoverWorkouts(for: id) { return } }
                catch { present(error); return }
            }
            present(error)
            if APIError.isCancellation(error), profile != nil { requestRefresh() }
        }
    }
    private var offlineKey: String { "active-workouts:\(api?.configuration.url.host ?? "")" }

    func cacheActiveWorkouts() {
        guard !isDemo, let profile, profile.id == api?.session?.user.id else { return }
        let snapshot = OfflineWorkouts(profile: profile, source: data)
        do {
            if snapshot.data.sessions.isEmpty { try DraftStorage.remove(account: profile.id, key: offlineKey) }
            else { try DraftStorage.save(snapshot, account: profile.id, key: offlineKey) }
        } catch { present(error) }
    }

    private func recoverWorkouts(for account: String) throws -> Bool {
        guard let snapshot: OfflineWorkouts = try DraftStorage.load(account: account, key: offlineKey),
              snapshot.profile.id == account, let first = snapshot.data.sessions.first else { return false }
        let pending = snapshot.data.sessions.first { session in
            let draft: SessionDraft? = try? DraftStorage.load(account: account, key: "active:" + session.id)
            return draft != nil
        }
        profile = snapshot.profile
        verifiedSession = false
        offlineWorkoutsOnly = true
        data = snapshot.data
        resumedWorkoutID = (pending ?? first).id
        return true
    }
    func openDemo(_ role: Role) throws {
        guard let url = Bundle.main.url(forResource: "DemoData", withExtension: "json") else { throw APIError.invalidResponse }
        let fixture = try JSONDecoder().decode(AppData.self, from: Data(contentsOf: url))
        refresh.reset()
        isDemo = true; data = fixture.rebasedDemo()
        resumedWorkoutID = nil; offlineWorkoutsOnly = false
        profile = Profile(id: role == .trainer ? "trainer-demo" : "student-demo", role: role, display_name: role == .trainer ? "Евгений Ч." : fixture.students.first?.name ?? "Ученик")
        error = nil; conflict = false; failedDraft = nil
    }
    func login(register: Bool = false) async {
        await run {
            guard let api = self.api else { throw APIError.message("Укажи подключение к Supabase в Config/Local.xcconfig.") }
            if !self.invitation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, self.invitationToken == nil { throw APIError.message("Проверь приглашение: вставь полную ссылку REPPY или токен от тренера.") }
            let credentials: (idToken: String, nonce: String)
            if register, let pending = self.pendingTelegram { credentials = pending }
            else { credentials = try await self.authorization.authorize(api: api) }
            var body: [String: Any] = ["action": register ? "register-trainer" : (self.invitationToken == nil ? "login" : "accept-student-invitation"),
                "idToken": credentials.idToken, "nonce": credentials.nonce]
            if register { body["displayName"] = self.registrationName.trimmingCharacters(in: .whitespacesAndNewlines) }
            if register, let token = self.pendingRegistrationToken { body["registrationToken"] = token }
            if let token = self.invitationToken { body["invitationToken"] = token }
            let response = try await api.request("functions/v1/telegram-auth", method: "POST", body: body, authenticated: false)
            struct Reply: Decodable { var status: String?; var tokenHash: String?; var telegram: TelegramInfo?; var registrationToken: String? }
            struct TelegramInfo: Decodable { var displayName: String? }
            let reply = try JSONDecoder().decode(Reply.self, from: response)
            if reply.status == "registration-required" {
                self.pendingTelegram = credentials; self.pendingRegistration = true
                self.pendingRegistrationToken = reply.registrationToken
                self.registrationName = reply.telegram?.displayName ?? ""; return
            }
            guard let hash = reply.tokenHash else { throw APIError.invalidResponse }
            let session = try await api.request("auth/v1/verify", method: "POST", body: ["token_hash": hash, "type": "magiclink"], authenticated: false)
            try api.accept(JSONDecoder().decode(AuthSession.self, from: session))
            try await self.loadProfile(); try await self.loadData(); if let account = self.profile?.id { self.refresh.startObserver(account: account) }
            self.pendingTelegram = nil; self.pendingRegistration = false; self.invitation = ""
            self.pendingRegistrationToken = nil
        }
    }
    var invitationToken: String? {
        InvitationToken.parse(invitation)
    }
    func openInvitation(_ token: String) {
        guard InvitationToken.parse(token) == token else { return }
        cancelRegistration()
        invitation = token
        if !isDemo, !loading {
            do { try api?.rememberInvitation(token) } catch { present(error) }
        }
    }

    func closeInvitation() {
        guard !busy else { return }
        do {
            if !isDemo, let invitationToken { try api?.forgetInvitation(invitationToken) }
            invitation = ""
            error = nil
        } catch { present(error) }
    }

    private func openProfile() async throws {
        guard let account = profile?.id else { return }
        refresh.startObserver(account: account)
        try await loadData()
    }

    func resumeVerifiedSession() async throws {
        guard let api, let user = api.session?.user,
              user.confirmedPhone != nil || user.confirmedEmail != nil else { throw APIError.signedOut }
        verifiedSession = true
        needsProfile = false
        let loader = AppSnapshotLoader(api: api)
        var account = try await loader.optionalProfile()
        // Check for a previously committed registration before retrying a lost response.
        if account == nil, let name = api.session?.pendingTrainerName, invitation.isEmpty {
            guard user.confirmedEmail != nil, (2...120).contains(name.unicodeScalars.count) else { throw APIError.invalidResponse }
            try await api.call("register_email_trainer", ["p_display_name": name])
            account = try await loader.profile()
        }
        guard let account else {
            if invitation.isEmpty || invitationToken == api.session?.pendingInvitation {
                if let token = try api.resumeInvitation() { invitation = token }
                else if api.session?.pendingInvitation == nil { invitation = "" }
            }
            needsProfile = true
            return
        }
        guard account.id == user.id else { throw APIError.invalidResponse }
        if var session = api.session, session.pendingTrainerName != nil {
            session.pendingTrainerName = nil
            try api.accept(session)
        }
        profile = account
        verifiedSession = false
        registrationName = ""
        try await openProfile()
    }

    func registerVerifiedTrainer() async {
        await run {
            let name = self.registrationName.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let api = self.api, self.needsProfile, self.invitation.isEmpty,
                  (2...120).contains(name.unicodeScalars.count) else { throw APIError.message("Укажи имя от 2 до 120 символов.") }
            let rpc = api.session?.user.confirmedEmail != nil ? "register_email_trainer" : "register_phone_trainer"
            try await api.call(rpc, ["p_display_name": name])
            try await self.resumeVerifiedSession()
        }
    }

    func acceptPendingInvitation(displayName: String? = nil) async {
        await run {
            guard !self.isDemo, self.profile?.role == .student || self.needsProfile else { throw APIError.message("Приглашение можно принять только в аккаунте ученика.") }
            guard let api = self.api, let token = self.invitationToken else { throw APIError.message("Проверь ссылку приглашения.") }
            var body = ["p_token": token]
            if self.needsProfile, api.session?.user.confirmedEmail != nil {
                let name = (displayName ?? api.session?.pendingStudentName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                guard (2...120).contains(name.unicodeScalars.count) else { throw APIError.message("Укажи имя от 2 до 120 символов.") }
                body["p_display_name"] = name
            }
            do { try await api.call("accept_student_invitation", body) }
            catch let failure as APIError {
                guard case .message = failure else { throw failure }
                let reason = InvitationFailure.classify(failure, accepting: true)
                if !reason.canRetry && self.invitationToken == token {
                    try api.forgetInvitation(token)
                    self.invitation = ""
                }
                throw APIError.message(reason.message)
            }
            if self.invitationToken == token {
                try api.forgetInvitation(token)
                self.invitation = ""
            }
            if self.profile == nil { try await self.resumeVerifiedSession() }
            else { try await self.loadData() }
        }
    }
    func cancelRegistration() {
        guard !busy else { return }
        pendingTelegram = nil; pendingRegistration = false; registrationName = ""; error = nil
        pendingRegistrationToken = nil
    }
    func signOut() async {
        await run {
            if !self.isDemo { try await self.api?.signOut() }
            self.refresh.reset()
            self.offlineWorkoutsOnly = false; self.resumedWorkoutID = nil
            self.profile = nil; self.data = AppData(); self.isDemo = false; self.pendingTelegram = nil; self.pendingRegistration = false
            self.pendingRegistrationToken = nil
            self.failedDraft = nil
            self.verifiedSession = false; self.needsProfile = false; self.registrationName = ""
        }
    }
    private func loadProfile() async throws {
        guard let api else { throw APIError.signedOut }
        let profile = try await AppSnapshotLoader(api: api).profile()
        if self.profile?.id != profile.id { refresh.reset() }
        self.profile = profile
    }
    func loadData() async throws {
        guard let api, let profile, !isDemo else { return }
        let version = refresh.revision; let account = profile.id
        if offlineWorkoutsOnly {
            let current = try await AppSnapshotLoader(api: api).profile()
            guard current.id == account, current.role == profile.role else { throw APIError.signedOut }
        }
        let next = try await AppSnapshotLoader(api: api).data(for: profile.role)
        guard refresh.accepts(version), self.profile?.id == account, api.session?.user.id == account else { return }
        data = next
        offlineWorkoutsOnly = false
        cacheActiveWorkouts()
    }
    func reload() async {
        guard !busy else { return }
        let hadConflict = conflict
        if !(await run { try await self.loadData() }), hadConflict { conflict = true }
    }
    func foreground() async {
        refresh.activate()
        guard profile != nil, !isDemo else { return }
        await refresh.foreground(account: profile!.id)
    }
    func background() { refresh.background() }
    func requestRefresh() { refresh.request() }
    func present(_ reason: Error) {
        if APIError.isCancellation(reason) { return }
        conflict = (reason as? APIError).map { if case .conflict = $0 { return true }; return false } ?? false
        ActivityLog.record("application.error", outcome: "error")
        error = APIError.connectionMessage(for: reason) ?? reason.localizedDescription
    }
    @discardableResult func run(name: String = #function, _ operation: () async throws -> Void) async -> Bool {
        guard !busy else { return false }
        ActivityLog.record("operation." + name, outcome: "started")
        busy = true; refresh.invalidate(); error = nil; conflict = false
        defer { busy = false; refresh.schedule() }
        do { try await operation(); ActivityLog.record("operation." + name); return true } catch {
            ActivityLog.record("operation." + name, outcome: "error")
            present(error)
            if APIError.isCancellation(error), profile != nil { refresh.retryAfterCancellation() }
            return false
        }
    }
    func requireTrainer() throws { guard isTrainer else { throw APIError.message("Это действие доступно тренеру.") } }
    func restoreDraft<T: Decodable>(key: String) -> T? {
        do { return try DraftStorage.load(account: accountKey, key: key) }
        catch { failedDraft = FailedDraft(account: accountKey, key: key); present(error); return nil }
    }
    func discardFailedDraft() {
        guard let failedDraft, failedDraft.account == accountKey else { return }
        do {
            try DraftStorage.remove(account: failedDraft.account, key: failedDraft.key)
            self.failedDraft = nil; error = nil
        } catch { present(error) }
    }
}
