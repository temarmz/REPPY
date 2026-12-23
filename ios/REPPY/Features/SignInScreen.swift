import SwiftUI

struct SignInScreen: View {
    @EnvironmentObject private var store: AppStore
    @State private var preview: InvitationPreview?
    @State private var invitationError: InvitationFailure?
    @State private var invitationOpen = false
    @State private var phoneOpen = false
    @State private var demoOpen = false
    @State private var invitationDraft = ""
    @State private var registering = false
    @State private var existing = false
    @State private var alternatives = false
    @State private var name = ""
    @State private var enteringCode = false
    private struct InvitationPreview: Decodable { var studentName: String; var trainerName: String; var expiresAt: String }

    private var invited: Bool { !store.invitation.isEmpty }
    private var displayName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var intent: EmailIntent {
        if let token = store.invitationToken { return .student(token: token, name: existing ? nil : displayName) }
        return registering ? .trainer(name: displayName) : .login
    }

    var body: some View {
        ReppyAuthPage {
            if let error = store.error { ReppyStatus(message: error, error: true) }
            if !store.networkAvailable { ReppyStatus(message: "Нет подключения к интернету. Подключись к сети, чтобы войти.") }
            if invited && !store.isTrainer && !enteringCode {
                if let preview {
                    ReppyStack(compact: true) {
                        ReppyAuthIntro(title: preview.trainerName, eyebrow: "Тебя приглашает")
                        if let expiry = ReppyDate.parse(preview.expiresAt) {
                            ReppyCaption(text: "Ссылка действует до " + expiry.formatted(.dateTime.day().month(.abbreviated).hour().minute().locale(Locale(identifier: "ru_RU"))))
                        }
                    }
                } else if let invitationError {
                    ReppyStatus(message: invitationError.message, error: true, actionTitle: invitationError.canRetry ? "Проверить ещё раз" : nil) {
                        Task { await loadPreview() }
                    }
                } else { ProgressView() }
            }
            ReppyStack {
                if store.pendingRegistration {
                    trainerForm
                } else if store.verifiedSession && !store.needsProfile {
                    ReppyButton(title: store.busy ? "Загрузка…" : "Повторить загрузку") {
                        Task { await store.run { try await store.resumeVerifiedSession() } }
                    }
                } else if store.needsProfile || store.profile != nil {
                    if invited { acceptance }
                    else if store.needsProfile { trainerForm }
                } else if !invited || preview != nil {
                    emailEntry
                }
                if !enteringCode || store.verifiedSession {
                    if (invited && preview == nil && !store.isTrainer) || (!invited && (store.pendingRegistration || store.needsProfile)) {
                        invitationButton
                    }
                    if invited && store.profile == nil { ReppyButton(title: "Закрыть приглашение") { store.closeInvitation() } }
                    if store.pendingRegistration {
                        ReppyButton(title: "Вернуться ко входу") { store.cancelRegistration() }
                    }
                    if store.verifiedSession && (!invited || !store.needsProfile) {
                        ReppyButton(title: "Вернуться ко входу") { Task { await store.signOut() } }
                    }
                    if store.api == nil { ReppyCaption(text: "Рабочее подключение ещё не настроено. Для знакомства открой демо.") }
                }
            }.disabled(store.busy)
        }
        .interactiveDismissDisabled(store.busy)
        .sheet(isPresented: $phoneOpen) { PhoneAuthScreen(trainerName: preview?.trainerName) }
        .sheet(isPresented: $invitationOpen) { invitationSheet }
        .sheet(isPresented: $demoOpen) {
            NavigationStack {
                ReppyPage(back: true, title: "Попробовать REPPY") {
                    ReppyCaption(text: "Демо с тестовыми данными. Выбери роль.")
                    ReppyButton(title: "Демо тренера") { openDemo(.trainer) }
                    ReppyButton(title: "Демо ученика") { openDemo(.student) }
                }.reppyDismissAction()
            }
        }
        .task(id: store.invitation) { [invitation = store.invitation] in
            guard !Task.isCancelled, invitation == store.invitation else { return }
            registering = false
            existing = false
            enteringCode = false
            alternatives = false
            name = ""
            await loadPreview()
        }
        .onChange(of: store.verifiedSession) {
            enteringCode = false
            // Switching accounts keeps the explicit link, never the previous user's draft name.
            if store.api?.session == nil { name = preview?.studentName ?? "" }
        }
    }

    @ViewBuilder private var emailEntry: some View {
        if enteringCode {
            ReppyAuthIntro(title: "Код из письма", showBrand: false)
        } else if !invited {
            ReppyAuthIntro(title: registering ? "Регистрация тренера" : "Вход")
        }
        if !enteringCode && (registering || (invited && !existing)) {
            ReppyField(title: "Имя и фамилия", text: $name, characterLimit: 120).textContentType(.name)
        }
        EmailAuthForm(intent: intent, invitationExpiry: preview.flatMap { ReppyDate.parse($0.expiresAt) }, enteringCode: $enteringCode).id(store.invitation)
        if !enteringCode {
            if registering {
                ReppyButton(title: "Вернуться ко входу") { registering = false }
                ReppyCaption(text: "Уже есть кабинет? Войди прежним способом и привяжи почту в профиле.")
            } else {
                if invited {
                    ReppyButton(title: existing ? "Я новый ученик" : "Уже есть аккаунт? Войти") { existing.toggle() }
                }
                ReppyButton(title: "Telegram и другие способы", icon: alternatives ? "chevron.up" : "chevron.down") { alternatives.toggle() }
                    .accessibilityValue(alternatives ? "Развёрнуто" : "Свёрнуто")
                if alternatives {
                    ReppyCaption(text: "Входил через Telegram? Войди как раньше и привяжи почту в профиле.")
                    ReppyButton(title: telegramTitle, icon: "paperplane.fill",
                                disabled: store.api == nil || !store.networkAvailable) { Task { await store.login() } }
                    if store.phoneEnabled {
                        ReppyButton(title: "Войти по телефону", icon: "phone", disabled: store.api == nil || !store.networkAvailable) {
                            store.error = nil; phoneOpen = true
                        }
                    }
                    if !invited { ReppyButton(title: "Посмотреть демо") { demoOpen = true } }
                }
                if !invited {
                    ReppyStack {
                        ReppyHeading(text: "Впервые в REPPY?")
                        ReppyButton(title: "Регистрация тренера", icon: "person.badge.plus") { registering = true; alternatives = false }
                        invitationButton
                    }
                }
            }
        }
    }

    private var telegramTitle: String {
        if store.busy { return "Подключаем…" }
        return invited ? "Войти и принять приглашение через Telegram" : "Войти через Telegram"
    }

    @ViewBuilder private var trainerForm: some View {
        ReppyAuthIntro(title: "Регистрация тренера")
        if let email = store.api?.session?.user.confirmedEmail, store.needsProfile {
            ReppyCaption(text: "Для " + email + " пока нет профиля. Ученику нужно открыть приглашение от тренера. Если кабинет уже есть, войди прежним способом и привяжи почту в профиле.")
        } else {
            ReppyCaption(text: "Если ты ученик, открой приглашение от тренера.")
        }
        ReppyField(title: "Имя и фамилия", text: $store.registrationName, characterLimit: 120)
        ReppyButton(title: store.busy ? "Создаём кабинет…" : "Создать кабинет", kind: .primary,
                    disabled: !(2...120).contains(store.registrationName.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.count)) {
            Task {
                if store.pendingRegistration { await store.login(register: true) }
                else { await store.registerVerifiedTrainer() }
            }
        }
    }

    @ViewBuilder private var acceptance: some View {
        let newStudent = store.needsProfile && store.api?.session?.user.confirmedEmail != nil
        if let email = store.api?.session?.user.confirmedEmail, !store.isDemo { ReppyText(text: email) }
        if store.isTrainer {
            ReppyCaption(text: "Ты вошёл как тренер. Чтобы принять приглашение, войди в аккаунт ученика.")
        } else if newStudent, preview != nil {
            ReppyField(title: "Имя и фамилия", text: $name, characterLimit: 120)
        } else if let profile = store.profile {
            ReppyCaption(text: "Аккаунт ученика — " + profile.display_name + ". Имя и связи с другими тренерами сохранятся.")
        }
        ReppyButton(title: "Принять приглашение", kind: .primary,
                    disabled: store.isDemo || store.isTrainer || preview == nil || !store.networkAvailable ||
                        (newStudent && !(2...120).contains(displayName.unicodeScalars.count))) {
            Task { await store.acceptPendingInvitation(displayName: displayName) }
        }
        ReppyButton(title: "Войти в другой аккаунт") { Task { await store.signOut() } }
    }

    private var invitationButton: some View {
        ReppyButton(title: invited ? "Изменить приглашение" : "Ученик по приглашению", icon: "link") {
            invitationDraft = store.invitation
            invitationOpen = true
        }
    }

    private var invitationSheet: some View {
        NavigationStack {
            ReppyPage(back: true, title: "Приглашение") {
                ReppyCaption(text: "Вставь ссылку от тренера")
                ReppyInvitationInput(text: $invitationDraft)
                if !invitationDraft.isEmpty && InvitationToken.parse(invitationDraft) == nil {
                    ReppyText(text: "Проверь ссылку приглашения.", tone: .error)
                }
            }.environment(\.authControls, true)
            .reppyFormActions(saveTitle: "Готово", disabled: InvitationToken.parse(invitationDraft) == nil, hasChanges: false, save: {
                guard let token = InvitationToken.parse(invitationDraft) else { return }
                store.openInvitation(token)
                invitationOpen = false
            }, discard: { invitationOpen = false })
        }
    }

    private func loadPreview() async {
        preview = nil
        invitationError = nil
        guard invited, !store.isTrainer else { return }
        guard !store.isDemo, let token = store.invitationToken, let api = store.api else {
            invitationError = InvitationFailure(message: "Для приглашения нужно рабочее подключение к REPPY.")
            return
        }
        do {
            let next: InvitationPreview = try await api.rpc("get_student_invitation_preview", ["p_token": token], authenticated: false)
            guard !Task.isCancelled, store.invitationToken == token else { return }
            preview = next
            name = api.session?.pendingStudentName ?? next.studentName
        } catch {
            guard !Task.isCancelled, store.invitationToken == token else { return }
            let failure = InvitationFailure.classify(error)
            invitationError = failure
            if !failure.canRetry {
                do { try api.forgetInvitation(token) } catch { store.present(error) }
            }
        }
    }

    private func openDemo(_ role: Role) {
        do { demoOpen = false; try store.openDemo(role) } catch { store.present(error) }
    }
}
